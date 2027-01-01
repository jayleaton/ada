import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import { msg, part, plural, type Msg } from "gt-i18n";

import {
  selectAgentChildrenAwaitingUser,
  selectAgentRunPendingWork,
  selectAgentSidebarThreads,
  selectAgentsBoard,
  type AgentCardChildren,
  type AgentRunPendingWork,
} from "./agents.ts";
import { childStatusBucket } from "./childStatusCounts.ts";
import type { EnvironmentThreadShell } from "./shell.ts";
import { resolveThreadListStatus, type ThreadListStatus } from "./threadStatus.ts";

export type AgentsOverviewTone = "warning" | "error" | "success" | "info" | "muted";

export type AgentsOverviewActionKind = "approve" | "respond" | "inspect" | "view-runners" | "open";

export interface AgentsOverviewItem {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  /** The specific thread (Captain or child) an action jumps to when clicked. */
  readonly targetThread: EnvironmentThreadShell;
  readonly profileName: string;
  readonly title: string;
  readonly summary: string | Msg;
  readonly tone: AgentsOverviewTone;
  readonly needsAttention: boolean;
  readonly actionKind: AgentsOverviewActionKind;
  readonly actionLabel: string | Msg;
  readonly activityAt: string;
  readonly signature: string;
  readonly settled: boolean;
  readonly dismissed: boolean;
}

export interface AgentsOverviewSelection {
  readonly items: readonly AgentsOverviewItem[];
  readonly attentionItems: readonly AgentsOverviewItem[];
  readonly historyItems: readonly AgentsOverviewItem[];
}

const HISTORY_LIMIT = 20;

const threadKey = (thread: { environmentId: string; id: string }) =>
  `${thread.environmentId}:${thread.id}`;

function resolveProfileName(
  thread: EnvironmentThreadShell,
  profiles: readonly McpGatewayProfile[],
): string {
  const id = thread.profileSnapshot?.profileId;
  return (
    (id ? profiles.find((candidate) => candidate.profileId === id)?.name : undefined) ??
    thread.profileSnapshot?.profileName ??
    "Agent"
  );
}

/**
 * Objective run status independent of `lastVisitedAt`, so clicking between
 * threads never rewrites or flickers the Overview timeline.
 */
function resolveOverviewRunStatus(
  thread: EnvironmentThreadShell,
  pendingWork: AgentRunPendingWork | null,
): ThreadListStatus {
  const status = resolveThreadListStatus(thread);
  if (pendingWork === null || thread.settledAt !== null) return status;
  if (status !== "ready" && status !== "waiting") return status;
  return pendingWork;
}

/** True only when a non-settled thread has a live runtime approval request (never PRs or finished runs). */
function hasLiveApprovalRequest(thread: EnvironmentThreadShell, status: ThreadListStatus): boolean {
  if (status !== "approval" || thread.settledAt !== null) return false;
  const runtimeStatus = thread.runtime?.status;
  return (
    runtimeStatus !== "completed" &&
    runtimeStatus !== "failed" &&
    runtimeStatus !== "cancelled" &&
    runtimeStatus !== "interrupted"
  );
}

function latestIsoTimestamp(candidates: readonly (string | null | undefined)[]): string {
  let latest = "";
  for (const value of candidates) {
    if (value && value > latest) latest = value;
  }
  return latest;
}

