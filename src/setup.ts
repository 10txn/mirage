import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { ensurePrivateDir, mirageHome } from './files.js';
import { installDir, MODEL_PIN, modelFilesDir, modelStatus, type Manifest, type ModelPin, type ModelStatus } from './model.js';

export let STALL_MS = 60_000;
/** For tests. */
export function setStallMs(ms: number): void {
  STALL_MS = ms;
}

/** model-runtime/ ships with mirage: the package.json and lockfile setup installs from. */
const RUNTIME_SOURCE = fileURLToPath(new URL('../model-runtime/', import.meta.url));

export interface SetupOptions {
  home?: string;
  pin?: ModelPin;
  /** Folder holding package.json and package-lock.json for the runtime. */
  runtimeSource?: string;
  /** Installs the runtime into a folder. Default: `npm ci --ignore-scripts --omit=dev`. */
  installRuntime?: (dir: string) => Promise<void>;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

export type SetupResult = { state: 'installed'; bytes: number } | { state: 'already'; revision: string };

/** Is the process that owns model.tmp-<pid> or model.old-<pid> still running? */
function ownerAlive(entry: string): boolean {
  const pid = Number(entry.slice(entry.lastIndexOf('-') + 1));
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Delete leftovers from an interrupted setup, and put back an install that was mid-swap. */
export function recoverStale(home = mirageHome()): void {
  if (!existsSync(home)) return;
  const dir = installDir(home);
  const entries = readdirSync(home).filter((e) => (e.startsWith('model.tmp-') || e.startsWith('model.old-')) && !ownerAlive(e));
  for (const e of entries) if (e.startsWith('model.tmp-')) rmSync(join(home, e), { recursive: true, force: true });
  const old = entries.filter((e) => e.startsWith('model.old-'));
  if (!existsSync(dir) && old.length > 0) renameSync(join(home, old[0]), dir);
  for (const e of old) if (existsSync(join(home, e))) rmSync(join(home, e), { recursive: true, force: true });
}

export function setupStatus(home = mirageHome(), pin: ModelPin = MODEL_PIN): ModelStatus {
  recoverStale(home);
  return modelStatus(installDir(home), pin);
}

/** Remove the model and runtime. Vaults, the key and config are left alone. */
export function removeModel(home = mirageHome()): boolean {
  if (!existsSync(home)) return false;
  let removed = false;
  for (const e of readdirSync(home)) {
    if (e === 'model' || e.startsWith('model.tmp-') || e.startsWith('model.old-')) {
      rmSync(join(home, e), { recursive: true, force: true });
      removed = true;
    }
  }
  return removed;
}

function npmCi(dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], {
      cwd: dir,
      stdio: ['ignore', 'ignore', 'pipe'],
      shell: process.platform === 'win32',
    });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(new Error(e.code === 'ENOENT' ? 'npm was not found on your PATH. Install Node.js with npm and try again.' : e.message)),
    );
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm ci failed (exit ${code}): ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

/** Delete runtime files this machine can't use: other platforms' binaries, and the browser build. */
export function pruneRuntime(runtimeDir: string, platform: string = process.platform, arch: string = process.arch): void {
  const nm = join(runtimeDir, 'node_modules');
  rmSync(join(nm, 'onnxruntime-web'), { recursive: true, force: true });
  const bin = join(nm, 'onnxruntime-node', 'bin');
  if (!existsSync(bin)) return;
  for (const napi of readdirSync(bin)) {
    const napiDir = join(bin, napi);
    if (!statSync(napiDir).isDirectory()) continue;
    for (const os of readdirSync(napiDir)) {
      const osDir = join(napiDir, os);
      if (os !== platform) {
        rmSync(osDir, { recursive: true, force: true });
        continue;
      }
      for (const a of readdirSync(osDir)) if (a !== arch) rmSync(join(osDir, a), { recursive: true, force: true });
    }
  }
}

