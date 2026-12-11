import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentChanges, protectChanges } from '../src/agents.js';
import { applyPlan, ledgerKey, loadLedger, planAdd, planRemove, type Change } from '../src/ledger.js';
import type { AgentName } from '../src/protect.js';
import { rng, tempDir, useTempHome } from './helpers/home.js';

const CMD = ['/usr/local/bin/node', '/opt/mirage/dist/cli.js'];

/** A random JSON settings file in a random style. */
function randomJson(seed: number): string | undefined {
  const r = rng(seed);
  if (r.int(5) === 0) return undefined; // No file yet.
  const obj: Record<string, unknown> = {};
  const keys = ['model', 'permissions', 'env', 'theme', 'mcpServers', 'hooks', 'statusLine'];
  for (let i = 0; i < r.int(5); i++) {
    const k = r.pick(keys);
    if (k === 'mcpServers') obj[k] = { other: { command: 'other-server', args: [] } };
    else if (k === 'hooks') obj[k] = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }], Stop: [] };
    else if (k === 'permissions') obj[k] = { allow: ['Bash(ls:*)'], deny: [] };
    else obj[k] = r.int(2) ? `v${r.int(100)}` : r.int(1000);
  }
  const indent = r.pick([2, 4, '\t', 0] as const);
  const text = indent === 0 ? JSON.stringify(obj) : JSON.stringify(obj, null, indent);
  return text + (r.int(2) ? '\n' : '');
}

function randomToml(seed: number): string | undefined {
  const r = rng(seed);
  if (r.int(4) === 0) return undefined;
  const lines = ['model = "gpt-5"', '[profiles.fast]', 'model = "gpt-5-mini"', '# a comment', '', '[mcp_servers.other]', 'command = "x"'];
  const n = r.int(lines.length + 1);
  const text = lines.slice(0, n).join('\n');
  return text + (r.int(2) ? '\n' : '');
}

