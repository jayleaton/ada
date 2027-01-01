import {
  childStatusBucket,
  countChildStatusBuckets,
  selectChildAvatars,
  type ChildStatusBucket,
} from "@t3tools/client-runtime/state/child-status-counts";
import { toggleExpandedParent, useExpandedParentKeys } from "../../hooks/useExpandedParents";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { part, plural, useGT, useMessages } from "gt-react";
import { ProviderPackageIcon } from "../chat/ProviderPackageIcon";
import { PROVIDER_ICON_BY_PROVIDER } from "../chat/providerIconUtils";
import { providerClients } from "../settings/providerDriverMeta";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { ProjectFavicon } from "../ProjectFavicon";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CornerLeftUpIcon,
  LinkIcon,
  PinIcon,
} from "lucide-react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import {
  memo,
  useContext,
  useId,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useAtomValue } from "@effect/atom-react";
import { useDraggable } from "@dnd-kit/core";
import { AgentRunDragContext, agentChildDragId } from "./agentRunDrag";
import { Link, useLocation } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useProject, useThreadShellSelector } from "../../state/entities";
import { type McpGatewayProfile } from "@t3tools/contracts/settings";
import { CHILD_STATUS_COLORS } from "../ChildStatusCounts";
import { AgentIcon } from "./AgentIcon";
import {
  AgentChildAvatarStack,
  AgentChildSummaryText,
  agentChildSummaryText,
  type AgentChildAvatarEntry,
} from "./AgentChildSummary";
import {
  useEnvironmentConnected,
  useEnvironmentMachineKind,
  useEnvironmentResolvedLabel,
} from "../../state/environments";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  resolveThreadStatusPresentation,
  TopStatusIcon,
} from "../sidebar/threadStatusPresentation";
import {
  agentAccentColor,
  resolveAgentRunStatus,
  runAgentName,
  selectAgentChildrenAwaitingUser,
  type AgentCardChildren,
  type AgentChildRun,
  type AgentRunContextMenu,
  type AgentRunPendingWork,
} from "./agents.logic";
import {
  useLinkedThreadPullRequest,
  prStatusIndicator,
  linkedPullRequestSnapshotStatus,
} from "../ThreadStatusIndicators";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { textDirection } from "../../textDirection";

/** A chat's status with the label a thread row gives it, or no label when it has nothing to say. */
function presentAgentRunStatus(
  gt: ReturnType<typeof useGT>,
  thread: EnvironmentThreadShell,
  pendingWork: AgentRunPendingWork | null,
) {
  const status = resolveAgentRunStatus(thread, pendingWork);
  const presentation = resolveThreadStatusPresentation(gt, {
    status,
    goal: thread.goal?.status === "active",
    woke: false,
    unread: hasUnseenCompletion(thread),
  });
  return { status, presentation };
}

function AgentRunStatus({
  thread,
  pendingWork,
  showDoneFallback = false,
}: {
  thread: EnvironmentThreadShell;
  pendingWork: AgentRunPendingWork | null;
  showDoneFallback?: boolean;
}) {
  const gt = useGT();
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[`${thread.environmentId}:${thread.id}`],
  );
  const lastVisitedAt =
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt) ?? null;
  const { presentation } = presentAgentRunStatus(gt, { ...thread, lastVisitedAt }, pendingWork);
  if (presentation === null) {
    if (!showDoneFallback) return null;
    return <span className="agent-status text-muted-foreground">{gt`Done`}</span>;
  }
  return (
    <span className={cn("agent-status", presentation.className)}>
      {!showDoneFallback && <TopStatusIcon icon={presentation.icon} />}
      {presentation.label}
    </span>
  );
}

/** Isolated project atom subscription so collapsed cards show project identity without churn. */
function AgentCardProjectBadge({ thread }: { thread: EnvironmentThreadShell }) {
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  if (!project) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="agent-thread-project-badge" />}>
        <ProjectFavicon project={project} className="size-3.5 shrink-0" defer />
        <span className="agent-thread-project-name" dir="ltr">
          {project.title}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top">{project.title}</TooltipPopup>
    </Tooltip>
  );
}

