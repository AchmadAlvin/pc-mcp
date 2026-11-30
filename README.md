# PC MCP

A Model Context Protocol server for Windows, served over HTTP.

PC MCP lets an MCP client list and read files inside a sandbox folder on your PC.


---

## What it can do

| Area | Tools |
| --- | --- |
| Read files | list, stat, read, search, recent files, SHA-256 |
| Write files | write, append, mkdir, move, copy, delete, precise edit, restore backup |
| Code search | ripgrep search with globs, context, case and literal modes |
| Shell | PowerShell with timeout and a catastrophic-command blocklist |
| Git | status, diff, log, stage + commit (never push) |
| Browser | open, snapshot, click/fill/press/select, read text, tabs, screenshot, JS eval |
| Documents | PDF text extraction and Windows OCR through shell_run |
| Safety | sandbox paths, secret-file deny list, audit log, rate limit, pause switch |


---

## Requirements

- Windows 10 or 11
- Node.js 20+
- cloudflared (Cloudflare Tunnel)
- Chrome for browser automation (optional)
- ripgrep for faster code_search (optional, there is a fallback)
- Poppler for pdftotext (optional, for PDF text)
- A Cloudflare account with a domain for a stable URL (optional)
- An MCP client that supports Streamable HTTP, such as a Gemini custom connector


---

## Quick start

```powershell
git clone https://github.com/YOUR-NAME/pc-mcp.git
cd pc-mcp
npm install

# Create .env, generate a token, choose the sandbox folder.
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 `
  -Root "C:\Users\YourName\Documents\Projects" `
  -EnableWrite -EnableShell

# Start the server + a temporary Cloudflare quick tunnel.
.\PC MCP.bat
```

The launcher prints a URL like:

```
https://random-words.trycloudflare.com
Connector: https://random-words.trycloudflare.com/t/<MCP_TOKEN>/mcp
```


---

## Connect to Gemini Web

1. Open https://gemini.google.com/customize/connectors.
2. Choose Create custom app / Add custom connector.
3. Paste the connector URL: https://YOUR-HOST/t/YOUR_TOKEN/mcp.
4. Accept the consent prompt and save.
5. On the first tool call Gemini may ask for permission.

The connector URL contains the token. Treat it like a password for your PC.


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

### Write and shell

| Tool | Purpose |
| --- | --- |
| `fs_write` | Create or overwrite a text file. |
| `fs_append` | Append text. |
| `fs_mkdir` | Create a folder. |
| `fs_move` | Move or rename. |
| `fs_copy` | Copy a file or folder. |
| `fs_delete` | Permanent delete; needs confirm=true. |
| `fs_edit` | Replace an exact unique string, with backup and SHA-256 verification. |
| `fs_restore` | Restore a file from an fs_edit backup. |
| `git_commit` | Stage and commit; never pushes. |
| `shell_run` | Run PowerShell with a timeout and blocklist. |


---

### Browser

| Tool | Purpose |
| --- | --- |
| `browser_open` | Open a URL, return title and text preview. |
| `browser_snapshot` | Interactive elements with refs e1, e2, ... |
| `browser_action` | Click, fill, press, select, hover, scroll by ref. |
| `browser_text` | Visible page text. |
| `browser_tabs` | List, open, select or close tabs. |
| `browser_screenshot` | Save a PNG inside the sandbox. |
| `browser_eval` | Run JavaScript in the page context. |
| `browser_close` | Close the automation browser. |


---

## PDFs and OCR

The connector forwards text blocks only. PC MCP extracts text on the PC:

```powershell
pdftotext -layout -f 1 -l 5 "document.pdf" -
.\scripts\pdf-text.ps1 -Path "document.pdf" -From 1 -To 5
.\scripts\ocr.ps1 -Path "screenshot.png"
```

A scanned PDF has no text layer. Render its pages to images first, then run OCR.


---

## Security model

- **Path sandbox:** fs_* tools are resolved inside MCP_ROOT; absolute paths, .., UNC paths
  and junctions/symlinks that escape the root are rejected.
- **Secret deny list:** .env, .ssh, .aws, id_rsa, *.pem/key/pfx/p12/kdbx, credentials and
  browser cookie stores are blocked.
- **Shell is not sandboxed:** shell_run runs with your user rights. The blocklist is not a
  security boundary.
- **Auth:** 32-byte token via /t/:token/mcp, Authorization: Bearer or x-mcp-token.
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

## Tests

With the server running locally:

```powershell
npm run test:client
npm run test:rw
```


---

## Named tunnel (stable URL)

A quick tunnel is enough to try PC MCP. For a URL that survives restarts:

```powershell
cloudflared tunnel login
powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 `
  -Hostname mcp.example.com `
  -TunnelName pc-mcp
```

The script creates the tunnel if needed, routes DNS and writes .cloudflared/config.yml.


---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| 404 from the tunnel | Token in the URL is wrong or rotated. |
| 503 | A PAUSE file exists, or the server is stopped. |
| shell_run timed out | Increase timeout_ms or MCP_SHELL_TIMEOUT_MS. |
| fs_edit says matches N times | Add surrounding context. |
| PDF text is empty | Likely a scanned PDF; render pages and run OCR. |
| Browser tool missing | Set MCP_ENABLE_BROWSER=1 and restart. |


---

## Project layout

```
src/       server, config, safety, tools
scripts/   setup, launcher, tests, PDF and OCR
workspace/ default sandbox root
```

## License

MIT. See [LICENSE](LICENSE).

