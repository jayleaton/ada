import { planPinnedReorder, sortActiveThreadsByOrderKey } from "./threadSort.ts";
import { threadPullRequestSearchTerms } from "@t3tools/shared/threadPullRequests";
import { arrayElementsEqual } from "./entities.ts";
import { childStatusBucket } from "./childStatusCounts.ts";
import type { EnvironmentThreadShell } from "./shell.ts";
import {
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "./threadStatus.ts";
import { isSubagentThread } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { McpGatewayProfile } from "@t3tools/contracts/settings";

/** Palette an agent without its own color cycles through, matching the agent editor's swatches. */
export const agentColors = ["#f5b775", "#7bb5ff", "#b797ff", "#71d8bc", "#f293b7"];

/** Stable palette color for an agent, by its position in the full profile list. */
export function agentColorFor(
  profile: Pick<McpGatewayProfile, "profileId" | "color">,
  profiles: ReadonlyArray<Pick<McpGatewayProfile, "profileId">>,
): string {
  if (profile.color) return profile.color;
  const index = profiles.findIndex((item) => item.profileId === profile.profileId);
  return agentColors[(index < 0 ? 0 : index) % agentColors.length]!;
}

export function groupAgentThreads(
  profiles: ReadonlyArray<McpGatewayProfile>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
) {
  const groups = new Map<string, EnvironmentThreadShell[]>(
    profiles.map((profile) => [profile.profileId, []]),
  );
  const orphaned: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    if (!thread.profileSnapshot?.profileId) continue;
    (groups.get(thread.profileSnapshot.profileId) ?? orphaned).push(thread);
  }
  for (const group of [...groups.values(), orphaned]) {
    group.sort(
      (a, b) =>
        Number(a.settledAt !== null) - Number(b.settledAt !== null) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  }
  return { groups, orphaned };
}

/**
 * Unsettled chats that show on the Agents board, counted per agent and in total.
 * Ordinary chats without an agent are left out; threads of a removed agent still
 * count in the total.
 */
export function countActiveAgentThreads(threads: readonly EnvironmentThreadShell[]) {
  let total = 0;
  const byProfile = new Map<string, number>();
  for (const thread of threads) {
    const profileId = thread.profileSnapshot?.profileId;
    if (!profileId || thread.settledAt !== null) continue;
    total += 1;
    byProfile.set(profileId, (byProfile.get(profileId) ?? 0) + 1);
  }
  return { total, byProfile };
}

/**
 * Work outside a run's own turn: "working" while a run under it is doing its
 * work, "waiting" while the only thing left is a future wake, such as a
 * scheduled run or a child waiting on checks. See selectAgentRunPendingWork.
 */
export type AgentRunPendingWork = "working" | "waiting";

/**
 * The status a chat shows on the Agents board: the thread list's own, except that a chat with
 * nothing left to do itself still shows the work under it, or the wake it waits for.
 */
export function resolveAgentRunStatus(
  thread: EnvironmentThreadShell,
  pendingWork: AgentRunPendingWork | null = null,
): ThreadListStatus {
  const status = resolveThreadListRowStatus(thread);
  if (pendingWork === null || thread.settledAt !== null) return status;
  if (status !== "ready" && status !== "waiting") return status;
  return pendingWork;
}

/** `search` is already trimmed and lowercased; an empty search matches every chat. */
function matchesAgentSearch(thread: EnvironmentThreadShell, search: string) {
  return (
    !search ||
    [thread.title, ...threadPullRequestSearchTerms(thread)].some((term) =>
      term.toLocaleLowerCase().includes(search),
    )
  );
}

/** The workspace keeps completed chats visible until they are explicitly settled. */
export function selectAgentWorkspaceThreads(
  threads: readonly EnvironmentThreadShell[],
  profileId: string | null,
  query: string,
) {
  const search = query.trim().toLocaleLowerCase();
  const matches = threads
    .filter(
      (thread) =>
        (Boolean(thread.profileSnapshot?.profileId) || (profileId === null && search.length > 0)) &&
        (profileId === null || thread.profileSnapshot?.profileId === profileId) &&
        matchesAgentSearch(thread, search),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    active: sortActiveThreadsByOrderKey(matches.filter((thread) => thread.settledAt === null)),
    settled: matches.filter((thread) => thread.settledAt !== null),
  };
}

/** Explicit project selections must never fall back to a different workspace. */
export function resolveAgentTaskProject<T extends { environmentId: string; id: string }>(
  projects: ReadonlyArray<T>,
  environmentId: string,
  projectId: string,
): T | undefined {
  return projects.find(
    (project) => project.environmentId === environmentId && project.id === projectId,
  );
}

const threadKey = (thread: { environmentId: string; id: string }) =>
  `${thread.environmentId}:${thread.id}`;

/** The pinned shelf. Settled chats drop out of it: "done" beats "keep on top". */
export function selectPinnedAgentThreads(threads: readonly EnvironmentThreadShell[]) {
  return threads
    .filter((thread) => thread.pinnedAt != null && thread.settledAt === null)
    .sort(
      (a, b) =>
        (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? "") ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
}

/** Remove already-rendered pinned chats so the filtered list cannot duplicate them. */
export function excludePinnedAgentThreads<T extends { environmentId: string; id: string }>(
  threads: readonly T[],
  pinned: readonly { environmentId: string; id: string }[],
): readonly T[] {
  if (pinned.length === 0) return threads;
  const pinnedKeys = new Set(pinned.map(threadKey));
  return threads.filter((thread) => !pinnedKeys.has(threadKey(thread)));
}

/** Board rows from a roster captured earlier that are still visible now. */
export function selectVisibleAgentThreads<T extends { environmentId: string; id: string }>(
  members: readonly T[],
  visibleKeys: ReadonlySet<string>,
): readonly T[] {
  return members.filter((thread) => visibleKeys.has(threadKey(thread)));
}

type AgentThreadMovePlan = ReadonlyArray<{
  readonly thread: EnvironmentThreadShell;
  readonly orderKey: string;
}>;

/** Both adjacent moves from one sorted active stack, retaining hidden threads' reserved keys. */
export function planAgentThreadMoves(
  visible: readonly EnvironmentThreadShell[],
  all: readonly EnvironmentThreadShell[],
  moved: EnvironmentThreadShell,
): { readonly up: AgentThreadMovePlan | null; readonly down: AgentThreadMovePlan | null } {
  const active = sortActiveThreadsByOrderKey(
    visible.filter((thread) => thread.settledAt === null && thread.pinnedAt == null),
  );
  const byId = new Map(active.map((thread) => [threadKey(thread), thread]));
  const orderedIds = active.map(threadKey);
  const movedId = threadKey(moved);
  const from = orderedIds.indexOf(movedId);
  if (from < 0) return { up: null, down: null };
  const keysById = new Map(all.map((thread) => [threadKey(thread), thread.activeOrderKey]));
  const plan = (direction: "up" | "down"): AgentThreadMovePlan | null => {
    const to = from + (direction === "up" ? -1 : 1);
    if (to < 0 || to >= orderedIds.length) return null;
    const reordered = orderedIds.slice();
    reordered.splice(from, 1);
    reordered.splice(to, 0, movedId);
    const assignments = planPinnedReorder({ orderedIds: reordered, keysById, movedId });
    return assignments?.map(({ id, orderKey }) => ({ thread: byId.get(id)!, orderKey })) ?? null;
  };
  return { up: plan("up"), down: plan("down") };
}

/** Move within the displayed active stack, retaining hidden threads' reserved keys. */
export function planAgentThreadMove(
  visible: readonly EnvironmentThreadShell[],
  all: readonly EnvironmentThreadShell[],
  moved: EnvironmentThreadShell,
  direction: "up" | "down",
) {
  return planAgentThreadMoves(visible, all, moved)[direction];
}

type AgentRun = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "parentThreadId"
  | "parentRelationship"
  | "lineage"
  | "createdAt"
  | "settledAt"
  | "pinnedAt"
  | "archivedAt"
> &
  Partial<Pick<EnvironmentThreadShell, "parentEnvironmentId">>;

/** A child chat inside a card. Subagents are never here (see selectAgentSidebarThreads). */
export interface AgentChildRun<T> {
  readonly thread: T;
  /** 0 for the card's own children, 1 for their children, and so on. */
  readonly depth: number;
}

export interface AgentCardChildren<T> {
  /** Pinned first, then ones that need the user, then newest, each with its own children. */
  readonly live: readonly AgentChildRun<T>[];
  /** Settled direct children (and theirs), shown last like the board's Settled shelf. */
  readonly settled: readonly AgentChildRun<T>[];
}

const reparentedThreads = new WeakMap<EnvironmentThreadShell, EnvironmentThreadShell>();

/** `thread` listed under another parent. Repeated calls return one object, so its card holds. */
function withAgentParent<T extends EnvironmentThreadShell>(
  thread: T,
  { parentThreadId, parentEnvironmentId }: AgentParentOverride,
): T {
  const held = reparentedThreads.get(thread);
  if (
    held !== undefined &&
    held.parentThreadId === parentThreadId &&
    held.parentEnvironmentId === parentEnvironmentId
  )
    return held as T;
  const moved = { ...thread, parentThreadId, parentEnvironmentId };
  reparentedThreads.set(thread, moved);
  return moved;
}

/**
 * Every chat that is a card on the board or a row in the sidebar: everything but subagents,
 * which show only in their owner's Lineage panel.
 * A chat a subagent launched is listed under the nearest ancestor that is not one.
 */
export function selectAgentSidebarThreads(threads: readonly EnvironmentThreadShell[]) {
  const subagents = new Map(
    threads.filter(isSubagentThread).map((thread) => [threadKey(thread), thread]),
  );
  if (subagents.size === 0) return threads;
  // A subagent's owner: its recorded parent, or for older rows its lineage parent.
  const ownerOf = (subagent: EnvironmentThreadShell) => ({
    environmentId: (subagent.parentEnvironmentId ?? subagent.environmentId) as EnvironmentId,
    id: subagent.parentThreadId ?? subagent.lineage.parentThreadId,
  });
  return threads.flatMap((thread) => {
    if (subagents.has(threadKey(thread))) return [];
    let parentKey = agentRunParentKey(thread);
    let owner: ReturnType<typeof ownerOf> | undefined;
    const seen = new Set<string>();
    for (
      let subagent = subagents.get(parentKey ?? "");
      subagent !== undefined && !seen.has(parentKey!);
      subagent = subagents.get(parentKey ?? "")
    ) {
      seen.add(parentKey!);
      owner = ownerOf(subagent);
      parentKey = owner.id === null ? null : threadKey({ ...owner, id: owner.id });
    }
    if (owner === undefined) return [thread];
    return [
      withAgentParent(thread, {
        parentThreadId: owner.id,
        parentEnvironmentId:
          owner.environmentId === thread.environmentId ? null : owner.environmentId,
      }),
    ];
  });
}

type AgentRunList = "pinned" | "active" | "settled";

/** Pinned first (latest pin on top), then runs that need the user, then newest; settled last. */
function sortSiblingRuns<T extends AgentRun>(
  runs: readonly T[],
  needsUser: (run: T) => boolean,
): T[] {
  const pinned = runs
    .filter((run) => run.pinnedAt != null && run.settledAt === null)
    .sort((a, b) => (b.pinnedAt ?? "").localeCompare(a.pinnedAt ?? ""));
  const active = runs
    .filter((run) => run.pinnedAt == null && run.settledAt === null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const settled = runs
    .filter((run) => run.settledAt !== null)
    .sort((a, b) => (b.settledAt ?? "").localeCompare(a.settledAt ?? ""));
  return [
    ...pinned,
    ...active.filter(needsUser),
    ...active.filter((run) => !needsUser(run)),
    ...settled,
  ];
}

/** Children nest under their nearest visible ancestor, across agent filters.
 * Settled cards hold only settled children so they cannot hide live work.
 * Callers exclude subagents via selectAgentSidebarThreads. */
export function nestAgentRuns<T extends AgentRun>(input: {
  readonly lists: Readonly<Record<AgentRunList, readonly T[]>>;
  readonly all: readonly T[];
  /** Whether a run waits on the user; it leads its siblings, as does a run holding one. */
  readonly needsUser?: (run: T) => boolean;
}): {
  readonly lists: Readonly<Record<AgentRunList, readonly T[]>>;
  readonly childrenByKey: ReadonlyMap<string, AgentCardChildren<T>>;
} {
  const listByKey = new Map<string, AgentRunList>();
  for (const list of ["pinned", "active", "settled"] as const) {
    for (const run of input.lists[list]) listByKey.set(threadKey(run), list);
  }
  const runByKey = new Map<string, T>();
  for (const run of [...input.all, ...input.lists.pinned, ...input.lists.active]) {
    if (run.archivedAt === null) runByKey.set(threadKey(run), run);
  }
  const parentKeyOf = agentRunParentKey;
  const anchorByKey = new Map<string, string | null>();
  const resolveAnchor = (run: T, visiting: Set<string>): string | null => {
    const key = threadKey(run);
    const cached = anchorByKey.get(key);
    if (cached !== undefined) return cached;
    const parentKey = parentKeyOf(run);
    const parent = parentKey === null ? undefined : runByKey.get(parentKey);
    let anchor: string | null = null;
    if (parent && parentKey !== null && !visiting.has(parentKey)) {
      visiting.add(key);
      const candidate =
        resolveAnchor(parent, visiting) ?? (listByKey.has(parentKey) ? parentKey : null);
      visiting.delete(key);
      if (
        candidate !== null &&
        (listByKey.get(candidate) !== "settled" || run.settledAt !== null)
      ) {
        anchor = candidate;
      }
    }
    anchorByKey.set(key, anchor);
    return anchor;
  };
  const childrenByParent = new Map<string, T[]>();
  for (const run of runByKey.values()) {
    if (resolveAnchor(run, new Set()) === null) continue;
    const parentKey = parentKeyOf(run)!;
    const siblings = childrenByParent.get(parentKey);
    if (siblings) siblings.push(run);
    else childrenByParent.set(parentKey, [run]);
  }
  const needsUser = (run: T): boolean =>
    input.needsUser?.(run) === true || (childrenByParent.get(threadKey(run)) ?? []).some(needsUser);
  const childrenOf = (parentKey: string) =>
    sortSiblingRuns(childrenByParent.get(parentKey) ?? [], needsUser);
  const collect = (parentKey: string, depth: number, into: AgentChildRun<T>[]) => {
    for (const child of childrenOf(parentKey)) {
      into.push({ thread: child, depth });
      collect(threadKey(child), depth + 1, into);
    }
  };
  const childrenByKey = new Map<string, AgentCardChildren<T>>();
  for (const anchor of new Set(anchorByKey.values())) {
    if (anchor === null) continue;
    const live: AgentChildRun<T>[] = [];
    const settled: AgentChildRun<T>[] = [];
    for (const child of childrenOf(anchor)) {
      const into = child.settledAt === null ? live : settled;
      into.push({ thread: child, depth: 0 });
      collect(threadKey(child), 1, into);
    }
    childrenByKey.set(anchor, { live, settled });
  }
  const keep = (runs: readonly T[]) =>
    runs.filter((run) => anchorByKey.get(threadKey(run)) == null);
  return {
    lists: {
      pinned: keep(input.lists.pinned),
      active: keep(input.lists.active),
      settled: keep(input.lists.settled),
    },
    childrenByKey,
  };
}

/** A card's children with a link or secret card only the user can answer. */
export function selectAgentChildrenAwaitingUser<
  T extends Pick<EnvironmentThreadShell, "hasPendingUserOnlyInput" | "settledAt">,
>(children: AgentCardChildren<T> | undefined): readonly T[] {
  return (children?.live ?? []).flatMap(({ thread }) =>
    thread.hasPendingUserOnlyInput === true && thread.settledAt === null ? [thread] : [],
  );
}

/** The board's cards and the children nested in them. */
export function selectAgentsBoard(input: {
  /** Every chat but subagents (see selectAgentSidebarThreads). */
  readonly threads: readonly EnvironmentThreadShell[];
  /** The agent whose chats show, or null for all of them. */
  readonly filter: string | null;
  readonly query: string;
}) {
  const { threads, filter, query } = input;
  // Pins hold their place through a search but follow the agent filter, like every other card.
  const pinned = selectPinnedAgentThreads(
    threads.filter(({ profileSnapshot }) =>
      filter === null ? Boolean(profileSnapshot?.profileId) : profileSnapshot?.profileId === filter,
    ),
  );
  const { active, settled } = selectAgentWorkspaceThreads(threads, filter, query);
  return nestAgentRuns({
    lists: { pinned, active: excludePinnedAgentThreads(active, pinned), settled },
    all: threads,
    needsUser: (thread) =>
      childStatusBucket(resolveThreadListStatus(thread), false) === "needsInput",
  });
}

const sameChildRows = <T>(
  left: readonly AgentChildRun<T>[],
  right: readonly AgentChildRun<T>[],
): boolean =>
  left.length === right.length &&
  left.every(
    (row, index) => row.thread === right[index]!.thread && row.depth === right[index]!.depth,
  );

const sameCardChildren = <T>(left: AgentCardChildren<T>, right: AgentCardChildren<T>): boolean =>
  sameChildRows(left.live, right.live) && sameChildRows(left.settled, right.settled);

const samePendingWork = (
  left: ReadonlyMap<string, AgentRunPendingWork>,
  right: ReadonlyMap<string, AgentRunPendingWork>,
): boolean => left.size === right.size && [...left].every(([key, work]) => right.get(key) === work);

/** `next`, with each value equal to the one `held` has for its key replaced by that one. */
function holdEqualValues<V>(
  held: ReadonlyMap<string, V>,
  next: ReadonlyMap<string, V>,
  same: (held: V, next: V) => boolean,
): ReadonlyMap<string, V> {
  return new Map(
    [...next].map(([key, value]) => {
      const previous = held.get(key);
      return [key, previous !== undefined && same(previous, value) ? previous : value];
    }),
  );
}

/**
 * selectAgentsBoard for one mounted board. A card whose children did not change gets the same
 * `childrenByKey` and `childWorkByKey` values as last time, so a memoized card does not render.
 */
export function createAgentsBoardSelector() {
  let children: ReadonlyMap<string, AgentCardChildren<EnvironmentThreadShell>> = new Map();
  let childWork: ReadonlyMap<string, ReadonlyMap<string, AgentRunPendingWork>> = new Map();
  return (
    input: Parameters<typeof selectAgentsBoard>[0] & {
      /** Work outside each chat's own turn (see selectAgentRunPendingWork). */
      readonly pendingWork: ReadonlyMap<string, AgentRunPendingWork>;
    },
  ) => {
    const board = selectAgentsBoard(input);
    children = holdEqualValues(children, board.childrenByKey, sameCardChildren);
    childWork = holdEqualValues(
      childWork,
      new Map(
        [...children].map(([key, { live, settled }]) => [
          key,
          new Map(
            [...live, ...settled].flatMap(({ thread }) => {
              const work = input.pendingWork.get(threadKey(thread));
              return work === undefined ? [] : [[threadKey(thread), work] as const];
            }),
          ),
        ]),
      ),
      samePendingWork,
    );
    // `childWorkByKey` holds only the statuses of each card's own children.
    return { ...board, childrenByKey: children, childWorkByKey: childWork };
  };
}

type AgentRunLink = Pick<
  AgentRun,
  "environmentId" | "id" | "parentThreadId" | "parentEnvironmentId"
>;

/** Key of the run `run` is nested under, which may be on another environment. */
export function agentRunParentKey(
  run: Pick<AgentRunLink, "environmentId" | "id" | "parentThreadId" | "parentEnvironmentId">,
): string | null {
  if (run.parentThreadId == null) return null;
  const environmentId = run.parentEnvironmentId ?? run.environmentId;
  if (environmentId === run.environmentId && run.parentThreadId === run.id) return null;
  return threadKey({ environmentId, id: run.parentThreadId });
}

/** The fields of a scheduled task that tell whether it will wake a thread. */
export interface AgentScheduledWake {
  readonly environmentId: string;
  readonly task: {
    readonly enabled: boolean;
    readonly threadId: string | null;
    readonly nextRunAt: string | null;
  };
}

/** Keys of threads an enabled scheduled task will run in at a known future time. */
export function selectScheduledWakeThreadKeys(
  tasks: readonly AgentScheduledWake[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const { environmentId, task } of tasks) {
    if (task.enabled && task.threadId !== null && task.nextRunAt !== null)
      keys.add(threadKey({ environmentId, id: task.threadId }));
  }
  return keys;
}

/** Descendant work keeps a finished parent working; scheduled wakes, PR watches,
 * and other background waits keep it waiting when no descendant is working. */
export function selectAgentRunPendingWork(
  threads: readonly EnvironmentThreadShell[],
  scheduledWakeKeys: ReadonlySet<string> = new Set(),
): ReadonlyMap<string, AgentRunPendingWork> {
  const parentKeyByKey = new Map<string, string | null>();
  for (const thread of threads) {
    if (thread.archivedAt === null)
      parentKeyByKey.set(threadKey(thread), agentRunParentKey(thread));
  }
  const pending = new Map<string, AgentRunPendingWork>();
  const waitingKeys: string[] = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.settledAt !== null) continue;
    const key = threadKey(thread);
    // A guest waiting on the owner is not work under the parent.
    const status = resolveThreadListStatus({ ...thread, pendingGuestMessageCount: 0 });
    const bucket = childStatusBucket(status, false);
    if (bucket === "waiting" || (bucket === "done" && scheduledWakeKeys.has(key)))
      waitingKeys.push(key);
    // A question below still needs the user, so it keeps the parent working.
    if (bucket !== "running" && bucket !== "needsInput") continue;
    let parentKey = parentKeyByKey.get(key) ?? null;
    while (parentKey !== null && pending.get(parentKey) !== "working") {
      pending.set(parentKey, "working");
      parentKey = parentKeyByKey.get(parentKey) ?? null;
    }
  }
  // Working outranks waiting, so waits fill in only where nothing works. A key
  // set here has every ancestor set too, which is what lets each walk stop early.
  for (const key of waitingKeys) {
    let parentKey = parentKeyByKey.get(key) ?? null;
    while (parentKey !== null && !pending.has(parentKey)) {
      pending.set(parentKey, "waiting");
      parentKey = parentKeyByKey.get(parentKey) ?? null;
    }
  }
  for (const key of scheduledWakeKeys) {
    if (parentKeyByKey.has(key) && !pending.has(key)) pending.set(key, "waiting");
  }
  return pending;
}

/** A parent change the board shows before the server confirms it. */
export interface AgentParentOverride {
  readonly parentThreadId: ThreadId | null;
  readonly parentEnvironmentId: EnvironmentId | null;
}

/**
 * Applies pending parent changes, keyed by the child's key, so a drag or
 * "Remove from parent" lands at once. Removing an entry rolls the run back to
 * the server's link, which is the only state a failed change can leave.
 */
export function applyAgentParentOverrides<T extends EnvironmentThreadShell>(
  threads: readonly T[],
  overrides: ReadonlyMap<string, AgentParentOverride>,
): readonly T[] {
  if (overrides.size === 0) return threads;
  return threads.map((thread) => {
    const override = overrides.get(threadKey(thread));
    if (!override || agentParentOverrideApplied(thread, override)) return thread;
    return withAgentParent(thread, override);
  });
}

/** True when the shell already shows the parent an override asked for. */
export function agentParentOverrideApplied(
  thread: Pick<AgentRun, "parentThreadId" | "parentEnvironmentId">,
  override: AgentParentOverride,
): boolean {
  return (
    (thread.parentThreadId ?? null) === override.parentThreadId &&
    (override.parentThreadId === null ||
      (thread.parentEnvironmentId ?? null) === override.parentEnvironmentId)
  );
}

/**
 * Keys of the runs `child` may become a child of, on any environment. A run cannot move
 * under itself, its current parent, or one of its own children. Computed once per drag, not
 * per pointer move.
 */
export function agentRunLinkTargets(
  child: AgentRunLink,
  all: readonly AgentRunLink[],
): ReadonlySet<string> {
  const childKeysByParent = new Map<string, string[]>();
  for (const run of all) {
    const parentKey = agentRunParentKey(run);
    if (parentKey === null) continue;
    const siblings = childKeysByParent.get(parentKey);
    if (siblings) siblings.push(threadKey(run));
    else childKeysByParent.set(parentKey, [threadKey(run)]);
  }
  const ownRuns = new Set<string>([threadKey(child)]);
  const pending: string[] = [threadKey(child)];
  for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
    for (const childKey of childKeysByParent.get(key) ?? []) {
      if (ownRuns.has(childKey)) continue;
      ownRuns.add(childKey);
      pending.push(childKey);
    }
  }
  const currentParent = agentRunParentKey(child);
  return new Set(all.map(threadKey).filter((key) => !ownRuns.has(key) && key !== currentParent));
}

