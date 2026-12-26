import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type McpGatewayProfile } from "@t3tools/contracts/settings";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { v2ThreadShell } from "./agents.testFixtures";
import {
  agentAccentColor,
  agentColors,
  buildAgentThreadMenuItems,
  defaultAgentColor,
  selectAgentsBoard,
  soleOption,
} from "./agents.logic";

const base: McpGatewayProfile = {
  profileId: "b",
  name: "Builder",
  revision: 1,
  color: agentColors[1]!,
  providerLabel: "Codex",
  modelLabel: "gpt-5.4",
  runtimeMode: "approval-required",
  interactionMode: "default",
  createdAt: "2026-11-11T00:00:00.000Z",
  updatedAt: "2026-11-11T00:00:00.000Z",
};
const profiles = [{ profileId: "a" }, base];

describe("agent editor defaults", () => {
  it("gives a new agent the next palette slot", () => {
    expect(defaultAgentColor(null, profiles)).toBe(agentColors[2]);
    expect(defaultAgentColor(base, profiles)).toBe(agentColors[1]);
  });

  it("preselects only a sole option", () => {
    expect(soleOption(["Codex"])).toBe("Codex");
    expect(soleOption(["Codex", "Claude"])).toBeUndefined();
    expect(soleOption([])).toBeUndefined();
  });

  it("colors a run by its agent's palette slot, like the board, and mutes removed agents", () => {
    const uncolored = { ...base, color: undefined };
    expect(agentAccentColor(uncolored, [{ ...base, profileId: "a" }, uncolored])).toBe(
      agentColors[1],
    );
    expect(agentAccentColor(undefined, [base])).toBe("var(--muted-foreground)");
  });
});

describe("buildAgentThreadMenuItems", () => {
  it.each([false, true])("offers rename on cards and child rows (child: %s)", (isChildRow) => {
    const items = buildAgentThreadMenuItems({
      pinned: false,
      settled: false,
      isChildRow,
      canMoveUp: true,
      canMoveDown: true,
      isRegeneratingTitle: true,
      hasParent: isChildRow,
      hasWorkspacePath: true,
      hasBranch: false,
    });
    const rename = items.find((item) => item.id === "rename");
    expect(rename?.disabled).toBeFalsy();
    expect(items.some((item) => item.id === "move-up")).toBe(!isChildRow);
  });
});

describe("Agents board search and orphaned chats", () => {
  const run = (id: string, title: string, parent: string | null, agent = false) => ({
    ...presentThreadShell(EnvironmentId.make("local"), {
      ...v2ThreadShell,
      id: ThreadId.make(id),
      title,
      ...(agent
        ? {
            profileSnapshot: {
              profileId: "write",
              profileName: "Write",
              revision: 1,
              effectiveSource: {
                modelSelection: "profile" as const,
                runtimeMode: "profile" as const,
                interactionMode: "profile" as const,
                reasoningEffort: "profile" as const,
              },
            },
          }
        : {}),
    }),
    parentThreadId: parent === null ? null : ThreadId.make(parent),
  });
  // A live agent card with an agentless child, and an agentless chat whose parent is gone.
  const threads = [
    run("parent", "Ship parent", null, true),
    run("child", "Ship child", "parent"),
    run("stray", "Ship stray parent", "deleted"),
    run("stray-child", "Ship stray child", "stray"),
  ];
  const shown = (query: string) => {
    const board = selectAgentsBoard({ threads, pinned: [], filter: null, query });
    const card = (thread: (typeof threads)[number]) =>
      [
        thread.id,
        ...(board.childrenByKey.get(`local:${thread.id}`)?.live ?? []).map((row) => row.thread.id),
      ].join(" > ");
    return {
      cards: [...board.lists.pinned, ...board.lists.active, ...board.lists.settled].map(card),
      orphaned: board.orphaned.map(card),
    };
  };

  it("keeps a child found by search out of Orphaned while its parent is live", () => {
    expect(shown("child")).toEqual({ cards: ["child"], orphaned: ["stray > stray-child"] });
  });

  it("keeps an orphaned chat found by search in Orphaned", () => {
    expect(shown("parent")).toEqual({
      cards: ["parent > child"],
      orphaned: ["stray > stray-child"],
    });
  });

  it("nests a child under its parent when the search finds both", () => {
    expect(shown("ship")).toEqual({
      cards: ["parent > child"],
      orphaned: ["stray > stray-child"],
    });
  });

  it("lists nothing when the search finds neither", () => {
    expect(shown("missing")).toEqual({ cards: [], orphaned: [] });
  });
});
