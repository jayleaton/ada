import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";

import type { AppStateSource } from "../rpc/backgroundActivity.ts";

export type ConnectionWakeup =
  | "application-active"
  | "application-active-probe"
  | "application-active-long"
  | "application-focused"
  | "network-changed";

function isApplicationActiveWakeup(reason: ConnectionWakeup): boolean {
  return (
    reason === "application-active" ||
    reason === "application-active-probe" ||
    reason === "application-active-long"
  );
}

export function resetsRetryBackoff(reason: ConnectionWakeup): boolean {
  return isApplicationActiveWakeup(reason) || reason === "network-changed";
}

// A resume from suspension leaves freshness to the supervisor's probe: a socket that answers it has
// delivered every earlier update, and a socket that fails it is replaced, which resubscribes.
export function shouldResubscribeAfterWakeup(reason: ConnectionWakeup): boolean {
  return reason === "application-active";
}

// Focus fires on every window switch; any wakeup would arm a running probe's silent-socket check.
export function reachesConnectionSupervisor(reason: ConnectionWakeup): boolean {
  return reason !== "application-focused";
}

export class ConnectionWakeups extends Context.Service<
  ConnectionWakeups,
  {
    readonly changes: Stream.Stream<ConnectionWakeup>;
    /** Absent on web and desktop, which count as open for as long as they run. */
    readonly appState?: AppStateSource;
    /** Whether the user is looking at the app now; retries stay frequent while they are. */
    readonly isForeground?: Effect.Effect<boolean>;
    readonly applicationState?: Effect.Effect<"active" | "inactive" | "background" | "unknown">;
  }
>()("@t3tools/client-runtime/connection/wakeups/ConnectionWakeups") {}

/** Ends once the app is in the background, at once if it is there already. Never on web and desktop. */
export const awaitAppClosed = (appState: AppStateSource | undefined): Effect.Effect<void> =>
  appState === undefined
    ? Effect.never
    : Effect.callback<void>((resume) => {
        const check = (current: string | null | undefined) => {
          if (current !== "background") return;
          stop();
          resume(Effect.void);
        };
        const stop = appState.onChange(check);
        check(appState.current());
        return Effect.sync(stop);
      });

const make = (service: ConnectionWakeups["Service"]) => ConnectionWakeups.of(service);

export const layer = (service: ConnectionWakeups["Service"]) =>
  Layer.succeed(ConnectionWakeups, make(service));
