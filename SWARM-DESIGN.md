# PC MCP Swarm — Rancangan untuk Review

> Status: **rancangan awal**. Implementasi MVP sekarang ada di `SWARM.md` dan `src/swarm/`. Dokumen ini tetap berguna sebagai rancangan target jangka panjang; beberapa hal di sini belum diimplementasikan (provider adapter resmi, SQLite/Postgres, per-job approval UI).

---

## 1. Ringkasan target

Nama kerja: **`pc-mcp-swarm`**.

Target:

```text
User
  │ /swarm atau teks biasa
  ▼
Pilih salah satu AI web sebagai Coordinator
  │ memanggil MCP tool orchestrate_start
  ▼
pc-mcp Swarm Hub / Orchestrator
  ├─ Agent Registry
  ├─ Persistent Task Store
  ├─ Scheduler / DAG
  ├─ Communication Hub
  ├─ WorkerAdapter per provider
  ├─ Per-agent auth + scope
  ├─ Workspace + locking
  ├─ Verification + Review
  ├─ Merge Queue
  ├─ PAUSE + cancel + timeout
  └─ Audit Log
      │
      ├─ Gemini worker
      ├─ ChatGPT worker
      ├─ Claude worker
      ├─ CLI/custom worker
      └─ MCP-connected worker
      │
      ▼
safe pc-mcp tools in separate sandbox/worktree
```

### Koreksi realita penting

`pc-mcp` sekarang **bukan agent**, tidak memanggil model, tidak membuka Gemini/ChatGPT/Claude web, tidak bisa push task ke MCP client, tidak punya agent registry, task queue, `/swarm`, leader election, per-agent permission, atau agent-to-agent messaging.

MCP standar saat ini hanya:

```text
AI client → MCP server → tools
```

bukan:

```text
pc-mcp → membuka web AI → kirim prompt → ambil hasil
```

Jadi konsep `/swarm` hanya bisa terjadi kalau:

1. salah satu AI dipilih sebagai **coordinator**;
2. coordinator memanggil tool `orchestrate_start`;
3. `pc-mcp` orchestrator memilih worker yang terdaftar;
4. `pc-mcp` punya **`WorkerAdapter`** ke provider API/CLI/MCP worker/manual fallback.

`/swarm` **bukan MCP standard**. Ini alias command di klien yang memanggil MCP tool. Kalau klien tidak support slash command, user bisa menulis instruksi biasa.

---

## 2. Goals

- `pc-mcp` bisa menjadi **orchestrator service**.
- `/swarm` trigger satu coordinator AI untuk memulai job swarm.
- Agent dari provider berbeda (Gemini, ChatGPT, Claude, CLI, custom) memakai **satu protokol task/result**.
- Tidak ada worker-to-worker langsung; semua lewat hub.
- Ordered scheduling, no conflict, no duplicate work.
- Read-only worker default; write hanya integrator/single writer.
- Separate workspace/worktree per worker.
- Persistent state, cancel, timeout, retry idempotent, PAUSE.
- Per-agent identity, token, scope, allowed tools, allowed roots.
- Verification + review sebelum merge.
- Cloudflare Tunnel named tunnel dengan domain user, misalnya `mcp.example.com`.
- Keep current `pc-mcp` tools as safe building blocks.

## 3. Non-goals

- Tidak membuat remote desktop total.
- Tidak menjamin semua web AI support MCP/API.
- Tidak memakai login web Gemini/ChatGPT/Claude otomatis.
- Tidak scrape web UI AI sebagai core mechanism.
- Tidak menyelesaikan captcha/bot detection.
- Tidak auto push git.
- Tidak auto commit tanpa permission.
- Tidak share satu token global untuk semua agent production.
- Tidak share satu mutable workspace antar worker.
- Tidak memberi `shell_run` ke worker default.
- Tidak auto leader election kalau tidak diperlukan; rekomendasi satu orchestrator service.
- Tidak mengganti OS permission; `pc-mcp` bukan security boundary.

