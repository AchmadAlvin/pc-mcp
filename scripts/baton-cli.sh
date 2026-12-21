#!/usr/bin/env bash
# Linux/macOS terminal commands for Baton (managed through systemd --user on Linux).
# Supports `baton <command>` and the Windows-style `baton_<command>` names.
set -euo pipefail

resolve_source() {
  local source="${BASH_SOURCE[0]}"
  if command -v readlink >/dev/null 2>&1; then
    source="$(readlink -f "$source" 2>/dev/null || printf '%s' "$source")"
  fi
  printf '%s' "$source"
}

source_path="$(resolve_source)"
repo="$(cd "$(dirname "$source_path")/.." && pwd)"
cd "$repo"

env_value() {
  local name="$1" fallback="$2" line=""
  if [[ -f "$repo/.env" ]]
  then
    line="$(grep -m1 "^${name}=" "$repo/.env" -- 2>/dev/null || true)"
  fi
  if [[ -z "$line" ]]
  then
    printf '%s' "$fallback"
    return
  fi
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  line="${line#\"}"
  line="${line%\"}"
  line="${line#\'}"
  line="${line%\'}"
  printf '%s' "$line"
}

assert_configured() {
  local token
  token="$(env_value MCP_TOKEN '')"
  if [[ ! -f "$repo/.env" || ${#token} -lt 32 ]]
  then
    echo "Baton belum dikonfigurasi (.env belum ada atau MCP_TOKEN terlalu pendek)." >&2
    echo "Jalankan: scripts/setup.sh" >&2
    exit 1
  fi
}

port="$(env_value PORT 8787)"
public_host="$(env_value PUBLIC_HOST '')"
token="$(env_value MCP_TOKEN '')"
rasah_takon_marker="$repo/.baton-rasah-takon"

ask_before_use_enabled() {
  [[ ! -f "$rasah_takon_marker" ]]
}

ask_state_text() {
  if ask_before_use_enabled
  then
    printf 'takon (AI bertanya dulu sebelum memakai Baton)'
  else
    printf 'rasah takon (AI tidak bertanya lagi; langsung memakai Baton)'
  fi
}

cmd_takon_set() {
  local enabled="$1"
  if [[ "$enabled" == "1" ]]
  then
    rm -f "$rasah_takon_marker"
    echo "== Baton: takon =="
    echo "  Sekarang : $(ask_state_text)"
  else
    : > "$rasah_takon_marker"
    echo "== Baton: takon =="
    echo "  Sekarang : $(ask_state_text)"
  fi
  echo "  Disimpan : .baton-rasah-takon di folder repo (hanya penanda, bukan token)"
  echo "  Berlaku  : chat BARU di Claude/ChatGPT/Gemini (instruksi MCP dibaca saat chat mulai)."
  if [[ ! -f "$repo/.env" || ${#token} -lt 32 ]]
  then
    echo "  Catatan  : Baton belum dikonfigurasi. Jalankan: baton setup"
  elif ! service_active
  then
    echo "  Catatan  : Baton sedang tidak jalan. Nyalakan: baton"
  fi
}

cmd_takon() {
  echo "== Baton: takon =="
  echo "  Sekarang : $(ask_state_text)"
  echo
  echo "Cara pakai:"
  echo "  baton rasah takon   AI tidak bertanya lagi; langsung memakai Baton"
  echo "  baton takon         kembali ke default: AI bertanya dulu sebelum memakai Baton"
  echo
  echo "Bentuk lengkap: baton_rasah_takon / baton_takon"
  echo
  echo "Berlaku untuk chat BARU: instruksi MCP dibaca saat chat mulai."
}

unit="baton.service"
use_systemd=0
if command -v systemctl >/dev/null 2>&1 && systemctl --user is-system-running >/dev/null 2>&1
then
  use_systemd=1
fi

service_active() {
  if [[ "$use_systemd" -eq 1 ]]
  then
    systemctl --user is-active --quiet "$unit"
  else
    pgrep -f 'node src/server.js' >/dev/null 2>&1
  fi
}

service_enabled() {
  if [[ "$use_systemd" -eq 1 ]]
  then
    systemctl --user is-enabled --quiet "$unit" 2>/dev/null
  else
    return 1
  fi
}

fetch_text() {
  local url="$1" timeout_ms="$2"
  node --input-type=module -e '
    const [url, ms] = process.argv.slice(1);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(Number(ms)) });
      if (!res.ok) process.exit(1);
      process.stdout.write(await res.text());
    } catch {
      process.exit(1);
    }
  ' "$url" "$timeout_ms" 2>/dev/null
}

wait_for_health() {
  local seconds="$1"
  local attempts=$(( seconds * 2 ))
  for _ in $(seq 1 "$attempts")
  do
    if fetch_text "http://127.0.0.1:${port}/healthz" 2000 >/dev/null
    then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

cmd_start() {
  assert_configured
  if [[ -f "$repo/PAUSE" ]]
  then
    rm -f "$repo/PAUSE"
    echo "PAUSE dihapus (server menerima request lagi)."
  fi
  if service_active
  then
    echo "Baton sudah berjalan."
  elif [[ "$use_systemd" -eq 1 ]]
  then
    systemctl --user start "$unit"
    echo "Service $unit dimulai."
  else
    echo "systemd --user tidak tersedia. Jalankan manual: scripts/run-all.sh" >&2
    exit 1
  fi
  if wait_for_health 25
  then
    local body
    body="$(fetch_text "http://127.0.0.1:${port}/healthz" 3000 || true)"
    echo "Baton siap: http://127.0.0.1:${port} ${body}"
  else
    echo "Baton belum menjawab di 127.0.0.1:${port}. Cek: baton logs" >&2
    exit 1
  fi
}

cmd_stop() {
  assert_configured
  local mode="${1:-}"
  mode="$(printf '%s' "$mode" | tr '[:upper:]' '[:lower:]')"
  if [[ "$mode" == "hard" || "$mode" == "--hard" || "$mode" == "-hard" ]]
  then
    if [[ "$use_systemd" -eq 1 ]]
    then
      systemctl --user stop "$unit" || true
    else
      pkill -f 'node src/server.js' 2>/dev/null || true
      pkill -f 'cloudflared.*baton-arch' 2>/dev/null || true
    fi
    echo "Baton dihentikan (autostart tetap dipertahankan). Nyalakan lagi: baton"
  else
    touch "$repo/PAUSE"
    echo "Baton di-pause (semua request MCP akan dijawab 503)."
    echo "Lanjutkan: baton resume   |   Matikan proses: baton stop hard   |   Matikan total: baton end"
  fi
}

cmd_resume() {
  rm -f "$repo/PAUSE"
  echo "PAUSE dilepas. Server menerima request lagi."
}

cmd_end() {
  assert_configured
  rm -f "$repo/PAUSE"
  if [[ "$use_systemd" -eq 1 ]]
  then
    systemctl --user disable --now "$unit" || true
  else
    pkill -f 'node src/server.js' 2>/dev/null || true
  fi
  echo "Baton dimatikan total dan autostart dimatikan."
}

cmd_refresh() {
  assert_configured
  if [[ "$use_systemd" -eq 1 ]]
  then
    systemctl --user restart "$unit"
  else
    echo "systemd --user tidak tersedia." >&2
    exit 1
  fi
  if wait_for_health 25
  then
    echo "Baton di-restart dan sehat."
  else
    echo "Baton belum menjawab setelah restart. Cek: baton logs" >&2
    exit 1
  fi
}

cmd_health() {
  assert_configured
  local failed=0
  tag() {
    if [[ "$1" == "1" ]]
    then
      printf '[OK]   %s\n' "$2"
    else
      printf '[FAIL] %s\n' "$2"
    fi
  }

  echo "== Baton health =="
  echo "[INFO] Preferensi AI: $(ask_state_text)"

  local local_body
  local_body="$(fetch_text "http://127.0.0.1:${port}/healthz" 8000 || true)"
  if [[ -n "$local_body" ]]
  then
    local summary
    summary="$(node -e '
      const j = JSON.parse(process.argv[1]);
      console.log(`${j.service} v${j.version}, mode ${j.mode}, uptime ${j.uptimeSeconds}s, paused=${j.paused}`);
    ' "$local_body" 2>/dev/null || echo "ok")"
    tag 1 "Lokal 127.0.0.1:${port} - ${summary}"
  else
    tag 0 "Lokal 127.0.0.1:${port} tidak menjawab - jalankan: baton"
    failed=1
  fi

  if [[ -n "$public_host" ]]
  then
    local public_body
    public_body="$(fetch_text "https://${public_host}/healthz" 30000 || true)"
    if [[ -n "$public_body" ]]
    then
      tag 1 "Publik https://${public_host} - sehat"
    else
      tag 0 "Publik https://${public_host} tidak menjawab (tunnel?)"
      failed=1
    fi
  else
    echo "[SKIP] Publik - PUBLIC_HOST kosong"
  fi

  if [[ "$use_systemd" -eq 1 ]]
  then
    local active enabled
    active="$(systemctl --user is-active "$unit" 2>/dev/null || true)"
    enabled="$(systemctl --user is-enabled "$unit" 2>/dev/null || true)"
    echo "[INFO] Service ${unit}: ${active} (autostart: ${enabled})"
  else
    echo "[INFO] systemd --user tidak tersedia; service dikelola manual"
  fi

  if service_enabled
  then
    echo "[INFO] Autostart: aktif (menyala sendiri saat login)"
  else
    echo "[INFO] Autostart: mati"
  fi

  local server_count tunnel_count
  server_count="$(pgrep -fc 'node src/server.js' 2>/dev/null || true)"
  tunnel_count="$(pgrep -fc 'cloudflared.*tunnel' 2>/dev/null || true)"
  echo "[INFO] Proses: server ${server_count} | tunnel ${tunnel_count}"
  if [[ "${server_count:-0}" -gt 1 ]]
  then
    echo "[WARN] Ada lebih dari satu server node; jalankan baton refresh."
  fi
  if [[ "${tunnel_count:-0}" -gt 1 ]]
  then
    echo "[WARN] Ada lebih dari satu cloudflared; jalankan baton end lalu baton."
  fi

  if [[ -n "$local_body" ]]
  then
    local tool_count
    tool_count="$(mcp_tool_count || true)"
    if [[ -n "$tool_count" && "$tool_count" -gt 0 ]]
    then
      tag 1 "Tools terdaftar: ${tool_count}"
    else
      tag 0 "Tools tidak bisa dibaca dari server lokal"
      failed=1
    fi
  fi

  if [[ "$failed" -ne 0 ]]
  then
    echo "== Ada masalah. Jalankan: baton status / baton logs =="
    exit 1
  fi
  echo "== Sehat =="
}

mcp_rpc() {
  local method="$1" params="${2:-{\}}" init="${3:-0}"
  node --input-type=module -e '
    import fs from "node:fs";
    const [repo, port, method, paramsJson, init, token] = process.argv.slice(1);
    const url = `http://127.0.0.1:${port}/t/${token}/mcp`;
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const post = async (body) => {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const line = text.split(/\r?\n/).find((l) => l.startsWith("data:"));
      return JSON.parse(line ? line.slice(5) : text);
    };
    if (init === "1") {
      await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "baton-cli", version: "1" } } });
    }
    const out = await post({ jsonrpc: "2.0", id: 2, method, params: JSON.parse(paramsJson) });
    if (out.error) throw new Error(out.error.message || "RPC error");
    console.log(JSON.stringify(out.result));
  ' "$repo" "$port" "$method" "$params" "$init" "$token" 2>/dev/null
}

