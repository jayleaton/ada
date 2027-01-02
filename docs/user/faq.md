# FAQ

## What do I pay for?

Ada is free and open source (MIT). Use your existing Claude Code subscription or another [provider account](./install.md#providers).

## Can I add a bunch of accounts for one provider?

Ada intentionally does not include an automatic multi-account switcher to avoid risking provider TOS bans.

A separate work account is fine. Setup for two: [Codex](./providers-codex.md#use-multiple-accounts) · [Claude](./providers-claude.md#multiple-accounts-and-presets). For a bigger pool, manage them outside Ada with a self-hosted proxy like [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI). After you set up a hub, Ada can show its pooled limits under Usage. [Connect a hub](./usage.md#connect-a-cliproxyapi-hub)

## Can I use local models or an API key?

See [Claude routers](./providers-claude.md#openrouter-and-local-routers) and [text generation](./text-generation.md) for titles and summaries. Chat requires a configured agent.

## Where does my code go?

Your host runs the agent, which sends context directly to its provider (Anthropic, OpenAI, etc.)—never through Ada servers. Your devices connect straight to your machine over your LAN or Tailscale. Ada doesn't collect usage data. See [Usage data and diagnostics](./telemetry.md).

## Why is my provider missing?

Check the CLI and sign-in on the host. Set its [Command](./install.md#providers) if the server uses a different `PATH`. For connection failures see [Remote access](./remote-access.md).

## Open source licenses

Open **Settings → About → Open source licenses → View licenses** or **Settings → About Ada → Open source licenses** on mobile. The [MIT license](https://github.com/jayleaton/ada/blob/main/LICENSE) covers source code.
