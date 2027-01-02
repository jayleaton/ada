# Project settings and scheduled tasks

Use the Settings filter to select a machine or project. **All environments** changes connected machines only. **Mixed** means they disagree. Choose the layers icon to inspect overrides. **Inherit** falls back from project to environment, then [`t3.json`](./t3-json.md), then built-in defaults. Appearance and confirmations stay on this device.

In **Settings → Projects** pin, archive or restore a project (under **Organize** on mobile). Connect every machine with that project first. Archiving keeps threads, files and settings.

## Worktree settings

In **Settings → Worktrees**, choose branch naming, submodule depth and the location for new worktrees. If a folder inside another repo can't start a worktree, add the repo root or initialize and commit a separate repo there.

For sparse checkout set `worktreeSparsePatternsPath` in `t3.json` to a repo-relative file of non-cone Git patterns (Git 2.35+). Select **Skip** for submodules to avoid initializing excluded ones. See [multi-repo projects](./multi-repo-projects.md).

### Storage cleanup

**Settings → Worktrees → Cleanup** is off by default. Choose inactivity, settlement or merge rules. **Settings → Maintenance → Cleanup → Delete now** runs them immediately. Active sessions and shared worktrees are protected.

- **Uncommitted changes** protects tracked edits and untracked files. **Edited tracked files** protects only tracked edits. To keep ignored files like `.env` choose **Any local files**. Even protected worktrees can lose ignored `node_modules` and, except under **Any local files**, tagged caches. Reinstall dependencies manually.
- Sending another message recreates a removed worktree on its branch or commit. **Scratch files have no Git recovery.** Inactivity and settlement rules also apply to scratch folders unless they contain a repository or enabled scheduled task.

## Light worktrees

Build caches inside a checkout, such as `.zig-cache`, are rebuilt and stored again in every new
worktree. Two `t3.json` fields keep worktrees small:

- `worktreeSharedPaths` links each listed folder in every new worktree to one folder per
  repository in the `caches` folder of the Ada home directory. The first link starts from a
  copy-on-write clone of the source checkout's folder when the filesystem supports it. Builds in
  any worktree reuse what the others compiled, whether they run from Ada, an agent, or your own
  terminal. List only caches whose tool allows several builds at once.
- `worktreeClonePaths` clones each listed folder from the source checkout into a new worktree
  before its setup script runs. Clones share disk blocks until a file changes, so they take
  almost no space. They need APFS on macOS or a filesystem with reflinks on Linux, such as Btrfs
  or XFS; elsewhere Ada skips them.

Both take Git-ignored, repository-relative folders. `.git`, `.t3`, and `.env` files are refused.
Ada keeps shared links out of `git status`, and removing or reclaiming a worktree leaves the
shared folder in place, so it only grows. Each shared folder is listed with its size under
**Settings → Maintenance → Cleanup → Last run**; **Clear** empties it, and the next build fills it
again. A build running in one of the repository's worktrees may fail while you clear it. A settle
script that deletes build output must not delete a shared path, because the cache belongs to every
worktree.

## Keep the default branch current

Enable **Settings → Source control & issues → Automatically pull** for clean default branches with an upstream. Local changes or commits block the fast-forward, and so does an ignored file that the new commits would replace.

## Scheduled tasks and webhooks

Open **Settings → Scheduled tasks**. Choose a new thread each run, continue one conversation or start fresh in the same thread. **Queue** waits for an active turn. **Steer or start** sends during it where supported. Settle the target to hide it. Archiving blocks runs and deleting it deletes bound tasks.

- **Once** uses your local time and catches up when the server returns. Recurring fixed times use the environment's time zone. A slot more than ten minutes late is missed.
- Use **Run now** to test (except webhooks). Pause or resume from the list. Successful silent checks can settle without a notification.

### Stale tasks are archived

Tasks that stop doing anything are archived after 10 days: a one-time task after
its run, a task paused or left off for 10 days, a task whose runs have failed at
least three times in a row for 10 days, and a task whose thread has been
archived for 10 days. A webhook task is archived only if its URL received no
request for 30 days since you created or last edited it; a webhook that has run
is never archived for being quiet. Archiving turns the task off.

Choose **Archived** at the top of the list to see these tasks, why each was
archived, and the date it will be deleted, 30 days after archiving. **Restore**
turns a task back on; a one-time task whose time passed opens the editor so you
can pick a new time. Saving an archived task also restores it. A restored
webhook keeps its URL. The 10-day and 30-day windows can't be changed.

### Webhook automations

