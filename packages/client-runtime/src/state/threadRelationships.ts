import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  orchestrationV2SubagentDisplayStatus,
  type OrchestrationV2ThreadShell,
  isSubagentThread,
  threadParentRelationship,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { agentRunParentKey } from "./agents.ts";
import type { EnvironmentThreadShell, ThreadStructure } from "./models.ts";

/**
 * Edges of a thread's Lineage: where its context came from (forks, context
 * transfers) and the subagents inside its own runs. Child chats are not
 * lineage; they nest in their parent's card (see threadChildChats).
 */
export type ThreadRelationshipKind = "fork" | "subagent" | "transfer";

export interface ThreadRelationshipNode {
  readonly threadId: ThreadId;
  readonly thread: OrchestrationV2ThreadShell | null;
  readonly missing: boolean;
}

export interface ThreadRelationshipEdge {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly kind: ThreadRelationshipKind;
  readonly status: string | null;
}

export interface ThreadRelationshipGraph {
  readonly nodes: ReadonlyMap<ThreadId, ThreadRelationshipNode>;
  readonly edges: ReadonlyArray<ThreadRelationshipEdge>;
}

export interface ThreadRelationshipWalkRow {
  readonly threadId: ThreadId;
  readonly fromThreadId: ThreadId;
  readonly depth: number;
  readonly edge: ThreadRelationshipEdge;
}

export function resolveMergeBackTargetThreadId(
  projection: Pick<ThreadStructure, "thread"> | null,
): ThreadId | null {
  if (projection?.thread.lineage.relationshipToParent !== "fork") return null;
  return projection.thread.forkedFrom?.type === "run"
    ? projection.thread.forkedFrom.threadId
    : projection.thread.lineage.parentThreadId;
}

function edgeKey(edge: ThreadRelationshipEdge): string {
  return `${edge.sourceThreadId}\u001f${edge.targetThreadId}\u001f${edge.kind}`;
}

export function selectLatestSubagentsByChildThread<
  Subagent extends {
    readonly childThreadId: ThreadId | null;
    readonly status: Parameters<typeof isOrchestrationV2WorkActive>[0];
    readonly startedAt: DateTime.Utc | null;
    readonly updatedAt: DateTime.Utc;
  },
>(subagents: ReadonlyArray<Subagent>): Map<ThreadId, Subagent> {
  // A queued follow-up is stamped startedAt while still pending; only its status says it waits.
  const isRunning = (subagent: Subagent) =>
    subagent.status !== "pending" && isOrchestrationV2WorkActive(subagent.status);
  const orderMs = (subagent: Subagent) =>
    DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
  const latestByChildId = new Map<ThreadId, Subagent>();
  for (const subagent of subagents) {
    if (subagent.childThreadId === null) continue;
    const previous = latestByChildId.get(subagent.childThreadId);
    if (previous === undefined) {
      latestByChildId.set(subagent.childThreadId, subagent);
      continue;
    }
    const previousRunning = isRunning(previous);
    const nextRunning = isRunning(subagent);
    if (previousRunning && !nextRunning) continue;
    if ((!previousRunning && nextRunning) || orderMs(subagent) >= orderMs(previous)) {
      latestByChildId.set(subagent.childThreadId, subagent);
    }
  }
  return latestByChildId;
}

