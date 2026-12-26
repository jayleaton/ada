import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import { vi } from "vite-plus/test";

import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { taskCommand } from "./task.ts";
import { ThreadToolSessionConnector } from "./thread.ts";

vi.mock("../auth/EnvironmentAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/EnvironmentAuth.ts")>();
  return {
    ...actual,
    layerRuntime: Layer.mock(actual.EnvironmentAuth)({
      issueMcpClientSession: () =>
        Effect.map(DateTime.now, (expiresAt) => ({
          sessionId: AuthSessionId.make("test-session"),
          token: "synthetic-token",
          expiresAt,
        })),
      revokeSession: () => Effect.succeed(true),
    }),
  };
});

const task = {
  taskId: "task-1",
  workerThreadId: "worker-thread",
  ownerThreadId: "owner-thread",
  ownerEnvironmentId: null,
  workerEnvironmentId: null,
  projectKey: "repo:github.com/owner/repo",
  status: "WAITING",
  revision: 3,
  cursor: 9,
  summary: "Ship the fix",
  needs: null,
  questionRequestId: null,
  evidence: [],
  waitingOn: { kind: "run" },
  settleWhenAccepted: null,
  acceptance: null,
  settlement: { state: "none", blockedBy: null },
  wake: null,
  observedRunId: null,
  lastRequestId: null,
  assignedAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-05T10:00:00.000Z",
  updatedBy: "worker",
};
const view = { task, sync: null, workerRun: "running", continuationLive: true, accepted: false };

const runTask = Effect.fn(function* (args: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-task-cli-" });
  yield* persistServerRuntimeState({
    path: path.join(baseDir, "userdata", "server-runtime.json"),
    state: yield* makePersistedServerRuntimeState({
      config: { host: "127.0.0.1", devUrl: undefined },
      port: 3_773,
    }),
  });
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const exit = yield* Command.runWith(taskCommand, { version: "0.0.0" })([
    ...args,
    "--base-dir",
    baseDir,
  ]).pipe(
    Effect.provideService(ThreadToolSessionConnector, () =>
      Effect.succeed({
        call: (tool, input) => {
          calls.push({ tool, args: input });
          return Effect.succeed({
            structuredContent: {
              schemaVersion: "3",
              data: { tasks: [view], cursor: 9, timedOut: false },
            },
          });
        },
      }),
    ),
    Effect.exit,
  );
  return { calls, exit, lines: yield* TestConsole.logLines };
});

const layer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
);

it.effect("show finds a task by its worker thread on a linked environment", () =>
  Effect.gen(function* () {
    const { calls, lines } = yield* runTask([
      "show",
      "worker-thread",
      "--environment",
      "env-linked",
      "--json",
    ]);
    assert.deepStrictEqual(calls, [
      { tool: "t3_task_read", args: { environmentId: "env-linked" } },
    ]);
    const shown = JSON.parse(String(lines.at(-1)));
    assert.strictEqual(shown.task.taskId, "task-1");
    assert.strictEqual(shown.task.status, "WAITING");
    assert.strictEqual(shown.task.updatedAt, "2026-12-05T10:00:00.000Z");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("show prints status, summary, and update time by task id", () =>
  Effect.gen(function* () {
    const { lines } = yield* runTask(["show", "task-1"]);
    assert.include(lines, "Ship the fix");
    assert.include(lines, "task-1  WAITING  worker running  revision 3");
    assert.include(lines, "Updated 2026-12-05T10:00:00.000Z");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("show fails when no task matches", () =>
  Effect.gen(function* () {
    const { exit } = yield* runTask(["show", "missing"]);
    assert.isTrue(exit._tag === "Failure");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