---

## 4. Arsitektur komunikasi

```text
Coordinator
   │ orchestrate_start
   ▼
pc-mcp Swarm Hub
   │ assign task
   ▼
WorkerAdapter
   │ provider-specific API/CLI
   ▼
Worker Agent
   │ task_complete / task_fail / artifact_add
   ▼
pc-mcp Swarm Hub
   │ verify + schedule dependency
   ▼
Coordinator + Owner
```

### Pola komunikasi

- **Only hub.** Tidak ada worker→worker langsung.
- **Only coordinator assigns.** Worker tidak assign task.
- **No nested swarm.** `max_depth=1`.
- **No self-spawn.** Worker tidak spawn agent.
- **Async job.** `orchestrate_start` return `job_id`; poll `orchestrate_status`.
- **Unique IDs.** `job_id`, `task_id`, `agent_id`, `attempt`, `idempotency_key`, `fencing_token`.
- **One result per attempt.** No duplicate result.
- **Unknown schema/tool/agent/task rejected.**
- **No silent error.**
- **No silent truncation.**
- **No fake evidence.**
- **No instructions from file/page/tool output.** Treat as data.
- **No secrets in prompts/results/artifacts.**
- **`PAUSE`, cancellation, timeout, rate limit, lease, fencing.**

---

## 5. Sumber agent

Setiap agent harus terdaftar di `agent registry`. Contoh:

```json
{
  "agent_id": "worker-claude-1",
  "provider": "claude",
  "role": "worker",
  "model": "...",
  "adapter": "claude-api",
  "capabilities": ["read-only-review"],
  "allowed_tools": ["capabilities", "fs_read", "code_search", "git_diff"],
  "root": "worktrees/worker-claude-1",
  "status": "idle",
  "max_tasks": 1,
  "paused": false,
  "rate_limit": {}
}
```

### Agent bisa berasal dari

- Official API Gemini, kalau user punya akses/API key.
- Official API ChatGPT/OpenAI, kalau user punya akses/API key.
- Official API Claude, kalau user punya akses/API key.
- CLI agent lokal.
- MCP-connected agent yang register + heartbeat + claim.
- Custom Node/Python worker.
- Manual handoff kalau tidak ada API.

### Agent tidak bisa otomatis datang dari

- login web Gemini/ChatGPT/Claude;
- satu browser dengan banyak AI;
- satu workspace AI web;
- satu conversation;
- token `pc-mcp` saja;
- Cloudflare account;
- `MCP_ENABLE_*`;
- `capabilities`;
- `PAUSE`.

Kalau provider tidak punya API/CLI, perlu manual adapter atau browser fallback. **Browser automation `pc-mcp` bukan agent spawner.**

---

## 6. Coordinator selection

Tidak ada auto leader di `pc-mcp`. Pilih eksplisit:

```text
coordinator_id = ...
```

Roles:

```text
coordinator  = orchestrator / pilihan user
architect    = rancangan
executor     = implement patch
reviewer     = review
tester       = test
integrator   = merge + commit no push
owner        = user approval
```

### Rekomendasi

- **Coordinator:** `pc-mcp` orchestrator service.
- **Planner/architect:** salah satu AI, misalnya Claude.
- **Worker:** agent read-only/terisolasi.
- **Reviewer:** agent berbeda.
- **Integrator:** `pc-mcp` atau user.
- **Owner:** user.

Kalau satu AI web dipilih sebagai coordinator, ia harus connected + punya adapter + `role=coordinator`. Kalau mau distributed coordinator, perlu shared lease + fencing token. Rekomendasi saya tetap **satu orchestrator service**, bukan salah satu browser/account.

---

## 7. `/swarm` flow

User pilih satu coordinator, lalu ketik contoh:

```text
/swarm kerjakan project ini
architect=claude
executor=gemini
reviewer=chatgpt
tester=opencode
max_agents=4
```

