import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { APP_NAME, CLI_COMMAND, LEGACY_CLI_COMMAND } from "@t3tools/shared/branding";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { powerShellOnly, shellCommandPath } from "@t3tools/shared/shell";
import {
  CLI_RELEASE_BASE_URL_ENV,
  CLI_RELEASE_CHANNELS,
  CLI_RELEASE_REPOSITORY,
  cliReleaseChannelOf,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  releaseAssetUrl,
  updateFeedFileName,
  type CliReleaseChannel,
} from "@t3tools/shared/cliRelease";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Prompt from "effect/cli/Prompt";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import packageJson from "../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as BootService from "../service/bootService.ts";
import {
  ensurePinnedRuntimeInstalled,
  findPosixLaunchers,
  generatedWindowsShimTarget,
  launcherOwnsVersionsDir,
  isUnpublishedRelease,
  pinnedRuntimePaths,
  PinnedRuntimeInstallError,
  PinnedRuntimePreflightBlockedError,
  pinnedRuntimeVersionsDir,
  prunePinnedRuntimes,
  readPosixLauncherTarget,
  recordPinnedRuntimeLauncher,
  resolveLauncherPath,
  windowsShimTarget,
  writePosixLauncher,
} from "../service/pinnedRuntime.ts";
import {
  compareExactServiceVersions,
  decodeServiceUnit,
  isExactServiceVersion,
  SERVICE_UNIT_ENV,
} from "../service/serviceProtocol.ts";
import { runStagedServicePreflight } from "../service/servicePreflight.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  isProcessAlive,
  readLiveServerRuntimeState,
  readPersistedServerRuntimeState,
} from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { followLauncherSymlinks } from "./invocation.ts";
import { createUpdateProgress } from "./updateProgress.ts";
import * as CliService from "./service.ts";

export class CliUpdateError extends Schema.TaggedError<CliUpdateError>()("CliUpdateError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason;
  }
}

const ReleaseIndex = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.optional(Schema.Boolean),
  }),
);
const decodeReleaseIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseIndex));

const RELEASE_INDEX_TIMEOUT = Duration.seconds(30);
const RELEASE_INDEX_MAX_PAGES = 10;

const isPinnedRuntimeInstallError = Schema.is(PinnedRuntimeInstallError);

const resolveGithubToken = (
  explicitToken: string | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined =>
  explicitToken?.trim() ||
  environment.GH_TOKEN?.trim() ||
  environment.GITHUB_TOKEN?.trim() ||
  undefined;

const buildAuthenticatedUpdateCommand = (input: {
  readonly requestedVersion?: string | undefined;
  readonly channel?: CliReleaseChannel | undefined;
  readonly allowDowngrade?: boolean;
  readonly assumeYes?: boolean;
}): string => {
  const parts = [CLI_COMMAND, "update"];
  if (input.requestedVersion !== undefined) {
    parts.push(input.requestedVersion);
  } else if (input.channel !== undefined) {
    parts.push("--channel", input.channel);
  }
  if (input.allowDowngrade) parts.push("--allow-downgrade");
  if (input.assumeYes) parts.push("--yes");
  parts.push("--github-token", "$(gh auth token)");
  return parts.join(" ");
};

export const resolveNewestVersion = Effect.fn("cli.update.resolve_newest")(function* (
  channel: CliReleaseChannel,
  explicitGithubToken?: string | undefined,
  retryCommand?: string | undefined,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* HostProcess.Environment;
  const githubToken = resolveGithubToken(explicitGithubToken, environment);
  // GitHub includes every asset and release note. Try a short first page for frequent
  // background checks, then restart at page one at full size to avoid skipping releases.
  const recentCount = channel === "nightly" ? 5 : 20;
  for (let page = channel === "preview" ? 1 : 0; page <= RELEASE_INDEX_MAX_PAGES; page += 1) {
    const url = page === 0 ? cliReleaseIndexPageUrl(1, recentCount) : cliReleaseIndexPageUrl(page);
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
    );
    const authenticatedRequest =
      githubToken === undefined
        ? request
        : HttpClientRequest.setHeader(request, "Authorization", `Bearer ${githubToken}`);
    const body = yield* httpClient.execute(authenticatedRequest).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.mapError((error) => {
        const status =
          HttpClientError.isHttpClientError(error) && error.reason._tag === "StatusCodeError"
            ? error.reason.response.status
            : undefined;
        if (githubToken !== undefined && (status === 401 || status === 403)) {
          return new CliUpdateError({
            reason: `GitHub rejected the provided token while listing ${APP_NAME} releases. Check \`--github-token\` (or GH_TOKEN / GITHUB_TOKEN).`,
            cause: error,
          });
        }
        return new CliUpdateError({ reason: `Could not list ${APP_NAME} releases.`, cause: error });
      }),
      Effect.timeoutOrElse({
        duration: RELEASE_INDEX_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new CliUpdateError({
              reason: `Timed out listing ${APP_NAME} releases.`,
              cause: new Cause.TimeoutError(),
            }),
          ),
      }),
    );
    const releases = yield* decodeReleaseIndex(body).pipe(
      Effect.mapError(
        (cause) =>
          new CliUpdateError({
            reason: `The ${APP_NAME} release index had an unexpected shape.`,
            cause,
          }),
      ),
    );
    const version = newestCliReleaseVersion(releases, channel, {
      includeDrafts: channel === "preview" && githubToken !== undefined,
    });
    if (version !== undefined) return version;
    if (releases.length === 0) break;
  }
  if (channel === "preview") {
    const command = retryCommand ?? buildAuthenticatedUpdateCommand({ channel: "preview" });
    return yield* new CliUpdateError({
      reason:
        githubToken === undefined
          ? `No published preview release was found. If it's behind auth, run \`${command}\`.`
          : `No preview release was found. Make sure your GitHub token has access to ${CLI_RELEASE_REPOSITORY}.`,
    });
  }
  return yield* new CliUpdateError({ reason: `No published ${channel} release was found.` });
});

