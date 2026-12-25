# Changelog

All notable changes to PC MCP are documented here.

## Unreleased

### Changed

- Default MCP tool surface is now Baton Lite (see below). The legacy 46-tool list remains
  available with `MCP_TOOL_MODE=full`; reconnect or open a new chat after changing it. Connect
  the web AI connector again after deploying this update so the client refreshes its tool list.

### Added

- **Desktop notifications (`notify_done`):** native Windows/Linux reminder that a web AI finished
  its turn. Instructions tell the model to call `notify_done` once before its final reply (in lite
  mode: `baton({command:"notify_done", args:{ai, conversation, status, summary}})`) with
  `ai` = `gemini|claude|chatgpt|other`, `conversation` = conversation title (1-120 chars),
  `status` = `done|needs_input|failed` (labels `Selesai`, `Butuh jawaban`, `Gagal`) and optional
  `summary` (up to 200 chars). Windows shows a toast through a new PowerShell WinRT helper
  (`scripts/notify-windows.ps1`, ASCII-only, inbox PowerShell AUMID) with the AI badge as
  `appLogoOverride`, conversation title, `Provider · status`, summary and `Baton` attribution;
  Linux tries `notify-send` (libnotify), then `dunstify`, then `gdbus`
  (`org.freedesktop.Notifications.Notify`), returning distro hint lines (Arch:
  `sudo pacman -S --needed libnotify`) when no helper is installed or all fail. Original
  brand-colored 128x128 PNG badges are bundled in `assets/notify/` (`gemini`, `claude`,
  `chatgpt`, `generic`). The notifier never throws into the AI turn: it returns structured
  `{delivered, channel?, reason, detail?, hints?}`, suppresses identical notifications for 15 s,
  spaces deliveries by 2 s and caps them at 12 per minute. Enabled by default; `MCP_NOTIFY=0`
  disables delivery (`reason:"disabled"`). The server cannot observe the final streaming reply or
  the real browser tab title, so the notification fires when the model calls the tool using the
  title/summary it passes. New `npm run test:notify` (39 checks: formatting, Windows/Linux
  adapters, fallbacks, icon assets, dedupe/rate limits; no real popups) runs on Windows and Linux
  CI, and `test:lite` covers the lite command, help schema and `MCP_NOTIFY=0` behaviour. Reconnect
  the web AI connector or open a new chat so the new finish instruction reaches the client.

- **Linux/macOS `baton connect -Copy`:** works with quick tunnels (reads the newest
  `https://*.trycloudflare.com` URL from `logs/quick-tunnel*.log` when `PUBLIC_HOST` is empty;
  `PUBLIC_HOST` still wins), accepts `-Copy`, `--copy`, `-c` and `copy` in any case, and tries
  clipboard helpers in order: `pbcopy` (macOS), `clip.exe` (WSL), `termux-clipboard-set`,
  `wl-copy` (Wayland), `xclip`/`xsel` (X11), with a 5s timeout, failing helpers skipped, and a
  last-resort attempt when session variables are incomplete. If no helper works it exits
  nonzero and prints distro-specific install hints (Arch: `sudo pacman -S --needed wl-clipboard`
  or `xclip`). New `scripts/smoke-linux-connect.sh` regression test (also run in Linux CI) covers
  quick tunnel URL resolution, `-Copy`/`--copy`/`-copy`, `baton_connect -Copy`, helper fallbacks,
  `PUBLIC_HOST` precedence and missing-helper hints.
- **`baton rasah takon` / `baton takon` launcher preference:** `baton rasah takon` sets a
  persisted no-ask mode so the MCP instructions tell the AI to never ask whether/how to use
  or start Baton - it just uses the available tools and reports results. `baton takon` removes
  the marker and restores the default (ask once before using Baton). Stored as the git-ignored
  marker `.baton-rasah-takon`; the stateless server reads it on every MCP `initialize`, so a new
  chat picks it up without restarting the server. `baton version`, `baton health`, `baton start`,
  `baton help` and the `capabilities` tool report the current mode. Also available as
  `baton_rasah_takon` / `baton_takon`.