export function deriveThreadRelationshipGraph(input: {
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly projection: Pick<ThreadStructure, "thread" | "subagents" | "contextTransfers"> | null;
}): ThreadRelationshipGraph {
  const threadsById = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of input.threads) {
    // Callers order shells from most to least authoritative. In particular,
    // live shells precede archived snapshots, which may still contain a stale
    // copy during archive refresh.
    if (!threadsById.has(thread.id)) {
      threadsById.set(thread.id, thread);
    }
  }
  const threads = [...threadsById.values()];
  const nodes = new Map<ThreadId, ThreadRelationshipNode>(
    threads.map((thread) => [thread.id, { threadId: thread.id, thread, missing: false }]),
  );
  const edgesByKey = new Map<string, ThreadRelationshipEdge>();
  const ensureNode = (threadId: ThreadId) => {
    if (!nodes.has(threadId)) {
      nodes.set(threadId, { threadId, thread: null, missing: true });
    }
  };
  const addEdge = (edge: ThreadRelationshipEdge) => {
    ensureNode(edge.sourceThreadId);
    ensureNode(edge.targetThreadId);
    edgesByKey.set(
      edgeKey(edge),
      edge.kind === "subagent" && edge.status === "rolled_back"
        ? { ...edge, status: "interrupted" }
        : edge,
    );
  };

  const selectedThread = input.projection?.thread;
  const lineageThreads =
    selectedThread !== undefined && !threadsById.has(selectedThread.id)
      ? [...threads, { ...selectedThread, activityRunStatus: null, status: null }]
      : threads;
  for (const thread of lineageThreads) {
    const status = thread.activityRunStatus ?? thread.status;
    if (isSubagentThread(thread) && thread.lineage.parentThreadId !== null) {
      addEdge({
        sourceThreadId: thread.lineage.parentThreadId,
        targetThreadId: thread.id,
        kind: "subagent",
        status,
      });
      continue;
    }
    // A child chat spawned by a named-agent delegate_task keeps a task
    // lineage, but it is a chat of its own, not lineage of its parent.
    if (thread.lineage.relationshipToParent !== "fork") continue;
    const parentThreadId =
      thread.forkedFrom?.type === "run"
        ? thread.forkedFrom.threadId
        : thread.lineage.parentThreadId;
    if (parentThreadId !== null) {
      addEdge({ sourceThreadId: parentThreadId, targetThreadId: thread.id, kind: "fork", status });
    }
  }

  if (input.projection !== null) {
    const ownerThreadId = input.projection.thread.id;
    const latestByChildId = selectLatestSubagentsByChildThread(input.projection.subagents);
    for (const [childThreadId, subagent] of latestByChildId) {
      const child = threadsById.get(childThreadId);
      // A delegate_task run as a named agent is a child chat, not a subagent.
      if (child !== undefined && !isSubagentThread(child)) continue;
      addEdge({
        sourceThreadId: ownerThreadId,
        targetThreadId: childThreadId,
        kind: "subagent",
        status:
          child?.activityRunStatus ??
          (child?.latestRunId != null && !isOrchestrationV2WorkActive(subagent.status)
            ? child.status
            : orchestrationV2SubagentDisplayStatus(subagent)),
      });
    }
    for (const transfer of input.projection.contextTransfers) {
      if (transfer.sourceThreadId === transfer.targetThreadId) continue;
      // Task spawns and results are the subagent edge itself, or a child's.
      if (transfer.type === "subagent_spawn" || transfer.type === "subagent_result") continue;
      addEdge({
        sourceThreadId: transfer.sourceThreadId,
        targetThreadId: transfer.targetThreadId,
        kind: "transfer",
        // A fork's transfer stays pending until the fork's first turn starts, so the fork is idle, not queued.
        status:
          transfer.type === "fork" && transfer.status === "pending" ? "idle" : transfer.status,
      });
    }
  }

  return { nodes, edges: [...edgesByKey.values()] };
}

export function immediateThreadRelationships(
  graph: ThreadRelationshipGraph,
  threadId: ThreadId,
): ReadonlyArray<ThreadRelationshipWalkRow> {
  const visited = new Set<ThreadId>();
  const rows: ThreadRelationshipWalkRow[] = [];

  for (const edge of graph.edges) {
    const relatedId =
      edge.sourceThreadId === threadId
        ? edge.targetThreadId
        : edge.targetThreadId === threadId
          ? edge.sourceThreadId
          : null;
    if (relatedId === null || visited.has(relatedId)) continue;
    visited.add(relatedId);
    rows.push({ threadId: relatedId, fromThreadId: threadId, depth: 1, edge });
  }

  return rows;
}

export function isParentThreadRelationship(
  edge: ThreadRelationshipEdge,
  currentThreadId: ThreadId,
): boolean {
  return edge.kind !== "transfer" && edge.targetThreadId === currentThreadId;
}

type ChildChatShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "parentThreadId"
  | "parentEnvironmentId"
  | "parentRelationship"
  | "lineage"
  | "createdAt"
>;

type ChildChatParent = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

const childChatParentKey = (parent: ChildChatParent) =>
  `${parent.environmentId}:${parent.threadId}`;

function isChildChatOf<T extends ChildChatShell>(thread: T, parentKey: string): boolean {
  return agentRunParentKey(thread) === parentKey && threadParentRelationship(thread) === "child";
}

/** Child chats directly under `parent`, oldest first. A child may live on
 * another environment than its parent, as on the Agents board, so callers pass
 * shells from every environment.
 */
export function threadChildChats<T extends ChildChatShell>(
  threads: ReadonlyArray<T>,
  parent: ChildChatParent,
): ReadonlyArray<T> {
  const parentKey = childChatParentKey(parent);
  return threads
    .filter((thread) => isChildChatOf(thread, parentKey))
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.environmentId.localeCompare(right.environmentId) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
}

/** Counts direct children without sorting or building rows, for a collapsed header. */
export function countThreadChildChats<T extends ChildChatShell>(
  threads: ReadonlyArray<T>,
  parent: ChildChatParent,
  isWorking: (thread: T) => boolean,
): { readonly total: number; readonly working: number } {
  const parentKey = childChatParentKey(parent);
  let total = 0;
  let working = 0;
  for (const thread of threads) {
    if (!isChildChatOf(thread, parentKey)) continue;
    total += 1;
    if (isWorking(thread)) working += 1;
  }
  return { total, working };
}

export function threadRelationshipRowStatus(
  graph: ThreadRelationshipGraph,
  row: Pick<ThreadRelationshipWalkRow, "threadId" | "edge">,
): string | null {
  if (row.edge.kind === "transfer" || row.threadId === row.edge.targetThreadId) {
    return row.edge.status;
  }
  const thread = graph.nodes.get(row.threadId)?.thread;
  return thread?.activityRunStatus ?? thread?.status ?? null;
}

function threadCreatedAtMillis(node: ThreadRelationshipNode | undefined): number | null {
  return createdAtMillis(node?.thread?.createdAt);
}

function createdAtMillis(createdAt: unknown): number | null {
  // `createdAt` is typed as a DateTime, but the value reaches here from a
  // decoded shell that may be missing (a related thread we have no shell for).
  if (!DateTime.isDateTime(createdAt)) return null;
  const millis = DateTime.toEpochMillis(createdAt);
  return Number.isFinite(millis) ? millis : null;
}

/**
 * Web pins the parent and distinct merge-back target before newest-created-first ordering.
 * Mobile does not share this exception; do not reuse it as the canonical relationship order.
 */
export function orderWebThreadLineageRows(input: {
  readonly graph: ThreadRelationshipGraph;
  readonly rows: ReadonlyArray<ThreadRelationshipWalkRow>;
  readonly currentThreadId: ThreadId;
  readonly mergeTargetThreadId: ThreadId | null;
}): ReadonlyArray<ThreadRelationshipWalkRow> {
  const pinRank = (row: ThreadRelationshipWalkRow): number => {
    if (isParentThreadRelationship(row.edge, input.currentThreadId)) return 0;
    if (row.threadId === input.mergeTargetThreadId) return 1;
    return 2;
  };

  return [...input.rows].sort((left, right) => {
    const rankDelta = pinRank(left) - pinRank(right);
    if (rankDelta !== 0) return rankDelta;
    const leftCreatedAt = threadCreatedAtMillis(input.graph.nodes.get(left.threadId));
    const rightCreatedAt = threadCreatedAtMillis(input.graph.nodes.get(right.threadId));
    if (leftCreatedAt !== rightCreatedAt) {
      if (leftCreatedAt === null) return 1;
      if (rightCreatedAt === null) return -1;
      return rightCreatedAt - leftCreatedAt;
    }
    return left.threadId < right.threadId ? -1 : left.threadId > right.threadId ? 1 : 0;
  });
}
