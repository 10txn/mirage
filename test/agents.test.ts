import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MirageTools } from '../src/mcp.js';
import { tempDir, useTempHome } from './helpers/home.js';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const TSX = join(import.meta.dirname, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs');

function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[p.slice(dir.length)] = readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

describe('mirage agent and mirage protect', () => {
  const { env } = useTempHome();
  const fakeHome = tempDir('mirage-fake-home-');
  const root = tempDir('mirage-agents-proj-');
  mkdirSync(join(root, '.git'));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', TSX, CLI, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...env(), HOME: fakeHome, CODEX_HOME: join(fakeHome, '.codex'), PATH: '/usr/bin:/bin' },
    });

  it('changes nothing without a terminal unless --yes is given', () => {
    const before = tree(root);
    const r = run('agent', 'add', 'claude');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/create .mcp.json/);
    expect(r.stderr).toMatch(/Re-run with --yes/);
    expect(tree(root)).toEqual(before);
  }, 30_000);

  it('agent add, protect on, status, then off and remove leave the project as it was', () => {
    mkdirSync(join(root, '.claude'));
    writeFileSync(join(root, '.claude/settings.local.json'), '{\n  "model": "opus"\n}\n');
    writeFileSync(join(root, 'customers.csv'), 'Priya Patel,07911 123456\n');
    const before = tree(root);
    expect(run('agent', 'add', 'claude', 'pi', '--yes').status).toBe(0);
    expect(JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')).mcpServers.mirage.args).toContain('mcp');
    expect(existsSync(join(root, '.claude/skills/mirage/SKILL.md'))).toBe(true);
    expect(run('agent', 'status').stdout).toMatch(/claude\s+this project/);
    expect(run('protect', 'add', '*.csv').status).toBe(0);
    const on = run('protect', 'on', '--yes');
    expect(on.status).toBe(0);
    expect(on.stderr).toMatch(/Read blocking is on for claude, pi/);
    const status = run('protect', 'status').stdout;
    expect(status).toMatch(/\*\.csv/);
    expect(status).toMatch(/claude\s+enforced/);
    expect(status).toMatch(/pi\s+enforced/);
    expect(status).toMatch(/codex\s+not installed/);
    expect(run('protect', 'off', '--yes').status).toBe(0);
    expect(run('agent', 'remove', '--yes').status).toBe(0);
    expect(run('protect', 'remove', '*.csv').status).toBe(0);
    const after = tree(root);
    expect(after).toEqual({ ...before, '/.mirage.json': after['/.mirage.json'] });
    expect(JSON.parse(after['/.mirage.json'])).toEqual({});
  }, 60_000);

  it('codex is never reported as enforced', () => {
    expect(run('agent', 'add', 'codex', '--yes').status).toBe(0);
    expect(run('protect', 'on', '--yes').status).toBe(0);
    expect(run('protect', 'status').stdout).toMatch(/codex\s+installed, needs trust/);
    expect(run('protect', 'off', '--yes').status).toBe(0);
    expect(run('agent', 'remove', '--yes').status).toBe(0);
  }, 60_000);

  it('reports a broken hook', () => {
    expect(run('agent', 'add', 'claude', '--yes').status).toBe(0);
    expect(run('protect', 'on', '--yes').status).toBe(0);
    const file = join(root, '.claude/settings.local.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/"command": "[^"]*hook claude"/, '"command": "/nonexistent/mirage hook claude"'));
    expect(run('protect', 'status').stdout).toMatch(/claude\s+broken/);
    expect(run('protect', 'off', '--yes').status).toBe(0);
    expect(run('agent', 'remove', '--yes').status).toBe(0);
  }, 60_000);

  it('--global writes user-level files and removes them again', () => {
    const before = tree(fakeHome);
    expect(run('agent', 'add', 'pi', 'codex', '--global', '--yes').status).toBe(0);
    expect(existsSync(join(fakeHome, '.pi/agent/mcp.json'))).toBe(true);
    expect(readFileSync(join(fakeHome, '.codex/config.toml'), 'utf8')).toMatch(/\[mcp_servers\.mirage\]/);
    expect(existsSync(join(fakeHome, '.agents/skills/mirage/SKILL.md'))).toBe(true);
    expect(run('agent', 'remove', '--global', '--yes').status).toBe(0);
    expect(tree(fakeHome)).toEqual(before);
    expect(existsSync(join(fakeHome, '.pi'))).toBe(false);
  }, 60_000);

  it('files written through mirage while protection is on join the protected list', async () => {
    expect(run('agent', 'add', 'claude', '--yes').status).toBe(0);
    expect(run('protect', 'on', '--yes').status).toBe(0);
    const tools = new MirageTools({ root, model: false });
    const w = await tools.writeRestored('notes/summary.txt', 'hello', false);
    expect(w.text).toMatch(/added to the protected files/);
    expect(JSON.parse(readFileSync(join(root, '.mirage.json'), 'utf8')).protectWritten).toEqual(['notes/summary.txt']);
    expect(run('protect', 'status').stdout).toMatch(/Written by mirage[\s\S]*notes\/summary\.txt/);
    expect(run('protect', 'off', '--yes').status).toBe(0);
    const w2 = await tools.writeRestored('notes/other.txt', 'hello', false);
    expect(w2.text).not.toMatch(/protected/);
    expect(run('agent', 'remove', '--yes').status).toBe(0);
  }, 60_000);

  it('refuses protect keys in the global config', () => {
    writeFileSync(join(process.env.MIRAGE_HOME!, 'config.json'), JSON.stringify({ protect: ['x'] }));
    const r = run('redact', '--quiet');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/only works in a project's \.mirage\.json/);
    writeFileSync(join(process.env.MIRAGE_HOME!, 'config.json'), '{}');
  }, 30_000);
});