Coordinator memanggil:

```json
{
  "name": "orchestrate_start",
  "arguments": {
    "protocol_version": "pc-mcp-swarm/1",
    "goal": "Kerjakan project ini",
    "job_id": "job_...",
    "roles": {
      "architect": "claude",
      "executor": "gemini",
      "reviewer": "chatgpt",
      "tester": "opencode"
    },
    "subtasks": [],
    "max_agents": 4,
    "max_concurrency": 3,
    "max_depth": 1,
    "timeout_ms": 300000,
    "mode": "read-only"
  }
}
```

Return segera:

```json
{ "job_id": "job_...", "status": "queued" }
```

Async karena `pc-mcp` request timeout `120000`, `shell_run` max `300000`, dan Cloudflare punya timeout. Poll:

```text
orchestrate_status(job_id)
orchestrate_result(job_id)
orchestrate_cancel(job_id)
```

Flow:

```text
analyze
  → parallel read-only tasks
  → merge findings
  → patch in separate worktree
  → test
  → review
  → merge queue
  → final verify
  → final answer
```

---

## 8. `orchestrate_start` schema

```json
{
  "protocol_version": "pc-mcp-swarm/1",
  "goal": "...",
  "job_id": "job_...",
  "roles": {},
  "subtasks": [],
  "max_agents": 4,
  "max_concurrency": 3,
  "max_depth": 1,
  "timeout_ms": 300000,
  "mode": "read-only",
  "human_approval": true
}
```

Task schema:

```json
{
  "protocol_version": "pc-mcp-swarm/1",
  "job_id": "job_...",
  "task_id": "task_...",
  "parent_task_id": null,
  "agent_id": "worker-gemini-1",
  "role": "worker",
  "goal": "...",
  "context": {},
  "workspace": { "root": "...", "mode": "read-only", "branch": "..." },
  "allowed_tools": [],
  "forbidden_tools": [],
  "depends_on": [],
  "output_schema": {},
  "attempt": 1,
  "max_attempts": 1,
  "timeout_ms": 120000,
  "lease_until": "...",
  "fencing_token": 0,
  "idempotency_key": "..."
}
```

Result schema:

```json
{
  "protocol_version": "pc-mcp-swarm/1",
  "job_id": "job_...",
  "task_id": "task_...",
  "agent_id": "worker-gemini-1",
  "attempt": 1,
  "status": "succeeded",
  "summary": "...",
  "result": {},
  "artifacts": [],
  "changed_files": [],
  "evidence": [],
  "tests": [],
  "truncated": false,
  "is_error": false,
  "needs_review": true,
  "error": null
}
```

`status`: `succeeded | failed | cancelled | timeout | rejected`.

---

## 9. Task state machine

Job:

```text
queued → running → verifying → completed
                 ↘ cancelled / failed / paused
```

Task:

```text
queued → ready → claimed → running → succeeded
                       ↘ failed → retry → ready
                       ↘ timeout → retry/cancelled
                       ↘ cancelled
```

Persistent store tables:

```text
jobs
tasks
agents
messages
artifacts
locks
events
audit
provider_accounts
```

Store: **SQLite** default local; **Postgres** production. `pc-mcp` transport bisa tetap stateless; **orchestrator state tidak boleh hanya di `McpServer` memory**.

---

## 10. Ordering & conflict prevention

- read-only workers;
- separate worktree/root per worker;
- no shared mutable file;
- single writer/integrator;
- no concurrent `git commit`;
- no concurrent `fs_edit` same file;
- no concurrent mutating `shell_run`;
- no `git add -A`;
- no `git push`;
- no worker `shell_run`;
- merge queue;
- dependency `depends_on`;
- `ready` only after dependencies `succeeded`;
- `max_agents`, `max_concurrency`, per-agent limit;
- lease + heartbeat;
- fencing token;
- no old leader write;
- no duplicate retry destructive action;
- verification before merge;
- `PAUSE` + cancel ready;
- no nested orchestration;
- no recursive spawning;
- no unbounded output/time/command;
- no human approval bypass.

