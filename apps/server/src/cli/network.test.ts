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

import * as McpBridge from "../mcp/AcpMcpStdioBridge.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { networkCommand } from "./network.ts";

const issued: Array<{ readonly owner?: boolean }> = [];

vi.mock("../auth/EnvironmentAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/EnvironmentAuth.ts")>();
  return {
    ...actual,
    layerRuntime: Layer.mock(actual.EnvironmentAuth)({
      issueMcpClientSession: (input) =>
        Effect.map(DateTime.now, (expiresAt) => {
          issued.push(input);
          return { sessionId: AuthSessionId.make("test-session"), token: "token", expiresAt };
        }),
      revokeSession: () => Effect.succeed(true),
    }),
  };
});

const layer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_PORT: "3773" } })),
);

const run = (args: ReadonlyArray<string>) =>
  Command.runWith(networkCommand, { version: "0.0.0" })(args);

it.effect("pause and resume switch the device network in settings while the server is down", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-network-cli-" });
    yield* run(["pause", "--base-dir", baseDir]);
    yield* run(["status", "--json", "--base-dir", baseDir]);
    assert.deepStrictEqual(JSON.parse(String((yield* TestConsole.logLines).at(-1))), {
      enabled: false,
      devices: null,
    });
    yield* run(["resume", "--base-dir", baseDir]);
    yield* run(["status", "--json", "--base-dir", baseDir]);
    assert.deepStrictEqual(JSON.parse(String((yield* TestConsole.logLines).at(-1))), {
      enabled: true,
      devices: null,
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("access signs in as this machine's owner and sets the machine's access", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-network-cli-" });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: 3_773,
      }),
    });
    const calls: Array<unknown> = [];
    using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
      Effect.succeed({
        call: (tool, args) => {
          calls.push({ tool, args });
          return Effect.succeed({ structuredContent: args });
        },
      }),
    );
    issued.length = 0;
    yield* run(["access", "env-desk", "full-access", "--base-dir", baseDir]);
    assert.deepStrictEqual(calls, [
      {
        tool: "t3_environment_device_access",
        args: { environmentId: "env-desk", access: "full-access" },
      },
    ]);
    assert.strictEqual(issued[0]?.owner, true);
    assert.include(yield* TestConsole.logLines, "env-desk  full-access");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
