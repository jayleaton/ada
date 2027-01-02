# Updating Ada

On web or desktop hover over **Update** in the sidebar to preview affected apps, servers and providers. Check active threads before confirming. Choose **Later** to postpone desktop restart.

Use **Settings → Environments** for a single server or **Settings → Providers → Update** for one agent. Running chats keep their CLI until the session ends. On mobile use **Update all** in either section; install mobile test builds as described in [Mobile app](./install.md#mobile-app).

## Release channel

Every Ada release is a nightly, published on [GitHub Releases](https://github.com/jayleaton/ada/releases). There is no stable track to switch to. Do not update with T3 Code's installers or its npm package: they replace Ada's server with T3 Code's.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Ada starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.

## Update a connected server manually

| Situation                           | Action                                                                                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).                                                                    |
| Installed `ada` CLI                 | Run `ada update <version>` on the host (then `ada service restart` if you declined the restart prompt). `ada update` with no version moves to the newest release. |
| AppImage headless unit              | Run `t3-headless-update install <version>`; see [Headless Linux host](../operations/headless-linux.md).                                                           |
| Package manager (Nix, AUR)          | Update via your package manager.                                                                                                                                  |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings. To download Ada releases through a mirror of [GitHub Releases](https://github.com/jayleaton/ada/releases), set `T3CODE_RELEASE_BASE_URL` for the installer and in the server's environment.

## Troubleshooting

For a version mismatch, update the side named in the notice. Reload the web app. Check that only one server owns the Ada home. If desktop reports incompatible migrations, use the last build that wrote the database or a compatible update.

### Update refused: old service launcher

If the error gives an `ada service restart` command, run it on the host including any `--base-dir`, wait for reconnect and retry the app update. Otherwise, for an unverified launcher or database timeout directing you to update manually, follow these steps.

**Manual updates make no automatic database backup.** Work from a terminal outside Ada. Stopping the service closes integrated terminals.

1. Identify the home with `ada service status`. Check `T3CODE_HOME` in the systemd unit or macOS LaunchAgent, or `--base-dir` in Windows Task Scheduler. Substitute that path throughout.
2. Disconnect all desktop SSH environments for this home until recovery finishes. Stop the service without uninstalling it. Wait for both launcher and server to exit.
   - If you ran `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - Linux: `systemctl --user stop t3code.service` then check `systemctl --user status t3code.service` for inactive.
   - macOS: `launchctl bootout gui/$(id -u)/com.t3tools.t3code.service` then wait until `launchctl print gui/$(id -u)/com.t3tools.t3code.service` reports no service.
   - Windows: disable then end `t3code-<domain>-<user>` in Task Scheduler. Verify no `t3.exe` for this home remains.
3. Copy the database and any `-wal` and `-shm` files to a **new directory**. Verify all copies before proceeding. Before 0.1.0 use `state.sqlite`. For the default home on Linux or macOS:

   ```sh
   mkdir -m 700 ~/t3-backup && cp ~/.t3/userdata/statev2.sqlite* ~/t3-backup/
   ```

   On Windows use PowerShell:

   ```powershell
   New-Item -ItemType Directory "$HOME\t3-backup" -ErrorAction Stop | Out-Null
   Copy-Item "$HOME\.t3\userdata\statev2.sqlite*" "$HOME\t3-backup\" -ErrorAction Stop
   ```

4. Run the host's update command, typically `ada update --yes --base-dir ~/.t3`. Use `"$HOME\.t3"` in PowerShell. Keep the correct home. Follow database progress in `userdata/logs/boot-service.log`.
5. Check `ada service status --base-dir <home>`. If stopped, disabled or missing, run `ada service install --base-dir <home>` with the updated CLI. Reconnect SSH once running.

## Recover V1 threads

First launch copies `state.sqlite` to `statev2.sqlite`. Later changes don't sync. Messages carry over, live sessions and checkpoints don't. Repeat key constraints on the next turn.

Ada does not have a whole-thread export command. Before a major server update, stop the server and back up your `userdata` directory (`~/.t3/userdata` by default, or `<base-dir>/userdata`).

If a migrated transcript is missing, inspect your backup read-only without pointing a server at it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
-- List legacy threads
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```
