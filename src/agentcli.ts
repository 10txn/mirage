import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import pc from 'picocolors';
import { agentChanges, agentPaths, claudeGlobalMcp, detectAgents, protectChanges, type Scope } from './agents.js';
import { updateLocalConfigRaw } from './config.js';
import { applyPlan, describePlan, ledgerKey, loadLedger, owners, planAdd, planRemove, type Plan } from './ledger.js';
import { projectRoot } from './project.js';
import { AGENTS, readProtectList, type AgentName } from './protect.js';

const err = (s: string) => process.stderr.write(s + '\n');

export interface ConsentOptions {
  yes?: boolean;
}

function scopeOf(global?: boolean): Scope {
  return global ? { kind: 'global' } : { kind: 'project', root: projectRoot() };
}

function keyOf(scope: Scope): string {
  return ledgerKey(scope.kind === 'global' ? 'global' : scope.root);
}

export function parseAgents(names: string[]): AgentName[] {
  const out: AgentName[] = [];
  for (const n of names.flatMap((x) => x.split(','))) {
    const a = n.trim().toLowerCase();
    if (!a) continue;
    if (a === 'all') out.push(...AGENTS);
    else if ((AGENTS as string[]).includes(a)) out.push(a as AgentName);
    else throw new Error(`Unknown agent "${n}". Use claude, codex or pi.`);
  }
  return [...new Set(out)];
}

