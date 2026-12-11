import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mirageHome } from './files.js';

/** Real path, or the input unchanged when it doesn't exist. */
function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Real path of the nearest part of `p` that exists, in the letter case it has on disk, with the
 * rest joined back on. On macOS "DATA.CSV" and "data.csv" are one file: this gives "data.csv".
 */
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

/** Does the filesystem holding `dir` ignore letter case (the macOS and Windows default)? */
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

/**
 * Files that switch protection off: the project's .mirage.json and the hook settings mirage
 * installs. Agents may read them, never change them, not even through mirage's own tools.
 */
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

/** Is `abs` one of the guarded files, or any .mirage.json? Ignores letter case where the disk does. */
export function isGuardedFile(root: string, abs: string): boolean {
  const fold = ignoresCase(root) ? (x: string) => x.toLowerCase() : (x: string) => x;
  const target = fold(canonicalPath(abs));
  if (basename(target) === fold('.mirage.json')) return true;
  return guardedFiles(root).some((g) => fold(g) === target);
}

/**
 * The project an agent is working in: the nearest folder at or above `cwd` holding
 * .mirage.json or .git, otherwise `cwd` itself. Always a real path.
 */
export function projectRoot(cwd = process.cwd()): string {
  const start = real(resolve(cwd));
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.mirage.json')) || existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return start;
  }
}

/** Short hash of a project root, used for vault and ledger names. */
export function projectHash(root: string): string {
  return createHash('sha256').update(real(root)).digest('hex').slice(0, 8);
}

/** The vault agents use in a project: p-<folder>-<hash>. The same root always gives the same name. */
export function projectVaultName(root: string): string {
  const folder = basename(root).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'root';
  return `p-${folder}-${projectHash(root)}`;
}

/** True when `child` is `parent` or inside it. Both should be absolute and normalised. */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export interface SafePath {
  /** Absolute real path (for a file that doesn't exist yet: its real parent joined with its name). */
  abs: string;
  /** Path relative to the project root, with forward slashes. */
  rel: string;
  exists: boolean;
}

/**
 * Resolve a path an agent gave us, refusing anything outside the project root (after
 * following symlinks), anything inside the mirage home (keys, vaults, config) and
 * anything that isn't a regular file.
 */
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
    // A new file: check where the nearest existing folder above it really is.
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
        // "**/" matches zero or more folders; a bare "**" matches anything.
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

/**
 * Does a project-relative path match a protect glob? Works like .gitignore: a glob
 * without a slash ("*.csv") matches at any depth, a trailing slash ("exports/") means a
 * folder, and a match on a folder covers everything inside it.
 */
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

/** Is this project-relative path protected by any of the globs or listed files? */
export function isProtectedPath(rel: string, globs: string[], written: string[] = [], ignoreCase = false): boolean {
  const listed = ignoreCase ? written.some((w) => w.toLowerCase() === rel.toLowerCase()) : written.includes(rel);
  return listed || globs.some((g) => matchesGlob(rel, g, ignoreCase));
}
