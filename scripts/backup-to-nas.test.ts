import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  chmodSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'backup-to-nas.sh');

/** Source tree with the two backup trees plus files that must never be copied. */
function makeSourceTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'kiosk-backup-src-'));
  mkdirSync(join(root, 'transactions'), { recursive: true });
  mkdirSync(join(root, 'data', 'fulfilled'), { recursive: true });
  writeFileSync(join(root, 'transactions', 'a.jsonl'), '{"sale":"a"}\n');
  writeFileSync(join(root, 'transactions', 'b.jsonl'), '{"sale":"b"}\n');
  writeFileSync(join(root, 'data', 'fulfilled', 'pi_1.done'), 'fulfilled pi_1\n');
  writeFileSync(join(root, '.env'), 'STRIPE_SECRET_KEY=sk_test_never_backed_up\n');
  writeFileSync(join(root, 'stray.txt'), 'stray\n');
  return root;
}

/** An existing dir standing in for the NAS share. */
function makeDest(): string {
  return mkdtempSync(join(tmpdir(), 'kiosk-backup-dest-'));
}

function runScript(env: Record<string, string>, args: string[] = []) {
  return spawnSync('bash', [SCRIPT, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

function walk(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const p = join(root, entry.name);
    return entry.isDirectory() ? walk(p) : [p];
  });
}

function cleanup(...dirs: string[]) {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}

describe('scripts/backup-to-nas.sh', () => {
  it('dry-run prints dated rsync commands and writes nothing', () => {
    const src = makeSourceTree();
    const dest = makeDest();
    const res = runScript({ APP_DIR: src, REMOTE_DEST: dest, DATE: '2026-11-30' }, ['--dry-run']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('daily/2026-11-30/transactions/');
    expect(res.stdout).toContain('daily/2026-11-30/fulfilled/');
    expect(res.stdout).toContain('--dry-run');
    expect(res.stdout).toContain('--timeout=300');
    expect(res.stdout).not.toMatch(/--del|--remove-source-files|--prune/);
    expect(existsSync(join(dest, 'daily', '2026-11-30', 'transactions', 'a.jsonl'))).toBe(false);
    cleanup(src, dest);
  });

  it('copies both trees into dated snapshot', () => {
    const src = makeSourceTree();
    const dest = makeDest();
    const res = runScript({ APP_DIR: src, REMOTE_DEST: dest, DATE: '2026-11-30' });
    expect(res.status).toBe(0);
    expect(existsSync(join(dest, 'daily', '2026-11-30', 'transactions', 'a.jsonl'))).toBe(true);
    expect(existsSync(join(dest, 'daily', '2026-11-30', 'transactions', 'b.jsonl'))).toBe(true);
    expect(existsSync(join(dest, 'daily', '2026-11-30', 'fulfilled', 'pi_1.done'))).toBe(true);
    expect(res.stdout).toContain('backup complete: daily/2026-11-30');
    cleanup(src, dest);
  });

  it('rerun never deletes from the snapshot', () => {
    const src = makeSourceTree();
    const dest = makeDest();
    const env = { APP_DIR: src, REMOTE_DEST: dest, DATE: '2026-11-30' };
    expect(runScript(env).status).toBe(0);
    writeFileSync(join(dest, 'daily', '2026-11-30', 'transactions', 'keepme.jsonl'), 'keep\n');
    expect(runScript(env).status).toBe(0);
    expect(existsSync(join(dest, 'daily', '2026-11-30', 'transactions', 'keepme.jsonl'))).toBe(true);
    expect(existsSync(join(dest, 'daily', '2026-11-30', 'transactions', 'a.jsonl'))).toBe(true);
    cleanup(src, dest);
  });

  it('missing source dir fails with exit 2', () => {
    const empty = mkdtempSync(join(tmpdir(), 'kiosk-backup-empty-'));
    const res = runScript({ APP_DIR: empty });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('transactions');
    cleanup(empty);
  });

  it.skipIf(process.getuid?.() === 0)('unwritable destination fails non-zero', () => {
    const src = makeSourceTree();
    const dest = makeDest();
    chmodSync(dest, 0o555);
    const res = runScript({ APP_DIR: src, REMOTE_DEST: join(dest, 'share') });
    expect(res.status).not.toBe(0);
    expect(res.status).not.toBe(2);
    chmodSync(dest, 0o755);
    cleanup(src, dest);
  });

  it('script pins unattended-safety flags', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    const code = text
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    expect(code).toContain('BatchMode=yes');
    expect(code).toContain('StrictHostKeyChecking=yes');
    expect(code).toContain('ConnectTimeout=');
    expect(code).toContain('ServerAliveInterval=');
    expect(code).toContain('--timeout=300');
    expect(code).toContain('--backup');
    expect(code).not.toMatch(/--del|--remove-source-files|--prune/);
    expect(spawnSync('bash', ['-n', SCRIPT]).status).toBe(0);
  });

  it('default DATE is local-time today', () => {
    for (const tz of ['Etc/GMT-14', 'Etc/GMT+12']) {
      const src = makeSourceTree();
      const dest = makeDest();
      const res = runScript({ APP_DIR: src, REMOTE_DEST: dest, TZ: tz }, ['--dry-run']);
      const expected = spawnSync('date', ['+%F'], {
        env: { ...process.env, TZ: tz },
        encoding: 'utf8',
      }).stdout.trim();
      expect(res.status).toBe(0);
      expect(res.stdout).toContain(`daily/${expected}/`);
      cleanup(src, dest);
    }
  });

  it('never copies anything outside the two trees', () => {
    const src = makeSourceTree();
    const dest = makeDest();
    const res = runScript({ APP_DIR: src, REMOTE_DEST: dest, DATE: '2026-11-30' });
    expect(res.status).toBe(0);
    const names = walk(dest).map((p) => basename(p));
    expect(names).not.toContain('.env');
    expect(names).not.toContain('stray.txt');
    cleanup(src, dest);
  });

  it('same-day replacement keeps the old version', () => {
    const src = makeSourceTree();
    const dest = makeDest();
    const env = { APP_DIR: src, REMOTE_DEST: dest, DATE: '2026-11-30' };
    expect(runScript(env).status).toBe(0);
    const v1 = readFileSync(join(dest, 'daily', '2026-11-30', 'transactions', 'a.jsonl'), 'utf8');
    writeFileSync(join(src, 'transactions', 'a.jsonl'), '{"sale":"a2"}\n');
    expect(runScript(env).status).toBe(0);
    expect(
      readFileSync(join(dest, 'daily', '2026-11-30', 'transactions', 'a.jsonl'), 'utf8'),
    ).toBe('{"sale":"a2"}\n');
    const txDir = join(dest, 'daily', '2026-11-30', 'transactions');
    const siblings = readdirSync(txDir).filter((n) => /^a\.jsonl\.replaced-\d{6}$/.test(n));
    expect(siblings).toHaveLength(1);
    expect(readFileSync(join(txDir, siblings[0]!), 'utf8')).toBe(v1);
    cleanup(src, dest);
  });
});
