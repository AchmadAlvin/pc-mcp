# PC MCP

A Model Context Protocol server for Windows, served over HTTP.

PC MCP lets an MCP client list and read files inside a sandbox folder on your PC.
The default folder is `./workspace` and can be changed with `MCP_ROOT`.


---

## What it can do

| Area | Tools |
| --- | --- |
| Read files | list, stat, read, search, recent files, SHA-256 |
| System | hostname, OS, CPU, RAM, uptime, disk usage |
| Safety | sandbox paths, secret-file deny list |


---

## Requirements

- Windows 10 or 11
- Node.js 20+
- An MCP client that supports Streamable HTTP


---

## Quick start

```powershell
npm install
copy .env.example .env
npm start
```

The server listens on http://127.0.0.1:8787. The connector URL is
http://127.0.0.1:8787/t/<MCP_TOKEN>/mcp.


---

## Tools

| Tool | Purpose |
| --- | --- |
| `ping` | Health check and current mode. |
| `sys_info` | Hostname, OS, CPU, RAM, uptime. |
| `disk_usage` | Free/total space per drive. |
| `fs_list` | List a folder. |
| `fs_stat` | File metadata, optional SHA-256. |
| `fs_read` | Read UTF-8 text. |
| `fs_search` | Search text or regex. |
| `fs_recent` | Recently modified files. |


---

## Security model

- **Path sandbox:** fs_* tools are resolved inside MCP_ROOT; absolute paths, .., UNC paths
  and junctions/symlinks that escape the root are rejected.
- **Secret deny list:** .env, .ssh, .aws, id_rsa, *.pem/key/pfx/p12/kdbx, credentials and
  browser cookie stores are blocked.
- **Shell is not sandboxed:** shell_run runs with your user rights. The blocklist is not a
  security boundary.
- **Auth:** 32-byte token via /t/:token/mcp, Authorization: Bearer or x-mcp-token.
  Rotate it with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
- **Audit:** every tool call is written to logs/audit.jsonl.
- **Pause switch:** create a PAUSE file in the repo root to reject all requests with 503.


---

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_TOKEN` | none | Required. At least 32 characters. |
| `HOST` | 127.0.0.1 | Local bind address. |
| `PORT` | 8787 | Local HTTP port. |
| `MCP_ROOT` | ./workspace | Folder that fs_* tools may touch. |
| `MCP_ENABLE_WRITE` | 0 | Enable write/edit/delete tools. |
| `MCP_ENABLE_SHELL` | 0 | Enable shell_run. Not sandboxed. |
| `RATE_LIMIT_PER_MINUTE` | 120 | Per-IP request limit. |


---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| 404 from the tunnel | Token in the URL is wrong or rotated. |
| 503 | A PAUSE file exists, or the server is stopped. |
| shell_run timed out | Increase timeout_ms or MCP_SHELL_TIMEOUT_MS. |
| fs_edit says matches N times | Add surrounding context. |
| PDF text is empty | Likely a scanned PDF; render pages and run OCR. |


---

## License

MIT. See [LICENSE](LICENSE).