mcp_tool_count() {
  local result
  result="$(mcp_rpc "tools/list" "{}" "1" || true)"
  if [[ -z "$result" ]]
  then
    return 1
  fi
  node -e '
    const j = JSON.parse(process.argv[1]);
    console.log((j.tools || []).length);
  ' "$result"
}

cmd_tools() {
  assert_configured
  local result
  result="$(mcp_rpc "tools/list" "{}" "1" || true)"
  if [[ -z "$result" ]]
  then
    echo "Server lokal tidak bisa dihubungi di 127.0.0.1:${port}. Jalankan: baton" >&2
    exit 1
  fi
  node -e '
    const j = JSON.parse(process.argv[1]);
    for (const tool of j.tools || []) console.log(tool.name);
  ' "$result"
}

cmd_connect() {
  assert_configured
  local copy="${1:-}"
  local public_url=""
  if [[ -n "$public_host" ]]
  then
    public_url="https://${public_host}/t/${token}/mcp"
  fi

  echo "== Connector Baton =="
  echo "Nama connector di AI: $(env_value MCP_NAME Baton)"
  echo
  if [[ -n "$public_url" ]]
  then
    echo "Tempel ini sebagai custom connector / MCP server URL:"
    echo "$public_url"
  else
    echo "Belum ada URL publik (PUBLIC_HOST kosong)."
  fi
  echo
  echo "Lokal (hanya dari PC ini): http://127.0.0.1:${port}/t/${token}/mcp"
  echo
  if fetch_text "http://127.0.0.1:${port}/healthz" 3000 >/dev/null
  then
    local body
    body="$(fetch_text "http://127.0.0.1:${port}/healthz" 3000 || true)"
    node -e '
      const j = JSON.parse(process.argv[1]);
      console.log(`Baton jalan (v${j.version}, mode ${j.mode}).`);
    ' "$body" 2>/dev/null || echo "Baton jalan."
  else
    echo "Baton belum jalan. Nyalakan dulu: baton"
  fi

  if [[ -n "$public_url" && ( "$copy" == "--copy" || "$copy" == "-Copy" || "$copy" == "-copy" ) ]]
  then
    if command -v wl-copy >/dev/null 2>&1
    then
      printf '%s' "$public_url" | wl-copy
      echo "URL publik disalin ke clipboard."
    elif command -v xclip >/dev/null 2>&1
    then
      printf '%s' "$public_url" | xclip -selection clipboard
      echo "URL publik disalin ke clipboard."
    else
      echo "Clipboard tool tidak tersedia (wl-copy/xclip)."
    fi
  fi
  echo
  echo "Token bersifat rahasia: jangan dibagikan ke siapa pun."
}

