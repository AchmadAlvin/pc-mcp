#!/usr/bin/env bash
# Install the Linux/macOS Baton terminal commands (baton, baton_health, ...).
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cli="$repo/scripts/baton-cli.sh"
chmod +x "$cli"

if [[ -n "${PREFIX:-}" ]]
then
  bindir="${PREFIX%/}/bin"
elif [[ -w /usr/local/bin ]]
then
  bindir=/usr/local/bin
elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null
then
  bindir=/usr/local/bin
  sudo="sudo"
else
  bindir="$HOME/.local/bin"
fi
sudo="${sudo:-}"
mkdir -p "$bindir"
if [[ -n "$sudo" ]]
then
  sudo mkdir -p "$bindir"
fi

commands=(
  baton
  baton_start baton_health baton_connect baton_stop baton_resume baton_end
  baton_refresh baton_status baton_logs baton_tools baton_autostart
  baton_setup baton_version baton_help
  baton_rasah_takon baton_takon baton_ora_takon
)

for name in "${commands[@]}"
do
  if [[ -n "$sudo" ]]
  then
    sudo ln -sfn "$cli" "$bindir/$name"
  else
    ln -sfn "$cli" "$bindir/$name"
  fi
done

echo "Perintah Baton terpasang di $bindir:"
echo "  baton, baton_health, baton_connect, baton_stop, baton_resume, baton_end,"
echo "  baton_refresh, baton_status, baton_logs, baton_tools, baton_autostart,"
echo "  baton_rasah_takon, baton_takon, baton_setup, baton_version, baton_help"
case ":$PATH:" in
  *":$bindir:"*) ;;
  *) echo "Catatan: tambahkan $bindir ke PATH kamu." ;;
esac