function deriveOverviewItem(input: {
  readonly thread: EnvironmentThreadShell;
  readonly children: AgentCardChildren<EnvironmentThreadShell> | undefined;
  readonly pendingWork: ReadonlyMap<string, AgentRunPendingWork>;
  readonly profiles: readonly McpGatewayProfile[];
  readonly scheduledWakeKeys: ReadonlySet<string>;
  readonly dismissedSignatures: Readonly<Record<string, string>>;
  readonly settled: boolean;
}): AgentsOverviewItem {
  const { thread, children, pendingWork, profiles, scheduledWakeKeys, dismissedSignatures } = input;
  const key = threadKey(thread);
  const profileName = resolveProfileName(thread, profiles);
  const liveChildren = children?.live ?? [];
  const settledChildren = children?.settled ?? [];
  const totalChildren = liveChildren.length + settledChildren.length;

  const activityAt =
    latestIsoTimestamp([
      thread.updatedAt,
      thread.latestRun?.completedAt,
      thread.settledAt,
      ...liveChildren.map((child) => child.thread.updatedAt),
    ]) || thread.updatedAt;

  if (input.settled) {
    const signature = `settled:${activityAt}`;
    return {
      key,
      thread,
      targetThread: thread,
      profileName,
      title: thread.title,
      summary: msg("Settled."),
      tone: "muted",
      needsAttention: false,
      actionKind: "open",
      actionLabel: msg("Open"),
      activityAt,
      signature,
      settled: true,
      dismissed: dismissedSignatures[key] === signature,
    };
  }

  const status = resolveOverviewRunStatus(thread, pendingWork.get(key) ?? null);
  const childEntries = liveChildren.map(({ thread: child }) => {
    const childStatus = resolveOverviewRunStatus(child, pendingWork.get(threadKey(child)) ?? null);
    return {
      thread: child,
      status: childStatus,
      bucket: childStatusBucket(childStatus, child.settledAt !== null),
    };
  });

  const awaitingUser = selectAgentChildrenAwaitingUser(children);
  const inputChild =
    childEntries.find((entry) => entry.status === "input" || entry.status === "action")?.thread ??
    null;
  const approvalChild =
    childEntries.find((entry) => hasLiveApprovalRequest(entry.thread, entry.status))?.thread ??
    null;
  const failedChild =
    childEntries.find((entry) => entry.status === "failed" || entry.status === "limited")?.thread ??
    null;
  const runningChildren = childEntries.filter((entry) => entry.bucket === "running");
  const latestCompletedChild =
    childEntries
      .filter(
        (entry) =>
          entry.bucket === "done" &&
          entry.thread.latestRun?.status === "completed" &&
          entry.thread.updatedAt >= thread.updatedAt,
      )
      .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt))[0]?.thread ?? null;

  let summary: string | Msg;
  let tone: AgentsOverviewTone;
  let needsAttention = false;
  let actionKind: AgentsOverviewActionKind;
  let actionLabel: string | Msg;
  let targetThread: EnvironmentThreadShell = thread;
  let reasonKey: string;

  if (awaitingUser.length > 0) {
    const waitingChild = awaitingUser[0]!;
    tone = "warning";
    needsAttention = true;
    actionKind = "respond";
    actionLabel = msg("Answer");
    targetThread = waitingChild;
    summary = msg`${{ title: waitingChild.title }} needs a link or secret from you.`;
    reasonKey = `action-child-${waitingChild.id}`;
  } else if (status === "input" || status === "action" || inputChild !== null) {
    tone = "warning";
    needsAttention = true;
    actionKind = "respond";
    actionLabel = msg("Answer");
    if (inputChild !== null) {
      targetThread = inputChild;
      summary = msg`${{ agent: resolveProfileName(inputChild, profiles) }} has a question on ${{ title: inputChild.title }}.`;
      reasonKey = `input-child-${inputChild.id}`;
    } else if (status === "action") {
      summary = msg("Needs an action only you can complete.");
      reasonKey = "action";
    } else {
      summary = msg("Has a question waiting for your answer.");
      reasonKey = "input";
    }
  } else if (hasLiveApprovalRequest(thread, status) || approvalChild !== null) {
    tone = "warning";
    needsAttention = true;
    actionKind = "approve";
    actionLabel = msg("Approve");
    if (approvalChild !== null) {
      targetThread = approvalChild;
      summary = msg`${{ agent: resolveProfileName(approvalChild, profiles) }} needs approval on ${{ title: approvalChild.title }}.`;
      reasonKey = `approval-child-${approvalChild.id}`;
    } else {
      summary = msg("Waiting for your approval to continue.");
      reasonKey = "approval";
    }
  } else if (status === "failed" || status === "limited" || failedChild !== null) {
    tone = "error";
    actionKind = "inspect";
    actionLabel = msg("Inspect");
    if (status === "limited") {
      summary = msg("Paused by a usage limit.");
      reasonKey = "limited";
    } else if (failedChild !== null) {
      targetThread = failedChild;
      summary = msg`${{ agent: resolveProfileName(failedChild, profiles) }} failed on ${{ title: failedChild.title }}.`;
      reasonKey = `failed-child-${failedChild.id}`;
    } else {
      summary = msg("Latest run failed.");
      reasonKey = "failed";
    }
  } else if (status === "offline" || status === "reconnecting" || status === "connecting") {
    tone = "error";
    actionKind = "open";
    actionLabel = msg("Open");
    summary = msg("Machine connection interrupted.");
    reasonKey = `connection-${status}`;
  } else if (runningChildren.length > 0) {
    tone = "info";
    actionKind = "view-runners";
    actionLabel = msg("View runners");
    if (runningChildren.length === 1) {
      const runner = runningChildren[0]!.thread;
      summary = msg`${{ agent: resolveProfileName(runner, profiles) }} is working on ${{ title: runner.title }}.`;
      reasonKey = `running-1-${runner.id}`;
    } else {
      const count = runningChildren.length;
      summary = msg`${plural({ count }, { one: part`${{ count }} runner is working.`, other: part`${{ count }} runners are working.` })}`;
      reasonKey = `running-${count}`;
    }
  } else if (status === "working" || status === "preparing") {
    tone = "info";
    actionKind = "open";
    actionLabel = msg("Open");
    summary = msg("Working on the current task.");
    reasonKey = `working-${status}`;
  } else if (thread.hasActionableProposedPlan) {
    tone = "success";
    actionKind = "open";
    actionLabel = msg("Open");
    summary = msg("Proposed plan is ready.");
    reasonKey = "proposed-plan";
  } else if (status === "waiting" || scheduledWakeKeys.has(key)) {
    tone = "muted";
    actionKind = "open";
    actionLabel = msg("Open");
    if (scheduledWakeKeys.has(key)) {
      summary = msg("Scheduled to wake automatically.");
      reasonKey = "waiting-scheduled";
    } else {
      summary = msg("Waiting on background work.");
      reasonKey = "waiting";
    }
  } else if (latestCompletedChild !== null) {
    tone = "success";
    actionKind = "open";
    actionLabel = msg("Open");
    targetThread = latestCompletedChild;
    summary = msg`${{ agent: resolveProfileName(latestCompletedChild, profiles) }} finished ${{ title: latestCompletedChild.title }}.`;
    reasonKey = `done-child-${latestCompletedChild.id}`;
  } else if (thread.latestRun?.status === "completed") {
    tone = "success";
    actionKind = "open";
    actionLabel = msg("Open");
    summary = msg("Finished its latest run.");
    reasonKey = `done-run-${thread.latestRun.runId}`;
  } else if (totalChildren > 0) {
    const count = totalChildren;
    tone = "success";
    actionKind = "view-runners";
    actionLabel = msg("View runners");
    summary = msg`${plural({ count }, { one: part`${{ count }} runner finished.`, other: part`${{ count }} runners finished.` })}`;
    reasonKey = `done-runners-${totalChildren}`;
  } else {
    tone = "muted";
    actionKind = "open";
    actionLabel = msg("Open");
    summary = msg("Ready for your next instruction.");
    reasonKey = "idle";
  }

  const signature = `${reasonKey}:${activityAt}`;
  return {
    key,
    thread,
    targetThread,
    profileName,
    title: thread.title,
    summary,
    tone,
    needsAttention,
    actionKind,
    actionLabel,
    activityAt,
    signature,
    settled: false,
    dismissed: dismissedSignatures[key] === signature,
  };
}

