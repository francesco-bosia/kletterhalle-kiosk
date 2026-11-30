#!/usr/bin/env bash
#
# backup-to-nas.sh — nightly, delete-proof push of the kiosk's sales records
# to the client's NAS (Synology "nastuechli", shared folder "kletterhalle").
#
# Layout on the NAS:  <REMOTE_DIR>/daily/<local-date>/{transactions,fulfilled}/
# Every run writes a FULL snapshot into today's folder. Nothing on the NAS is
# ever deleted or pruned (no retention job exists, ever); if a rerun would
# replace a file, the previous version is kept as <name>.replaced-<HHMMSS>.
#
# MANUAL RESTORE (from any machine with NAS access):
#   1. Pick the newest daily/<date>/ folder.
#   2. Copy its transactions/ over ~/Documents/kletterhalle-kiosk/transactions/
#      and its fulfilled/ over ~/Documents/kletterhalle-kiosk/data/fulfilled/
#      (ignore *.replaced-* files — they are historical versions).
#   3. Restart the kiosk:  sudo systemctl restart kletterhalle.service
#
# NAS PREREQUISITES (one-time, DSM web UI):
#   - Control Panel → Terminal & SNMP → SSH service enabled (port 22)
#   - Control Panel → File Services → rsync → "Enable rsync service"
#   - Control Panel → User & Group → Advanced → "Enable user home service"
#   - User kletterhalle: Read/Write on the "kletterhalle" shared folder,
#     Applications → rsync allowed
#   - The Pi's ~/.ssh/id_ed25519 authorized for kletterhalle@nastuechli
#     (one-time ssh-copy-id; the installer prints the exact command)
#
# Env overrides (all optional): APP_DIR, REMOTE_USER, REMOTE_HOST, REMOTE_DIR,
# REMOTE_DEST, DATE. Arg --dry-run: print what would be transferred, write
# nothing.

set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/Documents/kletterhalle-kiosk}"
REMOTE_USER="${REMOTE_USER:-kletterhalle}"
REMOTE_HOST="${REMOTE_HOST:-nastuechli}"
REMOTE_DIR="${REMOTE_DIR:-/volume1/kletterhalle}"
REMOTE_DEST="${REMOTE_DEST:-${REMOTE_USER}@${REMOTE_HOST}:${REMOTE_DIR}}"
DATE="${DATE:-$(date +%F)}"
RUN_TS="$(date +%H%M%S)"

# Unattended-safe ssh: never prompt, never hang (BatchMode, pinned host key,
# bounded connect and keepalive).
SSH="ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"

DRY_RUN=()
if [ "${1:-}" = "--dry-run" ]; then
  DRY_RUN=(--dry-run --itemize-changes)
fi

if [ ! -d "$APP_DIR/transactions" ]; then
  echo "backup-to-nas: missing source dir: $APP_DIR/transactions" >&2
  exit 2
fi
if [ ! -d "$APP_DIR/data/fulfilled" ]; then
  echo "backup-to-nas: missing source dir: $APP_DIR/data/fulfilled" >&2
  exit 2
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/daily/$DATE/transactions" "$tmp/daily/$DATE/fulfilled"

common=(-a --timeout=300 --backup --suffix=".replaced-$RUN_TS")

# Create the nested dated dirs without --mkpath (a receiver-side option; the
# NAS's rsync version is unknown): rsync an empty local skeleton. Syncing
# empty dirs creates directories and removes nothing.
cmd=(rsync -a -r "${common[@]}" "${DRY_RUN[@]}" -e "$SSH" "$tmp/" "$REMOTE_DEST/")
printf '+ %s\n' "${cmd[*]}"
"${cmd[@]}"

for name in transactions fulfilled; do
  if [ "$name" = "transactions" ]; then
    src="$APP_DIR/transactions/"
  else
    src="$APP_DIR/data/fulfilled/"
  fi
  cmd=(rsync "${common[@]}" "${DRY_RUN[@]}" -e "$SSH" "$src" "$REMOTE_DEST/daily/$DATE/$name/")
  printf '+ %s\n' "${cmd[*]}"
  "${cmd[@]}"
done

echo "backup complete: daily/$DATE"