export interface AgentMoveTarget {
  readonly key: string;
  readonly title: string;
}

/** The open top-level chats of a board, for the "Move under" menu of every card on it. */
export interface AgentMoveTargetIndex {
  readonly targets: readonly (AgentMoveTarget & {
    /** Every chat above this one, which cannot move under it. */
    readonly ancestorKeys: readonly string[];
  })[];
}

/** Parent key by chat key for the complete set of runs. */
export function agentRunParentKeys(
  runs: ReadonlyArray<
    Pick<AgentRunLink, "environmentId" | "id" | "parentThreadId" | "parentEnvironmentId">
  >,
): ReadonlyMap<string, string | null> {
  return new Map(runs.map((run) => [threadKey(run), agentRunParentKey(run)]));
}

/** Builds the "Move under" index from visible candidates and complete parent keys. */
export function agentMoveTargetIndex(
  topLevel: readonly Pick<EnvironmentThreadShell, "environmentId" | "id" | "title">[],
  parentKeys: ReadonlyMap<string, string | null>,
): AgentMoveTargetIndex {
  const targets = topLevel.map((run) => {
    const key = threadKey(run);
    const ancestorKeys: string[] = [];
    for (
      let parentKey = parentKeys.get(key) ?? null;
      parentKey !== null && parentKey !== key && !ancestorKeys.includes(parentKey);
      parentKey = parentKeys.get(parentKey) ?? null
    ) {
      ancestorKeys.push(parentKey);
    }
    return { key, title: run.title, ancestorKeys };
  });
  return { targets };
}

