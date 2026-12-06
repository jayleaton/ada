import {
  excludePinnedAgentThreads,
  nestAgentRuns,
  selectAgentBoardOrphans,
  selectAgentWorkspaceThreads,
  selectPinnedAgentThreads,
} from "@t3tools/client-runtime/state/agents";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

/** The board's cards, the children nested in them, and its Orphaned chats. */
export function selectAgentsBoardLists(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly profileId: string | null;
  readonly searchQuery: string;
}) {
  const { threads, profileId, searchQuery } = input;
  const pinned = selectPinnedAgentThreads(
    threads.filter(
      (thread) =>
        thread.profileSnapshot?.profileId &&
        (profileId === null || thread.profileSnapshot.profileId === profileId),
    ),
  );
  // Orphans belong to no agent, so only the unfiltered board lists them.
  const orphans = profileId === null ? selectAgentBoardOrphans(threads, searchQuery) : null;
  const listed = orphans
    ? threads.filter((thread) => !orphans.keys.has(`${thread.environmentId}:${thread.id}`))
    : threads;
  const { active, settled } = selectAgentWorkspaceThreads(listed, profileId, searchQuery);
  const board = nestAgentRuns({
    lists: { pinned, active: excludePinnedAgentThreads(active, pinned), settled },
    all: listed,
  });
  return {
    lists: board.lists,
    childrenByKey: orphans
      ? new Map([...board.childrenByKey, ...orphans.childrenByKey])
      : board.childrenByKey,
    orphaned: orphans?.orphaned ?? [],
  };
}