function compareOverviewItems(left: AgentsOverviewItem, right: AgentsOverviewItem): number {
  return right.activityAt.localeCompare(left.activityAt) || left.key.localeCompare(right.key);
}

function sameOverviewItem(left: AgentsOverviewItem, right: AgentsOverviewItem): boolean {
  return (
    left.key === right.key &&
    left.signature === right.signature &&
    left.title === right.title &&
    left.profileName === right.profileName &&
    left.tone === right.tone &&
    left.needsAttention === right.needsAttention &&
    left.actionKind === right.actionKind &&
    left.activityAt === right.activityAt &&
    left.settled === right.settled &&
    left.dismissed === right.dismissed &&
    left.targetThread.environmentId === right.targetThread.environmentId &&
    left.targetThread.id === right.targetThread.id
  );
}

function sameOverviewList(
  left: readonly AgentsOverviewItem[],
  right: readonly AgentsOverviewItem[],
): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => sameOverviewItem(item, right[index]!))
  );
}

export interface SelectAgentsOverviewInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly profiles: readonly McpGatewayProfile[];
  readonly scheduledWakeKeys?: ReadonlySet<string>;
  readonly dismissedSignatures?: Readonly<Record<string, string>>;
}

/**
 * Cross-Captain overview derived solely from quiet visible shells, profiles, and
 * scheduled wakes (no PRs, no visited-state drift, no per-thread detail
 * subscriptions or polling), independent of sidebar search and agent filters.
 */
