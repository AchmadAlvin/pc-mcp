# Changelog

All notable changes to PC MCP are documented here.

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