Choose **On webhook** as a task's schedule to trigger runs from external services (e.g., GitHub PR or CI events). The URL uses the machine's [Tailscale HTTPS](./remote-access.md#tailscale-https) address, so only senders on your tailnet can reach it; outside services such as GitHub or Linear cannot. After you save the task, copy its URL from the editor; without a Tailscale HTTPS address the editor shows only the URL's path. Click **Rotate** to invalidate and replace the URL.

- **Prompt placeholders**: Insert `{{body.path}}`, `{{headers.name}}`, `{{query.name}}`, `{{body}}`, or `{{request}}`. Missing values render empty.
- **Untrusted input protection**: Placeholder values are wrapped in `<webhook-data-…>` tags, and `$`/`@`/leading `/` tokens are neutralized so untrusted payloads can't invoke skills or commands.
- **Signatures** (web/desktop setup): Enable **Require signature** to verify HMAC signatures (for GitHub, keep `x-hub-signature-256`, hex, and `sha256=` prefix with the same secret and `application/json`).
- **Filters**: Add conditions (using paths without braces, e.g. `headers.x-github-event` equals `pull_request`, or `body.action` is one of `opened, reopened`). All filters must match; non-matching requests are logged as **Filtered**.
- **Deduplication & coalescing**: Set a **Duplicate request key** (e.g. `{{headers.delivery-id}}`; ignores repeats for 7 days) or a **Coalesce key** with a 10–3600s window (default 120s; runs once with the latest payload when the window closes). Coalesced updates are rate-limited to 60/min (`HTTP 429`).
- **Idempotency**: A script that may retry a request can send an `Idempotency-Key` header, 1 to 200 printable characters with no spaces. Ada runs the task once per key for 48 hours; a retry with the same key is accepted as a duplicate and answers with the first delivery's id. A malformed key gets a 400 and nothing runs.
- **Offline delivery**: Offline environments return an error; redeliver from the sender once the environment is back.
- **Debugging**: Open **Deliveries** from a task's menu (web/desktop) to inspect recent payloads and rendered prompts.

### Trigger a webhook only when something changes

`ada watch` turns external state into a webhook call without spending a model
run on polling. It probes a file, an HTTP endpoint, or a command's exit status,
and sends one POST to your webhook task only when a value changes into one you
listed. While nothing changes it sends nothing. Send actionable changes only,
never routine progress.

```json
{
  "name": "build-box",
  "webhookUrl": "https://<the webhook URL shown for the task>",
  "intervalSeconds": 30,
  "probes": [
    { "kind": "file", "name": "lease", "path": "/var/run/build.lease", "notify": ["present"] },
    {
      "kind": "http",
      "name": "api",
      "url": "http://localhost:8080/health",
      "notify": ["status:500", "unreachable"]
    },
    {
      "kind": "command",
      "name": "backup",
      "argv": ["/usr/local/bin/check-backup"],
      "notify": ["exit:1"]
    }
  ],
  "deadlines": [
    {
      "name": "backup-by-dawn",
      "at": "2026-10-12T06:00:00Z",
      "unless": { "probe": "backup", "value": "exit:0" }
    }
  ]
}
```

Values are `present`/`absent` for files, `status:<code>`/`unreachable` for HTTP,
and `exit:<code>`/`timeout` for commands (add `"output": true` to use the first
line of stdout instead). `"*"` in `notify` means any change. The first run
records a baseline and sends nothing unless a probe sets `"notifyInitial": true`.
Commands run directly, without a shell. The webhook URL can be the direct or
Tailscale URL. Failed deliveries retry, and a still-undelivered
event is re-sent with the same `Idempotency-Key` on the next run.

Use the `ada` command from the same Ada release as your server. Earlier
releases and the `ada` package on npm don't include `watch`, so if `ada watch`
reports an unknown command, that `ada` is too old.

- **Desktop app:** the app keeps its own launcher at `~/.t3/bin/t3`, or
  `%USERPROFILE%\.t3\bin\t3.cmd` on Windows (under your Ada home if you changed
  it). [The `ada` command](./install.md#the-ada-command) explains how to put it on
  your `PATH`.
- **Server without the desktop app:** use the standalone `ada` CLI built with
  the same release, not one installed from npm.

Run `ada watch /path/config.json --once` from a scheduler, or `ada watch
/path/config.json --interval 30` under any supervisor. Progress is kept next
to the config, in `config.json.state.json`.

Each state file is one watcher: it holds a single-writer lock while a run is in
progress, so overlapping scheduled runs skip safely instead of sending twice or
failing. A crashed run's lock is reclaimed automatically. The state file also
carries the watcher's identity, which is part of every `Idempotency-Key`. Don't
copy a state file to another host or machine; give each its own. To start fresh,
delete the state file.

Schedulers don't read your shell's `PATH`, so give them absolute paths for
both the `ada` launcher and the config. These examples use the desktop app's
launcher. Check them against your scheduler's own documentation before relying
on them:

- Linux: a cron line such as
  `* * * * * /home/me/.t3/bin/t3 watch /home/me/watch/config.json --once`, or a
  systemd user timer with the same command.
- macOS: a launchd agent with `ProgramArguments` of `/Users/me/.t3/bin/t3`,
  `watch`, `/Users/me/watch/config.json` and `--once`, and `StartInterval`
  `60`. launchd skips runs while the Mac sleeps.
- Windows, from Command Prompt (paths with spaces keep their inner `\"`
  quotes):

  ```bat
  schtasks /Create /TN t3-watch /SC MINUTE /TR "\"%USERPROFILE%\.t3\bin\t3.cmd\" watch \"C:\watch\config.json\" --once"
  ```

The command exits non-zero while an event is still undelivered, so schedulers
show the failure.