/** Isolated minute + live-timestamp subscription so streaming ticks never re-render the card. */
function AgentThreadRelativeTime({ thread }: { thread: EnvironmentThreadShell }) {
  const m = useMessages();
  useNowMinute();
  const liveTimestamp = useThreadShellSelector(
    scopeThreadRef(thread.environmentId, thread.id),
    (shell) => (shell === null ? null : (shell.latestUserMessageAt ?? shell.updatedAt)),
  );
  const timestamp = liveTimestamp ?? thread.latestUserMessageAt ?? thread.updatedAt;
  const relativeTime = formatCompactRelativeTime(timestamp, m) || undefined;
  return (
    <Tooltip>
      <TooltipTrigger render={<time className="agent-thread-time" dateTime={timestamp} />}>
        {relativeTime === "just now" ? "now" : relativeTime}
      </TooltipTrigger>
      <TooltipPopup>{new Date(timestamp).toLocaleString()}</TooltipPopup>
    </Tooltip>
  );
}

function openKeyboardContextMenu(
  event: ReactKeyboardEvent<HTMLElement>,
  thread: EnvironmentThreadShell,
  onContextMenu: AgentRunContextMenu,
  isChildRow = false,
) {
  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  void onContextMenu(thread, { x: rect.left + 16, y: rect.bottom }, isChildRow);
}

interface ChildRunRowProps {
  child: AgentChildRun<EnvironmentThreadShell>;
  bucket: ChildStatusBucket;
  profiles: readonly McpGatewayProfile[] | undefined;
  /** Work outside each run's own turn (see selectAgentRunPendingWork). */
  childPendingWork: ReadonlyMap<string, AgentRunPendingWork> | undefined;
  onContextMenu: AgentRunContextMenu;
}

// The router percent-encodes ids such as `mcp:launch:…` in the pathname.
const isRunPath = (pathname: string, run: { environmentId: string; id: string }) =>
  decodeURIComponent(pathname) === `/agents/${run.environmentId}/${run.id}`;

// Swapping the ref in when a run becomes current reveals it without an effect.
const revealCurrentRun = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

function AgentChildRunLink({
  child: { thread: run, depth },
  bucket,
  profiles,
  childPendingWork,
  onContextMenu,
  onPointerDown,
}: ChildRunRowProps & {
  onPointerDown?: (event: ReactPointerEvent<HTMLAnchorElement>) => void;
}) {
  const isCurrent = useLocation({
    select: (location) => isRunPath(location.pathname, run),
  });
  const agent = runAgentName(run, profiles);
  return (
    <Link
      to="/agents/$environmentId/$threadId"
      params={{ environmentId: run.environmentId, threadId: run.id }}
      ref={isCurrent ? revealCurrentRun : undefined}
      className="agent-thread-child"
      data-current={isCurrent}
      style={
        {
          "--agent-color": agentAccentColor(agent.profile, profiles),
          "--agent-state-color": CHILD_STATUS_COLORS[bucket],
          paddingInlineStart: `${6 + depth * 12}px`,
        } as CSSProperties
      }
      {...(onPointerDown ? { onPointerDown } : {})}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void onContextMenu(run, { x: event.clientX, y: event.clientY }, true);
      }}
      onKeyDown={(event) => openKeyboardContextMenu(event, run, onContextMenu, true)}
    >
      <span className="agent-thread-child-badge" data-bucket={bucket} aria-hidden="true">
        {run.profileSnapshot === undefined ? (
          <span>{agent.name.slice(0, 1).toUpperCase()}</span>
        ) : (
          <AgentIcon icon={agent.profile?.icon} iconId={agent.profile?.iconId} />
        )}
      </span>
      {run.pinnedAt != null && run.settledAt === null && (
        <PinIcon aria-label="Pinned" className="agent-thread-child-pin" size={10} />
      )}
      <span className="agent-thread-child-agent">{agent.name}</span>
      <span className="agent-thread-child-dot" aria-hidden="true">
        ·
      </span>
      <span className="agent-thread-child-title" dir={textDirection(run.title)}>
        {run.title}
      </span>
      <AgentRunStatus
        thread={run}
        pendingWork={childPendingWork?.get(`${run.environmentId}:${run.id}`) ?? null}
        showDoneFallback
      />
    </Link>
  );
}

