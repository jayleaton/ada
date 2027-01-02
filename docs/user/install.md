# Install Ada

[Download the desktop app](https://github.com/jayleaton/ada/releases) or install the CLI below on the computer with your code. On the Welcome page choose **Set up** for one [provider](#providers), install it if needed and sign in. Choose **Start**, open a folder and select [New thread](./thread-sidebar.md#start-a-thread).

## Switching from T3 Code

Ada uses the same data directory (`~/.t3`) as T3 Code, so your projects,
threads, settings, provider sign-ins and paired devices carry over, and phones
and other machines still recognise this one. Your database is upgraded the
first time Ada starts.

- Quit T3 Code first. The two apps share one profile, so only one of them can
  run at a time.
- If you installed T3 Code's background service, run `t3 service uninstall`
  before opening Ada. Otherwise that service keeps using your data directory
  and Ada cannot start its own server.
- Ada does not include T3 Connect. Devices you paired through T3 Connect need
  to pair again over your local network or tailnet
  ([remote access](./remote-access.md)).

## Command line

Install the `ada` command (and `t3` beside it for existing scripts) to `~/.local/bin`:

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/jayleaton/ada/main/scripts/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/jayleaton/ada/main/scripts/install.ps1 | iex
```

If `~/.local/bin` is not on your `PATH`, the installer says so and prints a command to add it. An `ada` or `t3` that the installer or desktop app did not create is left alone.

Every Ada release is a nightly, so the installer follows the nightly channel. Set `T3CODE_VERSION=<version>` to pin an exact version. On macOS and Linux, if the desktop app already set up a newer `ada`, the script keeps it unless you set `T3CODE_VERSION`. Each [release](https://github.com/jayleaton/ada/releases) also carries `install.sh` and `install.ps1`. Use only these scripts: T3 Code's installers and its npm package install T3 Code's server and replace Ada's.

For a headless host, run the installer and then `ada service install`. The background service is the only headless setup that the app's **Update** button can update ([details](./background-service.md)). Hosts that already run the AppImage-based systemd unit can keep following [Headless Linux host](../operations/headless-linux.md).

Run `ada` to open the web app, `ada serve` for a headless server or [`ada up`](./remote-access.md) for remote access. If a server already owns this data directory, use `ada pair` to connect. See the [CLI reference](./cli.md).

### Intel Macs

Use the [desktop app](https://github.com/jayleaton/ada/releases). There is no standalone `ada` binary for Intel Macs. To run a server from source, [set up Node and Vite+](../operations/00_development.md#first-checkout), then run:

```sh
git clone https://github.com/jayleaton/ada
cd ada && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

`ada update` and the background service do not apply to a server run this way; update it with `git pull` and a rebuild.

## Desktop app

Download a release from [GitHub Releases](https://github.com/jayleaton/ada/releases): a `.dmg` for macOS, an `.exe` for Windows, and an AppImage or `.deb` for Linux (x86_64 and ARM64; on Debian or Ubuntu, `sudo apt install ./Ada-*.deb`). Package managers such as winget, Homebrew, the AUR, and Nix install T3 Code, not Ada.

- **Linux AppImage**: `chmod +x ./Ada.AppImage && ./Ada.AppImage`, using the exact filename you downloaded. The `.deb` self-updates with a password prompt; if your desktop has no prompt, the update fails, so download and install the new `.deb`.

### The `ada` command

The desktop app bundles `ada` and sets it up on first launch (manage anytime under **Settings → About → ada command**). On macOS and Linux it adds `ada` and `t3` links in `~/.local/bin` (or `~/bin`); on Windows it adds the app's command folder to your `PATH`. Use **Add to PATH** if needed, then open a new terminal. **Remove** takes it off and the app does not add it again. An existing `ada` or `t3` stays as it is.

- **Open a folder in the running desktop app**: Run `ada app` (or `ada app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Environments** to run agents and projects inside WSL (install provider CLIs inside that distro). Ada manages its own server runtime inside WSL automatically. With **WSL only** on, the `ada` command installs inside that distro, where it uses the same server and data as the app.

## Mobile app

Ada's mobile app is not in the App Store or Google Play yet. The phone connects to an Ada server on another machine: follow [remote access](./remote-access.md) to pair it with a pairing URL or QR code. Until it is listed, iPhone and iPad test builds are available through TestFlight by invitation. There is no public Android build yet.

- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

## Providers

In **Settings → Providers**, select the machine running your agents. Choose **Add provider** for another account. If the service can't find a working CLI, set **Command** to its absolute path on that machine.

| Provider           | Install and authenticate                                                                                                                | Guide                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)              |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)            |
| **Grok Build**     | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)          |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md)  |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)        |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)                |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                    |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)           |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                    |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)   |
| **Command Code**   | Install [Command Code](./providers-commandcode.md) with `npm install -g command-code` and run `commandcode login`.                      | [Command Code](./providers-commandcode.md) |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                  |

### Provider check timeouts

If a working CLI times out, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` on the server or in [`service.env`](./background-service.md#configure-the-service-environment) and restart. Replace `CODEX` with `CLAUDE`, `CURSOR` (Grok Build), `ANTIGRAVITY`, `KIRO`, `FX`, `PI`, `MUSE`, `OPENCODE`, `COPILOT`, `COMMANDCODE` or `ACP_REGISTRY`.

## Import projects and conversations

Open **Settings → Projects → Import projects and their threads** on the right environment, or **Settings → About → Welcome page → Open**. Choose **Review all** for Claude Code, Codex and Pi sessions active in the last 30 days. Enable Pi under **Add more agents** first. For your home, Downloads or temp directory, add the folder as a project first.

Repeat for more than 100 conversations or 4 GiB per project. Import skips duplicates and inactive sessions older than 30 days. It also skips sessions over 4 GiB, 100,000 records or 32 MiB of retained history. Imported threads keep the first prompt and recent messages (200 total), omitting attachments and tool activity. For an old V1 database, see [V1 recovery](./updating.md#recover-v1-threads).
