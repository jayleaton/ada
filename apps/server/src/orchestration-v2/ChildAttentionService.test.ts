import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ThreadTaskStore, layer as ThreadTaskStoreLayer } from "../threadTask/ThreadTaskStore.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ChildAttentionService from "./ChildAttentionService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
// Runs a test's step just before the service's next digest reaches the orchestrator.
class BeforeSync extends Context.Service<BeforeSync, Ref.Ref<Effect.Effect<void>>>()(
  "t3/orchestration-v2/ChildAttentionService.test/BeforeSync",
) {}
const layerRacingOrchestrator = Layer.effect(
  Orchestrator.OrchestratorV2,
  Effect.gen(function* () {
    const inner = yield* Orchestrator.OrchestratorV2;
    const before = yield* BeforeSync;
    return {
      ...inner,
      dispatch: (command) =>
        command.type === "thread.child-attention.sync" && command.wake !== undefined
          ? Ref.getAndSet(before, Effect.void).pipe(
              Effect.flatten,
              Effect.andThen(inner.dispatch(command)),
            )
          : inner.dispatch(command),
    };
  }),
);
const layerTest = ChildAttentionService.layer.pipe(
  Layer.provide(layerRacingOrchestrator),
  Layer.provideMerge(Layer.effect(BeforeSync, Ref.make(Effect.void))),
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(Layer.merge(layerDatabase, NodeCrypto.layerDigest))),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ThreadTaskStoreLayer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "child-attention" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
);

