import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePrivateDir, mirageHome, writePrivateFile } from './files.js';
import { KEY_SOURCES, keyForReading, keyForWriting, type KeySource } from './keystore.js';
import type { EntityType, VaultEntry } from './types.js';

export { ensurePrivateDir, mirageHome, writePrivateFile } from './files.js';

export const CASE_SENSITIVE_TYPES: ReadonlySet<EntityType> = new Set(['PERSON', 'PLACE', 'ORG', 'POSTCODE', 'ADDRESS', 'NINO']);

const VAULT_NAME_RE = /^[\w.-]+$/;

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

/** Version 1: plain JSON, from before vaults were encrypted. Migrated on load. */
interface PlainVaultFile {
  version?: 1;
  entries?: VaultEntry[];
}

/** Version 2: the entries encrypted with AES-256-GCM. */
interface EncryptedVaultFile {
  version: 2;
  cipher: 'aes-256-gcm';
  key: KeySource;
  salt?: string;
  iv: string;
  tag: string;
  data: string;
}

const CIPHER = 'aes-256-gcm';

/** Binds the header to the ciphertext, so changing the key source or salt fails authentication. */
function additionalData(key: KeySource, salt?: string): Buffer {
  return Buffer.from(`mirage-vault:2:${key}:${salt ?? ''}`, 'utf8');
}

function encrypt(entries: VaultEntry[]): EncryptedVaultFile {
  const { source, key, salt } = keyForWriting();
  const saltText = salt?.toString('base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, key, iv);
  cipher.setAAD(additionalData(source, saltText));
  const data = Buffer.concat([cipher.update(JSON.stringify({ entries }), 'utf8'), cipher.final()]);
  return {
    version: 2,
    cipher: CIPHER,
    key: source,
    ...(saltText ? { salt: saltText } : {}),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function decrypt(file: EncryptedVaultFile, name: string): VaultEntry[] {
  if (file.cipher !== CIPHER || !KEY_SOURCES.includes(file.key)) {
    throw new Error(`Vault "${name}" uses an unsupported format.`);
  }
  const key = keyForReading(file.key, file.salt ? Buffer.from(file.salt, 'base64') : undefined);
  try {
    const decipher = createDecipheriv(CIPHER, key, Buffer.from(file.iv, 'base64'));
    decipher.setAAD(additionalData(file.key, file.salt));
    decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
    const text = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8');
    const data = JSON.parse(text) as { entries?: VaultEntry[] };
    return Array.isArray(data.entries) ? data.entries : [];
  } catch {
    const hint = file.key === 'passphrase' ? ' Check MIRAGE_PASSPHRASE.' : '';
    throw new Error(`Could not decrypt vault "${name}": the key is wrong or the file was changed.${hint}`);
  }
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
    if (!existsSync(file)) return vault;
    const data = JSON.parse(readFileSync(file, 'utf8')) as PlainVaultFile | EncryptedVaultFile;
    if (data.version === 2) {
      vault.entries = decrypt(data, name);
    } else if (data.version === undefined || data.version === 1) {
      // A plain vault from an older mirage: encrypt it now.
      vault.entries = Array.isArray(data.entries) ? data.entries : [];
      vault.save();
    } else {
      throw new Error(`Vault "${name}" was written by a newer version of mirage.`);
    }
    return vault;
  }

  save(): void {
    ensurePrivateDir(vaultDir());
    writePrivateFile(this.path, JSON.stringify(encrypt(this.entries), null, 2) + '\n');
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
