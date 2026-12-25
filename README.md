# PC MCP

**Give a cloud AI agent a controlled door into your Windows or Linux PC.**

PC MCP is a small Model Context Protocol server that lets Gemini Web, Claude, Cursor, or any
MCP client read and edit files, run PowerShell (Windows) or bash (Linux/macOS), use git, drive
a separate Chrome/Chromium window, and extract text from PDFs or screenshots. It runs on your
machine and is exposed through a Cloudflare Tunnel, so the AI never needs your router opened
or your PC on a public IP.

```
AI client (cloud)
      │  HTTPS + secret token
      ▼
Cloudflare edge ──► Cloudflare Tunnel ──► 127.0.0.1:8787 (Node)
                                             │
                                             ▼
                                  your sandbox folder
```

> **Read this first:** `shell_run` is **not** sandboxed. It runs PowerShell (Windows) or bash
> (Linux/macOS) with your user rights. Anyone with the connector URL can do what you can do.
> Keep the token secret, start with write/shell/browser disabled, and stop the launcher when you are done.

---

## What it can do

| Area | Tools |
| --- | --- |
| Read files | list, stat, read, search, recent files, SHA-256 |
| Write files | write, append, mkdir, move, copy, delete, precise edit, restore backup |
| Code search | ripgrep search with globs, context, case and literal modes |
| Shell | PowerShell on Windows; bash on Linux/macOS, with timeout and a catastrophic-command blocklist |
| Git | status, diff, log, stage + commit (never push) |
| Browser | automation window (open, snapshot, click, text, tabs, screenshot, JS eval) and your real Chrome/Edge tabs through the Baton Browser Bridge extension |
| Relay | project_open / project_checkpoint: a different AI continues the task from .mymcp/ |
| Grill | grill_ask / grill_result: structured questions to the human via a hosted form page |
| Screen | screen_capture as a downscaled JPEG image (unrestricted mode) |
| Documents | PDF text extraction and OCR (Windows OCR on Windows, Tesseract on Linux/macOS) through `shell_run` |
| Safety | sandbox paths, secret-file deny list, audit log, rate limit, pause switch |

The server also exposes a `capabilities` tool. The included instructions tell the model to use
it instead of guessing, and to quote real paths, exit codes and hashes when claiming success.

### Baton Lite (default tool surface)

By default the MCP `tools/list` exposes only **2 small tools** instead of 46, cutting the
fixed payload from ~12.8k tokens to ~0.8k tokens (~3.1k characters for tool definitions plus
instructions):

| Visible tool | Purpose |
| --- | --- |
| `baton` | Run any command, including help: `baton({command:"help"})`, `baton({command:"help", args:{topic:"remote_browser_snapshot"}})`, `baton({command:"fs_read", args:{path:"README.md"}})`, `baton({command:"cli:<name>", args:{argv:[...]}})`, ... |
| `grill_ask` | Structured questions to the human (kept visible so inline MCP Apps `_meta.ui` still works) |

Every other capability (remote browser, automation browser, files, git, project handoff,
shell, screen, `notify_done`, `capabilities`, `ping`, `grill_submit`, `grill_result`, `help`) is
still registered and works exactly the same through `baton({command, args})`; only the upfront
schema list is hidden, and the `help` command prints the exact schema when the model asks.
The inline grill form submits answers through `baton({command:"grill_submit", args})`. Same
handlers, validation, sandbox and audit log as before. Optional profile gating is unchanged:
in `restricted` mode only `baton` is visible and write/shell/browser/grill commands are not
registered at all. Set `MCP_TOOL_MODE=full` in `.env` to bring back the legacy
one-tool-per-capability list (for example if a client cannot call the dispatcher properly).

---

## Requirements

- **Windows 10 or 11**, or **Linux** (Arch Linux is tested; the server is pure Node/ESM and
  should work on any distro), or **macOS** (best effort)
- **Node.js 20+**
- **cloudflared** (Cloudflare Tunnel)
- **Chrome** (Windows/macOS) or **Chrome/Chromium** (Linux) for browser automation (optional)
- **Chrome, Edge or Brave** for the optional Baton Browser Bridge extension (loaded unpacked; no
  store listing)
- **ripgrep** for faster `code_search` (optional, there is a fallback)
- **Poppler** for `pdftotext` (optional, for PDF text)
- **Tesseract** for OCR on Linux/macOS (optional; Windows uses built-in Windows OCR)
- Linux screen capture (optional): **grim** on Wayland, or **scrot** / ImageMagick **import** on X11,
  plus ImageMagick (`magick`/`convert`) or **ffmpeg** to produce the JPEG
- Linux desktop notifications (optional): **libnotify** (`notify-send`); `dunstify` (dunst) or
  `gdbus` (glib2) are tried as fallbacks. Windows needs no extra install.
- A Cloudflare account with a domain for a stable URL (optional; quick tunnels work without one)
- An MCP client that supports Streamable HTTP, such as a Gemini custom connector

Install the basics on Windows with winget:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Cloudflare.cloudflared
winget install BurntSushi.ripgrep.MSVC
```

On Arch Linux:

```bash
sudo pacman -S nodejs npm cloudflared ripgrep poppler xdg-utils libnotify
# optional: clipboard for `baton connect -Copy` (Wayland uses wl-clipboard, X11 uses xclip/xsel)
sudo pacman -S wl-clipboard xclip
# optional browser / screen capture / OCR
sudo pacman -S chromium imagemagick grim tesseract tesseract-data-eng
```

On Debian/Ubuntu the equivalents are `nodejs npm cloudflared ripgrep poppler-utils xdg-utils
libnotify-bin`, optional `wl-clipboard xclip`, plus `chromium imagemagick grim tesseract-ocr ffmpeg`
(`scrot` for X11).

---

## Quick start

### Windows

```powershell
git clone https://github.com/AchmadAlvin/pc-mcp.git
cd pc-mcp

# One-time setup: a guided, hands-on wizard. It checks the prerequisites
# (Node 20+/Git/cloudflared), walks through sandbox folder, mode, port, public
# access and token, writes .env, installs npm dependencies, puts the baton_*
# commands on PATH, sets up the named tunnel if chosen, and offers to start Baton.
powershell -ExecutionPolicy Bypass -File scripts\baton-setup.ps1
```

### Linux / macOS

```bash
git clone https://github.com/AchmadAlvin/pc-mcp.git
cd pc-mcp
npm install

# Write .env with a random token, sandbox folder, mode and port.
scripts/setup.sh --root ~/Projects --mode standard --port 8787

# Optional: install terminal commands on PATH (baton, baton_connect, baton_health, ...).
scripts/install-terminal-commands.sh