/** A child row that can be dragged onto another card or out of this one. */
function DraggableAgentChildRun(props: ChildRunRowProps & { anchorKey: string }) {
  const key = `${props.child.thread.environmentId}:${props.child.thread.id}`;
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: agentChildDragId(key),
    data: { anchorKey: props.anchorKey },
  });
  return (
    <li ref={setNodeRef} className="agent-thread-child-row" data-dragging={isDragging || undefined}>
      <AgentChildRunLink
        {...props}
        // The row starts its own drag, not the card's.
        onPointerDown={(event) => {
          listeners?.onPointerDown?.(event);
          event.stopPropagation();
        }}
      />
    </li>
  );
}

/**
 * The open child chat's row when the list would otherwise hide it (closed
 * dropdown or folded overflow), so the board always marks it.
 */
function PinnedCurrentChildRun({
  entries,
  currentKey,
  profiles,
  childPendingWork,
  onContextMenu,
}: {
  entries: readonly {
    readonly run: AgentChildRun<EnvironmentThreadShell>;
    readonly bucket: ChildStatusBucket;
  }[];
  currentKey: string | null;
  profiles: readonly McpGatewayProfile[] | undefined;
  childPendingWork: ReadonlyMap<string, AgentRunPendingWork> | undefined;
  onContextMenu: AgentRunContextMenu;
}) {
  const current = entries.find(
    ({ run }) => `${run.thread.environmentId}:${run.thread.id}` === currentKey,
  );
  if (!current) return null;
  return (
    <li className="agent-thread-child-row">
      <AgentChildRunLink
        child={{ ...current.run, depth: 0 }}
        bucket={current.bucket}
        profiles={profiles}
        childPendingWork={childPendingWork}
        onContextMenu={onContextMenu}
      />
    </li>
  );
}

/**
 * Machine and repo info shown inside the expanded dropdown, mounted only while
 * expanded so collapsed cards never subscribe to environment or project atoms.
 */
function AgentThreadExpandedMeta({
  thread,
  parentRun,
  profiles,
}: {
  thread: EnvironmentThreadShell;
  parentRun?: EnvironmentThreadShell | null | undefined;
  profiles: readonly McpGatewayProfile[] | undefined;
}) {
  const gt = useGT();
  const environmentLabel = useEnvironmentResolvedLabel(thread.environmentId);
  const machineKind = useEnvironmentMachineKind(thread.environmentId);
  const connected = useEnvironmentConnected(thread.environmentId);
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  return (
    <div className="agent-thread-expanded-meta">
      <span className="agent-thread-project">
        <EnvironmentMachineIcon
          kind={machineKind}
          className="mr-1.5 inline-block size-3.5 align-[-2px]"
          aria-hidden="true"
        />
        <bdi>{environmentLabel ?? gt`Machine unavailable`}</bdi>/
        <bdi>{project?.title ?? gt`Project unavailable`}</bdi>
      </span>
      {!connected && <span className="agent-thread-time">{gt`Offline`}</span>}
      {parentRun && (
        <Link
          to="/agents/$environmentId/$threadId"
          params={{ environmentId: parentRun.environmentId, threadId: parentRun.id }}
          className="agent-thread-pr agent-thread-parent"
          aria-label={`Created by ${runAgentName(parentRun, profiles).name}: ${parentRun.title}`}
        >
          <CornerLeftUpIcon size={12} aria-hidden="true" />
          <span className="agent-thread-pr-repository">
            {runAgentName(parentRun, profiles).name} · {parentRun.title}
          </span>
        </Link>
      )}
    </div>
  );
}