- **Real-browser control (Baton Browser Bridge):** eight new `remote_browser_*` tools
  (`connect`, `tabs`, `navigate`, `snapshot`, `action`, `text`, `screenshot`, `script`) drive
  tabs in the user's own Chrome/Edge/Brave through a local MV3 extension in `extension/`.
  The extension uses `chrome.debugger` (CDP) for trusted mouse/keyboard input, element refs
  from snapshots, covered-element hit-testing, `chrome://`/`edge://` refusal and JPEG
  screenshots returned as real image content. It is loaded unpacked (no store listing) and
  pairs with a single-use 10-minute code; only the token hash is stored in
  `logs/extension-auth.json`. The extension WebSocket and setup routes accept direct loopback
  connections only and are never exposed through the tunnel; `remote_browser_connect` with
  `action="revoke"` disconnects and forgets every paired browser.
- `npm run test:remote-browser` (54 checks): pairing, single-use codes, local-only guards,
  tool validation and protocol round-trips against a mock extension. Adds the `ws` dependency.
  Set `SMOKE_TOOL_MODE=lite` (optionally `SMOKE_PORT`) to route all eight `remote_browser_*`
  functions and `capabilities` through the `baton` command, proving lite-mode parity.
- **Baton Lite (default tool surface):** new `MCP_TOOL_MODE=lite|full` setting, default
  `lite`. `tools/list` now exposes only `baton` and `grill_ask` (`grill_ask` only when write is
  enabled; `restricted` shows just `baton`). Every other enabled capability - remote browser,
  automation browser, files, search, git, project handoff, shell, screen, `capabilities`,
  `ping`, `help`, `grill_submit`, `grill_result` - is still registered with the same handler,
  validation, sandbox and audit, but called as `baton({command:"<name>", args:{...}})`.
  `baton({command:"help"})` returns a compact grouped catalog, `help` with
  `args:{topic:"<group>"}` a guide (remote browser pairing, grill hosts, ...) and
  `args:{topic:"<command>"}` the exact JSON args schema generated from the command's Zod
  shape (`help`/`baton_help`/`?` work as command aliases; `baton_help` is no longer a visible
  tool). `grill_ask` keeps its inline MCP Apps `_meta.ui.resourceUri` with a shortened
  description/schema; the inline form submits answers through
  `baton({command:"grill_submit", args:{session_id, answers}})`, and lite-mode grill
  instructions point to `baton` commands for submit/result. `capabilities` reports `tool_mode`,
  visible `tools` and enabled `commands`. Upfront definitions + instructions drop from ~12.8k
  tokens (45 tools) to ~0.8k tokens (~3.1k characters total, down from ~5.6k characters for the
  first 4-tool lite version); `MCP_TOOL_MODE=full` restores the full per-capability list (46
  tools).
  Instructions now tell the model to call `baton({command:"help"})` before first use and never
  guess arguments.
- **External CLI bridge (CLI-Anything-style manifest/runner):** owner-only commands
  `baton cli add <name>` (isolated venv in git-ignored `cli-envs/<name>`, pinned pip package,
  captured help), `baton cli register <name> --exe <path>` (existing executable),
  `baton cli list`, `baton cli doctor` and `baton cli remove <name> [--purge]`, stored in
  git-ignored `cli-registry.json`. The agent runs an installed alias only via
  `baton({command:"cli:<name>", args:{argv:[...]}})` (never installs packages): direct spawn
  without a shell, required non-empty argv, optional subcommand allowlist, sandbox-confined
  `cwd`, sanitized environment, timeout and output cap; disabled when shell access is off.
- `baton cli` routing in `terminal/baton.cmd` plus `terminal/baton_cli.cmd`; `baton tools` now
  prints the lite command catalog when the server is in lite mode.
