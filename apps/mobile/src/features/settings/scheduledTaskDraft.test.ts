import { describe, expect, it } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { McpGatewayProfile } from "@t3tools/contracts/settings";
import {
  changeDraftProject,
  DEFAULT_SCHEDULE,
  editDraft,
  hasScheduledTaskDraftChanges,
  moveDraftOffAgent,
  moveDraftToAgent,
  schedulableAgentProfiles,
  scheduledTaskDraftRouting,
  scheduleDraftForTask,
  scheduleFromDraft,
  unbindDraftFromThread,
} from "./scheduledTaskDraft";

describe("scheduleDraftForTask", () => {
  it("keeps a webhook signature on save without sending a secret", () => {
    const signature = {
      header: "x-hub-signature-256",
      encoding: "hex" as const,
      prefix: "sha256=",
    };
    const saved = scheduleFromDraft(
      scheduleDraftForTask({ schedule: { type: "webhook", signature } }),
    );
    expect(saved).toEqual({ type: "webhook", signature });
    expect(saved?.type === "webhook" && saved.signature && "secret" in saved.signature).toBe(false);
  });

  it("sends dedupe settings only when the form changes them", () => {
    const dedupe = {
      replayKey: "{{headers.delivery-id}}",
      coalesceKey: "{{body.id}}",
      coalesceWindowSeconds: 120,
    };
    const draft = scheduleDraftForTask({ schedule: { type: "webhook", signature: null, dedupe } });
    expect(scheduleFromDraft(draft)).toStrictEqual({
      type: "webhook",
      signature: null,
    });
    expect(scheduleFromDraft({ ...draft, replayKey: "{{body.delivery_id}}" })).toMatchObject({
      dedupe: { ...dedupe, replayKey: "{{body.delivery_id}}" },
    });
    expect(
      scheduleFromDraft({ ...draft, replayKey: "", coalesceKey: "", coalesceWindowSeconds: "" }),
    ).toStrictEqual({ type: "webhook", signature: null, dedupe: {} });
  });

  it("round-trips webhook filters and refuses an invalid one", () => {
    const filters = [
      { path: "headers.x-github-event", op: "equals", value: "pull_request" },
      { path: "body.label.name", op: "in", value: ["needs review", "agent:fix"] },
    ] as const;
    const draft = scheduleDraftForTask({ schedule: { type: "webhook", signature: null, filters } });
    // Untouched rows are left out, so the server keeps whatever is stored now.
    expect(scheduleFromDraft(draft)).not.toHaveProperty("filters");
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
    expect(scheduleFromDraft({ ...draft, filters: draft.filters.slice(1) })).toMatchObject({
      filters: filters.slice(1),
    });
    expect(
      scheduleFromDraft({ ...draft, filters: [{ id: "f1", path: "", op: "exists", value: "" }] }),
    ).toBeNull();
  });

  it("keeps untouched legacy filter paths when editing other fields, but rejects submitting them", () => {
    const draft = scheduleDraftForTask({
      schedule: {
        type: "webhook",
        signature: null,
        filters: [{ path: "body.action.", op: "exists" }],
      },
    });
    expect(scheduleFromDraft(draft)).not.toHaveProperty("filters");
    expect(scheduleFromDraft(draft, true)).toBeNull();
    expect(
      scheduleFromDraft({
        ...draft,
        filters: [...draft.filters, { id: "f2", path: "body.repo", op: "exists", value: "" }],
      }),
    ).toBeNull();
    expect(scheduleFromDraft({ ...draft, filters: [] })).toMatchObject({ filters: [] });
  });
});