/** The version an update mirror's feed file for this platform offers on `channel`. */
export const resolveMirrorVersion = Effect.fn("cli.update.resolve_mirror")(function* (
  mirror: { readonly organization: string; readonly feedUrl: string },
  channel: CliReleaseChannel,
) {
  if (channel === "preview") {
    return yield* new CliUpdateError({
      reason: `${mirror.organization}'s update mirror has no preview builds.`,
    });
  }
  const httpClient = yield* HttpClient.HttpClient;
  const fileName = updateFeedFileName(
    channel === "nightly" ? "nightly" : "latest",
    yield* HostProcess.Platform,
    yield* HostProcess.Architecture,
  );
  const url = releaseAssetUrl(mirror.feedUrl, fileName);
  // Not the URL, whose query can hold the mirror's access token.
  const unreadable = new CliUpdateError({
    reason: `Could not read ${fileName} from ${mirror.organization}'s update mirror.`,
  });
  const body = yield* httpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.mapError(() => unreadable),
    Effect.timeoutOrElse({
      duration: RELEASE_INDEX_TIMEOUT,
      orElse: () => Effect.fail(unreadable),
    }),
  );
  const { fromYaml } = yield* Effect.promise(() => import("@t3tools/shared/schemaYaml"));
  const { version } = yield* Schema.decodeEffect(
    fromYaml(Schema.Struct({ version: Schema.String })),
  )(body).pipe(Effect.mapError(() => unreadable));
  if (!isExactServiceVersion(version) || cliReleaseChannelOf(version) !== channel) {
    return yield* unreadable;
  }
  return version;
});

/** What a legacy symlink or a launcher script on macOS and Linux runs. */
const posixLauncherTarget = Effect.fn("cli.update.posix_launcher_target")(function* (
  launcher: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const link = yield* fs.readLink(launcher).pipe(Effect.option);
  return Option.isSome(link)
    ? path.resolve(path.dirname(launcher), link.value)
    : yield* readPosixLauncherTarget(launcher).pipe(Effect.orElseSucceed(() => undefined));
});

/**
 * The first of `ada` then `t3` that PATH runs as one of this home's launchers, and, with `runs`,
 * one that starts that runtime. A foreign program of either name earlier on PATH would run instead,
 * and older installs have only `t3`, so owning a launcher file is not enough.
 */