- `npm run test:lite` (`scripts/smoke-lite.js`, 54 checks): 2-tool surface, compact `grill_ask`,
  inline MCP Apps resource submitting through `baton`, help catalog/guides/schemas, dispatcher
  parity, hidden-command and invalid-args errors, image passthrough (real JPEG block through
  `baton`), remote browser status, grill ask/submit/result flow with no references to hidden
  grill tools, CLI bridge allowlist/no-shell/cwd guards, rasah-takon live flip and
  restricted-mode command gating, plus the `full` fallback. `smoke-v05.js` and `smoke-takon.js`
  pin `MCP_TOOL_MODE=full`; `smoke-remote-browser.js` defaults to `full` and runs the same suite
  through `baton` with `SMOKE_TOOL_MODE=lite`; `smoke-rw.js` and `smoke-browser.js` detect lite
  mode and dispatch through `baton` so they pass in both modes.

### Fixed

- Duplicate `cloudflared` tunnels: `baton` and the watchdog could both notice "no tunnel" at the
  same instant and each start one. `Start-BatonTunnelHidden` and the watchdog now keep the oldest
  matching tunnel process and stop the extras (`Stop-BatonDuplicateTunnels` /
  `Remove-DuplicateTunnels`).
- Process ownership: `baton_end`, `baton_refresh`, `baton_stop`, `baton_health`, the watchdog,
  `status.ps1`, `start.ps1`, `update.ps1`, `rollback.ps1` and `run-all.ps1` matched any
  `node.exe` running `src/server.js` (or any PowerShell mentioning `watchdog.ps1`). They now
  require this repo's absolute script path in the command line; a legacy bare
  `node src/server.js` is only accepted when that process listens on Baton's own port.
  Baton also launches its server with the absolute path from now on.
- Pause was fought by the watchdog: while `PAUSE` exists the server answers 503 on purpose, so
  the watchdog kept "restarting" the server/tunnel every couple of minutes. It now stands by
  while paused, and `baton_health` shows `[PAUSE]` instead of "tidak menjawab".
- `baton` no longer waits 60 s for public health (or 30 s for a quick URL) when the tunnel is
  unavailable (`missing-config` / `no-cloudflared`), and it replaces a hung server process it
  owns after a short grace period instead of waiting 45 s and failing.
- `baton_refresh` is deterministic and fast again: it stops the watchdog before killing the
  server, waits for the old owned process to exit, then starts the stack itself. It no longer
  waits 25 s for a watchdog that only restarts after 3 failed 15 s ticks (and can race it).
- Server startup is serialized with a named mutex shared by `baton`, the scheduled server task
  (`start.ps1` now uses the same launcher helper) and the watchdog. Two of them deciding to
  start at once can no longer create duplicate `node` processes.
- The Playwright automation browser is cleaned up on forced stops and restarts
  (`baton_end`, `baton_refresh`, a hung-server replacement, `stop.ps1 -Hard`, `update.ps1`,
  `rollback.ps1`, `run-all.ps1`). Only Chrome/Edge/Brave/Chromium processes using Baton's
  `MCP_BROWSER_PROFILE` are stopped, so normal user browser windows stay open.
- Grill session lookup builds a token-hash-to-session-id index once instead of reading every
  session file for each form view, and the 500-file cap is gone. Latest-session lookup and
  pruning now see the whole store (batched reads), and pruning updates the index.

## 0.8.0 - 2026-12-15

### Added

- `baton version` / `baton_version`: prints the installed version, Node.js version, the repo
  folder and a one-line status (running with mode, stopped, or not configured yet).
- `baton <perintah>` subcommand syntax in the launcher (`terminal\baton.cmd`): every command can
  be written as `baton health`, `baton connect`, `baton setup`, `baton autostart off`,
  `baton stop hard`, etc., equivalent to `baton_<perintah>`. An unknown subcommand prints a
  short hint pointing at `baton help`.
