import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useMessages } from "gt-react";
import { APP_NAME, CLI_COMMAND } from "@t3tools/shared/branding";
import { useState } from "react";

import {
  desktopCliCommandStateAtom,
  getDesktopCliCommandBridge,
  installedCliCommand,
  refreshDesktopCliCommandState,
} from "~/state/desktopCliCommand";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";

import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const FAILURE_TITLES = {
  install: `Could not install ${CLI_COMMAND}`,
  uninstall: `Could not remove ${CLI_COMMAND}`,
  addToPath: `Could not add ${CLI_COMMAND} to PATH`,
} as const;

/** The desktop `t3` command's state, and its actions with a toast on failure. */
export function useDesktopCliCommand() {
  const m = useMessages();
  const bridge = getDesktopCliCommandBridge();
  const query = useEnvironmentQuery(bridge ? desktopCliCommandStateAtom : null);
  const [pending, setPending] = useState(false);

  const run = (action: keyof typeof FAILURE_TITLES) => {
    if (!bridge || pending) return;
    setPending(true);
    void bridge[action]()
      .then(refreshDesktopCliCommandState)
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(FAILURE_TITLES[action]),
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, m) ?? error.message)
                : m(msg("Something went wrong.")),
          }),
        );
      })
      .finally(() => setPending(false));
  };

  return {
    state: bridge ? query.data : undefined,
    busy: pending || query.isPending,
    run,
  };
}

export function CliCommandSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const { state, busy, run } = useDesktopCliCommand();
  const resolve = useMessages();

  if (!state?.supported) return null;
  const installed = state.installedPath !== null;
  const command = installedCliCommand(state);
  const blocked = state.aliasBlockedBy
    ? ` Another ${CLI_COMMAND} at ${state.aliasBlockedBy} was left in place.`
    : "";
  const description = state.shadowedBy
    ? resolve(
        msg`Another ${{ cliCommand: CLI_COMMAND }} at ${{ path: state.shadowedBy }} runs first in a new terminal. Remove it to use ${{ appName: APP_NAME }}'s.`,
      )
    : state.wslDistro !== undefined
      ? !installed
        ? resolve(
            msg`Run ${{ appName: APP_NAME }}'s CLI as \`${{ cliCommand: CLI_COMMAND }}\` from any terminal in WSL (${{ distro: state.wslDistro }}).`,
          )
        : state.onPath
          ? resolve(
              msg`Installed in WSL (${{ distro: state.wslDistro }}) at ${{ path: state.installedPath }}. Open a new WSL terminal to use it.`,
            )
          : resolve(
              msg`Installed in WSL (${{ distro: state.wslDistro }}) at ${{ path: state.installedPath }}, which is not on your PATH yet. Add its folder to your PATH to run \`${{ cliCommand: CLI_COMMAND }}\`.`,
            )
      : !installed
        ? resolve(
            msg`Run ${{ appName: APP_NAME }}'s CLI as \`${{ cliCommand: CLI_COMMAND }}\` from any terminal.`,
          )
        : state.onPath
          ? resolve(
              msg`Installed at ${{ path: state.installedPath }}.${{ blocked }} Open a new terminal and run \`${{ command }}\`.`,
            )
          : state.pathSetup?.added
            ? resolve(
                msg`Installed at ${{ path: state.installedPath }} and added to PATH in ${{ file: state.pathSetup.file }}.${{ blocked }} Open a new terminal and run \`${{ command }}\`.`,
              )
            : state.pathSetup
              ? resolve(
                  msg`Installed at ${{ path: state.installedPath }}, which is not on your PATH yet.${{ blocked }}`,
                )
              : resolve(
                  msg`Installed at ${{ path: state.installedPath }}, which is not on your PATH yet.${{ blocked }} Add its folder to your PATH to run \`${{ command }}\`.`,
                );
  return (
    <SettingsRow
      {...searchableSetting("cli-command")}
      description={description}
      control={
        <div className="flex gap-2">
          {state.pathSetup && !state.pathSetup.added ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run("addToPath")}>
              <T>Add to PATH</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || (!installed && Boolean(state.shadowedBy))}
            onClick={() => run(installed ? "uninstall" : "install")}
          >
            {installed
              ? resolve(msg({ context: "verb, uninstalls the t3 command" })`Remove`)
              : resolve(msg({ context: "verb, installs the t3 command" })`Install`)}
          </Button>
        </div>
      }
    />
  );
}