export const ownedCommandOnPath = Effect.fn("cli.update.owned_command_on_path")(function* (input: {
  readonly baseDir: string;
  readonly runs?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const windows = platform === "win32";
  const versionsDir = pinnedRuntimeVersionsDir(path, input.baseDir);
  const normalize = (file: string) =>
    windows ? path.resolve(file).toLowerCase() : path.resolve(file);
  const targetOf = (launcher: string) =>
    windows
      ? fs.readFileString(launcher).pipe(
          Effect.map(windowsShimTarget),
          Effect.orElseSucceed(() => undefined),
        )
      : posixLauncherTarget(launcher);
  const cwd = yield* HostProcess.WorkingDirectory;
  // POSIX shells search an empty entry (`:dir`, `dir::`) as the working directory.
  const directories = (environment["PATH"] ?? environment["Path"] ?? "")
    .split(windows ? ";" : ":")
    .flatMap((directory) => (directory.length > 0 ? [directory] : windows ? [] : [cwd]));
  // Windows tries each PATHEXT extension in order; only a .cmd can be one of our shims.
  const extensions = windows
    ? (environment["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD")
        .split(";")
        .filter((extension) => extension.startsWith("."))
        .map((extension) => extension.toLowerCase())
    : [""];
  // A shell skips a file it cannot execute; Windows runs any PATHEXT match.
  const runnable = (candidate: string) =>
    fs.stat(candidate).pipe(
      Effect.map((info) => info.type === "File" && (windows || (Number(info.mode) & 0o111) !== 0)),
      Effect.orElseSucceed(() => false),
    );
  for (const name of [CLI_COMMAND, LEGACY_CLI_COMMAND]) {
    let first: string | undefined;
    search: for (const directory of directories) {
      for (const extension of extensions) {
        const candidate = path.join(directory, `${name}${extension}`);
        if (yield* runnable(candidate)) {
          first = candidate;
          break search;
        }
      }
    }
    if (first === undefined) continue;
    const target = yield* targetOf(first);
    if (
      target !== undefined &&
      launcherOwnsVersionsDir(path, versionsDir, target) &&
      (input.runs === undefined || normalize(target) === normalize(input.runs))
    ) {
      return name;
    }
  }
  return undefined;
});

/** Where a pasted command must run, for the Windows path form cmd.exe cannot read. */
const inShell = (command: string) => (powerShellOnly(command) ? " in PowerShell" : "");

/**
 * Only a launcher that already points into this home's `runtime/versions` tree is touched; a
 * plain copy of the executable, or a launcher for some other install, is left alone. It is
 * recorded before it moves, so prune never meets a repointed launcher it does not know about.
 */
export const repointLauncher = Effect.fn("cli.update.repoint_launcher")(function* (input: {
  readonly launchedAs: string | undefined;
  readonly baseDir: string;
  readonly targetEntryPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const path = yield* Path.Path;
  if (input.launchedAs === undefined) return Option.none<string>();
  const versionsDir = pinnedRuntimeVersionsDir(path, input.baseDir);
  const remember = (launcher: string) =>
    recordPinnedRuntimeLauncher({ baseDir: input.baseDir, launcher }).pipe(
      Effect.mapError(
        (cause) =>
          new CliUpdateError({
            reason: `Could not record the ${CLI_COMMAND} launcher at ${launcher}.`,
            cause,
          }),
      ),
    );

  // A launcher written through the physical home still belongs to a home named through a link.
  const realVersionsDir = yield* fs
    .realPath(versionsDir)
    .pipe(Effect.orElseSucceed(() => versionsDir));

  if (platform === "win32") {
    // So does a shim written through a junction to this home.
    const ownsTarget = (candidate: string) =>
      launcherOwnsVersionsDir(path, versionsDir, candidate) ||
      launcherOwnsVersionsDir(path, realVersionsDir, candidate)
        ? Effect.succeed(true)
        : fs.realPath(candidate).pipe(
            Effect.map((real) => launcherOwnsVersionsDir(path, realVersionsDir, real)),
            Effect.orElseSucceed(() => false),
          );
    const owned = (shimPath: string) =>
      fs.readFileString(shimPath).pipe(
        Effect.option,
        // Only a shim exactly as written; an edited one is the user's own wrapper.
        Effect.map((current) =>
          Option.isSome(current) ? generatedWindowsShimTarget(current.value) : undefined,
        ),
        Effect.flatMap((quoted) =>
          quoted === undefined ? Effect.succeed(false) : ownsTarget(quoted),
        ),
      );
    const repoint = (shimPath: string) =>
      remember(shimPath).pipe(
        Effect.andThen(
          fs.writeFileString(shimPath, `@echo off\r\n"${input.targetEntryPath}" %*`).pipe(
            Effect.mapError(
              (cause) =>
                new CliUpdateError({
                  reason: `Could not rewrite the ${CLI_COMMAND} launcher at ${shimPath}.`,
                  cause,
                }),
            ),
          ),
        ),
      );
    const repointed: Array<string> = [];
    for (const shimPath of yield* findWindowsShims(input.launchedAs, versionsDir)) {
      if (!(yield* owned(shimPath))) continue;
      yield* repoint(shimPath);
      repointed.push(shimPath);
    }
    yield* repointSiblings(repointed, owned, repoint);
    return Option.fromNullishOr(repointed[0]);
  }

  const repoint = (launcher: string) =>
    remember(launcher).pipe(
      Effect.andThen(
        writePosixLauncher({
          launcher,
          executable: input.targetEntryPath,
          exclusive: false,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new CliUpdateError({
                reason: `Could not repoint the ${CLI_COMMAND} launcher at ${launcher}.`,
                cause,
              }),
          ),
        ),
      ),
    );
  // Keep outer aliases intact. A legacy launcher is the link that points into runtime/versions.
  const legacy = yield* followLauncherSymlinks(input.launchedAs);
  const launchers = yield* findPosixLaunchers({
    launchedAs: legacy?.launcher ?? input.launchedAs,
    versionsDir,
  });
  for (const launcher of launchers) yield* repoint(launcher);
  yield* repointSiblings(
    launchers,
    (launcher) =>
      posixLauncherTarget(launcher).pipe(
        Effect.flatMap((target) =>
          target === undefined
            ? Effect.succeed(false)
            : launcherOwnsVersionsDir(path, versionsDir, target)
              ? Effect.succeed(true)
              : fs.realPath(target).pipe(
                  Effect.map((real) => launcherOwnsVersionsDir(path, realVersionsDir, real)),
                  Effect.orElseSucceed(() => false),
                ),
        ),
      ),
    repoint,
  );
  return Option.fromNullishOr(launchers[0]);
});

/** `ada` and `t3` run the same install, so an update moves both and neither keeps an older version. */
const repointSiblings = Effect.fn("cli.update.repoint_siblings")(function* <E, R>(
  repointed: ReadonlyArray<string>,
  owned: (launcher: string) => Effect.Effect<boolean, never, R>,
  repoint: (launcher: string) => Effect.Effect<void, E, R>,
) {
  const path = yield* Path.Path;
  const seen = new Set(repointed.map((launcher) => path.resolve(launcher)));
  for (const launcher of repointed) {
    for (const sibling of launcherSiblings(path, launcher)) {
      if (seen.has(path.resolve(sibling))) continue;
      seen.add(path.resolve(sibling));
      if (yield* owned(sibling)) yield* repoint(sibling).pipe(Effect.ignore);
    }
  }
});

const launcherSiblings = (path: Path.Path, launcher: string) => {
  const extension = path.extname(launcher);
  const name = path.basename(launcher, extension);
  const names = [CLI_COMMAND, LEGACY_CLI_COMMAND];
  if (!names.includes(name)) return [];
  return names
    .filter((other) => other !== name)
    .map((other) => path.join(path.dirname(launcher), `${other}${extension}`));
};

/** Windows executables see their own path, so locate the installer shims by matching their target. */
const findWindowsShims = Effect.fn("cli.update.find_windows_shims")(function* (
  executablePath: string,
  versionsDir?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const candidates = [
    ...(environment["T3CODE_INSTALL_BIN_DIR"] ? [environment["T3CODE_INSTALL_BIN_DIR"]] : []),
    ...(environment["PATH"] ?? environment["Path"] ?? "").split(";"),
  ]
    .filter((entry) => entry.trim().length > 0)
    .flatMap((directory) =>
      [LEGACY_CLI_COMMAND, CLI_COMMAND].map((name) => ({
        shimPath: path.join(directory, `${name}.cmd`),
        parseTarget: windowsShimTarget,
      })),
    );
  if (versionsDir !== undefined) {
    const shimNames = [LEGACY_CLI_COMMAND, CLI_COMMAND].map((name) => `${name}.cmd`);
    const recorded = yield* fs
      .readFileString(path.join(path.dirname(versionsDir), "launchers"))
      .pipe(Effect.orElseSucceed(() => ""));
    for (const shimPath of recorded.split(/\r?\n/)) {
      if (path.isAbsolute(shimPath) && shimNames.includes(path.basename(shimPath).toLowerCase())) {
        candidates.push({ shimPath, parseTarget: generatedWindowsShimTarget });
      }
    }
  }
  const shims: Array<string> = [];
  const seen = new Set<string>();
  for (const { shimPath, parseTarget } of candidates) {
    const key = path.resolve(shimPath).toLowerCase();
    if (seen.has(key)) continue;
    const contents = yield* fs.readFileString(shimPath).pipe(Effect.option);
    if (Option.isNone(contents)) continue;
    const target = parseTarget(contents.value);
    if (
      target !== undefined &&
      path.resolve(target).toLowerCase() === path.resolve(executablePath).toLowerCase()
    ) {
      seen.add(key);
      shims.push(shimPath);
    }
  }
  return shims;
});

/** The first of {@link findWindowsShims}: the shim a user most likely ran. */
export const findWindowsShim = (executablePath: string, versionsDir?: string) =>
  findWindowsShims(executablePath, versionsDir).pipe(Effect.map((shims) => shims[0]));

const updateFlags = {
  ...projectLocationFlags,
  channel: Flag.Literals("channel", CLI_RELEASE_CHANNELS).pipe(
    Flag.withDescription(
      `Release channel to follow. Defaults to the channel this ${APP_NAME} was published on.`,
    ),
    Flag.optional,
  ),
  allowDowngrade: Flag.Boolean("allow-downgrade").pipe(
    Flag.withDescription("Allow moving to an older version than the one running."),
    Flag.withDefault(false),
  ),
  yes: Flag.Boolean("yes").pipe(
    Flag.withAlias("y"),
    Flag.withDescription(
      "Restart the background service without asking. Required to restart it from a script, where there is no prompt.",
    ),
    Flag.withDefault(false),
  ),
  githubToken: Flag.String("github-token").pipe(
    Flag.withDescription(
      "GitHub token for listing and downloading unlisted preview releases. Defaults to GH_TOKEN or GITHUB_TOKEN.",
    ),
    Flag.optional,
  ),
};

const versionArgument = Argument.String("version").pipe(
  Argument.withDescription(
    "Exact version to install. Defaults to the newest release on the channel.",
  ),
  Argument.optional,
);

export const updateCommand = Command.make("update", {
  ...updateFlags,
  version: versionArgument,
}).pipe(
  Command.withDescription(
    `Download a newer ${APP_NAME} and switch this machine to it, including the background service when one is installed.`,
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const pause = askLiveServer(config, ({ server, headers }) =>
        server.pauseForUpdate({ headers }).pipe(Effect.map((result) => result.pausedRuns)),
      );
      const resume = askLiveServer(config, ({ server, headers }) =>
        server.resumeAfterUpdate({ headers }),
      ).pipe(Effect.asVoid);
      const liveServerContext = yield* Effect.context<
        Effect.Services<typeof pause> | Effect.Services<typeof resume>
      >();
      return yield* runUpdate({
        pauseLiveServerRuns: Effect.provideContext(pause, liveServerContext),
        resumeLiveServerRuns: Effect.provideContext(resume, liveServerContext),
        baseDir: config.baseDir,
        logsDir: config.logsDir,
        databasePath: config.dbPath,
        serverRuntimeStatePath: config.serverRuntimeStatePath,
        channel: Option.getOrUndefined(flags.channel),
        requestedVersion: Option.getOrUndefined(flags.version),
        allowDowngrade: flags.allowDowngrade,
        assumeYes: flags.yes,
        githubToken: Option.getOrUndefined(flags.githubToken),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(CliService.layer(config), ProcessRunner.layer, ManagedPolicy.layer),
        ),
        // Without a cause, the message is the whole story: print it, not a stack.
        Effect.catchIf(
          (error) => error._tag === "CliUpdateError" && error.cause === undefined,
          (error) =>
            Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message })),
        ),
      );
    }),
  ),
);

