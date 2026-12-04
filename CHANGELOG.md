# Changelog

All notable changes to PC MCP are documented here.

## Unreleased

### Added

- `scripts/setup.ps1 -Update` to change settings while keeping the existing `MCP_TOKEN`.
- Architecture diagram and a one-prompt agent setup guide in the README.

## 0.4.0 - 2026-11-28

### Added

- Browser automation: `browser_open`, `browser_snapshot`, `browser_action`,
  `browser_text`, `browser_tabs`, `browser_screenshot`, `browser_eval`, `browser_close`.
- Separate persistent Chrome profile, headed by default.
- Browser smoke test and deterministic fixture page.
- `browser` section in the capability manifest.

### Changed

- `playwright-core` uses the installed Chrome instead of downloading Chromium.
- Shutdown now closes the automation browser cleanly.

## 0.3.0 - 2026-11-12

### Added

- `fs_edit` with unique-match enforcement, LF/CRLF handling, dry run, backups and
  SHA-256 verification.
- `fs_restore` for `fs_edit` backups.
- `code_search` backed by ripgrep, with a Node fallback.
- `git_log` and `git_commit` (stage + commit, never push).
- `capabilities` manifest with limits and unsupported features.
- PDF text wrapper with scan detection, and Windows OCR wrapper.
- Anti-hallucination instructions sent with every MCP session.

## 0.2.0 - 2026-10-24

### Added

- `fs_write`, `fs_append`, `fs_mkdir`, `fs_move`, `fs_copy`, `fs_delete`.
- `shell_run` with timeout and a catastrophic-command blocklist.
- Audit log, rate limiting, pause switch and secret-file deny list.
- Write/shell feature flags.

## 0.1.0 - 2026-10-05

### Added

- Initial MCP server over Streamable HTTP.
- Sandboxed read-only tools: list, stat, read, search, recent.
- System information and disk usage.
- Token authentication, health endpoint and Cloudflare Tunnel launcher.
- Windows setup and smoke test.
