import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  replaceCatalogValue,
} from "@t3tools/client-runtime/platform";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
}));

vi.mock("expo-secure-store", () => ({
  deleteItemAsync: vi.fn(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

import * as SecureStore from "expo-secure-store";

import { CONNECTION_CATALOG_KEY, readSecureItem, startLaunchReads } from "../lib/launchReads";
import { LEGACY_CONNECTIONS_KEY, make } from "./catalog-store";
import * as MobileSecureStorage from "../persistence/mobile-secure-storage";

function makeStorage(initial: Readonly<Record<string, string>>) {
  const values = new Map(Object.entries(initial));
  const deleted: Array<string> = [];
  const storage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: (key) => Effect.sync(() => values.get(key) ?? null),
    setItem: (key, value) =>
      Effect.sync(() => {
        values.set(key, value);
      }),
    removeItem: (key) =>
      Effect.sync(() => {
        deleted.push(key);
        values.delete(key);
      }),
  });
  return { deleted, storage, values };
}

describe("launch reads", () => {
  const read = vi.mocked(SecureStore.getItemAsync);

  it("answer the first read of a key, and none after it", async () => {
    read.mockResolvedValue("at launch");
    startLaunchReads();
    read.mockResolvedValue("saved since");

    expect(await readSecureItem(CONNECTION_CATALOG_KEY)).toBe("at launch");
    expect(await readSecureItem(CONNECTION_CATALOG_KEY)).toBe("saved since");
  });

  it("do not count while the device is locked", async () => {
    for (const locked of [() => Promise.reject(new Error("locked")), () => Promise.resolve(null)]) {
      read.mockImplementation(locked);
      startLaunchReads();
      read.mockResolvedValue("unlocked");
      expect(await readSecureItem(CONNECTION_CATALOG_KEY)).toBe("unlocked");
    }
  });
});

describe("mobile connection catalog storage", () => {
  it.effect(
    "restores a direct tailnet connection after cold start and forgets it after removal",
    () =>
      Effect.gen(function* () {
        const memory = makeStorage({});
        const open = () =>
          make().pipe(
            Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
          );
        const environmentId = EnvironmentId.make("owner-mac");
        const target = new BearerConnectionTarget({
          environmentId,
          label: "Mac",
          connectionId: "direct-mac",
        });
        const profile = new BearerConnectionProfile({
          connectionId: target.connectionId,
          environmentId,
          label: "Mac",
          httpBaseUrl: "https://mac.tailnet.ts.net",
          wsBaseUrl: "wss://mac.tailnet.ts.net",
        });
        const credential = new BearerConnectionCredential({ token: "server-issued-session" });
        const firstLaunch = yield* open();
        yield* firstLaunch.update((document) =>
          registerConnectionInCatalog(
            document,
            new BearerConnectionRegistration({ target, profile, credential }),
          ),
        );
        const coldStart = yield* open();
        const restored = yield* coldStart.read;
        expect(restored.targets).toEqual([target]);
        expect(restored.profiles).toEqual([profile]);
        expect(restored.credentials).toEqual([{ connectionId: target.connectionId, credential }]);
        yield* coldStart.update((document) =>
          removeConnectionFromCatalog(document, target.environmentId),
        );
        const afterRemoval = yield* (yield* open()).read;
        expect(afterRemoval.targets).toEqual([]);
        expect(afterRemoval.credentials).toEqual([]);
      }),
  );

  it.effect("falls back to valid legacy data when the current catalog is corrupt", () =>
    Effect.gen(function* () {
      const memory = makeStorage({
        [CONNECTION_CATALOG_KEY]: "{not-json",
        [LEGACY_CONNECTIONS_KEY]: JSON.stringify({
          connections: [
            {
              environmentId: "legacy-environment",
              environmentLabel: "Legacy",
              pairingUrl: "https://legacy.example.test/pair",
              displayUrl: "https://legacy.example.test",
              httpBaseUrl: "https://legacy.example.test",
              wsBaseUrl: "wss://legacy.example.test",
              bearerToken: "legacy-token",
              authenticationMethod: "bearer",
            },
            {
              environmentId: "connect-environment",
              environmentLabel: "Cloud Mac",
              pairingUrl: "https://relay.example.test",
              displayUrl: "https://relay.example.test",
              httpBaseUrl: "https://relay.example.test",
              wsBaseUrl: "wss://relay.example.test",
              bearerToken: null,
              authenticationMethod: "dpop",
              dpopAccessToken: "relay-minted-token",
              relayManaged: true,
            },
          ],
        }),
      });
      const catalog = yield* make().pipe(
        Effect.provideService(MobileSecureStorage.MobileSecureStorage, memory.storage),
      );

      const migrated = yield* catalog.read;
      expect(migrated.targets.map((target) => target.environmentId)).toEqual([
        "legacy-environment",
      ]);
      expect(migrated.connectOnlyEnvironments).toEqual([
        { environmentId: "connect-environment", label: "Cloud Mac" },
      ]);
      expect(memory.values.get(CONNECTION_CATALOG_KEY)).not.toContain("relay-minted-token");
      expect(memory.deleted).toEqual([CONNECTION_CATALOG_KEY, LEGACY_CONNECTIONS_KEY]);

      yield* catalog.update((document) => document);
      expect(memory.values.has(CONNECTION_CATALOG_KEY)).toBe(true);
      expect(memory.values.has(LEGACY_CONNECTIONS_KEY)).toBe(false);
    }),
  );

  const machines = ["a", "b", "c"].map((name) => EnvironmentId.make(`environment-${name}`));

  /** A store with three direct machines, whose saves each wait for `beforeSave`. */
  const openStore = Effect.fn(function* (
    beforeSave: () => Effect.Effect<void, MobileSecureStorage.MobileSecureStorageError>,
  ) {
    const memory = makeStorage({});
    const saves: Array<string> = [];
    const listeners = new Set<(state: string) => void>();
    let current = "active";
    const appState = {
      current: () => current,
      onChange: (listener: (state: string) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
    const scope = yield* Scope.make();
    const catalog = yield* make(appState).pipe(
      Effect.provideService(MobileSecureStorage.MobileSecureStorage, {
        ...memory.storage,
        setItem: (key, value) =>
          Effect.suspend(beforeSave).pipe(
            Effect.andThen(memory.storage.setItem(key, value)),
            Effect.tap(() => Effect.sync(() => saves.push(value))),
          ),
      }),
      Scope.provide(scope),
    );
    yield* catalog.update((document) => ({
      ...document,
      targets: machines.map(
        (environmentId) =>
          new BearerConnectionTarget({
            environmentId,
            label: environmentId,
            connectionId: environmentId,
          }),
      ),
    }));
    saves.length = 0;
    return {
      catalog,
      saves,
      listeners,
      close: Scope.close(scope, Exit.void),
      moveApp: (state: string) => {
        current = state;
        for (const listener of listeners) listener(state);
      },
      renew: (environmentId: EnvironmentId) =>
        catalog.updateSoon((document) =>
          document.targets.some((target) => target.environmentId === environmentId)
            ? {
                ...document,
                credentials: replaceCatalogValue(
                  document.credentials,
                  (value) => value.connectionId,
                  {
                    connectionId: environmentId,
                    credential: new BearerConnectionCredential({
                      token: `renewed-${environmentId}`,
                    }),
                  },
                ),
              }
            : document,
        ),
    };
  });

  it.effect("saves credentials renewed together once, without holding up their readers", () =>
    Effect.gen(function* () {
      const store = yield* openStore(() => Effect.void);
      for (const environmentId of machines) yield* store.renew(environmentId);
      expect((yield* store.catalog.read).credentials).toHaveLength(3);
      expect(store.saves).toHaveLength(0);
      yield* TestClock.adjust("1 second");
      expect(store.saves).toHaveLength(1);
      for (const environmentId of machines) {
        expect(store.saves[0]).toContain(`renewed-${environmentId}`);
      }

      // The system can end a closed app, and the clock stands still in one on Android.
      yield* store.renew(machines[0]!).pipe(Effect.andThen(Effect.yieldNow));
      store.moveApp("background");
      yield* TestClock.adjust(0);
      expect(store.saves).toHaveLength(2);
      yield* store.close;
      expect(store.saves).toHaveLength(2);
    }),
  );

  it.effect("batches what changes during a save into the next one", () =>
    Effect.gen(function* () {
      let slow = false;
      const store = yield* openStore(() => (slow ? Effect.sleep("200 millis") : Effect.void));
      slow = true;
      yield* store.renew(machines[0]!);
      yield* TestClock.adjust("1100 millis");
      yield* store.renew(machines[1]!);
      yield* TestClock.adjust("600 millis");
      yield* store.renew(machines[2]!);
      expect(store.saves).toHaveLength(1);
      yield* TestClock.adjust("10 seconds");
      expect(store.saves).toHaveLength(2);
      expect(store.saves[1]).toContain("renewed-environment-c");
      yield* store.close;
    }),
  );

  it.effect("saves what is left when the store closes", () =>
    Effect.gen(function* () {
      const store = yield* openStore(() => Effect.void);
      yield* store.renew(machines[0]!);
      yield* store.close;
      expect(store.saves).toHaveLength(1);
      expect(store.saves[0]).toContain("renewed-environment-a");
    }),
  );

  it.effect("a delayed save never brings back a machine that was removed meanwhile", () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      let slow = false;
      const store = yield* openStore(() =>
        slow
          ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))
          : Effect.void,
      );
      yield* store.renew(machines[0]!);
      slow = true;
      yield* TestClock.adjust("1 second");
      yield* Deferred.await(started);

      // The removal waits for the save under way, and then saves after it.
      const removal = yield* store.catalog
        .update((document) =>
          machines.reduce(
            (next, environmentId) => removeConnectionFromCatalog(next, environmentId),
            document,
          ),
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(release, undefined);
      yield* Effect.yieldNow;
      // An exchange that began before the removal ends after it.
      yield* store.renew(machines[1]!);
      expect(removal.pollUnsafe()).toEqual(Exit.void);
      yield* TestClock.adjust("1 minute");
      yield* store.close;
      expect(store.saves).toHaveLength(2);
      expect(store.saves.at(-1)).not.toContain("renewed-");
      expect((yield* store.catalog.read).credentials).toEqual([]);
    }),
  );

  it.effect("tries a failed save again when the app moves or a timer ends", () =>
    Effect.gen(function* () {
      let locked = false;
      const store = yield* openStore(() =>
        locked
          ? Effect.fail(
              new MobileSecureStorage.MobileSecureStorageError({
                operation: "write",
                key: CONNECTION_CATALOG_KEY,
                cause: "locked",
              }),
            )
          : Effect.void,
      );
      locked = true;
      yield* store.renew(machines[0]!);
      yield* TestClock.adjust("1 second");
      expect(store.saves).toHaveLength(0);
      expect((yield* store.catalog.read).credentials).toHaveLength(1);

      // Coming back unlocks the Keychain.
      locked = false;
      store.moveApp("active");
      yield* TestClock.adjust(0);
      expect(store.saves).toHaveLength(1);
      expect(store.saves[0]).toContain("renewed-environment-a");
      expect(store.listeners.size).toBe(0);

      // Without a move of the app, or another change, a timer saves it.
      locked = true;
      yield* store.renew(machines[1]!);
      yield* TestClock.adjust("20 seconds");
      expect(store.saves).toHaveLength(1);
      locked = false;
      yield* TestClock.adjust("1 minute");
      expect(store.saves).toHaveLength(2);
      expect(store.saves[1]).toContain("renewed-environment-b");

      // A saved catalog is not saved again.
      store.moveApp("background");
      yield* TestClock.adjust("10 minutes");
      yield* store.close;
      expect(store.saves).toHaveLength(2);
    }),
  );
});
