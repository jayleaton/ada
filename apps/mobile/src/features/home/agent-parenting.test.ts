import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  agentMoveTargetIndex,
  agentMoveTargetsFor,
  agentRunParentKeys,
  applyAgentParentOverridesToParentKeys,
} from "@t3tools/client-runtime/state/agents";
import { describe, expect, it } from "vite-plus/test";

import { parentRejection, resolveParentDrop } from "./agent-parenting";

const run = (id: string, parentThreadId: string | null = null) => ({
  environmentId: EnvironmentId.make("env"),
  id: ThreadId.make(id),
  parentThreadId: parentThreadId === null ? null : ThreadId.make(parentThreadId),
});

const cards = [
  { key: "env:a", top: 0, bottom: 100 },
  { key: "env:b", top: 110, bottom: 210 },
  { key: "env:c", top: 220, bottom: 320 },
];

describe("resolveParentDrop", () => {
  it("nests over a card the chat may move under", () => {
    expect(
      resolveParentDrop({
        draggedKey: "env:a",
        currentParentKey: null,
        pointerY: 150,
        cards,
        linkTargets: new Set(["env:b", "env:c"]),
      }),
    ).toEqual({ kind: "nest", parentKey: "env:b" });
  });

  it("does nothing over its own card or its current parent", () => {
    const base = {
      draggedKey: "env:c",
      currentParentKey: "env:b",
      cards,
      linkTargets: new Set(["env:a"]),
    };
    expect(resolveParentDrop({ ...base, pointerY: 250 })).toEqual({ kind: "none" });
    expect(resolveParentDrop({ ...base, pointerY: 150 })).toEqual({ kind: "none" });
  });

  it("detaches a child released away from any target, and leaves top-level chats alone", () => {
    const base = { draggedKey: "env:c", cards, linkTargets: new Set<string>() };
    expect(resolveParentDrop({ ...base, currentParentKey: "env:b", pointerY: 500 })).toEqual({
      kind: "detach",
    });
    expect(resolveParentDrop({ ...base, currentParentKey: null, pointerY: 500 })).toEqual({
      kind: "none",
    });
  });

  it("re-parents a child onto a different parent", () => {
    expect(
      resolveParentDrop({
        draggedKey: "env:c",
        currentParentKey: "env:b",
        pointerY: 50,
        cards,
        linkTargets: new Set(["env:a"]),
      }),
    ).toEqual({ kind: "nest", parentKey: "env:a" });
  });

  it("rejects a card the chat can never move under instead of detaching", () => {
    expect(
      resolveParentDrop({
        draggedKey: "env:a",
        currentParentKey: "env:c",
        pointerY: 150,
        cards,
        linkTargets: new Set<string>(),
      }),
    ).toEqual({ kind: "rejected", targetKey: "env:b" });
  });
});

describe("agent move target menu index", () => {
  const shell = (id: string, parentThreadId: string | null = null) =>
    ({
      environmentId: EnvironmentId.make("env"),
      id: ThreadId.make(id),
      title: `chat ${id}`,
      parentThreadId: parentThreadId === null ? null : ThreadId.make(parentThreadId),
      parentEnvironmentId: null,
      archivedAt: null,
    }) as unknown as EnvironmentThreadShell;

  it("hides a descendant behind a hidden ancestor while keeping visible candidates", () => {
    const root = shell("root");
    const hidden = shell("hidden", "root");
    const leaf = shell("leaf", "hidden");
    const index = agentMoveTargetIndex([root, leaf], agentRunParentKeys([root, hidden, leaf]));
    expect(index.targets.map(({ key }) => key)).toEqual(["env:root", "env:leaf"]);
    expect(agentMoveTargetsFor(root, index).map(({ key }) => key)).not.toContain("env:leaf");
    expect(agentMoveTargetsFor(leaf, index).map(({ key }) => key)).toContain("env:root");
  });

  it("updates target eligibility when a hidden ancestor is reparented under a visible root", () => {
    const root = shell("root");
    const hidden = shell("hidden");
    const leaf = shell("leaf", "hidden");
    const before = agentMoveTargetIndex([root, leaf], agentRunParentKeys([root, hidden, leaf]));
    expect(agentMoveTargetsFor(root, before).map(({ key }) => key)).toContain("env:leaf");
    const reparented = shell("hidden", "root");
    const after = agentMoveTargetIndex([root, leaf], agentRunParentKeys([root, reparented, leaf]));
    expect(agentMoveTargetsFor(root, after).map(({ key }) => key)).not.toContain("env:leaf");
    expect(after.targets.map(({ key }) => key)).toEqual(["env:root", "env:leaf"]);
  });

  it("reflects a pending detach in menu ancestry before server acknowledgement", () => {
    const parent = shell("parent");
    const child = shell("child", "parent");
    const parentKeys = agentRunParentKeys([parent, child]);
    expect(
      agentMoveTargetsFor(parent, agentMoveTargetIndex([parent, child], parentKeys)).map(
        ({ key }) => key,
      ),
    ).not.toContain("env:child");
    const detached = applyAgentParentOverridesToParentKeys(
      parentKeys,
      new Map([["env:child", { parentThreadId: null, parentEnvironmentId: null }]]),
    );
    expect(detached.get("env:child")).toBeNull();
    expect(
      agentMoveTargetsFor(parent, agentMoveTargetIndex([parent, child], detached)).map(
        ({ key }) => key,
      ),
    ).toContain("env:child");
  });
});

describe("parentRejection", () => {
  const all = [run("a"), run("b", "a"), run("c", "b"), run("d")].map((thread) => ({
    ...thread,
    title: `chat ${thread.id}`,
  }));

  it("allows a valid move", () => {
    expect(parentRejection(all[3]!, all[0]!, all)).toBeNull();
  });

  it("rejects self-parenting, the current parent, and cycles with the shared wording", () => {
    expect(parentRejection(all[0]!, all[0]!, all)).toBe("A chat cannot be its own parent");
    expect(parentRejection(all[2]!, all[1]!, all)).toBe("Already under chat b");
    expect(parentRejection(all[0]!, all[2]!, all)).toBe("Can't move under its own child");
  });

  it("rejects a cycle through an ancestor the visible board leaves out", () => {
    const hiddenAncestor = all[1]!;
    const visible = [all[0]!, all[2]!];
    expect(parentRejection(visible[0]!, visible[1]!, all)).toBe("Can't move under its own child");
    expect(visible.some((thread) => thread === hiddenAncestor)).toBe(false);
  });
});
