#!/bin/bash
#
# install-backup-timer.sh — install the nightly NAS-backup units on the Pi.
#
# Installs kiosk-backup.{service,timer} into /etc/systemd/system/ and enables
# the timer. Also makes sure the Pi has a passphrase-free ed25519 key (the
# backup service runs without an ssh-agent) and pre-seeds the NAS host key so
# the unattended run can use StrictHostKeyChecking=yes.
#
# The service is deliberately NOT started here: the NAS does not accept the
# Pi's key yet — the one-time ssh-copy-id happens after this script (printed
# as a next step below). Safe to re-run (idempotent).
#
# Usage (as francesco, on the Pi):
#   ./scripts/install-backup-timer.sh
#

set -euo pipefail

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
print_status()  { echo -e "${GREEN}[✓]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[!]${NC} $1"; }
print_error()   { echo -e "${RED}[✗]${NC} $1"; }

if [ "$EUID" -eq 0 ]; then
    print_error "Do not run as root. Run as francesco (sudo is invoked where needed)."
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- Pi key: present and passphrase-free -------------------------------------
echo "Checking Pi SSH key..."
mkdir -p ~/.ssh
chmod 700 ~/.ssh
if [ ! -f ~/.ssh/id_ed25519 ]; then
    ssh-keygen -t ed25519 -N '' -f ~/.ssh/id_ed25519
    print_status "created ~/.ssh/id_ed25519"
fi
if ! ssh-keygen -y -P '' -f ~/.ssh/id_ed25519 >/dev/null 2>&1; then
    print_error "~/.ssh/id_ed25519 has a passphrase — unattended runs would fail."
    exit 1
fi
print_status "Pi key present and passphrase-free"

# --- NAS host key: pre-seed so StrictHostKeyChecking=yes works ----------------
# ssh-keygen -F also matches hashed known_hosts entries; ssh-keyscan's exit
# code is unreliable when it gets no keys, so the re-check below is the gate.
echo "Seeding NAS host key..."
if ! ssh-keygen -F nastuechli >/dev/null 2>&1; then
    # `|| true`: keyscan's exit code is unreliable — the ssh-keygen -F re-check
    # below is the gate. Without it, set -e would abort here and skip the
    # friendly error when keyscan exits non-zero.
    ssh-keyscan -T 10 -t ed25519 nastuechli >> ~/.ssh/known_hosts || true
fi
if ! ssh-keygen -F nastuechli >/dev/null 2>&1; then
    print_error "could not fetch NAS host key (NAS/Tailscale unreachable?)"
    exit 1
fi
print_status "nastuechli host key pinned in ~/.ssh/known_hosts"

# --- Units ---------------------------------------------------------------------
echo "Installing systemd units..."
sudo cp "$SCRIPT_DIR/kiosk-backup.service" /etc/systemd/system/kiosk-backup.service
sudo cp "$SCRIPT_DIR/kiosk-backup.timer" /etc/systemd/system/kiosk-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now kiosk-backup.timer
print_status "kiosk-backup.timer enabled (next run: systemctl list-timers kiosk-backup.timer)"

# --- Next steps (human, own terminal — needs the NAS password) ----------------
echo ""
print_warning "The backup service is NOT started here — the NAS does not accept the"
print_warning "Pi's key yet. One-time step, in YOUR OWN terminal (needs the NAS password):"
echo ""
echo "    ssh -t francesco@kletterhalle 'ssh-copy-id -i ~/.ssh/id_ed25519.pub kletterhalle@nastuechli'"
echo ""
print_warning "Then verify passwordless rsync + share path (Task 5 step 3):"
echo '    ssh francesco@kletterhalle '\''rsync -e "ssh -o BatchMode=yes -o ConnectTimeout=20" --list-only kletterhalle@nastuechli:/volume1/kletterhalle/; echo exit=$?'\'''
echo ""
print_warning "End-to-end + failure-mode checks (Task 6): trigger kiosk-backup.service via"
print_warning "systemd once, count files on both sides, then force a failure with"
print_warning "REMOTE_HOST set to an unused tailnet IP and confirm the unit shows failed."
