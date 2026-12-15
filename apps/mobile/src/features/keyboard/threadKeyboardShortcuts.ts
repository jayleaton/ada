import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { THREAD_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts";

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

export function threadJumpIndex(command: HardwareKeyboardCommand) {
  return THREAD_JUMP_KEYBINDING_COMMANDS.findIndex((candidate) => candidate === command);
}

export function threadJumpTarget(
  items: ReadonlyArray<ThreadShortcutListItem>,
  command: HardwareKeyboardCommand,
) {
  let index = threadJumpIndex(command);
  if (index < 0) return null;
  for (const item of items) {
    if (
      item.type !== "list-thread" &&
      item.type !== "list-pending" &&
      item.type !== "agent-thread"
    ) {
      continue;
    }
    if (index-- === 0) return item;
  }
  return null;
}

export function useThreadJumpShortcuts(
  items: ReadonlyArray<ThreadShortcutListItem>,
  onSelectThread: (thread: EnvironmentThreadShell) => void,
  onSelectPendingTask?: (pendingTask: PendingNewTask) => void,
  enabled = true,
) {
  const jumpToThread = (command: HardwareKeyboardCommand) => {
    const target = threadJumpTarget(items, command);
    if (target?.type === "list-thread") onSelectThread(target.item.thread);
    if (target?.type === "agent-thread") onSelectThread(target.thread);
    if (target?.type === "list-pending") onSelectPendingTask?.(target.pendingTask);
    return true;
  };
  useHardwareKeyboardCommand(
    enabled ? THREAD_JUMP_KEYBINDING_COMMANDS : NO_JUMP_COMMANDS,
    jumpToThread,
  );
}
