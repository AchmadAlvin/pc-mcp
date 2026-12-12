# Changelog

All notable changes to PC MCP are documented here.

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