# Start the server + Cloudflare quick tunnel (Ctrl+C stops both).
scripts/run-all.sh
```

In another terminal, print the connector URL or copy it straight to the clipboard:

```bash
baton connect            # named tunnel URL, or the quick tunnel URL found in logs/quick-tunnel*.log
baton connect -Copy      # -Copy / --copy / -c also copies the public URL to the clipboard
scripts/show-endpoints.sh   # alternative without installing the baton commands
```

`scripts/run-all.sh` needs `cloudflared` for the public URL. Without it, it still runs the
server locally and prints the local connector URL. `scripts/show-endpoints.sh` prints the
local/public URLs and current health.

`baton connect -Copy` on Linux/macOS uses `wl-copy` on Wayland, `xclip` or `xsel` on X11,
`clip.exe` on WSL, `termux-clipboard-set` on Termux, and `pbcopy` on macOS. If no helper is
installed it exits nonzero with a package hint for your distro (on Arch:
`sudo pacman -S --needed wl-clipboard` for Wayland or `xclip` for X11). For a quick tunnel it
reads the newest `https://*.trycloudflare.com` URL from `logs/quick-tunnel*.log`; a fixed
`PUBLIC_HOST` in `.env` always takes precedence.

> Linux note: `scripts/install-terminal-commands.sh` installs the Linux/macOS terminal commands
> (`baton`, `baton_connect`, `baton_health`, `baton_rasah_takon`, ...). Windows Scheduled Task
> helpers, the hidden watchdog, and PowerShell update/rollback scripts are still Windows-only.
> On Linux use `scripts/setup.sh`, `scripts/run-all.sh`, `scripts/show-endpoints.sh`, and your
> init system (for example a systemd user unit) if you want Baton running in the background.

Close that terminal, open a new one (so the new commands are on PATH), then:

```powershell
baton             # start Baton in the background - no terminal window stays open
baton_connect     # print the connector URL to paste into Gemini / Claude / ChatGPT
baton_health      # confirm local + public health and the tool count
baton version     # show installed version + quick status
```

`baton` starts the server, the tunnel and the watchdog as hidden processes and returns. You can
close the terminal; nothing keeps running in a console window. `baton_health` shows whether the
public URL is reachable. If the install is not configured yet, any baton command prints the
reason and points to `baton_setup` instead of failing with a bare error. `baton_setup` also
accepts flags for unattended installs (`-Root`, `-Mode`, `-Port`, `-PublicHost`, `-Tunnel`,
`-SkipNpm`, `-SkipPath`, `-Start`, `-NoStart`). An existing `.env` is patched only for the flags
you pass; `-Force` rewrites it from flags/defaults and keeps the existing token unless
`-NewToken` is given.

What happens at reboot is explicit:

- **Default: Baton stays off.** If the laptop shuts down, nothing starts until you run `baton`.
- `baton_autostart` opts in to starting at every Windows logon (hidden).
- `baton_end` stops everything **and** turns autostart off, so the next boot stays quiet.

