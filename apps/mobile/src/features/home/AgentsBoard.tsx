import { useAtom, useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useMessages } from "gt-react-native";
import { memo, type ReactNode, useCallback, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MCP_GATEWAY_RUNTIME_MODE_LABELS,
  type McpGatewayProfile,
} from "@t3tools/contracts/settings";
import {
  agentRunLinkTargets,
  agentRunParentKey,
  agentMoveTargetsFor,
  applyAgentParentOverridesToParentKeys,
  createAgentMoveTargetIndexer,
  createAgentsBoardSelector,
  resolveAgentRunStatus,
  selectAgentChildrenAwaitingUser,
  selectAgentRunPendingWork,
  selectAgentSidebarThreads,
  type AgentChildRun,
  type AgentMoveTargetIndex,
  type AgentRunPendingWork,
} from "@t3tools/client-runtime/state/agents";
import {
  childStatusBucket,
  countChildStatusBuckets,
  selectChildAvatars,
  type ChildStatusCounts,
} from "@t3tools/client-runtime/state/child-status-counts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  hasUnseenCompletion,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveGatewayProfileModelSelection } from "@t3tools/client-runtime/gateway";
import { normalizeAgentTags } from "@t3tools/client-runtime/state/agentIdentity";
import { AgentAvatar } from "../../components/AgentAvatar";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import {
  agentAppearance,
  agentModelLabel,
  threadAgentAppearance,
  useAgentProfiles,
  useScheduledWakeThreadKeys,
  type AgentAppearance,
} from "../../state/agents";
import { useStableCallback } from "../../lib/useStableCallback";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  useAgentMoveTargetParentKeys,
  useProject,
  useQuietThreadShells,
} from "../../state/entities";
import { useExpandedParents } from "../../state/expanded-parents";
import { AgentChildSummary, type AgentChildAvatar } from "./AgentChildSummary";
import { AgentsOverviewSection } from "./AgentsOverviewSection";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironments } from "../../state/environments";
import { useWorkspaceState } from "../../state/workspace";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { usePendingTaskListActions } from "./usePendingTaskListActions";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useThreadListActions } from "./useThreadListActions";
import { ThreadRowStatus, threadRowStatusLabel } from "../threads/thread-list-items";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { agentsBoardSelectionAtom } from "./agents-board-state";
import {
  AgentCardDragProvider,
  AgentCardDragSource,
  useAgentCardDragState,
  type AgentCardDragSubject,
} from "./AgentCardDrag";
import type { ParentDrop } from "./agent-parenting";
import { useThreadParentActions } from "./useThreadParentActions";
import * as Dialog from "../../components/ui/Dialog";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";

const BOARD_TABS = [
  { value: "agents", label: "Agents" },
  { value: "threads", label: "Threads" },
] as const;

/** Sits in the list's bar beside search, so it costs no list height. */
export function WorkspaceBoardToggle(props: { readonly fill?: boolean }) {
  const [selection, setSelection] = useAtom(agentsBoardSelectionAtom);
  return (
    <View style={props.fill ? undefined : { width: 148 }}>
      <SegmentedControl
        options={BOARD_TABS}
        selected={selection.tab}
        onSelect={(tab) => setSelection({ ...selection, tab })}
        role="tab"
        size="compact"
      />
    </View>
  );
}

const agentRunStatusLabel = (thread: EnvironmentThreadShell, status: ThreadListStatus) =>
  threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    unread: hasUnseenCompletion(thread),
  });

const isConnectionStatus = (status: ThreadListStatus) =>
  status === "connecting" || status === "reconnecting" || status === "offline";

interface AgentActivity {
  readonly active: number;
  readonly working: number;
  readonly attention: number;
}

type BoardRow =
  | {
      readonly thread: EnvironmentThreadShell;
      readonly depth: number;
      readonly pendingWork: AgentRunPendingWork | null;
    }
  | {
      readonly kind: "settled" | "card-settled";
      readonly key: string;
      readonly count: number;
      readonly open: boolean;
    }
  | {
      readonly kind: "card-children";
      readonly key: string;
      readonly open: boolean;
      readonly counts: ChildStatusCounts;
      readonly avatars: readonly AgentChildAvatar[];
      readonly overflow: number;
    }
  | {
      readonly kind: "card-waiting";
      readonly key: string;
      readonly thread: EnvironmentThreadShell;
    };

const NO_ACTIVITY: AgentActivity = { active: 0, working: 0, attention: 0 };

function agentActivityLabel(activity: AgentActivity): string {
  if (activity.active === 0) return "No open chats";
  return [
    `${activity.active} open`,
    ...(activity.working > 0 ? [`${activity.working} working`] : []),
    ...(activity.attention > 0 ? [`${activity.attention} need input`] : []),
  ].join(" · ");
}

