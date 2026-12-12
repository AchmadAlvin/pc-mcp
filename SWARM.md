# Swarm Mode — Implementasi Lokal

Status: **mode swarm MVP sudah diimplementasikan di repo lokal ini**. Ini bukan lagi hanya rancangan.

Yang sudah jalan:

- `MCP_ENABLE_SWARM=1` mengaktifkan tool swarm.
- `MCP_TOKEN` tetap menjadi **owner/coordinator** dengan akses penuh.
- Worker punya **token sendiri** dan hanya melihat tool sesuai role.
- Agent registry persisten.
- Job + task queue persisten dengan dependency (`depends_on`).
- Claim task atomik, lease, fencing token, timeout, retry terbatas.
- Worker submit hasil + evidence; owner bisa poll status/result.
- `swarm_pause` dan `swarm_resume` untuk emergency stop level swarm.
- Worker default **read-only**; `shell_run`, `browser_*`, dan write tools tidak terlihat oleh worker.

Yang **belum** ada dan tidak saya klaim:

- Mengontrol login web Gemini/ChatGPT/Claude secara otomatis.
- Adapter resmi API Gemini/OpenAI/Claude.
- Worker-to-worker langsung.
- `git push`.
- OAuth penuh / Cloudflare Access otomatis.

Untuk AI web tanpa API/CLI, gunakan **manual handoff** (`swarm_handoff`) atau sambungkan AI itu sebagai MCP worker kalau client-nya mendukung remote MCP.

---

## 1. Arsitektur yang berjalan

```text
Owner / Coordinator AI
  token: MCP_TOKEN
  tools: semua tool + owner swarm tools
        │
        │ swarm_job_create(goal, tasks[], roles{})
        ▼
  pc-mcp Swarm Hub (state: logs/swarm/state.json)
        │
        ├─ task ready ──► Worker AI claim
        │                  token: agent token
        │                  tools: read-only + swarm worker tools
        │
        ├─ worker selesai ──► swarm_task_complete(summary, evidence)
        │
        └─ dependency unlock ──► task berikutnya ready
                                 │
Owner poll: swarm_job_status / swarm_job_result
```

Komunikasi hanya lewat hub. Worker tidak bisa membuat job, tidak bisa pause swarm, tidak bisa commit, dan tidak bisa memanggil worker lain.

---

## 2. Tool swarm yang tersedia

Owner / coordinator:

```text
swarm_capabilities
swarm_job_create
swarm_job_status
swarm_job_result
swarm_job_list
swarm_job_cancel
swarm_agent_register
swarm_agent_list
swarm_pause
swarm_resume
swarm_task_manual_complete
```

Worker:

```text
swarm_capabilities
swarm_agent_list
swarm_agent_heartbeat
swarm_task_claim
swarm_task_complete
swarm_task_fail
swarm_task_message
swarm_handoff
```

Role default:

| Role | Tool default |
| --- | --- |
| `owner` | semua tool yang aktif |
| `coordinator` / `architect` | read-only + coordinator swarm + worker swarm |
| `worker` / `executor` / `reviewer` / `tester` | read-only + worker swarm |
| `integrator` | read-only + `fs_edit`, `fs_restore`, `git_commit` + worker swarm |

`shell_run`, `browser_*`, dan write tools lain tetap mengikuti `MCP_ENABLE_*` global. Worker tidak mendapatkannya kecuali `allowed_tools` eksplisit diberikan.

---

## 3. Konfigurasi `.env`

Minimal untuk swarm:

```dotenv
MCP_TOKEN=<token-owner-panjang>
HOST=127.0.0.1
PORT=8787
MCP_ROOT=X:/folder_ai/myMCP/workspace

MCP_ENABLE_WRITE=0
MCP_ENABLE_SHELL=0
MCP_ENABLE_BROWSER=0
MCP_ALLOW_SECRETS=0
MCP_JSON_RESPONSE=1

MCP_ENABLE_SWARM=1
SWARM_DATA_DIR=logs/swarm
SWARM_MAX_AGENTS=4
SWARM_MAX_CONCURRENCY=2
SWARM_TASK_TIMEOUT_MS=120000
SWARM_LEASE_MS=60000
SWARM_AGENTS_JSON=
```

Kalau membuat `.env` dari awal:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 `
  -Root "X:\folder_ai\myMCP\workspace" `
  -EnableSwarm