/** Applies pending parent changes to complete parent keys, keeping the input when unchanged. */
export function applyAgentParentOverridesToParentKeys(
  parentKeys: ReadonlyMap<string, string | null>,
  overrides: ReadonlyMap<string, AgentParentOverride>,
): ReadonlyMap<string, string | null> {
  if (overrides.size === 0) return parentKeys;
  const next = new Map(parentKeys);
  let changed = false;
  for (const [key, override] of overrides) {
    const parentKey =
      override.parentThreadId === null
        ? null
        : `${override.parentEnvironmentId ?? key.slice(0, key.indexOf(":"))}:${override.parentThreadId}`;
    if (next.get(key) !== parentKey) {
      next.set(key, parentKey);
      changed = true;
    }
  }
  return changed ? next : parentKeys;
}

const sameMoveTargets = (left: AgentMoveTargetIndex, right: AgentMoveTargetIndex): boolean =>
  left.targets.length === right.targets.length &&
  left.targets.every((before, index) => {
    const after = right.targets[index]!;
    return (
      before.key === after.key &&
      before.title === after.title &&
      arrayElementsEqual(before.ancestorKeys, after.ancestorKeys)
    );
  });

/**
 * Indexes one mounted board's move targets once per change instead of walking every chat for each
 * card. Returns the same index until something a menu shows changes, so cards that take it hold.
 */