async function download(
  url: string,
  file: string,
  expected: { size: number; sha256: string },
  doFetch: typeof fetch,
): Promise<void> {
  mkdirSync(dirname(file), { recursive: true });
  // Give up if no data arrives for STALL_MS, rather than hanging forever.
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), STALL_MS);
  const poke = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), STALL_MS);
  };
  const hash = createHash('sha256');
  let size = 0;
  try {
    const res = await doFetch(url, { redirect: 'follow', signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`download failed for ${url}: HTTP ${res.status}`);
    const counted = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream).on('data', (chunk: Buffer) => {
      poke();
      hash.update(chunk);
      size += chunk.length;
    });
    await pipeline(counted, createWriteStream(file));
  } catch (e) {
    if (abort.signal.aborted) throw new Error(`download of ${url} stalled (no data for ${STALL_MS / 1000} s). Check your connection and run "mirage setup" again.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const sha = hash.digest('hex');
  if (size !== expected.size || sha !== expected.sha256) {
    throw new Error(`${url} did not match its pinned checksum (got ${size} bytes, sha256 ${sha.slice(0, 12)}…). Nothing was installed.`);
  }
}

function dirBytes(dir: string): number {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirBytes(p);
    else if (e.isFile()) total += statSync(p).size;
  }
  return total;
}

export function installedBytes(home = mirageHome()): number {
  const dir = installDir(home);
  return existsSync(dir) ? dirBytes(dir) : 0;
}

/** Install the runtime and model into <home>/model, atomically. A no-op when already installed. */
export async function installModel(opts: SetupOptions = {}): Promise<SetupResult> {
  const home = opts.home ?? mirageHome();
  const pin = opts.pin ?? MODEL_PIN;
  const log = opts.log ?? (() => {});
  const doFetch = opts.fetch ?? fetch;
  ensurePrivateDir(home);
  const status = setupStatus(home, pin);
  if (status.state === 'installed') return { state: 'already', revision: status.revision };
  if (status.state === 'broken') log(`Repairing the existing install (${status.reason}).`);

  const dir = installDir(home);
  const tmp = join(home, `model.tmp-${process.pid}`);
  const old = join(home, `model.old-${process.pid}`);
  const cleanup = () => rmSync(tmp, { recursive: true, force: true });
  const onSignal = (signal: NodeJS.Signals) => {
    cleanup();
    if (!existsSync(dir) && existsSync(old)) renameSync(old, dir);
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    cleanup();
    const runtimeDir = join(tmp, 'runtime');
    mkdirSync(runtimeDir, { recursive: true });
    const source = opts.runtimeSource ?? RUNTIME_SOURCE;
    for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(source, f), join(runtimeDir, f));
    log(`Installing the model runtime (@huggingface/transformers ${pin.runtimeVersion})…`);
    await (opts.installRuntime ?? npmCi)(runtimeDir);
    pruneRuntime(runtimeDir);

    const filesDir = modelFilesDir(tmp, pin);
    for (const f of pin.files) {
      log(`Downloading ${f.path} (${Math.round(f.size / 1e6) || '<1'} MB)…`);
      const url = `${pin.baseUrl}/${pin.repo}/resolve/${pin.revision}/${f.path}`;
      await download(url, join(filesDir, ...f.path.split('/')), f, doFetch);
    }
    const manifest: Manifest = {
      repo: pin.repo,
      revision: pin.revision,
      runtimeVersion: pin.runtimeVersion,
      files: pin.files,
      installedAt: new Date().toISOString(),
    };
    writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const check = modelStatus(tmp, pin);
    if (check.state !== 'installed') throw new Error(`the new install failed its check: ${check.state === 'broken' ? check.reason : 'missing'}`);

    // Swap: old install aside, new one in, old one deleted. Put the old one back on failure.
    if (existsSync(dir)) renameSync(dir, old);
    try {
      renameSync(tmp, dir);
    } catch (e) {
      if (existsSync(old)) renameSync(old, dir);
      throw e;
    }
    rmSync(old, { recursive: true, force: true });
    return { state: 'installed', bytes: dirBytes(dir) };
  } catch (e) {
    cleanup();
    if (!existsSync(dir) && existsSync(old)) renameSync(old, dir);
    throw e;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

export const formatMB = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
