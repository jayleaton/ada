import { resolveProjectScripts, settleProjectScript } from "@t3tools/shared/projectScripts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  CommandId,
  type ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import {
  isAutoArchiveDue,
  resolveAutoSettlementAt,
  resolveFinishedChildSettlementAt,
} from "./autoSettlement.ts";

const DAY_MS = 24 * 60 * 60 * 1_000;
// Bounds the backlog a first sweep archives at once; the rest follow on later sweeps.
const AUTO_ARCHIVE_BATCH = 100;
const SETTLE_SCRIPT_SLOT_TIMEOUT = "5 minutes";

function toMillis(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

/**
 * Another open thread in the worktree may still need what a settle script tears down, so only the
 * last one to leave runs it. Children that leave cleanup to a parent there, archived or not, don't
 * hold it back.
 */
export function worktreeUsedByOtherThread(
  threadId: ThreadId,
  worktree: {
    readonly threads: ReadonlyArray<
      Pick<OrchestrationV2ThreadShell, "id" | "settledOverride" | "lineage">
    >;
    readonly archivedThreads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>;
  },
): boolean {
  const ids = new Set([...worktree.threads, ...worktree.archivedThreads].map(({ id }) => id));
  return worktree.threads.some(
    (other) =>
      other.id !== threadId &&
      other.settledOverride !== "settled" &&
      (other.lineage.parentThreadId === null || !ids.has(other.lineage.parentThreadId)),
  );
}

export class ThreadSettlementServiceV2 extends Context.Service<
  ThreadSettlementServiceV2,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadSettlementService/ThreadSettlementServiceV2") {}

/** Identity of age settings; unrelated edits do not trigger a sweep. */
function autoSettlementSettingsKey(settings: import("@t3tools/contracts").ServerSettings): string {
  return JSON.stringify([
    settings.autoArchiveSettledAfterDays,
    settings.autoSettleFinishedChildrenAfterHours,
    settings.sidebarAutoSettleAfterDays,
    settings.sidebarAutoSettleKeepPullRequests,
    Object.entries(settings.projectSettingsOverrides)
      .filter(
        ([, entry]) =>
          entry.sidebarAutoSettleAfterDays !== undefined ||
          entry.sidebarAutoSettleKeepPullRequests !== undefined,
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([projectId, entry]) => [
        projectId,
        entry.sidebarAutoSettleAfterDays,
        entry.sidebarAutoSettleKeepPullRequests ?? "inherit",
      ]),
  ]);
}

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const terminals = yield* TerminalManager.TerminalManager;
  const projectScripts = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  // Settling a settled thread re-emits thread.settled with the same settledAt,
  // so this keeps the settle action to one run per settlement.
  const settleActionRunAt = new Map<ThreadId, number>();

  const archiveSweep = Effect.fn("ThreadSettlementServiceV2.archiveSweep")(function* () {
    const afterDays = (yield* settingsService.getSettings).autoArchiveSettledAfterDays;
    if (afterDays <= 0) return;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const threads = yield* projections
      .getAutoArchiveCandidates({
        settledBefore: DateTime.makeUnsafe(nowMs - afterDays * DAY_MS),
        limit: AUTO_ARCHIVE_BATCH,
      })
      .pipe(NodeSqliteClient.readOnlyBackground);
    // Serial: each archive is its own command and event, so a backlog trickles to clients.
    yield* Effect.forEach(
      threads,
      (thread) =>
        Effect.gen(function* () {
          if (!isAutoArchiveDue(thread, { nowMs, afterDays })) return;
          if (yield* projections.hasActiveDescendants(thread.id)) return;
          yield* orchestrator.dispatch({
            type: "thread.auto-archive",
            commandId: CommandId.make(`server:auto-archive:${thread.id}:${yield* random.uuidV4()}`),
            threadId: thread.id,
            snapshotAt: thread.updatedAt,
          });
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("automatic thread archiving skipped", {
                threadId: thread.id,
                cause: Cause.pretty(cause),
              }),
          ),
        ),
      { discard: true },
    );
  });

  const sweep = Effect.fn("ThreadSettlementServiceV2.sweep")(function* (threadId?: ThreadId) {
    // Archiving reads only settled threads, so it runs on the periodic sweep alone.
    if (threadId === undefined)
      yield* archiveSweep().pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("automatic thread archiving sweep failed", {
              cause: Cause.pretty(cause),
            }),
        ),
      );
    const settings = yield* settingsService.getSettings;
    const enabled = (days: number | null | undefined) => days != null && days > 0;
    if (
      !enabled(settings.autoSettleFinishedChildrenAfterHours) &&
      !enabled(settings.sidebarAutoSettleAfterDays) &&
      !Object.values(settings.projectSettingsOverrides).some((entry) =>
        enabled(entry.sidebarAutoSettleAfterDays),
      )
    )
      return;
    const threads = yield* projections
      .getSettlementCandidates(threadId)
      .pipe(NodeSqliteClient.readOnlyBackground);
    yield* Effect.forEach(
      threads,
      (thread) =>
        Effect.gen(function* () {
          const current = resolveProjectSettings(
            yield* settingsService.getSettings,
            thread.projectId,
          ).settings;
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          // The deadline is recomputed from persisted activity on every sweep, so a
          // restart neither loses nor restarts a child's clock.
          const finishedChildAt = resolveFinishedChildSettlementAt({
            thread,
            nowMs,
            afterHours: current.autoSettleFinishedChildrenAfterHours,
            autoSettleKeepPullRequests: current.sidebarAutoSettleKeepPullRequests,
          });
          const settledAt =
            finishedChildAt ??
            resolveAutoSettlementAt({
              thread,
              nowMs,
              autoSettleAfterDays: current.sidebarAutoSettleAfterDays,
              autoSettleKeepPullRequests: current.sidebarAutoSettleKeepPullRequests,
            });
          if (settledAt === null || (yield* projections.hasActiveDescendants(thread.id))) return;
          // A terminal still running a program keeps its thread open; a later sweep settles it.
          if (yield* terminals.hasActiveSubprocess({ threadId: thread.id })) return;
          // Age settlement belongs to this card alone: child chats and subagents
          // retain their own clocks. A finished child settles like a manual settle,
          // taking its sub-runs along; its parent is never touched.
          yield* orchestrator.dispatch({
            type: "thread.auto-settle",
            commandId: CommandId.make(`server:auto-settle:${thread.id}:${yield* random.uuidV4()}`),
            threadId: thread.id,
            snapshotAt: thread.updatedAt,
            settledAt,
            ...(finishedChildAt === null ? {} : { reason: "finished-child" as const }),
          });
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("automatic thread settlement skipped", {
                threadId: thread.id,
                cause: Cause.pretty(cause),
              }),
          ),
        ),
      { concurrency: 8, discard: true },
    );
  });
  const worker = yield* makeDrainableWorker((threadId: ThreadId | undefined) =>
    sweep(threadId).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("automatic thread settlement sweep failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );

  // Settle scripts run one at a time: a script may clean up across the repository, and a burst of
  // settlements (a restart sweep, a bulk settle) would otherwise start one shell per thread at once.
  const settleScriptRuns = yield* FiberSet.make<void>();
  const settleScriptSlot = yield* Semaphore.make(1);
  const pendingSettleScripts = yield* PendingSettleScripts.PendingSettleScripts;
  // Scripts waiting for the last open thread in their worktree, bound to that worktree.
  const heldSettleScripts = new Map<
    ThreadId,
    { readonly worktreePath: string; readonly settledAt: DateTime.Utc }
  >();

  // Skip settle scripts in shared checkouts where other threads may still work.
  const runSettleScript = Effect.fn("ThreadSettlementServiceV2.runSettleScript")(
    function* (threadId: ThreadId, queuedAt: DateTime.Utc) {
      // Leaving the script queued instead runs it again after a restart.
      const dequeue = pendingSettleScripts.settle(threadId, queuedAt);
      const held = heldSettleScripts.get(threadId);
      const heldIn =
        held !== undefined && DateTime.Equivalence(held.settledAt, queuedAt)
          ? held.worktreePath
          : undefined;
      // Cleared before the queue check: a newer settlement leaves this one unqueued but still held.
      if (heldIn !== undefined) heldSettleScripts.delete(threadId);
      // Another thread's script in the same worktree already covered this one.
      if (!pendingSettleScripts.isQueued(threadId, queuedAt)) return;
      // Read the thread once the slot is held: it may have re-engaged, moved or gone while queued.
      const queued = yield* projections.getThread(threadId);
      if (queued.deletedAt !== null || queued.settledOverride !== "settled") return yield* dequeue;
      const worktreePath = queued.worktreePath;
      if (worktreePath === null) return yield* dequeue;
      // A held script tears down the worktree that held it, never the one its thread moved to.
      if (heldIn !== undefined && heldIn !== worktreePath) return yield* dequeue;
      // A move drops the queued row in its own write; a waiting run still finds it in memory.
      if (!(yield* pendingSettleScripts.isPersisted(threadId))) return yield* dequeue;
      if (!(yield* fileSystem.exists(worktreePath))) {
        yield* dequeue;
        // A settle script that tears something down would otherwise be skipped with no trace.
        const project = Option.getOrUndefined(yield* projectStore.getShell(queued.projectId));
        if (
          project !== undefined &&
          settleProjectScript(resolveProjectScripts(yield* settingsService.getSettings, project))
        ) {
          yield* Effect.logWarning(
            "settle script skipped: the thread's worktree no longer exists",
            { threadId, worktreePath },
          );
        }
        return;
      }
      // Recheck after worktree I/O; only live, settled threads may run scripts.
      const thread = yield* projections.getThread(threadId);
      if (thread.deletedAt !== null || thread.settledOverride !== "settled") return yield* dequeue;
      if (thread.worktreePath !== worktreePath) return yield* dequeue;
      const settledAt = thread.settledAt;
      const settledAtMs = toMillis(settledAt);
      if (settledAt === null || settledAtMs === null) return yield* dequeue;
      // The run that started this settlement's script dequeues it once its command is written.
      if (settleActionRunAt.get(threadId) === settledAtMs) return;
      // The parent's worktree belongs to the parent; shared-worktree children
      // (subagents, forks, side chats) skip duplicate cleanup there.
      if (thread.lineage.parentThreadId !== null) {
        const parent = yield* projections.getThread(thread.lineage.parentThreadId).pipe(
          Effect.catchTags({
            ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
          }),
        );
        if (parent?.worktreePath === worktreePath) return yield* dequeue;
      }
      const worktree = yield* projections.getShellSnapshot({ worktreePath });
      // Stays queued: the last thread to leave the worktree retries it.
      if (worktreeUsedByOtherThread(threadId, worktree)) {
        heldSettleScripts.set(threadId, { worktreePath, settledAt: queuedAt });
        return;
      }
      const run = yield* projectScripts.runForThread({
        threadId,
        projectId: thread.projectId,
        worktreePath,
        trigger: "settle",
        observeCompletion: {},
      });
      settleActionRunAt.set(threadId, settledAtMs);
      yield* (
        run.status === "started"
          ? (run.commandWritten ?? Effect.succeed(true))
          : Effect.succeed(true)
      ).pipe(
        // An unwritten command stays queued: a re-emitted settlement or a restart retries it.
        Effect.flatMap((written) =>
          written
            ? // The script that ran is for the thread's current settlement, which may be newer.
              pendingSettleScripts.settle(threadId, settledAt).pipe(
                Effect.andThen(
                  Effect.forEach(
                    [...worktree.threads, ...worktree.archivedThreads],
                    (other) => {
                      if (
                        other.id === threadId ||
                        other.settledAt === null ||
                        !pendingSettleScripts.isQueued(other.id, other.settledAt)
                      ) {
                        return Effect.void;
                      }
                      // Covered like its own run: a repeated settle event must not queue it again.
                      settleActionRunAt.set(other.id, DateTime.toEpochMillis(other.settledAt));
                      heldSettleScripts.delete(other.id);
                      return pendingSettleScripts.settle(other.id, other.settledAt);
                    },
                    { discard: true },
                  ),
                ),
              )
            : Effect.sync(() => {
                if (settleActionRunAt.get(threadId) === settledAtMs) {
                  settleActionRunAt.delete(threadId);
                }
              }),
        ),
        FiberSet.run(settleScriptRuns),
      );
      if (run.status === "started" && run.completion) {
        // Interrupting the completion closes the script's terminal, so only the wait is bounded:
        // a script that never finishes keeps running but stops holding back later settlements.
        const completion = yield* run.completion.pipe(Effect.forkDetach);
        const finished = yield* Fiber.await(completion).pipe(
          Effect.timeoutOption(SETTLE_SCRIPT_SLOT_TIMEOUT),
        );
        if (Option.isNone(finished)) {
          yield* Effect.logWarning("settle script still running; starting the next one", {
            threadId,
            worktreePath,
            terminalId: run.terminalId,
          });
        }
      }
    },
    (effect, threadId, queuedAt) =>
      effect.pipe(
        // A failure would fail again on every start; only a shutdown leaves the script queued.
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("running a settle script failed", {
              threadId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.andThen(pendingSettleScripts.settle(threadId, queuedAt))),
        ),
        settleScriptSlot.withPermits(1),
        pendingSettleScripts.track(threadId),
      ),
  );

  const cleanUpSettledThread = Effect.fn("ThreadSettlementServiceV2.cleanUpSettledThread")(
    function* (threadId: ThreadId) {
      const settled = yield* projections.getThread(threadId);
      if (settled.deletedAt !== null || settled.settledOverride !== "settled") return;
      const settledAt =
        settled.worktreePath !== null &&
        settled.settledAt !== null &&
        settleActionRunAt.get(threadId) !== toMillis(settled.settledAt) &&
        // Marking it here keeps storage cleanup off the worktree while its terminals close.
        (yield* pendingSettleScripts.enqueue(threadId, settled.settledAt))
          ? settled.settledAt
          : null;
      yield* terminals.closeOnSettle({ threadId });
      if (settledAt === null) return;
      yield* runSettleScript(threadId, settledAt).pipe(FiberSet.run(settleScriptRuns));
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("cleaning up a settled thread failed", {
              threadId,
              cause: Cause.pretty(cause),
            }),
        ),
      ),
  );

  // A thread that settles, archives, is deleted or moves may be the last one a held script waited
  // for. The event names only that thread's new state, so every held script re-checks its own worktree.
  const retryHeldSettleScripts = Effect.suspend(() =>
    Effect.forEach(
      [...heldSettleScripts],
      ([threadId, { settledAt }]) =>
        runSettleScript(threadId, settledAt).pipe(FiberSet.run(settleScriptRuns)),
      { discard: true },
    ),
  );

  const processEvent = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "thread.settled":
        return cleanUpSettledThread(event.threadId).pipe(Effect.andThen(retryHeldSettleScripts));
      case "thread.archived":
      case "thread.deleted":
      case "thread.metadata-updated":
        return retryHeldSettleScripts;
      case "thread.pull-request-link-updated":
      case "thread.pull-request-synced":
      case "thread.issue-synced":
      case "provider-session.detached":
        return worker.enqueue(event.threadId);
      case "provider-session.updated":
        return event.payload.status !== "starting" && event.payload.status !== "running"
          ? worker.enqueue(event.threadId)
          : Effect.void;
      case "run.updated":
        return ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
          event.payload.status,
        )
          ? worker.enqueue(event.threadId)
          : Effect.void;
      default:
        return Effect.void;
    }
  };

  const start: ThreadSettlementServiceV2["Service"]["start"] = Effect.fn(
    "ThreadSettlementServiceV2.start",
  )(function* () {
    const settingsChanges = yield* settingsService.subscribeChanges;
    const events = orchestrator.streamDomainEvents;
    const initialSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    let lastSettlementSettings = autoSettlementSettingsKey(initialSettings);
    // Settlements whose script had not started before the last stop.
    yield* forkParked(
      Effect.forEach(pendingSettleScripts.unstarted, (script) =>
        runSettleScript(script.threadId, script.settledAt).pipe(FiberSet.run(settleScriptRuns)),
      ),
    );
    yield* forkParked(
      Effect.gen(function* () {
        yield* worker.enqueue(undefined);
        yield* worker.drain;
      }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid),
    );
    yield* forkParked(
      Stream.runForEach(settingsChanges, (settings) => {
        const key = autoSettlementSettingsKey(settings);
        if (key === lastSettlementSettings) {
          return Effect.void;
        }
        lastSettlementSettings = key;
        return worker.enqueue(undefined);
      }),
    );
    yield* forkParked(
      Stream.runForEach(events, processEvent).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Thread settlement event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, drain: worker.drain } satisfies ThreadSettlementServiceV2["Service"];
});

export const layer = Layer.effect(ThreadSettlementServiceV2, make);
