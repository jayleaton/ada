import type { ThreadListStatus } from "./threadStatus.ts";

/**
 * How a collapsed parent summarizes its child chats, most actionable first.
 * Each surface buckets a child by the status its own row shows, so the counts
 * never disagree with the rows they stand in for.
 */
export const CHILD_STATUS_BUCKETS = ["needsInput", "running", "waiting", "failed", "done"] as const;

export type ChildStatusBucket = (typeof CHILD_STATUS_BUCKETS)[number];

export type ChildStatusCounts = Readonly<Record<ChildStatusBucket, number>>;

export function emptyChildStatusCounts(): Record<ChildStatusBucket, number> {
  return { needsInput: 0, running: 0, waiting: 0, failed: 0, done: 0 };
}

export function countChildStatusBuckets<T>(
  children: Iterable<T>,
  bucketOf: (child: T) => ChildStatusBucket,
): ChildStatusCounts {
  const counts = emptyChildStatusCounts();
  for (const child of children) counts[bucketOf(child)] += 1;
  return counts;
}

/**
 * A child's bucket, from the status its own row shows. Guest requests wait on the owner, so they
 * count as input; a settled child is done unless it still asks for something.
 */
export function childStatusBucket(status: ThreadListStatus, settled: boolean): ChildStatusBucket {
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return "needsInput";
    case "ready":
      return "done";
    case "preparing":
    case "working":
      return settled ? "done" : "running";
    // Work on a machine this client cannot reach is unfinished, not done.
    case "connecting":
    case "reconnecting":
    case "offline":
    case "waiting":
      return settled ? "done" : "waiting";
    case "failed":
    case "limited":
      return settled ? "done" : "failed";
  }
}

// Who-is-on-it order: what waits on the user first, then what broke, then live work.
const URGENCY: Readonly<Record<ChildStatusBucket, number>> = {
  needsInput: 0,
  failed: 1,
  running: 2,
  waiting: 3,
  done: 4,
};

/**
 * The children a collapsed parent shows as avatars, most urgent first and
 * newest first within a state, capped at `limit`. Children needing input or
 * failed always show, even past the cap; the rest count as `overflow`.
 */
export function selectChildAvatars<
  T extends { readonly bucket: ChildStatusBucket; readonly updatedAt: string },
>(children: readonly T[], limit = 5): { readonly shown: readonly T[]; readonly overflow: number } {
  const ordered = [...children].sort(
    (left, right) =>
      URGENCY[left.bucket] - URGENCY[right.bucket] || right.updatedAt.localeCompare(left.updatedAt),
  );
  const urgent = ordered.filter(
    (child) => child.bucket === "needsInput" || child.bucket === "failed",
  ).length;
  const shown = ordered.slice(0, Math.max(limit, urgent));
  return { shown, overflow: ordered.length - shown.length };
}

// Bounds a saved expanded-parents list; the oldest expansions fall off first.
const EXPANDED_PARENTS_LIMIT = 200;

/** Opens or closes a parent's child chats in a saved list of `environmentId:threadId` keys. */
export function toggleExpandedParentKey(
  keys: readonly string[],
  parentKey: string,
): readonly string[] {
  return keys.includes(parentKey)
    ? keys.filter((key) => key !== parentKey)
    : [...keys, parentKey].slice(-EXPANDED_PARENTS_LIMIT);
}

/** Ensures a parent's child chats are open in a saved list of `environmentId:threadId` keys. */
export function ensureExpandedParentKey(
  keys: readonly string[],
  parentKey: string,
): readonly string[] {
  return keys.includes(parentKey) ? keys : [...keys, parentKey].slice(-EXPANDED_PARENTS_LIMIT);
}
