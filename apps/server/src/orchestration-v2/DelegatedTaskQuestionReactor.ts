import {
  CommandId,
  MessageId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { threadParentRelationship } from "@t3tools/contracts/orchestrationV2";
import { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { reportLabel } from "@t3tools/provider-core/server/notification";
import * as KeyedLock from "@t3tools/shared/KeyedLock";

import { forkParked } from "../serverActivation.ts";
import { originalTaskId } from "./captain.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  delegatedTaskRuns,
  isQuietFollowup,
  parentJoinedFollowup,
} from "./RestartBackgroundNote.ts";

export class DelegatedTaskQuestionReactor extends Context.Service<
  DelegatedTaskQuestionReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/DelegatedTaskQuestionReactor") {}

// A parent on another environment is out of reach of a local wake.
function localParentThreadId(thread: OrchestrationV2AppThread): ThreadId | null {
  return threadParentRelationship(thread) === "child"
    ? thread.parentEnvironmentId == null
      ? (thread.parentThreadId ?? null)
      : null
    : thread.lineage.parentThreadId;
}

const isApprovalRequestKind = Schema.is(ProviderRequestKind);
const wakesParent = (kind: OrchestrationV2RuntimeRequest["kind"]) =>
  kind === "user_input" || isApprovalRequestKind(kind);

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const wakeParent = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    child: Pick<OrchestrationV2AppThread, "id">,
    request: OrchestrationV2RuntimeRequest,
    task: OrchestrationV2Subagent,
    parent: Pick<OrchestrationV2AppThread, "captain">,
  ) {
    const key = `${parentThreadId}:${request.id}`;
    const label = reportLabel(task.title?.trim() || task.prompt);
    const subject = `Delegated task ${task.id}`;
    const approval = isApprovalRequestKind(request.kind);
    const situation =
      request.responseCapability.type === "message"
        ? `${subject} asked a question and is still working.`
        : `${subject} is blocked on a question and cannot continue until it is answered.`;
    yield* engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:delegated-task-question:${key}`),
      threadId: parentThreadId,
      messageId: MessageId.make(`message:delegated-task-question:${key}`),
      text: approval
        ? `${subject} is blocked on an approval and cannot continue. Read it with t3_thread_read view activity on threadId ${child.id} (the approval_request item), or t3_get_pending_questions. Answer with t3_respond_to_approval threadId ${child.id}, approvalRequestId ${request.id} (add confirmDestructive true for a destructive-command check you approve). Approve it only if the command fits the child's task; otherwise decline and tell the child the safe form.`
        : parent.captain == null
          ? `${situation} Read it with t3_pending_request action read, threadId ${child.id}, and requestId ${request.id}. Answer it with action respond when the answer follows from the task or the user's instructions; otherwise ask the user, then answer it. If it is no longer pending, it was answered or dismissed.`
          : `${situation} Read it with \`t3_pending_request\` using \`action: "read"\`, \`threadId\` ${child.id}, and \`requestId\` ${request.id}. If the answer follows from the task or the user's instructions, answer it with \`action: "respond"\`. Otherwise leave it open and end your turn: the user sees it in this chat and answers it directly, so do not repeat it with \`message_user\`. If it is no longer pending, it was already answered or dismissed.`,
      notification: {
        source: { kind: "delegated_task", taskIds: [task.id], childThreadId: child.id },
        outcome: "updated",
        summary: `Delegated task${label === undefined ? "" : ` "${label}"`} ${approval ? "is waiting for approval" : "has a question"}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  // The parent's message is the answer to its child's async questions, so they
  // close instead of lingering until a late answer starts a run that has nothing to do.
  const closeAnsweredQuestions = Effect.fnUntraced(function* (
    event: Extract<OrchestrationV2DomainEvent, { readonly type: "message.updated" }>,
  ) {
    const message = event.payload;
    if (message.role !== "user" || message.senderThreadId === undefined) return;
    const child = yield* projections.getThread(event.threadId);
    if (localParentThreadId(child) !== message.senderThreadId) return;
    const { runtimeRequests } = yield* projections.getThreadRecords(child.id, ["runtimeRequests"]);
    for (const request of runtimeRequests) {
      if (
        request.kind !== "user_input" ||
        request.status !== "pending" ||
        request.responseCapability.type !== "message" ||
        DateTime.isGreaterThan(request.createdAt, message.createdAt)
      ) {
        continue;
      }
      yield* engine
        .dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`server:parent-answered-question:${child.id}:${request.id}`),
          threadId: child.id,
          requestId: request.id,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("closing a question the parent answered failed", {
              threadId: child.id,
              requestId: request.id,
              cause,
            }),
          ),
        );
    }
  });

  const cancelQueuedWakes = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    const parent = yield* projections.getThreadRecords(parentThreadId, ["runs"], {
      runStatuses: ["queued"],
    });
    for (const requestId of requestIds) {
      const key = `${parentThreadId}:${requestId}`;
      const messageId = MessageId.make(`message:delegated-task-question:${key}`);
      const queued = parent.runs.find(
        (run) => run.status === "queued" && run.userMessageId === messageId,
      );
      if (queued === undefined) continue;
      yield* engine
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`server:delegated-task-question-cancel:${key}`),
          threadId: parentThreadId,
          runId: queued.id,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("cancelling a delegated task question wake failed", {
              threadId: parentThreadId,
              requestId,
              cause,
            }),
          ),
        );
    }
  });

  // Runs for every domain event; most events return before any work is needed.
  const react = Effect.fnUntraced(
    function* (event: OrchestrationV2DomainEvent) {
      if (event.type === "message.updated") return yield* closeAnsweredQuestions(event);
      if (event.type === "run.updated") {
        if (!["completed", "failed", "waiting"].includes(event.payload.status)) return;
        const parent = yield* projections.getThreadRecords(event.threadId, ["subagents"], {
          subagentRunIds: [event.payload.id],
          subagentStatuses: ["idle", "pending", "running", "waiting"],
        });
        if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) return;
        for (const task of parent.subagents) {
          if (
            task.origin !== "app_owned" ||
            task.completionWake !== "settled_only" ||
            task.completionDelivery?.state === "disposed" ||
            task.childThreadId === null
          ) {
            continue;
          }
          // A question can arrive after the parent read, so check each child separately.
          const child = yield* projections.getThreadRecords(
            task.childThreadId,
            ["runtimeRequests"],
            {
              runtimeRequestStatuses: ["pending"],
            },
          );
          for (const request of child.runtimeRequests) {
            if (!wakesParent(request.kind) || request.responseCapability.type !== "live") {
              continue;
            }
            yield* wakeParent(task.threadId, child.thread, request, task, parent.thread).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("catching up a delegated task question failed", {
                  taskId: task.id,
                  requestId: request.id,
                  cause,
                }),
              ),
            );
          }
        }
        return;
      }
      if (event.type === "subagent.updated") {
        const task = event.payload;
        if (
          task.origin !== "app_owned" ||
          task.childThreadId === null ||
          !["completed", "failed", "cancelled", "interrupted"].includes(task.status)
        ) {
          return;
        }
        // A settled task can no longer use an answer to its still-pending questions.
        const { runtimeRequests } = yield* projections.getThreadRecords(task.childThreadId, [
          "runtimeRequests",
        ]);
        const questions = runtimeRequests.filter((request) => wakesParent(request.kind));
        if (questions.length === 0) return;
        const { nodes } = yield* projections.getThreadRecords(task.childThreadId, ["nodes"], {
          nodeIds: questions.map((request) => request.nodeId),
        });
        const child = yield* projections.getThreadRecords(task.childThreadId, ["runs"], {
          runIds: nodes.flatMap((node) => node.runId ?? []),
        });
        const taskRunIds = new Set(
          child.runs
            .filter(
              (run) =>
                run.delegatedTaskId === task.id ||
                (run.delegatedTaskId === undefined && originalTaskId(child.thread) === task.id),
            )
            .map((run) => run.id),
        );
        const taskNodeIds = new Set(
          nodes
            .filter((node) => node.runId !== null && taskRunIds.has(node.runId))
            .map((node) => node.id),
        );
        yield* cancelQueuedWakes(
          task.threadId,
          questions
            .filter((request) => taskNodeIds.has(request.nodeId))
            .map((request) => request.id),
        );
        return;
      }
      if (event.type !== "runtime-request.updated" || !wakesParent(event.payload.kind)) {
        return;
      }
      const child = yield* projections.getThread(event.threadId);
      const parentThreadId = localParentThreadId(child);
      if (parentThreadId === null) return;
      const request = yield* projections.getRuntimeRequest(event.threadId, event.payload.id);
      if (event.payload.status !== "pending" || request?.status !== "pending") {
        yield* cancelQueuedWakes(parentThreadId, [event.payload.id]);
        return;
      }
      const {
        runs: [askingRun],
      } = yield* projections.getThreadRecords(child.id, ["runs"], {
        runIds: event.runId === undefined ? [] : [event.runId],
      });
      const run =
        askingRun ??
        (yield* projections.getThreadRecords(child.id, ["runs"], { latestRunLimit: 1 })).runs[0];
      const taskId = run?.delegatedTaskId ?? originalTaskId(child);
      // A child chat without a task reports through ChildAttentionService.
      if (taskId === undefined) return;
      const parent = yield* projections.getThreadRecords(parentThreadId, ["subagents", "runs"], {
        subagentIds: [taskId],
        runStatuses: ["preparing", "starting", "running"],
      });
      const task = parent.subagents.find(
        (candidate) => candidate.origin === "app_owned" && candidate.id === taskId,
      );
      if (
        task === undefined ||
        parent.thread.archivedAt !== null ||
        parent.thread.deletedAt !== null
      ) {
        return;
      }
      if (isQuietFollowup(task, child)) {
        const controls = yield* projections.getDelegatedChildControls(child.id, {
          taskIds: [task.id],
          windowSize: Orchestrator.DELEGATED_CHILD_RUN_WINDOW,
        });
        const { messages } = yield* projections.getThreadRecords(child.id, ["messages"], {
          messageRoles: ["user"],
          messageRunIds: delegatedTaskRuns(controls, task.id).map(({ id }) => id),
        });
        if (!parentJoinedFollowup(messages, parentThreadId)) return;
      }
      // A blocking delegate_task wait delivers the question itself.
      if (
        task?.completionWake === "settled_only" &&
        event.payload.responseCapability.type === "live" &&
        parent.runs.some((run) => run.id === task.runId)
      ) {
        return;
      }
      yield* wakeParent(parentThreadId, child, request, task, parent.thread);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("waking the parent of a delegated task question failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  // Every wake and cancel goes to the parent, so keying by it keeps a question's wake ahead of
  // its task's cancel while a busy parent's lock delays only that parent's reactions.
  const parentOf = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "run.updated":
        return Effect.succeed(event.threadId);
      case "subagent.updated":
        return Effect.succeed(event.payload.threadId);
      case "runtime-request.updated":
        return wakesParent(event.payload.kind)
          ? projections.getThread(event.threadId).pipe(Effect.map(localParentThreadId))
          : Effect.succeed(null);
      case "message.updated":
        return Effect.succeed(
          event.payload.role === "user" ? (event.payload.senderThreadId ?? null) : null,
        );
      default:
        return Effect.succeed(null);
    }
  };

  const handle: DelegatedTaskQuestionReactor["Service"]["handle"] = (event) =>
    parentOf(event).pipe(
      Effect.flatMap((parentThreadId) => (parentThreadId === null ? Effect.void : react(event))),
      Effect.catchCause((cause) =>
        Effect.logWarning("finding the parent of a delegated task question failed", {
          threadId: event.threadId,
          cause,
        }),
      ),
    );

  const start: DelegatedTaskQuestionReactor["Service"]["start"] = Effect.fn(
    "DelegatedTaskQuestionReactor.start",
  )(function* () {
    const parentReactions = yield* KeyedLock.makeRunner<ThreadId>();
    yield* forkParked(
      Stream.runForEach(engine.streamReactorEvents("lifecycle"), (event) =>
        parentOf(event).pipe(
          Effect.flatMap((parentThreadId) =>
            parentThreadId === null
              ? Effect.void
              : parentReactions.run(parentThreadId, react(event)),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("finding the parent of a delegated task question failed", {
              threadId: event.threadId,
              cause,
            }),
          ),
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("delegated task question event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, handle } satisfies DelegatedTaskQuestionReactor["Service"];
});

export const layer = Layer.effect(DelegatedTaskQuestionReactor, make);
