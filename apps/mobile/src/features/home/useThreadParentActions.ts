import { createAgentParentStore } from "@t3tools/client-runtime/state/agentBoard";
import {
  applyAgentParentOverrides,
  type AgentParentOverride,
} from "@t3tools/client-runtime/state/agents";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as Cause from "effect/Cause";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../lib/useStableCallback";
import { useAtomCommand } from "../../state/use-atom-command";
import { readThreadShells, subscribeThreadShells } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { parentRejection } from "./agent-parenting";
import * as Dialog from "../../components/ui/Dialog";

/**
 * Set, change, or clear a chat's parent. The board shows the move at once and
 * falls back to the server's link if the command fails, so a rejected move
 * never leaves a half-linked card behind.
 */
export function useThreadParentActions(threads: readonly EnvironmentThreadShell[]) {
  const updateThreadMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [store] = useState(createAgentParentStore);
  const pending = useSyncExternalStore(store.subscribe, store.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops optimistic links from the store once complete streamed server shells show them, including chats the tag filter hides
  useEffect(() => {
    if (pending.size === 0) return;
    const acknowledge = () => store.acknowledge(readThreadShells(), pending);
    acknowledge();
    return subscribeThreadShells(acknowledge);
  }, [store, pending]);
  const readThreadGraph = useStableCallback(() =>
    applyAgentParentOverrides(readThreadShells(), store.getSnapshot()),
  );

  const setParent = useStableCallback(
    async (child: EnvironmentThreadShell, parent: EnvironmentThreadShell | null) => {
      const rejection = parent && parentRejection(child, parent, readThreadGraph());
      if (rejection) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Dialog.alert("Can't move chat", rejection);
        return false;
      }
      const moved = store.move(child, parent, updateThreadMetadata);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const result = await moved;
      if (result._tag === "Success") return true;
      const error = Cause.squash(result.cause);
      Dialog.alert(
        parent ? `Couldn't move under ${parent.title}` : "Couldn't remove from parent",
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "The chat was left where it was.",
      );
      return false;
    },
  );

  const displayed = useMemo(() => applyAgentParentOverrides(threads, pending), [threads, pending]);
  const parentOverrides: ReadonlyMap<string, AgentParentOverride> = pending;
  return { threads: displayed, setParent, readThreadGraph, parentOverrides };
}
