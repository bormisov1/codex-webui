# Codex WebUI

Free, self-hosted browser UI and Modex backend for Codex and Kimi Code on **your** machine. Codex uses the official `codex app-server` protocol; Modex's Kimi provider uses the authenticated loopback `kimi web` API. Designed for private access (Tailscale or localhost) — not the public internet.

**Free forever.** No paid tier, no feature unlocks. Optional one-time tips via [agentmediatools.com/tip](https://agentmediatools.com/tip) if it helps.

**Downloads & setup guide:** [agentmediatools.com/webui](https://agentmediatools.com/webui)

Independent community project from Agent Media Tools. Not affiliated with or
endorsed by OpenAI.

## Features

- Browse and resume Codex threads
- Archive sessions with a swipe or select several with a long press
- Create a thread for any folder under `WORKSPACE_ROOT`
- Stream agent messages and tool activity
- Attach files and images with the picker, drag-and-drop, or clipboard paste (up to 10 files, 25 MB each)
- Dictate a message with the browser's speech recognition when available
- Browse recent uploads and generated workspace files in an authenticated file/image gallery
- Choose Restrictive, Moderate, or YOLO permissions backed by Codex approval and sandbox policies
- Queue follow-up messages while Codex works, or interrupt and send one immediately
- Check **Resume after limit reset** in a chat to retry a limit-blocked message or continue a failed turn when Codex reports its reset time. The chip counts down while the WebUI tab stays open; the choice and pending retry survive a page refresh.
- Browse the complete current Codex CLI slash-command catalog with real WebUI/app-server actions where supported and clear labels for terminal-only flows
- Keep the active execution plan and live chat updates across page refreshes
- Reasoning effort picker
- Interrupt active turns
- Approval controls when the agent requests them
- Responsive desktop and mobile layout
- Optional tip link (does not unlock features)

## Security model

- Binds to an explicit host (setup uses Tailscale IPv4, or `127.0.0.1`) — not `0.0.0.0` by default
- Codex App Server uses local `stdio` only; never exposed as a network port
- Scrypt-hashed password; raw password is not stored
- Sessions: random `HttpOnly`, `SameSite=Strict` cookies (default 24h)
- State-changing requests require the exact WebUI origin
- Login attempts rate limited in memory
- Working directories restricted to `WORKSPACE_ROOT` and real children
- Permission presets are validated on the server: Restrictive is read-only, Moderate confines writes to the workspace, and YOLO enables automatic full-machine access
- Browser never receives ChatGPT session or API credentials used by Codex

This is a **trusted personal tool**, not a multi-user or public SaaS. Do not bind it to `0.0.0.0`, expose it through router port forwarding, or place it behind a public tunnel.

## Setup

Prerequisites:

- Node.js 20+
- Working `codex` CLI / app-server
- Working, authenticated `kimi` CLI 2.7+ for Modex's optional Kimi provider
- Tailscale optional (recommended for phone / other devices)

```bash
cd /path/to/codex-webui
chmod +x ./scripts/setup.sh
./scripts/setup.sh
```

Optional before setup:

```bash
export WORKSPACE_ROOT="$HOME/projects"   # default: $HOME
```

Setup writes a mode-`600` `.env`, installs a systemd user service, and starts it. Open the printed URL (e.g. `http://100.x.x.x:4545`).

## Service commands

```bash
systemctl --user status codex-webui
systemctl --user restart codex-webui
journalctl --user -u codex-webui -f
```

## Modex Kimi provider

The service starts `kimi web --port 0 --json --no-open` on loopback and keeps its in-memory bearer token inside the server. Modex selects Codex or Kimi with the authenticated `provider` field/query parameter; existing clients default to Codex. Both providers share the WebUI password, cookie, origin checks, workspace restrictions, and private server route. Kimi questions that require structured answers still need the Kimi CLI; decision-shaped approvals are supported.

`KIMI_PORT` can request a fixed loopback port instead of the default ephemeral port. Stop the WebUI service before stopping a running turn so Kimi can persist its session state.

## Development

```bash
npm run check
npm test
```

The `protocol/` directory can be regenerated for the installed Codex version and is intentionally ignored by Git:

```bash
rm -rf protocol
mkdir protocol
codex app-server generate-json-schema --out protocol
```

After upgrading the Codex CLI, regenerate the schema and test thread creation, history, streaming, interruption, and workspace execution before relying on the WebUI.

## Usage

| Action | How |
| --- | --- |
| New thread | **＋ New thread**, pick a workspace, type a message |
| Archive threads | Swipe left on a thread to reveal **Archive**, or keep swiping to archive immediately; hold a thread to select multiple, then tap **Select all** or individual threads and **Archive** |
| Many sessions | Tap **Load more sessions** to fetch the next page, then select and archive the loaded sessions in one batch |
| Restore archived threads | Open **Prefs → Archived sessions**; swipe left to reveal **Restore**, keep swiping to restore immediately, or hold a session to select and restore several |
| Dictation | Choose Auto (browser language), Russian, or English; click the microphone to speak, then click Send to finish recognition and send the complete text |
| Stop a run | **Stop** in the top bar |
| Activity | **Activity** rail for tools + plan |
| Approvals | Drawer when Codex requests permission |
| Files | Sidebar **▦ Files** for the authenticated gallery |
| Permissions | **Prefs → Agent permissions** |
| Follow-up | Send while working, then choose **Queue** or **Interrupt & send** |
| WebUI commands | Type `/` |
| Tip | Sidebar **♡ Tip** (optional) |

Dictation uses the browser's Web Speech API and adds recognized text to the local draft. Browser support and microphone permissions vary; some browsers use their own online recognition service. The WebUI does not upload audio to its server.
On iPhone, open the HTTPS page directly in Safari and enable Dictation in iPhone Settings. WebKit does not provide this API to home-screen apps or some in-app browsers even when the microphone button appears. The iPhone keyboard microphone remains an alternative.

Archived sessions are stored by the local Codex installation, not by browser storage. Every browser using this WebUI sees the same archive state on this host; another Codex installation on a different computer has its own archive.

## Optional tip

If this saved you time: [agentmediatools.com/tip](https://agentmediatools.com/tip?from=codex-webui) — never required, never unlocks features.

## Relation to Grok WebUI

Grok WebUI (`:4546`) talks to `grok agent stdio`. Codex WebUI (`:4545`) talks to `codex app-server`. Separate services; can run side by side.
