import { randomBytes } from 'node:crypto';
import { linkSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { ensurePrivateDir } from './files.js';
import { Vault, vaultDir, vaultPath } from './vault.js';

export const LOCK_RENEW_MS = 2_000;
export const LOCK_STALE_MS = 30_000;

export const LOCK_WAIT_MS = 120_000;

interface LockInfo {
  pid: number;
  token: string;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLock(file: string): (LockInfo & { mtimeMs: number }) | undefined {
  try {
    const info = JSON.parse(readFileSync(file, 'utf8')) as LockInfo;
    return { ...info, mtimeMs: statSync(file).mtimeMs };
  } catch {
    return undefined;
  }
}

function fileAge(file: string): number {
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function withLockFile<T>(file: string, fn: () => Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T> {
  const token = randomBytes(8).toString('hex');
  const started = Date.now();

  const tmp = `${file}.${process.pid}.${token}`;
  writeFileSync(tmp, JSON.stringify({ pid: process.pid, token }), { mode: 0o600 });
  try {
    for (;;) {
      try {
        linkSync(tmp, file);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const held = readLock(file);
      const unreadable = held === undefined && fileAge(file) > LOCK_STALE_MS;
      const stale = unreadable || (held !== undefined && (!pidAlive(held.pid) || Date.now() - held.mtimeMs > LOCK_STALE_MS));
      if (stale) {

        const again = readLock(file);
        if (held ? again?.token === held.token : again === undefined && fileAge(file) > LOCK_STALE_MS) {
          try {
            unlinkSync(file);
          } catch {

          }
        }
        continue;
      }
      if (Date.now() - started > waitMs) throw new Error('the vault is busy (another mirage process is using it)');
      await sleep(25 + Math.random() * 50);
    }
  } finally {
    try {
      unlinkSync(tmp);
    } catch {

    }
  }
  const renew = setInterval(() => {
    try {
      const now = new Date();
      utimesSync(file, now, now);
    } catch {

    }
  }, LOCK_RENEW_MS);
  renew.unref();
  try {
    return await fn();
  } finally {
    clearInterval(renew);
    if (readLock(file)?.token === token) {
      try {
        unlinkSync(file);
      } catch {

      }
    }
  }
}

const queues = new Map<string, Promise<unknown>>();

export function withVault<T>(name: string, fn: (vault: Vault) => Promise<T>): Promise<T> {
  const prev = queues.get(name) ?? Promise.resolve();
  const run = prev.then(
    () => locked(name, fn),
    () => locked(name, fn),
  );
  queues.set(
    name,
    run.catch(() => undefined),
  );
  return run;
}

async function locked<T>(name: string, fn: (vault: Vault) => Promise<T>): Promise<T> {
  ensurePrivateDir(vaultDir());
  return withLockFile(`${vaultPath(name)}.lock`, async () => {
    const vault = Vault.load(name);
    const before = JSON.stringify(vault.entries);
    const out = await fn(vault);
    if (JSON.stringify(vault.entries) !== before) vault.save();
    return out;
  });
}
