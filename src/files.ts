import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function mirageHome(): string {
  return process.env.MIRAGE_HOME || join(homedir(), '.mirage');
}

/** Create a directory (and parents) readable only by the current user. */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Not fatal on filesystems that ignore permissions.
  }
}

/**
 * A fresh, unguessable temporary name next to `file`. Open it with flag "wx": that fails on
 * anything already there, including a symlink someone planted to catch the write.
 */
export function tempName(file: string): string {
  return `${file}.mirage-${randomBytes(8).toString('hex')}.tmp`;
}

/**
 * Write a file readable only by the current user. The data goes to a temporary
 * file first and is renamed into place, so a crash never leaves a half-written file.
 */
export function writePrivateFile(file: string, data: string): void {
  const tmp = tempName(file);
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Not fatal on filesystems that ignore permissions.
    }
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