/** Every file under a folder, with its bytes. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(p, readFileSync(p, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

function dirs(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) out.push(join(d, e.name)), walk(join(d, e.name));
  };
  walk(dir);
  return out.sort();
}

function seedProject(root: string, seed: number): void {
  const files: [string, string | undefined][] = [
    ['.claude/settings.local.json', randomJson(seed)],
    ['.mcp.json', randomJson(seed + 1000)],
    ['.codex/hooks.json', randomJson(seed + 2000)],
    ['.codex/config.toml', randomToml(seed + 3000)],
    ['.pi/mcp.json', randomJson(seed + 4000)],
  ];
  for (const [rel, text] of files) {
    if (text === undefined) continue;
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

const ALL: AgentName[] = ['claude', 'codex', 'pi'];

function allChanges(root: string): Change[] {
  const scope = { kind: 'project' as const, root };
  return ALL.flatMap((a) => [...agentChanges(a, scope, CMD), ...protectChanges(a, scope, CMD)]);
}

describe('ledger: add then remove', () => {
  useTempHome();

  it('leaves every file byte-identical and removes what mirage created (random existing settings)', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const root = tempDir(`mirage-ledger-${seed}-`);
      seedProject(root, seed);
      const before = snapshot(root);
      const beforeDirs = dirs(root);
      const key = ledgerKey(root);
      const add = planAdd(key, allChanges(root));
      expect(add.problems, `seed ${seed}`).toEqual([]);
      applyPlan(add);
      expect(snapshot(root)).not.toEqual(before);
      // Remove in two goes, like "protect off" then "agent remove".
      applyPlan(planRemove(key, (o) => o.startsWith('protect:')));
      applyPlan(planRemove(key, () => true));
      expect(snapshot(root), `seed ${seed}`).toEqual(before);
      expect(dirs(root), `seed ${seed}`).toEqual(beforeDirs);
      expect(loadLedger(key).files).toEqual([]);
    }
  });

  it('adding twice is the same as adding once', () => {
    const root = tempDir('mirage-ledger-twice-');
    seedProject(root, 7);
    const key = ledgerKey(root);
    applyPlan(planAdd(key, allChanges(root)));
    const once = snapshot(root);
    const again = planAdd(key, allChanges(root));
    expect(again.steps).toEqual([]);
    applyPlan(again);
    expect(snapshot(root)).toEqual(once);
    applyPlan(planRemove(key, () => true));
  });

  it("keeps the user's own edits and removes only mirage's entries when the file changed in between", () => {
    for (let seed = 200; seed < 230; seed++) {
      const root = tempDir(`mirage-ledger-edit-${seed}-`);
      seedProject(root, seed);
      const key = ledgerKey(root);
      applyPlan(planAdd(key, allChanges(root)));
      // The user adds their own things to two files.
      const settings = join(root, '.claude/settings.local.json');
      const s = JSON.parse(readFileSync(settings, 'utf8'));
      s.userAdded = true;
      s.hooks.PreToolUse.push({ matcher: 'Write', hooks: [{ type: 'command', command: 'mine' }] });
      writeFileSync(settings, JSON.stringify(s, null, 2));
      const toml = join(root, '.codex/config.toml');
      writeFileSync(toml, readFileSync(toml, 'utf8') + '\n[user]\nx = 1\n');
      const plan = planRemove(key, () => true);
      expect(plan.problems).toEqual([]);
      expect(plan.steps.find((st) => st.file === settings)?.note).toMatch(/re-formatted/);
      applyPlan(plan);
      const after = JSON.parse(readFileSync(settings, 'utf8'));
      expect(after.userAdded).toBe(true);
      expect(JSON.stringify(after)).toContain('"command":"mine"');
      expect(JSON.stringify(after)).not.toContain('hook claude');
      const t = readFileSync(toml, 'utf8');
      expect(t).toContain('[user]\nx = 1');
      expect(t).not.toContain('mirage');
    }
  });

  it('refuses to remove from a file that is no longer valid JSON, and changes nothing', () => {
    const root = tempDir('mirage-ledger-bad-');
    const key = ledgerKey(root);
    applyPlan(planAdd(key, allChanges(root)));
    const file = join(root, '.claude/settings.local.json');
    writeFileSync(file, '{ broken');
    const before = snapshot(root);
    const plan = planRemove(key, () => true);
    expect(plan.problems.join()).toMatch(/settings\.local\.json/);
    expect(() => applyPlan(plan)).toThrow();
    expect(snapshot(root)).toEqual(before);
    expect(loadLedger(key).files.length).toBeGreaterThan(0);
  });

  it("won't overwrite a skill file it didn't create", () => {
    const root = tempDir('mirage-ledger-skill-');
    mkdirSync(join(root, '.claude/skills/mirage'), { recursive: true });
    writeFileSync(join(root, '.claude/skills/mirage/SKILL.md'), 'someone else');
    const plan = planAdd(ledgerKey(root), agentChanges('claude', { kind: 'project', root }, CMD));
    expect(plan.problems.join()).toMatch(/wasn't made by mirage/);
  });

  it('the skill shared by codex and pi stays until both are removed', () => {
    const root = tempDir('mirage-ledger-shared-');
    const key = ledgerKey(root);
    const scope = { kind: 'project' as const, root };
    applyPlan(planAdd(key, [...agentChanges('codex', scope, CMD), ...agentChanges('pi', scope, CMD)]));
    const skill = join(root, '.agents/skills/mirage/SKILL.md');
    applyPlan(planRemove(key, (o) => o === 'agent:codex'));
    expect(existsSync(skill)).toBe(true);
    applyPlan(planRemove(key, (o) => o === 'agent:pi'));
    expect(existsSync(skill)).toBe(false);
    expect(existsSync(join(root, '.agents'))).toBe(false);
  });

  it("keeps a settings file's permissions when it adds to it", () => {
    const root = tempDir('mirage-ledger-mode-');
    mkdirSync(join(root, '.codex'));
    const toml = join(root, '.codex/config.toml');
    writeFileSync(toml, '[mcp_servers.x.env]\nTOKEN = "secret"\n');
    chmodSync(toml, 0o600);
    const key = ledgerKey(root);
    applyPlan(planAdd(key, agentChanges('codex', { kind: 'project', root }, CMD)));
    expect(statSync(toml).mode & 0o777).toBe(0o600);
    applyPlan(planRemove(key, () => true));
    expect(statSync(toml).mode & 0o777).toBe(0o600);
  });

  it('replaces its Codex block instead of adding a second one when the ledger was lost', () => {
    const root = tempDir('mirage-ledger-lost-');
    const key = ledgerKey(root);
    const scope = { kind: 'project' as const, root };
    applyPlan(planAdd(key, agentChanges('codex', scope, CMD)));
    const once = readFileSync(join(root, '.codex/config.toml'), 'utf8');
    // Lose the ledger (another MIRAGE_HOME, or ~/.mirage/agents deleted), then add again.
    rmSync(join(process.env.MIRAGE_HOME!, 'agents'), { recursive: true, force: true });
    expect(loadLedger(key).files).toEqual([]);
    applyPlan(planAdd(key, agentChanges('codex', scope, CMD)));
    const twice = readFileSync(join(root, '.codex/config.toml'), 'utf8');
    expect(twice.match(/\[mcp_servers\.mirage\]/g)).toHaveLength(1);
    expect(twice).toBe(once);
  });
});
