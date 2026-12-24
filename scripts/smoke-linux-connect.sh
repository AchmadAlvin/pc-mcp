#!/usr/bin/env bash
# Self-contained checks for `baton connect -Copy` on Linux/macOS shells.
# Uses a throwaway repo copy, a fake quick-tunnel log and fake clipboard helpers.
set -uo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/baton-connect-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT

pass=0
failed=0
check() {
  local name="$1"
  shift
  if "$@"
  then
    pass=$((pass + 1))
    echo "  ok   $name"
  else
    failed=$((failed + 1))
    echo "  FAIL $name"
  fi
}

token="test-token-0123456789abcdefghijklmnopqrstuvwxyz"
expected="https://demo-quick-123.trycloudflare.com/t/${token}/mcp"

mkdir -p "$work/repo/scripts" "$work/repo/logs" "$work/bin"
cp "$repo/scripts/baton-cli.sh" "$work/repo/scripts/baton-cli.sh"
cp "$repo/scripts/baton-cli.sh" "$work/repo/scripts/baton_connect"
chmod +x "$work/repo/scripts/baton-cli.sh" "$work/repo/scripts/baton_connect"

cat > "$work/repo/.env" <<EOF
MCP_TOKEN=${token}
MCP_NAME=Baton
HOST=127.0.0.1
PORT=18999
MCP_MODE=standard
PUBLIC_HOST=
EOF

cat > "$work/repo/logs/quick-tunnel.err.log" <<'EOF'
2026-01-01T00:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...
2026-01-01T00:00:01Z INF |  https://old-quick-url.trycloudflare.com  |
2026-01-01T00:00:02Z INF |  https://demo-quick-123.trycloudflare.com  |
EOF

cat > "$work/bin/wl-copy" <<'EOF'
#!/usr/bin/env bash
if [[ "${BATON_TEST_WL_FAIL:-0}" == "1" ]]; then exit 1; fi
cat > "${BATON_TEST_OUT:?missing BATON_TEST_OUT}"
EOF
cat > "$work/bin/xclip" <<'EOF'
#!/usr/bin/env bash
if [[ "${BATON_TEST_XCLIP_FAIL:-0}" == "1" ]]; then exit 1; fi
if [[ -n "${BATON_TEST_ARGS:-}" ]]; then printf '%s\n' "$*" > "$BATON_TEST_ARGS"; fi
cat > "${BATON_TEST_OUT:?missing BATON_TEST_OUT}"
EOF
cat > "$work/bin/xsel" <<'EOF'
#!/usr/bin/env bash
if [[ "${BATON_TEST_XSEL_FAIL:-0}" == "1" ]]; then exit 1; fi
cat > "${BATON_TEST_OUT:?missing BATON_TEST_OUT}"
EOF
chmod +x "$work/bin/wl-copy" "$work/bin/xclip" "$work/bin/xsel"

echo
echo '[quick tunnel + -Copy on Wayland]'
rm -f "$work/out1"
status=0
output="$(DISPLAY= WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland BATON_TEST_OUT="$work/out1" PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton-cli.sh" connect -Copy 2>&1)" || status=$?
check 'exit 0 when the quick tunnel URL is copied' test "$status" -eq 0
check 'clipboard contains the quick tunnel connector URL' test "$(cat "$work/out1" 2>/dev/null || true)" = "$expected"
check 'output mentions the wl-copy helper' grep -q 'disalin ke clipboard (wl-copy)' <<< "$output"
check 'output uses the newest quick tunnel URL only' bash -c '[[ "$1" == *"demo-quick-123"* && "$1" != *"old-quick-url"* ]]' _ "$output"
check 'output prints the public connector URL' grep -qF "$expected" <<< "$output"

echo
echo '[plain baton connect without copying]'
rm -f "$work/out-plain"
status=0
output="$(DISPLAY= WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland BATON_TEST_OUT="$work/out-plain" PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton-cli.sh" connect 2>&1)" || status=$?
check 'plain connect exits 0' test "$status" -eq 0
check 'plain connect prints the quick tunnel URL' grep -qF "$expected" <<< "$output"
check 'plain connect does not touch the clipboard' test ! -e "$work/out-plain"

echo
echo '[unknown option is rejected]'
status=0
output="$(PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton-cli.sh" connect --bogus 2>&1)" || status=$?
check 'unknown option exits 2' test "$status" -eq 2
check 'unknown option mentions -Copy' grep -q -- '-Copy' <<< "$output"

