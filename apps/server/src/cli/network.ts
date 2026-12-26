import { APP_NAME, CLI_COMMAND } from "@t3tools/shared/branding";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentDeviceAccessResult,
  OrchestratorMcpEnvironmentLinksResult,
} from "@t3tools/contracts/orchestratorMcp";
import { TailnetDeviceAccess } from "@t3tools/contracts/tailnetDevices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import * as ServerSettings from "../serverSettings.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { jsonFlag, printJson, reportThreadErrors, withThreadTools } from "./thread.ts";

/** The switch lives in settings.json, which the running server watches, so it works either way. */
const withSettings = Effect.fn("cli.network.withSettings")(function* <A, E>(
  flags: CliAuthLocationFlags & { readonly json: boolean },
  run: (settings: ServerSettings.ServerSettingsService["Service"]) => Effect.Effect<A, E>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, { quietLogs: flags.json });
  return yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap(run),
    Effect.provide(
      ServerSettings.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerSecretStore.layer,
            SqlitePersistence.layerCliConfig,
            ManagedPolicy.layer,
          ),
        ),
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(
          Layer.succeed(References.MinimumLogLevel, flags.json ? "Error" : config.logLevel),
        ),
      ),
    ),
    Effect.map((value) => ({ value, config })),
  );
});

const ownerFlags = (flags: CliAuthLocationFlags & { readonly json: boolean }) => ({
  ...flags,
  clientLabel: `${CLI_COMMAND} network cli`,
  owner: true,
});

const deviceLine = (device: OrchestratorMcpEnvironmentLinksResult["devices"][number]) =>
  [
    device.environmentId,
    (device.access ?? "not in network").padEnd(17),
    device.status.padEnd(8),
    device.label,
  ].join("  ");

const networkStatusCommand = Command.make("status", { ...authLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription(
    "Show whether this machine takes part in the device network, and each machine's access.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const { value: settings, config } = yield* withSettings(
        flags,
        (service) => service.getSettings,
      );
      const enabled = settings.linkedEnvironmentsEnabled;
      const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
      // Machines are found and kept by the running server; the links tool hides while paused.
      const devices =
        enabled && running._tag === "Some"
          ? (yield* withThreadTools(ownerFlags(flags), (tools) =>
              tools.call("t3_environment_links", {}, OrchestratorMcpEnvironmentLinksResult),
            )).devices
          : null;
      if (flags.json) return yield* printJson({ enabled, devices });
      yield* Console.log(enabled ? "Device network: on" : "Device network: paused");
      if (devices === null) {
        if (enabled) yield* Console.log(`Start ${APP_NAME} to list machines.`);
        return;
      }
      for (const device of devices) yield* Console.log(deviceLine(device));
    }).pipe(reportThreadErrors),
  ),
);

const switchCommand = (name: "pause" | "resume") =>
  Command.make(name, { ...authLocationFlags, json: jsonFlag }).pipe(
    Command.withDescription(
      name === "pause"
        ? "Stop taking part in the device network: links and agent sessions wait until resumed."
        : "Take part in the device network again.",
    ),
    Command.withHandler((flags) =>
      Effect.gen(function* () {
        const enabled = name === "resume";
        const { value: settings } = yield* withSettings(flags, (service) =>
          service.updateSettings({ linkedEnvironmentsEnabled: enabled }),
        );
        if (flags.json) return yield* printJson({ enabled: settings.linkedEnvironmentsEnabled });
        // An administrator's policy can hold the value where it is.
        if (settings.linkedEnvironmentsEnabled !== enabled) {
          return yield* Console.error("Your administrator's policy manages this setting.");
        }
        yield* Console.log(enabled ? "Device network: on" : "Device network: paused");
      }),
    ),
  );

const networkAccessCommand = Command.make("access", {
  ...authLocationFlags,
  environmentId: Argument.String("environment-id").pipe(
    Argument.withDescription("A machine in the network, from `network status`."),
    Argument.withSchema(Schema.String.pipe(Schema.decodeTo(Schema.toType(EnvironmentId)))),
  ),
  access: Argument.Literals("access", TailnetDeviceAccess.literals).pipe(
    Argument.withDescription(
      "What that machine may do on all of your machines. revoked cuts it off everywhere.",
    ),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Set a machine's access in the device network, as Settings does. Needs this machine to have full access.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      ownerFlags(flags),
      Effect.fn("cli.network.access")(function* (tools) {
        const result = yield* tools.call(
          "t3_environment_device_access",
          { environmentId: flags.environmentId, access: flags.access },
          OrchestratorMcpEnvironmentDeviceAccessResult,
        );
        if (flags.json) return yield* printJson(result);
        yield* Console.log(`${result.environmentId}  ${result.access}`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

export const networkCommand = Command.make("network").pipe(
  Command.withDescription(
    "Read and change this machine's device network from a terminal, for headless machines.",
  ),
  Command.withSubcommands([
    networkStatusCommand,
    switchCommand("pause"),
    switchCommand("resume"),
    networkAccessCommand,
  ]),
);