```

Catatan:

- `.env` lokal sudah dibuat oleh saya untuk testing, dengan write/shell/browser **off**, swarm **on**, dan tunnel mode **quick** (belum ada domain yang dikonfigurasi).
- Jangan commit `.env`.
- `SWARM_AGENTS_JSON` opsional. Lebih aman mendaftarkan agent lewat tool owner `swarm_agent_register` karena token tidak perlu ditulis di env.
- State swarm ada di `logs/swarm/state.json`. Token agent disimpan sebagai hash SHA-256, bukan plaintext.

---

## 4. Tutorial: menjalankan owner

Di PowerShell:

```powershell
cd X:\folder_ai\myMCP
npm install
npm start
```

Health:

```powershell
curl http://127.0.0.1:8787/healthz
```

URL owner:

```text
http://127.0.0.1:8787/t/<MCP_TOKEN>/mcp
```

Token ada di `.env`. Untuk tunnel, URL owner menjadi:

```text
https://mcp.domainkamu.com/t/<MCP_TOKEN>/mcp
```

---

## 5. Tutorial: membuat worker token

Jalankan:

```powershell
cd X:\folder_ai\myMCP
node scripts/new-agent-token.js worker-1
```

Script mencetak:

- `agent_id`
- token worker
- contoh argumen `swarm_agent_register`
- URL MCP worker

Contoh output yang perlu dipakai:

```json
{
  "agent_id": "worker-1",
  "token": "<token-worker>",
  "name": "worker-1",
  "role": "worker",
  "provider": "manual",
  "adapter": "mcp-worker",
  "allowed_tools": [
    "fs_read",
    "code_search",
    "git_status",
    "git_diff",
    "swarm_task_claim",
    "swarm_task_complete",
    "swarm_task_fail",
    "swarm_task_message"
  ]
}
```

Daftarkan lewat owner/coordinator AI dengan tool:

```text
swarm_agent_register
```

Setelah terdaftar, worker memakai URL:

```text
https://mcp.domainkamu.com/t/<token-worker>/mcp
```

Jangan berikan token worker ke worker lain.

---

## 6. Tutorial: membuat job dan membagi task

Owner/coordinator memanggil:

```json
{
  "goal": "Perbaiki bug login di project X",
  "roles": {
    "architect": "architect-1",
    "executor": "worker-1",
    "reviewer": "reviewer-1",
    "tester": "tester-1"
  },
  "tasks": [
    {
      "task_id": "analyze",
      "role": "architect",
      "goal": "Baca kode, temukan penyebab bug, tulis rencana patch"
    },
    {
      "task_id": "patch",
      "role": "executor",
      "goal": "Implement patch sesuai rencana",
      "depends_on": ["analyze"]
    },
    {
      "task_id": "review",
      "role": "reviewer",
      "goal": "Review patch, cari regresi dan risiko",
      "depends_on": ["patch"]
    },
    {
      "task_id": "test",
      "role": "tester",
      "goal": "Jalankan test dan laporkan hasil nyata",
      "depends_on": ["patch"]
    }
  ],
  "mode": "read-only",
  "human_approval": true
}
```

`roles` memetakan **role task** ke **agent_id** yang kamu daftarkan. Kalau nilainya sama dengan nama role, task tetap bisa diklaim oleh agent yang role-nya cocok. Kalau `tasks` tidak diisi, hub membuat urutan default `plan -> implement -> review/test`.

Return-nya `job_id`. Job berjalan asynchronous; jangan tunggu di satu request HTTP.

Poll:

```text
swarm_job_status(job_id)
swarm_job_result(job_id)
```

Batalkan:

```text
swarm_job_cancel(job_id)
```

Pause semua swarm:

```text
swarm_pause()
swarm_resume()
```

---

## 7. Tutorial: worker mengerjakan task

Worker memanggil:

```text
swarm_task_claim()
```

Kalau ada task ready, hasilnya berisi `task_id`, `role`, `goal`, `fencing_token`, `lease_until`.

Setelah selesai, worker **wajib** mengirim bukti nyata:

```json
{
  "task_id": "patch",
  "summary": "Mengubah src/auth.js dan menambahkan validasi token",
  "result": { "fixed": true },
  "changed_files": ["src/auth.js"],
  "tests": ["npm test -- auth"],
  "evidence": [
    "npm test -- auth: 12 passed, 0 failed",
    "git diff --check: clean"
  ],
  "truncated": false,
  "needs_review": true
}
```

Kalau gagal:

```json
{
  "task_id": "patch",
  "error": "Test gagal: expected 200, got 401 pada auth.spec.js:42"
}
```

### Manual handoff (AI web tanpa MCP/API)

Owner bisa memakai `swarm_handoff(task_id)` untuk mendapatkan teks task + format JSON yang harus dikembalikan worker web. Setelah worker web menjawab, owner mengirim hasilnya dengan:

```text
swarm_task_manual_complete(task_id, summary, evidence, ...)
```

Ini tidak mengarang hasil; owner tetap harus menempelkan output nyata dari worker web.

Aturan:

- Jangan mengarang evidence.
- Jangan mengirim hasil sukses kalau tool gagal/timeout/truncated.
- Jangan menulis di luar workspace.
- Jangan commit/push dari worker biasa.
- Jangan hapus `PAUSE`.
- Jangan mengubah policy.

---

## 8. `/swarm` di AI client

`/swarm` bukan fitur bawaan MCP. Itu alias/instruksi di client. Agar AI coordinator memanggil tool yang benar, gunakan prompt seperti:

```text
Gunakan MCP tool swarm_job_create untuk membuat job dengan goal berikut.
Pecah menjadi task analyze -> patch -> review -> test.
Gunakan role architect/executor/reviewer/tester.
Setelah membuat job, beri saya job_id dan jangan mengarang status.
```

Kalau client mendukung custom slash command, buat command `/swarm` yang mengirim prompt di atas.

---

## 9. Cloudflare Tunnel dengan domain kamu

Prasyarat:

- Domain aktif di Cloudflare.
- Nameserver domain sudah mengarah ke Cloudflare.
- `cloudflared` terpasang.

Pasang `cloudflared`:

```powershell
winget install Cloudflare.cloudflared
cloudflared --version
```

Login sekali:

```powershell
cloudflared tunnel login
```

Buat named tunnel + DNS:

```powershell
cd X:\folder_ai\myMCP
powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 `
  -Hostname mcp.domainkamu.com `
  -TunnelName pc-mcp-swarm `
  -Port 8787
```