- **Guided, hands-on `baton_setup`**: when run in an interactive terminal it now teaches and
  configures step by step - prerequisites checklist (with install commands for missing optional
  tools and a clear stop/instructions when Node 20+ or npm is missing), sandbox folder, access
  mode with explanations, local port, public access choice (fixed Cloudflare hostname / quick
  tunnel / local only), token handling, `.env` write, npm, PATH install, named tunnel login +
  DNS setup, then offers to start Baton and run the health check. Existing `.env` values are
  shown (never the token) and can be kept or reconfigured; the token is preserved unless
  `-NewToken` is given. Non-interactive flags (`-Root`, `-Mode`, `-Port`, `-PublicHost`,
  `-Tunnel`, `-Force`, `-SkipNpm`, `-SkipPath`, `-Start`, `-NoStart`, `-NonInteractive`, and
  `-Prompt` for scripted prompt tests) keep unattended installs working.
- **Unconfigured guidance everywhere**: `baton-common.ps1` gained `Assert-BatonConfigured`.
  Commands that need `.env` (start, health, connect, refresh, autostart, stop, resume, status,
  tools) now print what is missing (no `.env` or too-short token) and direct the user to
  `baton_setup` with a summary of what the wizard will do, instead of a bare error.

### Changed

- `baton_help` is now a concise syntax reference: prerequisites first, then the three steps
  (guided setup, start, connect) and the full list of commands in both `baton <perintah>` and
  `baton_<perintah>` forms.

## 0.7.0 - 2026-12-15

### Changed

- **Lifecycle is hidden and manual by default.** `baton` now starts the server, the tunnel and
  the watchdog as windowless background processes and returns immediately: no console window has
  to stay open. Autostart is opt-in: after a shutdown Baton stays off unless `baton_autostart`
  was run. `baton_end` stops everything and turns autostart off (`-KeepAutostart` keeps it), and
  `baton` migrates old installs by disabling the previously always-registered logon tasks.
- `baton_autostart` uses a `.baton-autostart` marker plus the scheduled tasks, disables itself
  cleanly with `-Off`, and only registers the tunnel task when a named tunnel is configured.
  `install-autostart.ps1` registers the server always and the tunnel only when it exists,
  disabling a leftover tunnel task otherwise.
- The watchdog understands named, quick **and** local-only setups: it starts the matching
  `cloudflared` mode, reads the quick-tunnel URL from its log for the public check, and keeps
  supervising the server instead of exiting when `cloudflared` or the tunnel config is missing.
- `update.ps1` and `rollback.ps1` stop the watchdog first and restart through `baton-start.ps1`,
  so the post-update stack follows the user's autostart choice instead of re-enabling tasks.
- Quick tunnel logs moved to `logs\quick-tunnel.*.log`; `baton_logs` shows both tunnel logs.

### Added

- `baton_setup` (`scripts/baton-setup.ps1`, `Setup Baton.bat`): one command for a new install -
  checks Node 20+/npm/Git/cloudflared, writes `.env` with a fresh token and sandbox root, installs
  npm dependencies, installs the terminal commands, optionally sets up the named tunnel, then
  prints the exact next steps.
- `baton_end` (`scripts/baton-end.ps1`, `terminal\baton_end.cmd`): full stop plus autostart off.
- `baton-common.ps1`: shared env/health/process/autostart helpers for every `baton_*` command.
- `baton_help` is now a short tutorial that starts with prerequisites, then setup, first start,
  connecting the AI, daily commands, autostart, grill and updates.
- Host detection for `grill_ask`: the request user agent is recorded (`Claude-User`,
  `openai-mcp/1.0.0`, `Google`), the result carries `client`, `surface`, `next_action` and
  `host_instruction`-style guidance, and Claude/ChatGPT default to the inline surface (no browser
  pop-up on the PC) while Gemini keeps the web form. `native_skipped` lists choice/multi
  questions with fewer than 2 or more than 4 options so the model asks those in text instead of
  losing them in a native picker.
- The hosted grill form submits in the background (`x-grill-ajax: 1`, JSON response), so the form
  tab keeps one history entry and closes itself back to the exact chat tab; the launcher also
  offers a click-the-button fallback when a popup is blocked.
- `baton_health` tolerates the first-request latency of the Cloudflare edge (retries with a 30s
  timeout) instead of reporting a healthy tunnel as broken, and reports autostart plus task
  state.

## 0.6.0 - 2026-12-15