const UPDATE_PAUSE_TIMEOUT = Duration.seconds(40);

const liveServerClient = Effect.fn("cli.update.live_server_client")(function* (
  config: ServerConfig.ServerConfig["Service"],
) {
  const runtimeState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
  if (Option.isNone(runtimeState)) return undefined;
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const issued = yield* Effect.acquireRelease(
    environmentAuth.issueSession({
      scopes: [AuthEnvironmentMaintainScope],
      label: `${CLI_COMMAND} update`,
      ttl: Duration.minutes(1),
    }),
    (session) =>
      environmentAuth.revokeSession(session.sessionId).pipe(Effect.ignore({ log: true })),
  );
  const client = yield* HttpApiClient.make(EnvironmentHttpApi, {
    baseUrl: runtimeState.value.origin,
  });
  return { server: client.server, headers: { authorization: `Bearer ${issued.token}` } };
});

type LiveServer = NonNullable<Effect.Success<ReturnType<typeof liveServerClient>>>;

/** The live server's answer, or undefined when it is down, too old, or slow. */
const askLiveServer = <A, E>(
  config: ServerConfig.ServerConfig["Service"],
  call: (live: LiveServer) => Effect.Effect<A, E>,
) =>
  liveServerClient(config).pipe(
    Effect.flatMap((live) => (live === undefined ? Effect.undefined : call(live))),
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        EnvironmentAuth.layerRuntime.pipe(Layer.provide(ServerConfig.layer(config))),
        FetchHttpClient.layer,
      ),
    ),
    Effect.timeoutOption(UPDATE_PAUSE_TIMEOUT),
    Effect.map(Option.getOrUndefined),
    Effect.catchCause((cause) =>
      Effect.logDebug("Could not reach the running server about the update", cause).pipe(
        Effect.as(undefined),
      ),
    ),
  );

