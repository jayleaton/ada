# Outside agents

To let another app control Ada, run **Use Ada in another app (MCP)** from the command palette. For the reverse direction see [MCP servers and skills](./tools.md).

**Access covers the environment.** A project ID selects a target without restricting access to it. Don't authorize a client that should only see one project.

Copy **MCP URL** in **Settings → Sharing & access** (or **Settings → Environments → Copy MCP URL**) or run `ada mcp url` on the host. The dialog shows the environment's Tailscale `/mcp` address, which only devices on your tailnet can reach—cloud assistants such as ChatGPT or claude.ai cannot reach it. OAuth needs HTTPS or localhost.

## CLI clients

- **Claude Code**:
  ```sh
  claude mcp add --transport http t3 https://<environment-address>/mcp
  claude mcp login t3   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add t3 --url https://<environment-address>/mcp
  codex mcp login t3    # add --no-browser on headless hosts
  ```
- **Other OAuth MCP clients on a device that can reach the environment**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` with **OAuth** authentication (no client ID or secret needed).

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page with a code from **Use Ada in another app (MCP)**, **Settings → Environments**, or `ada auth pairing create` on the host, or from a browser already signed in with permission to manage access. Cloud-hosted agents cannot reach the environment; a Tailscale address works only from devices on your own tailnet.

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Environments**.

Call `t3_thread_launch` with a `title`, a `message` and either `projectId` or `scratch: true`. Include a unique `clientRequestId` for recovery. Follow up with `t3_thread_wait` or `t3_thread_read`. Outside agents can't be woken automatically.

If a launch reply is lost, call `t3_thread_list` in the same session and environment before retrying. Pass the original `clientRequestId` and `projectId`. For Scratch, replace `projectId` with `allProjects: true`.

## Host scripts (`ada thread`)

On the server machine itself, drive threads directly without OAuth:

```sh
id=$(ada thread start . "Find why the tests are slow")
ada thread send "$id" "Now fix it" --wait
ada thread send "$id" "Start over: review the diff" --fresh
ada thread show "$id"
ada thread configure "$id" --provider codex --model gpt-5.5
ada thread settle "$id"
ada thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- Without `--worktree`, a thread starts where the project's new threads do by default. Pass `--local` to start it in the project folder even when that default is a new worktree.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `configure` changes the next turn's model. Wait for idle before switching providers.
- `send` answers a pending question. Use `--fresh` for a new session after answering. Literal `/clear` here sends text.
- Use `ada thread unsettle` or send a message to reopen.