describe("scheduleFromDraft", () => {
  it.each([
    ["0 7 * * 1-5", "weekdays"],
    ["30 * * * *", "hourly"],
    ["15 9 * * 3", "weekly"],
    ["*/5 1-3 * * *", "custom"],
  ])("reopens cron %s on its %s preset and saves it unchanged", (expression, preset) => {
    const schedule = { type: "cron" as const, expression, timezone: "Europe/London" };
    const draft = scheduleDraftForTask({ schedule });
    expect(draft).toMatchObject({ mode: "cron", repeat: { preset }, timezone: "Europe/London" });
    expect(scheduleFromDraft(draft)).toEqual(schedule);
  });

  it("saves an edited cron preset and refuses a malformed one", () => {
    const draft = scheduleDraftForTask({
      schedule: { type: "cron", expression: "0 7 * * *", timezone: "UTC" },
    });
    expect(
      scheduleFromDraft({ ...draft, repeat: { ...draft.repeat, preset: "weekly", weekday: 2 } }),
    ).toEqual({ type: "cron", expression: "0 7 * * 2", timezone: "UTC" });
    const taskDraft = editDraft(
      task({ schedule: { type: "cron", expression: "0 7 * * *", timezone: "UTC" } }),
    );
    expect(
      hasScheduledTaskDraftChanges(taskDraft, {
        ...taskDraft,
        schedule: { ...taskDraft.schedule, timezone: "Europe/Paris" },
      }),
    ).toBe(true);
    expect(
      scheduleFromDraft({ ...draft, repeat: { ...draft.repeat, preset: "hourly", time: "00:75" } }),
    ).toBeNull();
    expect(
      scheduleFromDraft({
        ...draft,
        repeat: { ...draft.repeat, preset: "custom", expression: "0 7" },
      }),
    ).toBeNull();
  });

  it("rejects an empty day selection rather than silently scheduling every day", () => {
    expect(scheduleFromDraft({ ...DEFAULT_SCHEDULE, weekdays: [] })).toBeNull();
  });

  it.each([
    ["1.5", 90_000],
    ["2,5", 150_000],
  ])("preserves a valid %s minute interval when saving", (intervalMinutes, everyMs) => {
    expect(scheduleFromDraft({ ...DEFAULT_SCHEDULE, mode: "interval", intervalMinutes })).toEqual({
      type: "interval",
      everyMs,
    });
  });

  it.each(["0,5", ""])("rejects invalid interval minutes: %s", (intervalMinutes) => {
    expect(
      scheduleFromDraft({ ...DEFAULT_SCHEDULE, mode: "interval", intervalMinutes }),
    ).toBeNull();
  });
});

const environmentId = EnvironmentId.make("environment");
const codex = ProviderInstanceId.make("codex");
const providers = [
  {
    instanceId: codex,
    driver: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [{ slug: "agent-model", name: "Agent", isCustom: false, capabilities: null }],
  },
] as unknown as ReadonlyArray<ServerProvider>;
const profile = (fields: Partial<McpGatewayProfile>) =>
  ({
    profileId: "reviewer",
    name: "Reviewer",
    runtimeMode: "approval-required",
    interactionMode: "plan",
    modelSelection: { instanceId: codex, model: "agent-model" },
    ...fields,
  }) as McpGatewayProfile;
const profiles = [
  profile({}),
  profile({ profileId: "reader", runtimeMode: "read-only" }),
  profile({ profileId: "elsewhere", environmentIds: [EnvironmentId.make("other")] }),
];
const taskModel = { instanceId: codex, model: "task-model" };
const task = (fields: Partial<ScheduledTask>) =>
  ({
    id: "task",
    title: "Task",
    prompt: "Do it",
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    projectId: ProjectId.make("project"),
    threadId: null,
    workspaceStrategy: { type: "root" },
    modelSelection: taskModel,
    runtimeMode: "full-access",
    interactionMode: "default",
    ...fields,
  }) as ScheduledTask;
const context = { profiles, providers, offersThreadModes: true };