Pastikan DNS record `mcp.domainkamu.com` berstatus **proxied (orange cloud)**.

Cek kesiapan kapan saja:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\check-cloudflare.ps1
```

Tampilkan URL owner (token hanya muncul di terminal lokal kamu):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\show-endpoints.ps1
```

Jalankan server + tunnel:

```powershell
.\PC MCP.bat
```

Tes:

```text
https://mcp.domainkamu.com/healthz
```

URL owner:

```text
https://mcp.domainkamu.com/t/<MCP_TOKEN>/mcp
```

URL worker:

```text
https://mcp.domainkamu.com/t/<token-worker>/mcp
```

Perlakukan kedua URL sebagai password. Jangan share ke publik.

---

## 10. Aturan konflik dan keamanan

- Satu job = satu DAG task.
- Task hanya ready kalau semua `depends_on` berstatus `succeeded`.
- Satu agent hanya boleh punya satu task running.
- `max_concurrency` membatasi task paralel.
- Claim memakai lease + fencing token; lease kedaluwarsa mengembalikan task ke queue.
- Worker default read-only.
- Write hanya untuk role/tool yang eksplisit.
- `git_commit` di swarm mode **wajib** memakai `paths`; `git add -A` diblokir.
- Tidak ada `git push`.
- Tidak ada worker-to-worker langsung.
- Tidak ada nested swarm (`max_depth=1`).
- Tidak ada `shell_run` untuk worker default.
- Tidak ada `browser_eval` untuk worker default.
- `PAUSE` file tetap emergency stop global.
- `swarm_pause` adalah pause level swarm.
- Secret di argumen tool di-redact dari audit log (`token`, `api_key`, `secret`, `password`, dll).
- Token agent disimpan sebagai hash di state.
- Cloudflare Tunnel hanya transport; bukan otorisasi. Token tetap wajib.

---

## 11. Batasan penting

1. **AI web tidak otomatis dikendalikan.** Kalau AI web tidak punya API/CLI/MCP remote, tidak ada cara aman untuk mengirim task otomatis. Gunakan manual handoff.
2. **`/swarm` bukan standar MCP.** Itu prompt/command di client.
3. **Worker bukan sandbox OS.** `MCP_ROOT` membatasi tool file, tetapi `shell_run` (kalau diaktifkan) tidak sandboxed.
4. **State JSON lokal** cocok untuk single PC dan beban kecil. Untuk produksi multi-user, ganti ke SQLite/Postgres + queue.
5. **Belum ada adapter provider.** Kalau kamu punya API key resmi, adapter bisa ditambahkan berikutnya.

---

## 12. Test yang sudah dijalankan

```powershell
npm run test:client   # kompatibilitas tool lama
npm run test:swarm    # register agent, filter tool worker, claim, complete, result
```

Keduanya lulus di lokal.
