import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MODEL_PIN, modelFilesDir, modelStatus, RUNTIME_ENTRY, type ModelPin } from '../src/model.js';
import { installModel, pruneRuntime, recoverStale, removeModel, setStallMs, setupStatus } from '../src/setup.js';

const FILES: Record<string, string> = { 'config.json': '{"a":1}', 'onnx/model_quantized.onnx': 'x'.repeat(5000) };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let server: Server;
/** What the server does for each path: serve the real bytes, wrong bytes, or cut off half-way. */
let mode: 'ok' | 'tampered' | 'cut' | 'stall' = 'ok';
let requests = 0;
let pin: ModelPin;

beforeAll(async () => {
  server = createServer((req, res) => {
    requests++;
    const path = Object.keys(FILES).find((p) => req.url?.endsWith('/' + p));
    if (!path) return void res.writeHead(404).end();
    const body = mode === 'tampered' ? FILES[path].replace(/./, 'Z') : FILES[path];
    if (mode === 'stall' && path.endsWith('.onnx')) {
      res.writeHead(200, { 'content-length': String(body.length) });
      res.write(body.slice(0, 10));
      return; // never finishes
    }
    if (mode === 'cut' && path.endsWith('.onnx')) {
      res.writeHead(200, { 'content-length': String(body.length) });
      res.write(body.slice(0, 100));
      setTimeout(() => res.destroy(), 10);
      return;
    }
    res.writeHead(200).end(body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  pin = {
    ...MODEL_PIN,
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    files: Object.entries(FILES).map(([path, body]) => ({ path, size: body.length, sha256: sha(body) })),
  };
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const homes: string[] = [];
afterAll(() => homes.forEach((h) => rmSync(h, { recursive: true, force: true })));
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mirage-setup-'));
  homes.push(home);
  mode = 'ok';
  requests = 0;
});

/** Stands in for `npm ci`: writes the runtime entry file and some platform binaries. */
async function fakeNpm(dir: string) {
  mkdirSync(join(dir, RUNTIME_ENTRY, '..'), { recursive: true });
  writeFileSync(join(dir, RUNTIME_ENTRY), 'export {}');
}

const install = () => installModel({ home, pin, installRuntime: (dir) => fakeNpm(dir.replace(/[/\\]runtime$/, '')) });
const leftovers = () => readdirSync(home).filter((e) => e.startsWith('model.'));

describe('mirage setup', () => {
  it('installs, verifies and writes a manifest', async () => {
    const r = await install();
    expect(r.state).toBe('installed');
    expect(setupStatus(home, pin)).toMatchObject({ state: 'installed', revision: pin.revision });
    const manifest = JSON.parse(readFileSync(join(home, 'model', 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ repo: pin.repo, revision: pin.revision, runtimeVersion: '4.3.2' });
    expect(readFileSync(join(home, 'model', 'runtime', 'package-lock.json'), 'utf8')).toContain('"@huggingface/transformers"');
    expect(leftovers()).toEqual([]);
  });

  it('does nothing when already installed', async () => {
    await install();
    requests = 0;
    expect(await install()).toEqual({ state: 'already', revision: pin.revision });
    expect(requests).toBe(0);
  });

  it('repairs a broken install', async () => {
    await install();
    writeFileSync(join(modelFilesDir(join(home, 'model'), pin), 'onnx', 'model_quantized.onnx'), 'short');
    expect(setupStatus(home, pin).state).toBe('broken');
    expect((await install()).state).toBe('installed');
    expect(setupStatus(home, pin).state).toBe('installed');
  });

  it('refuses files that do not match their checksum, and leaves nothing behind', async () => {
    mode = 'tampered';
    await expect(install()).rejects.toThrow(/did not match its pinned checksum/);
    expect(existsSync(join(home, 'model'))).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('keeps the previous install when a reinstall fails', async () => {
    await install();
    const before = readFileSync(join(home, 'model', 'manifest.json'), 'utf8');
    writeFileSync(join(modelFilesDir(join(home, 'model'), pin), 'config.json'), 'too long to match');
    mode = 'cut';
    await expect(install()).rejects.toThrow();
    expect(readFileSync(join(home, 'model', 'manifest.json'), 'utf8')).toBe(before);
    expect(leftovers()).toEqual([]);
  });

  it('cleans up after a dropped download', async () => {
    mode = 'cut';
    await expect(install()).rejects.toThrow();
    expect(existsSync(join(home, 'model'))).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it('recovers from a setup that was killed mid-swap', async () => {
    await install();
    const { renameSync } = await import('node:fs');
    renameSync(join(home, 'model'), join(home, 'model.old-999'));
    mkdirSync(join(home, 'model.tmp-998'));
    recoverStale(home);
    expect(leftovers()).toEqual([]);
    expect(modelStatus(join(home, 'model'), pin).state).toBe('installed');
  });

  it('leaves a temp dir alone while its setup is still running', () => {
    mkdirSync(join(home, `model.tmp-${process.ppid}`));
    mkdirSync(join(home, 'model.tmp-999999'));
    recoverStale(home);
    expect(leftovers()).toEqual([`model.tmp-${process.ppid}`]);
  });

  it('gives up on a stalled download instead of hanging', async () => {
    mode = 'stall';
    setStallMs(300);
    try {
      await expect(install()).rejects.toThrow(/stalled/);
    } finally {
      setStallMs(60_000);
    }
    expect(leftovers()).toEqual([]);
  });

  it('remove deletes the model and nothing else', async () => {
    await install();
    mkdirSync(join(home, 'vaults'));
    writeFileSync(join(home, 'vaults', 'default.json'), '{}');
    writeFileSync(join(home, 'key'), 'k');
    writeFileSync(join(home, 'config.json'), '{}');
    mkdirSync(join(home, 'model.tmp-5'));
    expect(removeModel(home)).toBe(true);
    expect(readdirSync(home).sort()).toEqual(['config.json', 'key', 'vaults']);
    expect(setupStatus(home, pin)).toEqual({ state: 'missing' });
  });

  it('prunes runtime binaries for other platforms and the browser build', () => {
    const rt = join(home, 'rt');
    const bin = join(rt, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6');
    for (const p of ['darwin/arm64', 'darwin/x64', 'linux/x64', 'win32/x64']) mkdirSync(join(bin, p), { recursive: true });
    mkdirSync(join(rt, 'node_modules', 'onnxruntime-web'), { recursive: true });
    pruneRuntime(rt, 'darwin', 'arm64');
    expect(readdirSync(bin)).toEqual(['darwin']);
    expect(readdirSync(join(bin, 'darwin'))).toEqual(['arm64']);
    expect(existsSync(join(rt, 'node_modules', 'onnxruntime-web'))).toBe(false);
  });
});