describe("scheduled task agent routing", () => {
  it("offers only agents that can run tasks on this environment", () => {
    expect(schedulableAgentProfiles(profiles, environmentId).map((p) => p.profileId)).toEqual([
      "reviewer",
    ]);
  });

  it("routes a new agent task through the agent's model and modes", () => {
    const draft = moveDraftToAgent(editDraft(task({})), "reviewer");
    expect(scheduledTaskDraftRouting(draft, context)).toEqual({
      profileId: "reviewer",
      threadId: null,
      modelSelection: { instanceId: codex, model: "agent-model" },
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    expect(scheduledTaskDraftRouting(moveDraftToAgent(draft, "reader"), context)).toBe(
      "Agent Reviewer is read-only and cannot run scheduled tasks.",
    );
  });

  it("keeps an agent task's own thread and stored model until the agent changes", () => {
    const own = ThreadId.make("own");
    const draft = editDraft(
      task({ profileId: "reviewer", threadId: own, runtimeMode: "auto-accept-edits" }),
    );
    expect(draft.profileId).toBe("reviewer");
    expect(scheduledTaskDraftRouting(unbindDraftFromThread(draft), context)).toMatchObject({
      threadId: null,
    });
    expect(scheduledTaskDraftRouting(draft, context)).toEqual({
      profileId: "reviewer",
      threadId: own,
      modelSelection: taskModel,
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
    });
    const other = moveDraftToAgent(draft, "missing");
    expect(hasScheduledTaskDraftChanges(draft, other)).toBe(true);
    expect(other.threadId).toBeNull();
    expect(scheduledTaskDraftRouting(other, context)).toBe("Agent missing was not found.");
    expect(moveDraftToAgent(other, "reviewer").threadId).toBe(own);
  });

  it("clears the agent only on a task that had one", () => {
    const agentTask = editDraft(
      task({ profileId: "reviewer", threadId: ThreadId.make("own"), interactionMode: "plan" }),
    );
    expect(
      scheduledTaskDraftRouting(
        { ...moveDraftOffAgent(agentTask), threadMode: "new_thread" },
        context,
      ),
    ).toEqual({
      profileId: null,
      threadId: null,
      threadMode: "new_thread",
      modelSelection: taskModel,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    const threadTask = scheduledTaskDraftRouting(
      editDraft(task({ threadId: ThreadId.make("bound"), interactionMode: "plan" })),
      { ...context, offersThreadModes: false },
    );
    expect(threadTask).toEqual({
      threadId: ThreadId.make("bound"),
      modelSelection: taskModel,
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
  });
});

describe("scheduled task worktree base", () => {
  const rootTask = {
    id: ScheduledTaskId.make("task"),
    title: "Review issues",
    prompt: "Review open issues",
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    projectId: ProjectId.make("project"),
    threadId: null,
    sendMode: "queue",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "mobile",
    createdAt: "2026-09-17T00:00:00.000Z",
    updatedAt: "2026-09-17T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  } satisfies ScheduledTask;

  it("clears the old project's base branch and checkout when the project changes", () => {
    const other = ProjectId.make("other");
    const worktree = editDraft({
      ...rootTask,
      workspaceStrategy: { type: "worktree", baseRef: "release", startFromOrigin: false },
    });
    expect(changeDraftProject(worktree, rootTask.projectId)).toBe(worktree);
    expect(changeDraftProject(worktree, other)).toMatchObject({
      projectId: other,
      workspace: "worktree",
      baseRef: "",
      startFromOrigin: false,
    });
    const checkout = editDraft({
      ...rootTask,
      workspaceStrategy: { type: "existing_worktree", worktreePath: "/work/project-a" },
    });
    const movedCheckout = changeDraftProject(checkout, other);
    expect(movedCheckout).toMatchObject({ workspace: "existing_worktree", checkoutPath: "" });
    expect(changeDraftProject(movedCheckout, rootTask.projectId).checkoutPath).toBe(
      "/work/project-a",
    );
    const bound = editDraft({
      ...rootTask,
      threadId: ThreadId.make("thread-bound"),
      threadMode: "continue",
    });
    const moved = changeDraftProject(bound, other);
    expect(moved.threadId).toBeNull();
    expect(changeDraftProject(moved, rootTask.projectId).threadId).toBe("thread-bound");
  });
});