cmd_status() {
  assert_configured
  echo "== Baton status =="
  if [[ "$use_systemd" -eq 1 ]]
  then
    echo "Service  : $(systemctl --user is-active "$unit" 2>/dev/null || true) (autostart: $(systemctl --user is-enabled "$unit" 2>/dev/null || true))"
  fi
  echo "Root     : $repo"
  echo "Sandbox  : $(env_value MCP_ROOT '')"
  echo "Mode     : $(env_value MCP_MODE restricted)"
  local listen_ip
  listen_ip="$(env_value HOST 127.0.0.1)"
  echo "Local    : http://${listen_ip}:${port}"
  if [[ -n "$public_host" ]]
  then
    echo "Public   : https://${public_host}"
    local dns_ip
    dns_ip="$(dig +short "$public_host" A 2>/dev/null | head -n 1 || true)"
    echo "DNS      : ${dns_ip:-tidak terbaca}"
  fi
  echo
  cmd_health || true
  if [[ -f "$repo/logs/audit.jsonl" ]]
  then
    echo
    echo "Audit terakhir:"
    tail -n 5 "$repo/logs/audit.jsonl"
  fi
}

cmd_logs() {
  if [[ "$use_systemd" -eq 1 ]]
  then
    echo "== journal baton.service (60 baris terakhir) =="
    journalctl --user -u "$unit" -n 60 --no-pager 2>/dev/null || true
  fi
  for file in logs/server.err.log logs/named-tunnel.err.log logs/server.out.log logs/named-tunnel.out.log
  do
    if [[ -s "$repo/$file" ]]
    then
      echo
      echo "== $file (30 baris terakhir) =="
      tail -n 30 "$repo/$file"
    fi
  done
}