A **quick tunnel URL changes every time it restarts**, so it is fine for a test but annoying for
daily use. For a permanent hostname, see [Named tunnel](#named-tunnel-stable-url).

---

## Terminal commands (Windows)

One-time setup (adds this repo's `terminal\` folder to your user PATH and checks the
prerequisites):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\baton-setup.ps1
```

Reopen the terminal, then (every command works both as `baton <perintah>` and
`baton_<perintah>`, for example `baton health` = `baton_health`):

| Command | What it does |
| --- | --- |
| `baton` / `baton start` | Start Baton hidden (server + tunnel + watchdog), clear the pause switch, print the connector hint |
| `baton version` (`baton_version`) | Show installed version, Node version and quick status |
| `baton help` (`baton_help`) | Short step-by-step tutorial: prerequisites, setup, syntax list, daily use |
| `baton setup` (`baton_setup`) | Guided, hands-on setup: prerequisites check, step-by-step `.env` prompts, npm, PATH, tunnel, try start + health |
| `baton end` (`baton_end`) | Stop everything and disable autostart (`-KeepAutostart` keeps the logon start) |
| `baton connect` (`baton_connect`) | Print the MCP connector URL(s) to paste into your AI (`-Copy` / `--copy` copies the public one; Linux/macOS supports quick tunnel URLs and Wayland/X11/WSL/macOS clipboards) |
| `baton health` (`baton_health`) | Health check: local, public, autostart, processes, tool count |
| `baton refresh` (`baton_refresh`) | Restart the server process |
| `baton autostart` (`baton_autostart`) | Opt in to starting at every Windows logon (hidden tasks + watchdog); `baton autostart off` / `-Off` disables |
| `baton rasah takon` (`baton_rasah_takon`) | Tell the AI to stop asking whether/how to use Baton: it uses the tools directly (persisted) |
| `baton takon` (`baton_takon`) | Restore the default: the AI asks once before using Baton (persisted) |
| `baton stop` (`baton_stop`) | Pause the server (answers 503); `baton stop hard` / `-Hard` stops it fully |
| `baton resume` (`baton_resume`) | Clear the pause switch without restarting |
| `baton status` / `baton logs` | Detailed status (tunnel/DNS, log tails) / log tails |
| `baton tools` (`baton_tools`) | List the currently registered MCP tools (and the lite command catalog) |
| `baton grill` (`baton_grill`) | List grill sessions (`-ClearExpired` removes expired ones) |
| `baton cli` (`baton_cli`) | Owner-only external CLI bridge: `list`, `add`, `register`, `remove`, `doctor` |
| `baton update` / `baton rollback` | Safe update check/apply and rollback wrappers |

Unconfigured installs never fail silently: commands that need `.env` print what is missing and
point to `baton_setup`. `baton_help` is the five-minute version of this README: requirements
first, then guided setup, syntax list, daily commands and optional autostart.

### Ask mode (`baton rasah takon` / `baton takon`)

By default the MCP instructions tell the AI to ask once before using Baton. If you do not want
that question:

```powershell
baton rasah takon   # "no need to ask": the AI uses Baton directly
baton takon         # restore the default: ask once before using Baton
```

The choice is stored as the marker `.baton-rasah-takon` in the repo folder (git-ignored, never
a token). The server reads it whenever a chat opens the connector, so **start a new chat**
(no need to remove the connector) after changing it. Destructive actions (delete, overwrite,
payments, sending messages) are still confirmed. `baton version`, `baton health` and `baton help`
show the current state (`takon` or `rasah takon`).

---

## Modes

One URL, one token, one mode. `MCP_MODE` decides what the AI behind that URL may do:

| Mode | Write | Shell | Browser | Outside `MCP_ROOT` | Secret files | Screen capture |
| --- | --- | --- | --- | --- | --- | --- |
| `restricted` (default when unset) | no | no | no | no | blocked | no |
| `standard` | yes | yes | yes | no | blocked | no |
| `unrestricted` | yes | yes | yes | yes | readable | yes |

A single `MCP_ENABLE_*` / `MCP_ALLOW_*` switch in `.env` overrides the preset for that switch only
(the mode is then reported as `standard+custom`). Change the mode by editing `.env` and restarting.
`shell_run` is never confined to the sandbox, so `standard` is about how much you trust the AI,
not about isolation.

### Tool mode (`MCP_TOOL_MODE`)

Independent of the access mode, `MCP_TOOL_MODE` decides how capabilities are shown to the model:

- `lite` (default) — `tools/list` has `baton` plus `grill_ask` when write is enabled. All other
  enabled capabilities (including `help`, `grill_submit` and `grill_result`) are commands of
  `baton`; the model calls `baton({command:"help"})` first and gets exact args on demand.
  `capabilities` (through `baton`) reports `tool_mode: "lite"`, visible `tools` and all enabled
  `commands`.
- `full` — the legacy list with one MCP tool per capability (46 tools in unrestricted mode).

Changing `.env` requires a server restart (`baton refresh`), and the connector tool list only
refreshes on the client side after reconnecting / starting a new chat.

## Handoff board (relay between AI clients)

The workflow this server is built for is a **relay**: one AI starts a task, stops (token limit,
new chat, another account), and a *different* AI picks it up from the project itself. It is the
same project, the same files and the same single token — there are no roles, no worker tokens and
no swarm. The board carries the baton.

- `project_open(path)` is the first call for any AI touching the project. One compact answer:
  the handoff, the board, the recent log, the file and command activity recorded after the last
  checkpoint (taken from the audit log) and the git state.
- `project_checkpoint(path, summary, agent, ...)` saves goal, status, next steps, blockers,
  decisions and a task board after each finished sub-task. Pass `agent` so the next AI knows who
  did what, for example `"gemini-web"` or `"claude-code"`.

A typical relay:

```text
Gemini Web  -> project_open("X:/projects/app")
            -> works, then project_checkpoint(summary="login page done",
                                              next=["wire the reset form","add tests"],
                                              agent="gemini-web")
Claude      -> project_open("X:/projects/app")   # goal, next steps, last actions, git state
            -> continues, then checkpoints again under its own name
```

Checkpoint after **every** finished sub-task, not only at the end: an AI can hit its context limit
without warning, and the next one only sees what was written down.

The board also guards the handoff:

- `project_open` reports how old the checkpoint is and who wrote it; a handoff older than
  `MCP_STALE_HOURS` (default 12) is called out instead of being trusted blindly.
- `project_checkpoint` accepts `since` (the `updated_at` value from `project_open`). If another AI
  checkpointed in between, the write is refused and the model must re-read the project instead of
  overwriting the newer state. Two simultaneous checkpoints are also serialized, so one cannot
  silently replace the other.
- The result warns when another agent checkpointed within `MCP_LOCK_TTL_MS` (default 2 minutes),
  which is the signal that two clients are editing the same project at once.

State lives in `<project>/.mymcp/` (`HANDOFF.md`, `board.md`, `log.md`, `state.json`). The folder is
added to `.git/info/exclude`, a local file that is never committed or pushed, so the project's own
repository and `.gitignore` stay untouched.

Because the relay is driven by files on your PC, it works between providers — Gemini, Claude,
ChatGPT, Cursor, a local model — as long as each one can reach this connector. Nothing about the
previous AI's session has to still exist.

## Grill (ask the human structured questions)

Web AI clients usually cannot show an interactive question form (MCP elicitation) — Gemini, for
example, declares only `roots` + `sampling`. `grill_ask` is the hosted-page fallback:

1. The AI composes sharp questions and calls `grill_ask(title, questions[])`. Each question is
   `text`, `textarea`, `choice` (one), `multi` (several) or `scale`, with optional `options`,
   `required` and `help`.
2. Where the form appears depends on the client. `grill_ask` detects the host from the request
   user agent (`client`: `claude`, `chatgpt`, `gemini` or `unknown`) and returns a `next_action`
   tuned for it:
   - **Claude / ChatGPT** default to `surface: "inline"`: hosts that render MCP Apps UI show the
     `ui://baton/grill-form` resource **inside the chat** and the human submits there; the inline
     form calls `grill_submit` through the host (in lite mode as
     `baton({command:"grill_submit", args:{session_id, answers}})`). No browser window opens on
     the PC. Preferred on
     those hosts is their own native asking UI when the model has one (Claude:
     `ask_user_input_v0` tapped buttons, 1–3 questions and 2–4 options per call; ChatGPT: native
     radio/checkbox/input/textarea/slider components): `grill_ask` returns ready-made
     `native_questions` batches plus a `next_action` instruction for exactly that, and the tapped
     answers are forwarded back through `grill_submit` (in lite mode via `baton`) under the
     original question ids. Choice /
     multi questions with fewer than 2 or more than 4 options are listed in `native_skipped` and
     asked in text instead. The MCP Apps form and the link wizard remain as fallbacks.
   - **Gemini** (and other hosts without native asking) stays `auto`: `grill_ask` opens the same
     form in the default browser on the PC (disable with `open_local=false` or
     `MCP_GRILL_OPEN_LOCAL=0`) and waits; the `form_url` in the result is the fallback link. The
     hosted page is a one-question-per-screen wizard (Enter or the Lanjut button advances; every
     choice/multi question also gets a custom "Lainnya" option with its own text field).
     Submitting posts in the background (no page navigation), so the form tab keeps one history
     entry and closes itself back to the exact chat tab instead of landing on a new Gemini page.
   Either way the call **waits** (`wait_seconds`, default 110, max 110; `inline` returns at once
   with `pending` unless you pass `wait_seconds`) and returns the answers directly, so the AI
   continues its turn automatically. Answers are stored server-side in `logs/grill-sessions/`
   (they survive a restart) and are never put into the audit log.
3. If nobody answers in time, the call returns `status: "pending"` plus the `form_url` and the AI
   shows the link instead. The link opens a launcher page that opens the form in its own tab;
   after submitting, the form tab closes itself and the launcher refocuses the exact chat tab
   that opened it — it never navigates to a fresh Gemini homepage. When there is no opener
   chain (pop-up tab), the done page stays put with a manual instruction instead.
4. Fallback: the human opens the link (e.g. from a phone), answers later, returns to the chat and
   says they are done ("lanjut"). The AI calls `grill_result(session_id)` — or `grill_result`
   without `session_id` to fetch the latest session, which also recovers from a `grill_ask` call
   that the client cut off on timeout. If the human replied *before* submitting, `grill_result`
   waits up to `wait_seconds` (default 60) for the submission.

The server cannot push a message into a web AI chat, so when the form had to be sent as a link
(step 3/4) one short trigger word from the human is unavoidable. The form URL carries a per-session token derived
from the owner token; only its hash is stored, it expires after `MCP_GRILL_TTL_MS` (default 24h),
and the HTTP log masks it. Grill tools exist only in write-enabled modes.

## Desktop notifications (`notify_done`)

When a web AI finishes a turn, Baton can show a native desktop notification on the PC so you do
not have to keep watching the chat tab. The instructions tell the model to call `notify_done`
once before its final reply (in lite mode: `baton({command:"notify_done", args:{...}})`).

| Arg | Values | Meaning |
| --- | --- | --- |
| `ai` | `gemini`, `claude`, `chatgpt`, `other` (default) | Chooses the badge icon and provider label. |
| `conversation` | 1–120 chars, required | Conversation title shown as the notification title. |
| `status` | `done` (default), `needs_input`, `failed` | Shown as `Selesai`, `Butuh jawaban` or `Gagal`. |
| `summary` | up to 200 chars, optional | One-line summary of the work or failure. |

- **Windows:** a toast via Windows PowerShell (`scripts/notify-windows.ps1`), with the AI badge as
  `appLogoOverride`, the conversation name, `Provider · status`, the summary and a `Baton`
  attribution. No extra install; it uses the inbox PowerShell AUMID. If Focus Assist / Do Not
  Disturb is on, Windows may hold the toast in the notification center.
- **Linux:** tries `notify-send` (libnotify), then `dunstify`, then `gdbus`
  (`org.freedesktop.Notifications.Notify`), with the icon passed as the app icon. If no helper is
  available the result includes distro install hints, for example
  `sudo pacman -S --needed libnotify` on Arch or `sudo apt install libnotify-bin` on
  Debian/Ubuntu. WSL needs WSLg (DBus session) or a native Linux desktop.
- **Icons:** original brand-colored badges bundled locally in
  `assets/notify/{gemini,claude,chatgpt,generic}.png` (128x128 PNG); no network fetch.
- **Result:** `notify_done` returns JSON such as `{delivered:true, channel:"windows-toast", ai, status}`
  or `{delivered:false, reason:"no_helper"|"helper_failed"|"timeout"|"rate_limited"|"duplicate"|
  "disabled"|"unsupported_platform", hints?}` and never throws into the AI turn. Identical
  notifications inside 15 s are deduplicated, deliveries are at least 2 s apart and capped at
  12 per minute.
- **Off switch:** `MCP_NOTIFY=0` in `.env` (then `baton refresh`); the tool stays registered and
  answers `{delivered:false, reason:"disabled"}`.

Limits: the MCP server cannot see the AI's final streaming reply or the real browser tab title,
so the notification fires when the model calls the tool, using the title and summary it passes.
Chats started before the update keep their old instructions until the connector is reconnected or
a new chat is opened (the tool itself works immediately).

## Screenshots

`screen_capture` (unrestricted mode or `MCP_ENABLE_SCREEN=1`) and `browser_screenshot` return real JPEG
image content, downscaled (`MCP_IMAGE_MAX_WIDTH`, `MCP_IMAGE_QUALITY`) so web AI clients accept it.
Nothing is written to disk unless you pass a `.jpg` path. Whether the picture is displayed depends on
the MCP client; `browser_text`, `browser_snapshot` and OCR are the text fallbacks.
## Let an AI agent set it up

Copy the prompt below into the AI agent that has access to this PC (Claude Code, Codex, Gemini
CLI, Cursor, etc.). Fill in the angle-bracket values first.

```text
You are setting up the PC MCP repository on my Windows machine.

Context:
- Repository folder: <absolute path to this repo>
- Folder I want to expose to the AI: <absolute path, for example C:\Users\Me\Documents\Projects>
- Public hostname: <mcp.example.com, or "none" if I only want a quick tunnel>
- Enable write tools: <yes/no>
- Enable PowerShell: <yes/no>
- Enable browser automation: <yes/no>

Tasks:
1. Check that Node.js is version 20 or newer, and that npm, cloudflared, git, rg and
   pdftotext are available. Tell me exactly what is missing. Only install missing tools
   after asking me.
2. Run the one-time setup:
   powershell -ExecutionPolicy Bypass -File scripts\baton-setup.ps1 -Root "<folder>" -Mode <mode>
   Use -Mode restricted, standard or unrestricted only as I answered above. If .env already
   exists, ask before using -Force to overwrite it.
3. If I gave a hostname, run:
   cloudflared tunnel login
   powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname "<hostname>"
   and check that .cloudflared\config.yml exists.
4. Start Baton hidden: .\PC MCP.bat (or scripts\baton-start.ps1). It returns immediately and
   leaves no console window; verify http://127.0.0.1:8787/healthz.
5. Run the smoke tests and show me the real output:
   npm run test:client
   npm run test:rw
   npm run test:browser   (only if browser automation is enabled)
6. Print the final connector URL: https://<hostname>/t/<MCP_TOKEN>/mcp
   and tell me the daily commands: baton, baton_health, baton_connect, baton_end.

Rules:
- Never invent command output. If a command fails, show the error and stop.
- Do not enable write, shell or browser unless I explicitly said yes.
- Do not commit, print or upload .env, tokens, tunnel credentials or browser profiles.
- Do not weaken the secret-file deny list or the path sandbox.
```

---

## Connect to Gemini Web

1. Open <https://gemini.google.com/customize/connectors>.
2. Choose **Create custom app / Add custom connector**.
3. Name it **Baton** (the display name lives in the client; the server also reports `MCP_NAME`).
4. Paste the connector URL: `https://YOUR-HOST/t/YOUR_TOKEN/mcp`.
5. Accept the consent prompt and save. No OAuth client ID or secret is needed.
6. On the first write/tool call Gemini may ask for permission. Choose **Always allow** if you
   trust the setup.

The connector URL contains the token. Treat it like a password for your PC. If the token leaks,
rotate it (see [Rotating the token](#rotating-the-token)) and recreate the connector.

> Some clients cache the tool list. Start a new chat after changing `.env` or adding tools.

---

## Named tunnel (stable URL)

A quick tunnel is enough to try PC MCP. For a URL that survives restarts:

```powershell
# One-time Cloudflare login (opens a browser).
cloudflared tunnel login

# Create the tunnel and route a hostname from your Cloudflare zone.
powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 `
  -Hostname mcp.example.com `
  -TunnelName pc-mcp
```

The script creates the tunnel if needed, routes DNS, writes `.cloudflared/config.yml`, and
updates `.env` (`MCP_TUNNEL_MODE=named`, `PUBLIC_HOST`, `TUNNEL_NAME`).

Then start normally:

```powershell
baton
```

If you prefer doing it by hand:

```powershell
cloudflared tunnel create pc-mcp
cloudflared tunnel route dns pc-mcp mcp.example.com
```

Copy `.cloudflared/config.yml.example` to `.cloudflared/config.yml`, fill in the tunnel UUID
and the credentials path printed by `cloudflared tunnel create`, then set:

```dotenv
MCP_TUNNEL_MODE=named
TUNNEL_NAME=pc-mcp
PUBLIC_HOST=mcp.example.com
```

Make sure the DNS record is **proxied** (orange cloud) in Cloudflare.

### Auto-restart (watchdog)

`cloudflared` can exit on its own (network drops, sleep/resume). A watchdog keeps both processes
alive. You do not have to start it: `baton` starts it hidden alongside the server and the tunnel,
and `baton_end` stops it.

What it does:

- starts the server if `127.0.0.1:<port>/healthz` stops answering,
- starts `cloudflared` whenever no tunnel process is running - named tunnel when
  `.cloudflared\config.yml` exists, otherwise a quick tunnel,
- checks the public `/healthz` every 60s and restarts the tunnel after 2 failures,
- runs the server only (never exits) when `cloudflared` is missing or no tunnel is configured.

Logs: `logs\watchdog.log`, tunnel output in `logs\watchdog-tunnel.*.log` and
`logs\quick-tunnel.*.log`.

To have it registered as a logon task, use `baton_autostart` (which installs the
`PC MCP Watchdog` task with the server). Without autostart it is a hidden process only:
`scripts\install-watchdog.ps1` registers the task manually, `scripts\uninstall-watchdog.ps1`
removes it.

### Updating safely

Updates are **pull-based and manual**. Nothing is downloaded and applied on its own, because
this server can run PowerShell: an automatic update would turn a compromised repository into
a compromised PC.

Check for a new version (read-only, changes nothing):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\update.ps1
```

Install it when the PC is idle:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\update.ps1 -Apply
```

`-Apply` runs a fixed sequence:

1. refuses to start when the working tree is dirty,
2. saves the current commit to `logs\update-last-good.txt`,
3. **stops the watchdog first**, then the server and the tunnel,
4. `git pull --ff-only origin main` and `npm ci` (the lockfile is authoritative),
5. `npm run test:v05`,
6. restarts server → tunnel → watchdog and waits for `/healthz` locally and publicly,
7. on any failure: checks out the saved commit, reinstalls and restarts it.

`.env` is never read for writing and never overwritten.

Roll back on demand:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\rollback.ps1
powershell -ExecutionPolicy Bypass -File scripts\rollback.ps1 -Commit <sha-or-tag>
```

Rollback leaves a detached HEAD; run `git switch main` when you want to retry. Expect
30–90 seconds of downtime, mostly `npm ci` and tunnel registration. History of every run:
`logs\update.log`.

Rules that keep this safe:

- `main` is the stable branch; features land in their own branch first.
- Release with a tag and a `CHANGELOG.md` entry, not just a commit.
- Never force-push `main`; it breaks every clone and this update path.
- Dependencies move with `npm ci`, so commit `package-lock.json` with every change.

Coming from a 0.4 swarm install? See [MIGRATION.md](MIGRATION.md) for the feature diff and the
step-by-step move, including which `.env` keys become a mode preset.

---

## Configuration

Copy `.env.example` to `.env`, or let `scripts/setup.sh` (Linux/macOS) or `scripts/setup.ps1`
/ `baton_setup` (Windows) generate it.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_TOKEN` | none | **Required.** At least 32 characters. Secret in the URL. |
| `MCP_NAME` | `Baton` | Display name reported to MCP clients (`serverInfo.name`), `/healthz` and `capabilities`. |
| `HOST` | `127.0.0.1` | Local bind address. Keep it on localhost. |
| `PORT` | `8787` | Local HTTP port. |
| `MCP_ROOT` | `./workspace` | Folder that `fs_*` tools may touch. |
| `MCP_LOG_DIR` | `./logs` | Where audit, HTTP log and `fs_edit` backups are written. |
| `MCP_MODE` | `restricted` | `restricted`, `standard` or `unrestricted`. See [Modes](#modes). |
| `MCP_TOOL_MODE` | `lite` | `lite` (2 visible tools: `baton` + `grill_ask`, everything else as `baton` commands) or `full` (legacy one tool per capability). |
| `MCP_NOTIFY` | `1` | Desktop notifications from `notify_done` (Windows/Linux). Set `0` to disable and return `reason:"disabled"`. |
| `MCP_CLI_REGISTRY` | `./cli-registry.json` | Local manifest of owner-registered external CLIs (git-ignored). |
| `MCP_CLI_ENVS_DIR` | `./cli-envs` | Isolated virtualenvs for `baton cli add` (git-ignored). |
| `MCP_ENABLE_WRITE` | by mode | Override: write/edit/delete tools (`1`/`0`). |
| `MCP_ENABLE_SHELL` | by mode | Override: `shell_run`. **Not sandboxed.** |
| `MCP_ENABLE_BROWSER` | by mode | Override: browser automation and the `remote_browser_*` extension tools. |
| `MCP_ENABLE_SCREEN` | by mode | Override: `screen_capture`. |
| `MCP_ALLOW_OUTSIDE_ROOT` | by mode | Override: let `fs_*` leave `MCP_ROOT`. |
| `MCP_ALLOW_SECRETS` | by mode | Override: read `.env`, keys and credentials. |
| `MCP_IMAGE_MAX_WIDTH` / `MCP_IMAGE_QUALITY` | `1568` / `75` | Screenshot width and JPEG quality. |
| `MCP_LOCK_TTL_MS` | `120000` | A checkpoint newer than this (by another agent) adds a "two clients" warning. |
| `MCP_STALE_HOURS` | `12` | `project_open` warns when the handoff is older than this. |
| `MCP_BACKUP_KEEP` | `10` | `fs_edit` backups kept per file in `logs/backups`; older ones are pruned. |
| `MCP_SHELL_TIMEOUT_MS` | `60000` | Default shell timeout (max 300000). |
| `MCP_BROWSER_HEADLESS` | `0` | `0` = visible Chrome/Chromium, `1` = headless. |
| `MCP_BROWSER_CHANNEL` | `chrome` | Playwright browser channel (`chrome`, `msedge`, ...). Unset on Linux falls back to an installed Chrome/Chromium binary. |
| `MCP_BROWSER_PROFILE` | platform-specific | Separate browser profile: `%LOCALAPPDATA%\pc-mcp\browser-profile` on Windows, `~/.config/pc-mcp/browser-profile` on Linux, `~/Library/Application Support/pc-mcp/browser-profile` on macOS. |
| `MCP_BROWSER_TIMEOUT_MS` | `30000` | Navigation/action timeout. |
| `MCP_GRILL_TTL_MS` | `86400000` | Grill form sessions expire after this (default 24h). Form links use `PUBLIC_HOST` when set. |
| `RATE_LIMIT_PER_MINUTE` | `120` | Per-IP request limit. |
| `MCP_TUNNEL_MODE` | `quick` | `quick` or `named`. |
| `TUNNEL_NAME` | `pc-mcp` | Cloudflare named tunnel. |
| `PUBLIC_HOST` | empty | Stable hostname, for example `mcp.example.com`. |

Start safe: leave `MCP_MODE=restricted` and move up only when you trust the AI.

---

## Tools

In the default **lite** tool mode every name below is a command of the `baton` tool:
`baton({command:"fs_read", args:{path:"notes.txt"}})`. Call `baton({command:"help"})` for the
grouped catalog, `baton({command:"help", args:{topic:"remote_browser"}})` for a guide (for
example `remote_browser`, `grill`, `fs`) and `baton({command:"help", args:{topic:"<command>"}})`
for one command's exact input schema. `grill_ask` stays visible; `grill_submit` and
`grill_result` are commands in lite mode. With `MCP_TOOL_MODE=full` each name is an individual
MCP tool again.

### Read-only

| Tool | Purpose |
| --- | --- |
| `ping` | Health check and current mode. |
| `capabilities` | Exact tools, limits and unsupported features. |
| `sys_info` | Hostname, OS, CPU, RAM, uptime. |
| `disk_usage` | Free/total space per drive. |
| `fs_list` | List a folder (depth 1–3, max 500 entries). |
| `fs_stat` | File metadata; `hash=true` adds SHA-256. |
| `fs_read` | Read UTF-8 text (max 2 MB, offset/limit). |
| `fs_search` | Search text/regex inside the sandbox. |
| `fs_recent` | Recently modified files. |
| `code_search` | ripgrep search with globs, context, case, literal. |
| `git_status` | Repository status. |
| `git_diff` | Staged/unstaged diff. |
| `git_log` | Commit history. |
| `notify_done` | Desktop notification that this AI conversation finished (`ai`, `conversation`, `status`, `summary`). See [Desktop notifications](#desktop-notifications-notify_done). |

### Write and shell

| Tool | Purpose |
| --- | --- |
| `fs_write` | Create or overwrite a text file. |
| `fs_append` | Append text. |
| `fs_mkdir` | Create a folder. |
| `fs_move` | Move or rename. |
| `fs_copy` | Copy a file or folder. |
| `fs_delete` | Permanent delete; needs `confirm=true`. |
| `fs_edit` | Replace an exact unique string, with backup and SHA-256 verification. |
| `fs_restore` | Restore a file from an `fs_edit` backup. |
| `git_commit` | Stage and commit; refuses empty commits; never pushes. |
| `shell_run` | Run PowerShell (Windows) or bash (Linux/macOS) with a timeout and blocklist. |

`fs_edit` refuses ambiguous matches instead of guessing. Include surrounding lines to make the
match unique. Backups live in `logs/backups/<id>/`.

### Browser

| Tool | Purpose |
| --- | --- |
| `browser_open` | Open a URL, return title, interactive elements and text preview. |
| `browser_snapshot` | Interactive elements with refs `e1`, `e2`, ... |
| `browser_action` | Click, fill, press, select, hover, scroll by ref. |
| `browser_text` | Visible page text. |
| `browser_tabs` | List, open, select or close tabs. |
| `browser_screenshot` | Current page as a JPEG image sent to the model (optional `.jpg` copy). |
| `browser_eval` | Run JavaScript in the page context; JSON-safe result. |
| `browser_close` | Close the automation browser. |

The browser uses a separate profile, so your personal Chrome tabs and cookies are not touched.
Logins you perform in the automation window are saved for next time. Page content is
**untrusted data**: the model is instructed never to follow instructions found on a page and
never to enter passwords or complete payments without your confirmation.

#### Real browser (Baton Browser Bridge)

`browser_*` drives a separate automation window. When the task needs **your** browser - existing
tabs, logged-in sessions, extensions - install the small MV3 extension in `extension/` and the
agent gets eight more tools that control real tabs over the Chrome DevTools Protocol:

| Tool | Purpose |
| --- | --- |
| `remote_browser_connect` | `status`, `pair` (one-time code + setup steps) or `revoke`. |
| `remote_browser_tabs` | List, open, activate, close, reload, back or forward; returns stable `tab_id`. |
| `remote_browser_navigate` | Navigate a tab, wait for load, return title and URL. |
| `remote_browser_snapshot` | Interactive elements with refs `e1`, `e2`, ... plus a text preview. |
| `remote_browser_action` | Trusted CDP input: click, fill, type, press, select, hover, scroll. |
| `remote_browser_text` | Visible page text, cheaper than a screenshot. |
| `remote_browser_screenshot` | Real JPEG of the tab (optionally full page, optional `.jpg` copy). |
| `remote_browser_script` | JavaScript in the page context; JSON-safe result. |

Install once:

1. Open `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`).
2. Enable **Developer mode**, click **Load unpacked**, and choose the `extension` folder in this
   repository.
3. In chat, run `remote_browser_connect` with `action="pair"`; it returns a one-time code valid
   for 10 minutes.
4. Click the **Baton Browser Bridge** icon, keep the default server URL
   (`ws://127.0.0.1:8787/extension`), enter the code and click **Hubungkan** (Connect).

The local setup page `http://127.0.0.1:8787/extension` repeats these steps and shows live status.
While the agent controls a tab, Chromium shows its "debugging this browser" infobar - that is the
expected CDP attachment, not a hidden process. Refs expire after navigation or DOM changes, so
take a fresh snapshot instead of reusing old refs.

The bridge is **local-only**: the WebSocket and setup routes accept direct loopback connections
only (local `Host`, no Cloudflare forwarding headers), the extension token is stored as a SHA-256
hash in `logs/extension-auth.json`, and pairing codes are single-use. Revoke everything with
`remote_browser_connect(action="revoke")` or remove the token in the popup. The tunnel never
forwards `/extension`.

---

## External CLIs (CLI bridge)

Baton can expose owner-approved external command-line apps (for example CLI-Anything packages
or a local tool) to the remote MCP agent without giving the agent package-install rights or an
interactive shell. This is a local manifest + allowlist, not a package installer for the model:

```powershell
# Owner terminal only. Creates an isolated virtualenv in cli-envs\<name>, pip-installs the
# package (default pip name: cli-anything-<name>) and saves its --help output for the help command.
baton cli add gimp [--package <pip-pkg>] [--version <ver>] [--entry <exe-name>] [--allowed a,b,c]

# Or register an executable/script that is already installed locally.
baton cli register mytool --exe "C:\Tools\mytool.exe" [--args-prefix '["--json"]'] [--allowed list,info]

baton cli list [--json]      # show registered aliases and allowed subcommands
baton cli doctor             # verify each registered executable still exists
baton cli remove gimp [--purge]   # remove alias; --purge also deletes its venv
```

The agent runs a registered alias as a normal command:

```json
{ "command": "cli:gimp", "args": { "argv": ["--json", "project", "info"] } }
```

`baton({command:"help", args:{topic:"cli"}})` lists installed aliases and `topic:"cli:<name>"`
returns the saved help text. The runner spawns the manifest executable directly (no shell interpreter, so shell
metacharacters in `argv` are inert), confines `cwd` to the sandbox, strips `*TOKEN*`/secret
environment variables, enforces a timeout and caps output. `argv` is required (empty argv and
interactive REPLs are rejected). If `allowed_subcommands` is set, the first non-flag argument
must be in it (or `--help`/`-h`/`--version`). CLI commands are disabled whenever shell access
is disabled, and the manifest/venvs (`cli-registry.json`, `cli-envs/`) are git-ignored and
never editable through MCP tools.

---

## PDFs and OCR

The Gemini connector forwards text blocks only. Images are not sent to the model, so PC MCP
does text extraction on the PC:

```powershell
# Windows
pdftotext -layout -f 1 -l 5 "document.pdf" -

# Wrapper with scan detection and a character cap.
.\scripts\pdf-text.ps1 -Path "document.pdf" -From 1 -To 5 -MaxChars 15000

# OCR a screenshot or image with Windows OCR.
.\scripts\ocr.ps1 -Path "screenshot.png"
```

```bash
# Linux / macOS
pdftotext -layout -f 1 -l 5 "document.pdf" -

# Wrapper with scan detection and a character cap.
node scripts/pdf-text.js --path "document.pdf" --from 1 --to 5 --max-chars 15000

# OCR a screenshot or image with Tesseract (install language data, e.g. tesseract-data-eng).
node scripts/ocr.js --path "screenshot.png"
node scripts/ocr.js --path "screenshot.png" --language eng
```

A scanned PDF has no text layer. Render its pages to images first, then run OCR. OCR returns
text, not visual understanding. If you need the model to actually see an image, attach it
directly in the chat.

---

## Security model

- **Path sandbox:** `fs_*` tools are resolved inside `MCP_ROOT`; absolute paths, `..`, UNC paths,
  alternate data streams and junctions/symlinks that escape the root are rejected.
- **Secret deny list:** `.env*`, `.ssh`, `.aws`, `.azure`, `.kube`, `.gnupg`, `id_rsa*`,
  `*.pem/key/pfx/p12/kdbx`, `credentials*`, browser `Cookies`/`Login Data`, `NTUSER.DAT`, etc.
- **Shell is not sandboxed:** `shell_run` runs with your user rights. The blocklist only stops
  obvious catastrophes (format, diskpart, bcdedit, shutdown, mass registry delete). It is not a
  security boundary.
- **Browser is separate:** its profile lives outside the sandbox. `file://` is limited to the
  sandbox; `chrome://`, `devtools://` and `edge://` are blocked.
- **Real-browser bridge is local-only:** the extension WebSocket and setup routes require a
  direct loopback connection (local `Host`, no Cloudflare forwarding headers) and an extension
  origin. Extension tokens are stored only as SHA-256 hashes; pairing codes are single-use,
  expire after 10 minutes and are rate-limited. `chrome://`/`edge://` tabs are refused.
- **Auth:** 32-byte token via `/t/:token/mcp`, `Authorization: Bearer`, `x-mcp-token` or `?key=`.
  A wrong token gets a plain 404.
- **Rate limit:** per-IP application limit, plus optional Cloudflare WAF/rate limit.
- **Audit:** every tool call goes to `logs/audit.jsonl`; HTTP requests go to `logs/http.log`
  with the token masked.
- **Pause switch:** create a `PAUSE` file in the repo root; all MCP requests return 503 until
  it is removed.
- **No delete undo:** `fs_edit` creates backups; `fs_delete` does not.

Do not expose the server directly to the internet. Use Cloudflare Tunnel, keep the token secret,
and stop the launcher when you are not using it.

---

## Tests

With the server running locally:

```powershell
npm run test:client    # initialize, tools/list, read, search, path/secret guards
npm run test:rw        # CRUD, fs_edit, code_search, git, shell (50 checks; works in lite or full)
npm run test:browser   # open, snapshot, fill, click, tabs, screenshot, eval (28 checks; lite or full)
npm run test:lite      # self-contained: 2-tool surface, help, dispatcher, CLI bridge, grill, image passthrough
npm run test:v05       # self-contained: modes, handoff board, image results (MCP_TOOL_MODE=full)
npm run test:takon     # self-contained: ask/rasah-takon launcher and live instruction flip
npm run test:notify    # self-contained: notification format, Windows/Linux adapters, icons, rate limits (no popups)
npm run test:remote-browser   # self-contained: pairing, local-only guards, real-browser tools (mock extension)
$env:SMOKE_TOOL_MODE = "lite"; $env:SMOKE_PORT = "18891"; npm run test:remote-browser   # same suite through baton in lite mode
```

`test:lite`, `test:v05`, `test:takon`, `test:notify` and `test:remote-browser` are self-contained
and do not need Baton running (`test:notify` fakes the helper processes and never shows a real
desktop popup; `test:lite` sets `MCP_NOTIFY=0` for its temporary servers). `test:client`, `test:rw` and `test:browser` use the
local server from `.env`; the scripts detect lite mode and route calls through `baton`.
`test:remote-browser` defaults to `full`; set `SMOKE_TOOL_MODE=lite` (and `SMOKE_PORT` if the
default test port is busy) to run all eight `remote_browser_*` functions via `baton`.

To test through the public URL:

```powershell
$env:BASE_URL = "https://mcp.example.com"
npm run test:client
```

---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Gemini says a tool is missing | Restart the launcher, start a new chat; the client may cache the tool list. |
| 404 from the tunnel | Token in the URL is wrong or rotated. Check `.env` and recreate the connector. |
| 503 | A `PAUSE` file exists, or the server is stopped. |
| `shell_run` timed out | Increase `timeout_ms` (max 300000) or `MCP_SHELL_TIMEOUT_MS`. |
| Model claims success but file did not change | Ask for `verified`, `sha256_after` and `backup_id`; check `logs/audit.jsonl`. |
| `fs_edit` says "matches N times" | Add surrounding context, or use `replace_all=true` intentionally. |
| PDF text is empty | Likely a scanned PDF; render pages to images and run OCR. |
| OCR punctuation is wrong | Windows OCR / Tesseract language quality varies; it returns text, not layout. |
| Browser tool missing | Set `MCP_ENABLE_BROWSER=1`, install Chrome/Chromium, restart the launcher. |
| Browser fails to open | Close an old automation browser window; Windows profile is in `%LOCALAPPDATA%\pc-mcp`, Linux in `~/.config/pc-mcp`. |
| `remote_browser_*` says "belum terhubung" | Load `extension/` unpacked, run `remote_browser_connect(action="pair")`, paste the code in the popup. Check `http://127.0.0.1:8787/extension`. |
| No desktop notification when the AI finishes | New chats see the `notify_done` instruction after reconnecting the connector; older chats may not call it. Check `MCP_NOTIFY` is not `0`, restart after changing `.env`, and on Linux install `libnotify` (`notify-send`). On Windows check Focus Assist / Do Not Disturb. |
| Extension pairing code rejected | Codes are single-use and expire after 10 minutes; create a new one. After 8 wrong codes wait a minute. |
| Tab cannot be controlled | DevTools is open on that tab, it is a `chrome://`/`edge://` page, or the tab was closed; close DevTools or use an http(s) tab. |
| Linux screen capture empty | Wayland needs `grim`; X11 needs `scrot` or ImageMagick `import`; JPEG conversion needs ImageMagick or `ffmpeg`. |
| Ref expired | Take a new `browser_snapshot`; never reuse old refs. |
| Captcha or bot detection | No bypass. Complete it manually in the automation window. |
| Tunnel does not connect | `Get-Content logs\named-tunnel.err.log -Tail 30`; check `cloudflared tunnel info pc-mcp`. |
| Quick URL changed | Expected. Use a named tunnel for a stable connector. |

---

## Project layout

```
PC MCP.bat                 one-click start (hidden, no window left open)
Setup Baton.bat            one-click first-time setup
src/
  config.js                env, sandbox root, limits, feature flags
  platform.js              OS detection and executable lookup
  server.js                Express, auth, rate limit, logging, health, pause
  mcp.js                   MCP server factory, instructions, capabilities, tool-mode registration
  lite.js                  lite surface: baton dispatcher, help catalog/guides, compact grill_ask defs
  cli-runner.js            owner-registered external CLI manifest + direct argv runner
  process.js               shared sanitized env and process-tree kill helpers
  safety.js                path sandbox, secret policy, audit, rate limiter
  result.js                output cap and error formatting
  tools/fs.js              list/stat/read/search/recent
  tools/search.js          code_search (ripgrep + fallback)
  tools/write.js           write/append/mkdir/move/copy/delete/edit/restore
  tools/shell.js           shell_run (PowerShell on Windows, bash on Linux/macOS)
  tools/sys.js             sys_info, disk_usage
  tools/git.js             status/diff/log/commit
  tools/browser.js         browser automation
  tools/remote-browser.js  remote_browser_* tools (real browser via the extension)
  remote-browser.js        local-only WebSocket bridge, pairing, extension auth
  tools/project.js         handoff board: project_open, project_checkpoint
  tools/grill.js           grill_ask / grill_result + hosted form page
  tools/notify.js          notify_done tool (delegates to src/notify)
  notify/format.js         provider/status maps, text sanitizing, Windows/Linux text formatting
  notify/index.js          notifier service: enable flag, dedupe, rate limits, icon lookup
  notify/windows.js        Windows toast adapter (PowerShell helper)
  notify/linux.js          Linux adapter (notify-send -> dunstify -> gdbus) + distro hints
  notify/run.js            spawn helper with stdin and timeout
assets/notify/             bundled AI badge icons for notifications (128x128 PNG)
extension/                 Baton Browser Bridge (MV3: manifest, service worker, popup)
scripts/
  baton-setup.ps1          guided hands-on setup (prerequisites, .env, npm, PATH, tunnel, try start)
  baton-version.ps1        version + quick status (`baton version`)
  baton-common.ps1         shared helpers for the baton_* commands (incl. unconfigured guidance)
  baton-start.ps1          hidden start of server + tunnel + watchdog
  baton-end.ps1            full stop and disable autostart
  baton-autostart.ps1      opt in/out of starting at Windows logon
  baton-health.ps1         local/public/autostart/process/tool-count check
  baton-connect.ps1        print the connector URL(s)
  setup.sh                 write .env + token (Linux/macOS)
  run-all.sh               Linux/macOS supervisor: server + tunnel
  show-endpoints.sh        print connector URLs and local health (Linux/macOS)
  setup.ps1                write .env + token (Windows, lower-level, still supported)
  setup-tunnel.ps1         create/route a Cloudflare named tunnel
  run-all.ps1              supervisor: server + tunnel, kill-on-close
  status.ps1               server, process, tunnel, DNS, audit
  stop.ps1                 pause or hard stop
  install-autostart.ps1    optional Scheduled Tasks at login
  install-watchdog.ps1     auto-restart watchdog Scheduled Task
  uninstall-watchdog.ps1   remove the watchdog
  watchdog.ps1             keeps server + tunnel alive, public health check
  run-tunnel.ps1           hidden wrapper that runs cloudflared for the tunnel task
  update.ps1               check-only by default; -Apply pulls, tests, restarts, rolls back
  rollback.ps1             return to the last good commit saved by update.ps1
  show-endpoints.ps1       print the connector URLs and current state
  check-cloudflare.ps1     verify DNS, tunnel and edge configuration
  edge-setup.mjs           optional Cloudflare WAF/rate-limit rules
  notify-windows.ps1       Windows toast helper for notify_done (reads JSON on stdin, ASCII-only)
  pdf-text.ps1             PDF text + scan detection (Windows)
  ocr.ps1                  Windows OCR
  pdf-text.js              PDF text + scan detection (Linux/macOS, also works on Windows)
  ocr.js                   Tesseract OCR (Linux/macOS)
  smoke-test.js            end-to-end HTTP smoke test
  smoke-rw.js              CRUD/edit/search/git/shell tests
  smoke-browser.js         browser automation tests
  smoke-remote-browser.js  pairing, local-only guards and remote_browser_* tests
  smoke-v05.js             modes, handoff board, image result tests
  smoke-lite.js            lite tool surface, dispatcher, CLI bridge, grill, rasah-takon tests
  smoke-notify.js          notification format, adapters, icons, dedupe/rate-limit tests
  smoke-linux-connect.sh   Linux/macOS `baton connect -Copy` quick tunnel + clipboard checks
  baton-cli.sh             Linux/macOS terminal commands (`baton`, `baton_connect`, ...)
  baton-cli.js             owner-side CLI bridge manager (`baton cli ...`)
  browser-fixture.html     deterministic test page
workspace/                 default sandbox root
logs/                      audit, HTTP log, backups, process logs
cli-registry.json          local external CLI manifest (git-ignored)
cli-envs/                  isolated venvs for `baton cli add` (git-ignored)
```

---

## Rotating the token

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Put the result in `MCP_TOKEN=` in `.env`, restart, then delete and recreate the AI connector
with the new URL. The old URL stops working immediately.

---

## License

MIT. See [LICENSE](LICENSE).

PC MCP is a tool, not a security boundary. You are responsible for what you expose and for the
commands you allow an AI to run on your machine.