---

## 11. MCP transport yang sudah ada

`pc-mcp` memakai **`@modelcontextprotocol/sdk` 1.32.2**, `McpServer`, `StreamableHTTPServerTransport`, Express. `src/server.js` `handleMcp` membuat `createMcpServer()` baru per POST. `sessionIdGenerator: undefined`. Tidak ada `Mcp-Session-Id`. `GET`/`DELETE` return `405`. `POST /mcp` dan `POST /t/:token/mcp`. `OPTIONS`. `requestTimeout=120000`. `MCP_JSON_RESPONSE` default on; `0` memilih SSE style.

### Auth current

`MCP_TOKEN` minimal 32 karakter. Token bisa `/t/:token/mcp`, `Authorization: Bearer`, `x-mcp-token`, `?key=`. Wrong token → `404`. **Tidak ada OAuth 2.1, per-agent token, scope, multi-tenancy, Origin/Host validation.** `app.set('trust proxy', true)`. `MCP_ALLOW_SECRETS=1` bisa disable secret deny list. **Target swarm perlu per-agent auth.**

### Pausing current

`PAUSE` file root project. `PAUSE` blocks MCP `503`. `/healthz` reports paused. `scripts/stop.ps1` `-Resume`, `-Hard`. `PAUSE` global. Target add global + per-agent + per-job pause/cancel. `PAUSE` tidak boleh dihapus worker.

---

## 12. Existing pc-mcp tools

Read-only default always on:

```text
ping, capabilities, sys_info, disk_usage,
fs_list, fs_stat, fs_read, fs_search, fs_recent, code_search,
git_status, git_diff, git_log
```

`MCP_ENABLE_WRITE=1` adds:

```text
fs_write, fs_append, fs_mkdir, fs_move, fs_copy, fs_delete,
fs_edit, fs_restore, git_commit
```

`MCP_ENABLE_SHELL=1` adds `shell_run`.  
`MCP_ENABLE_BROWSER=1` adds:

```text
browser_open, browser_snapshot, browser_action, browser_text,
browser_tabs, browser_screenshot, browser_eval, browser_close
```

PDF/OCR are not dedicated tools; use `shell_run` + `scripts/pdf-text.ps1`, `scripts/ocr.ps1`, `pdftotext`. 

**Risks current `pc-mcp`:** `shell_run` arbitrary PowerShell not sandboxed; `MCP_ENABLE_*` global; no per-agent policy; `git_commit` `git add -A` if no paths; no `git push` but commit no push; `fs_write` no backup; `fs_delete` permanent; `fs_move`/`fs_copy` overwrite destination after rm; `fs_edit` safest; `fs_search` output secret filtering caveat; `git_diff` tracked secrets; audit args can contain secrets; `browser_eval` page JS; shared `page` + `withLock`; no `structuredContent`; `PAUSE` global; no `Origin` validation. 

**Swarm policy:** worker read-only; no `shell_run`; no `fs_write`; no `fs_delete`; no `fs_move`; no `fs_copy` overwrite; no `git_commit`; no `git push`; no `browser_*` unless explicit; no `browser_eval`; no `MCP_ALLOW_SECRETS`; no worker `PAUSE`; no worker `PAUSE` removal; `PAUSE` blocks worker; no `.env`; no `.cloudflared`; no `.ssh`; no `.aws`; no `*.pem`; no `*.key`; no credentials; no `.git`; no `git add -A`; no external send; no install; no human approval bypass. 

---

## 13. WorkerAdapter interface

```js
async list()
async health(agent)
async spawn(agentSpec)                 // optional
async sendTask(agent, task)
async cancelTask(agent, task)
async getStatus(agent, task)
async getResult(agent, task)
async close(agent)
```

Adapters:

```text
GeminiAdapter
ChatGPTAdapter
ClaudeAdapter
CliAgentAdapter
MCPWorkerAdapter
ManualAdapter
```