/** Show the plan and ask. Without a terminal, only --yes applies it. Returns whether to go ahead. */
async function consent(summary: string, extra: string[], opts: ConsentOptions): Promise<boolean> {
  if (!summary && extra.length === 0) {
    err(pc.dim('Nothing to change.'));
    return false;
  }
  err(pc.bold('mirage will:'));
  for (const e of extra) err(`run ${e}`);
  if (summary) err(summary);
  if (opts.yes) return true;
  if (!process.stdin.isTTY) {
    err(pc.yellow('Not changing anything: no terminal to ask. Re-run with --yes to apply.'));
    process.exitCode = 1;
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question('Apply? [y/N] ');
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function runPlan(plan: Plan, extra: { label: string; run: () => void }[], opts: ConsentOptions): Promise<boolean> {
  if (plan.problems.length) throw new Error(plan.problems.join('\n'));
  if (!(await consent(describePlan(plan), extra.map((e) => e.label), opts))) return false;
  for (const e of extra) e.run();
  applyPlan(plan);
  return true;
}

export async function agentAdd(names: string[], opts: ConsentOptions & { global?: boolean }): Promise<void> {
  const scope = scopeOf(opts.global);
  const agents = names.length ? parseAgents(names) : detectAgents(scope);
  if (agents.length === 0) throw new Error('Name an agent: mirage agent add claude|codex|pi');
  const plan = planAdd(keyOf(scope), agents.flatMap((a) => agentChanges(a, scope)));
  const extra = [];
  if (scope.kind === 'global' && agents.includes('claude') && !owners('global').includes('agent:claude')) {
    const c = claudeGlobalMcp('add');
    extra.push({ label: c.argv.join(' '), run: c.run });
  }
  if (await runPlan(plan, extra, opts)) {
    err(pc.green(`Set up mirage for ${agents.join(', ')}${scope.kind === 'global' ? ' (all projects)' : ''}.`));
    if (agents.includes('claude') && scope.kind === 'project') err(pc.dim('Claude Code asks you to approve project MCP servers the first time it starts here.'));
    if (agents.includes('codex') || agents.includes('pi')) err(pc.dim('Codex and pi only read project settings in projects you have marked as trusted.'));
  }
}

export async function agentRemove(names: string[], opts: ConsentOptions & { global?: boolean }): Promise<void> {
  const scope = scopeOf(opts.global);
  const key = keyOf(scope);
  const agents = names.length ? parseAgents(names) : AGENTS;
  const plan = planRemove(key, (o) => agents.some((a) => o === `agent:${a}`));
  const extra = [];
  if (scope.kind === 'global' && agents.includes('claude') && owners('global').includes('agent:claude')) {
    const c = claudeGlobalMcp('remove');
    extra.push({ label: c.argv.join(' '), run: c.run });
  }
  if (await runPlan(plan, extra, opts)) err(pc.green('Removed.'));
}

export function agentStatus(): void {
  const root = projectRoot();
  const here = owners(ledgerKey(root));
  const global = owners('global');
  for (const a of AGENTS) {
    const p = here.includes(`agent:${a}`) ? 'this project' : '';
    const g = global.includes(`agent:${a}`) ? 'all projects' : '';
    process.stdout.write(`${a.padEnd(7)} ${[p, g].filter(Boolean).join(', ') || pc.dim('not set up')}\n`);
  }
}

export async function protectOn(opts: ConsentOptions & { global?: boolean; agent?: string[] }): Promise<void> {
  const scope = scopeOf(opts.global);
  const key = keyOf(scope);
  let agents = opts.agent?.length ? parseAgents(opts.agent) : AGENTS.filter((a) => owners(key).includes(`agent:${a}`));
  if (agents.length === 0) agents = detectAgents(scope);
  if (agents.length === 0) throw new Error('No agents set up here. Run "mirage agent add <agent>" first, or name one with --agent.');
  const plan = planAdd(key, agents.flatMap((a) => protectChanges(a, scope)));
  if (await runPlan(plan, [], opts)) {
    err(pc.green(`Read blocking is on for ${agents.join(', ')}.`));
    if (agents.includes('codex')) err(pc.yellow('Codex skips new hooks until you trust them: open /hooks in Codex and trust the mirage hook.'));
    if (agents.includes('pi')) err(pc.dim('pi loads project extensions only in trusted projects; run /reload in a running pi.'));
    const list = readProtectList(projectRoot());
    if (list.globs.length === 0) err(pc.yellow('No protected paths yet. Add some with: mirage protect add "data/**"'));
  }
}

export async function protectOff(opts: ConsentOptions & { global?: boolean; agent?: string[] }): Promise<void> {
  const scope = scopeOf(opts.global);
  const agents = opts.agent?.length ? parseAgents(opts.agent) : AGENTS;
  const plan = planRemove(keyOf(scope), (o) => agents.some((a) => o === `protect:${a}`));
  if (await runPlan(plan, [], opts)) err(pc.green('Read blocking is off.'));
}

export function protectAdd(globs: string[]): void {
  const root = projectRoot();
  updateLocalConfigRaw(root, (raw) => {
    const cur = Array.isArray(raw.protect) ? (raw.protect as string[]) : [];
    raw.protect = [...new Set([...cur, ...globs.map((g) => g.trim()).filter(Boolean)])];
  });
  err(pc.green(`Protected: ${globs.join(', ')}`));
  if (![...owners(ledgerKey(root)), ...owners('global')].some((o) => o.startsWith('protect:'))) {
    err(pc.yellow('Blocking isn\'t turned on for any agent yet: run "mirage protect on".'));
  }
}

export function protectRemove(globs: string[]): void {
  const root = projectRoot();
  let removed = 0;
  updateLocalConfigRaw(root, (raw) => {
    for (const key of ['protect', 'protectWritten'] as const) {
      const cur = Array.isArray(raw[key]) ? (raw[key] as string[]) : [];
      const next = cur.filter((g) => !globs.includes(g));
      removed += cur.length - next.length;
      if (next.length) raw[key] = next;
      else delete raw[key];
    }
  });
  if (removed === 0) err(pc.yellow(`Not in the protect list: ${globs.join(', ')}`));
  else err(pc.green(`No longer protected: ${globs.join(', ')}`));
}

/** Run an installed hook with the self-test payload. */
function selfTest(agent: AgentName, file: string, command?: string): 'ok' | string {
  const payload = JSON.stringify({ mirage_selftest: true, cwd: process.cwd() });
  let r: ReturnType<typeof spawnSync>;
  if (agent === 'pi') {
    const m = /const MIRAGE = (\[.*\]) as string\[\];/.exec(existsSync(file) ? readFileSync(file, 'utf8') : '');
    if (!m) return 'the extension file is missing or changed';
    const cmd = JSON.parse(m[1]) as string[];
    r = spawnSync(cmd[0], [...cmd.slice(1), 'hook', 'pi'], { input: payload, encoding: 'utf8', timeout: 10_000 });
    return r.status === 2 ? 'ok' : `the hook didn't block (exit ${r.status ?? 'none'}${r.error ? `: ${r.error.message}` : ''})`;
  }
  if (!command) return 'the hook entry is missing from ' + file;
  r = spawnSync('/bin/sh', ['-c', command], { input: payload, encoding: 'utf8', timeout: 10_000 });
  return String(r.stdout).includes('"permissionDecision":"deny"') ? 'ok' : `the hook didn't block (exit ${r.status ?? 'none'})`;
}

function installedHookCommand(file: string): string | undefined {
  try {
    const json = JSON.parse(readFileSync(file, 'utf8')) as { hooks?: { PreToolUse?: { hooks?: { command?: string }[] }[] } };
    for (const g of json.hooks?.PreToolUse ?? []) for (const h of g.hooks ?? []) if (h.command && /\bhook (claude|codex)\b/.test(h.command)) return h.command;
  } catch {
    // Missing or not JSON.
  }
  return undefined;
}

export function protectStatus(): void {
  const root = projectRoot();
  const list = readProtectList(root);
  const out = (s: string) => process.stdout.write(s + '\n');
  out(pc.bold('Protected paths') + pc.dim(` (${root}/.mirage.json)`));
  if (list.globs.length === 0) out(pc.dim('  none'));
  for (const g of list.globs) out(`  ${g}`);
  if (list.written.length) {
    out(pc.bold('Written by mirage') + pc.dim(' (added automatically: they hold real details)'));
    for (const w of list.written) out(`  ${w}`);
  }
  out(pc.bold('Blocking'));
  for (const a of AGENTS) {
    const scopes: [Scope, string][] = [
      [{ kind: 'project', root }, 'this project'],
      [{ kind: 'global' }, 'all projects'],
    ];
    let line = pc.dim('not installed');
    for (const [scope, label] of scopes) {
      if (!owners(keyOf(scope)).includes(`protect:${a}`)) continue;
      const file = agentPaths(a, scope).hooks;
      const test = selfTest(a, file, a === 'pi' ? undefined : installedHookCommand(file));
      if (test !== 'ok') line = pc.red(`broken: ${test} (${label})`);
      else if (a === 'codex') line = pc.yellow(`installed, needs trust: open /hooks in Codex and trust it (${label}); not tested live`);
      else line = pc.green(`enforced (${label})`);
      break;
    }
    out(`  ${a.padEnd(7)} ${line}`);
  }
}

/** Every agent file mirage has changed, for `mirage agent status --files`. */
export function ledgerFiles(): string[] {
  const root = projectRoot();
  return [...loadLedger(ledgerKey(root)).files, ...loadLedger('global').files].map((f) => f.file);
}
