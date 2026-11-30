# NAS Backup of Sales Records — Design

**Date:** 2026-11-30
**Status:** proposed

## Intent

The kiosk's sales records (transaction logs + fulfillment markers) exist only
on the Pi's SD card. If the Pi dies, is stolen, or the SD card wears out, the
client loses the complete sales history (~CHF 16,000 across 717 sales so far,
growing daily) and the audit trail behind the Stripe bookkeeping. Copy the
records nightly to the client's NAS ("nastuechli", shared folder "kletterhalle",
user `kletterhalle`) so a replacement Pi can be fully repopulated.

## Goals

- Unattended nightly push of `transactions/` and `data/fulfilled/` from the
  Pi to the NAS shared folder, over SSH (Tailscale-resolvable hostname
  `nastuechli`, so it works regardless of LAN topology).
- Nothing on the NAS is ever deleted, overwritten-with-loss, or pruned
  (explicit requirement: "keep without deleting").
- Self-healing: a missed or failed run (NAS off, Pi off, internet down) costs
  nothing — the next successful run carries the complete state again.
- Restorable by hand in minutes: copy the newest snapshot folder back.

## Non-goals / anti-goals

- **No secrets in the backup.** The Pi's `.env` (live Stripe secret key) is
  deliberately excluded. Disaster recovery of the key is handled outside this
  system (re-issue from the Stripe Dashboard; Francesco holds deploy access).
- No backup of the app itself — the Pi is rebuilt from git (`deploy.sh` flow).
- No restore automation, no monitoring/alerting (failure is visible in
  `systemctl status` / journal; the support contract treats backup as an
  on-demand concern, this is infrastructure for it, not a monitored service).
- No deletion ever — including no size-based pruning. Projected growth:
  a full snapshot per day is currently < 1 MB and grows ~1–2 KB/day;
  ~2–3 GB after 5 years of daily snapshots. Negligible for a NAS.

## Constraints

- Runs on the Pi as user `francesco` (owns the app dir and the SSH key).
- Must be a **system-level** systemd timer: user units never start on this Pi
  (labwc/Wayland never activates `graphical-session.target` — known trap,
  see 2026-06-11-persistent-kiosk-systemd-design.md).
- NAS path under the SSH login is a Synology; the shared folder is expected at
  `/volume1/kletterhalle` (verify at first login, adjust one variable).
- Timezone Europe/Zurich on the Pi; schedule in local time.

## Approaches considered

1. **rsync over SSH, Pi pushes (chosen).** No mounts, no extra packages,
   encrypted, one pre-installed SSH key, works over Tailscale. Needs SSH
   enabled for the NAS user (it is, port 22 open) and a one-time interactive
   `ssh-copy-id`.
2. **SMB mount + copy.** Adds a CIFS entry to fstab (boot-hang risk when the
   NAS is down, `nofail` only mitigates) plus a credentials file on the Pi.
   No advantage over rsync here.
3. **NAS pulls from the Pi.** Keeps the Pi passive, but requires DSM-side
   configuration by hand (outside the repo, not reproducible) and inbound SSH
   to the Pi. Rejected.

## Design

**NAS layout** (inside shared folder `kletterhalle`):

```
kletterhalle/                  ← the shared folder (existing)
└── daily/
    ├── 2026-11-30/
    │   ├── transactions/      ← full copy of transactions/*.jsonl
    │   └── fulfilled/         ← full copy of data/fulfilled/*.done
    ├── 2026-12-01/
    └── ...
```

Each run writes a full snapshot into `daily/<today>/`. Same-day reruns
(manual test, catch-up after power loss) rsync into the same dated folder —
files only get added or grow, nothing is removed. No `--delete`, ever.
If a rerun would replace a file on the NAS, the previous version is kept
as `<name>.replaced-<HHMMSS>` (`rsync --backup`), so even same-day
reruns never lose data.
A gap day simply has no folder; the next snapshot contains everything since
files on the Pi are append-only.

**Script** — `scripts/backup-to-nas.sh` (repo, ships to Pi via `git pull`):

- `rsync -a transactions/` and `data/fulfilled/` →
  `kletterhalle@nastuechli:/volume1/kletterhalle/daily/<date>/…`
  (path prefix in a variable at the top, adjustable after first login).
- Strict host-key checking (host key pre-seeded at install time).
- Non-zero exit on failure so systemd shows the unit as failed.

**Scheduling** — `scripts/install-backup-timer.sh` installs (sudo, same
pattern as `setup-systemd.sh`):

- `kiosk-backup.service` — `Type=oneshot`, `User=francesco`,
  `Wants=network-online.target`, `After=network-online.target tailscaled.service`.
- `kiosk-backup.timer` — `OnCalendar=*-*-* 23:30` (local), `Persistent=true`
  (a run missed while powered off fires at next boot), daily.
- The installer also seeds the NAS host key into `~/.ssh/known_hosts` via
  `ssh-keyscan`, then prints the one `ssh-copy-id` command for the human step.

**One-time manual step** (only step needing the NAS password):

```
ssh francesco@kletterhalle 'ssh-copy-id -i ~/.ssh/id_ed25519.pub kletterhalle@nastuechli'
```

**Restore** (documented in the script header): from any machine with NAS
access, copy the newest `daily/<date>/transactions/` → Pi
`~/Documents/kletterhalle-kiosk/transactions/` and `fulfilled/` →
`data/fulfilled/`, then restart `kletterhalle.service`.

## Left to the builder

- Exact remote path of the shared folder under the SSH login (discover at
  first login; Synology usually `/volume1/kletterhalle`).
- Unit/file naming details; whether `ssh-keyscan` needs `-p 22` explicit.
- Verify a real end-to-end run and a forced failure (NAS unreachable) both
  behave (snapshot written / unit shows failed, next day recovers).
