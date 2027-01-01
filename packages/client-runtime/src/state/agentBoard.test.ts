import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { createAgentParentStore } from "./agentBoard.ts";
import { v2ThreadShell } from "./agents.testFixtures.ts";

const environmentId = EnvironmentId.make("local");
const child = presentThreadShell(environmentId, {
  ...v2ThreadShell,
  id: ThreadId.make("child"),
  title: "Child",
});
const parent = presentThreadShell(environmentId, {
  ...v2ThreadShell,
  id: ThreadId.make("parent"),
  title: "Parent",
});
const other = presentThreadShell(environmentId, {
  ...v2ThreadShell,
  id: ThreadId.make("other"),
  title: "Other",
});

type MoveResult = AsyncResult.Success<undefined, Error> | AsyncResult.Failure<undefined, Error>;

const deferred = () => {
  let resolve!: (value: MoveResult) => void;
  const promise = new Promise<MoveResult>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("agent parent store", () => {
  it("does not scan shells when nothing is pending", () => {
    const store = createAgentParentStore();
    const hostile = {
      [Symbol.iterator]: () => {
        throw new Error("should not scan");
      },
    } as unknown as ReadonlyArray<typeof child>;
    expect(() => store.acknowledge(hostile, store.getSnapshot())).not.toThrow();
  });

  it("shows a move at once and acknowledges it once the streamed shell persists it", async () => {
    const store = createAgentParentStore();
    const command = deferred();
    const moved = store.move(child, parent, () => command.promise);
    expect(store.getSnapshot().get("local:child")).toEqual({
      parentThreadId: parent.id,
      parentEnvironmentId: null,
      confirmed: false,
      request: 1,
    });
    command.resolve(AsyncResult.success<undefined, Error>(undefined));
    await moved;
    const confirmed = store.getSnapshot().get("local:child")!;
    expect(confirmed.confirmed).toBe(true);
    const stale = [child];
    store.acknowledge(stale, store.getSnapshot());
    expect(store.getSnapshot().has("local:child")).toBe(true);
    const persisted = { ...child, parentThreadId: parent.id };
    store.acknowledge([persisted], store.getSnapshot());
    expect(store.getSnapshot().has("local:child")).toBe(false);
  });

  it("rolls back a failed move and ignores an older move's result", async () => {
    const store = createAgentParentStore();
    const first = deferred();
    const second = deferred();
    const calls = [first, second];
    const parentEnvironmentId = EnvironmentId.make("remote");
    const remoteParent = { ...parent, environmentId: parentEnvironmentId };
    const move1 = store.move(child, parent, () => calls.shift()!.promise);
    const move2 = store.move(child, remoteParent, () => calls.shift()!.promise);
    first.resolve(AsyncResult.failure<undefined, Error>(Cause.fail(new Error("old"))));
    await move1;
    expect(store.getSnapshot().get("local:child")?.request).toBe(2);
    second.resolve(AsyncResult.success<undefined, Error>(undefined));
    await move2;
    expect(store.getSnapshot().get("local:child")).toMatchObject({
      parentThreadId: remoteParent.id,
      parentEnvironmentId,
      confirmed: true,
      request: 2,
    });
    const persisted = {
      ...child,
      parentThreadId: remoteParent.id,
      parentEnvironmentId,
    };
    store.acknowledge([persisted], store.getSnapshot());
    expect(store.getSnapshot().has("local:child")).toBe(false);

    const failed = deferred();
    const failedMove = store.move(other, child, () => failed.promise);
    failed.resolve(AsyncResult.failure<undefined, Error>(Cause.fail(new Error("rejected"))));
    await failedMove;
    expect(store.getSnapshot().has("local:other")).toBe(false);
  });
});