export function createAgentMoveTargetIndexer() {
  let held: AgentMoveTargetIndex = { targets: [] };
  return (
    topLevel: readonly EnvironmentThreadShell[],
    parentKeys: ReadonlyMap<string, string | null>,
  ) => {
    const next = agentMoveTargetIndex(topLevel, parentKeys);
    if (!sameMoveTargets(held, next)) held = next;
    return held;
  };
}

/** The indexed chats `run` may move under, by the rules of agentRunLinkTargets. */
export function agentMoveTargetsFor(
  run: AgentRunLink,
  index: AgentMoveTargetIndex,
): readonly AgentMoveTarget[] {
  const key = threadKey(run);
  const currentParent = agentRunParentKey(run);
  return index.targets.filter(
    (target) =>
      target.key !== key && target.key !== currentParent && !target.ancestorKeys.includes(key),
  );
}

/** The run at `targetKey`, if `child` may still link under it in `all` now. */
export function agentRunLinkTarget<T extends AgentRunLink>(
  child: AgentRunLink,
  targetKey: string,
  all: readonly T[],
): T | null {
  if (!agentRunLinkTargets(child, all).has(targetKey)) return null;
  return all.find((run) => threadKey(run) === targetKey) ?? null;
}

/** Why `child` cannot link under `target`, a card agentRunLinkTargets left out. */
export function agentRunLinkBlockedReason(
  child: AgentRunLink & { readonly title?: string },
  target: AgentRunLink & { readonly title: string },
): string {
  if (threadKey(child) === threadKey(target)) return "A chat cannot be its own parent";
  if (agentRunParentKey(child) === threadKey(target)) return `Already under ${target.title}`;
  return "Can't move under its own child";
}

