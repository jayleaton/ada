import { BackgroundActivity } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AppState } from "react-native";

import { whenLaunchQuietOnScreen } from "../lib/launchSettled";
import * as MobileStorage from "../persistence/mobile-storage";

/** This install's client id, shared by activity leases and focus requests. */
export const mobileClientId = Effect.gen(function* () {
  const storage = yield* MobileStorage.MobileStorage;
  return yield* storage.loadOrCreateAgentAwarenessDeviceId.pipe(
    Effect.map((deviceId) => `mobile-${deviceId}`),
    Effect.orElseSucceed(() => "ephemeral-mobile-client"),
  );
});

export const appState: BackgroundActivity.AppStateSource = {
  current: () => AppState.currentState,
  onChange: (listener) => {
    const subscription = AppState.addEventListener("change", listener);
    return () => subscription.remove();
  },
};

const activity = BackgroundActivity.makeBackgroundActivity({
  clientKind: "mobile",
  reportConnectionTrouble: true,
  clientId: mobileClientId,
  appState,
});

export const layerObserver = activity.layerObserver;
// Its first report goes to every machine at once. It asks hosts to keep work going for an app on
// screen, so one that is left before that has nothing to report.
export const layerReporter = Layer.effectDiscard(
  Effect.promise(whenLaunchQuietOnScreen).pipe(
    Effect.andThen(Layer.build(activity.layerReporter)),
    Effect.forkScoped,
  ),
);