### Added

- Grill tools (`grill_ask` / `grill_result` / `grill_submit`) plus a hosted form page
  (`/grill/:token`): the model composes structured questions (text, textarea, choice, multi,
  scale) and the human's answers come back through the tool calls. On MCP Apps hosts (Claude,
  ChatGPT) the form renders inline in the chat (`surface='inline'`, resource
  `ui://baton/grill-form`, submitted through the host via `grill_submit`); on hosts without
  inline UI (Gemini) `grill_ask` opens the form in the PC's default browser
  (`MCP_GRILL_OPEN_LOCAL=0` disables) and waits (`wait_seconds`, default 110, max 110), with the
  `form_url` link as timeout fallback (`grill_result` can also wait, default 60s, and without
  `session_id` it fetches the latest session, recovering from a client-side timeout). After a
  link submission the done page focuses the opener chat tab and closes itself, or stays put with
  a manual instruction when there is no opener. The hosted page is a one-question-per-screen
  wizard (Enter/Lanjut advances) whose choice/multi questions always include a custom
  "Lainnya" option; its link goes through a launcher page so the form tab closes itself and
  focus returns to the exact chat tab. `grill_ask` also returns ready-made `native_questions`
  batches plus rendering instructions so hosts with their own asking UI (Claude
  `ask_user_input_v0`, ChatGPT native radio/checkbox/input/textarea/slider components) render
  the questions natively and forward tapped answers through `grill_submit`. Sessions persist in `logs/grill-sessions/` with a
  per-session token (hash only, masked in the HTTP log) and expire after `MCP_GRILL_TTL_MS`
  (default 24h). Write-enabled modes only. Diagnosed from real client handshakes: Gemini declares
  `roots` + `sampling` (no elicitation), so the hosted page is its fallback; a probe that recorded
  `initialize` payloads has been removed again.
- Terminal commands for Windows (`scripts/install-terminal-commands.ps1` puts them on PATH):
  `baton` (start hidden via tasks/watchdog), `baton_health` (local/public/tasks/process/tool
  count), `baton_refresh`, `baton_autostart` (logon tasks + watchdog), `baton_stop` (soft pause,
  `-Hard` for a full stop), `baton_resume`, `baton_status`, `baton_logs`, `baton_tools`,
  `baton_grill`, `baton_update` / `baton_rollback`, and `baton_help` (concise in-terminal
  tutorial: prerequisites first, then step-by-step configuration).

## 0.5.2 - 2026-12-12

### Added

- CI (`.github/workflows/ci.yml`): `npm ci`, PowerShell and Node syntax checks, `test:v05`
  on every push to `main` and every pull request.
- `project_checkpoint` takes `since` (the `updated_at` from `project_open`). A checkpoint based
  on an outdated handoff is refused, so another AI's state is never silently overwritten.
- `project_open` reports how old the checkpoint is, who wrote it, and warns when it is older than
  `MCP_STALE_HOURS` or when another agent wrote within `MCP_LOCK_TTL_MS`.

### Changed

- Checkpoints are serialized per project: two simultaneous writes can no longer read the same
  `state.json` and lose one of them.
- `fs_edit` backups are pruned: `MCP_BACKUP_KEEP` (default 10) per file, plus a hard cap on
  `logs/backups`, so the folder no longer grows forever.
- Log rotation names files with date and time and retries on a collision; before, a second
  rotation on the same day failed silently and the log kept growing.
- Version bumped to 0.5.2 and tagged for update/rollback.

## 0.5.1 - 2026-12-12

### Added

- `MCP_NAME` (default `Baton`): the display name the server reports to MCP clients
  (`serverInfo.name`), in `/healthz` and in `capabilities`. The connector URL and token are
  unaffected.
- `scripts/update.ps1`: safe update path. Check-only by default, `-Apply` stops the watchdog
  first, pulls with `--ff-only`, runs `npm ci` and `test:v05`, restarts server → tunnel →
  watchdog, verifies local and public `/healthz`, and rolls back on failure. `.env` is never
  written.
