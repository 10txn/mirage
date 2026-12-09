import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePrivateDir, mirageHome, writePrivateFile } from './files.js';

/**
 * Where a vault's encryption key comes from.
 * - keychain: a random key in the OS keychain (macOS Keychain, libsecret, or DPAPI on Windows)
 * - file: a random key in ~/.mirage/key, for machines with no keychain
 * - passphrase: derived from MIRAGE_PASSPHRASE with scrypt
 */
export type KeySource = 'keychain' | 'file' | 'passphrase';

export const KEY_SOURCES: readonly KeySource[] = ['keychain', 'file', 'passphrase'];

export interface WriteKey {
  source: KeySource;
  key: Buffer;
  /** scrypt salt, for passphrase keys only. */
  salt?: Buffer;
}

const ACCOUNT = 'vault-key';
const KEY_HEX_RE = /^[0-9a-f]{64}$/;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function keychainService(): string {
  // Overridable so tests and development never touch the real entry.
  return process.env.MIRAGE_KEYCHAIN_SERVICE || 'mirage';
}

function run(cmd: string, args: string[], input?: string): string {
  return execFileSync(cmd, args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 15_000,
    windowsHide: true,
  }).trim();
}

const DPAPI_SCRIPT = (op: 'Protect' | 'Unprotect') =>
  'Add-Type -AssemblyName System.Security; ' +
  '$b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
  `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($b, $null, 'CurrentUser'))`;

function powershell(op: 'Protect' | 'Unprotect', base64: string): string {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_SCRIPT(op)], base64);
}

function dpapiFile(): string {
  return join(mirageHome(), 'key.dpapi');
}

/** Read the key from the OS keychain. Undefined if it is missing or there is no keychain. */
function readKeychain(): string | undefined {
  try {
    let value: string;
    if (process.platform === 'darwin') {
      value = run('security', ['find-generic-password', '-s', keychainService(), '-a', ACCOUNT, '-w']);
    } else if (process.platform === 'win32') {
      if (!existsSync(dpapiFile())) return undefined;
      const sealed = readFileSync(dpapiFile(), 'utf8').trim();
      value = Buffer.from(powershell('Unprotect', sealed), 'base64').toString('utf8');
    } else {
      value = run('secret-tool', ['lookup', 'service', keychainService(), 'account', ACCOUNT]);
    }
    return KEY_HEX_RE.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Store the key in the OS keychain. The key is passed on stdin, never on the command line. */
function writeKeychain(hex: string): void {
  if (process.platform === 'darwin') {
    run('security', ['-i'], `add-generic-password -U -s ${keychainService()} -a ${ACCOUNT} -l "mirage vault key" -w ${hex}\n`);
  } else if (process.platform === 'win32') {
    const sealed = powershell('Protect', Buffer.from(hex, 'utf8').toString('base64'));
    ensurePrivateDir(mirageHome());
    writePrivateFile(dpapiFile(), sealed + '\n');
  } else {
    run('secret-tool', ['store', '--label=mirage vault key', 'service', keychainService(), 'account', ACCOUNT], hex);
  }
}

function keyFile(): string {
  return join(mirageHome(), 'key');
}

function readKeyFile(): string | undefined {
  if (!existsSync(keyFile())) return undefined;
  const value = readFileSync(keyFile(), 'utf8').trim();
  if (!KEY_HEX_RE.test(value)) throw new Error(`The key file ${keyFile()} is corrupted.`);
  return value;
}

// Cached per process and per MIRAGE_HOME, so the keychain is asked once per run.
const cache = new Map<string, Buffer | null>();

function cached(name: string, compute: () => Buffer | undefined): Buffer | undefined {
  const id = `${name}:${mirageHome()}:${keychainService()}`;
  if (!cache.has(id)) cache.set(id, compute() ?? null);
  return cache.get(id) ?? undefined;
}

/** The keychain key, created on first use. Undefined if this machine has no usable keychain. */
function keychainKey(create: boolean): Buffer | undefined {
  return cached(`keychain:${create}`, () => {
    let hex = readKeychain();
    if (!hex && create) {
      try {
        writeKeychain(randomBytes(32).toString('hex'));
      } catch {
        return undefined;
      }
      // Read it back: a keychain that accepts writes but can't return them is no use.
      hex = readKeychain();
    }
    return hex ? Buffer.from(hex, 'hex') : undefined;
  });
}

function fileKey(create: boolean): Buffer | undefined {
  return cached(`file:${create}`, () => {
    let hex = readKeyFile();
    if (!hex && create) {
      hex = randomBytes(32).toString('hex');
      ensurePrivateDir(mirageHome());
      writePrivateFile(keyFile(), hex + '\n');
    }
    return hex ? Buffer.from(hex, 'hex') : undefined;
  });
}

function passphraseKey(salt: Buffer): Buffer {
  const pass = process.env.MIRAGE_PASSPHRASE;
  if (!pass) throw new Error('This vault is protected by a passphrase. Set MIRAGE_PASSPHRASE and try again.');
  const id = `passphrase:${salt.toString('hex')}:${pass}`;
  return cached(id, () => scryptSync(pass, salt, 32, SCRYPT))!;
}

// One salt per process, so repeated saves don't re-run scrypt.
let writeSalt: Buffer | undefined;

/**
 * The key new vault writes use: MIRAGE_PASSPHRASE if set, otherwise the OS keychain,
 * falling back to a key file when there is no keychain. MIRAGE_KEY_STORE=keychain|file
 * forces one store.
 */
export function keyForWriting(): WriteKey {
  if (process.env.MIRAGE_PASSPHRASE) {
    writeSalt ??= randomBytes(16);
    return { source: 'passphrase', key: passphraseKey(writeSalt), salt: writeSalt };
  }
  const forced = process.env.MIRAGE_KEY_STORE;
  if (forced && forced !== 'keychain' && forced !== 'file') {
    throw new Error(`MIRAGE_KEY_STORE must be "keychain" or "file", not "${forced}".`);
  }
  if (forced !== 'file') {
    const key = keychainKey(true);
    if (key) return { source: 'keychain', key };
    if (forced === 'keychain') throw new Error('MIRAGE_KEY_STORE=keychain is set, but no system keychain is available.');
  }
  return { source: 'file', key: fileKey(true)! };
}

/** The key needed to read a vault written with this source. */
export function keyForReading(source: KeySource, salt?: Buffer): Buffer {
  switch (source) {
    case 'passphrase':
      if (!salt) throw new Error('The vault is missing its passphrase salt.');
      return passphraseKey(salt);
    case 'keychain': {
      const key = keychainKey(false);
      if (!key) throw new Error('The vault key is missing from the system keychain, so this vault cannot be decrypted.');
      return key;
    }
    case 'file': {
      const key = fileKey(false);
      if (!key) throw new Error(`The key file ${keyFile()} is missing, so this vault cannot be decrypted.`);
      return key;
    }
  }
}

/** Forget cached keys. For tests. */
export function clearKeyCache(): void {
  cache.clear();
  writeSalt = undefined;
}