/**
 * The PRs a card lists: the thread's visible links, else its legacy linked and
 * branch PRs (servers without multi-PR links).
 */
function cardPullRequests(thread: EnvironmentThreadShell) {
  const links = visibleThreadPullRequests(thread.pullRequests ?? []);
  if (links.length > 0) return links;
  return [thread.linkedPullRequest, thread.branchPullRequest].filter(
    (reference, index, references): reference is NonNullable<typeof reference> =>
      reference != null && references.findIndex((item) => item?.url === reference.url) === index,
  );
}

/**
 * A card's expanded PR list. Mounted only while expanded, so collapsed cards
 * never query PR details.
 */
function AgentThreadPullRequests({ id, thread }: { id: string; thread: EnvironmentThreadShell }) {
  const prReference = thread.linkedPullRequest ?? thread.branchPullRequest;
  const linkedPr = useLinkedThreadPullRequest(thread.environmentId, prReference);
  const prStatus = prStatusIndicator(linkedPr?.pr ?? null, linkedPr?.sourceControlProvider);
  const openPrLink = useOpenPrLink();
  const badges = cardPullRequests(thread).map((reference) => {
    if ("source" in reference) {
      const detail = linkedPullRequestSnapshotStatus(reference);
      return {
        reference,
        status: prStatusIndicator(detail?.pr ?? null, detail?.sourceControlProvider),
      };
    }
    return { reference, status: reference === prReference ? prStatus : null };
  });
  return (
    <div id={id} className="agent-thread-pr-list">
      {badges.map(({ reference, status }) => (
        <Tooltip key={reference.url}>
          <TooltipTrigger
            render={
              <a
                href={reference.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`agent-thread-pr ${status?.colorClass ?? "text-muted-foreground"}`}
                aria-label={status?.tooltip ?? `Open PR #${reference.number}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) =>
                  openPrLink(event, reference.url, undefined, thread.environmentId)
                }
              />
            }
          >
            <PullRequestGlyph.pullRequest size={12} aria-hidden="true" />
            <span className="agent-thread-pr-repository">{reference.repository}</span>
            <span>#{reference.number}</span>
          </TooltipTrigger>
          <TooltipPopup>
            {status?.tooltip ?? `${reference.repository} #${reference.number}`}
          </TooltipPopup>
        </Tooltip>
      ))}
    </div>
  );
}

/**
 * Expanded dropdown body: machine/repo info, progressive runner rows, and folded
 * Pull requests section. Mounted only when the card is expanded.
 */
function AgentCardExpandedBody({
  thread,
  anchorKey,
  parentRun,
  entries,
  currentKey,
  profiles,
  childPendingWork,
  pullRequestCount,
  onContextMenu,
}: {
  thread: EnvironmentThreadShell;
  anchorKey: string;
  parentRun?: EnvironmentThreadShell | null | undefined;
  entries: readonly {
    readonly run: AgentChildRun<EnvironmentThreadShell>;
    readonly bucket: ChildStatusBucket;
  }[];
  currentKey: string | null;
  profiles: readonly McpGatewayProfile[] | undefined;
  childPendingWork: ReadonlyMap<string, AgentRunPendingWork> | undefined;
  pullRequestCount: number;
  onContextMenu: AgentRunContextMenu;
}) {
  const gt = useGT();
  const { childDragEnabled } = useContext(AgentRunDragContext);
  const [showAllRunners, setShowAllRunners] = useState(false);
  const [pullRequestsOpen, setPullRequestsOpen] = useState(false);
  const pullRequestListId = useId();

  // Show all urgent/active runners plus at least one recent completed runner, folding long histories.
  const activeRunnersCount = entries.filter(
    ({ bucket }) => bucket !== "done" && bucket !== "waiting",
  ).length;
  const initialLimit =
    entries.length <= 4
      ? entries.length
      : Math.max(2, activeRunnersCount + (entries.length > activeRunnersCount ? 1 : 0));
  const visibleEntries = showAllRunners ? entries : entries.slice(0, initialLimit);
  const hiddenRunnerCount = entries.length - visibleEntries.length;
  const currentShown = visibleEntries.some(
    ({ run }) => `${run.thread.environmentId}:${run.thread.id}` === currentKey,
  );

  const renderRow = (entry: (typeof entries)[number]) => {
    const key = `${entry.run.thread.environmentId}:${entry.run.thread.id}`;
    return childDragEnabled ? (
      <DraggableAgentChildRun
        key={key}
        child={entry.run}
        bucket={entry.bucket}
        anchorKey={anchorKey}
        profiles={profiles}
        childPendingWork={childPendingWork}
        onContextMenu={onContextMenu}
      />
    ) : (
      <li key={key} className="agent-thread-child-row">
        <AgentChildRunLink
          child={entry.run}
          bucket={entry.bucket}
          profiles={profiles}
          childPendingWork={childPendingWork}
          onContextMenu={onContextMenu}
        />
      </li>
    );
  };

  return (
    <div className="agent-thread-expanded" data-testid="agent-card-expanded">
      <AgentThreadExpandedMeta thread={thread} parentRun={parentRun} profiles={profiles} />
      {entries.length > 0 && (
        <ul className="agent-thread-runners" aria-label={gt`Runners`}>
          {!currentShown && (
            <PinnedCurrentChildRun
              entries={entries}
              currentKey={currentKey}
              profiles={profiles}
              childPendingWork={childPendingWork}
              onContextMenu={onContextMenu}
            />
          )}
          {visibleEntries.map(renderRow)}
          {hiddenRunnerCount > 0 && (
            <li>
              <button
                type="button"
                className="agent-thread-children-toggle"
                aria-expanded={false}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setShowAllRunners(true)}
              >
                {gt`Show ${plural(
                  { count: hiddenRunnerCount },
                  {
                    one: part`${{ count: hiddenRunnerCount }} more runner`,
                    other: part`${{ count: hiddenRunnerCount }} more runners`,
                  },
                )}`}
              </button>
            </li>
          )}
          {showAllRunners && entries.length > initialLimit && (
            <li>
              <button
                type="button"
                className="agent-thread-children-toggle"
                aria-expanded={true}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setShowAllRunners(false)}
              >
                {gt`Show fewer runners`}
              </button>
            </li>
          )}
        </ul>
      )}
      {pullRequestCount > 0 && (
        <div className="agent-thread-prs" aria-label={gt`Pull requests`}>
          <button
            type="button"
            className="agent-thread-prs-toggle"
            aria-expanded={pullRequestsOpen}
            aria-controls={pullRequestsOpen ? pullRequestListId : undefined}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setPullRequestsOpen((open) => !open);
            }}
          >
            <span className="agent-thread-prs-toggle-label">
              {pullRequestsOpen ? (
                <ChevronDownIcon size={12} aria-hidden="true" />
              ) : (
                <ChevronRightIcon size={12} aria-hidden="true" />
              )}
              <span>{gt`Pull requests`}</span>
            </span>
            <span className="agent-thread-prs-count">{pullRequestCount}</span>
          </button>
          {pullRequestsOpen && <AgentThreadPullRequests id={pullRequestListId} thread={thread} />}
        </div>
      )}
    </div>
  );
}

