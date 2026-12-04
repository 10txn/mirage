import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { EntityType, VaultEntry } from './types.js';

export const CASE_SENSITIVE_TYPES: ReadonlySet<EntityType> = new Set(['PERSON', 'PLACE', 'ORG', 'POSTCODE', 'ADDRESS', 'NINO']);

const VAULT_NAME_RE = /^[\w.-]+$/;

export function mirageHome(): string {
  return process.env.MIRAGE_HOME || join(homedir(), '.mirage');
}

export function vaultDir(): string {
  return join(mirageHome(), 'vaults');
}

export function validateVaultName(name: string): string {
  if (!VAULT_NAME_RE.test(name) || name === '.' || name === '..') {
    throw new Error(`Invalid vault name "${name}": use letters, digits, "_", "-" or "."`);
  }
  return name;
}

export function vaultPath(name: string): string {
  return join(vaultDir(), `${validateVaultName(name)}.json`);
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

/** Write a file readable only by the current user. */
export function writePrivateFile(file: string, data: string): void {
  writeFileSync(file, data, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Not fatal on filesystems that ignore permissions.
  }
}

interface VaultFile {
  version: 1;
  entries: VaultEntry[];
}

/** Maps real values to fakes for one conversation. */
export class Vault {
  entries: VaultEntry[] = [];

  constructor(readonly name = 'default') {
    validateVaultName(name);
  }

  get path(): string {
    return vaultPath(this.name);
  }

  static load(name = 'default'): Vault {
    const vault = new Vault(name);
    const file = vaultPath(name);
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf8')) as Partial<VaultFile>;
      vault.entries = Array.isArray(data.entries) ? data.entries : [];
    }
    return vault;
  }

  save(): void {
    ensurePrivateDir(vaultDir());
    const data: VaultFile = { version: 1, entries: this.entries };
    writePrivateFile(this.path, JSON.stringify(data, null, 2) + '\n');
  }

  static list(): string[] {
    const dir = vaultDir();
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5))
      .sort();
  }

  /** Forget every mapping and delete the file on disk. */
  clear(): void {
    this.entries = [];
    rmSync(this.path, { force: true });
  }

  add(entry: Omit<VaultEntry, 'caseSensitive' | 'direction'> & Partial<Pick<VaultEntry, 'caseSensitive' | 'direction'>>): VaultEntry {
    const full: VaultEntry = {
      type: entry.type,
      original: entry.original,
      fake: entry.fake,
      caseSensitive: entry.caseSensitive ?? CASE_SENSITIVE_TYPES.has(entry.type),
      direction: entry.direction ?? 'both',
    };
    this.entries.push(full);
    return full;
  }

  private static same(entry: VaultEntry, original: string): boolean {
    return entry.caseSensitive ? entry.original === original : entry.original.toLowerCase() === original.toLowerCase();
  }

  /** Both-direction entry for this original, if any. */
  findOriginal(original: string): VaultEntry | undefined {
    return this.entries.find((e) => e.direction === 'both' && Vault.same(e, original));
  }

  /** Any entry for this original, including restore-only ones. */
  findAnyOriginal(original: string): VaultEntry | undefined {
    return this.findOriginal(original) ?? this.entries.find((e) => Vault.same(e, original));
  }

  /** True if the value is already used as a fake or an original (case-insensitive). */
  isUsed(value: string): boolean {
    const v = value.toLowerCase();
    return this.entries.some((e) => e.fake.toLowerCase() === v || e.original.toLowerCase() === v);
  }

  countOfType(type: EntityType): number {
    return this.entries.filter((e) => e.type === type).length;
  }
}