cmd_version() {
  local version
  version="$(node -e "console.log(JSON.parse(require('fs').readFileSync('package.json','utf8')).version)" 2>/dev/null || echo unknown)"
  echo "Baton v${version}"
  if service_active
  then
    echo "Server: aktif"
  else
    echo "Server: tidak aktif"
  fi
  echo "Preferensi AI: $(ask_state_text)"
  if [[ -n "$public_host" ]]
  then
    echo "Publik: https://${public_host}"
  fi
}

cmd_autostart() {
  assert_configured
  local arg="${1:-}"
  arg="$(printf '%s' "$arg" | tr '[:upper:]' '[:lower:]')"
  if [[ "$use_systemd" -ne 1 ]]
  then
    echo "systemd --user tidak tersedia." >&2
    exit 1
  fi
  if [[ "$arg" == "off" || "$arg" == "0" || "$arg" == "disable" || "$arg" == "false" || "$arg" == "-off" ]]
  then
    systemctl --user disable "$unit"
    echo "Autostart dimatikan (service yang sedang jalan tetap jalan)."
  elif [[ -z "$arg" || "$arg" == "on" || "$arg" == "1" || "$arg" == "enable" || "$arg" == "true" ]]
  then
    systemctl --user enable "$unit"
    echo "Autostart aktif: Baton menyala otomatis saat login."
  else
    echo "Pakai: baton autostart [off]" >&2
    exit 2
  fi
}

