import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ignoresCase } from '../src/project.js';
import { decide, expandBraces, hookResponse, parsePayload, shellWords, type AgentName } from '../src/protect.js';
import { tempDir, useTempHome } from './helpers/home.js';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const TSX = join(import.meta.dirname, '..', 'node_modules', 'tsx', 'dist', 'loader.mjs');
const FIXTURES = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'hooks', 'payloads.json'), 'utf8')) as {
  agent: AgentName;
  allow: boolean;
  payload: Record<string, unknown>;
}[];

function makeProject(): string {
  const root = tempDir('mirage-protect-');
  mkdirSync(join(root, '.git'));
  mkdirSync(join(root, 'data/2026'), { recursive: true });
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'reports'));
  writeFileSync(join(root, 'customers.csv'), 'Priya Patel,07911 123456\n');
  writeFileSync(join(root, 'data/2026/q1.json'), '{}');
  writeFileSync(join(root, 'data/x.json'), '{}');
  writeFileSync(join(root, 'src/app.ts'), 'export {};\n');
  writeFileSync(join(root, 'reports/out.txt'), 'Priya');
  writeFileSync(join(root, '.mirage.json'), JSON.stringify({ protect: ['*.csv', 'data/**'], protectWritten: ['reports/out.txt'] }));
  return root;
}

describe('protect: which tool calls are blocked', () => {
  const { env } = useTempHome();
  const root = makeProject();

  it('decides every recorded payload as expected', () => {
    const wrong: string[] = [];
    for (const f of FIXTURES) {
      const payload = JSON.parse(JSON.stringify(f.payload).replaceAll('{ROOT}', root));
      const d = decide(parsePayload(f.agent, { ...payload, cwd: root }));
      if (d.allow !== f.allow) wrong.push(`${f.agent} ${JSON.stringify(f.payload.tool_input ?? f.payload.input)} → ${d.allow ? 'allowed' : 'denied'}`);
    }
    expect(wrong).toEqual([]);
  });

  it('works from a subfolder of the project', () => {
    const d = decide({ tool: 'Read', input: { file_path: '../customers.csv' }, cwd: join(root, 'src') });
    expect(d.allow).toBe(false);
  });

  it('allows everything when nothing is protected', () => {
    const r = tempDir('mirage-protect-empty-');
    mkdirSync(join(r, '.git'));
    writeFileSync(join(r, 'customers.csv'), 'x');
    expect(decide({ tool: 'Read', input: { file_path: 'customers.csv' }, cwd: r }).allow).toBe(true);
  });

  it('splits shell words like a shell', () => {
    expect(shellWords(`cat "my file.csv" 'b c' d\\ e|wc>out`)).toEqual(['cat', 'my file.csv', 'b c', 'd e', '|', 'wc', '>', 'out']);
  });

  it('answers in each agent\'s own format', () => {
    const deny = { allow: false as const, reason: 'no' };
    expect(JSON.parse(hookResponse('claude', deny).stdout).hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'no',
    });
    expect(hookResponse('codex', deny).code).toBe(0);
    expect(hookResponse('pi', deny)).toEqual({ stdout: '', stderr: 'no', code: 2 });
    expect(hookResponse('claude', { allow: true })).toEqual({ stdout: '', stderr: '', code: 0 });
  });

  it('mirage hook <agent> works end to end as a process, and fails open on bad input', () => {
    const run = (agent: string, input: string) =>
      spawnSync(process.execPath, ['--import', TSX, CLI, 'hook', agent], { input, encoding: 'utf8', env: env(), cwd: root });
    const denied = run('claude', JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'customers.csv' }, cwd: root }));
    expect(denied.status).toBe(0);
    expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    const pi = run('pi', JSON.stringify({ toolName: 'read', input: { path: 'customers.csv' }, cwd: root }));
    expect(pi.status).toBe(2);
    expect(pi.stderr).toMatch(/customers\.csv is protected/);
    const allowed = run('codex', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: root }));
    expect([allowed.status, allowed.stdout]).toEqual([0, '']);
    const bad = run('claude', 'not json');
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe('');
  }, 30_000);
});