const fixture = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const service = yield* ChildAttentionService.ChildAttentionService;
  const beforeSync = yield* BeforeSync;
  const tasks = yield* ThreadTaskStore;
  const parentThreadId = ThreadId.make("thread:attention-parent");
  const createThread = (threadId: ThreadId, title: string) =>
    orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create-${threadId}`),
      threadId,
      projectId: ProjectId.make("project:attention"),
      title,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  const startRun = (threadId: ThreadId, label: string) =>
    Effect.gen(function* () {
      const messageId = MessageId.make(`message:${threadId}:${label}`);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`start-${threadId}-${label}`),
        threadId,
        messageId,
        text: "Work on it",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      return (yield* projections.getThreadRecords(threadId, ["runs"])).runs.find(
        (run) => run.userMessageId === messageId,
      )!;
    });
  const setRun = (
    run: OrchestrationV2Run,
    status: OrchestrationV2Run["status"],
    started = true,
    tag = "",
  ) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const ended = !["queued", "preparing", "starting", "running", "waiting"].includes(status);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`event:${run.id}:${status}${tag}`),
            type: "run.updated",
            threadId: run.threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              ...run,
              status,
              startedAt: started ? now : null,
              completedAt: ended ? now : null,
            },
          } satisfies OrchestrationV2DomainEvent,
        ],
      });
    });
  const createChild = (threadId: ThreadId, title: string) =>
    Effect.gen(function* () {
      yield* createThread(threadId, title);
      yield* orchestrator.dispatch({
        type: "thread.parent-link.repair",
        commandId: CommandId.make(`link-${threadId}`),
        threadId,
        parentThreadId,
        parentRelationship: "child",
      });
    });
  const digests = projections
    .getThreadRecords(parentThreadId, ["messages"])
    .pipe(
      Effect.map(({ messages }) =>
        messages.filter((message) =>
          message.id.startsWith(ChildAttentionService.DIGEST_MESSAGE_PREFIX),
        ),
      ),
    );
  // Finished, stopped and failed children wait out the debounce first.
  const reconcileAfterDebounce = TestClock.adjust(ChildAttentionService.DEBOUNCE).pipe(
    Effect.andThen(service.reconcile(parentThreadId)),
  );
  yield* createThread(parentThreadId, "Captain");
  return {
    orchestrator,
    projections,
    eventSink,
    service,
    beforeSync,
    tasks,
    parentThreadId,
    createThread,
    createChild,
    startRun,
    setRun,
    digests,
    reconcileAfterDebounce,
  };
});

it.effect("tells an idle parent once when its child finishes", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const childId = ThreadId.make("thread:attention-child");
    yield* t.createChild(childId, "Reviewer");
    const run = yield* t.startRun(childId, "first");
    yield* t.service.reconcile(t.parentThreadId);
    assert.lengthOf(yield* t.digests, 0);

    yield* t.setRun(run, "completed");
    // Inside the debounce a continuation may still supersede it.
    yield* t.service.reconcile(t.parentThreadId);
    assert.lengthOf(yield* t.digests, 0);
    yield* t.reconcileAfterDebounce;
    const [digest, ...rest] = yield* t.digests;
    assert.lengthOf(rest, 0);
    assert.include(digest!.text, `"Reviewer" (threadId ${childId}) finished.`);
    assert.deepEqual(digest!.notification?.source, { kind: "subagent", childThreadId: childId });

    // A replayed or rewritten run, or a restart, is not news again.
    yield* t.setRun(run, "completed", true, ":replayed");
    yield* t.reconcileAfterDebounce;
    assert.lengthOf(yield* t.digests, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "stays quiet about children the parent settled and runs that ended before it was enabled",
  () =>
    Effect.gen(function* () {
      const t = yield* fixture;
      const old = ThreadId.make("thread:attention-old");
      yield* t.createChild(old, "Old");
      yield* t.setRun(yield* t.startRun(old, "first"), "completed");
      yield* TestClock.adjust(Duration.minutes(1));
      yield* t.service.start();
      yield* t.service.reconcile(t.parentThreadId);
      assert.lengthOf(yield* t.digests, 0);

      // The parent read and settled this one in its own turn.
      const handled = ThreadId.make("thread:attention-handled");
      yield* t.createChild(handled, "Handled");
      yield* t.setRun(yield* t.startRun(handled, "first"), "completed");
      yield* t.orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("settle-handled"),
        threadId: handled,
      });
      yield* t.reconcileAfterDebounce;
      assert.lengthOf(yield* t.digests, 0);

      // This one settled itself after its turn, before its parent heard it finished.
      const selfSettled = ThreadId.make("thread:attention-self-settled");
      yield* t.createChild(selfSettled, "Tidy");
      const run = yield* t.startRun(selfSettled, "first");
      const requestedAt = DateTime.formatIso(yield* DateTime.now);
      yield* t.tasks.putSettleRequest({
        threadId: selfSettled,
        requestedBy: "self",
        requestedAt,
        afterRunId: run.id,
        state: "settled",
        blockedBy: null,
        updatedAt: requestedAt,
      });
      yield* t.setRun(run, "completed");
      yield* t.orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("settle-self"),
        threadId: selfSettled,
      });
      yield* t.reconcileAfterDebounce;
      const [digest] = yield* t.digests;
      assert.include(digest!.text, `(threadId ${selfSettled}) finished.`);
      assert.notInclude(digest!.text, handled);
      const digestRun = (yield* t.projections.getThreadRecords(t.parentThreadId, [
        "runs",
      ])).runs.find((candidate) => candidate.userMessageId === digest!.id)!;
      yield* t.setRun(digestRun, "completed");
      yield* t.reconcileAfterDebounce;
      assert.lengthOf(yield* t.digests, 1);

      yield* t.setRun(yield* t.startRun(old, "second"), "completed");
      yield* t.reconcileAfterDebounce;
      assert.lengthOf(yield* t.digests, 2);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("tells the parent again when its digest run was cancelled before it started", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const childId = ThreadId.make("thread:attention-restart");
    yield* t.createChild(childId, "Survivor");
    yield* t.setRun(yield* t.startRun(childId, "first"), "completed");
    yield* t.reconcileAfterDebounce;
    const [first] = yield* t.digests;
    const digestRun = (yield* t.projections.getThreadRecords(t.parentThreadId, ["runs"])).runs.find(
      (run) => run.userMessageId === first!.id,
    )!;
    // Start-up recovery cancels a run that never reached its provider.
    yield* t.setRun(digestRun, "cancelled", false);
    yield* t.service.reconcile(t.parentThreadId);
    const digests = yield* t.digests;
    assert.lengthOf(digests, 2);
    assert.include(digests[1]!.text, `(threadId ${childId}) finished.`);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("retries a digest the parent refused while it started a run", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const childId = ThreadId.make("thread:attention-refused");
    yield* t.createChild(childId, "Patient");
    yield* t.setRun(yield* t.startRun(childId, "first"), "completed");
    yield* TestClock.adjust(ChildAttentionService.DEBOUNCE);
    // The parent starts a run between the service's read and its dispatch.
    const busy = yield* Deferred.make<OrchestrationV2Run>();
    yield* Ref.set(
      t.beforeSync,
      t.startRun(t.parentThreadId, "busy").pipe(
        Effect.tap((run) => t.setRun(run, "running")),
        Effect.flatMap((run) => Deferred.succeed(busy, run)),
        Effect.asVoid,
        Effect.orDie,
      ),
    );
    yield* t.service.reconcile(t.parentThreadId);
    assert.lengthOf(yield* t.digests, 0);

    yield* t.setRun(yield* Deferred.await(busy), "completed");
    yield* t.service.reconcile(t.parentThreadId);
    assert.lengthOf(yield* t.digests, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("ignores a run cancelled before it started", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const childId = ThreadId.make("thread:attention-cancelled");
    yield* t.createChild(childId, "Never ran");
    const run = yield* t.startRun(childId, "first");
    yield* t.setRun(run, "cancelled", false);
    yield* t.reconcileAfterDebounce;
    assert.lengthOf(yield* t.digests, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("holds news while the parent works, then sends one digest for every child", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const first = ThreadId.make("thread:attention-first");
    const second = ThreadId.make("thread:attention-second");
    yield* t.createChild(first, "First");
    yield* t.createChild(second, "Second");
    const parentRun = yield* t.startRun(t.parentThreadId, "busy");
    yield* t.setRun(parentRun, "running");
    yield* t.setRun(yield* t.startRun(first, "first"), "completed");
    const secondRun = yield* t.startRun(second, "first");
    yield* t.setRun(secondRun, "failed");
    yield* t.reconcileAfterDebounce;
    assert.lengthOf(yield* t.digests, 0);

    yield* t.setRun(parentRun, "completed");
    yield* t.service.reconcile(t.parentThreadId);
    const digests = yield* t.digests;
    assert.lengthOf(digests, 1);
    assert.include(digests[0]!.text, `(threadId ${first}) finished.`);
    assert.include(digests[0]!.text, `(threadId ${second}) failed`);
    assert.deepEqual(digests[0]!.notification?.source, { kind: "subagent" });
    assert.equal(digests[0]!.notification?.outcome, "failed");

    // Nothing new while the digest is queued or running: at most one digest per parent.
    yield* t.setRun(secondRun, "interrupted");
    yield* t.reconcileAfterDebounce;
    assert.lengthOf(yield* t.digests, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("puts a launched child's approval in the digest without waiting", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const childId = ThreadId.make("thread:attention-question");
    yield* t.createChild(childId, "Asker");
    const run = yield* t.startRun(childId, "first");
    const now = yield* DateTime.now;
    const request = (id: string, kind: "user_input" | "command") =>
      ({
        id: EventId.make(`event:${id}`),
        type: "runtime-request.updated",
        threadId: childId,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make(id),
          nodeId: run.rootNodeId!,
          providerTurnId: null,
          nativeRequestRef: null,
          kind,
          status: "pending",
          responseCapability: {
            type: "live",
            providerSessionId: ProviderSessionId.make("session:attention"),
          },
          createdAt: now,
          resolvedAt: null,
        },
      }) satisfies OrchestrationV2DomainEvent;
    yield* t.eventSink.write({ events: [request("request:approval", "command")] });
    yield* t.service.reconcile(t.parentThreadId);
    const [approval] = yield* t.digests;
    assert.include(
      approval!.text,
      "is blocked on an approval. Answer with t3_respond_to_approval and approvalRequestId request:approval",
    );
    assert.equal(approval!.notification?.summary, 'Child thread "Asker" needs approval');
  }).pipe(Effect.provide(layerTest)),
);

it.effect("tells the parent once the user answered a block in the child's own chat", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const question = (childId: ThreadId, run: OrchestrationV2Run, status: "pending" | "resolved") =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* t.eventSink.write({
          events: [
            {
              id: EventId.make(`event:question:${childId}:${status}`),
              type: "runtime-request.updated",
              threadId: childId,
              runId: run.id,
              occurredAt: now,
              payload: {
                id: RuntimeRequestId.make(`request:${childId}`),
                nodeId: run.rootNodeId!,
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "user_input",
                status,
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("session:attention"),
                },
                createdAt: now,
                resolvedAt: status === "resolved" ? now : null,
              },
            } satisfies OrchestrationV2DomainEvent,
          ],
        });
      });
    const byUser = ThreadId.make("thread:attention-by-user");
    const byParent = ThreadId.make("thread:attention-by-parent");
    yield* t.createChild(byUser, "Asked user");
    yield* t.createChild(byParent, "Asked parent");
    const userRun = yield* t.startRun(byUser, "first");
    const parentRun = yield* t.startRun(byParent, "first");
    yield* question(byUser, userRun, "pending");
    yield* question(byParent, parentRun, "pending");
    yield* t.service.reconcile(t.parentThreadId);
    const [first] = yield* t.digests;
    assert.include(first!.text, byUser);
    assert.include(first!.text, byParent);

    // The parent answers one child in the run the digest started.
    const digestRun = (yield* t.projections.getThreadRecords(t.parentThreadId, ["runs"])).runs.find(
      (run) => run.userMessageId === first!.id,
    )!;
    yield* t.setRun(digestRun, "running");
    const startedAt = yield* DateTime.now;
    yield* TestClock.adjust(Duration.seconds(1));
    yield* question(byParent, parentRun, "resolved");
    yield* TestClock.adjust(Duration.seconds(1));
    const completedAt = yield* DateTime.now;
    yield* t.eventSink.write({
      events: [
        {
          id: EventId.make(`event:${digestRun.id}:completed`),
          type: "run.updated",
          threadId: t.parentThreadId,
          runId: digestRun.id,
          occurredAt: completedAt,
          payload: { ...digestRun, status: "completed", startedAt, completedAt },
        } satisfies OrchestrationV2DomainEvent,
      ],
    });
    yield* t.service.reconcile(t.parentThreadId);
    assert.lengthOf(yield* t.digests, 1);

    // The user answers the other in its own chat while the parent is idle.
    yield* TestClock.adjust(Duration.seconds(1));
    yield* question(byUser, userRun, "resolved");
    yield* t.service.reconcile(t.parentThreadId);
    const digests = yield* t.digests;
    assert.lengthOf(digests, 2);
    assert.include(digests[1]!.text, `(threadId ${byUser}): the user answered its question`);
    assert.notInclude(digests[1]!.text, byParent);

    yield* t.service.reconcile(t.parentThreadId);
    assert.lengthOf(yield* t.digests, 2);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("stays quiet while muted and reports once unmuted", () =>
  Effect.gen(function* () {
    const t = yield* fixture;
    const childId = ThreadId.make("thread:attention-muted");
    yield* t.createChild(childId, "Muted");
    yield* t.orchestrator.dispatch({
      type: "thread.child-wake.set",
      commandId: CommandId.make("mute"),
      threadId: t.parentThreadId,
      enabled: false,
    });
    yield* t.setRun(yield* t.startRun(childId, "first"), "completed");
    yield* t.reconcileAfterDebounce;
    assert.lengthOf(yield* t.digests, 0);

    yield* t.orchestrator.dispatch({
      type: "thread.child-wake.set",
      commandId: CommandId.make("unmute"),
      threadId: t.parentThreadId,
      enabled: true,
    });
    yield* t.service.reconcile(t.parentThreadId);
    assert.lengthOf(yield* t.digests, 1);
  }).pipe(Effect.provide(layerTest)),
);

it("caps wakes per child within the window, except for a blocked child", () => {
  const nowMs = Date.parse("2026-11-24T00:00:00.000Z");
  const reading = (runId: string): ChildAttentionService.ChildReading => ({
    threadId: ThreadId.make("thread:cap"),
    title: "Chatty",
    attention: { state: "finished", runId: runId as never },
    settledAtMs: null,
  });
  const full = {
    key: "finished:run:1:",
    windowStartedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - 1_000)),
    wakes: ChildAttentionService.MAX_WAKES_PER_WINDOW,
  };
  assert.equal(ChildAttentionService.dueReport(reading("run:2"), full, nowMs), "capped");
  const approval: ChildAttentionService.ChildReading = {
    ...reading("run:2"),
    attention: {
      state: "needs-approval",
      runId: "run:2" as never,
      requestId: RuntimeRequestId.make("request:seventh"),
    },
  };
  assert.deepInclude(ChildAttentionService.dueReport(approval, full, nowMs), {
    key: "needs-approval:run:2:request:seventh",
    wakes: ChildAttentionService.MAX_WAKES_PER_WINDOW + 1,
  });
  const later = nowMs + Duration.toMillis(ChildAttentionService.WAKE_WINDOW);
  assert.deepInclude(ChildAttentionService.dueReport(reading("run:2"), full, later), {
    key: "finished:run:2:",
    wakes: 1,
  });
});
