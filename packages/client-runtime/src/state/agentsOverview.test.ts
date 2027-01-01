import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { createAgentsOverviewSelector, selectAgentsOverview } from "./agentsOverview.ts";
import type { EnvironmentThreadShell } from "./shell.ts";

const makeProfile = (profileId: string, name: string): McpGatewayProfile =>
  ({
    profileId,
    name,
    revision: 1,
    instructions: "",
    runtimeMode: "full-access",
    interactionMode: "default",
    modelSelection: null,
  }) as unknown as McpGatewayProfile;

const makeThread = (
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell =>
  ({
    environmentId: EnvironmentId.make("env-1"),
    id: ThreadId.make(id),
    projectId: ProjectId.make("proj-1"),
    title: id,
    profileSnapshot: {
      profileId: "captain",
      profileName: "Captain",
      revision: 1,
      effectiveSource: {
        modelSelection: "profile",
        runtimeMode: "profile",
        interactionMode: "profile",
        reasoningEffort: "profile",
      },
    },
    parentThreadId: null,
    parentEnvironmentId: null,
    parentRelationship: null,
    providerInstanceId: "provider-1",
    modelSelection: { instanceId: "provider-1", model: "model-1" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: {
      id: ThreadId.make(id),
      projectId: ProjectId.make("proj-1"),
      title: id,
      status: "completed",
    },
    ...overrides,
  }) as unknown as EnvironmentThreadShell;

describe("selectAgentsOverview", () => {
  const profiles = [makeProfile("captain", "Captain"), makeProfile("cody", "Cody")];

  it("excludes PRs completely and only flags real unanswered questions or live runtime approvals", () => {
    const withOpenPrs = makeThread("homelab", {
      title: "Homelab",
      updatedAt: "2027-01-01T10:10:00.000Z",
      latestRun: {
        runId: RunId.make("run-pr"),
        status: "completed",
        requestedAt: "2027-01-01T10:08:00.000Z",
        startedAt: "2027-01-01T10:08:00.000Z",
        completedAt: "2027-01-01T10:10:00.000Z",
        assistantMessageId: null,
      },
      pullRequests: [
        {
          host: "github.com",
          repository: "org/homelab",
          number: 184,
          url: "https://github.com/org/homelab/pull/184",
          source: "agent",
          linkedAt: "2027-01-01T10:09:00.000Z",
          snapshot: {
            state: "open",
            title: "Update ingress",
            headBranch: "feat/ingress",
            baseBranch: "main",
            isDraft: false,
            updatedAt: "2027-01-01T10:11:00.000Z",
            syncedAt: "2027-01-01T10:11:00.000Z",
            reviewDecision: "review-required",
            checksState: "failing",
          },
          stack: null,
        },
      ],
    });
    const staleApproval = makeThread("stale-approval", {
      title: "Stale approval",
      updatedAt: "2027-01-01T10:09:00.000Z",
      hasPendingApprovals: true,
      runtime: {
        status: "completed",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("provider-1"),
        providerName: null,
        lastError: null,
        updatedAt: "2027-01-01T10:09:00.000Z",
      },
    });
    const captainWithChildQuestion = makeThread("auth", {
      environmentId: EnvironmentId.make("env-2"),
      title: "Auth migration",
      updatedAt: "2027-01-01T10:07:00.000Z",
    });
    const askingChild = makeThread("auth-child", {
      environmentId: EnvironmentId.make("env-2"),
      title: "API secret setup",
      parentThreadId: captainWithChildQuestion.id,
      updatedAt: "2027-01-01T10:08:00.000Z",
      hasPendingUserInput: true,
      hasPendingUserOnlyInput: true,
      profileSnapshot: {
        profileId: "cody",
        profileName: "Cody",
        revision: 1,
        effectiveSource: {
          modelSelection: "profile",
          runtimeMode: "profile",
          interactionMode: "profile",
          reasoningEffort: "profile",
        },
      },
    });
    const nemo = makeThread("nemo", {
      title: "NemoChonk 1 Spark",
      updatedAt: "2027-01-01T10:04:00.000Z",
    });
    const nemoChild = makeThread("nemo-child-1", {
      title: "Kernel benchmark",
      parentThreadId: nemo.id,
      updatedAt: "2027-01-01T10:06:00.000Z",
      profileSnapshot: {
        profileId: "cody",
        profileName: "Cody",
        revision: 1,
        effectiveSource: {
          modelSelection: "profile",
          runtimeMode: "profile",
          interactionMode: "profile",
          reasoningEffort: "profile",
        },
      },
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-2"),
        providerInstanceId: ProviderInstanceId.make("provider-1"),
        providerName: null,
        lastError: null,
        updatedAt: "2027-01-01T10:06:00.000Z",
      },
    });
    const watcher = makeThread("watcher", {
      title: "Nightly watcher",
      updatedAt: "2027-01-01T10:01:00.000Z",
    });

    const result = selectAgentsOverview({
      threads: [
        watcher,
        nemo,
        nemoChild,
        captainWithChildQuestion,
        askingChild,
        staleApproval,
        withOpenPrs,
      ],
      profiles,
      scheduledWakeKeys: new Set(["env-1:watcher"]),
    });

    expect(result.items.map((item) => item.title)).toEqual([
      "Homelab",
      "Stale approval",
      "Auth migration",
      "NemoChonk 1 Spark",
      "Nightly watcher",
    ]);
    // Only the real unanswered child question needs attention (never PRs or stale completed approvals).
    expect(result.attentionItems.map((item) => item.title)).toEqual(["Auth migration"]);
    expect(result.attentionItems[0]!.targetThread.id).toBe(askingChild.id);
    expect(mSource(result.attentionItems[0]!.summary)).toBe(
      "API secret setup needs a link or secret from you.",
    );
    expect(mSource(result.attentionItems[0]!.actionLabel)).toBe("Answer");
    // Open PRs with review-required / failing checks do NOT surface PR text or attention.
    expect(result.items[0]!.needsAttention).toBe(false);
    expect(mSource(result.items[0]!.summary)).toBe("Finished its latest run.");
    expect(result.items[0]!.activityAt).toBe("2027-01-01T10:10:00.000Z");
    expect(result.items[1]!.needsAttention).toBe(false);
    expect(mSource(result.items[3]!.summary)).toBe("Cody is working on Kernel benchmark.");
    expect(result.items[3]!.actionKind).toBe("view-runners");
    expect(mSource(result.items[4]!.summary)).toBe("Scheduled to wake automatically.");
  });

  it("stays stable across thread visits (lastVisitedAt changes) and holds selection identity", () => {
    const selectOverview = createAgentsOverviewSelector();
    const captain = makeThread("seesa", {
      title: "Seesa",
      updatedAt: "2027-01-01T10:07:00.000Z",
      lastVisitedAt: "2027-01-01T10:00:00.000Z",
      latestRun: {
        runId: RunId.make("run-1"),
        status: "completed",
        requestedAt: "2027-01-01T10:05:00.000Z",
        startedAt: "2027-01-01T10:05:00.000Z",
        completedAt: "2027-01-01T10:07:00.000Z",
        assistantMessageId: null,
      },
    });

    const beforeVisit = selectOverview({ threads: [captain], profiles });
    const afterVisit = selectOverview({
      threads: [{ ...captain, lastVisitedAt: "2027-01-01T10:08:00.000Z" }],
      profiles,
    });

    expect(afterVisit).toBe(beforeVisit);
    expect(mSource(afterVisit.items[0]!.summary)).toBe("Finished its latest run.");
  });

  it("moves dismissed items to history and resurfaces them when activity changes", () => {
    const captain = makeThread("homelab", {
      title: "Homelab",
      hasPendingUserInput: true,
      updatedAt: "2027-01-01T10:10:00.000Z",
    });
    const settled = makeThread("old", {
      title: "Old captain",
      settledAt: "2027-01-01T09:00:00.000Z",
      updatedAt: "2027-01-01T09:00:00.000Z",
    });

    const initial = selectAgentsOverview({ threads: [captain, settled], profiles });
    expect(initial.items).toHaveLength(1);
    expect(initial.attentionItems).toHaveLength(1);
    expect(initial.historyItems.map((item) => item.title)).toEqual(["Old captain"]);

    const signature = initial.items[0]!.signature;
    const afterDismiss = selectAgentsOverview({
      threads: [captain, settled],
      profiles,
      dismissedSignatures: { "env-1:homelab": signature },
    });
    expect(afterDismiss.items).toHaveLength(0);
    expect(afterDismiss.historyItems.map((item) => item.title)).toEqual(["Homelab", "Old captain"]);
    expect(afterDismiss.historyItems[0]!.dismissed).toBe(true);

    // Newer activity produces a fresh signature and resurfaces the captain automatically.
    const resurfaced = selectAgentsOverview({
      threads: [{ ...captain, updatedAt: "2027-01-01T10:12:00.000Z" }, settled],
      profiles,
      dismissedSignatures: { "env-1:homelab": signature },
    });
    expect(resurfaced.items.map((item) => item.title)).toEqual(["Homelab"]);
  });
});
