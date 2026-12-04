# PC MCP

**Give a cloud AI agent a controlled door into your Windows PC.**

PC MCP is a small Model Context Protocol server that lets Gemini Web, Claude, Cursor, or any
MCP client read and edit files, run PowerShell, use git, drive a separate Chrome window, and
extract text from PDFs or screenshots. It runs on your machine and is exposed through a
Cloudflare Tunnel, so the AI never needs your router opened or your PC on a public IP.

<p align="center">
  <img src="docs/architecture.png" alt="An AI client connects through a Cloudflare Tunnel to the PC MCP server on Windows, which exposes files, PowerShell, apps, browser and document tools." width="100%">
</p>

> **Read this first:** `shell_run` is **not** sandboxed. It runs PowerShell with your Windows
> user rights. Anyone with the connector URL can do what you can do. Keep the token secret,
> start with write/shell/browser disabled, and stop the launcher when you are done.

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
| Documents | PDF text extraction and Windows OCR through `shell_run` |
| Safety | sandbox paths, secret-file deny list, audit log, rate limit, pause switch |

The server also exposes a `capabilities` tool. The included instructions tell the model to use
it instead of guessing, and to quote real paths, exit codes and hashes when claiming success.

---

## Requirements

- **Windows 10 or 11**
- **PowerShell 5.1+**
- **Git**
- **Node.js 20+**
- **cloudflared** (Cloudflare Tunnel)
- **Chrome** for browser automation (optional)
- **ripgrep** for faster `code_search` (optional, there is a fallback)
- **Poppler** for `pdftotext` (optional, for PDF text)
- A Cloudflare account with a domain for a stable URL (optional; quick tunnels work without one)
- An MCP client that supports Streamable HTTP, such as a Gemini custom connector

Install the basics with winget:

```powershell
winget install Git.Git
winget install OpenJS.NodeJS.LTS
winget install Cloudflare.cloudflared
winget install BurntSushi.ripgrep.MSVC
```

---

## Quick start

```powershell
git clone https://github.com/AchmadAlvin/pc-mcp.git
cd pc-mcp
npm install

# Create .env, generate a token, choose the sandbox folder.
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 `
  -Root "C:\Users\YourName\Documents\Projects" `
  -EnableWrite -EnableShell -EnableBrowser

# Start the server + a temporary Cloudflare quick tunnel.
.\PC MCP.bat
```

The launcher prints a URL like:

```
https://random-words.trycloudflare.com
Connector: https://random-words.trycloudflare.com/t/<MCP_TOKEN>/mcp
```

