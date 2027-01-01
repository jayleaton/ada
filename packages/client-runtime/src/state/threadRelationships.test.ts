import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  resolveMergeBackTargetThreadId,
  countThreadChildChats,
  selectLatestSubagentsByChildThread,
  threadChildChats,
  threadRelationshipRowStatus,
} from "./threadRelationships.ts";

const relatedThreadIds = (
  graph: Parameters<typeof immediateThreadRelationships>[0],
  threadId: ThreadId,
) => immediateThreadRelationships(graph, threadId).map((row) => row.threadId);

describe("thread relationships", () => {
  describe("children versus subagents", () => {
    const captain = ThreadId.make("captain");
    const doug = ThreadId.make("doug");
    const cody = ThreadId.make("cody");
    const randy = ThreadId.make("randy");
    const helper = ThreadId.make("helper");
    const shell = (
      id: ThreadId,
      fields: {
        parentThreadId?: ThreadId | null;
        parentEnvironmentId?: EnvironmentId;
        parentRelationship?: "child" | "subagent" | null;
        spawnedBy?: ThreadId;
        createdAt?: string;
      } = {},
    ) => ({
      id,
      status: "running",
      createdAt: DateTime.makeUnsafe(fields.createdAt ?? "2026-10-01T00:00:00.000Z"),
      lineage: {
        rootThreadId: id,
        parentThreadId: fields.spawnedBy ?? null,
        relationshipToParent: fields.spawnedBy ? ("subagent" as const) : null,
      },
      forkedFrom: null,
      ...(fields.parentThreadId === undefined ? {} : { parentThreadId: fields.parentThreadId }),
      ...(fields.parentEnvironmentId === undefined
        ? {}
        : { parentEnvironmentId: fields.parentEnvironmentId }),
      ...(fields.parentRelationship === undefined
        ? {}
        : { parentRelationship: fields.parentRelationship }),
    });
    const graphOf = (threads: ReadonlyArray<object>, projection: object | null = null) =>
      deriveThreadRelationshipGraph({ threads: threads as never, projection: projection as never });
    // The Captain screenshot: launched children plus a named-agent delegate and a helper.
    const fleet = [
      shell(captain),
      shell(doug, { parentThreadId: captain, parentRelationship: "child" }),
      shell(cody, { parentThreadId: captain, createdAt: "2026-09-30T00:00:00.000Z" }),
      shell(randy, { parentThreadId: captain, parentRelationship: "child", spawnedBy: captain }),
      shell(helper, {
        parentThreadId: captain,
        parentRelationship: "subagent",
        spawnedBy: captain,
      }),
    ];

    it("puts only a thread's own subagents in its Lineage, never its children", () => {
      const graph = graphOf(fleet, {
        thread: { id: captain },
        subagents: [
          { childThreadId: randy, status: "completed" },
          { childThreadId: helper, status: "completed" },
        ],
        contextTransfers: [
          { sourceThreadId: captain, targetThreadId: randy, type: "subagent_spawn", status: "x" },
          { sourceThreadId: randy, targetThreadId: captain, type: "subagent_result", status: "x" },
        ],
      });
      expect(relatedThreadIds(graph, captain)).toEqual([helper]);
      expect(graph.edges.map((edge) => edge.kind)).toEqual(["subagent"]);
      expect(relatedThreadIds(graph, doug)).toEqual([]);
      expect(relatedThreadIds(graph, randy)).toEqual([]);
    });

    it("lists a parent's children, oldest first, and follows re-parenting", () => {
      const local = "local";
      // Shells as the client holds them: scoped to an environment, ISO dates.
      const scoped = (environmentId: string, thread: ReturnType<typeof shell>) => ({
        ...thread,
        environmentId,
        parentThreadId: thread.parentThreadId ?? null,
        parentEnvironmentId: thread.parentEnvironmentId ?? null,
        createdAt: DateTime.formatIso(thread.createdAt),
      });
      const childIds = (threads: ReadonlyArray<object>, environmentId: string, id: ThreadId) =>
        threadChildChats(threads as never, {
          environmentId: environmentId as never,
          threadId: id,
        }).map((thread) => `${thread.environmentId}:${thread.id}`);
      const localFleet = fleet.map((thread) => scoped(local, thread));
      expect(childIds(localFleet, local, captain)).toEqual([
        "local:cody",
        "local:doug",
        "local:randy",
      ]);
      const moved = [
        ...localFleet.filter((thread) => thread.id !== doug),
        scoped(local, shell(doug, { parentThreadId: cody, parentRelationship: "child" })),
      ];
      expect(childIds(moved, local, cody)).toEqual(["local:doug"]);
      const detached = [
        scoped(local, shell(captain)),
        scoped(local, shell(doug, { parentThreadId: null, parentRelationship: null })),
      ];
      expect(childIds(detached, local, captain)).toEqual([]);
    });

    it("lists a child chat on another environment under its parent, as the board nests it", () => {
      const machineA = EnvironmentId.make("machine-a");
      const machineB = EnvironmentId.make("machine-b");
      const scoped = (environmentId: EnvironmentId, thread: ReturnType<typeof shell>) => ({
        ...thread,
        environmentId,
        parentThreadId: thread.parentThreadId ?? null,
        parentEnvironmentId: thread.parentEnvironmentId ?? null,
        createdAt: DateTime.formatIso(thread.createdAt),
      });
      const threads = [
        scoped(machineA, shell(captain)),
        // Doug runs on machine B, parented to Captain on machine A.
        scoped(
          machineB,
          shell(doug, {
            parentThreadId: captain,
            parentEnvironmentId: machineA,
            parentRelationship: "child",
          }),
        ),
        // Same thread id on machine B without a remote parent is B's own child.
        scoped(machineB, shell(cody, { parentThreadId: captain, parentRelationship: "child" })),
        // A remote subagent link is never a child chat.
        scoped(
          machineB,
          shell(helper, {
            parentThreadId: captain,
            parentEnvironmentId: machineA,
            parentRelationship: "subagent",
            spawnedBy: captain,
          }),
        ),
      ];
      const childIds = (environmentId: EnvironmentId) =>
        threadChildChats(threads, {
          environmentId,
          threadId: captain,
        }).map((thread) => `${thread.environmentId}:${thread.id}`);
      expect(childIds(machineA)).toEqual(["machine-b:doug"]);
      expect(childIds(machineB)).toEqual(["machine-b:cody"]);
      expect(
        countThreadChildChats(
          threads,
          { environmentId: machineA, threadId: captain },
          (thread) => thread.id === doug,
        ),
      ).toEqual({ total: 1, working: 1 });
    });

    it("counts direct children and working states without sorting rows", () => {
      const local = EnvironmentId.make("local");
      const parent = { environmentId: local, threadId: captain };
      const scopedChild = (id: ThreadId, relationship: "child" | "subagent" = "child") => ({
        id,
        environmentId: local,
        parentThreadId: captain,
        parentEnvironmentId: null,
        parentRelationship: relationship,
        lineage: {
          rootThreadId: captain,
          parentThreadId: captain,
          relationshipToParent: null,
        },
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      const threads = [
        scopedChild(doug),
        scopedChild(cody),
        scopedChild(randy),
        scopedChild(helper, "subagent"),
      ];
      expect(countThreadChildChats(threads, parent, () => true)).toEqual({
        total: 3,
        working: 3,
      });
      expect(countThreadChildChats(threads, parent, (thread) => thread.id === doug)).toEqual({
        total: 3,
        working: 1,
      });
    });
  });

  it.each([
    ["running", "completed"],
    ["completed", "running"],
  ])("keeps parent %s independent of child %s", (parentStatus, childStatus) => {
    const parent = ThreadId.make("parent");
    const child = ThreadId.make("child");
    const graph = deriveThreadRelationshipGraph({
      threads: [
        {
          id: parent,
          activityRunStatus: parentStatus,
          status: "cancelled",
          lineage: { parentThreadId: null },
        },
        {
          id: child,
          activityRunStatus: childStatus,
          lineage: { parentThreadId: parent, relationshipToParent: "fork" },
        },
      ] as never,
      projection: null,
    });
    expect(threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, child)[0]!)).toBe(
      parentStatus,
    );
    expect(
      threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, parent)[0]!),
    ).toBe(childStatus);
  });

  it("does not label a missing parent with its child's running status", () => {
    const parent = ThreadId.make("missing-parent");
    const child = ThreadId.make("child");
    const graph = deriveThreadRelationshipGraph({
      threads: [
        {
          id: child,
          status: "running",
          lineage: { parentThreadId: parent, relationshipToParent: "subagent" },
        },
      ] as never,
      projection: null,
    });
    expect(
      threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, child)[0]!),
    ).toBeNull();
  });
  it.each([["running", "completed"]])(
    "keeps parent %s independent of child %s",
    (parentStatus, childStatus) => {
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("child");
      const graph = deriveThreadRelationshipGraph({
        threads: [
          {
            id: parent,
            activityRunStatus: parentStatus,
            status: "cancelled",
            lineage: { parentThreadId: null },
          },
          {
            id: child,
            activityRunStatus: childStatus,
            lineage: { parentThreadId: parent, relationshipToParent: "fork" },
          },
        ] as never,
        projection: null,
      });
      expect(
        threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, child)[0]!),
      ).toBe(parentStatus);
      expect(
        threadRelationshipRowStatus(graph, immediateThreadRelationships(graph, parent)[0]!),
      ).toBe(childStatus);
    },
  );

  it.each(["fork", "subagent"] as const)(
    "keeps the parent edge of an opened %s omitted from the shell",
    (relationshipToParent) => {
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("omitted-child");
      const projection = {
        thread: {
          id: child,
          forkedFrom:
            relationshipToParent === "fork"
              ? { type: "run", threadId: parent, runId: "source-run" }
              : null,
          lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent },
        },
        subagents: [],
        contextTransfers: [],
      } as never;
      const graph = deriveThreadRelationshipGraph({ threads: [], projection });
      expect(immediateThreadRelationships(graph, child)).toEqual([
        expect.objectContaining({
          threadId: parent,
          edge: expect.objectContaining({
            sourceThreadId: parent,
            targetThreadId: child,
            kind: relationshipToParent,
          }),
        }),
      ]);
      expect(resolveMergeBackTargetThreadId(projection)).toBe(
        relationshipToParent === "fork" ? parent : null,
      );
    },
  );

  it("combines subagent and transfer edges with archived shell state", () => {
    const parent = ThreadId.make("thread-parent");
    const child = ThreadId.make("thread-child");
    const transferTarget = ThreadId.make("thread-transfer");
    const graph = deriveThreadRelationshipGraph({
      threads: [
        {
          id: parent,
          title: "Parent",
          status: "completed",
          archivedAt: null,
          forkedFrom: null,
          lineage: { rootThreadId: parent, parentThreadId: null, relationshipToParent: null },
        },
        {
          id: child,
          title: "Subagent",
          status: "completed",
          archivedAt: "2026-06-24T00:00:00.000Z",
          forkedFrom: null,
          lineage: {
            rootThreadId: parent,
            parentThreadId: parent,
            relationshipToParent: "subagent",
          },
        },
      ] as never,
      projection: {
        thread: { id: parent },
        subagents: [{ childThreadId: child, status: "completed" }],
        contextTransfers: [
          {
            sourceThreadId: child,
            targetThreadId: transferTarget,
            status: "completed",
          },
        ],
      } as never,
    });

    expect(graph.nodes.get(child)?.thread?.archivedAt).not.toBeNull();
    expect(graph.nodes.get(transferTarget)?.missing).toBe(true);
    expect(graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceThreadId: parent,
          targetThreadId: child,
          kind: "subagent",
        }),
        expect.objectContaining({
          sourceThreadId: child,
          targetThreadId: transferTarget,
          kind: "transfer",
        }),
      ]),
    );
  });

  it("resolves merge-back only for forks and prefers the recorded fork source", () => {
    const source = ThreadId.make("thread-source");
    const fallbackParent = ThreadId.make("thread-parent");
    const fork = ThreadId.make("thread-fork");

    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: { type: "run", threadId: source, runId: "run-source" },
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "fork",
          },
        },
      } as never),
    ).toBe(source);
    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: null,
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "fork",
          },
        },
      } as never),
    ).toBe(fallbackParent);
    expect(
      resolveMergeBackTargetThreadId({
        thread: {
          id: fork,
          forkedFrom: null,
          lineage: {
            rootThreadId: source,
            parentThreadId: fallbackParent,
            relationshipToParent: "subagent",
          },
        },
      } as never),
    ).toBeNull();
  });
});

