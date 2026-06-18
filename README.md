# PC MCP

Early development version of a Model Context Protocol server for Windows.

The server exposes a sandboxed folder over HTTP so an MCP client can list and read files.
Write, shell, git and browser tools are not implemented yet.

## Status

- [x] MCP server over Streamable HTTP
- [x] Token authentication
- [x] Sandboxed read-only file tools
- [x] System and disk information
- [ ] Write tools
- [ ] Shell tool
- [ ] Git tools
- [ ] Browser automation

## Run

```powershell
npm install
copy .env.example .env
npm start
```

This file will be expanded as the project grows.
