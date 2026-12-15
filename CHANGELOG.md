# Changelog

All notable changes to PC MCP are documented here.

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