const current = ThreadId.make("thread-current");

describe("web thread lineage ordering", () => {
  it("prefers a newer pending follow-up over a completed task, but keeps a running task over a queued follow-up stamped later", () => {
    const childA = ThreadId.make("thread-child-followup");
    const childB = ThreadId.make("thread-child-running");
    const earlier = DateTime.makeUnsafe("2026-06-01T10:00:00.000Z");
    const later = DateTime.makeUnsafe("2026-06-01T10:05:00.000Z");

    const selected = selectLatestSubagentsByChildThread([
      {
        id: "pending-after-completed",
        childThreadId: childA,
        status: "pending",
        startedAt: null,
        updatedAt: later,
      },
      {
        id: "completed-older",
        childThreadId: childA,
        status: "completed",
        startedAt: earlier,
        updatedAt: earlier,
      },
      {
        id: "queued-behind-running",
        childThreadId: childB,
        status: "pending",
        startedAt: later,
        updatedAt: later,
      },
      {
        id: "still-running",
        childThreadId: childB,
        status: "running",
        startedAt: earlier,
        updatedAt: earlier,
      },
    ]);

    expect(selected.get(childA)?.id).toBe("pending-after-completed");
    expect(selected.get(childB)?.id).toBe("still-running");

    const graph = deriveThreadRelationshipGraph({
      threads: [],
      projection: {
        thread: {
          id: current,
          forkedFrom: null,
          lineage: { rootThreadId: current, parentThreadId: null, relationshipToParent: null },
        },
        subagents: [
          {
            childThreadId: childA,
            status: "pending",
            startedAt: null,
            updatedAt: later,
          },
          {
            childThreadId: childA,
            status: "completed",
            startedAt: earlier,
            updatedAt: earlier,
          },
          {
            childThreadId: childB,
            status: "pending",
            startedAt: later,
            updatedAt: later,
          },
          {
            childThreadId: childB,
            status: "running",
            startedAt: earlier,
            updatedAt: earlier,
          },
        ],
        contextTransfers: [],
      } as never,
    });
    expect(graph.edges).toEqual([
      {
        sourceThreadId: current,
        targetThreadId: childA,
        kind: "subagent",
        status: "pending",
      },
      {
        sourceThreadId: current,
        targetThreadId: childB,
        kind: "subagent",
        status: "running",
      },
    ]);
  });
});
