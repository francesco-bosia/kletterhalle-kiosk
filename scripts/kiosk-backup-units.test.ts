import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
  rmSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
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

  it('reaches its friendly exit-1 gate even when ssh-keyscan exits non-zero', () => {
    const root = join(tmpdir(), 'installer-keyscan-test-');
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, '.ssh'), { recursive: true });
    // Passphrase-free key already present: real file, fake ssh-keygen vouches for it.
    writeFileSync(join(home, '.ssh', 'id_ed25519'), 'fake-key\n');
    writeFileSync(
      join(bin, 'ssh-keygen'),
      [
        '#!/bin/bash',
        'if [ "$1" = "-F" ]; then exit 1; fi', // host key never found
        'if [ "$1" = "-y" ]; then exit 0; fi', // passphrase-free
        'exit 1',
      ].join('\n'),
    );
    writeFileSync(
      join(bin, 'ssh-keyscan'),
      '#!/bin/bash\necho "ssh-keyscan: connect failed" >&2\nexit 1\n',
    );
    chmodSync(join(bin, 'ssh-keygen'), 0o755);
    chmodSync(join(bin, 'ssh-keyscan'), 0o755);

    try {
      const run = spawnSync('bash', [installerPath], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: home },
      });
      const output = `${run.stdout}${run.stderr}`;
      expect(run.status).toBe(1);
      expect(output).toContain('could not fetch NAS host key');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
