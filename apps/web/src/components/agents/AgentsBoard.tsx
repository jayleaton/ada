import { AgentRunDragArea, LinkableAgentCard, SortableAgentThreads } from "./SortableAgentThreads";
import { ThreadCard } from "./ThreadCard";
import { useAgentThreadContextMenu, useAgentThreadSettleAction } from "./useAgentThreadContextMenu";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Outlet, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { PlusIcon } from "lucide-react";
import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useAgentLibrary } from "../../hooks/useAgentLibrary";
import { useScheduledWakeThreadKeys } from "../../state/scheduledTasks";
import { useEnvironmentIdentities } from "../../state/environments";
import { useAllEnvironmentShellsBootstrapped } from "../../state/entities";
import { useAgentProfiles } from "../../state/agentProfiles";
import { useAgentThreadShells } from "./useAgentRunParenting";
import { AgentTaskDialog } from "./AgentTaskDialog";
import { AgentsLoadingNotice } from "./AgentsLoadingNotice";
import { AgentsRail } from "./AgentsRail";
import { AgentsTopbar } from "./AgentsTopbar";
import { useAgentOrder } from "./useAgentOrder";
import { useAgentsPaneWidths } from "./useAgentsPaneWidths";
import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";
import {
  agentRunParentKey,
  createAgentsBoardSelector,
  groupAgentThreads,
  selectAgentSidebarThreads,
  selectPinnedAgentThreads,
  selectAgentRunPendingWork,
  type AgentCardChildren,
  type AgentRunContextMenu,
  type AgentRunPendingWork,
} from "./agents.logic";
import { Button } from "../ui/button";
import { settledShelfFrontier } from "@t3tools/client-runtime/state/threads";
import { THREAD_LIST_SETTLED_PAGE_COUNT } from "@t3tools/client-runtime/state/thread-list";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";

const agentFilterSchema = Schema.NullOr(Schema.String);

const countActive = (threads: readonly EnvironmentThreadShell[]) =>
  threads.filter((thread) => thread.settledAt === null).length;

/** The Settled shelf: older settled chats load in pages as it grows. */
interface AgentSettledShelf {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canShowMore: boolean;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly onShowMore: () => void;
}

