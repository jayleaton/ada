import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { resolveSettingsScope, type SettingsScopeSearch } from "./settingsScope";
import {
  changeDraftProject,
  matchesScheduledTaskScope,
  moveDraftOffAgent,
  moveDraftToAgent,
  newScheduledTaskEnvironment,
  scheduledTaskDraftRouting,
  scheduleFromDraft,
  taskToDraft,
} from "./scheduledTasksSettings.logic";

const laptopId = EnvironmentId.make("laptop");
const serverId = EnvironmentId.make("server");
const environments = [
  { environmentId: laptopId, label: "Laptop" },
  { environmentId: serverId, label: "Server" },
];

function member(id: string, environmentId: EnvironmentId): SidebarProjectGroupMember {
  return {
    id: ProjectId.make(id),
    environmentId,
    title: "T3 Code",
    workspaceRoot: `/repos/${id}`,
    physicalProjectKey: `${environmentId}:/repos/${id}`,
    environmentLabel:
      environments.find((environment) => environment.environmentId === environmentId)?.label ??
      null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-09-07T00:00:00.000Z",
    updatedAt: "2026-09-07T00:00:00.000Z",
  };
}

const first = member("first", laptopId);
const second = member("second", laptopId);
const third = member("third", serverId);
const other = member("other", serverId);

function group(
  projectKey: string,
  members: readonly SidebarProjectGroupMember[],
): SidebarProjectSnapshot {
  return {
    ...members[0]!,
    projectKey,
    displayName: projectKey,
    memberProjects: members,
    memberProjectRefs: members.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
    })),
    groupedProjectCount: members.length,
    environmentPresence: "mixed",
    allRemoteMembersAreDesktopLocal: false,
    allRemoteMembersAreWsl: false,
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

const sameIdElsewhere = member("first", serverId);
const groups = [group("t3code", [first, second, third]), group("other", [other, sameIdElsewhere])];
const tasks = [first, second, third, other, sameIdElsewhere].map((project, index) => ({
  id: `task-${index}`,
  environmentId: project.environmentId,
  projectId: project.id,
}));

describe("scheduled task settings scope", () => {
  it.each<{ search: SettingsScopeSearch; expected: string[] }>([
    { search: {}, expected: ["task-0", "task-1", "task-2", "task-3", "task-4"] },
    { search: { machine: laptopId }, expected: ["task-0", "task-1"] },
    { search: { project: "t3code" }, expected: ["task-0", "task-1", "task-2"] },
    { search: { project: "missing" }, expected: [] },
  ])("lists only matching tasks for $search", ({ search, expected }) => {
    const scope = resolveSettingsScope(search, groups, environments);
    expect(
      tasks
        .filter((task) => matchesScheduledTaskScope(scope, task.environmentId, task.projectId))
        .map((task) => task.id),
    ).toEqual(expected);
  });
});

const legacyTask: ScheduledTask = {
  id: ScheduledTaskId.make("legacy-task"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId: ProjectId.make("project"),
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "worktree", baseRef: "release" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

describe("fixed-time scheduled tasks", () => {
  it("restores the saved thread and checkout when the project changes back", () => {
    const task: ScheduledTask = {
      ...legacyTask,
      threadId: ThreadId.make("thread:bound"),
      threadMode: "continue",
      workspaceStrategy: { type: "existing_worktree", worktreePath: "/repos/checkout" },
    };
    const moved = changeDraftProject(taskToDraft(task), "project:other", task);
    expect(moved.threadId).toBe("");
    const restored = changeDraftProject(moved, task.projectId, task);
    expect(restored.threadId).toBe("thread:bound");
    expect(restored.existingWorktreePath).toBe("/repos/checkout");
    expect(
      changeDraftProject({ ...moved, threadMode: "new_thread" }, task.projectId, task),
    ).toMatchObject({ threadId: "", existingWorktreePath: "/repos/checkout" });
  });

  it("keeps a fixed run time and rejects a cleared one", () => {
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "fixed_time", timeOfDay: "14:30" },
    });
    expect(scheduleFromDraft(draft)).toEqual({ type: "fixed_time", timeOfDay: "14:30" });
    // A native time input reports "" when it is cleared or only partly filled.
    expect(scheduleFromDraft({ ...draft, timeOfDay: "" })).toBeNull();
  });
});

