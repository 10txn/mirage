import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = join(import.meta.dirname, '..');
const readme = readFileSync(join(repo, 'README.md'), 'utf8');
const skill = readFileSync(join(repo, 'skills/mirage/SKILL.md'), 'utf8');
const snippet = readme.match(/<!-- agents-snippet:start -->([\s\S]*?)<!-- agents-snippet:end -->/)?.[1] ?? '';

const codeSpans = (text: string) =>
  new Set([...text.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]));

// Tool arguments and tools the snippet leaves out on purpose: it's a short
// paste, and scan_file is optional.
const NOT_IN_SNIPPET = new Set(['path', 'startLine', 'endLine', 'scan_file', 'overwrite: true', 'mirage protect']);

describe('README AGENTS.md snippet', () => {
  it('is in the README', () => {
    expect(snippet).toContain('## Personal details (mirage)');
  });

  it('keeps every tool, command and file the skill names', () => {
    const body = skill.replace(/^---[\s\S]*?---/, '');
    const missing = [...codeSpans(body)].filter((s) => !NOT_IN_SNIPPET.has(s) && !snippet.includes(s));
    expect(missing).toEqual([]);
  });

  it('names only tools the MCP server has', () => {
    const server = readFileSync(join(repo, 'src/mcp.ts'), 'utf8');
    const tools = [...snippet.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((m) => m[1]);
    expect(tools.length).toBeGreaterThan(0);
    for (const t of tools) expect(server).toContain(`'${t}'`);
  });
});
