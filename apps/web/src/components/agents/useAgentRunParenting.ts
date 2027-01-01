import { useEffect, useSyncExternalStore } from "react";
import { createAgentParentStore } from "@t3tools/client-runtime/state/agentBoard";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  readThreadShells,
  subscribeThreadShells,
  useQuietThreadShells,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { applyAgentParentOverrides } from "./agents.logic";

// One store for the app, so the board and every drag surface show the same pending link.
const parentStore = createAgentParentStore();

/**
 * Visible quiet thread shells with pending parent changes applied (see
 * applyAgentParentOverrides). Display arrangement holds through streaming ticks.
 */
export function useAgentThreadShells(): readonly EnvironmentThreadShell[] {
  const shells = useQuietThreadShells();
  const overrides = useSyncExternalStore(parentStore.subscribe, parentStore.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acknowledges shared optimistic links once complete streamed server shells confirm them, including chats the tag filter hides
  useEffect(() => {
    if (overrides.size === 0) return;
    const acknowledge = () => parentStore.acknowledge(readThreadShells(), overrides);
    acknowledge();
    return subscribeThreadShells(acknowledge);
  }, [overrides]);
  return applyAgentParentOverrides(shells, overrides);
}

/** Complete live shells with pending parent changes, for action-time rules that reach hidden chats. */
export function readAgentThreadShells(): readonly EnvironmentThreadShell[] {
  return applyAgentParentOverrides(readThreadShells(), parentStore.getSnapshot());
}

/**
 * Nests `child` under `parent`, re-parents it, or with `null` removes it from
 * its parent. The board shows the change at once; a rejected or failed command
 * rolls it back to the server's link and says why.
 */
export function useSetAgentRunParent() {
  const updateThreadMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  return async (child: EnvironmentThreadShell, parent: EnvironmentThreadShell | null) => {
    const result = await parentStore.move(child, parent, updateThreadMetadata);
    if (result._tag === "Success") return true;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        title: parent ? `Couldn't move under ${parent.title}` : "Couldn't remove from parent",
        description: error instanceof Error ? error.message : "Try again.",
        type: "error",
      }),
    );
    return false;
  };
}
