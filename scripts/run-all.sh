#!/usr/bin/env bash
# Supervisor for Linux/macOS: run the Baton MCP server and a Cloudflare tunnel.
# Press Ctrl+C to stop both processes.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"

log_dir="$repo/logs"
mkdir -p "$log_dir"

step() { echo "[pc-mcp] $*"; }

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

if [[ ! -f "$repo/.env" ]]
then
  echo "File .env not found. Run scripts/setup.sh first." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1
then
  echo "Node.js was not found in PATH. Install Node.js 20 or newer first." >&2
  exit 1
fi

port="$(env_value PORT 8787)"
token="$(env_value MCP_TOKEN '')"
public_host="$(env_value PUBLIC_HOST '')"
tunnel_name="$(env_value TUNNEL_NAME pc-mcp)"
tunnel_mode="$(env_value MCP_TUNNEL_MODE quick)"
tunnel_mode="$(printf '%s' "$tunnel_mode" | tr '[:upper:]' '[:lower:]')"

if [[ ${#token} -lt 32 ]]
then
  echo "MCP_TOKEN in .env is empty or too short (need at least 32 chars). Run scripts/setup.sh." >&2
  exit 1
fi

config_path="$repo/.cloudflared/config.yml"
if [[ "$tunnel_mode" == "named" && ! -f "$config_path" ]]
then
  echo "Tunnel config not found: $config_path. Create it with cloudflared, or use MCP_TUNNEL_MODE=quick." >&2
  exit 1
fi

cloudflared="$(command -v cloudflared || true)"
if [[ -z "$cloudflared" ]]
then
  echo "[pc-mcp] WARNING: cloudflared not found; running the server locally only." >&2
  echo "[pc-mcp] Install cloudflared for a public tunnel URL (pacman -S cloudflared on Arch)." >&2
fi

server_pid=""
tunnel_pid=""
cleanup() {
  trap - EXIT INT TERM
  echo
  step "stopping server and tunnel..."
  for pid in "$tunnel_pid" "$server_pid"
  do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
    then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
  step "all processes stopped."
}
trap cleanup EXIT INT TERM

echo
echo "=============================================="
echo "  Baton  -  server + Cloudflare tunnel"
echo "=============================================="
echo

node src/server.js >"$log_dir/server.out.log" 2>"$log_dir/server.err.log" &
server_pid=$!

healthy=0
for _ in $(seq 1 50)
do
  if ! kill -0 "$server_pid" 2>/dev/null
  then
    echo "MCP server exited during startup. Check logs/server.err.log:" >&2
    tail -n 20 "$log_dir/server.err.log" >&2 || true
    exit 1
  fi
  if node -e "fetch('http://127.0.0.1:${port}/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null
  then
    healthy=1
    break
  fi
  sleep 0.5
done

if [[ "$healthy" -ne 1 ]]
then
  echo "MCP server did not respond on 127.0.0.1:$port within 25 seconds." >&2
  exit 1
fi

server_mode="$(node -e "fetch('http://127.0.0.1:${port}/healthz').then(r=>r.json()).then(j=>console.log(j.mode)).catch(()=>process.exit(1))" 2>/dev/null || echo unknown)"
step "server ready (PID $server_pid, mode: $server_mode)"

if [[ -f "$repo/PAUSE" ]]
then
  echo
  echo "  WARNING: PAUSE file exists. All MCP requests will return 503."
  echo "  Delete the PAUSE file to re-enable the server."
  echo
fi

if [[ -n "$cloudflared" ]]
then
  if [[ "$tunnel_mode" == "quick" ]]
  then
    quick_log="$log_dir/quick-tunnel.err.log"
    : > "$quick_log"
    "$cloudflared" tunnel --url "http://127.0.0.1:$port" --no-autoupdate \
      >"$log_dir/quick-tunnel.out.log" 2>"$quick_log" &
    tunnel_pid=$!

    quick_url=""
    for _ in $(seq 1 60)
    do
      if ! kill -0 "$tunnel_pid" 2>/dev/null
      then
        echo "Quick tunnel exited during startup. Check logs/quick-tunnel.err.log:" >&2
        tail -n 20 "$quick_log" >&2 || true
        exit 1
      fi
      quick_url="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$quick_log" 2>/dev/null | head -n 1 || true)"
      [[ -n "$quick_url" ]] && break
      sleep 0.5
    done

    if [[ -n "$quick_url" ]]
    then
      step "tunnel ready (PID $tunnel_pid)"
      echo
      echo "  Public URL: $quick_url"
      echo "  Connector : $quick_url/t/$token/mcp"
      echo "  This URL changes every time the tunnel restarts."
      echo "  Use MCP_TUNNEL_MODE=named for a stable hostname."
    else
      step "tunnel is running (PID $tunnel_pid) but no public URL was found yet; check logs/quick-tunnel.err.log"
    fi
  else
    named_log="$log_dir/named-tunnel.err.log"
    : > "$named_log"
    "$cloudflared" --config "$config_path" tunnel --no-autoupdate run "$tunnel_name" \
      >"$log_dir/named-tunnel.out.log" 2>"$named_log" &
    tunnel_pid=$!

    tunnel_ok=0
    for _ in $(seq 1 40)
    do
      if ! kill -0 "$tunnel_pid" 2>/dev/null
      then
        echo "Named tunnel exited during startup. Check logs/named-tunnel.err.log:" >&2
        tail -n 20 "$named_log" >&2 || true
        exit 1
      fi
      if grep -q 'Registered tunnel connection' "$named_log" 2>/dev/null
      then
        tunnel_ok=1
        break
      fi
      sleep 0.5
    done

    if [[ "$tunnel_ok" -eq 1 ]]
    then
      step "tunnel connected (PID $tunnel_pid)"
    else
      step "tunnel is running (PID $tunnel_pid) but not registered yet; check the log if this lasts."
    fi

    if [[ -n "$public_host" ]]
    then
      if node -e "fetch('https://${public_host}/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null
      then
        step "domain live: https://$public_host/healthz"
      else
        step "domain did not respond yet; wait a moment or check the tunnel/DNS."
      fi
      echo "  Connector : https://$public_host/t/$token/mcp"
    else
      step "PUBLIC_HOST is empty; set it in .env to print the public health check."
    fi
  fi
else
  echo "  Local MCP : http://127.0.0.1:$port/t/$token/mcp"
fi

echo
echo "  KEEP THIS TERMINAL OPEN."
echo "  Press Ctrl+C to stop the server and tunnel."
echo

started=$SECONDS
last_beat=$SECONDS
while true
do
  if ! kill -0 "$server_pid" 2>/dev/null
  then
    wait "$server_pid" || code=$?
    echo "[pc-mcp] server stopped unexpectedly (exit code ${code:-0}). Check logs/server.err.log" >&2
    exit 1
  fi
  if [[ -n "$tunnel_pid" ]] && ! kill -0 "$tunnel_pid" 2>/dev/null
  then
    wait "$tunnel_pid" || code=$?
    echo "[pc-mcp] tunnel stopped unexpectedly (exit code ${code:-0}). Check the tunnel log." >&2
    exit 1
  fi
  if (( SECONDS - last_beat >= 60 ))
  then
    printf '[pc-mcp] uptime %02d:%02d:%02d - server and tunnel are alive\n' \
      $(( (SECONDS - started) / 3600 )) $(( ((SECONDS - started) % 3600) / 60 )) $(( (SECONDS - started) % 60 ))
    last_beat=$SECONDS
  fi
  sleep 2
done
