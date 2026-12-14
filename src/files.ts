import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function mirageHome(): string {
  return process.env.MIRAGE_HOME || join(homedir(), '.mirage');
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {

  }
}

export function tempName(file: string): string {
  return `${file}.mirage-${randomBytes(8).toString('hex')}.tmp`;
}

export function writePrivateFile(file: string, data: string): void {
  const tmp = tempName(file);
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
    try {
      chmodSync(tmp, 0o600);
    } catch {

    }
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
