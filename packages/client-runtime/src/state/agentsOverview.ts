import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { msg, part, plural, type Msg } from "gt-i18n";

import {
  resolveAgentRunStatus,
  selectAgentChildrenAwaitingUser,
  selectAgentRunPendingWork,
  selectAgentSidebarThreads,
  selectAgentsBoard,
  type AgentCardChildren,
  type AgentRunPendingWork,
} from "./agents.ts";
import { childStatusBucket } from "./childStatusCounts.ts";
import type { EnvironmentThreadShell } from "./shell.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

export type AgentsOverviewTone = "warning" | "error" | "success" | "info" | "muted";

export type AgentsOverviewActionKind =
  | "approve"
  | "respond"
  | "open-pr"
  | "open-logs"
  | "inspect"
  | "review"
  | "view-runners"
  | "open";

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
  readonly pullRequestUrl: string | null;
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

function collectPullRequests(
  thread: EnvironmentThreadShell,
  children: AgentCardChildren<EnvironmentThreadShell> | undefined,
): readonly ThreadPullRequestLink[] {
  const seen = new Set<string>();
  const result: ThreadPullRequestLink[] = [];
  const add = (candidate: EnvironmentThreadShell) => {
    for (const pr of visibleThreadPullRequests(candidate.pullRequests ?? [])) {
      if (seen.has(pr.url)) continue;
      seen.add(pr.url);
      result.push(pr);
    }
  };
  add(thread);
  for (const child of children?.live ?? []) add(child.thread);
  return result;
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
  const prs = collectPullRequests(thread, children);
  const openPrs = prs.filter((pr) => pr.snapshot?.state === "open");

  const activityAt =
    latestIsoTimestamp([
      thread.updatedAt,
      thread.latestRun?.completedAt,
      thread.settledAt,
      ...liveChildren.map((child) => child.thread.updatedAt),
      ...openPrs.map((pr) => pr.snapshot?.updatedAt ?? pr.linkedAt),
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
      pullRequestUrl: null,
      activityAt,
      signature,
      settled: true,
      dismissed: dismissedSignatures[key] === signature,
    };
  }

  const status = resolveAgentRunStatus(thread, pendingWork.get(key) ?? null);
  const childEntries = liveChildren.map(({ thread: child }) => {
    const childStatus = resolveAgentRunStatus(child, pendingWork.get(threadKey(child)) ?? null);
    return {
      thread: child,
      status: childStatus,
      bucket: childStatusBucket(childStatus, child.settledAt !== null),
    };
  });

  const approvalChild = childEntries.find((entry) => entry.status === "approval")?.thread ?? null;
  const awaitingUser = selectAgentChildrenAwaitingUser(children);
  const inputChild = childEntries.find((entry) => entry.status === "input")?.thread ?? null;
  const failedChild =
    childEntries.find((entry) => entry.status === "failed" || entry.status === "limited")?.thread ??
    null;
  const runningChildren = childEntries.filter((entry) => entry.bucket === "running");
  const recentCompletedChild =
    childEntries
      .filter((entry) => entry.bucket === "done" && hasUnseenCompletion(entry.thread))
      .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt))[0]?.thread ?? null;

  const prNeedingApproval =
    openPrs.find(
      (pr) =>
        (pr.watch?.awaitingApproval?.length ?? 0) > 0 ||
        (!pr.snapshot?.isDraft && pr.snapshot?.reviewDecision === "review-required"),
    ) ?? null;
  const prWithFailedChecks =
    openPrs.find(
      (pr) => pr.snapshot?.checksState === "failing" || (pr.watch?.failedChecks?.length ?? 0) > 0,
    ) ?? null;
  const prChecksPending = openPrs.find((pr) => pr.watch?.checksPending === true) ?? null;
  const prReady = openPrs.find((pr) => !pr.snapshot?.isDraft) ?? null;

  let summary: string | Msg;
  let tone: AgentsOverviewTone;
  let needsAttention = false;
  let actionKind: AgentsOverviewActionKind;
  let actionLabel: string | Msg;
  let targetThread: EnvironmentThreadShell = thread;
  let pullRequestUrl: string | null = null;
  let reasonKey: string;

  if (status === "approval" || approvalChild !== null) {
    tone = "warning";
    needsAttention = true;
    actionKind = "approve";
    actionLabel = msg("Approve");
    if (prNeedingApproval !== null) {
      summary = msg`PR #${{ number: prNeedingApproval.number }} needs your approval.`;
      pullRequestUrl = prNeedingApproval.url;
      reasonKey = `approval-pr-${prNeedingApproval.number}`;
    } else if (approvalChild !== null) {
      targetThread = approvalChild;
      summary = msg`${{ agent: resolveProfileName(approvalChild, profiles) }} needs approval on ${{ title: approvalChild.title }}.`;
      reasonKey = `approval-child-${approvalChild.id}`;
    } else {
      summary = msg("Waiting for your approval to continue.");
      reasonKey = "approval";
    }
  } else if (status === "action" || awaitingUser.length > 0) {
    tone = "warning";
    needsAttention = true;
    actionKind = "respond";
    actionLabel = msg("Respond");
    const waitingChild = awaitingUser[0] ?? null;
    if (waitingChild !== null) {
      targetThread = waitingChild;
      summary = msg`${{ title: waitingChild.title }} needs a link or secret from you.`;
      reasonKey = `action-child-${waitingChild.id}`;
    } else {
      summary = msg("Waiting on an action only you can complete.");
      reasonKey = "action";
    }
  } else if (status === "input" || inputChild !== null) {
    tone = "warning";
    needsAttention = true;
    actionKind = "respond";
    actionLabel = msg("Respond");
    if (inputChild !== null) {
      targetThread = inputChild;
      summary = msg`${{ agent: resolveProfileName(inputChild, profiles) }} has a question on ${{ title: inputChild.title }}.`;
      reasonKey = `input-child-${inputChild.id}`;
    } else {
      summary = msg("Has a question waiting for your input.");
      reasonKey = "input";
    }
  } else if (status === "request") {
    tone = "warning";
    needsAttention = true;
    actionKind = "review";
    actionLabel = msg("Review");
    summary = msg("A guest message is waiting for your review.");
    reasonKey = "request";
  } else if (prNeedingApproval !== null) {
    tone = "warning";
    needsAttention = true;
    actionKind = "approve";
    actionLabel = msg("Approve");
    pullRequestUrl = prNeedingApproval.url;
    summary = msg`PR #${{ number: prNeedingApproval.number }} needs your approval.`;
    reasonKey = `pr-approval-${prNeedingApproval.number}`;
  } else if (prWithFailedChecks !== null) {
    tone = "error";
    needsAttention = true;
    actionKind = "open-logs";
    actionLabel = msg("Open logs");
    pullRequestUrl = prWithFailedChecks.url;
    summary = msg`The build check failed on PR #${{ number: prWithFailedChecks.number }}.`;
    reasonKey = `pr-failed-${prWithFailedChecks.number}`;
  } else if (status === "failed" || status === "limited" || failedChild !== null) {
    tone = "error";
    needsAttention = true;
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
      summary = msg("The latest run failed and needs attention.");
      reasonKey = "failed";
    }
  } else if (status === "offline" || status === "reconnecting" || status === "connecting") {
    tone = "error";
    needsAttention = true;
    actionKind = "open";
    actionLabel = msg("Open");
    summary = msg("Machine connection interrupted while running.");
    reasonKey = `connection-${status}`;
  } else if (thread.hasActionableProposedPlan) {
    tone = "success";
    actionKind = "review";
    actionLabel = msg("Review");
    summary = msg("A proposed plan is ready for review.");
    reasonKey = "proposed-plan";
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
      summary = msg`${plural({ count }, { one: part`${{ count }} runner is working right now.`, other: part`${{ count }} runners are working right now.` })}`;
      reasonKey = `running-${count}`;
    }
  } else if (status === "working" || status === "preparing") {
    tone = "info";
    actionKind = "open";
    actionLabel = msg("Open");
    summary = msg("Working on the current task.");
    reasonKey = `working-${status}`;
  } else if (recentCompletedChild !== null) {
    tone = "success";
    actionKind = "review";
    actionLabel = msg("Review");
    targetThread = recentCompletedChild;
    summary = msg`${{ title: recentCompletedChild.title }} is ready for review.`;
    reasonKey = `ready-child-${recentCompletedChild.id}`;
  } else if (hasUnseenCompletion(thread)) {
    tone = "success";
    actionKind = "review";
    actionLabel = msg("Review");
    summary = msg("Finished its latest run and is ready for review.");
    reasonKey = "ready-unseen";
  } else if (status === "waiting" || scheduledWakeKeys.has(key)) {
    tone = "muted";
    if (prChecksPending !== null) {
      actionKind = "open-pr";
      actionLabel = msg("Open PR");
      pullRequestUrl = prChecksPending.url;
      summary = msg`Waiting for checks on PR #${{ number: prChecksPending.number }}.`;
      reasonKey = `waiting-pr-${prChecksPending.number}`;
    } else if (scheduledWakeKeys.has(key)) {
      actionKind = "open";
      actionLabel = msg("Open");
      summary = msg("Scheduled to wake automatically.");
      reasonKey = "waiting-scheduled";
    } else {
      actionKind = "open";
      actionLabel = msg("Open");
      summary = msg("Waiting on background work.");
      reasonKey = "waiting";
    }
  } else if (prReady !== null) {
    tone = "success";
    actionKind = "open-pr";
    actionLabel = msg("Review PR");
    pullRequestUrl = prReady.url;
    summary = msg`PR #${{ number: prReady.number }} is ready for review.`;
    reasonKey = `pr-ready-${prReady.number}`;
  } else if (totalChildren > 0) {
    const count = totalChildren;
    tone = "success";
    actionKind = "view-runners";
    actionLabel = msg("View runners");
    summary = msg`${plural({ count }, { one: part`${{ count }} runner finished; ready for next step.`, other: part`${{ count }} runners finished; ready for next step.` })}`;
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
    pullRequestUrl,
    activityAt,
    signature,
    settled: false,
    dismissed: dismissedSignatures[key] === signature,
  };
}

function compareOverviewItems(left: AgentsOverviewItem, right: AgentsOverviewItem): number {
  return right.activityAt.localeCompare(left.activityAt) || left.key.localeCompare(right.key);
}

/**
 * Cross-Captain overview derived solely from quiet visible shells, profiles, and
 * scheduled wakes (no per-thread detail subscriptions or polling), independent of
 * sidebar search and agent filters.
 */
export function selectAgentsOverview(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly profiles: readonly McpGatewayProfile[];
  readonly scheduledWakeKeys?: ReadonlySet<string>;
  readonly dismissedSignatures?: Readonly<Record<string, string>>;
}): AgentsOverviewSelection {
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
