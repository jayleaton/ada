import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import { selectAgentsBoardLists } from "./agents-board-lists";

const run = (id: string, title: string, parent: string | null, agent = false) =>
  makeThreadShellFixture({
    id: ThreadId.make(id),
    title,
    parentThreadId: parent === null ? null : ThreadId.make(parent),
    ...(agent
      ? {
          profileSnapshot: {
            profileId: "write",
            profileName: "Write",
            revision: 1,
            effectiveSource: {
              modelSelection: "profile",
              runtimeMode: "profile",
              interactionMode: "profile",
              reasoningEffort: "profile",
            },
          },
        }
      : {}),
  });

// A live agent card with an agentless child, and an agentless chat whose parent is gone.
const threads = [
  run("parent", "Ship parent", null, true),
  run("child", "Ship child", "parent"),
  run("stray", "Ship stray parent", "deleted"),
  run("stray-child", "Ship stray child", "stray"),
];

const shown = (searchQuery: string) => {
  const board = selectAgentsBoardLists({ threads, profileId: null, searchQuery });
  const card = (thread: (typeof threads)[number]) =>
    [
      thread.id,
      ...(board.childrenByKey.get(`${thread.environmentId}:${thread.id}`)?.live ?? []).map(
        (row) => row.thread.id,
      ),
    ].join(" > ");
  return {
    cards: [...board.lists.pinned, ...board.lists.active, ...board.lists.settled].map(card),
    orphaned: board.orphaned.map(card),
  };
};

describe("Agents board search and orphaned chats", () => {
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
