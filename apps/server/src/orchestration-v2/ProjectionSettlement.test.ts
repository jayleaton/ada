import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  ProviderThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import {
  gitManagerTestLayer,
  pullRequestServiceTestLayer,
} from "../../testkit/PullRequestFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadSettlementService from "./ThreadSettlementService.ts";
import * as AutoSettlement from "./autoSettlement.ts";
import { resolveFinishedChildSettlementAt } from "./autoSettlement.ts";

const layerSql = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);
const now = DateTime.makeUnsafe("2026-09-04T12:00:00Z");
const old = DateTime.subtract(now, { days: 10 });
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "test-model" };

const createThread = Effect.fn(function* (
  name: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:settlement:${name}`);
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make("project:settlement"),
    title: name,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feature",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: old,
    updatedAt: old,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
  yield* store.apply({
    id: EventId.make(`event:${threadId}`),
    type: "thread.created",
    threadId,
    occurredAt: old,
    payload: thread,
  });
  return threadId;
});

const createRun = Effect.fn(function* (
  threadId: ThreadId,
  status: OrchestrationV2Run["status"] = "completed",
  ordinal = 1,
  overrides: Partial<OrchestrationV2Run> = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const runId = RunId.make(`run:${threadId}:${ordinal}`);
  yield* store.apply({
    id: EventId.make(`event:${runId}`),
    type: "run.created",
    threadId,
    occurredAt: old,
    payload: {
      id: runId,
      threadId,
      ordinal,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: old,
      startedAt: status === "queued" ? null : old,
      completedAt: ["completed", "rolled_back", "failed"].includes(status) ? old : null,
      checkpointId: null,
      contextHandoffId: null,
      ...overrides,
    },
  });
  return runId;
});

const createItem = Effect.fn(function* (
  threadId: ThreadId,
  runId: RunId,
  status: "idle" | "running" | "completed",
  persistent = false,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.apply({
    id: EventId.make(`event:item:${runId}`),
    type: "turn-item.updated",
    threadId,
    occurredAt: old,
    payload: {
      id: TurnItemId.make(`item:${runId}`),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "dynamic_tool",
      status,
      title: null,
      startedAt: old,
      completedAt: status === "completed" ? old : null,
      updatedAt: old,
      toolName: "background",
      input: persistent ? { persistent: true } : null,
      output: null,
    },
  });
});

it.effect(
  "sql: discovers settlement work with the same activity and background semantics as the shell",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const idle = yield* createThread("idle");
      const unsettled = yield* createThread("unsettled", {
        settledOverride: "active",
        unsettledAt: old,
      });
      const completed = yield* createThread("completed");
      yield* createRun(completed);
      for (const [name, overrides] of [
        ["archived", { archivedAt: old }],
        ["deleted", { deletedAt: old }],
        ["settled", { settledOverride: "settled" }],
        ["pinned", { pinnedAt: old }],
        ["auto-settle-disabled", { autoSettleDisabledAt: old }],
      ] satisfies ReadonlyArray<readonly [string, Partial<OrchestrationV2AppThread>]>) {
        yield* createRun(yield* createThread(name, overrides));
      }
      for (const status of ["preparing", "starting", "running", "waiting"] as const) {
        yield* createRun(yield* createThread(status), status);
      }
      yield* createRun(yield* createThread("queued"), "queued");
      const blocked = yield* createThread("blocked");
      yield* store.apply({
        id: EventId.make("event:settlement:request"),
        type: "runtime-request.updated",
        threadId: blocked,
        occurredAt: old,
        payload: {
          id: RuntimeRequestId.make("request:settlement"),
          nodeId: NodeId.make("node:settlement"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "not_resumable", reason: "Process stopped" },
          createdAt: old,
          resolvedAt: null,
        },
      });
      const recent = yield* createThread("recent-message");
      yield* createRun(recent);
      yield* store.apply({
        id: EventId.make("event:settlement:message"),
        type: "message.updated",
        threadId: recent,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: MessageId.make("message:settlement:recent"),
          threadId: recent,
          runId: null,
          nodeId: null,
          role: "user",
          text: "Next turn",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* createRun(
        yield* createThread("snoozed", {
          snoozedUntil: DateTime.add(now, { days: 1 }),
          snoozedAt: now,
        }),
      );
      const woke = yield* createThread("woke", {
        snoozedUntil: DateTime.add(now, { days: 1 }),
        snoozedAt: DateTime.subtract(old, { days: 1 }),
      });
      yield* createRun(woke, "failed");
      const background = yield* createThread("idle-background");
      yield* createItem(background, yield* createRun(background), "idle");
      const persistent = yield* createThread("persistent-monitor");
      yield* createItem(persistent, yield* createRun(persistent), "running", true);
      const rolledBack = yield* createThread("rolled-back-background");
      yield* createItem(rolledBack, yield* createRun(rolledBack, "rolled_back"), "running");
      yield* createRun(rolledBack, "completed", 2);
      const roster = yield* createThread("provider-roster");
      yield* createRun(roster);
      yield* store.apply({
        id: EventId.make("event:settlement:roster"),
        type: "provider-thread.updated",
        threadId: roster,
        occurredAt: old,
        payload: {
          id: ProviderThreadId.make("provider-thread:settlement"),
          appThreadId: roster,
          ownerNodeId: null,
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId,
          providerSessionId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: old,
          updatedAt: old,
          pendingBackgroundTasks: [{ taskId: "running-task", kind: "subagent" }],
        },
      });
      // A scheduled check's blank reply is quiet; a report is not.
      const checks = new Map<string, ThreadId>();
      for (const [name, reply] of [
        ["quiet-check", " \n\t "],
        ["reported-check", "Host is offline."],
      ] as const) {
        const threadId = yield* createThread(name);
        const runId = yield* createRun(threadId);
        checks.set(name, threadId);
        for (const [id, role, text] of [
          [`message:${runId}`, "user", "Report outages only."],
          [`message:${runId}:reply`, "assistant", reply],
        ] as const) {
          yield* store.apply({
            id: EventId.make(`event:${id}`),
            type: "message.updated",
            threadId,
            occurredAt: old,
            payload: {
              createdBy: "agent",
              creationSource: "server",
              id: MessageId.make(id),
              threadId,
              runId,
              nodeId: null,
              role,
              text,
              attachments: [],
              streaming: false,
              ...(role === "user" ? { scheduledTaskId: ScheduledTaskId.make("task:check") } : {}),
              createdAt: old,
              updatedAt: old,
            },
          });
        }
      }
      const candidates = yield* store.getSettlementCandidates();
      const shell = yield* store.getShellSnapshot({ location: "active" });
      const eligible = candidates.filter((thread) =>
        AutoSettlement.isAutoSettlementCandidate(thread, DateTime.toEpochMillis(now)),
      );
      assert.deepEqual(
        new Set(eligible.map((thread) => thread.id)),
        new Set([
          idle,
          unsettled,
          completed,
          woke,
          background,
          persistent,
          rolledBack,
          ...checks.values(),
        ]),
      );
      assert.deepEqual(
        candidates.filter((thread) => thread.latestRunQuiet).map((thread) => thread.id),
        [checks.get("quiet-check")],
      );
      assert.deepEqual(
        new Set(eligible.map((thread) => thread.id)),
        new Set(
          shell.threads
            .filter((thread) =>
              AutoSettlement.isAutoSettlementCandidate(thread, DateTime.toEpochMillis(now)),
            )
            .map((thread) => thread.id),
        ),
      );
      for (const candidate of candidates) {
        const expected = shell.threads.find((thread) => thread.id === candidate.id)!;
        assert.deepEqual(candidate.pendingBackgroundTasks, expected.pendingBackgroundTasks);
        const memory = ProjectionStore.threadShellFromProjection(
          yield* store.getThreadProjection(candidate.id),
        );
        assert.deepEqual(
          [expected.latestRunQuiet, memory.latestRunQuiet],
          [candidate.latestRunQuiet, candidate.latestRunQuiet],
        );
        const settings = {
          nowMs: DateTime.toEpochMillis(now),
          autoSettleAfterDays: 7,
        };
        assert.deepEqual(
          AutoSettlement.resolveAutoSettlementAt({ ...settings, thread: candidate }),
          AutoSettlement.resolveAutoSettlementAt({
            ...settings,
            thread: {
              ...expected,
              latestResumingMessageAt: candidate.latestResumingMessageAt,
            },
          }),
        );
      }
      assert.equal(
        DateTime.formatIso((yield* store.getThread(completed)).createdAt),
        DateTime.formatIso(old),
      );
      assert.equal(
        (yield* store.getThread(ThreadId.make("missing")).pipe(Effect.flip))._tag,
        "ProjectionStoreThreadNotFoundError",
      );
    }).pipe(Effect.provide(layerSql)),
);

it.effect("sql: a shared provider session stopping does not restart a finished child's clock", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const parent = yield* createThread("session-parent");
    const child = yield* createThread("session-child", { parentThreadId: parent });
    yield* createRun(child);
    const providerSessionId = ProviderSessionId.make("provider-session:codex:shared");
    for (const [type, status] of [
      ["provider-session.attached", "ready"],
      ["provider-session.updated", "stopped"],
    ] as const) {
      yield* store.apply({
        id: EventId.make(`event:settlement:session:${status}`),
        type,
        threadId: child,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: providerSessionId,
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId,
          status,
          cwd: "/repo",
          model: null,
          capabilities: CodexProviderCapabilities,
          createdAt: old,
          updatedAt: now,
          lastError: null,
        },
      });
    }

    const [candidate] = yield* store.getSettlementCandidates(child);
    assert.isDefined(candidate);
    assert.deepEqual(
      resolveFinishedChildSettlementAt({
        thread: candidate!,
        nowMs: DateTime.toEpochMillis(now),
        afterHours: 12,
      }),
      old,
    );
  }).pipe(Effect.provide(layerSql)),
);

// regression: #18386
it.effect("sql: blocked tool calls hold settlement until the user opens the thread", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const denied = yield* createThread("denied");
    const deniedRun = yield* createRun(denied, "completed", 1, { permissionDenied: true });
    const held = yield* createThread("denied-held-successor");
    const heldBehind = yield* createRun(held, "completed", 1, { permissionDenied: true });
    yield* createRun(held, "queued", 2, { queueHeld: true });
    const opened = yield* createThread("denied-opened", { lastVisitedAt: old });
    yield* createRun(opened, "completed", 1, { permissionDenied: true });
    const reopened = yield* createThread("denied-visited-before", {
      lastVisitedAt: DateTime.subtract(old, { minutes: 1 }),
    });
    yield* createRun(reopened, "completed", 1, { permissionDenied: true });
    const answered = yield* createThread("denied-answered");
    yield* createRun(answered, "completed", 1, { permissionDenied: true });
    const answer = yield* createRun(answered, "completed", 2);

    const captain = yield* createThread("captain", {
      captain: { promotedAt: DateTime.formatIso(old) },
    });

    const candidates = yield* store.getSettlementCandidates();
    // The sweep skips captains, so it has to be able to tell.
    assert.isDefined(candidates.find((thread) => thread.id === captain)?.captain);
    const settles = (threadId: ThreadId) =>
      ThreadSettlementService.resolveAutoSettlementAt({
        thread: candidates.find((thread) => thread.id === threadId)!,
        pullRequest: null,
        nowMs: DateTime.toEpochMillis(now),
        autoSettleAfterDays: 7,
        autoSettleOnMerge: false,
      }) !== null;
    assert.deepEqual([denied, held, reopened, opened, answered].map(settles), [
      false,
      false,
      false,
      true,
      true,
    ]);
    // A delegated thread's outcome goes to its parent, so nobody has to open it.
    const blocked = candidates.find((thread) => thread.id === denied)!;
    const lineage = { ...blocked.lineage, relationshipToParent: "subagent" as const };
    assert.isTrue(
      ThreadSettlementService.isAutoSettlementCandidate(
        { ...blocked, lineage },
        DateTime.toEpochMillis(now),
      ),
    );

    const { threads } = yield* store.getShellSnapshot({ location: "active" });
    for (const [threadId, runId, permissionDenied] of [
      [denied, deniedRun, true],
      [held, heldBehind, true],
      [answered, answer, false],
    ] as const) {
      const memory = ProjectionStore.threadShellFromProjection(
        yield* store.getThreadProjection(threadId),
      );
      for (const shell of [threads.find((thread) => thread.id === threadId)!, memory]) {
        assert.equal(shell.latestRunId, runId);
        assert.equal(shell.latestRunPermissionDenied, permissionDenied);
      }
    }
  }).pipe(Effect.provide(layerSql)),
);

const pullRequestLink = (number: number) => ({
  host: "github.com",
  repository: "owner/repository",
  number,
  url: `https://github.com/owner/repository/pull/${number}`,
  source: "manual" as const,
  linkedAt: DateTime.formatIso(old),
  snapshot: null,
  stack: null,
});