export type AgentRunDropZone = "before" | "nest" | "after";

/** Share of a card's height, at each end, that reorders instead of linking. */
const AGENT_RUN_REORDER_EDGE = 0.25;

/**
 * Where a pointer over a card drops: the middle of the card links under that
 * run and its top and bottom edges reorder around it, so both gestures share
 * one drag. A card the run cannot link under reorders by halves, and a drag
 * that cannot reorder links anywhere on the card.
 */
export function agentRunDropZone(
  pointerY: number,
  card: { top: number; bottom: number },
  can: { nest: boolean; reorder: boolean },
): AgentRunDropZone | null {
  if (pointerY < card.top || pointerY > card.bottom) return null;
  const height = card.bottom - card.top;
  if (!can.reorder) return can.nest ? "nest" : null;
  const half = pointerY < card.top + height / 2 ? "before" : "after";
  if (!can.nest) return half;
  const edge = height * AGENT_RUN_REORDER_EDGE;
  if (pointerY < card.top + edge) return "before";
  if (pointerY > card.bottom - edge) return "after";
  return "nest";
}

/**
 * The sortable `over` id that places `activeId` before or after `targetId`.
 * dnd-kit moves the active item to `over`'s index, so the slot depends on
 * which side of the target the active item started.
 */
export function agentRunReorderOver(
  ids: readonly string[],
  activeId: string,
  targetId: string,
  zone: "before" | "after",
): string | null {
  const from = ids.indexOf(activeId);
  const target = ids.indexOf(targetId);
  if (from < 0 || target < 0) return null;
  const insertAt = zone === "before" ? target : target + 1;
  return ids[from < insertAt ? insertAt - 1 : insertAt] ?? null;
}
