# PC MCP

A Model Context Protocol server for Windows, served over HTTP.

## Status

- [x] MCP over Streamable HTTP
- [x] Token authentication
- [x] Sandboxed read-only file tools
- [ ] Write tools
- [ ] Shell
- [ ] Git
- [ ] Browser automation

## Run

```powershell
npm install
copy .env.example .env
npm start
```

Set `MCP_TOKEN` and `MCP_ROOT` in `.env` before starting.