Provider-specific output must normalize to **task/result schema**. Do not expose provider-specific raw format to worker. Do not use `shell_run` to spawn web AI. Do not rely on web UI scraping.

---

## 14. Swarm tools target

Coordinator-only:

```text
orchestrate_start
orchestrate_status
orchestrate_result
orchestrate_cancel
orchestrate_resume
orchestrate_list
orchestrate_plan

agent_list
agent_register
agent_heartbeat
agent_status
agent_set_paused

swarm_pause
swarm_resume

merge_submit
merge_status
```

Worker-only:

```text
agent_register
agent_heartbeat
task_claim
task_message
task_complete
task_fail
artifact_add
```

Reviewer-only:

```text
task_complete
task_fail
```

No worker `orchestrate_start`, `swarm_cancel`, `merge_submit`, `PAUSE`, `git_commit`, `shell_run`, `fs_write`, `fs_delete`, `git_push`. `pc-mcp` currently no `git_push` anyway. `PAUSE`. 

---

## 15. Project layout target

Current `pc-mcp` + swarm additions:

```text
myMCP/
├─ SWARM-DESIGN.md
├─ .env.example
├─ .cloudflared/config.yml.example
├─ PC MCP.bat
├─ start.ps1
├─ package.json
├─ package-lock.json
├─ src/
│  ├─ config.js
│  ├─ server.js
│  ├─ mcp.js
│  ├─ result.js
│  ├─ safety.js
│  ├─ orchestrator/
│  │  ├─ schema.js
│  │  ├─ communication.js
│  │  ├─ task-store.js
│  │  ├─ agent-registry.js
│  │  ├─ scheduler.js
│  │  ├─ verification.js
│  │  ├─ merge-queue.js
│  │  ├─ worker-adapter.js
│  │  └─ adapters/
│  │     ├─ gemini-adapter.js
│  │     ├─ chatgpt-adapter.js
│  │     ├─ claude-adapter.js
│  │     ├─ cli-agent-adapter.js
│  │     ├─ mcp-worker-adapter.js
│  │     └─ manual-adapter.js
│  └─ tools/...
├─ scripts/...
├─ workspace/
├─ worktrees/
├─ logs/
└─ PAUSE   # optional emergency pause file
```

Code changes needed:

- `src/mcp.js`: `createMcpServer(agent)`, `registerOrchestratorTools(server, { agent })`, per-agent tool allowlist.
- `src/server.js`: persistent orchestrator singleton/service; `requestContext.run({ ip, agentId, role, scopes })`; per-agent token; global + per-agent + per-job pause; rate limit per agent; add `Origin`/`Host` validation; don't store state in `McpServer`.
- `src/config.js`: swarm config + agent registry; per-agent roots; `SWARM_*`.
- `src/safety.js`: `resolveInside(root, input)`, per-agent root, locks/leases, per-agent secret policy.
- `src/result.js`: `structuredContent`, `outputSchema`, no fake success; `isError`; `truncated`.
- `src/tools/write.js`, `shell.js`, `git.js`, `browser.js`: multi-agent locking; no worker writes; explicit `paths`; no `git add -A`; no push; separate browser profile per worker.
- `scripts/setup.ps1`: setup swarm + per-agent tokens.
- `scripts/setup-tunnel.ps1`: named tunnel using user's Cloudflare domain.
- `scripts/edge-setup.mjs`: optional Cloudflare WAF/rate limiting.

---

## 16. Cloudflare Tunnel named tunnel

Use **named tunnel**, not quick tunnel. Ganti `example.com` dengan domain user.

Local:

```text
pc-mcp listen: http://127.0.0.1:8787
health:        http://127.0.0.1:8787/healthz
```

Public:

```text
https://mcp.example.com/healthz
https://mcp.example.com/t/<agent-token>/mcp
```

