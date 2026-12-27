import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  agentParentOverrideApplied,
  selectScheduledWakeThreadKeys,
  type AgentParentOverride,
  type AgentScheduledWake,
} from "./agents.ts";
import type { AtomCommandResult } from "./runtime.ts";
import type { EnvironmentThreadShell } from "./shell.ts";

/**
 * Keys of threads a scheduled task will wake later, so the board reads them as Waiting. Reads
 * every task, profile or not, from the shared per-environment subscription. The set keeps its
 * identity until a key changes: tasks also change on every run and edit.
 */
export function createScheduledWakeThreadKeysAtom<E>(input: {
  readonly serverConfigsAtom: () => Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly scheduledTasksAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<
    AsyncResult.AsyncResult<{ readonly tasks: ReadonlyArray<AgentScheduledWake["task"]> }, E>
  >;
}) {
  return Atom.make((get): ReadonlySet<string> => {
    const tasks: AgentScheduledWake[] = [];
    for (const [environmentId, config] of get(input.serverConfigsAtom())) {
      if (config.environment.capabilities.scheduledTasks !== true) continue;
      const snapshot = Option.getOrUndefined(
        AsyncResult.value(get(input.scheduledTasksAtom(environmentId))),
      );
      for (const task of snapshot?.tasks ?? []) tasks.push({ environmentId, task });
    }
    const next = selectScheduledWakeThreadKeys(tasks);
    const previous = Option.getOrNull(get.self<ReadonlySet<string>>());
    return previous?.size === next.size && [...next].every((key) => previous.has(key))
      ? previous
      : next;
  }).pipe(Atom.withLabel("scheduled-wake-thread-keys"));
}

interface PendingParent extends AgentParentOverride {
  /** The server accepted the change; the entry stays until the shell shows it. */
  readonly confirmed: boolean;
  /** Settles only its own entry, so a slow failure cannot undo a newer move. */
  readonly request: number;
}

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  `${thread.environmentId}:${thread.id}`;

/**
 * Parent changes a board shows before the server confirms them; apply `getSnapshot()` with
 * applyAgentParentOverrides. `move` sends the metadata command t3_set_thread_parent also
 * dispatches, and a failure falls back to the server's link.
 */
export function createAgentParentStore() {
  let pending: ReadonlyMap<string, PendingParent> = new Map();
  let requests = 0;
  const listeners = new Set<() => void>();
  const update = (change: (next: Map<string, PendingParent>) => void) => {
    const next = new Map(pending);
    change(next);
    pending = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => pending,
    /** Drops confirmed changes in `shown`, a snapshot, that the server's `threads` now have. */
    acknowledge: (
      threads: readonly EnvironmentThreadShell[],
      shown: ReadonlyMap<string, PendingParent>,
    ) => {
      if (shown.size === 0) return;
      const landed = threads.flatMap((thread) => {
        const key = keyOf(thread);
        const override = shown.get(key);
        return override?.confirmed &&
          pending.get(key) === override &&
          agentParentOverrideApplied(thread, override)
          ? [key]
          : [];
      });
      if (landed.length > 0) update((next) => landed.forEach((key) => next.delete(key)));
    },
    /** Nests `child` under `parent`, or with null removes it from its parent. */
    move: async <A, E>(
      child: EnvironmentThreadShell,
      parent: EnvironmentThreadShell | null,
      updateMetadata: (target: {
        readonly environmentId: EnvironmentId;
        readonly input: {
          readonly threadId: ThreadId;
          readonly parentThreadId: ThreadId | null;
          readonly parentEnvironmentId?: EnvironmentId;
        };
      }) => Promise<AtomCommandResult<A, E>>,
    ): Promise<AtomCommandResult<A, E>> => {
      const key = keyOf(child);
      const parentThreadId = parent?.id ?? null;
      const parentEnvironmentId =
        parent && parent.environmentId !== child.environmentId ? parent.environmentId : null;
      const request = (requests += 1);
      update((next) =>
        next.set(key, { parentThreadId, parentEnvironmentId, confirmed: false, request }),
      );
      const result = await updateMetadata({
        environmentId: child.environmentId,
        input: {
          threadId: child.id,
          parentThreadId,
          ...(parentEnvironmentId === null ? {} : { parentEnvironmentId }),
        },
      });
      update((next) => {
        const entry = next.get(key);
        if (entry?.request !== request) return;
        if (result._tag === "Failure") next.delete(key);
        else next.set(key, { ...entry, confirmed: true });
      });
      return result;
    },
  };
}