describe("cron scheduled tasks", () => {
  it("reopens a cron task on its preset and saves edits as cron", () => {
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "cron", expression: "30 8 * * 1-5", timezone: "Europe/London" },
    });
    expect(draft.scheduleMode).toBe("cron");
    expect(draft.cron).toMatchObject({ preset: "weekdays", time: "08:30" });
    expect(scheduleFromDraft(draft)).toEqual({
      type: "cron",
      expression: "30 8 * * 1-5",
      timezone: "Europe/London",
    });
    expect(
      scheduleFromDraft({ ...draft, cron: { ...draft.cron, preset: "weekly", weekday: 3 } }),
    ).toMatchObject({ expression: "30 8 * * 3" });
    expect(
      scheduleFromDraft({ ...draft, cron: { ...draft.cron, preset: "custom", expression: " " } }),
    ).toBeNull();
  });
});

describe("scheduled task agent destination", () => {
  const profiles = [
    {
      profileId: "reviewer",
      name: "Reviewer",
      runtimeMode: "approval-required",
      interactionMode: "plan",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    },
  ] as unknown as Parameters<typeof scheduledTaskDraftRouting>[2]["profiles"];
  const providers = [
    {
      instanceId: ProviderInstanceId.make("codex"),
      enabled: true,
      status: "ready",
      models: [{ slug: "gpt-5.4" }],
    },
  ] as unknown as Parameters<typeof scheduledTaskDraftRouting>[2]["providers"];
  const context = { profiles, providers, modelSelection: null, offersThreadModes: true };
  const agentTask: ScheduledTask = {
    ...legacyTask,
    profileId: "reviewer",
    threadId: ThreadId.make("agent-thread"),
    threadMode: "continue",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "kept-model" },
  };

  it("opens an agent task on its agent and keeps its thread and model while the agent stays", () => {
    const draft = taskToDraft(agentTask);
    expect(draft.profileId).toBe("reviewer");
    expect(scheduledTaskDraftRouting(draft, agentTask, context)).toMatchObject({
      profileId: "reviewer",
      threadId: "agent-thread",
      modelSelection: { model: "kept-model" },
    });
  });

  it("takes model and modes from a newly chosen agent, in a thread it starts", () => {
    const draft = moveDraftToAgent(taskToDraft(legacyTask), "reviewer", legacyTask);
    expect(draft).toMatchObject({ threadId: "", threadMode: "continue" });
    expect(scheduledTaskDraftRouting(draft, legacyTask, context)).toEqual({
      profileId: "reviewer",
      threadId: null,
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    expect(scheduledTaskDraftRouting(moveDraftToAgent(draft, "missing", null), null, context)).toBe(
      "Agent missing was not found.",
    );
  });

  it("clears the agent and its thread when the task moves to a plain thread", () => {
    const draft = {
      ...moveDraftOffAgent(taskToDraft(agentTask)),
      threadMode: "new_thread" as const,
    };
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
    expect(scheduledTaskDraftRouting(draft, agentTask, { ...context, modelSelection })).toEqual({
      profileId: null,
      threadId: null,
      threadMode: "new_thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    expect(
      scheduledTaskDraftRouting(taskToDraft(legacyTask), legacyTask, {
        ...context,
        modelSelection,
      }),
    ).not.toHaveProperty("profileId");
    expect(scheduledTaskDraftRouting(draft, agentTask, context)).toBe("Choose a model.");
  });
});

describe("one-time scheduled tasks", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("round-trips the run time through the local date-time input", () => {
    const runAt = "2026-11-03T17:00:42.000Z";
    const draft = taskToDraft({ ...legacyTask, schedule: { type: "once", runAt } });
    expect(draft.scheduleMode).toBe("once");
    expect(scheduleFromDraft(draft)).toEqual({ type: "once", runAt });
    const moved = scheduleFromDraft({ ...draft, runAt: "2026-11-04T09:30" });
    expect(moved).toEqual({ type: "once", runAt: new Date("2026-11-04T09:30").toISOString() });
    expect(scheduleFromDraft({ ...draft, runAt: "" })).toBeNull();
  });

  it("rejects a time skipped by daylight saving", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "once", runAt: "2027-03-14T18:00:00.000Z" },
    });
    expect(scheduleFromDraft({ ...draft, runAt: "2027-03-14T02:30" })).toBeNull();
  });

  it("keeps the saved offset when an edit stays in an hour that repeats", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    // 01:30 PST, the second 01:30 on 2026-11-01.
    const draft = taskToDraft({
      ...legacyTask,
      schedule: { type: "once", runAt: "2026-11-01T09:30:00.000Z" },
    });
    expect(scheduleFromDraft({ ...draft, runAt: "2026-11-01T01:35" })).toEqual({
      type: "once",
      runAt: "2026-11-01T09:35:00.000Z",
    });
  });
});

