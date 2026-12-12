# Upgrading from 0.4 (swarm) to 0.5

0.5 is a **narrowing release**, not a feature grab: one token, one URL, fewer moving parts.
This page lists what changed, what you lose, and how to move an existing 0.4 install over
without breaking your connector.

## What stays the same

| Item | Status |
| --- | --- |
| Connector URL `https://<host>/t/<MCP_TOKEN>/mcp` | unchanged, same token |
| `/.mcp` route `https://<host>/mcp` | unchanged |
| `PORT`, `HOST`, `MCP_ROOT` | unchanged |
| Cloudflare named tunnel + `PUBLIC_HOST` | unchanged |
| `fs_*`, `shell_run`, `git_*`, browser tools | unchanged, same names |
| `.env` | still the only configuration file |

Migrating means **replacing the code, not the configuration**. Keep `.env` and
`.cloudflared\config.yml`; everything else is disposable.

## What is better in 0.5

1. **Mode presets instead of a web of flags.** `MCP_MODE=restricted|standard|unrestricted`
   defines a coherent baseline; individual `MCP_ENABLE_*` / `MCP_ALLOW_*` keys still override
   it. 0.4 had no baseline at all — every capability was an independent switch, and a forgotten
   switch was a silent hole.
2. **`capabilities` reports reality.** It lists the tools actually registered in this mode, so
   a model cannot claim a tool that is switched off. In 0.4 the manifest could drift from the
   registered set.
3. **Screenshots are images, not files.** `screen_capture` and `browser_screenshot` return
   downscaled JPEG content directly. 0.4 wrote PNGs into the sandbox and returned a path, which
   meant cleanup duty and disk growth.
4. **One token, one audience.** The 0.4 swarm hub needed an owner token plus one token per worker,
   each with its own tool allowlist and role. In a relay there is exactly one client on the URL:
   every extra token was another credential to leak and another code path to audit.
5. **Handoff board is the relay.** `project_open` / `project_checkpoint` store notes in a
   per-project `.mymcp/` folder that is excluded through `.git/info/exclude` (never committed,
   never pushed). The handoff survives the AI that wrote it, so Gemini can start and Claude can
   continue — no shared session, no job queue, no worker roles.
6. **Smaller surface.** `src/swarm/` (service, store, 19 tools, ~1.5k lines) is gone. Fewer
   timers, fewer background states, fewer ways to wedge the server.
7. **Cleaner shell results.** UTF-8 in and out, no command echo, compact JSON, slimmer
   `fs_list` entries — meaningful token savings on every call.

## What you lose in 0.5

These were **removed on purpose**, not forgotten. The operating model is now a relay: one owner
token, one AI working at a time, handing the baton through the project folder.

| Gone from 0.4 | Why it is not needed in a relay | Replacement |
| --- | --- | --- |
| `swarm_job_create`, `swarm_job_list`, `swarm_job_status`, `swarm_job_cancel`, `swarm_job_result`, `swarm_wait`, `swarm_trigger` | a job queue only exists to hand work to parallel workers; a relay passes one baton | `project_open` / `project_checkpoint` |
| `swarm_agent_register`, `swarm_agent_list`, `swarm_agent_heartbeat` | no worker identities, no per-agent allowlists, no roles | `agent` argument on `project_checkpoint` records who did what |
| `swarm_task_claim`, `swarm_task_complete`, `swarm_task_fail`, `swarm_task_manual_complete`, `swarm_task_message` | no concurrent claiming, so no leases and no per-task chat | `next`, `blockers`, `decisions` and `tasks` on the checkpoint |
| `swarm_pause`, `swarm_resume`, `swarm_capabilities`, `swarm_handoff` | no swarm state to inspect or pause | `capabilities` for the server; `PAUSE` file for everything |
| `logs/swarm/state.json`, `.swarm-agents.local.json` | old worker tokens and job history are dead data | keep the old folder if you need the records |

Why relay instead of swarm, in one paragraph: the swarm existed to let several agents work in
parallel under one hub. In practice it created a distributed system to secure — extra tokens, roles,
leases, retry logic, a state file — for work that is mostly sequential. The relay keeps the useful
part (an AI can stop and another one continues) and drops the part that was hard to trust. If you
genuinely need parallel agents later, that belongs in a separate orchestrator, not in the tool
server that can run PowerShell on your PC.

