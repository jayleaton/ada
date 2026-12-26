/** Keep bundler externals and staged runtime dependency roots aligned. */
// Filesystem-loaded externals need dependencies outside the bundle.
const CLI_RUNTIME_EXTERNAL_PREFIXES = [
  // Cursor ships computed Webpack imports and platform helper packages.
  "@cursor/sdk",
  // Playwright reads package.json and browsers.json beside its runtime modules.
  "playwright-core",
  "node-pty",
  "ffi-rs",
  "@yuuang/",
  "@ff-labs/",
  "transcribe-cpp",
  "@transcribe-cpp/",
  "koffi",
  "@koromix/",
  // The dictation cleanup worker requires it from disk and it loads per-platform binaries.
  "onnxruntime-node",
  "onnxruntime-common",
  // The local speech worker imports it from disk to encode MP3 off the server's thread.
  "@breezystack/lamejs",
  // Speech Rule Engine reads its rule files from beside its module, and requires these.
  "speech-rule-engine",
  "@xmldom/xmldom",
  "commander",
  "wicked-good-xpath",
  "@napi-rs/keyring",
  "node-gyp-build",
  "node-addon-api",
  "bufferutil",
  "utf-8-validate",
] as const;

// Match Cursor dependency boundaries so zod does not externalize zod-to-json-schema.
const CURSOR_RUNTIME_DEPENDENCIES = [
  "@bufbuild/protobuf",
  "@connectrpc/connect",
  "@connectrpc/connect-node",
  "@connectrpc/connect-web",
  "@statsig/js-client",
  "@statsig/client-core",
  "zod",
  "undici",
  "@fastify/busboy",
] as const;

export function isRuntimeExternalCliDependency(id: string): boolean {
  return (
    CLI_RUNTIME_EXTERNAL_PREFIXES.some((prefix) => id.startsWith(prefix)) ||
    CURSOR_RUNTIME_DEPENDENCIES.some((name) => id === name || id.startsWith(`${name}/`))
  );
}

/**
 * Disk-backed packages that bundled server code also imports, at its own version. The T3
 * Agents tool catalog needs zod 4 while Cursor's SDK needs zod 3: the bundle inlines the
 * catalog's copy, and the sidecar still ships Cursor's for the external SDK to require from
 * disk. An external package never resolves through the bundle, so the two cannot meet.
 */
const SERVER_INLINED_PACKAGES = ["zod"] as const;

/**
 * This has to be wired to the bundler's `neverBundle`, not just to
 * `alwaysBundle`. `alwaysBundle` only forces packages IN — returning false from
 * it means "no opinion", and the default then applies: a declared dependency
 * stays external, but a transitive one gets bundled.
 */
export function isExternalCliDependency(id: string): boolean {
  return (
    isRuntimeExternalCliDependency(id) &&
    !SERVER_INLINED_PACKAGES.some((name) => id === name || id.startsWith(`${name}/`))
  );
}

export function shouldBundleCliDependency(id: string): boolean {
  if (id.startsWith("node:")) return false;
  return !isExternalCliDependency(id);
}

export function selectCliRuntimeExternalDependencies(
  dependencies: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dependencies).filter(([name]) => isRuntimeExternalCliDependency(name)),
  );
}

/** moduleCount distinguishes a clean bundle from a scan that saw no modules. */
export function findInlinedExternalPackages(modulePaths: Iterable<string>): {
  readonly moduleCount: number;
  readonly inlined: ReadonlyArray<string>;
  readonly inlinedPackages: ReadonlyArray<string>;
} {
  const packagePattern = /node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//g;

  let moduleCount = 0;
  const inlined = new Set<string>();
  const inlinedPackages = new Set<string>();
  for (const modulePath of modulePaths) {
    moduleCount += 1;
    for (const candidate of modulePath.matchAll(packagePattern)) {
      const name = candidate[1];
      if (name === undefined || name === ".pnpm" || inlinedPackages.has(name)) continue;
      inlinedPackages.add(name);
      if (isExternalCliDependency(name)) inlined.add(name);
    }
  }

  return {
    moduleCount,
    inlined: [...inlined].sort(),
    inlinedPackages: [...inlinedPackages].sort(),
  };
}
