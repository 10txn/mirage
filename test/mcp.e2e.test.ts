import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMessages } from '../eval/names/score.js';
import { Mirage } from '../src/engine.js';
import { projectVaultName } from '../src/project.js';
import { Vault } from '../src/vault.js';
import { tempDir, useTempHome } from './helpers/home.js';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const TSX = join(import.meta.dirname, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs');

/** Real values mirage detects in a text (what must never come back to the agent). */
function realValues(text: string): string[] {
  return [...new Set(new Mirage({ vault: new Vault('scratch-detect') }).detect(text).map((d) => d.value))].filter((v) => v.length >= 3);
}

/**
 * Does `value` appear as a whole word? A leak always does: mirage swaps whole spans. A plain
 * substring check misfires when a random fake happens to contain a real value ("Jessop" holds "Jess").
 */
function hasWord(text: string, value: string): boolean {
  const esc = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

describe('mirage mcp over stdio', () => {
  const { env } = useTempHome();
  const root = tempDir('mirage-mcp-proj-');
  const outside = tempDir('mirage-mcp-outside-');
  let client: Client;
  let stderr = '';
  const messages = loadMessages();

  beforeAll(async () => {
    mkdirSync(join(root, '.git'));
    mkdirSync(join(root, 'msgs'));
    for (const m of messages) writeFileSync(join(root, 'msgs', `${m.id}.txt`), m.text);
    writeFileSync(join(outside, 'secret.txt'), 'Priya Patel 07911 123456');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));
    writeFileSync(join(root, 'big.txt'), 'a'.repeat(5 * 1024 * 1024 + 1));
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0x50, 0x00, 0x51]));
    writeFileSync(join(root, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', TSX, CLI, '--no-model', 'mcp'],
      cwd: root,
      env: env() as Record<string, string>,
      stderr: 'pipe',
    });
    transport.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    client = new Client({ name: 'mirage-test', version: '1' });
    await client.connect(transport);
  }, 60_000);

  afterAll(async () => {
    await client?.close();
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
    return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
  };

  it('lists the five tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['edit_restored', 'read_redacted', 'redact_text', 'scan_file', 'write_restored']);
  });

  it('never returns a real value from read_redacted or scan_file on any eval message', async () => {
    const leaks: string[] = [];
    for (const m of messages) {
      const reals = realValues(m.text);
      for (const tool of ['read_redacted', 'scan_file']) {
        const r = await call(tool, { path: `msgs/${m.id}.txt` });
        expect(r.isError, `${tool} ${m.id}: ${r.text}`).toBe(false);
        for (const v of reals) if (hasWord(r.text, v)) leaks.push(`${tool} message ${m.id}: "${v}"`);
      }
    }
    expect(leaks).toEqual([]);
  }, 120_000);

  it('uses the project vault, and nothing in it comes back to the agent', async () => {
    const vault = Vault.load(projectVaultName(root));
    expect(vault.entries.length).toBeGreaterThan(50);
    const r = await call('read_redacted', { path: 'msgs/4.txt' });
    expect(r.text).toContain(`vault ${projectVaultName(root)}`);
    for (const e of vault.entries) if (e.original.length >= 4) expect(hasWord(r.text, e.original), e.original).toBe(false);
  });

  it('write_restored and edit_restored only ever report a summary', async () => {
    const red = (await call('read_redacted', { path: 'msgs/4.txt' })).text.split('\n').slice(1).join('\n');
    const w = await call('write_restored', { path: 'out/copy.txt', text: red });
    expect(w.text).toMatch(/^Wrote out\/copy\.txt \(\d+ details? restored\)\.$/);
    expect(readFileSync(join(root, 'out/copy.txt'), 'utf8')).toBe(readFileSync(join(root, 'msgs/4.txt'), 'utf8'));
    const e = await call('edit_restored', { path: 'out/copy.txt', oldText: 'Subject: Invoice 4471', newText: 'Subject: Invoice 4471 (chased)' });
    expect(e.text).toMatch(/^Edited out\/copy\.txt/);
    expect(readFileSync(join(root, 'out/copy.txt'), 'utf8')).toContain('Subject: Invoice 4471 (chased)');
  });

  it('refuses paths and files it must not touch', async () => {
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ['read_redacted', { path: '../x.txt' }, /outside the project/],
      ['read_redacted', { path: join(outside, 'secret.txt') }, /outside the project/],
      ['read_redacted', { path: 'link.txt' }, /outside the project/],
      ['read_redacted', { path: 'msgs' }, /not a regular file/],
      ['read_redacted', { path: 'big.txt' }, /too big/],
      ['read_redacted', { path: 'bin.dat' }, /binary/],
      ['read_redacted', { path: 'latin1.txt' }, /not valid UTF-8/],
      ['read_redacted', { path: 'nope.txt' }, /does not exist/],
      ['write_restored', { path: 'msgs/1.txt', text: 'x' }, /already exists/],
      ['write_restored', { path: '../escape.txt', text: 'x' }, /outside the project/],
      ['edit_restored', { path: 'msgs/1.txt', oldText: 'not there at all', newText: 'x' }, /not found/],
    ];
    for (const [tool, args, re] of cases) {
      const r = await call(tool, args);
      expect(r.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(r.text).toMatch(re);
      expect(r.text).not.toContain(root);
      expect(r.text).not.toContain('07911');
    }
    expect(readFileSync(join(root, 'msgs/1.txt'), 'utf8')).toBe(messages[0].text);
  });

  it('refuses files inside the mirage home even when they sit in the project', async () => {
    // A project that contains the mirage home (e.g. someone runs it from ~) must not expose keys or vaults.
    const r = await call('read_redacted', { path: join(process.env.MIRAGE_HOME!, 'key') });
    expect(r.isError).toBe(true);
  });

  it('writes nothing to stderr', () => {
    expect(stderr).toBe('');
  });
});