## Why a different AI can continue

Nothing in the handoff depends on the previous AI's session:

- the state is plain files under `<project>/.mymcp/` (`HANDOFF.md`, `board.md`, `log.md`,
  `state.json`), written by `project_checkpoint`;
- `project_open` also replays what happened **after** the last checkpoint from `logs/audit.jsonl`,
  so even an AI that died without checkpointing leaves a trace;
- git branch, last commits and working-tree changes are read live from the project;
- the connector URL and token stay the same, so the next client only needs the URL and the path.

`MCP_ENABLE_SWARM` and `SWARM_*` are ignored by 0.5. Delete them from `.env` to avoid confusion;
they no longer affect anything.

## Migration steps

```powershell
# 1. Stop the stack first, watchdog included, or it will restart mid-migration.
Disable-ScheduledTask -TaskName 'PC MCP Watchdog'
Stop-ScheduledTask  -TaskName 'PC MCP Watchdog'
Stop-ScheduledTask  -TaskName 'PC MCP Tunnel'
Stop-ScheduledTask  -TaskName 'PC MCP Server'

# 2. Keep the old tree as a read-only backup.
Rename-Item X:\folder_ai\myMCP X:\folder_ai\myMCP-old

# 3. Put the new version in place.
git clone https://github.com/AchmadAlvin/pc-mcp.git X:\folder_ai\myMCP
Set-Location X:\folder_ai\myMCP

# 4. Carry the configuration, never regenerate it.
Copy-Item ..\myMCP-old\.env .env
Copy-Item ..\myMCP-old\.cloudflared\config.yml .cloudflared\config.yml
```

Then map your old switches onto a mode. Full access, which is what the old setup effectively
was, becomes:

```dotenv
MCP_MODE=unrestricted
MCP_ENABLE_SCREEN=1
```

`MCP_ENABLE_WRITE`, `MCP_ENABLE_SHELL`, `MCP_ENABLE_BROWSER`, `MCP_ALLOW_SECRETS` and
`MCP_ALLOW_OUTSIDE_ROOT` already match `unrestricted`. Delete `MCP_ENABLE_SWARM` and the
`SWARM_*` keys: 0.5 ignores them, and leaving them in makes the file look like workers still
exist.

```powershell
# 5. Reinstall and verify before re-enabling autostart.
npm ci
npm run test:v05
powershell -ExecutionPolicy Bypass -File start.ps1

# 6. Confirm the public route and the tool set.
Invoke-RestMethod https://<PUBLIC_HOST>/healthz
```

Re-enable the tasks (`Enable-ScheduledTask` for all three), or run
`scripts\install-autostart.ps1` and `scripts\install-watchdog.ps1` again.

## Notes and gotchas

- **Folder rename can fail with "Access is denied"** when a process still has the old folder as
  its working directory: the watchdog, `cloudflared --config`, or an editor/terminal. Stop them,
  or move the contents instead of the directory.
- **Watchdog is the main hazard during any upgrade.** It restarts the server and tunnel within
  seconds. Disable it first — `scripts/update.ps1` and `scripts/rollback.ps1` do this for you.
- **Worker tokens, if you ever made any, must be revoked upstream.** They were hashed in
  `logs/swarm/state.json`, which 0.5 never reads, so they are dead locally — but anything else
  that still holds one should be updated, since the token value itself was a live secret.
- **The old workspace is not part of the repository.** Copy whatever you still need from
  `myMCP-old\workspace`; 0.5 keeps the same `MCP_ROOT` convention.
- **Downgrading** means restoring the old folder and its `.env`. Swarm state is only as fresh
  as the backup, because 0.5 wrote nothing to `logs/swarm/`.

## Checklist

- [ ] `.env` copied, `MCP_MODE` set, token unchanged
- [ ] `.cloudflared\config.yml` copied
- [ ] `npm ci` completed
- [ ] `npm run test:v05` passes
- [ ] local `/healthz` returns `ok=true` with the expected mode
- [ ] public `/healthz` returns `ok=true`
- [ ] `initialize` + `ping` through the connector URL
- [ ] `capabilities` shows the tools you expect
- [ ] watchdog and autostart re-enabled and `Running`