cmd_setup() {
  exec "$repo/scripts/setup.sh" "$@"
}

cmd_help() {
  cat <<'EOF'
Baton - perintah terminal (Linux)

  baton                      nyalakan server + tunnel (background via systemd)
  baton health               cek lokal, publik, service, proses, jumlah tools
  baton connect              cetak URL connector publik/lokal
  baton connect --copy       cetak + salin URL publik ke clipboard
  baton stop                 pause sementara (server menjawab 503)
  baton stop hard            hentikan proses (autostart tetap)
  baton resume               lepas pause
  baton refresh              restart server + tunnel
  baton end                  matikan total + matikan autostart
  baton status               status detail + audit terakhir
  baton logs                 log service / server / tunnel
  baton tools                daftar tool MCP yang terdaftar
  baton rasah takon          AI tidak bertanya lagi; langsung memakai Baton
  baton takon                kembali ke default: AI bertanya dulu sebelum memakai Baton
  baton autostart [off]      nyalakan/matikan autostart saat login
  baton setup [opsi]         jalankan scripts/setup.sh
  baton version              versi + status singkat
  baton help                 panduan ini

Bentuk lengkap juga bisa: baton_health, baton_connect, baton_stop, baton_end,
  baton_rasah_takon, baton_takon, dst.
Service dikelola dengan: systemctl --user status baton.service
EOF
}

cmd="${0##*/}"
if [[ "$cmd" == baton_* ]]
then
  action="${cmd#baton_}"
  shift || true
else
  action="${1:-start}"
  if [[ $# -gt 0 ]]
  then
    shift
  fi
fi

case "$action" in
  ""|start) cmd_start ;;
  health) cmd_health ;;
  connect) cmd_connect "$@" ;;
  stop) cmd_stop "$@" ;;
  resume) cmd_resume ;;
  end) cmd_end ;;
  refresh|restart) cmd_refresh ;;
  status) cmd_status ;;
  logs|log) cmd_logs ;;
  tools) cmd_tools ;;
  version) cmd_version ;;
  autostart) cmd_autostart "$@" ;;
  setup) cmd_setup "$@" ;;
  takon)
    if [[ "${1:-}" == "rasah" || "${1:-}" == "ora" ]]
    then
      cmd_takon_set 0
    else
      cmd_takon_set 1
    fi
    ;;
  rasah)
    if [[ "${1:-}" == "takon" ]]
    then
      cmd_takon_set 0
    else
      echo "Perintah tidak dikenal: rasah ${1:-}" >&2
      echo "Gunakan: baton rasah takon" >&2
      exit 2
    fi
    ;;
  rasah_takon) cmd_takon_set 0 ;;
  ora_takon) cmd_takon_set 0 ;;
  takon_show) cmd_takon ;;
  help|-h|--help) cmd_help ;;
  *)
    echo "Perintah tidak dikenal: $action" >&2
    echo >&2
    cmd_help >&2
    exit 2
    ;;
esac