export function AgentsBoard(props: {
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onStartAgentChat: (profileId: string, environmentId: EnvironmentId | null) => void;
  readonly onSelectPendingTask: (task: PendingNewTask) => void;
  readonly searchQuery: string;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: readonly { environmentId: EnvironmentId; projectId: string }[] | null;
  readonly topInset?: number;
  /** For a list whose bar has no room for the Agents/Threads toggle. */
  readonly listHeader?: ReactNode;
}) {
  const m = useMessages();
  const syncedThreads = useQuietThreadShells();
  // Parent moves show at once and roll back if the server rejects them.
  const { threads, setParent, readThreadGraph, parentOverrides } =
    useThreadParentActions(syncedThreads);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const { environments } = useEnvironments();
  const { state: catalogState } = useWorkspaceState();
  const insets = useSafeAreaInsets();
  const [selection, setSelection] = useAtom(agentsBoardSelectionAtom);
  const [settledOpen, setSettledOpen] = useState(false);
  const { settleThread, unsettleThread, pinThread, unpinThread } = useThreadListActions();
  const pending = usePendingNewTasks();
  const selectDetail = useSelectWorkspaceDetail();
  const { confirmDeletePendingTask } = usePendingTaskListActions((params) =>
    selectDetail({ name: "Thread", params }),
  );
  const profiles = useAgentProfiles();
  const profileId = profiles.some((profile) => profile.profileId === selection.profileId)
    ? selection.profileId
    : null;
  const selectAgent = (id: string | null) => setSelection({ ...selection, profileId: id });
  // Delegated tasks belong to their parent chat's lineage, never this roster.
  const scoped = useMemo(
    () =>
      selectAgentSidebarThreads(threads).filter(
        (thread) =>
          thread.archivedAt === null &&
          (props.environmentId === null || thread.environmentId === props.environmentId) &&
          (!props.projectRefs ||
            props.projectRefs.some(
              (ref) =>
                ref.environmentId === thread.environmentId && ref.projectId === thread.projectId,
            )),
      ),
    [threads, props.environmentId, props.projectRefs],
  );
  const scheduledWakeKeys = useScheduledWakeThreadKeys();
  // Every chat, subagents included: children and subagents both keep a parent busy.
  const pendingWork = useMemo(
    () => selectAgentRunPendingWork(threads, scheduledWakeKeys),
    [threads, scheduledWakeKeys],
  );
  const activityByProfile = useMemo(() => {
    const activity = new Map<string, { active: number; working: number; attention: number }>();
    for (const thread of scoped) {
      const id = thread.profileSnapshot?.profileId;
      if (!id || thread.settledAt !== null) continue;
      const entry = activity.get(id) ?? { active: 0, working: 0, attention: 0 };
      const bucket = childStatusBucket(
        resolveAgentRunStatus(thread, pendingWork.get(`${thread.environmentId}:${thread.id}`)),
        false,
      );
      entry.active += 1;
      if (bucket === "running") entry.working += 1;
      if (bucket === "needsInput") entry.attention += 1;
      activity.set(id, entry);
    }
    return activity;
  }, [scoped, pendingWork]);
  const [selectBoard] = useState(createAgentsBoardSelector);
  const board = useMemo(
    () =>
      selectBoard({
        threads: scoped,
        filter: profileId,
        query: props.searchQuery,
        pendingWork,
      }),
    [selectBoard, scoped, profileId, props.searchQuery, pendingWork],
  );
  const childrenByKey = board.childrenByKey;
  // Settled parents sit behind one toggle row between the open and settled
  // chats; each card's settled child agents sit behind that card's own toggle,
  // so opening one never floods the list with every other card's history.
  const [expandedCards, setExpandedCards] = useState<ReadonlySet<string>>(new Set());
  const toggleCard = useCallback(
    (key: string) =>
      setExpandedCards((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [],
  );
  // Each card's child list starts collapsed to one summary line; the choice is
  // saved on the device and shared with the thread sidebar's parent rows.
  const {
    expanded: expandedParents,
    toggle: toggleParent,
    ensureExpanded: ensureParentExpanded,
  } = useExpandedParents();
  const rows = useMemo((): BoardRow[] => {
    const workOf = (thread: EnvironmentThreadShell) =>
      pendingWork.get(`${thread.environmentId}:${thread.id}`) ?? null;
    const childRows = (children: readonly AgentChildRun<EnvironmentThreadShell>[]): BoardRow[] =>
      children.map((child) => ({
        thread: child.thread,
        depth: child.depth + 1,
        pendingWork: workOf(child.thread),
      }));
    const append = (items: readonly EnvironmentThreadShell[]): BoardRow[] =>
      items.flatMap((thread) => {
        const key = `${thread.environmentId}:${thread.id}`;
        const children = childrenByKey.get(key);
        const settledChildren = children?.settled ?? [];
        const open = expandedCards.has(key);
        const live = children?.live ?? [];
        const card: BoardRow = { thread, depth: 0, pendingWork: workOf(thread) };
        if (live.length + settledChildren.length === 0) return [card];
        // Links and secrets only the user can answer stay in view even with the list closed.
        const waiting = selectAgentChildrenAwaitingUser(children).map((child): BoardRow => ({
          kind: "card-waiting",
          key,
          thread: child,
        }));
        const entries = [...live, ...settledChildren].map(({ thread: child }) => {
          const status = resolveAgentRunStatus(child, workOf(child));
          const label = agentRunStatusLabel(child, status)?.label;
          return {
            thread: child,
            bucket: childStatusBucket(status, child.settledAt !== null),
            updatedAt: child.updatedAt,
            statusLabel: label ? m(label) : null,
          };
        });
        const avatars = selectChildAvatars(entries);
        const listOpen = expandedParents.has(key);
        const summary: BoardRow = {
          kind: "card-children",
          key,
          open: listOpen,
          counts: countChildStatusBuckets(entries, (entry) => entry.bucket),
          avatars: avatars.shown.map(({ thread: child, bucket, statusLabel }) => ({
            thread: child,
            bucket,
            statusLabel,
            agent: threadAgentAppearance(child.profileSnapshot, profiles),
          })),
          overflow: avatars.overflow,
        };
        if (!listOpen) return [card, ...waiting, summary];
        return [
          card,
          ...waiting,
          summary,
          ...childRows(live),
          ...(settledChildren.length > 0
            ? [{ kind: "card-settled" as const, key, count: settledChildren.length, open }]
            : []),
          ...(open ? childRows(settledChildren) : []),
        ];
      });
    const settledCount = board.lists.settled.length;
    // Rows carry their counts so the list re-renders them when the filter changes.
    return [
      ...append(board.lists.pinned),
      ...append(board.lists.active),
      ...(settledCount > 0
        ? [{ kind: "settled" as const, key: "settled", count: settledCount, open: settledOpen }]
        : []),
      ...(settledOpen ? append(board.lists.settled) : []),
    ];
  }, [board, childrenByKey, settledOpen, expandedCards, expandedParents, pendingWork, profiles, m]);
  const jumpItems = useMemo(
    () =>
      rows.flatMap((row) =>
        "kind" in row ? [] : [{ type: "agent-thread" as const, thread: row.thread }],
      ),
    [rows],
  );
  useThreadJumpShortcuts(jumpItems, props.onSelectThread);
  const search = props.searchQuery.trim().toLocaleLowerCase();
  const scopedPending = pending.flatMap((task) => {
    const profileSelection =
      task.kind === "pending" ? task.creation.profileSelection : task.draft.profileSelection;
    return profileSelection &&
      (profileId === null || profileSelection.profileId === profileId) &&
      (props.environmentId === null || task.environmentId === props.environmentId) &&
      (!props.projectRefs ||
        props.projectRefs.some(
          (ref) => ref.environmentId === task.environmentId && ref.projectId === task.projectId,
        )) &&
      task.title.toLocaleLowerCase().includes(search)
      ? [
          {
            task,
            agent: threadAgentAppearance({ ...profileSelection, profileName: null }, profiles),
          },
        ]
      : [];
  });
  /** Why a chat with this agent cannot start here, or null when it can. */
  const unavailableReason = (profile: McpGatewayProfile): string | null => {
    if (profile.runtimeMode === "read-only") return "Read-only agent";
    const connected = environments.filter(
      (environment) =>
        environment.connection.phase === "connected" &&
        (props.environmentId === null || environment.environmentId === props.environmentId),
    );
    if (connected.length === 0) return "Offline";
    const hosting = connected.filter(
      (environment) =>
        (!profile.environmentIds?.length ||
          profile.environmentIds.includes(environment.environmentId)) &&
        environment.serverConfig?.settings.mcpGatewayProfiles.some(
          (candidate) =>
            candidate.profileId === profile.profileId && candidate.revision === profile.revision,
        ),
    );
    if (hosting.length === 0) return "Not on this environment";
    return hosting.some((environment) => {
      const providers = configs.get(environment.environmentId)?.providers;
      return providers && resolveGatewayProfileModelSelection(profile, providers);
    })
      ? null
      : "Model unavailable";
  };
  const startChat = (id: string) => props.onStartAgentChat(id, props.environmentId);
  const linkable = useMemo(() => threads.filter((thread) => thread.archivedAt === null), [threads]);
  const runByKey = useMemo(
    () => new Map(linkable.map((thread) => [`${thread.environmentId}:${thread.id}`, thread])),
    [linkable],
  );
  // Every card reads the drag context and takes the menu handlers, so these keep one identity.
  const linkTargetsFor = useStableCallback((key: string) => {
    const all = readThreadGraph().filter((thread) => thread.archivedAt === null);
    const run =
      all.find((thread) => `${thread.environmentId}:${thread.id}` === key) ?? runByKey.get(key);
    return run ? agentRunLinkTargets(run, all) : new Set<string>();
  });
  const moveUnder = useStableCallback((thread: EnvironmentThreadShell, parentKey: string) => {
    const parent = runByKey.get(parentKey);
    if (parent) void setParent(thread, parent);
  });
  const removeFromParent = useStableCallback(
    (thread: EnvironmentThreadShell) => void setParent(thread, null),
  );
  const onDrop = useStableCallback((subject: AgentCardDragSubject, drop: ParentDrop) => {
    const thread = runByKey.get(subject.key);
    if (!thread) return;
    if (drop.kind === "nest") moveUnder(thread, drop.parentKey);
    else if (drop.kind === "rejected") moveUnder(thread, drop.targetKey);
    else if (drop.kind === "detach") removeFromParent(thread);
  });
  const onSelectThread = useStableCallback(props.onSelectThread);
  // The menu offers the open top-level chats, the same cards a drag can reach.
  const reactiveParentKeys = useAgentMoveTargetParentKeys();
  const moveTargetParentKeys = useMemo(
    () => applyAgentParentOverridesToParentKeys(reactiveParentKeys, parentOverrides),
    [reactiveParentKeys, parentOverrides],
  );
  const [indexMoveTargets] = useState(createAgentMoveTargetIndexer);
  const moveTargetIndex = useMemo(
    () => indexMoveTargets([...board.lists.pinned, ...board.lists.active], moveTargetParentKeys),
    [indexMoveTargets, board.lists.pinned, board.lists.active, moveTargetParentKeys],
  );
  const selectedProfile = profiles.find((profile) => profile.profileId === profileId);
  const renderRow = useCallback(
    ({ item }: { item: (typeof rows)[number] }) => {
      if ("kind" in item && item.kind === "card-children") {
        return (
          <AgentChildSummary
            parentKey={item.key}
            open={item.open}
            counts={item.counts}
            avatars={item.avatars}
            overflow={item.overflow}
            onToggle={toggleParent}
            onSelectThread={onSelectThread}
          />
        );
      }
      if ("kind" in item && item.kind === "card-waiting") {
        return <AwaitingUserRow thread={item.thread} onSelectThread={onSelectThread} />;
      }
      if ("kind" in item) {
        const showOrHide = `${item.open ? "Hide" : "Show"} ${item.count}`;
        return item.kind === "settled" ? (
          <ListToggle
            text={`${showOrHide} ${item.count === 1 ? "settled chat" : "settled chats"}`}
            open={item.open}
            onToggle={() => setSettledOpen((open) => !open)}
          />
        ) : (
          <ListToggle
            text={`${showOrHide} ${item.count === 1 ? "settled child agent" : "settled child agents"}`}
            open={item.open}
            nested
            onToggle={() => toggleCard(item.key)}
          />
        );
      }
      const environment = environments.find(
        (candidate) => candidate.environmentId === item.thread.environmentId,
      );
      const connected = environment?.connection.phase === "connected";
      const capabilities = configs.get(item.thread.environmentId)?.environment.capabilities;
      return (
        <AgentChatCard
          {...item}
          profiles={profiles}
          connected={connected}
          environmentLabel={environments.length > 1 ? environment?.label : undefined}
          canSettle={connected && capabilities?.threadSettlement === true}
          canPin={connected && capabilities?.threadPinning === true}
          moveTargetIndex={moveTargetIndex}
          onSelectThread={onSelectThread}
          onMoveUnder={moveUnder}
          onRemoveFromParent={removeFromParent}
          settleThread={settleThread}
          unsettleThread={unsettleThread}
          pinThread={pinThread}
          unpinThread={unpinThread}
        />
      );
    },
    [
      toggleCard,
      toggleParent,
      moveTargetIndex,
      moveUnder,
      removeFromParent,
      environments,
      configs,
      profiles,
      onSelectThread,
      settleThread,
      unsettleThread,
      pinThread,
      unpinThread,
    ],
  );

  const connecting =
    catalogState.isLoadingConnections ||
    (catalogState.hasConnectingEnvironment && !catalogState.hasLoadedShellSnapshot);
  const boardEmpty = connecting ? (
    <EmptyState
      variant="plain"
      title="Connecting"
      detail="Loading agents and chats from your environments."
    />
  ) : !catalogState.hasConnections ? (
    <EmptyState
      variant="plain"
      title="No environments connected"
      detail="Connect an environment to see its agents and chats."
    />
  ) : profiles.length === 0 && !catalogState.hasReadyEnvironment ? (
    // Agents come from connected environments, so offline is not "none yet".
    <EmptyState
      variant="plain"
      title="Environments offline"
      detail="Agents appear once an environment reconnects."
    />
  ) : profiles.length === 0 ? (
    <EmptyState
      variant="plain"
      title="No agents yet"
      detail="Create agents on web or desktop. They show up here once saved."
    />
  ) : null;

  return (
    <AgentCardDragProvider linkTargetsFor={linkTargetsFor} onDrop={onDrop}>
      <LegendList
        renderScrollComponent={Platform.OS === "ios" ? NativeScrollView : undefined}
        style={{ flex: 1 }}
        data={boardEmpty ? [] : rows}
        keyExtractor={(row) =>
          "kind" in row ? `${row.kind}:${row.key}` : `${row.thread.environmentId}:${row.thread.id}`
        }
        estimatedItemSize={76}
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: props.topInset ?? 0,
          paddingBottom: Math.max(insets.bottom, 24) + 148,
        }}
        ListHeaderComponent={
          <View>
            {props.listHeader}
            {boardEmpty ?? (
              <>
                <AgentStrip
                  profiles={profiles}
                  selectedProfileId={profileId}
                  activityByProfile={activityByProfile}
                  unavailableReason={unavailableReason}
                  onSelect={selectAgent}
                  onStartChat={startChat}
                />
                {selectedProfile ? (
                  <AgentHero
                    agent={agentAppearance(selectedProfile, profiles)}
                    profile={selectedProfile}
                    machineLabels={environments.flatMap((environment) =>
                      selectedProfile.environmentIds?.includes(environment.environmentId)
                        ? [environment.label]
                        : [],
                    )}
                    activity={activityByProfile.get(selectedProfile.profileId) ?? NO_ACTIVITY}
                    unavailableReason={unavailableReason(selectedProfile)}
                    onStartChat={() => startChat(selectedProfile.profileId)}
                  />
                ) : search.length === 0 ? (
                  <AgentsOverviewSection
                    threads={threads}
                    profiles={profiles}
                    scheduledWakeKeys={scheduledWakeKeys}
                    onSelectThread={onSelectThread}
                    onExpandRunners={ensureParentExpanded}
                  />
                ) : null}
                <SectionLabel
                  title="Open chats"
                  count={
                    board.lists.pinned.length + board.lists.active.length + scopedPending.length
                  }
                />
                {scopedPending.map(({ task, agent }) => (
                  <PendingAgentTaskRow
                    key={task.key}
                    task={task}
                    agent={agent}
                    onOpen={props.onSelectPendingTask}
                    onDiscard={confirmDeletePendingTask}
                  />
                ))}
              </>
            )}
          </View>
        }
        ListEmptyComponent={
          boardEmpty || scopedPending.length > 0 ? null : (
            <Text className="mx-4 rounded-[18px] bg-card px-4 py-5 text-center text-sm text-foreground-muted">
              {search
                ? "No matching agent chats."
                : selectedProfile
                  ? `No open chats with ${selectedProfile.name}.`
                  : "No open agent chats. Choose an agent above to start one."}
            </Text>
          )
        }
        renderItem={renderRow}
      />
      {settledOpen && !boardEmpty ? (
        // Hundreds of settled chats can follow the toggle, so closing them
        // never needs a scroll back to it.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Hide settled chats"
          onPress={() => setSettledOpen(false)}
          className="absolute flex-row items-center gap-1.5 self-center rounded-full border border-border-subtle bg-card px-4 py-2.5 shadow-sm active:opacity-70"
          style={{ bottom: Math.max(insets.bottom, 24) + 76 }}
        >
          <SymbolView
            name="chevron.up"
            size={12}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
          <Text className="text-sm font-t3-medium text-foreground">Hide settled chats</Text>
        </Pressable>
      ) : null}
    </AgentCardDragProvider>
  );
}

