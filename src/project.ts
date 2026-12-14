import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mirageHome } from './files.js';

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export function canonicalPath(p: string): string {
  const rest: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return p;
      rest.push(basename(cur));
      cur = up;
    }
  }
}

const caseCache = new Map<string, boolean>();

export function ignoresCase(dir: string): boolean {
  let known = caseCache.get(dir);
  if (known !== undefined) return known;
  const flipped = dir.replace(/[A-Za-z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
  if (flipped === dir) known = process.platform === 'darwin' || process.platform === 'win32';
  else {
    try {
      const a = statSync(dir);
      const b = statSync(flipped);
      known = a.ino === b.ino && a.dev === b.dev;
    } catch {
      known = false;
    }
  }
  caseCache.set(dir, known);
  return known;
}

export function guardedFiles(root: string): string[] {
  const codex = process.env.CODEX_HOME || join(homedir(), '.codex');
  return [
    join(root, '.mirage.json'),
    join(root, '.claude/settings.local.json'),
    join(root, '.claude/settings.json'),
    join(root, '.codex/hooks.json'),
    join(root, '.pi/extensions/mirage-protect.ts'),
    join(homedir(), '.claude/settings.json'),
    join(codex, 'hooks.json'),
    join(homedir(), '.pi/agent/extensions/mirage-protect.ts'),
  ].map(canonicalPath);
}

export function isGuardedFile(root: string, abs: string): boolean {
  const fold = ignoresCase(root) ? (x: string) => x.toLowerCase() : (x: string) => x;
  const target = fold(canonicalPath(abs));
  if (basename(target) === fold('.mirage.json')) return true;
  return guardedFiles(root).some((g) => fold(g) === target);
}

export function projectRoot(cwd = process.cwd()): string {
  const start = real(resolve(cwd));
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.mirage.json')) || existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return start;
  }
}

export function projectHash(root: string): string {
  return createHash('sha256').update(real(root)).digest('hex').slice(0, 8);
}

export function projectVaultName(root: string): string {
  const folder = basename(root).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'root';
  return `p-${folder}-${projectHash(root)}`;
}

export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export interface SafePath {

  abs: string;

  rel: string;
  exists: boolean;
}

export function resolveSafe(root: string, p: string): SafePath {
  if (typeof p !== 'string' || !p.trim()) throw new Error('path is empty');
  if (p.includes('\0')) throw new Error('path is not valid');
  const realRoot = canonicalPath(root);
  const wanted = resolve(realRoot, p);
  let abs: string;
  let exists = false;
  if (existsSync(wanted)) {
    abs = realpathSync.native(wanted);
    exists = true;
  } else {

    let dir = dirname(wanted);
    const rest: string[] = [basename(wanted)];
    while (!existsSync(dir) && dirname(dir) !== dir) {
      rest.unshift(basename(dir));
      dir = dirname(dir);
    }
    abs = join(canonicalPath(dir), ...rest);
  }
  const fold = ignoresCase(realRoot) ? (x: string) => x.toLowerCase() : (x: string) => x;
  if (!isInside(fold(realRoot), fold(abs))) throw new Error(`${p} is outside the project`);
  const home = fold(canonicalPath(resolve(mirageHome())));
  if (isInside(home, fold(abs)) || isInside(fold(abs), home)) throw new Error(`${p} is inside mirage's own folder`);
  if (exists && !statSync(abs).isFile()) throw new Error(`${p} is not a regular file`);
  const rel = relative(realRoot, abs).split(sep).join('/');
  return { abs, rel, exists };
}

function globToRegExp(glob: string, ignoreCase = false): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {

        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, ignoreCase ? 'i' : '');
}

export function matchesGlob(rel: string, glob: string, ignoreCase = false): boolean {
  let g = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!g) return false;
  if (g.endsWith('/')) g = g.slice(0, -1);
  if (g.startsWith('/')) g = g.slice(1);
  else if (!g.includes('/')) g = `**/${g}`;
  const re = globToRegExp(g, ignoreCase);
  const parts = rel.split('/');
  for (let n = parts.length; n > 0; n--) {
    if (re.test(parts.slice(0, n).join('/'))) return true;
  }
  return false;
}

export function isProtectedPath(rel: string, globs: string[], written: string[] = [], ignoreCase = false): boolean {
  const listed = ignoreCase ? written.some((w) => w.toLowerCase() === rel.toLowerCase()) : written.includes(rel);
  return listed || globs.some((g) => matchesGlob(rel, g, ignoreCase));
}
