import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { clearKeyCache } from '../../src/keystore.js';

/** Temporary MIRAGE_HOME with a key file (never the real keychain), restored afterwards. */
export function useTempHome(): { home: () => string; env: () => NodeJS.ProcessEnv } {
  let home = '';
  const keys = ['MIRAGE_HOME', 'MIRAGE_KEY_STORE', 'MIRAGE_PASSPHRASE'] as const;
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  beforeAll(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'mirage-agent-home-')));
    process.env.MIRAGE_HOME = home;
    process.env.MIRAGE_KEY_STORE = 'file';
    delete process.env.MIRAGE_PASSPHRASE;
    clearKeyCache();
  });
  afterAll(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    clearKeyCache();
    rmSync(home, { recursive: true, force: true });
  });
  return {
    home: () => home,
    env: () => ({ ...process.env, MIRAGE_HOME: home, MIRAGE_KEY_STORE: 'file', MIRAGE_PASSPHRASE: '' }),
  };
}

/** A fresh temporary folder (real path), removed after the file's tests. */
export function tempDir(prefix: string): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  afterAll(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** Small seeded random generator, so property tests are repeatable. */
export function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
  };
}