echo
echo '[missing public URL with -Copy exits nonzero]'
mv "$work/repo/logs/quick-tunnel.err.log" "$work/quick-tunnel.err.log.bak"
rm -f "$work/out-nourl"
status=0
output="$(DISPLAY= WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland BATON_TEST_OUT="$work/out-nourl" PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton-cli.sh" connect -Copy 2>&1)" || status=$?
check 'missing public URL exits nonzero' test "$status" -ne 0
check 'missing public URL explains how to start Baton' grep -q 'Nyalakan dulu' <<< "$output"
check 'nothing is copied when there is no public URL' test ! -e "$work/out-nourl"
mv "$work/quick-tunnel.err.log.bak" "$work/repo/logs/quick-tunnel.err.log"

echo
echo '[--copy falls back from failing wl-copy to xclip]'
rm -f "$work/out2" "$work/xclip-args"
status=0
output="$(DISPLAY=:1 WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland BATON_TEST_WL_FAIL=1 BATON_TEST_OUT="$work/out2" BATON_TEST_ARGS="$work/xclip-args" PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton-cli.sh" connect --copy 2>&1)" || status=$?
check 'exit 0 after falling back to xclip' test "$status" -eq 0
check 'clipboard contains the URL via xclip' test "$(cat "$work/out2" 2>/dev/null || true)" = "$expected"
check 'output mentions the xclip helper' grep -q 'disalin ke clipboard (xclip)' <<< "$output"
check 'xclip is called with -selection clipboard' grep -q -- '-selection clipboard' "$work/xclip-args"

echo
echo '[X11 xsel fallback]'
rm -f "$work/out3"
status=0
output="$(DISPLAY=:1 WAYLAND_DISPLAY= XDG_SESSION_TYPE=x11 BATON_TEST_XCLIP_FAIL=1 BATON_TEST_OUT="$work/out3" PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton-cli.sh" connect -copy 2>&1)" || status=$?
check '-copy is accepted regardless of case' test "$status" -eq 0
check 'clipboard contains the URL via xsel' test "$(cat "$work/out3" 2>/dev/null || true)" = "$expected"
check 'output mentions the xsel helper' grep -q 'disalin ke clipboard (xsel)' <<< "$output"

echo
echo '[baton_connect -Copy alias]'
rm -f "$work/out4"
status=0
output="$(DISPLAY= WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland BATON_TEST_OUT="$work/out4" PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton_connect" -Copy 2>&1)" || status=$?
check 'baton_connect -Copy works' test "$status" -eq 0
check 'alias copied the connector URL' test "$(cat "$work/out4" 2>/dev/null || true)" = "$expected"

echo
echo '[named tunnel PUBLIC_HOST still wins]'
sed -i 's/^PUBLIC_HOST=.*/PUBLIC_HOST=mcp.example.com/' "$work/repo/.env"
rm -f "$work/out5"
status=0
output="$(DISPLAY= WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland BATON_TEST_OUT="$work/out5" PATH="$work/bin:$PATH" bash "$work/repo/scripts/baton-cli.sh" connect -Copy 2>&1)" || status=$?
check 'named tunnel exit 0' test "$status" -eq 0
check 'named tunnel URL is copied instead of quick tunnel' test "$(cat "$work/out5" 2>/dev/null || true)" = "https://mcp.example.com/t/${token}/mcp"

if [[ "$(uname -s)" == "Linux" ]]
then
  echo
  echo '[missing clipboard helper gives an install hint]'
  minbin="$work/minbin"
  mkdir -p "$minbin"
  for cmd in bash sh env grep tail tr uname dirname readlink node timeout cat
  do
    target="$(command -v "$cmd" 2>/dev/null || true)"
    [[ -n "$target" ]] && ln -sf "$target" "$minbin/$cmd"
  done
  sed -i 's/^PUBLIC_HOST=.*/PUBLIC_HOST=/' "$work/repo/.env"
  status=0
  output="$(DISPLAY= WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland PATH="$minbin" "$minbin/bash" "$work/repo/scripts/baton-cli.sh" connect -Copy 2>&1)" || status=$?
  check 'missing clipboard helper exits nonzero' test "$status" -ne 0
  check 'missing helper explains what to install' grep -q 'wl-clipboard' <<< "$output"
fi

echo
echo "${pass} passed, ${failed} failed"
exit "$failed"