const findForegroundServer = Effect.fn("cli.update.find_foreground_server")(function* (input: {
  readonly serverRuntimeStatePath: string;
  readonly serviceInstalled: boolean;
}) {
  const state = yield* readPersistedServerRuntimeState(input.serverRuntimeStatePath);
  if (Option.isNone(state) || state.value.serviceManaged || !isProcessAlive(state.value.pid)) {
    return undefined;
  }
  if (input.serviceInstalled && (yield* belongsToBootService(state.value.pid))) return undefined;
  return state.value;
});

const belongsToBootService = Effect.fn("cli.update.belongs_to_boot_service")(function* (
  pid: number,
) {
  const platform = yield* HostProcess.Platform;
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  if (platform === "linux") {
    const cgroup = yield* fs.readFileString(`/proc/${pid}/cgroup`).pipe(Effect.option);
    return Option.isSome(cgroup) && cgroup.value.includes("/t3code.service");
  }
  if (platform === "darwin") {
    const parent = yield* runner
      .run({
        command: "ps",
        args: ["-o", "ppid=", "-p", String(pid)],
        timeout: Duration.seconds(5),
      })
      .pipe(Effect.option);
    const ppid = Option.isSome(parent) && parent.value.code === 0 ? parent.value.stdout.trim() : "";
    if (!/^\d+$/.test(ppid)) return false;
    const command = yield* runner
      .run({ command: "ps", args: ["-o", "command=", "-p", ppid], timeout: Duration.seconds(5) })
      .pipe(
        Effect.map((result) => (result.code === 0 ? result.stdout : "")),
        Effect.orElseSucceed(() => ""),
      );
    return /__service-launcher/.test(command);
  }
  return false;
});