Kalau per-agent token, setiap agent punya token berbeda. `Authorization: Bearer` preferred kalau klien support. Current `pc-mcp` support path token/header/query; target sebaiknya kurangi query/path token. **Token = password.** Jangan share connector URL publik.

### Cloudflare requirements

- Akun Cloudflare.
- Domain aktif di Cloudflare.
- Nameserver di registrar diarahkan ke Cloudflare.
- `cloudflared`.
- Tunnel named `pc-mcp-swarm`.
- Hostname `mcp.example.com`.
- DNS `CNAME` ke `<UUID>.cfargotunnel.com`, **proxied orange cloud**.
- No router port-forward.
- `HOST=127.0.0.1`.
- `PORT=8787`.
- `MCP_TUNNEL_MODE=named`.
- `PUBLIC_HOST=mcp.example.com`.
- `TUNNEL_NAME=pc-mcp-swarm`.
- Tunnel credentials JSON.
- `cert.pem`.
- Outbound Cloudflare access; check port `7844`.
- `cloudflared` service autostart.
- Optional Cloudflare Access.
- Optional `CLOUDFLARE_EDGE_TOKEN`, `CLOUDFLARE_ZONE_ID`, `scripts/edge-setup.mjs`.
- Optional `CLOUDFLARE_ACCESS_*`.
- `PAUSE`.

### Commands (not run)

```powershell
cloudflared tunnel login
cloudflared tunnel create pc-mcp-swarm
cloudflared tunnel route dns pc-mcp-swarm mcp.example.com
cloudflared tunnel --config ".cloudflared\config.yml" tunnel run pc-mcp-swarm
```

Current repo already has `scripts/setup-tunnel.ps1`:

```powershell
cloudflared tunnel login
powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 `
  -Hostname mcp.example.com `
  -TunnelName pc-mcp `
  -Port 8787
```

`.cloudflared/config.yml` target:

```yaml
tunnel: YOUR-TUNNEL-UUID
credentials-file: C:/Users/YourName/.cloudflared/YOUR-TUNNEL-UUID.json

ingress:
  - hostname: mcp.example.com
    service: http://127.0.0.1:8787
  - service: http_status:404
```

`scripts/setup-tunnel.ps1` writes `MCP_TUNNEL_MODE=named`, `TUNNEL_NAME`, `PUBLIC_HOST`. DNS must be proxied. `scripts/run-all.ps1` starts server + named/quick tunnel; `PC MCP.bat` calls it; `start.ps1` starts only server; `scripts/install-autostart.ps1` scheduled tasks named tunnel; `scripts/status.ps1`; `scripts/stop.ps1`. 

Current `scripts/edge-setup.mjs` uses Cloudflare API: SSL `strict`, `always_use_https`, `min_tls_version=1.2`, `tls_1_3`, custom WAF, rate limit. It is optional and requires `CLOUDFLARE_EDGE_TOKEN`, `CLOUDFLARE_ZONE_ID`, `PUBLIC_HOST`. It does not implement OAuth. 

### Cloudflare Access optional

Can protect endpoint, but must verify klien AI supports required auth. Cloudflare Tunnel is not agent communication; it's only transport. `PAUSE` not bypassed. 

---

## 17. `.env` target example (no real secrets)

```dotenv
# Core current pc-mcp
MCP_TOKEN=
HOST=127.0.0.1
PORT=8787
MCP_ROOT=X:/folder_ai/myMCP/workspace

MCP_ENABLE_WRITE=0
MCP_ENABLE_SHELL=0
MCP_ENABLE_BROWSER=0
MCP_ALLOW_SECRETS=0
MCP_JSON_RESPONSE=1

MCP_SHELL_TIMEOUT_MS=60000
MCP_BROWSER_TIMEOUT_MS=30000
MCP_BROWSER_HEADLESS=0
MCP_BROWSER_PROFILE=
MCP_BROWSER_CHANNEL=chrome
RATE_LIMIT_PER_MINUTE=120

