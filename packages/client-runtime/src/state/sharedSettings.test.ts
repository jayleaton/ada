import { describe, expect, it } from "@effect/vitest";

import { filterSharedServerPatch, splitSharedServerPatch } from "./sharedSettings.ts";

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