it.effect("a shared branch lookup settles only threads that linked the PR before merge", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(now));
    const staleLookup = yield* Deferred.make<void>();
    const mergedLookup = yield* Deferred.make<void>();
    let stale = true;
    const mergedAt = DateTime.formatIso(DateTime.subtract(now, { hours: 2 }));
    const link = {
      ...pullRequestLink(42),
      source: "agent" as const,
      snapshot: {
        state: "merged" as const,
        title: "Branch change",
        headBranch: "feature",
        baseBranch: "main",
        isDraft: false,
        updatedAt: mergedAt,
        syncedAt: mergedAt,
        mergedAt,
      },
    };
    const dependencies = Layer.mergeAll(
      PendingSettleScripts.layer,
      pullRequestServiceTestLayer(),
      gitManagerTestLayer({
        branchPullRequest: () =>
          Deferred.succeed(stale ? staleLookup : mergedLookup, undefined).pipe(
            Effect.as({
              number: link.number,
              url: link.url,
              repositoryKey: `${link.host}/${link.repository}`,
              title: link.snapshot.title,
              headRef: "feature",
              baseRef: "main",
              updatedAt: mergedAt,
              ...(stale
                ? {
                    state: "closed" as const,
                    closedAt: DateTime.formatIso(DateTime.subtract(now, { hours: 3 })),
                  }
                : { state: "merged" as const, mergedAt }),
            }),
          ),
      }),
    ).pipe(
      Layer.provideMerge(
        makeMcpTestBaseLayer({
          settings: {
            sidebarAutoSettleOnMerge: false,
            sidebarAutoSettleAfterDays: 30,
            sidebarAutoSettleKeepPullRequests: true,
          },
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const fs = yield* FileSystem.FileSystem;
      yield* projects.create({
        projectId: ProjectId.make("project:settlement"),
        commandId: CommandId.make("settlement:project"),
        title: "Fork",
        workspaceRoot: yield* fs.makeTempDirectoryScoped(),
      });
      const unlinked = yield* createThread("unlinked");
      const owner = yield* createThread("owner", { pullRequests: [link] });
      const held = yield* createThread("held", { pullRequests: [link] });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const canceled = { ...link, number: 43, url: pullRequestLink(43).url };
      const choose = (settleThread: boolean | null, pullRequests: ReadonlyArray<typeof link>) =>
        orchestrator.dispatch({
          type: "thread.pull-request.merge-settlement",
          commandId: CommandId.make(`merge-choice-${settleThread}-${pullRequests.length}`),
          threadId: held,
          pullRequests,
          settleThread,
        });
      yield* choose(null, [link]);
      yield* choose(false, [link]);
      yield* choose(true, [canceled]);
      yield* choose(null, [link, canceled]);
      assert.deepEqual(Object.values((yield* store.getThread(held)).settleOnMerge ?? {}), [false]);
      const missingTime = yield* createThread("missing-time", {
        pullRequests: [{ ...link, snapshot: { ...link.snapshot, mergedAt: null } }],
      });
      const late = yield* createThread("late", {
        pullRequests: [{ ...link, linkedAt: DateTime.formatIso(now) }],
      });
      const other = yield* createThread("other", {
        pullRequests: [
          {
            ...link,
            repository: "other/repository",
            url: "https://github.com/other/repository/pull/42",
          },
        ],
      });
      const unfinished = yield* createThread("unfinished", {
        pullRequests: [link, pullRequestLink(43)],
      });
      const stack = yield* createThread("stack", {
        settledOverride: "active",
        snoozedAt: DateTime.subtract(now, { hours: 1 }),
        snoozedUntil: DateTime.add(now, { hours: 1 }),
        pullRequests: [
          link,
          {
            ...pullRequestLink(43),
            source: "stack",
            snapshot: {
              ...link.snapshot,
              headBranch: "next",
              baseBranch: "feature",
              mergedAt: DateTime.formatIso(now),
            },
          },
        ],
      });
      const service = yield* ThreadSettlementService.make;
      yield* service.start();
      yield* Deferred.await(staleLookup);
      yield* service.drain;
      // A cached close before a reopen and merge must not bypass the merge setting.
      assert.isNull((yield* store.getThread(owner)).settledAt);

      stale = false;
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({ sidebarAutoSettleOnMerge: true });
      yield* Deferred.await(mergedLookup);
      yield* service.drain;
      const ids = [unlinked, owner, held, missingTime, late, other, unfinished, stack];
      const settled = yield* Effect.filter(ids, (id) =>
        store.getThread(id).pipe(Effect.map((thread) => thread.settledAt !== null)),
      );
      assert.deepEqual(settled, [owner, missingTime, stack]);
    }).pipe(Effect.provide(dependencies));
  }),
);

