# PC MCP

A Model Context Protocol server for Windows, served over HTTP.

PC MCP lets an MCP client list and read files inside a sandbox folder on your PC.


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

## License

MIT. See [LICENSE](LICENSE).

