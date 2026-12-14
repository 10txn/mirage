import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePrivateDir, mirageHome, writePrivateFile } from './files.js';

export type KeySource = 'keychain' | 'file' | 'passphrase';

export const KEY_SOURCES: readonly KeySource[] = ['keychain', 'file', 'passphrase'];

export interface WriteKey {
  source: KeySource;
  key: Buffer;

  salt?: Buffer;
}

const ACCOUNT = 'vault-key';
const KEY_HEX_RE = /^[0-9a-f]{64}$/;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function keychainService(): string {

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

const cache = new Map<string, Buffer | null>();

function cached(name: string, compute: () => Buffer | undefined): Buffer | undefined {
  const id = `${name}:${mirageHome()}:${keychainService()}`;
  if (!cache.has(id)) cache.set(id, compute() ?? null);
  return cache.get(id) ?? undefined;
}

function keychainKey(create: boolean): Buffer | undefined {
  return cached(`keychain:${create}`, () => {
    let hex = readKeychain();
    if (!hex && create) {
      try {
        writeKeychain(randomBytes(32).toString('hex'));
      } catch {
        return undefined;
      }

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

let writeSalt: Buffer | undefined;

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

export function clearKeyCache(): void {
  cache.clear();
  writeSalt = undefined;
}