it.effect("sql: lists only active threads with pull request links, oldest first", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* createThread("no-links");
    yield* createThread("empty-links", { pullRequests: [] });
    const archived = yield* createThread("archived-link", {
      archivedAt: old,
      pullRequests: [pullRequestLink(1)],
    });
    const settled = yield* createThread("settled-link", {
      settledOverride: "settled",
      settledAt: old,
      updatedAt: DateTime.subtract(now, { days: 12 }),
      pullRequests: [pullRequestLink(2)],
    });
    const open = yield* createThread("open-link", {
      pullRequests: [pullRequestLink(3), pullRequestLink(4)],
    });

    const statements: Array<string> = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (endTime, exit) => {
          end(endTime, exit);
          const query = span.attributes.get("db.query.text");
          if (typeof query === "string") statements.push(query);
        };
        return span;
      },
    });
    const threads = yield* store.getThreadsWithPullRequests().pipe(Effect.withTracer(tracer));
    const withArchived = yield* store
      .getThreadsWithPullRequests(undefined, { includeArchived: true })
      .pipe(Effect.withTracer(tracer));
    const sweepQueries = statements.filter((statement) =>
      statement.includes("FROM orchestration_v2_projection_threads"),
    );
    assert.lengthOf(sweepQueries, 2);
    const sql = yield* SqlClient.SqlClient;
    // Both sweeps walk the pull request index in order instead of scanning and sorting every thread.
    for (const sweepQuery of sweepQueries) {
      const plan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${sweepQuery}`,
      ))
        .map((row) => row.detail)
        .join("\n");
      assert.include(plan, "orchestration_v2_projection_threads_pull_requests_idx");
      assert.notInclude(plan, "TEMP B-TREE");
    }
    assert.deepEqual(
      threads.map((thread) => [thread.id, thread.settledOverride, thread.pullRequests?.length]),
      [
        [settled, "settled", 1],
        [open, null, 2],
      ],
    );
    assert.deepEqual(
      (yield* store.getThreadsWithPullRequests(open)).map((thread) => thread.id),
      [open],
    );
    assert.deepEqual(
      withArchived.map((thread) => thread.id),
      [settled, archived, open],
    );
  }).pipe(Effect.provide(layerSql)),
);

it.effect("sql: pull request sweeps decode only threads written since the last read", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const unchanged = yield* createThread("sweep-unchanged", {
      pullRequests: [pullRequestLink(1)],
    });
    const changed = yield* createThread("sweep-changed", { pullRequests: [pullRequestLink(2)] });
    const archived = yield* createThread("sweep-archived", {
      archivedAt: old,
      pullRequests: [pullRequestLink(3)],
    });
    const byId = (threads: ReadonlyArray<ProjectionStore.ProjectionThreadPullRequests>) =>
      new Map(threads.map((thread) => [thread.id, thread]));

    const first = byId(yield* store.getThreadsWithPullRequests());
    const withArchived = byId(
      yield* store.getThreadsWithPullRequests(undefined, { includeArchived: true }),
    );
    // The other variant reuses rows it shares with the active read.
    assert.strictEqual(withArchived.get(unchanged), first.get(unchanged));
    assert.isDefined(withArchived.get(archived));

    yield* createThread("sweep-changed", {
      pullRequests: [pullRequestLink(2), pullRequestLink(4)],
    });
    const sweepSpans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        if (span.name === "ProjectionStore.getThreadsWithPullRequests") sweepSpans.push(span);
        return span;
      },
    });
    const second = byId(yield* store.getThreadsWithPullRequests().pipe(Effect.withTracer(tracer)));
    assert.deepEqual(
      [
        "orchestration_v2.projection_row_count",
        "orchestration_v2.decode_cache_hit_count",
        "orchestration_v2.decode_cache_miss_count",
      ].map((key) => sweepSpans[0]?.attributes.get(key)),
      [2, 1, 1],
    );
    assert.strictEqual(second.get(unchanged), first.get(unchanged));
    assert.notStrictEqual(second.get(changed), first.get(changed));
    assert.deepEqual(
      second.get(changed)?.pullRequests?.map((link) => link.number),
      [2, 4],
    );
  }).pipe(Effect.provide(layerSql)),
);

it.effect.each([["sql", layerSql]] as const)(
  "%s: descendant activity includes child chats, delegated subagents and monitoring",
  ([, testLayer]) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const parent = yield* createThread("parent");
      const child = yield* createThread("child", { parentThreadId: parent });
      const subagent = yield* createThread("delegated", {
        parentThreadId: null,
        lineage: { rootThreadId: parent, parentThreadId: child, relationshipToParent: "subagent" },
      });
      yield* createRun(parent);
      yield* createRun(child);
      yield* createRun(subagent, "queued");
      assert.isTrue(yield* store.hasActiveDescendants(parent));
      yield* createRun(subagent, "completed");
      assert.isFalse(yield* store.hasActiveDescendants(parent));
      yield* createItem(subagent, yield* createRun(subagent, "completed", 2), "running");
      assert.isTrue(yield* store.hasActiveDescendants(parent));
      yield* createItem(subagent, RunId.make(`run:${subagent}:2`), "completed");
      assert.isFalse(yield* store.hasActiveDescendants(parent));
      const candidates = yield* store.getSettlementCandidates();
      const own = candidates.find((thread) => thread.id === subagent)!;
      assert.deepEqual(own.latestBackgroundActivityAt, old);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("sql: lists threads settled before the cutoff for auto-archive, oldest first", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const settled = (days: number) => ({
      settledOverride: "settled" as const,
      settledAt: DateTime.subtract(now, { days }),
    });
    const oldest = yield* createThread("archive-oldest", settled(30));
    const due = yield* createThread("archive-due", settled(12));
    yield* createThread("archive-recent", settled(3));
    yield* createThread("archive-active", { settledOverride: "active" });
    yield* createThread("archive-archived", { ...settled(30), archivedAt: old });
    yield* createThread("archive-pinned", { ...settled(30), pinnedAt: old });
    yield* createThread("archive-opted-out", { ...settled(30), autoSettleDisabledAt: old });
    yield* createRun(yield* createThread("archive-running", settled(30)), "running");
    // A parent waits for its child chats to settle; an idle subagent never holds it.
    const waitingParent = yield* createThread("archive-waiting-parent", settled(30));
    yield* createThread("archive-open-child", { parentThreadId: waitingParent });
    const parent = yield* createThread("archive-parent", settled(20));
    const child = yield* createThread("archive-settled-child", {
      ...settled(20),
      parentThreadId: parent,
    });
    const subagent = yield* createThread("archive-subagent", {
      ...settled(30),
      parentThreadId: parent,
      lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "subagent" },
    });
    yield* createRun(subagent, "completed");
    // A schedule that still runs into the thread keeps it; a paused one does not.
    const sql = yield* SqlClient.SqlClient;
    const schedule = (taskId: string, threadId: string, enabled: number) =>
      sql`INSERT INTO scheduled_tasks ${sql.insert({
        task_id: taskId,
        title: taskId,
        prompt: "Check in",
        enabled,
        schedule_json: '{"type":"cron","expression":"0 9 1 * *","timezone":"UTC"}',
        project_id: "project-1",
        thread_id: threadId,
        workspace_strategy_json: '{"type":"root"}',
        model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_by: "agent",
        creation_source: "mcp",
        created_at: DateTime.formatIso(old),
        updated_at: DateTime.formatIso(old),
        next_run_at: null,
        last_run_at: null,
        last_run_status: "never",
        last_run_error: null,
        run_count: 0,
      })}`;
    yield* schedule("monthly", yield* createThread("archive-scheduled", settled(30)), 1);
    const pausedSchedule = yield* createThread("archive-paused-schedule", settled(25));
    yield* schedule("paused", pausedSchedule, 0);

    const settledBefore = DateTime.subtract(now, { days: 10 });
    const candidates = yield* store.getAutoArchiveCandidates({ settledBefore, limit: 10 });
    assert.deepEqual(
      candidates.map((thread) => thread.id),
      [oldest, pausedSchedule, parent, child, due],
    );
    assert.deepEqual(
      (yield* store.getAutoArchiveCandidates({ settledBefore, limit: 1 })).map(
        (thread) => thread.id,
      ),
      [oldest],
    );
    yield* createRun(subagent, "running", 2);
    assert.notInclude(
      (yield* store.getAutoArchiveCandidates({ settledBefore, limit: 10 })).map(
        (thread) => thread.id,
      ),
      parent,
    );
  }).pipe(Effect.provide(layerSql)),
);

it.effect("sql: a native subagent that went idle after reporting back can settle", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const parent = yield* createThread("native-idle-parent");
    const child = yield* createThread("native-idle-child", {
      lineage: { parentThreadId: parent, relationshipToParent: "subagent", rootThreadId: parent },
    });
    const ids = () =>
      store.getSettlementCandidates().pipe(Effect.map((rows) => rows.map((row) => row.id)));
    const taskId = NodeId.make("node:native-idle-task");
    for (const completedAt of [null, old]) {
      yield* store.apply({
        id: EventId.make(`event:settlement:native-idle-task:${completedAt === null}`),
        type: "subagent.updated",
        threadId: parent,
        nodeId: taskId,
        driver: ProviderDriverKind.make("antigravity"),
        providerInstanceId,
        occurredAt: now,
        payload: {
          id: taskId,
          threadId: parent,
          runId: null,
          parentNodeId: NodeId.make("node:native-idle-parent"),
          origin: "provider_native",
          createdBy: "agent",
          driver: ProviderDriverKind.make("antigravity"),
          providerInstanceId,
          providerThreadId: null,
          childThreadId: child,
          nativeTaskRef: null,
          prompt: "Research the bug",
          title: null,
          model: null,
          status: "idle",
          result: "Found it.",
          startedAt: old,
          completedAt,
          updatedAt: now,
        },
      });
      if (completedAt === null) assert.deepEqual(yield* ids(), [parent]);
    }
    assert.deepEqual(new Set(yield* ids()), new Set([parent, child]));
  }).pipe(Effect.provide(layerSql)),
);

it.effect("sql: settlement candidate sweep walks active shell index without temp sort", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* createThread("archived-thread", { archivedAt: old });
    yield* createThread("settled-thread", { settledOverride: "settled", settledAt: old });
    yield* createThread("pinned-thread", { pinnedAt: old });
    const older = yield* createThread("eligible-older", { updatedAt: old });
    const newer = yield* createThread("eligible-newer", { updatedAt: now });

    const statements: Array<string> = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (endTime, exit) => {
          end(endTime, exit);
          const query = span.attributes.get("db.query.text");
          if (typeof query === "string") statements.push(query);
        };
        return span;
      },
    });
    const sweep = yield* store.getSettlementCandidates().pipe(Effect.withTracer(tracer));
    const single = yield* store.getSettlementCandidates(newer).pipe(Effect.withTracer(tracer));

    const candidateQueries = statements.filter((statement) =>
      statement.includes("FROM orchestration_v2_projection_threads t"),
    );
    assert.lengthOf(candidateQueries, 2);

    const sql = yield* SqlClient.SqlClient;
    const sweepPlan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${candidateQueries[0]!}`,
    ))
      .map((row) => row.detail)
      .join("\n");
    assert.include(sweepPlan, "orchestration_v2_projection_threads_active_shell_idx");
    assert.notInclude(sweepPlan, "TEMP B-TREE");

    const singlePlan = (yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${candidateQueries[1]!}`,
      [newer],
    ))
      .map((row) => row.detail)
      .join("\n");
    assert.include(singlePlan, "SEARCH t USING INDEX");
    assert.notInclude(singlePlan, "TEMP B-TREE");

    assert.deepEqual(
      sweep.map((thread) => thread.id),
      [older, newer],
    );
    assert.deepEqual(
      single.map((thread) => thread.id),
      [newer],
    );
  }).pipe(Effect.provide(layerSql)),
);

it.effect("auto-settle keeps a watched pull request and its held wake", () =>
  Effect.gen(function* () {
    // Set before the layer builds, or its periodic work replays every tick up to now.
    yield* TestClock.setTime(DateTime.toEpochMillis(now));
    yield* Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const watch = {
        startedAt: DateTime.formatIso(old),
        headSha: "abc123",
        failedChecks: [],
        passed: false,
        passedChecks: [],
        remarksThrough: DateTime.formatIso(old),
        remarkIds: [],
        conflicting: false,
        wakes: 0,
      };
      const threadId = yield* createThread("auto-settle-watched", {
        pullRequests: [{ ...pullRequestLink(42), watch }],
      });
      yield* createRun(threadId, "completed", 1);
      const wakeRunId = yield* createRun(threadId, "queued", 2, { queueHeld: true });
      yield* store.apply({
        id: EventId.make(`event:message:${wakeRunId}`),
        type: "message.updated",
        threadId,
        occurredAt: old,
        payload: {
          createdBy: "agent",
          creationSource: "server",
          id: MessageId.make(`message:${wakeRunId}`),
          threadId,
          runId: wakeRunId,
          nodeId: null,
          role: "user",
          text: "Automatic wake",
          attachments: [],
          streaming: false,
          scheduledTaskId: ScheduledTaskId.make("task:watched"),
          createdAt: old,
          updatedAt: old,
        },
      });

      const rejected = yield* orchestrator
        .dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make("auto-settle:watched"),
          threadId,
          snapshotAt: (yield* store.getThread(threadId)).updatedAt,
          settledAt: old,
        })
        .pipe(Effect.flip);
      assert.instanceOf(rejected, Orchestrator.OrchestratorDispatchError);

      const projection = yield* store.getThreadProjection(threadId);
      assert.isNull(projection.thread.settledOverride);
      assert.isDefined(projection.thread.pullRequests?.[0]?.watch);
      assert.equal(projection.runs.find((run) => run.id === wakeRunId)?.status, "queued");
    }).pipe(Effect.provide(makeMcpTestBaseLayer()));
  }),
);