function ListToggle(props: {
  readonly text: string;
  readonly open: boolean;
  /** Under a card, indented to its child agents. */
  readonly nested?: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <View className={props.nested ? undefined : "pt-2"}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.open }}
        onPress={props.onToggle}
        className={cn(
          "flex-row items-center gap-1.5 self-start rounded-full px-2 py-2 active:opacity-60",
          props.nested ? "ms-12" : "mx-4",
        )}
      >
        <SymbolView
          name={props.open ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <Text className="text-sm font-t3-medium text-foreground-muted">{props.text}</Text>
      </Pressable>
    </View>
  );
}

/** A child stuck on a link or secret only the user can give, shown on its parent card. */
function AwaitingUserRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Waiting for you: ${props.thread.title}`}
      accessibilityHint="Opens this child chat."
      onPress={() => props.onSelectThread(props.thread)}
      className="my-0.5 me-4 ms-10 flex-row items-center gap-2 rounded-full bg-warning px-3 py-2 active:opacity-60"
    >
      <SymbolView
        name="link"
        size={12}
        tintColorClassName="accent-warning-foreground"
        type="monochrome"
      />
      <Text className="text-xs font-t3-bold text-warning-foreground">Waiting for you</Text>
      <Text className="min-w-0 shrink text-xs text-foreground-secondary" numberOfLines={1}>
        {props.thread.title}
      </Text>
    </Pressable>
  );
}

function SectionLabel(props: { readonly title: string; readonly count?: number }) {
  return (
    <View className="flex-row items-baseline gap-2 px-5 pb-2 pt-5">
      <Text className="text-xs font-t3-bold uppercase tracking-wide text-foreground-muted">
        {props.title}
      </Text>
      {props.count ? (
        <Text className="text-xs tabular-nums text-foreground-tertiary">{props.count}</Text>
      ) : null}
    </View>
  );
}

/**
 * Filter tiles: All, then every agent as its icon over its name, with a dot
 * when it has work in flight. Tap filters to the agent's page; long press
 * offers its actions.
 */
function AgentStrip(props: {
  readonly profiles: ReadonlyArray<McpGatewayProfile>;
  readonly selectedProfileId: string | null;
  readonly activityByProfile: ReadonlyMap<string, AgentActivity>;
  readonly unavailableReason: (profile: McpGatewayProfile) => string | null;
  readonly onSelect: (profileId: string | null) => void;
  readonly onStartChat: (profileId: string) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 12, gap: 4 }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="All agents"
        accessibilityState={{ selected: props.selectedProfileId === null }}
        onPress={() => props.onSelect(null)}
        className={cn(
          "min-h-11 w-16 items-center gap-1 rounded-[14px] border px-1 py-1",
          props.selectedProfileId === null ? "border-primary bg-secondary" : "border-transparent",
        )}
      >
        <View className="h-8 w-8 items-center justify-center rounded-full bg-card">
          <SymbolView
            name="square.grid.2x2"
            size={16}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </View>
        <Text className="text-xs font-t3-medium text-foreground" numberOfLines={1}>
          All
        </Text>
      </Pressable>
      {props.profiles.map((profile) => {
        const agent = agentAppearance(profile, props.profiles);
        const activity = props.activityByProfile.get(profile.profileId);
        const selected = props.selectedProfileId === profile.profileId;
        const reason = props.unavailableReason(profile);
        return (
          <Menu
            key={profile.profileId}
            shouldOpenOnLongPress
            title={[profile.name, agentModelLabel(profile)].filter(Boolean).join(" · ")}
            accessibilityLabel={`Actions for ${profile.name}`}
            actions={[
              { id: "show", title: "Show chats", image: "line.3.horizontal.decrease" },
              {
                id: "new-chat",
                title: "New chat",
                image: "square.and.pencil",
                ...(reason ? { subtitle: reason, attributes: { disabled: true } } : {}),
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "show") props.onSelect(profile.profileId);
              else if (nativeEvent.event === "new-chat") props.onStartChat(profile.profileId);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${profile.name}${activity ? `, ${agentActivityLabel(activity)}` : ""}`}
              accessibilityHint="Shows this agent's details and chats. Long press for actions."
              accessibilityState={{ selected }}
              onPress={() => props.onSelect(profile.profileId)}
              className={cn(
                "min-h-11 w-16 items-center gap-1 rounded-[14px] border px-1 py-1",
                selected ? "border-primary bg-secondary" : "border-transparent",
              )}
            >
              <View>
                <AgentAvatar
                  icon={agent.icon}
                  iconId={profile.iconId}
                  color={agent.color}
                  size={32}
                />
                {activity && (activity.working > 0 || activity.attention > 0) ? (
                  <View
                    className={cn(
                      "absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-background",
                      activity.attention > 0 ? "bg-warning-foreground" : "bg-primary",
                    )}
                  />
                ) : null}
              </View>
              <Text className="text-xs font-t3-medium text-foreground" numberOfLines={1}>
                {profile.name}
              </Text>
            </Pressable>
          </Menu>
        );
      })}
    </ScrollView>
  );
}