function AgentThreadList({
  threads,
  pinned,
  orphaned,
  settledShelf,
  onContextMenu,
  onSettleAction,
  profiles,
  childrenByKey,
  childWorkByKey,
  pendingWork,
  runByKey,
  all,
}: {
  profiles: readonly McpGatewayProfile[];
  threads: readonly EnvironmentThreadShell[];
  pinned: readonly EnvironmentThreadShell[];
  /** Child chats without an agent whose parent card is gone; see selectOrphanedAgentRuns. */
  orphaned: readonly EnvironmentThreadShell[];
  settledShelf: AgentSettledShelf;
  childrenByKey: ReadonlyMap<string, AgentCardChildren<EnvironmentThreadShell>>;
  /** The statuses of each card's own children; see createAgentsBoardSelector. */
  childWorkByKey: ReadonlyMap<string, ReadonlyMap<string, AgentRunPendingWork>>;
  pendingWork: ReadonlyMap<string, AgentRunPendingWork>;
  all: readonly EnvironmentThreadShell[];
  runByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  onContextMenu: AgentRunContextMenu;
  onSettleAction: (thread: EnvironmentThreadShell) => void;
}) {
  const [orphanedOpen, setOrphanedOpen] = useState(true);
  const renderCard = (thread: EnvironmentThreadShell, dragging = false) => {
    const key = `${thread.environmentId}:${thread.id}`;
    return (
      <ThreadCard
        key={key}
        thread={thread}
        dragging={dragging}
        profile={profiles.find(
          (profile) => profile.profileId === thread.profileSnapshot?.profileId,
        )}
        profiles={profiles}
        childRuns={childrenByKey.get(key)}
        pendingWork={pendingWork.get(key) ?? null}
        childPendingWork={childWorkByKey.get(key)}
        parentRun={(() => {
          const parentKey = agentRunParentKey(thread);
          return parentKey === null ? null : runByKey.get(parentKey);
        })()}
        onSettleAction={onSettleAction}
        onContextMenu={onContextMenu}
      />
    );
  };
  const linkableCard = (thread: EnvironmentThreadShell) => (
    <LinkableAgentCard key={`${thread.environmentId}:${thread.id}`} thread={thread}>
      {renderCard(thread)}
    </LinkableAgentCard>
  );
  return (
    <AgentRunDragArea active={threads} all={all}>
      <div className="agent-thread-list">
        {pinned.length > 0 && (
          <div className="agent-pinned" aria-label="Pinned chats">
            <div className="agent-pinned-label">Pinned</div>
            {pinned.map(linkableCard)}
          </div>
        )}
        <SortableAgentThreads threads={threads}>{renderCard}</SortableAgentThreads>
        {orphaned.length > 0 && (
          <details
            className="agent-settled"
            open={orphanedOpen}
            onToggle={(event) => setOrphanedOpen(event.currentTarget.open)}
          >
            <summary>Orphaned · {orphaned.length}</summary>
            {orphanedOpen && <div className="agent-thread-list">{orphaned.map(linkableCard)}</div>}
          </details>
        )}
        {/* Stays while open, so a shelf that loads no agent chats says so instead of vanishing. */}
        {(settledShelf.threads.length > 0 || settledShelf.canShowMore || settledShelf.open) && (
          <details
            className="agent-settled"
            open={settledShelf.open}
            onToggle={(event) => settledShelf.onOpenChange(event.currentTarget.open)}
          >
            <summary>
              Settled
              {settledShelf.threads.length > 0 &&
                ` · ${settledShelf.threads.length}${settledShelf.canShowMore ? "+" : ""}`}
            </summary>
            {settledShelf.open && (
              <div className="agent-thread-list">
                {settledShelf.threads.map(linkableCard)}
                {settledShelf.threads.length === 0 && !settledShelf.canShowMore && (
                  <p className="agent-empty">No settled chats.</p>
                )}
                {settledShelf.canShowMore && (
                  <button
                    type="button"
                    className="agent-thread-children-toggle"
                    aria-disabled={settledShelf.loading}
                    onClick={() => {
                      if (!settledShelf.loading) settledShelf.onShowMore();
                    }}
                  >
                    {settledShelf.loading
                      ? "Loading…"
                      : settledShelf.failed
                        ? "Could not load older chats. Retry"
                        : "Show older settled chats"}
                  </button>
                )}
              </div>
            )}
          </details>
        )}
      </div>
    </AgentRunDragArea>
  );
}

function AgentsUnavailableNotice() {
  const { available } = useAgentLibrary();
  return available ? null : (
    <p role="status" className="agents-notice">
      Connect an environment with agent sync support to create or edit agents.
    </p>
  );
}