describe("archived scheduled tasks", () => {
  it("opens an archived task enabled, since saving restores it", () => {
    const archived: ScheduledTask = {
      ...legacyTask,
      enabled: false,
      archivedAt: "2026-11-01T00:00:00.000Z",
      archiveReason: "paused",
    };
    expect(taskToDraft(archived).enabled).toBe(true);
    expect(taskToDraft({ ...legacyTask, enabled: false }).enabled).toBe(false);
  });
});

describe("webhook scheduled tasks", () => {
  const signature = { header: "x-signature", encoding: "base64", prefix: "" } as const;
  const webhookTask: ScheduledTask = {
    ...legacyTask,
    schedule: { type: "webhook", signature },
    webhook: { path: "/api/hooks/legacy-task/token", url: null, hasSecret: true },
  };

  it("keeps a stored secret when the secret field is left blank", () => {
    const draft = taskToDraft(webhookTask);
    expect(draft.scheduleMode).toBe("webhook");
    expect(draft.signatureSecret).toBe("");
    expect(scheduleFromDraft(draft)).toEqual({
      type: "webhook",
      signature,
    });
    expect(scheduleFromDraft({ ...draft, signatureSecret: " new " })).toEqual({
      type: "webhook",
      signature: { ...signature, secret: "new" },
    });
  });

  it("omits untouched dedupe settings when renaming a webhook", () => {
    const dedupe = {
      replayKey: "{{headers.delivery-id}}",
      coalesceKey: "{{body.id}}",
      coalesceWindowSeconds: 120,
    };
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature, dedupe },
    });
    expect(scheduleFromDraft({ ...draft, title: "Renamed" })).toStrictEqual({
      type: "webhook",
      signature,
    });
    expect(scheduleFromDraft({ ...draft, coalesceWindowSeconds: "240" })).toMatchObject({
      dedupe: { ...dedupe, coalesceWindowSeconds: 240 },
    });
    expect(
      scheduleFromDraft({ ...draft, replayKey: "", coalesceKey: "", coalesceWindowSeconds: "" }),
    ).toStrictEqual({ type: "webhook", signature, dedupe: {} });
  });

  it("sends filters only when the form changed them", () => {
    const filters = [
      { path: "headers.x-github-event", op: "equals", value: "pull_request" },
      { path: "body.action", op: "in", value: ["opened", "reopened"] },
    ] as const;
    const draft = taskToDraft({
      ...webhookTask,
      schedule: { type: "webhook", signature, filters },
    });
    expect(draft.filters.map((filter) => filter.op)).toEqual(["equals", "in"]);
    // A title-only save leaves the key out, so the server keeps whatever is stored now.
    expect(scheduleFromDraft({ ...draft, title: "Renamed" })).not.toHaveProperty("filters");
    expect(scheduleFromDraft({ ...draft, filters: draft.filters.slice(0, 1) })).toMatchObject({
      filters: filters.slice(0, 1),
    });
    // Removing every row is a change, so it clears the stored filters.
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
    expect(
      scheduleFromDraft({
        ...draft,
        filters: [{ id: "f1", path: "body.action", op: "in", value: " , " }],
      }),
    ).toBeNull();
  });

  it("keeps untouched legacy filter paths when editing other fields, but rejects submitting them", () => {
    const draft = taskToDraft({
      ...webhookTask,
      schedule: {
        type: "webhook",
        signature,
        filters: [{ path: "body.action.", op: "exists" }],
      },
    });
    expect(scheduleFromDraft({ ...draft, title: "Renamed" })).not.toHaveProperty("filters");
    expect(scheduleFromDraft({ ...draft, title: "Renamed" }, undefined, true)).toBeNull();
    expect(
      scheduleFromDraft({
        ...draft,
        filters: [...draft.filters, { id: "f2", path: "body.repo", op: "exists", value: "" }],
      }),
    ).toBeNull();
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
  });
});

describe("new scheduled task environment", () => {
  const thisDevice = { environmentId: laptopId };
  const threadHost = { environmentId: serverId };

  it("starts on the thread's environment, not this device's, when opened from a thread", () => {
    expect(newScheduledTaskEnvironment(serverId, [thisDevice, threadHost], thisDevice)).toBe(
      threadHost,
    );
  });

  it("offers no environment while the thread's is offline instead of using this device", () => {
    expect(newScheduledTaskEnvironment(serverId, [thisDevice], thisDevice)).toBeNull();
  });

  it("uses the settings scope when no thread names an environment", () => {
    expect(newScheduledTaskEnvironment(undefined, [thisDevice, threadHost], thisDevice)).toBe(
      thisDevice,
    );
    expect(newScheduledTaskEnvironment(undefined, [threadHost], null)).toBe(threadHost);
  });
});