function AgentMeta(props: { readonly profile: McpGatewayProfile }) {
  return (
    <Text className="text-sm text-foreground-muted" numberOfLines={1}>
      {[
        agentModelLabel(props.profile) ?? "Default model",
        MCP_GATEWAY_RUNTIME_MODE_LABELS[props.profile.runtimeMode],
        ...(props.profile.interactionMode === "plan" ? ["Plan mode"] : []),
      ].join(" · ")}
    </Text>
  );
}

function NewChatButton(props: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`New chat with ${props.name}`}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "flex-row items-center justify-center gap-2 rounded-full px-5 py-3 active:opacity-70",
        props.disabled ? "bg-subtle" : "bg-primary",
      )}
    >
      <SymbolView
        name="square.and.pencil"
        size={15}
        tintColorClassName={props.disabled ? "accent-icon-muted" : "accent-primary-foreground"}
        type="monochrome"
      />
      <Text
        className={cn(
          "text-base font-t3-bold",
          props.disabled ? "text-foreground-muted" : "text-primary-foreground",
        )}
      >
        New chat
      </Text>
    </Pressable>
  );
}

/** The selected agent's page: who it is, how it runs, and a way to start a chat. */
function AgentHero(props: {
  readonly agent: AgentAppearance;
  readonly profile: McpGatewayProfile;
  /** Labels of the machines the agent is limited to; empty means any. */
  readonly machineLabels: readonly string[];
  readonly activity: AgentActivity;
  readonly unavailableReason: string | null;
  readonly onStartChat: () => void;
}) {
  const tags = normalizeAgentTags(props.profile.tags ?? []);
  const skills = props.profile.skillIds?.length ?? 0;
  return (
    <View className="mx-4 mt-4 gap-4 rounded-[22px] border border-border-subtle bg-card p-4">
      <View className="flex-row items-center gap-3">
        <AgentAvatar
          icon={props.agent.icon}
          iconId={props.profile.iconId}
          color={props.agent.color}
          size={52}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-xl font-t3-bold text-foreground" numberOfLines={1}>
            {props.profile.name}
          </Text>
          <AgentMeta profile={props.profile} />
        </View>
      </View>
      {props.profile.description ? (
        <Text className="text-base leading-normal text-foreground-secondary">
          {props.profile.description}
        </Text>
      ) : null}
      {tags.length > 0 ? (
        <View
          className="flex-row flex-wrap gap-1.5"
          accessibilityLabel={`Roles: ${tags.join(", ")}`}
        >
          {tags.map((tag) => (
            <View key={tag} className="rounded-full bg-secondary px-2.5 py-1">
              <Text className="text-xs font-t3-medium text-foreground-secondary">{tag}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <Text className="text-sm text-foreground-muted">
        {[
          agentActivityLabel(props.activity),
          skills === 0 ? null : `${skills} ${skills === 1 ? "skill" : "skills"}`,
          props.profile.environmentIds?.length
            ? props.machineLabels.join(", ") || "Unavailable machine"
            : "Any machine",
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <View className="gap-2">
        <NewChatButton
          name={props.profile.name}
          disabled={props.unavailableReason !== null}
          onPress={props.onStartChat}
        />
        {props.unavailableReason ? (
          <Text className="text-center text-xs text-foreground-muted">
            {props.unavailableReason}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function PendingAgentTaskRow(props: {
  readonly task: PendingNewTask;
  readonly agent: AgentAppearance | null;
  readonly onOpen: (task: PendingNewTask) => void;
  readonly onDiscard: (task: PendingNewTask) => void;
}) {
  const { task, agent } = props;
  return (
    <View className="mx-4 my-1 flex-row items-center gap-3 rounded-[18px] border border-dashed border-border bg-card px-3.5 py-3">
      <Pressable
        accessibilityRole="button"
        onPress={() => props.onOpen(task)}
        className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
      >
        <AgentAvatar icon={agent?.icon} color={agent?.color ?? null} size={32} />
        <View className="min-w-0 flex-1">
          <Text className="text-base font-t3-medium text-foreground" numberOfLines={1}>
            {task.title}
          </Text>
          <Text className="mt-0.5 text-xs text-foreground-muted" numberOfLines={1}>
            {[task.kind === "pending" ? "Queued" : "Draft", agent?.name]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Discard ${task.title}`}
        onPress={() => props.onDiscard(task)}
        hitSlop={8}
        className="rounded-full px-2 py-1 active:opacity-60"
      >
        <Text className="text-sm font-t3-medium text-danger-foreground">Discard</Text>
      </Pressable>
    </View>
  );
}

type AgentChatCardProps = Pick<
  ReturnType<typeof useThreadListActions>,
  "settleThread" | "unsettleThread" | "pinThread" | "unpinThread"
> & {
  readonly thread: EnvironmentThreadShell;
  readonly profiles: ReadonlyArray<McpGatewayProfile>;
  readonly depth: number;
  /** Work outside this chat's own turn (see selectAgentRunPendingWork). */
  readonly pendingWork: AgentRunPendingWork | null;
  readonly connected: boolean;
  readonly environmentLabel: string | undefined;
  readonly canSettle: boolean;
  readonly canPin: boolean;
  /** The open top-level chats, for the non-drag way to move this one under another. */
  readonly moveTargetIndex: AgentMoveTargetIndex;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onMoveUnder: (thread: EnvironmentThreadShell, parentKey: string) => void;
  readonly onRemoveFromParent: (thread: EnvironmentThreadShell) => void;
};

const MOVE_UNDER_PREFIX = "move-under:";

// Every prop keeps its identity until this card changes, or each board update renders every row.
const AgentChatCard = memo(function AgentChatCard(props: AgentChatCardProps) {
  const { thread } = props;
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const agent = threadAgentAppearance(thread.profileSnapshot, props.profiles);
  const moveTargets = agentMoveTargetsFor(thread, props.moveTargetIndex);
  const key = `${thread.environmentId}:${thread.id}`;
  const parentKey = agentRunParentKey(thread);
  const dragState = useAgentCardDragState(key);
  const status = resolveAgentRunStatus(thread, props.pendingWork);
  const statusLabel = agentRunStatusLabel(thread, status);
  const meta = [
    agent?.name,
    props.environmentLabel,
    props.connected || isConnectionStatus(status) ? null : "Offline",
  ]
    .filter(Boolean)
    .join(" · ");
  const nested = props.depth > 0;
  const onMenuAction = (action: string) => {
    if (action.startsWith(MOVE_UNDER_PREFIX)) {
      props.onMoveUnder(thread, action.slice(MOVE_UNDER_PREFIX.length));
    } else if (action === "remove-parent") {
      props.onRemoveFromParent(thread);
    } else if (action === "pin" || action === "unpin") {
      void (action === "unpin" ? props.unpinThread(thread) : props.pinThread(thread)).catch(
        (error) => Dialog.alert("Could not pin chat", String(error)),
      );
    } else if (action === "restore") {
      props.unsettleThread(thread);
    } else if (action === "settle") {
      void props
        .settleThread(thread)
        .catch((error) => Dialog.alert("Could not settle chat", String(error)));
    }
  };
  const lifecycleActions = [
    thread.pinnedAt
      ? { id: "unpin", title: "Unpin", image: "pin.slash" }
      : { id: "pin", title: "Pin", image: "pin" },
    thread.settledAt
      ? { id: "restore", title: "Restore", image: "arrow.uturn.backward" }
      : { id: "settle", title: "Settle", image: "checkmark" },
  ].map((action) => ({
    ...action,
    attributes: {
      disabled: action.id === "pin" || action.id === "unpin" ? !props.canPin : !props.canSettle,
    },
  }));
  const parentActions = [
    ...(moveTargets.length > 0
      ? [
          {
            id: "move-under",
            title: parentKey ? "Move to another parent" : "Make child of…",
            image: "arrow.triangle.branch",
            attributes: { disabled: !props.connected },
            subactions: moveTargets.map((target) => ({
              id: `${MOVE_UNDER_PREFIX}${target.key}`,
              title: target.title,
            })),
          },
        ]
      : []),
    ...(parentKey
      ? [
          {
            id: "remove-parent",
            title: "Remove from parent",
            image: "arrow.uturn.backward",
            attributes: { disabled: !props.connected },
          },
        ]
      : []),
  ];
  return (
    <AgentCardDragSource
      enabled={props.connected}
      subject={{ key, title: thread.title, agent, currentParentKey: parentKey }}
      className="my-1 me-4"
    >
      <View
        className={cn(
          "flex-row items-center rounded-[18px] border",
          // Child chats sit on a recessed tint with a softer edge, so they read
          // as part of the parent above rather than as more top-level cards.
          dragState === "target"
            ? "border-primary bg-secondary"
            : dragState === "rejected"
              ? "border-danger-border bg-card"
              : nested
                ? "border-border-subtle bg-card-alt"
                : "border-border bg-card",
          dragState === "lifted" && "opacity-40",
        )}
        style={{ marginStart: 16 + Math.min(props.depth, 4) * 16 }}
        accessibilityHint="Long press and drag onto another chat to make it a child."
      >
        <Pressable
          accessibilityRole="button"
          onPress={() => props.onSelectThread(thread)}
          className="min-w-0 flex-1 flex-row items-center gap-3 py-3 ps-3.5 active:opacity-70"
        >
          <AgentAvatar icon={agent?.icon} color={agent?.color ?? null} size={nested ? 26 : 34} />
          <View className="min-w-0 flex-1">
            <View className="flex-row items-center gap-1.5">
              {!nested && project ? (
                <ProjectFavicon
                  environmentId={project.environmentId}
                  projectTitle={project.title}
                  workspaceRoot={project.workspaceRoot}
                  faviconPath={project.faviconPath}
                  projectIcon={project.projectIcon}
                  size={14}
                />
              ) : null}
              <Text
                className={cn(
                  "min-w-0 flex-1 font-t3-medium text-foreground",
                  nested ? "text-sm" : "text-base",
                  thread.settledAt !== null && "text-foreground-muted",
                )}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {thread.title}
              </Text>
            </View>
            <View className="mt-1 flex-row items-center gap-1.5">
              {statusLabel ? (
                <ThreadRowStatus
                  environmentId={thread.environmentId}
                  selected={false}
                  value={{ kind: "run", label: statusLabel, timerStartedAt: null }}
                />
              ) : null}
              <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
                {meta}
              </Text>
              {thread.pinnedAt ? (
                <SymbolView
                  name="pin"
                  size={11}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              ) : null}
            </View>
          </View>
        </Pressable>
        <Menu
          accessibilityLabel={`Actions for ${thread.title}`}
          actions={[...parentActions, ...lifecycleActions]}
          onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
        >
          <View className="h-11 w-11 items-center justify-center">
            <SymbolView
              name="ellipsis"
              size={16}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </View>
        </Menu>
      </View>
    </AgentCardDragSource>
  );
});
