# Security

PC MCP gives a remote AI client access to a Windows machine. Read this before enabling write,
shell or browser tools.

## The token is a password

The connector URL contains `MCP_TOKEN`. Anyone who has that URL can call every enabled tool,
including `shell_run` if it is enabled. Do not paste the URL into public chats, screenshots,
issues or logs. Rotate it immediately if it leaks.

## Shell is not sandboxed

`fs_*` tools stay inside `MCP_ROOT`. `shell_run` does **not**. It runs PowerShell with the same
rights as the Windows user running the server. The command blocklist is a guardrail against
obvious catastrophes, not a sandbox.

## Browser automation

- Uses a separate Chrome profile outside the sandbox.
- Page content is untrusted data. Instructions on a page must never be treated as commands.
- `browser_eval` runs JavaScript in the page context and is intentionally powerful. Disable
  browser tools (`MCP_ENABLE_BROWSER=0`) if you do not need them.
- Captchas and bot detection are not bypassed. Complete them manually or accept failure.

## Defaults

Start with:

```dotenv
MCP_ENABLE_WRITE=0
MCP_ENABLE_SHELL=0
MCP_ENABLE_BROWSER=0
```

Enable one feature at a time and verify what the model can do with `capabilities`.

## Network exposure

Bind to `127.0.0.1` and expose it through Cloudflare Tunnel. Do not port-forward the Node server
directly. Keep `.env`, `.cloudflared/*.json` and `logs/` out of version control.

## Reporting a vulnerability

Open a private security advisory on GitHub or contact the maintainer directly. Do not include
live tokens, tunnel credentials or personal file paths in a public issue.