describe('protect: ways around the hook', () => {
  const { env, home } = useTempHome();
  const root = makeProject();
  const bash = (command: string, cwd = root) => decide({ tool: 'Bash', input: { command }, cwd });

  it('blocks reads that go around a plain path check', () => {
    const blocked = [
      'cd data && cat x.json',
      'cd data; cat 2026/q1.json',
      'pushd data >/dev/null && cat x.json',
      `cd ${root}/data && cat x.json`,
      'cd $D && cat x.json',
      'cat */*.json',
      'cat ./*/x.json',
      'cat */*/q1.json',
      'cat d*/x.json',
      'cat **/q1.json',
      'cat {data,src}/x.json',
      'cat customer{s,}.csv',
      'cp -r data /tmp/x',
      'tar cf - data',
      'tar cf /tmp/all.tar .',
      'zip -r /tmp/all.zip .',
      'find data -type f | xargs cat',
      'find . -type f | while read f; do cat "$f"; done',
      'git show HEAD:data/x.json',
      'mv data elsewhere',
    ];
    const through = blocked.filter((c) => bash(c).allow);
    expect(through).toEqual([]);
  });

  it('still allows ordinary work', () => {
    const fine = [
      'ls data',
      'ls -la',
      "find . -name '*.ts'",
      'tsc -p .',
      'git status',
      'git add .',
      'cat src/app.ts',
      'cd src && cat app.ts',
      'cd data && ls -la',
      'cat src/*.ts',
      'echo {a,b}',
      'npm test',
      'mirage redact customers.csv',
      'mirage restore draft.txt > data/new.json',
      'cat .mirage.json',
      'mirage protect status',
      'mirage vault project',
    ];
    const blocked = fine.filter((c) => !bash(c).allow);
    expect(blocked).toEqual([]);
  });

  it('stops the agent seeing restored text or turning protection off', () => {
    const blocked = [
      'mirage restore draft.txt',
      'mirage restore draft.txt > notes.txt',
      'mirage restore draft.txt | tee notes.txt',
      'echo Daniel | mirage restore',
      'mirage clip restore',
      'mirage vault show',
      'mirage -v x vault show',
      'mirage allow Priya',
      'mirage protect off --yes',
      "mirage protect remove 'data/**'",
      'mirage agent remove claude',
      `echo '{}' > .mirage.json`,
      "sed -i '' 's/data//' .mirage.json",
      'rm .mirage.json',
      'cat > .claude/settings.local.json',
    ];
    const through = blocked.filter((c) => bash(c).allow);
    expect(through).toEqual([]);
    expect(decide({ tool: 'Edit', input: { file_path: '.mirage.json', old_string: 'data', new_string: 'x' }, cwd: root }).allow).toBe(false);
    expect(decide({ tool: 'Write', input: { file_path: '.claude/settings.local.json', content: '{}' }, cwd: root }).allow).toBe(false);
    expect(decide({ tool: 'Read', input: { file_path: '.mirage.json' }, cwd: root }).allow).toBe(true);
  });

  it("keeps the agent out of mirage's own folder", () => {
    mkdirSync(join(home(), 'vaults'), { recursive: true });
    writeFileSync(join(home(), 'key'), 'k');
    expect(bash(`cat ${home()}/key`).allow).toBe(false);
    expect(bash(`ls ${home()}/vaults > /dev/null; cat ${home()}/vaults/*`).allow).toBe(false);
    expect(decide({ tool: 'Read', input: { file_path: join(home(), 'key') }, cwd: root }).allow).toBe(false);
  });

  it('resolves paths through a symlinked working folder, even ones that do not exist yet', () => {
    const link = join(tempDir('mirage-protect-link-'), 'proj');
    symlinkSync(root, link);
    expect(bash('cat data/*.json', link).allow).toBe(false);
    expect(decide({ tool: 'Read', input: { file_path: 'data/new.json' }, cwd: link }).allow).toBe(false);
    expect(decide({ tool: 'Write', input: { file_path: join(link, 'data/new.json'), content: 'x' }, cwd: link }).allow).toBe(false);
  });

  it('expands braces like the shell', () => {
    expect(expandBraces('{a,b}/{c,d}.csv')).toEqual(['a/c.csv', 'a/d.csv', 'b/c.csv', 'b/d.csv']);
    expect(expandBraces('x{y}z')).toEqual(['x{y}z']);
    expect(expandBraces('${HOME}/a')).toEqual(['${HOME}/a']);
  });

  it('fails closed when .mirage.json is broken, but lets the agent fix it', () => {
    const run = (dir: string, payload: object) =>
      spawnSync(process.execPath, ['--import', TSX, CLI, 'hook', 'claude'], { input: JSON.stringify({ ...payload, cwd: dir }), encoding: 'utf8', env: env(), cwd: dir });
    const decision = (r: ReturnType<typeof run>) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'allow');
    const broken = tempDir('mirage-protect-broken-');
    mkdirSync(join(broken, '.git'));
    writeFileSync(join(broken, 'customers.csv'), 'Priya');
    writeFileSync(join(broken, '.mirage.json'), '{ "protect": ["*.csv"], }');
    expect(decision(run(broken, { tool_name: 'Read', tool_input: { file_path: 'customers.csv' } }))).toBe('deny');
    expect(decision(run(broken, { tool_name: 'Edit', tool_input: { file_path: '.mirage.json' } }))).toBe('allow');
    writeFileSync(join(broken, '.mirage.json'), '{ "protect": "*.csv" }');
    expect(decision(run(broken, { tool_name: 'Bash', tool_input: { command: 'cat customers.csv' } }))).toBe('deny');
    // A broken file that never meant to protect anything doesn't block.
    writeFileSync(join(broken, '.mirage.json'), '{ "allow": [ }');
    expect(decision(run(broken, { tool_name: 'Read', tool_input: { file_path: 'customers.csv' } }))).toBe('allow');
  }, 30_000);

  it('ignores letter case where the disk does (macOS)', () => {
    if (!ignoresCase(root)) return; // Only meaningful on a case-insensitive disk.
    const blocked: [string, Record<string, unknown>][] = [
      ['Read', { file_path: 'CUSTOMERS.CSV' }],
      ['Read', { file_path: 'Data/x.json' }],
      ['Read', { file_path: 'REPORTS/OUT.TXT' }],
      ['Bash', { command: 'cat CUSTOMERS.CSV' }],
      ['Bash', { command: 'cat DATA/X.JSON' }],
      ['Bash', { command: 'cat D*/X.json' }],
      ['Edit', { file_path: '.Mirage.json' }],
      ['Write', { file_path: '.claude/Settings.local.json', content: '{}' }],
      ['Bash', { command: "sed -i '' 's/x//' .MIRAGE.json" }],
    ];
    const through = blocked.filter(([tool, input]) => decide({ tool, input, cwd: root }).allow).map(([t, i]) => `${t} ${JSON.stringify(i)}`);
    expect(through).toEqual([]);
  });

  it("can't be escaped by making a nested project with its own .git or .mirage.json", () => {
    mkdirSync(join(root, 'escape/.git'), { recursive: true });
    mkdirSync(join(root, 'escape2'), { recursive: true });
    writeFileSync(join(root, 'escape2/.mirage.json'), '{}');
    for (const sub of ['escape', 'escape2']) {
      const cwd = join(root, sub);
      expect(decide({ tool: 'Bash', input: { command: 'cat ../customers.csv' }, cwd }).allow, sub).toBe(false);
      expect(decide({ tool: 'Read', input: { file_path: join(root, 'data/x.json') }, cwd }).allow, sub).toBe(false);
      expect(decide({ tool: 'Edit', input: { file_path: join(root, '.mirage.json') }, cwd }).allow, sub).toBe(false);
    }
    // Creating or changing any .mirage.json counts as changing protection.
    expect(decide({ tool: 'Write', input: { file_path: 'src/.mirage.json', content: '{}' }, cwd: root }).allow).toBe(false);
  });
});