export function selectAgentsOverview(input: SelectAgentsOverviewInput): AgentsOverviewSelection {
  const scheduledWakeKeys = input.scheduledWakeKeys ?? new Set<string>();
  const dismissedSignatures = input.dismissedSignatures ?? {};
  // Keep subagents in pending-work inputs before removing them from the roster.
  const pendingWork = selectAgentRunPendingWork(input.threads, scheduledWakeKeys);
  const sidebarThreads = selectAgentSidebarThreads(input.threads);
  const board = selectAgentsBoard({
    threads: sidebarThreads,
    filter: null,
    query: "",
  });

  const activeItems = [...board.lists.pinned, ...board.lists.active]
    .map((thread) =>
      deriveOverviewItem({
        thread,
        children: board.childrenByKey.get(threadKey(thread)),
        pendingWork,
        profiles: input.profiles,
        scheduledWakeKeys,
        dismissedSignatures,
        settled: false,
      }),
    )
    .sort(compareOverviewItems);

  const items = activeItems.filter((item) => !item.dismissed);
  const attentionItems = items.filter((item) => item.needsAttention);

  const dismissedActive = activeItems.filter((item) => item.dismissed);
  const settledHistory = board.lists.settled.slice(0, HISTORY_LIMIT).map((thread) =>
    deriveOverviewItem({
      thread,
      children: board.childrenByKey.get(threadKey(thread)),
      pendingWork,
      profiles: input.profiles,
      scheduledWakeKeys,
      dismissedSignatures,
      settled: true,
    }),
  );

  const historyItems = [...dismissedActive, ...settledHistory]
    .sort(compareOverviewItems)
    .slice(0, HISTORY_LIMIT);

  return { items, attentionItems, historyItems };
}

/**
 * Stateful overview selector for one mounted Overview panel. Keeps the previous
 * selection reference when an unrelated shell field (such as `lastVisitedAt` on
 * thread selection) changes without altering any Captain update.
 */
export function createAgentsOverviewSelector(): (
  input: SelectAgentsOverviewInput,
) => AgentsOverviewSelection {
  let held: AgentsOverviewSelection | null = null;
  return (input) => {
    const next = selectAgentsOverview(input);
    if (
      held !== null &&
      sameOverviewList(held.items, next.items) &&
      sameOverviewList(held.attentionItems, next.attentionItems) &&
      sameOverviewList(held.historyItems, next.historyItems)
    ) {
      return held;
    }
    held = next;
    return next;
  };
}
