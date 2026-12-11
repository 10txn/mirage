import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Change, Op } from './ledger.js';
import type { AgentName } from './protect.js';

/** The skill shipped in the package. */
export const SKILL_SOURCE = new URL('../skills/mirage/SKILL.md', import.meta.url);
export const PI_TEMPLATE = new URL('../templates/pi-protect.ts', import.meta.url);

export type Scope = { kind: 'project'; root: string } | { kind: 'global' };

function which(cmd: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, cmd);
    try {
      if (statSync(p).isFile()) return p;
    } catch {
      // Not here.
    }
  }
  return undefined;
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * How agents should start mirage: plain "mirage" when that's this install, otherwise
 * the absolute node and CLI paths (so hooks work without mirage on PATH).
 */
export function mirageCommand(cliPath = process.argv[1]): string[] {
  const self = real(cliPath);
  const onPath = which('mirage');
  if (onPath && real(onPath) === self && process.execArgv.length === 0) return ['mirage'];
  // Keep node's own flags (e.g. a loader in development) so the command starts mirage the same way.
  return [process.execPath, ...process.execArgv, self];
}

/** Quote for a POSIX shell, only when needed. */
export function shellQuote(parts: string[]): string {
  return parts.map((p) => (/^[A-Za-z0-9_\/.:@%+=,-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`)).join(' ');
}

const tomlString = (s: string) => JSON.stringify(s);

function codexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), '.codex');
}

export function skillText(): string {
  return readFileSync(SKILL_SOURCE, 'utf8');
}

export function piExtensionText(cmd: string[]): string {
  return readFileSync(PI_TEMPLATE, 'utf8').replace('__MIRAGE_COMMAND__', JSON.stringify(cmd));
}

/** Where an agent's files live for a scope. */
export function agentPaths(agent: AgentName, scope: Scope) {
  const base = scope.kind === 'project' ? scope.root : homedir();
  switch (agent) {
    case 'claude':
      return scope.kind === 'project'
        ? { mcp: join(base, '.mcp.json'), skill: join(base, '.claude/skills/mirage/SKILL.md'), hooks: join(base, '.claude/settings.local.json') }
        : { mcp: undefined, skill: join(base, '.claude/skills/mirage/SKILL.md'), hooks: join(base, '.claude/settings.json') };
    case 'codex':
      return scope.kind === 'project'
        ? { mcp: join(base, '.codex/config.toml'), skill: join(base, '.agents/skills/mirage/SKILL.md'), hooks: join(base, '.codex/hooks.json') }
        : { mcp: join(codexHome(), 'config.toml'), skill: join(base, '.agents/skills/mirage/SKILL.md'), hooks: join(codexHome(), 'hooks.json') };
    case 'pi':
      return scope.kind === 'project'
        ? { mcp: join(base, '.pi/mcp.json'), skill: join(base, '.agents/skills/mirage/SKILL.md'), hooks: join(base, '.pi/extensions/mirage-protect.ts') }
        : { mcp: join(base, '.pi/agent/mcp.json'), skill: join(base, '.agents/skills/mirage/SKILL.md'), hooks: join(base, '.pi/agent/extensions/mirage-protect.ts') };
  }
}

/** File changes for `mirage agent add <agent>`: register the MCP server and install the skill. */
export function agentChanges(agent: AgentName, scope: Scope, cmd = mirageCommand()): Change[] {
  const paths = agentPaths(agent, scope);
  const owner = `agent:${agent}`;
  const server = { command: cmd[0], args: [...cmd.slice(1), 'mcp'] };
  const changes: Change[] = [{ file: paths.skill, owner, ops: [{ kind: 'file', content: skillText() }] }];
  if (agent === 'claude' && paths.mcp) {
    changes.push({ file: paths.mcp, owner, ops: [{ kind: 'json-set', path: ['mcpServers', 'mirage'], value: { type: 'stdio', ...server } }] });
  } else if (agent === 'codex' && paths.mcp) {
    const text = `[mcp_servers.mirage]\ncommand = ${tomlString(server.command)}\nargs = [${server.args.map(tomlString).join(', ')}]`;
    changes.push({ file: paths.mcp, owner, ops: [{ kind: 'toml-block', text }] });
  } else if (agent === 'pi' && paths.mcp) {
    // "direct": declare mirage's five tools to the model like built-ins (pi's default hides MCP tools in codemode).
    changes.push({ file: paths.mcp, owner, ops: [{ kind: 'json-set', path: ['mcpServers', 'mirage'], value: { ...server, exposure: 'direct' } }] });
  }
  return changes;
}

/** Claude Code keeps user-level MCP servers in ~/.claude.json, which it rewrites itself: use its CLI there. */
export function claudeGlobalMcp(action: 'add' | 'remove', cmd = mirageCommand()): { argv: string[]; run: () => void } {
  const argv =
    action === 'add' ? ['claude', 'mcp', 'add', '--scope', 'user', 'mirage', '--', ...cmd, 'mcp'] : ['claude', 'mcp', 'remove', '--scope', 'user', 'mirage'];
  return {
    argv,
    run: () => {
      if (!which('claude')) throw new Error('the claude CLI is not on PATH; add the server by hand: ' + shellQuote(argv));
      const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`${shellQuote(argv)} failed: ${(r.stderr || r.stdout).trim()}`);
    },
  };
}

export const CLAUDE_MATCHER = 'Read|Edit|MultiEdit|Write|NotebookEdit|Grep|Bash|mcp__.*';
export const CODEX_MATCHER = 'Bash|apply_patch|mcp__.*';

/** File changes for `mirage protect on`: install the blocking hook for an agent. */
export function protectChanges(agent: AgentName, scope: Scope, cmd = mirageCommand()): Change[] {
  const paths = agentPaths(agent, scope);
  const owner = `protect:${agent}`;
  const hookCmd = shellQuote([...cmd, 'hook', agent]);
  let ops: Op[];
  if (agent === 'pi') ops = [{ kind: 'file', content: piExtensionText(cmd) }];
  else {
    const matcher = agent === 'claude' ? CLAUDE_MATCHER : CODEX_MATCHER;
    ops = [{ kind: 'json-append', path: ['hooks', 'PreToolUse'], value: { matcher, hooks: [{ type: 'command', command: hookCmd, timeout: 10 }] } }];
  }
  return [{ file: paths.hooks, owner, ops }];
}

/** Agents that look set up in this scope (their folder exists), for defaults. */
export function detectAgents(scope: Scope): AgentName[] {
  const base = scope.kind === 'project' ? scope.root : homedir();
  const found: AgentName[] = [];
  if (existsSync(join(base, '.claude')) || existsSync(join(base, '.mcp.json'))) found.push('claude');
  if (existsSync(scope.kind === 'project' ? join(base, '.codex') : codexHome())) found.push('codex');
  if (existsSync(join(base, '.pi'))) found.push('pi');
  return found;
}
