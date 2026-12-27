import { useEffect, useState } from "react";
import type { AgentPreset } from "@t3tools/shared/agentPresets";
import { onIdle } from "../../lib/onIdle";

const loadPresets = () => import("./agentPresetBundle").then((bundle) => bundle.agentPresets);

/**
 * The built-in presets; null until they load. The bundle holds every preset's text and JSZip, and
 * only the Updates count needs it unasked, so it waits until the page is idle.
 */
export function useBuiltInAgentPresets() {
  const [presets, setPresets] = useState<ReadonlyArray<AgentPreset> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the lazily split preset bundle once.
  useEffect(() => {
    let live = true;
    const cancel = onIdle(() => {
      loadPresets().then(
        (loaded) => {
          if (live) setPresets(loaded);
        },
        () => {},
      );
    });
    return () => {
      live = false;
      cancel();
    };
  }, []);
  return presets;
}
