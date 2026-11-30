import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const service = readFileSync(join(dir, 'kiosk-backup.service'), 'utf8');
const timer = readFileSync(join(dir, 'kiosk-backup.timer'), 'utf8');
const installerPath = join(dir, 'install-backup-timer.sh');
const installer = readFileSync(installerPath, 'utf8');

describe('kiosk-backup.timer', () => {
  it('fires daily at 23:30 local time and catches up on missed runs', () => {
    expect(timer).toContain('OnCalendar=*-*-* 23:30:00');
    expect(timer).toContain('Persistent=true');
  });

  it('is enabled via timers.target', () => {
    expect(timer).toContain('WantedBy=timers.target');
  });
});

describe('kiosk-backup.service', () => {
  it('is a oneshot running the backup script as francesco with a start timeout', () => {
    expect(service).toContain('Type=oneshot');
    expect(service).toContain('User=francesco');
    expect(service).toContain(
      'ExecStart=/bin/bash /home/francesco/Documents/kletterhalle-kiosk/scripts/backup-to-nas.sh',
    );
    expect(service).toContain('TimeoutStartSec=30min');
  });

  it('orders after network-online.target and tailscaled (never the .service typo)', () => {
    expect(service).toContain('Wants=network-online.target');
    expect(service).toContain('After=network-online.target tailscaled.service');
    expect(service).not.toContain('network-online.service');
  });

  it('retries failures but not missing-source-dir config errors', () => {
    expect(service).toContain('Restart=on-failure');
    expect(service).toContain('RestartPreventExitStatus=2');
  });

  it('has no [Install] section — only the timer is enabled', () => {
    expect(service).not.toContain('[Install]');
  });
});

describe('install-backup-timer.sh', () => {
  it('refuses root and installs units with sudo', () => {
    expect(installer).toContain('EUID');
    expect(installer).toContain('sudo systemctl daemon-reload');
    expect(installer).toContain('sudo systemctl enable --now kiosk-backup.timer');
  });

  it('seeds and verifies the NAS host key without grepping known_hosts', () => {
    expect(installer).toContain('ssh-keyscan');
    expect(installer).toContain('-t ed25519');
    expect(installer).toContain('ssh-keygen -F nastuechli');
    expect(installer).not.toMatch(/grep -q "nastuechli"|grep -q nastuechli/);
  });

  it('checks the Pi key exists and is passphrase-free', () => {
    expect(installer).toContain("ssh-keygen -y -P ''");
    expect(installer).toContain('-t ed25519');
  });

  it('prints the ssh-copy-id hint but never starts the service', () => {
    expect(installer).toContain('id_ed25519.pub');
    const offenders = installer
      .split('\n')
      .filter((line) => /^\s*(sudo\s+)?systemctl\s+start\b/.test(line));
    expect(offenders).toEqual([]);
  });

  it('parses clean under bash -n', () => {
    expect(spawnSync('bash', ['-n', installerPath]).status).toBe(0);
  });
});