function NewAgentChatButton() {
  const { profiles, available } = useAgentLibrary();
  const { orderedProfiles } = useAgentOrder(profiles);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="sm"
        aria-haspopup="dialog"
        disabled={!available || orderedProfiles.length === 0}
        onClick={() => setOpen(true)}
      >
        <PlusIcon />
        New chat
      </Button>
      {open && (
        <AgentTaskDialog
          profiles={profiles}
          orderedProfiles={orderedProfiles}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function AgentsBoard() {
  const profiles = useAgentProfiles();
  const scheduledWakeKeys = useScheduledWakeThreadKeys();
  const environments = useEnvironmentIdentities();
  const ready = useAllEnvironmentShellsBootstrapped();
  const [query, setQuery] = useState("");
  const [savedFilter, setFilter] = useLocalStorage("t3code:agents:filter", null, agentFilterSchema);
  const filter = profiles.some((profile) => profile.profileId === savedFilter) ? savedFilter : null;
  const { attachWorkspace, paneStyle, threadsHandlers } = useAgentsPaneWidths();
  const selected = useLocation({
    select: (location) => location.pathname.split("/").filter(Boolean).length > 1,
  });
  // Older settled chats are not in the shells; the shelf reads them in pages while open.
  const [settledOpen, setSettledOpen] = useState(false);
  const [settledVisibleCount, setSettledVisibleCount] = useState(THREAD_LIST_SETTLED_PAGE_COUNT);
  const settledShelf = useOlderSettledShelf({
    scopes: environments.map(({ environmentId }) => ({ environmentId, projectIds: null })),
    expanded: settledOpen,
    visibleCount: settledVisibleCount,
  });
  const onSettleAction = useAgentThreadSettleAction();
  const [selectBoard] = useState(createAgentsBoardSelector);
  // Pending parent changes show at once (see useSetAgentRunParent).
  const threads = useAgentThreadShells(query.trim().length > 0);

  // React Compiler caches these only while no hook call sits between uses of `threads`.
  // Delegated tasks live in the thread details' Lineage section, never this roster.
  const sidebarThreads = selectAgentSidebarThreads(threads);
  const { groups, orphaned } = groupAgentThreads(profiles, sidebarThreads);
  const allThreads = [...groups.values(), orphaned].flat();
  const activeByProfile = new Map(
    [...groups].map(([profileId, group]) => [profileId, countActive(group)]),
  );
  // Every chat, subagents included: children and subagents both keep a parent busy.
  const pendingWork = selectAgentRunPendingWork(threads, scheduledWakeKeys);
  const runByKey = new Map(
    threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]),
  );
  // Runs another run created fold into that run's card (see nestAgentRuns).
  const board = selectBoard({
    threads: sidebarThreads,
    // Pinned chats stay at the top of the list no matter which agent filter or
    // search is active, so they are selected outside the filtered set.
    pinned: selectPinnedAgentThreads(allThreads),
    filter,
    query,
    pendingWork,
  });
  const { pinned, active } = board.lists;
  const listedSettled = board.lists.settled.filter(settledShelf.isListed);
  const shownSettled = listedSettled.slice(0, settledVisibleCount);
  const settledCanShowMore =
    listedSettled.length > shownSettled.length ||
    settledShelfFrontier([...settledShelf.environments.values()]) !== null;
  const visible = [...active, ...shownSettled, ...board.orphaned];

  useOlderSettledShelfGrowth(settledShelf, listedSettled);
  const onThreadContextMenu = useAgentThreadContextMenu(visible, threads);
  return (
    <div className="agents-page" data-thread-selected={selected}>
      <AgentsTopbar query={query} onQueryChange={setQuery} />
      <AgentsUnavailableNotice />
      <AgentsLoadingNotice ready={ready} />
      <main
        ref={attachWorkspace}
        className="agents-workspace"
        aria-label="Agents workspace"
        style={paneStyle}
      >
        <AgentsRail
          filter={filter}
          onFilterChange={setFilter}
          activeTotal={countActive(allThreads)}
          activeByProfile={activeByProfile}
        />
        <section className="agents-threads" aria-label="Threads">
          <header>
            <div className="agents-threads-heading">
              <h2>
                Threads
                {filter !== null
                  ? ` · ${profiles.find((profile) => profile.profileId === filter)?.name ?? "Agent unavailable"}`
                  : ""}
              </h2>
              <p>Active & unread</p>
            </div>
            <NewAgentChatButton />
          </header>
          {visible.length === 0 && pinned.length === 0 && !settledCanShowMore && (
            <p role="status" className="agent-empty">
              {query
                ? "No chats match your search."
                : profiles.length === 0
                  ? "No agents yet. Create an agent to start a chat."
                  : "No threads here yet."}
            </p>
          )}
          <AgentThreadList
            threads={active}
            all={threads}
            pinned={pinned}
            orphaned={board.orphaned}
            settledShelf={{
              threads: shownSettled,
              open: settledOpen,
              onOpenChange: setSettledOpen,
              canShowMore: settledCanShowMore,
              loading: settledShelf.loading,
              failed: settledShelf.failed,
              onShowMore: () => {
                settledShelf.retry();
                if (!settledShelf.failed)
                  setSettledVisibleCount((count) => count + THREAD_LIST_SETTLED_PAGE_COUNT);
              },
            }}
            profiles={profiles}
            childrenByKey={board.childrenByKey}
            childWorkByKey={board.childWorkByKey}
            pendingWork={pendingWork}
            runByKey={runByKey}
            onContextMenu={onThreadContextMenu}
            onSettleAction={onSettleAction}
          />
        </section>
        <div className="agents-pane-resize" data-pane="threads">
          <RightPanelResizeHandle handlers={threadsHandlers} />
        </div>
        <section className="agents-chat-pane">
          <Outlet />
        </section>
      </main>
    </div>
  );
}
