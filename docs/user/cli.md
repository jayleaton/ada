# CLI reference (`ada`)

The `ada` command (`t3` still works beside it) runs and manages Ada servers, background services, remote access, threads, workflows, and diagnostics. Run `ada --help` or `ada <command> --help` for full flags.

See [Install Ada](./install.md#command-line) for installation (`curl -fsSL https://raw.githubusercontent.com/jayleaton/ada/main/scripts/install.sh | sh` or the PowerShell installer).

## Running and connecting

| Command                    | Description                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `ada [path]` / `ada start` | Start a foreground server and open the web app (optionally in a project directory).                           |
| `ada serve`                | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).  |
| `ada app [path]`           | Open a directory as a project/thread in the running desktop app.                                              |
| `ada up`                   | Interactive setup for remote access over your LAN plus the background service (`--lan`, `--no-lan`, `--yes`). |
| `ada status`               | Show how other devices can reach this host (`--json`).                                                        |
| `ada pair`                 | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                 |

## Background service and updates

| Command                | Description                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ada service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `ada update [version]` | Update `ada` and the service (`--allow-downgrade`, `--yes`).                                                                                        |
| `ada install`          | Install this version as the `ada` command. To install the background service, run `ada service install`.                                            |
| `ada uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.t3/userdata` and `service.env`).                                        |

## Threads, projects, and workflows

| Command        | Description                                                                                                                                                                                                                                                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ada thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`; `show` and `list` take `--environment <id>` to read a linked environment). See [Host scripts](./outside-agents.md#host-scripts-ada-thread). |
| `ada task`     | Read agent tasks for scripts and watchers (`list`, `show <task-or-thread-id>`: status, summary, what it waits on, last update; `--environment <id>`, `--json`).                                                                                                                                                                        |
| `ada project`  | Manage projects on the host (e.g. `ada project add <path> --track <folder>`).                                                                                                                                                                                                                                                          |
| `ada workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                                                                                                 |

## Environments, auth, themes, and policy

| Command           | Description                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ada environment` | Name this environment on every device (`ada environment name "Big Box"`, `--reset`), or link and manage peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `ada network`     | Device network from a terminal, for headless machines (`status`, `pause`, `resume`, `access <environment-id> <level>`).                                                                           |
| `ada auth`        | Manage pairing codes, and sessions (`pairing create`, `session list/revoke/issue`).                                                                                                               |
| `ada theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                               |
| `ada policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                           |

## Diagnostics and maintenance

| Command             | Description                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ada doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `ada browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `ada browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `ada trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `ada triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the Ada triage playbook.                   |