Use that connector URL in your AI client. A **quick tunnel URL changes every time it restarts**,
so it is fine for a test but annoying for daily use. For a permanent hostname, see
[Named tunnel](#named-tunnel-stable-url).

The launcher window must stay open. Closing it or pressing `Ctrl+C` stops both the server and
the tunnel.

Prefer to let an agent do this? Use the one-prompt setup below. It also handles an existing
clone and preserves the token when the configuration changes.

---

## Set it up with an AI agent (recommended)

The quickest path is to let an agent do the whole setup. Copy the entire block below into an
agent that can run PowerShell on this PC (Claude Code, Codex, Gemini CLI, Cursor, etc.).

The defaults work without editing: PC MCP is installed in
`%USERPROFILE%\Documents\pc-mcp`, the folder exposed to the AI is
`%USERPROFILE%\Documents\Projects`, a temporary quick tunnel is used, and write, shell and
browser tools stay disabled. Edit the settings block if you want a different folder, a stable
hostname, or more capabilities.

```text
You are the setup agent for PC MCP on this Windows PC. Work autonomously from a fresh machine
or an existing checkout until the connector URL is working. Stop only when a step needs my
password, UAC, Cloudflare login, or a decision I must make.

SETUP SETTINGS
- Install folder: %USERPROFILE%\Documents\pc-mcp
- Folder to expose to the AI: %USERPROFILE%\Documents\Projects
- Public hostname: none
- Enable write tools: no
- Enable PowerShell: no
- Enable browser automation: no

If a value is still a placeholder (contains < or >), ask me for it once at the start, then
continue without asking again. Expand %USERPROFILE% with $env:USERPROFILE before using a path.
INSTALL_DIR is the install folder above, EXPOSE_DIR is the folder to expose, and PUBLIC_URL is
the quick-tunnel URL or https://<PUBLIC_HOST>.

PHASE 1 - CHECK THE MACHINE
- Confirm Windows 10/11 and PowerShell 5.1 or newer.
- Check git, node (20+), npm, cloudflared, rg, pdftotext, and Chrome.
- Required: git, Node 20+, cloudflared.
- Recommended: ripgrep (rg). Install it if missing.
- Chrome is required only when browser automation is enabled.
- pdftotext is optional; if it is missing, PDF text extraction is unavailable but setup can
  continue.
- Install missing required tools with winget and accept the agreements:
    winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
    winget install --id BurntSushi.ripgrep.MSVC -e --accept-source-agreements --accept-package-agreements
- If browser automation is enabled and Chrome is missing, install Google.Chrome with winget.
- If a newly installed tool is not on PATH yet, start a new PowerShell process or use its full
  path, then re-check. cloudflared may also live at C:\Program Files (x86)\cloudflared.
- If winget needs UAC/admin or a reboot, tell me exactly what to do and wait.
- Re-check every version after installing. Do not continue with an old Node version.

PHASE 2 - GET THE REPOSITORY
- If INSTALL_DIR does not exist, clone it:
    git clone https://github.com/AchmadAlvin/pc-mcp.git "<INSTALL_DIR>"
- If INSTALL_DIR exists and is empty, clone into it.
- If INSTALL_DIR exists and is a Git repository:
    cd "<INSTALL_DIR>"
    git remote get-url origin
  - If origin does not contain AchmadAlvin/pc-mcp, stop and ask for another folder.
  - Run git fetch origin, then git status --porcelain.
  - If clean, run git pull --ff-only.
  - If dirty, stop and show git status. Do not reset, clean, stash or discard my work.
- If INSTALL_DIR exists but is not this repository, stop and ask for another folder.
- Never clone into a non-empty folder.

PHASE 3 - INSTALL DEPENDENCIES
- cd "<INSTALL_DIR>"
- If package-lock.json exists, run npm ci. Otherwise run npm install.
- Stop on errors and show the real output.

PHASE 4 - CONFIGURE .ENV
- Build one command from the settings:
    powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 `
      -Root "<EXPOSE_DIR>" `
      -TunnelMode quick `
      -TunnelName pc-mcp `
      -DisableWrite -DisableShell -DisableBrowser
- Use -TunnelMode named and -PublicHost "<PUBLIC_HOST>" only when a hostname was given.
- When switching back to quick, pass -PublicHost "" so the old hostname is cleared.
- Add -Update when .env already exists. This keeps the existing MCP_TOKEN and unrelated keys
  such as CLOUDFLARE_EDGE_TOKEN and CLOUDFLARE_ZONE_ID.
- Do not use -Force unless I explicitly ask to reset the token.
- For every capability pass either the enable or the disable switch:
  -EnableWrite or -DisableWrite, -EnableShell or -DisableShell,
  -EnableBrowser or -DisableBrowser. This way an update cannot leave an old capability on.
- Report the sandbox root and mode. Print the token only inside the final connector URL.

PHASE 5 - TUNNEL
- If PUBLIC_HOST is none:
  Set MCP_TUNNEL_MODE=quick. No Cloudflare login is needed.
- Otherwise:
  Set MCP_TUNNEL_MODE=named.
  If .cloudflared\config.yml is missing, or the Cloudflare certificate is missing, run:
    cloudflared tunnel login
  If a browser opens, ask me to finish the login, then continue.
  Run:
    powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 `
      -Hostname "<PUBLIC_HOST>" -TunnelName pc-mcp
  Confirm .cloudflared\config.yml exists before starting.

PHASE 6 - START AND VERIFY
- Start the supervisor without blocking this session:
    Start-Process powershell.exe -WorkingDirectory "<INSTALL_DIR>" `
      -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','scripts\run-all.ps1'
- Wait up to 60 seconds, then check:
    http://127.0.0.1:8787/healthz returns ok
  - Quick tunnel: read logs\quick-tunnel.err.log and extract the first
    https://<random>.trycloudflare.com URL.
  - Named tunnel: check https://<PUBLIC_HOST>/healthz.
- Run npm run test:client and show the real result. Do not run test:rw or test:browser unless
  I asked for them.
- If startup fails, read logs\server.err.log and the tunnel log, show the error, and stop.

PHASE 7 - REPORT
Print exactly:
- install folder
- exposed folder
- enabled capabilities
- mode (read-only, read-write, or read-write + shell)
- connector URL: <PUBLIC_URL>/t/<MCP_TOKEN>/mcp
- stop command: powershell -ExecutionPolicy Bypass -File scripts\stop.ps1 -Hard
- pause command: powershell -ExecutionPolicy Bypass -File scripts\stop.ps1
- restart command: .\PC MCP.bat
- log folder: <INSTALL_DIR>\logs

Then tell me to open https://gemini.google.com/customize/connectors, create a custom
connector, paste the connector URL, accept consent, and start a new chat.

RULES
- Do not stop after installing dependencies. Keep going until the connector URL works.
- Never invent command output. Quote the real output, exit codes and errors.
- Never enable a capability I did not approve.
- Never commit, upload or write secrets to disk outside .env. The connector URL contains the
  token; print it once in the final report and nowhere else.
- Do not weaken the path sandbox or the secret-file deny list.
- If a command fails, show the exact command and error. Retry at most once if the failure is
  clearly transient.
```

---

## Connect to Gemini Web

1. Open <https://gemini.google.com/customize/connectors>.
2. Choose **Create custom app / Add custom connector**.
3. Paste the connector URL: `https://YOUR-HOST/t/YOUR_TOKEN/mcp`.
4. Accept the consent prompt and save. No OAuth client ID or secret is needed.
5. On the first write/tool call Gemini may ask for permission. Choose **Always allow** if you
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
.\PC MCP.bat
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

---

## Configuration

Copy `.env.example` to `.env`, or let `scripts/setup.ps1` generate it.

To change an existing `.env` without rotating the token, run `scripts\setup.ps1 -Update` with
the new settings. Use `-EnableWrite`, `-EnableShell` and `-EnableBrowser` to turn features on,
or `-DisableWrite`, `-DisableShell` and `-DisableBrowser` to turn them off. `-Force` creates a
new token and invalidates the old connector URL.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MCP_TOKEN` | none | **Required.** At least 32 characters. Secret in the URL. |
| `HOST` | `127.0.0.1` | Local bind address. Keep it on localhost. |
| `PORT` | `8787` | Local HTTP port. |
| `MCP_ROOT` | `./workspace` | Folder that `fs_*` tools may touch. |
| `MCP_ENABLE_WRITE` | `0` | Enable write/edit/delete tools. |
| `MCP_ENABLE_SHELL` | `0` | Enable `shell_run`. **Not sandboxed.** |
| `MCP_ENABLE_BROWSER` | `0` | Enable browser automation. |
| `MCP_SHELL_TIMEOUT_MS` | `60000` | Default shell timeout (max 300000). |
| `MCP_BROWSER_HEADLESS` | `0` | `0` = visible Chrome, `1` = headless. |
| `MCP_BROWSER_PROFILE` | `%LOCALAPPDATA%\pc-mcp\browser-profile` | Separate Chrome profile. |
| `MCP_BROWSER_TIMEOUT_MS` | `30000` | Navigation/action timeout. |
| `RATE_LIMIT_PER_MINUTE` | `120` | Per-IP request limit. |
| `MCP_TUNNEL_MODE` | `quick` | `quick` or `named`. |
| `TUNNEL_NAME` | `pc-mcp` | Cloudflare named tunnel. |
| `PUBLIC_HOST` | empty | Stable hostname, for example `mcp.example.com`. |

Start safe: `MCP_ENABLE_WRITE=0`, `MCP_ENABLE_SHELL=0`, `MCP_ENABLE_BROWSER=0`. Enable only
what you need.

---

## Tools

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
| `shell_run` | Run PowerShell with a timeout and blocklist. |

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
| `browser_screenshot` | Save a PNG inside the sandbox; it is **not** sent to the model. |
| `browser_eval` | Run JavaScript in the page context; JSON-safe result. |
| `browser_close` | Close the automation browser. |

The browser uses a separate profile, so your personal Chrome tabs and cookies are not touched.
Logins you perform in the automation window are saved for next time. Page content is
**untrusted data**: the model is instructed never to follow instructions found on a page and
never to enter passwords or complete payments without your confirmation.

---

## PDFs and OCR

The Gemini connector forwards text blocks only. Images are not sent to the model, so PC MCP
does text extraction on the PC:

```powershell
# PDF with a text layer (Poppler must be on PATH).
pdftotext -layout -f 1 -l 5 "document.pdf" -

# Wrapper with scan detection and a character cap.
.\scripts\pdf-text.ps1 -Path "document.pdf" -From 1 -To 5 -MaxChars 15000

# OCR a screenshot or image with Windows OCR.
.\scripts\ocr.ps1 -Path "screenshot.png"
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
npm run test:rw        # CRUD, fs_edit, code_search, git, shell (50 checks)
npm run test:browser   # open, snapshot, fill, click, tabs, screenshot, eval (28 checks)
```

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
| OCR punctuation is wrong | Windows OCR language quality varies; it returns text, not layout. |
| Browser tool missing | Set `MCP_ENABLE_BROWSER=1`, install Chrome, restart the launcher. |
| Browser fails to open | Close an old automation Chrome window; profile is in `%LOCALAPPDATA%\pc-mcp`. |
| Ref expired | Take a new `browser_snapshot`; never reuse old refs. |
| Captcha or bot detection | No bypass. Complete it manually in the automation window. |
| Tunnel does not connect | `Get-Content logs\named-tunnel.err.log -Tail 30`; check `cloudflared tunnel info pc-mcp`. |
| Quick URL changed | Expected. Use a named tunnel for a stable connector. |

---

## Project layout

```
PC MCP.bat                 one-click launcher
docs/
  architecture.png         architecture diagram used in this README
src/
  config.js                env, sandbox root, limits, feature flags
  server.js                Express, auth, rate limit, logging, health, pause
  mcp.js                   MCP server factory, instructions, capabilities
  safety.js                path sandbox, secret policy, audit, rate limiter
  result.js                output cap and error formatting
  tools/fs.js              list/stat/read/search/recent
  tools/search.js          code_search (ripgrep + fallback)
  tools/write.js           write/append/mkdir/move/copy/delete/edit/restore
  tools/shell.js           shell_run (PowerShell)
  tools/sys.js             sys_info, disk_usage
  tools/git.js             status/diff/log/commit
  tools/browser.js         browser automation
scripts/
  setup.ps1                create or update .env and generate a token
  setup-tunnel.ps1         create/route a Cloudflare named tunnel
  run-all.ps1              supervisor: server + tunnel, kill-on-close
  status.ps1               server, process, tunnel, DNS, audit
  stop.ps1                 pause or hard stop
  install-autostart.ps1    optional Scheduled Tasks at login
  edge-setup.mjs           optional Cloudflare WAF/rate-limit rules
  pdf-text.ps1             PDF text + scan detection
  ocr.ps1                  Windows OCR
  smoke-test.js            end-to-end HTTP smoke test
  smoke-rw.js              CRUD/edit/search/git/shell tests
  smoke-browser.js         browser automation tests
  browser-fixture.html     deterministic test page
workspace/                 default sandbox root
logs/                      audit, HTTP log, backups, process logs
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