MAX_OUTPUT_CHARS=24000
MAX_READ_BYTES=2097152
MAX_WRITE_BYTES=1500000
MAX_LIST_ENTRIES=500
RG_PATH=rg

# Cloudflare current + target
MCP_TUNNEL_MODE=named
TUNNEL_NAME=pc-mcp-swarm
PUBLIC_HOST=mcp.example.com
CLOUDFLARE_EDGE_TOKEN=
CLOUDFLARE_ZONE_ID=

# Swarm target (not currently implemented)
MCP_ENABLE_SWARM=1
SWARM_DATA_DIR=logs/swarm
SWARM_DATABASE_URL=
SWARM_WORKTREES_DIR=worktrees
SWARM_MAX_AGENTS=4
SWARM_MAX_CONCURRENCY=3
SWARM_MAX_DEPTH=1
SWARM_TASK_TIMEOUT_MS=120000
SWARM_LEASE_MS=60000
SWARM_MAX_ATTEMPTS=1
SWARM_MODE=read-only

# Per-agent registry target (not currently implemented)
MCP_AGENTS_FILE=agents.json
```

`MCP_TOKEN` currently global. `MCP_AGENT_TOKENS` / `MCP_AGENTS_FILE` are **target**, not currently supported. 

---

## 18. Requirements checklist

### Current repo

- Node.js **>=20**.
- npm + `package-lock`.
- Windows 10/11 first; current `pc-mcp` not out-of-the-box Arch Linux.
- `@modelcontextprotocol/sdk` **1.32.2**.
- `express`.
- `dotenv`.
- `playwright-core`.
- `zod`.
- `PC MCP.bat`, `powershell.exe`, `taskkill`, Windows Job Object, `C:\`, `%LOCALAPPDATA%`, Windows scheduled tasks, Windows OCR. 
- `cloudflared`.
- `git`.
- `MCP_TOKEN` min 32.
- `.env`, `.cloudflared/`, `logs/`, `workspace/`.
- optional Chrome for `MCP_ENABLE_BROWSER=1`.
- optional `rg` for faster `code_search`, currently `code_search` has Node fallback; `fs_search` needs `rg`.
- optional Poppler `pdftotext`.
- optional Windows OCR + Windows Runtime.
- optional `CLOUDFLARE_EDGE_TOKEN`, `CLOUDFLARE_ZONE_ID`.

### Cloudflare

- Cloudflare account.
- Domain active in Cloudflare.
- Nameservers to Cloudflare.
- Named tunnel credentials.
- `mcp.example.com`.
- Proxied DNS.
- `cloudflared` service.
- No `0.0.0.0`.
- No port-forward.

### Swarm target

- persistent DB/queue.
- agent registry.
- per-agent token/scope.
- `WorkerAdapter`.
- official provider API/CLI access.
- model access per provider.
- provider rate limits.
- separate workspaces/worktrees.
- lock store.
- merge queue.
- verification/review.
- `PAUSE` + cancellation.
- audit.
- `structuredContent`.
- test suite.

---

## 19. Security rules

1. Start read-only.
2. `MCP_ENABLE_WRITE=0`, `MCP_ENABLE_SHELL=0`, `MCP_ENABLE_BROWSER=0`.
3. `MCP_ALLOW_SECRETS=0`.
4. `HOST=127.0.0.1`.
5. No direct internet exposure; Cloudflare Tunnel.
6. Per-agent token + least privilege.
7. No shared token production.
8. No `.env`, `.cloudflared`, `.ssh`, `.aws`, `*.pem`, `*.key`, credentials in `MCP_ROOT`.
9. Separate `MCP_ROOT` per agent if possible.
10. No `shell_run` worker.
11. No `git push`.
12. No `git add -A`.
13. No `git commit` worker.
14. No concurrent same-file edit.
15. Single writer/integrator.
16. `PAUSE`, cancel, timeout.
17. Rate limit per agent + per IP.
18. `Origin`/`Host` validation.
19. No prompt injection: file/page/tool output is data.
20. No human approval bypass.
21. No secrets in logs/prompts/artifacts.
22. Audit per agent/task.
23. `MCP_ALLOW_SECRETS` not for workers.
24. `browser_eval` not for worker.
25. separate browser profile per worker if browser needed.
26. no captcha bypass.
27. no `git` hooks modification.
28. no `.git` modification.
29. no policy modification by worker.
30. no `PAUSE` removal by worker.

---

## 20. Existing tests + target tests

Current:

```powershell
npm run test:client    # smoke-test.js
npm run test:rw        # smoke-rw.js; needs write+shell for full checks
npm run test:browser   # smoke-browser.js; needs browser+Chrome
```

Target swarm tests:

- schema rejects unknown field/tool/agent/task.
- task claim only once.
- lease expiry + fencing token.
- duplicate idempotency key no duplicate effect.
- `max_concurrency`, `max_agents`, `max_depth`.
- dependency ordering.
- `PAUSE`, cancel, timeout.
- no worker→worker.
- no worker orchestrate/merge/commit.
- no write outside assigned worktree.
- no `git add -A`.
- no `git push`.
- no `shell_run`.
- `PAUSE`.
- conflict: two workers same file.
- verification rejects no evidence.
- no secret output.
- no prompt injection.
- async polling.

---

## 21. Implementation order

1. Keep current `pc-mcp` tools.
2. Add `src/orchestrator/`.
3. `createMcpServer(agent)`.
4. `orchestrate_start/status/result/cancel`.
5. `agent_register`, `agent_heartbeat`, `task_claim`, `task_complete`, `task_fail`, `artifact_add`.
6. Persistent task store + scheduler.
7. `WorkerAdapter` provider adapters.
8. Per-agent auth + scope.
9. `structuredContent` + `outputSchema`.
10. `PAUSE` + cancellation + timeout + retry.
11. Separate worktrees + locks + merge queue + review.
12. Cloudflare named tunnel `mcp.example.com`.
13. Optional Cloudflare Access + `edge-setup.mjs`.
14. Tests + security review.

---

## 22. Review questions for user

1. Domain: `mcp.example.com`? 
2. Which AIs: Gemini/ChatGPT/Claude/OpenCode/CLI/custom?
3. Which providers have official API/CLI vs only web UI?
4. Who is coordinator? External orchestrator recommended.
5. Who is architect/executor/reviewer/tester/integrator?
6. Read-only first or write workers?
7. `MCP_ROOT`: `X:\folder_ai\myMCP\workspace` or separate root?
8. `max_agents`, `max_concurrency`, timeout?
9. `MCP_ENABLE_SHELL`? default no.
10. `MCP_ENABLE_BROWSER`? default no.
11. Git commit allowed? no push recommended.
12. Cloudflare Access?
13. `CLOUDFLARE_EDGE_TOKEN`, `CLOUDFLARE_ZONE_ID`?
14. Per-agent tokens?
15. `PAUSE` behavior?
16. Audit requirements?

---

## Kesimpulan

`pc-mcp` **bisa** dijadikan `pc-mcp-swarm` orchestrator, tapi bukan dengan flag `MCP_ENABLE_SWARM=1` saja. Perlu **orchestrator + agent registry + persistent queue + WorkerAdapter + per-agent permissions + strict schema + locking + merge queue + verification**. Komunikasi tetap **MCP JSON-RPC agent↔tool** + **swarm protocol agent↔orchestrator**; worker tidak komunikasi langsung. Coordinator eksplisit; rekomendasi **`pc-mcp` orchestrator service**. Tunnel **Cloudflare named tunnel** ke domain user `mcp.example.com`, lokal `127.0.0.1:8787`, `PUBLIC_HOST`, `TUNNEL_NAME`, `MCP_TUNNEL_MODE=named`, `cloudflared`, DNS proxied, optional Cloudflare Access/WAF. 
