import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  createThreadJumpHints,
  threadJumpHintLabels,
} from "@t3tools/client-runtime/thread-jump-hints";
import { THREAD_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts/keybindings";
import { useSyncExternalStore } from "react";

import type { PendingNewTask } from "../../state/pending-new-tasks-model";
import type { ThreadListRowItem } from "../threads/threadList";
import {
  useHardwareKeyboardCommand,
  type HardwareKeyboardCommand,
} from "./hardwareKeyboardCommands";

const NO_JUMP_COMMANDS: readonly HardwareKeyboardCommand[] = [];

type ThreadShortcutListItem =
  | ThreadListRowItem
  | { readonly type: "list-show-more" }
  | { readonly type: "agent-thread"; readonly thread: EnvironmentThreadShell };

type ThreadJumpListItem = Extract<
  ThreadShortcutListItem,
  { type: "list-thread" | "list-pending" | "agent-thread" }
>;

export const threadJumpHints = createThreadJumpHints();

export function threadJumpIndex(command: HardwareKeyboardCommand) {
  return THREAD_JUMP_KEYBINDING_COMMANDS.findIndex((candidate) => candidate === command);
}

const jumpItemKey = (item: ThreadJumpListItem) =>
  item.type === "agent-thread" ? `${item.thread.environmentId}:${item.thread.id}` : item.key;

function threadJumpItems(items: ReadonlyArray<ThreadShortcutListItem>) {
  return items.filter(
    (item): item is ThreadJumpListItem =>
      item.type === "list-thread" || item.type === "list-pending" || item.type === "agent-thread",
  );
}

export function threadJumpTarget(
  items: ReadonlyArray<ThreadShortcutListItem>,
  command: HardwareKeyboardCommand,
) {
  const index = threadJumpIndex(command);
  if (index < 0) return null;
  const jumpItems = threadJumpItems(items);
  const key = threadJumpHints.order(jumpItems.map(jumpItemKey))[index];
  return jumpItems.find((item) => jumpItemKey(item) === key) ?? null;
}

/**
 * Opens the row a thread jump shortcut names, and returns each row's hint by key while the jump
 * modifier is held, or null.
 */
export function useThreadJumpShortcuts(
  items: ReadonlyArray<ThreadShortcutListItem>,
  listVisible: boolean,
  onSelectThread: (thread: EnvironmentThreadShell) => void,
  onSelectPendingTask: (pendingTask: PendingNewTask) => void,
): ReadonlyMap<string, string> | null;
export function useThreadJumpShortcuts(
  items: ReadonlyArray<ThreadShortcutListItem>,
  onSelectThread: (thread: EnvironmentThreadShell) => void,
  onSelectPendingTask?: (pendingTask: PendingNewTask) => void,
  enabled?: boolean,
): ReadonlyMap<string, string> | null;
export function useThreadJumpShortcuts(
  items: ReadonlyArray<ThreadShortcutListItem>,
  arg2: boolean | ((thread: EnvironmentThreadShell) => void),
  arg3?:
    | ((thread: EnvironmentThreadShell) => void)
    | ((pendingTask: PendingNewTask) => void)
    | boolean,
  arg4?: ((pendingTask: PendingNewTask) => void) | boolean,
): ReadonlyMap<string, string> | null {
  const listVisible = typeof arg2 === "boolean" ? arg2 : true;
  let onSelectThread: ((thread: EnvironmentThreadShell) => void) | undefined;
  let onSelectPendingTask: ((pendingTask: PendingNewTask) => void) | undefined;
  let enabled = true;
  if (typeof arg2 === "function") {
    onSelectThread = arg2;
    if (typeof arg3 === "function") {
      onSelectPendingTask = arg3 as (pendingTask: PendingNewTask) => void;
    } else if (typeof arg3 === "boolean") {
      enabled = arg3;
    }
    if (typeof arg4 === "boolean") enabled = arg4;
  } else {
    onSelectThread =
      typeof arg3 === "function" ? (arg3 as (thread: EnvironmentThreadShell) => void) : undefined;
    if (typeof arg4 === "function") {
      onSelectPendingTask = arg4 as (pendingTask: PendingNewTask) => void;
    }
  }

  const jumpToThread = (command: HardwareKeyboardCommand) => {
    const target = threadJumpTarget(items, command);
    if (!target) return false;
    if (target.type === "list-thread") onSelectThread?.(target.item.thread);
    else if (target.type === "agent-thread") onSelectThread?.(target.thread);
    else onSelectPendingTask?.(target.pendingTask);
    return true;
  };
  useHardwareKeyboardCommand(
    enabled ? THREAD_JUMP_KEYBINDING_COMMANDS : NO_JUMP_COMMANDS,
    jumpToThread,
  );
  const hintsVisible = useSyncExternalStore(
    threadJumpHints.subscribe,
    threadJumpHints.getSnapshot,
    threadJumpHints.getSnapshot,
  );
  // A thread can cover the active list and still accept jumps. Only a visible list sets the badges.
  if (!listVisible || !hintsVisible) return null;
  return threadJumpHintLabels(
    threadJumpHints.order(threadJumpItems(items).map(jumpItemKey)),
    process.env.EXPO_OS === "ios" ? "ios" : "android",
  );
}