/**
 * Memoized: a drag re-renders every sortable wrapper on each hover change, and
 * the cards themselves only need to render when their run changes. Every prop
 * must keep its identity until then (see createAgentsBoardSelector).
 */
export const ThreadCard = memo(function ThreadCard({
  thread,
  profile,
  profiles,
  childRuns,
  parentRun,
  pendingWork = null,
  childPendingWork,
  onContextMenu,
}: {
  profile?: McpGatewayProfile | undefined;
  /** Resolves the agents of related runs; falls back to their snapshot names. */
  profiles?: readonly McpGatewayProfile[] | undefined;
  /** Runs folded into this card by nestAgentRuns. */
  childRuns?: AgentCardChildren<EnvironmentThreadShell> | undefined;
  /** The run that created this one, when this card stands on its own. */
  parentRun?: EnvironmentThreadShell | null | undefined;
  /** Work outside this run's own turn (see selectAgentRunPendingWork). */
  pendingWork?: AgentRunPendingWork | null;
  /** Statuses of `childRuns` rows alone, so another card's child never renders this one. */
  childPendingWork?: ReadonlyMap<string, AgentRunPendingWork> | undefined;
  thread: EnvironmentThreadShell;
  onContextMenu: AgentRunContextMenu;
}) {
  const gt = useGT();
  const anchorKey = `${thread.environmentId}:${thread.id}`;
  const pathname = useLocation({ select: (location) => location.pathname });
  const isCurrent = isRunPath(pathname, thread);
  const open = useExpandedParentKeys().includes(anchorKey);
  const { instanceId } = thread.modelSelection;
  const provider = useAtomValue(providersIgnoringCheckedAtAtom(thread.environmentId), (providers) =>
    providers.find((candidate) => candidate.instanceId === instanceId),
  );
  const ModelProviderIcon = provider ? PROVIDER_ICON_BY_PROVIDER[provider.driver] : undefined;
  const modelPackageIcon = provider ? providerClients.get(provider.driver)?.icon : undefined;
  const model = provider?.models.find(
    (candidate) => candidate.slug === thread.modelSelection.model,
  );
  const modelLabel = model?.name ?? thread.modelSelection.model;
  const pullRequestCount = cardPullRequests(thread).length;
  // Link and secret cards deep in a child only the user can answer, so they surface here.
  const awaitingUser = selectAgentChildrenAwaitingUser(childRuns);

  const allChildRuns = childRuns ? [...childRuns.live, ...childRuns.settled] : [];
  const childEntries = allChildRuns.map((run) => {
    const { status, presentation } = presentAgentRunStatus(
      gt,
      run.thread,
      childPendingWork?.get(`${run.thread.environmentId}:${run.thread.id}`) ?? null,
    );
    const bucket = childStatusBucket(status, run.thread.settledAt !== null);
    return {
      run,
      avatar: {
        thread: run.thread,
        statusLabel: presentation?.label ?? null,
        bucket,
        updatedAt: run.thread.updatedAt,
      } satisfies AgentChildAvatarEntry,
      bucket,
    };
  });
  const hasChildren = childEntries.length > 0;
  const counts = hasChildren
    ? countChildStatusBuckets(childEntries, (entry) => entry.bucket)
    : null;
  const avatars = hasChildren
    ? selectChildAvatars(childEntries.map((entry) => entry.avatar))
    : null;
  const currentChildMatch = hasChildren
    ? childEntries.find(({ run }) => isRunPath(pathname, run.thread))
    : undefined;
  const currentChildKey = currentChildMatch
    ? `${currentChildMatch.run.thread.environmentId}:${currentChildMatch.run.thread.id}`
    : null;

  const agentLabel = profile?.name ?? thread.profileSnapshot?.profileName ?? gt`Removed agent`;
  const toggleLabel =
    hasChildren && counts
      ? `${childEntries.length} child ${childEntries.length === 1 ? "chat" : "chats"}: ${agentChildSummaryText(counts)}`
      : open
        ? gt`Hide thread details`
        : gt`Show thread details`;

  return (
    <div
      ref={isCurrent ? revealCurrentRun : undefined}
      className="agent-thread-container"
      data-agent-card-key={anchorKey}
      data-current={isCurrent}
      data-expanded={open || undefined}
      style={{ "--agent-color": agentAccentColor(profile, profiles) } as CSSProperties}
    >
      <div className="agent-thread-face">
        <Link
          to="/agents/$environmentId/$threadId"
          params={{ environmentId: thread.environmentId, threadId: thread.id }}
          className="agent-thread"
          onContextMenu={(event) => {
            event.preventDefault();
            void onContextMenu(thread, { x: event.clientX, y: event.clientY });
          }}
          onKeyDown={(event) => openKeyboardContextMenu(event, thread, onContextMenu)}
        >
          <div className="agent-thread-title">
            <span className="agent-thread-headline">
              {thread.profileSnapshot && (
                <Tooltip>
                  <TooltipTrigger
                    render={<span className="agent-thread-agent-icon" aria-label={agentLabel} />}
                  >
                    <AgentIcon icon={profile?.icon} iconId={profile?.iconId} />
                  </TooltipTrigger>
                  <TooltipPopup>{agentLabel}</TooltipPopup>
                </Tooltip>
              )}
              {(ModelProviderIcon || modelPackageIcon) && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="agent-thread-model" aria-label={`Model: ${modelLabel}`} />
                    }
                  >
                    {ModelProviderIcon ? (
                      <ModelProviderIcon className="size-3.5" aria-hidden="true" />
                    ) : modelPackageIcon ? (
                      <ProviderPackageIcon
                        icon={modelPackageIcon}
                        className="size-3.5"
                        aria-hidden="true"
                      />
                    ) : null}
                  </TooltipTrigger>
                  <TooltipPopup>{modelLabel}</TooltipPopup>
                </Tooltip>
              )}
              {thread.pinnedAt != null && (
                <PinIcon aria-label="Pinned" className="agent-thread-pin" size={11} />
              )}
              <strong className="agent-thread-title-text" dir={textDirection(thread.title)}>
                {thread.title}
              </strong>
            </span>
            <AgentThreadRelativeTime thread={thread} />
          </div>
          {hasChildren ? (
            <>
              <div className="agent-thread-project-row">
                <AgentCardProjectBadge thread={thread} />
              </div>
              <div className="agent-child-summary">
                {avatars && (
                  <AgentChildAvatarStack
                    avatars={avatars.shown}
                    overflow={avatars.overflow}
                    profiles={profiles}
                  />
                )}
                {counts && <AgentChildSummaryText counts={counts} />}
              </div>
            </>
          ) : (
            <div className="agent-child-summary">
              <AgentCardProjectBadge thread={thread} />
              <div className="agent-thread-inline-status">
                <AgentRunStatus thread={thread} pendingWork={pendingWork} />
              </div>
            </div>
          )}
        </Link>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="agent-child-summary-toggle"
                aria-expanded={open}
                aria-label={toggleLabel}
                data-testid="agent-child-runs-toggle"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleExpandedParent(anchorKey);
                }}
              />
            }
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
            />
          </TooltipTrigger>
          <TooltipPopup side="top">{toggleLabel}</TooltipPopup>
        </Tooltip>
      </div>
      {awaitingUser.length > 0 && (
        <ul className="agent-thread-awaiting" aria-label="Child chats waiting for you">
          {awaitingUser.map((child) => (
            <li key={`${child.environmentId}:${child.id}`}>
              <Link
                to="/agents/$environmentId/$threadId"
                params={{ environmentId: child.environmentId, threadId: child.id }}
                className="agent-thread-awaiting-row"
                aria-label={`${child.title} needs a link or secret from you`}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <LinkIcon size={12} aria-hidden="true" />
                <span className="agent-thread-awaiting-label">Waiting for you</span>
                <span className="agent-thread-child-title">{child.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!open && currentChildKey !== null && (
        <ul className="agent-thread-pinned-current" aria-label={gt`Current runner`}>
          <PinnedCurrentChildRun
            entries={childEntries}
            currentKey={currentChildKey}
            profiles={profiles}
            childPendingWork={childPendingWork}
            onContextMenu={onContextMenu}
          />
        </ul>
      )}
      {open && (
        <AgentCardExpandedBody
          thread={thread}
          anchorKey={anchorKey}
          parentRun={parentRun}
          entries={childEntries}
          currentKey={currentChildKey}
          profiles={profiles}
          childPendingWork={childPendingWork}
          pullRequestCount={pullRequestCount}
          onContextMenu={onContextMenu}
        />
      )}
    </div>
  );
});
