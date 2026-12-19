#!/usr/bin/env bash
# Baton - print the local and public MCP endpoints for the owner.
# Run locally; the token is shown only in your own terminal.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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

port="$(env_value PORT 8787)"
hostname="$(env_value PUBLIC_HOST '')"
token="$(env_value MCP_TOKEN '')"
mode="$(env_value MCP_TUNNEL_MODE quick)"
name="$(env_value MCP_NAME Baton)"

if [[ -z "$token" ]]
then
  echo ".env has no MCP_TOKEN. Run scripts/setup.sh first." >&2
  exit 1
fi

echo
echo "$name endpoints"
echo "  tunnel mode : $mode"
echo "  local health: http://127.0.0.1:$port/healthz"
echo "  local MCP   : http://127.0.0.1:$port/t/$token/mcp"
if [[ -n "$hostname" ]]
then
  echo "  public health: https://$hostname/healthz"
  echo "  public MCP   : https://$hostname/t/$token/mcp"
else
  echo "  public MCP   : (PUBLIC_HOST is empty)"
fi
echo
echo "One URL, one token. The same URL continues a task from any AI."
echo

if command -v node >/dev/null 2>&1
then
  health() {
    local url="$1" label="$2"
    node -e "
      const url = process.argv[1];
      fetch(url, { signal: AbortSignal.timeout(Number(process.argv[2])) })
        .then((r) => r.json())
        .then((j) => { console.log('  ' + process.argv[3] + ': ok=' + j.ok + ' mode=' + j.mode); })
        .catch(() => { console.log('  ' + process.argv[3] + ': not responding'); });
    " "$url" "$3" "$label" 2>/dev/null || true
  }
  echo "Health check"
  health "http://127.0.0.1:$port/healthz" local 5000
  if [[ -n "$hostname" ]]
  then
    health "https://$hostname/healthz" public 15000
  fi
  echo
fi