- `scripts/rollback.ps1`: return to the commit saved in `logs/update-last-good.txt`, or to an
  explicit `-Commit`, with the same stop/test/restart sequence.
- `logs/update.log` records every check, apply and rollback.
- `scripts/run-tunnel.ps1`: hidden wrapper so the tunnel Scheduled Task no longer needs a visible
  `cloudflared` console window.
- `MIGRATION.md`: honest 0.4 → 0.5 diff (what improves, what is gone, how to move an existing
  install without touching `.env`).

### Changed

- The handoff board is documented as a **relay** between different AI providers: one token, one
  AI at a time, state in `<project>/.mymcp/`. There are no worker roles, no swarm and nothing to
  register. The session instructions now say so on every connection.
- `scripts/install-autostart.ps1` registers the tunnel task against `run-tunnel.ps1`.
- README: new "Updating safely" section, corrected project layout (stale
  `new-agent-token.js` entry removed, `show-endpoints.ps1` and `check-cloudflare.ps1` listed).

## 0.5.0 - 2026-12-12

### Added

- `MCP_MODE` presets (`restricted`, `standard`, `unrestricted`) with per-switch overrides.
  An unset mode starts as `restricted`.
- Handoff board: `project_open` and `project_checkpoint` keep a per-project `.mymcp/` folder
  (excluded from git through `.git/info/exclude`) so another AI can continue where one stopped.
- `screen_capture` and `browser_screenshot` return downscaled JPEG image content
  (`MCP_IMAGE_MAX_WIDTH`, `MCP_IMAGE_QUALITY`).
- `capabilities` lists the tools that are actually registered.
- `scripts/smoke-v05.js`: modes, handoff board and image results.

### Changed

- One URL, one token: the swarm hub, worker agents and `swarm_*` tools are removed.
- `screen_capture` exists only when the mode allows it, never overwrites files and no longer
  saves a PNG by default.
- `browser_screenshot` and `browser_screenshot_image` are merged into `browser_screenshot`.
- `shell_run` reads and writes UTF-8 correctly and no longer echoes the command back.
- JSON tool results are compact (no indentation); `fs_list` entries are slimmer.
- `scripts/setup.ps1` takes `-Mode` instead of the per-switch flags.

### Removed

- Swarm mode (`MCP_ENABLE_SWARM`, `SWARM_*`, `src/swarm/`, `SWARM.md`).
## 0.4.0 - 2026-11-22

### Added

- Browser automation: `browser_open`, `browser_snapshot`, `browser_action`,
  `browser_text`, `browser_tabs`, `browser_screenshot`, `browser_eval`, `browser_close`.
- Separate persistent Chrome profile, headed by default.
- Browser smoke test and deterministic fixture page.
- `browser` section in the capability manifest.

### Changed

- `playwright-core` uses the installed Chrome instead of downloading Chromium.
- Shutdown now closes the automation browser cleanly.

## 0.3.0 - 2026-10-06

### Added

- `fs_edit` with unique-match enforcement, LF/CRLF handling, dry run, backups and
  SHA-256 verification.
- `fs_restore` for `fs_edit` backups.
- `code_search` backed by ripgrep, with a Node fallback.
- `git_log` and `git_commit` (stage + commit, never push).
- `capabilities` manifest with limits and unsupported features.
- PDF text wrapper with scan detection, and Windows OCR wrapper.
- Anti-hallucination instructions sent with every MCP session.

## 0.2.0 - 2026-08-14

### Added

- `fs_write`, `fs_append`, `fs_mkdir`, `fs_move`, `fs_copy`, `fs_delete`.
- `shell_run` with timeout and a catastrophic-command blocklist.
- Audit log, rate limiting, pause switch and secret-file deny list.
- Write/shell feature flags.

## 0.1.0 - 2026-06-18

### Added

- Initial MCP server over Streamable HTTP.
- Sandboxed read-only tools: list, stat, read, search, recent.
- System information and disk usage.
- Token authentication, health endpoint and Cloudflare Tunnel launcher.
- Windows setup and smoke test.
