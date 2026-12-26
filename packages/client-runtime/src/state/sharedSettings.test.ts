import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { ProjectGroup } from "./projectGrouping.ts";
import {
  filterSharedServerPatch,
  isSettingsConfigPending,
  isSettingsScopeConfigPending,
  splitSharedServerPatch,
} from "./sharedSettings.ts";

const restartCapabilities = { threadRestartContinuation: true, agentSkillsSync: true };

describe("filterSharedServerPatch", () => {
  it("sends provider privacy only to servers that apply it", () => {
    const providerPrivacy = { drivers: {}, updatedAt: "2026-11-27T00:00:00.000Z" };
    expect(splitSharedServerPatch({ providerPrivacy }).sharedPatch).toEqual({ providerPrivacy });
    expect(filterSharedServerPatch({ providerPrivacy }, restartCapabilities)).toEqual({});
    expect(
      filterSharedServerPatch(
        { providerPrivacy },
        { ...restartCapabilities, providerPrivacy: true },
      ),
    ).toEqual({ providerPrivacy });
  });

  it("holds the restart preference until the target's config loads", () => {
    const patch = { continueThreadsAfterServerUpdate: true, sidebarAutoSettleAfterDays: 7 };
    expect(filterSharedServerPatch(patch, undefined)).toEqual({ sidebarAutoSettleAfterDays: 7 });
    expect(filterSharedServerPatch(patch, restartCapabilities)).toEqual(patch);
  });
});

it("shares the complete profile list and propagates deletions", () => {
  const profiles = [
    {
      profileId: "write",
      name: "Write",
      revision: 2,
      providerLabel: "Codex",
      modelLabel: "GPT",
      runtimeMode: "approval-required" as const,
      interactionMode: "default" as const,
      createdAt: "2026-09-06T00:00:00.000Z",
      updatedAt: "2026-09-06T01:00:00.000Z",
    },
  ];
  expect(splitSharedServerPatch({ mcpGatewayProfiles: profiles })).toEqual({
    sharedPatch: { mcpGatewayProfiles: profiles },
    localPatch: {},
  });
  expect(splitSharedServerPatch({ mcpGatewayProfiles: [] }).sharedPatch).toEqual({
    mcpGatewayProfiles: [],
  });
});

const ready = { connection: { phase: "connected" as const }, serverConfig: {} };
const awaitingConfig = { connection: { phase: "connected" as const }, serverConfig: null };
const connecting = { connection: { phase: "connecting" as const }, serverConfig: null };
const offline = { connection: { phase: "offline" as const }, serverConfig: null };

describe("isSettingsConfigPending", () => {
  it("waits while an environment is connecting or its config is arriving, unless one is ready", () => {
    expect(isSettingsConfigPending([offline, connecting])).toBe(true);
    expect(isSettingsConfigPending([awaitingConfig])).toBe(true);
    expect(isSettingsConfigPending([connecting, ready])).toBe(false);
    expect(isSettingsConfigPending([offline])).toBe(false);
  });
});

describe("isSettingsScopeConfigPending", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const environments = [
    [local, connecting],
    [remote, ready],
  ] as const;
  const projectGroups = [
    { key: "app", members: [{ project: { environmentId: local } }] },
  ] as unknown as ProjectGroup[];

  it("a selected project waits for its own environments even when another is ready", () => {
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: null,
        projectGroups,
      }),
    ).toBe(false);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(true);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: new Set([remote]),
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(false);
  });
});