export const runUpdate = Effect.fn("cli.update.run")(function* (input: {
  readonly pauseLiveServerRuns: Effect.Effect<number | undefined>;
  readonly resumeLiveServerRuns: Effect.Effect<void>;
  readonly baseDir: string;
  readonly logsDir: string;
  readonly databasePath: string;
  readonly serverRuntimeStatePath: string;
  readonly channel: CliReleaseChannel | undefined;
  readonly requestedVersion: string | undefined;
  readonly allowDowngrade: boolean;
  readonly assumeYes: boolean;
  readonly githubToken?: string | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;
  const httpClient = yield* HttpClient.HttpClient;
  const service = yield* BootService.BootService;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const mirror = managedUpdateMirror(policy.document);
  const githubToken = resolveGithubToken(input.githubToken, environment);

  const currentVersion = packageJson.version;
  const channel = input.channel ?? cliReleaseChannelOf(currentVersion);
  const refusal = managedUpdateRefusal(
    policy.document,
    input.requestedVersion === undefined ? channel : cliReleaseChannelOf(input.requestedVersion),
  );
  if (refusal !== undefined) {
    return yield* new CliUpdateError({ reason: refusal });
  }
  if (input.requestedVersion !== undefined && !isExactServiceVersion(input.requestedVersion)) {
    return yield* new CliUpdateError({
      reason: `'${input.requestedVersion}' is not an exact ${APP_NAME} version.`,
    });
  }
  const retryCommand = buildAuthenticatedUpdateCommand({
    requestedVersion: input.requestedVersion,
    channel: input.channel,
    allowDowngrade: input.allowDowngrade,
    assumeYes: input.assumeYes,
  });
  const progress = createUpdateProgress();
  progress.status("Checking for updates...");
  const targetVersion = yield* (
    input.requestedVersion !== undefined
      ? Effect.succeed(input.requestedVersion)
      : mirror === undefined
        ? resolveNewestVersion(channel, githubToken, retryCommand)
        : resolveMirrorVersion(mirror, channel)
  ).pipe(Effect.ensuring(Effect.sync(progress.finish)));
  const targetChannel = cliReleaseChannelOf(targetVersion);

  const launchedAs = (yield* HostProcess.IsExecutable) ? yield* resolveLauncherPath : undefined;
  // What the user just ran runs this program, so it is the fallback before the new runtime exists.
  const command =
    (yield* ownedCommandOnPath({ baseDir: input.baseDir })) ??
    (launchedAs === undefined ? LEGACY_CLI_COMMAND : shellCommandPath(launchedAs, platform));

  const currentChannel = cliReleaseChannelOf(currentVersion);
  if (targetChannel === "preview" && currentChannel !== "preview") {
    yield* Console.log(
      [
        `t3@${targetVersion} is a preview build.`,
        "  Preview builds are cut by maintainers from unreleased branches to exercise the release",
        "  pipeline. They can be broken, receive no fixes, and are never offered as updates; you",
        `  will have to switch back to ${currentChannel} yourself with \`${command} update --channel ${currentChannel} --allow-downgrade\`${inShell(command)}.`,
      ].join("\n"),
    );
    if (!(process.stdin.isTTY && process.stdout.isTTY)) {
      return yield* new CliUpdateError({
        reason:
          "Refusing to install a preview build without confirmation. Run this from a terminal to confirm, or pass --channel preview from an interactive shell.",
      });
    }
    const confirmed = yield* Prompt.run(
      Prompt.Confirm({ message: "Install the preview build anyway?", initial: false }),
    ).pipe(Effect.catchTags({ QuitError: () => Effect.succeed(false) }));
    if (!confirmed) {
      yield* Console.log("Left as is.");
      return;
    }
  }

  const status = yield* service.status;
  // Service names are per user, so another home's unit belongs to a different install.
  const servesThisHome = status.installedBaseDir !== undefined && status.otherBaseDir === undefined;
  const serviceInstalled = status.supported && status.installed && servesThisHome;
  const foreground = yield* findForegroundServer({
    serverRuntimeStatePath: input.serverRuntimeStatePath,
    serviceInstalled,
  });
  const serviceVersion = serviceInstalled ? status.installedVersion : undefined;
  const executableCurrent = targetVersion === currentVersion;
  const restartPending = status.problems?.includes("restart-pending") === true;
  const serviceCurrent =
    !serviceInstalled ||
    (serviceVersion === targetVersion &&
      (executableCurrent ? status.current : (status.problems ?? []).length === 0));
  const newestInstalled =
    serviceVersion !== undefined && compareExactServiceVersions(serviceVersion, currentVersion) > 0
      ? serviceVersion
      : currentVersion;

  if (executableCurrent && serviceCurrent) {
    yield* Console.log(
      serviceVersion !== undefined
        ? `${APP_NAME} and its background service are already on ${targetVersion} (${targetChannel}).`
        : `${APP_NAME} is already on ${targetVersion} (${targetChannel}).`,
    );
    return;
  }
  if (!input.allowDowngrade && compareExactServiceVersions(targetVersion, newestInstalled) < 0) {
    return yield* new CliUpdateError({
      reason: `t3@${targetVersion} is older than the installed ${newestInstalled}. Pass --allow-downgrade to install it anyway.`,
    });
  }

  const alreadyOnDisk = yield* fs
    .readFileString(pinnedRuntimePaths(path, input.baseDir, targetVersion, platform).sentinelPath)
    .pipe(
      Effect.map((sentinel) => sentinel.trim() === targetVersion),
      Effect.orElseSucceed(() => false),
    );

  progress.heading(
    executableCurrent && restartPending
      ? `The background service is still running the version before ${targetVersion} (${targetChannel}).`
      : executableCurrent
        ? `Updating the background service ${serviceVersion ?? "(unknown version)"} -> ${targetVersion} (${targetChannel}).`
        : alreadyOnDisk
          ? `Switching ${APP_NAME}`
          : `Updating ${APP_NAME}`,
    executableCurrent
      ? ""
      : `${currentVersion} → ${targetVersion}${targetChannel === "stable" ? "" : ` (${targetChannel})`}`,
  );
  let restartService = false;
  if (serviceInstalled && !serviceCurrent) {
    yield* Console.log(
      `  A background service is installed for this ${APP_NAME} home. Restarting it interrupts anything running in it: agent turns, terminals, remote clients.`,
    );
    if (input.assumeYes) {
      restartService = true;
    } else if (process.stdin.isTTY && process.stdout.isTTY) {
      restartService = yield* Prompt.run(
        Prompt.Confirm({
          message: "Restart the background service once the download is verified?",
          initial: true,
        }),
      ).pipe(Effect.catchTags({ QuitError: () => Effect.succeed(false) }));
    } else {
      yield* Console.log(
        `  Not a terminal, so the service keeps running its current version. Rerun with --yes to restart it now, or run \`${command} service restart\`${inShell(command)} later.`,
      );
    }
  }

  const releaseBaseUrl =
    mirror?.feedUrl ?? (environment[CLI_RELEASE_BASE_URL_ENV]?.trim() || undefined);
  const runtime = yield* ensurePinnedRuntimeInstalled({
    onProgress: progress.report,
    baseDir: input.baseDir,
    version: targetVersion,
    fs,
    path,
    runner,
    httpClient,
    platform,
    arch,
    releaseBaseUrl,
    githubToken: releaseBaseUrl === undefined ? githubToken : undefined,
    requirePublishedRelease: mirror !== undefined,
    validate: (runtime) =>
      runStagedServicePreflight({
        runner,
        runtime,
        targetVersion,
        databasePath: input.databasePath,
      }).pipe(
        Effect.catchTags({
          PinnedRuntimeInstallError: (error) =>
            Effect.fail(
              error.exitCode === undefined
                ? error
                : new PinnedRuntimePreflightBlockedError({
                    version: targetVersion,
                    reason: `t3@${targetVersion} could not confirm it supports this database (its check exited with code ${error.exitCode}), so ${APP_NAME} did not switch to it.`,
                  }),
            ),
        }),
      ),
  }).pipe(
    Effect.ensuring(Effect.sync(progress.finish)),
    Effect.catchTags({
      PinnedRuntimePreflightBlockedError: (error) =>
        Effect.fail(new CliUpdateError({ reason: error.reason })),
    }),
    Effect.catchIf(
      (error): error is PinnedRuntimeInstallError =>
        isPinnedRuntimeInstallError(error) &&
        releaseBaseUrl === undefined &&
        githubToken !== undefined &&
        error.downloadHost === "api.github.com" &&
        (error.httpStatus === 401 || error.httpStatus === 403),
      (error) =>
        Effect.fail(
          new CliUpdateError({
            reason: `GitHub rejected the provided token while downloading ${APP_NAME}. Check \`--github-token\` (or GH_TOKEN / GITHUB_TOKEN).`,
            cause: error,
          }),
        ),
    ),
    Effect.catchIf(isUnpublishedRelease, () => {
      if (mirror !== undefined) {
        return Effect.fail(
          new CliUpdateError({
            reason: `${mirror.organization}'s update mirror has no t3@${targetVersion} for this machine.`,
          }),
        );
      }
      if (githubToken === undefined) {
        return Effect.fail(
          new CliUpdateError({
            reason: `No release archive was found for t3@${targetVersion}. If it's behind auth, run \`${retryCommand}\`.`,
          }),
        );
      }
      return Effect.fail(
        new CliUpdateError({
          reason: `No release archive was found for t3@${targetVersion}. Make sure the release exists and your GitHub token has access to ${CLI_RELEASE_REPOSITORY}.`,
        }),
      );
    }),
  );

  yield* repointLauncher({
    launchedAs,
    baseDir: input.baseDir,
    targetEntryPath: runtime.entryPath,
  });

  // Use today's service manager for the target version. Inside the service it hands off to
  // the target CLI, so stopping this process cannot interrupt the switch.
  let servicePlan: BootService.BootServicePlan | undefined;
  if (serviceInstalled && !serviceCurrent) {
    // From inside the service, pausing would interrupt the turn running this update.
    let pausedRuns: number | undefined;
    if (restartService && foreground === undefined && !environment[SERVICE_UNIT_ENV]) {
      pausedRuns = yield* input.pauseLiveServerRuns;
      if (pausedRuns !== undefined && pausedRuns > 0) {
        yield* Console.log(
          pausedRuns === 1
            ? "  Paused 1 running turn; it resumes after the restart."
            : `  Paused ${pausedRuns} running turns; they resume after the restart.`,
        );
      }
    }
    yield* Console.log(
      restartService
        ? "Restarting the background service..."
        : "Updating the background service...",
    );
    servicePlan = yield* BootService.BootService.pipe(
      Effect.flatMap((target) =>
        target.install({ allowDowngrade: input.allowDowngrade, start: restartService }),
      ),
      Effect.tapCause(() => (pausedRuns === undefined ? Effect.void : input.resumeLiveServerRuns)),
      Effect.provide(
        BootService.layer({
          baseDir: input.baseDir,
          logsDir: input.logsDir,
          cliVersion: targetVersion,
        }),
      ),
      Effect.mapError(
        (error) =>
          new CliUpdateError({
            reason: `t3@${targetVersion} is installed but the background service could not be ${restartService ? "updated" : "pointed at it"}: ${error.message}`,
            cause: error,
          }),
      ),
    );
  }

  // A handed-off service install rewrites the unit later, while the old launcher may be stopped.
  if (servicePlan?.handedOff !== true) {
    // A stopped service's unit still names the launcher runtime it will start.
    const unit = yield* fs
      .readFile(status.unitPath)
      .pipe(Effect.map(decodeServiceUnit), Effect.option);
    yield* prunePinnedRuntimes({
      baseDir: input.baseDir,
      keep: [currentVersion, targetVersion],
      references: Option.toArray(Option.flatMapNullishOr(unit, BootService.bootServiceProgramOf)),
    });
  }

  const commandOnPath = yield* ownedCommandOnPath({
    baseDir: input.baseDir,
    runs: runtime.entryPath,
  });
  const installedCommand = commandOnPath ?? shellCommandPath(runtime.entryPath, platform);
  progress.success(`Installed ${APP_NAME} ${targetVersion}`);
  yield* Console.log(
    commandOnPath === undefined
      ? `  Run ${installedCommand}${inShell(installedCommand)}\n`
      : `  Run ${installedCommand} to get started.\n`,
  );
  if (servicePlan?.handedOff === true) {
    yield* Console.log(
      `  Background service switching to ${targetVersion} outside this session, since this session runs inside it and disconnects when it restarts. Result: ${servicePlan.logPath}`,
    );
  } else if (servicePlan !== undefined && restartService) {
    yield* Console.log(`  Background service restarted on ${targetVersion}`);
  } else if (serviceInstalled && serviceCurrent) {
    yield* Console.log(`  Background service already on ${targetVersion}`);
  } else if (serviceInstalled) {
    // A pending restart means the service already points at serviceVersion but runs an older one.
    const running =
      serviceVersion === undefined
        ? "an unknown version"
        : restartPending
          ? `the version before ${serviceVersion}`
          : serviceVersion;
    yield* Console.log(
      `  Background service still running ${running}. Run \`${installedCommand} service restart\`${inShell(installedCommand)} when you are ready to switch it to ${targetVersion}.`,
    );
  } else if (status.installed && status.installedBaseDir === undefined) {
    yield* Console.log(
      `  A background service definition was found, but its ${APP_NAME} home could not be determined, so it was left unchanged. Check ${status.unitPath}.`,
    );
  } else if (status.installed && !servesThisHome) {
    yield* Console.log(
      `  The background service serves ${status.installedBaseDir ?? `another ${APP_NAME} home`} and was left unchanged.`,
    );
  }
  if (foreground !== undefined) {
    yield* Console.log(
      `  A server started by hand is still running at ${foreground.origin} (pid ${foreground.pid}). Stop it and start it again to pick up ${targetVersion}.`,
    );
  }
});
