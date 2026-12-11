import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mirageHome } from './files.js';
import { canonicalPath, guardedFiles, ignoresCase, isInside, isProtectedPath, matchesGlob } from './project.js';

export type AgentName = 'claude' | 'codex' | 'pi';
export const AGENTS: AgentName[] = ['claude', 'codex', 'pi'];

export interface ProtectList {
  globs: string[];
  written: string[];
  /** Match without regard to letter case (the disk ignores it, as on macOS). */
  ignoreCase?: boolean;
}

export type Decision = { allow: true } | { allow: false; reason: string };

/** A tool call, in a shape shared by every agent. */
export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
}

const ALLOW: Decision = { allow: true };
const EMPTY: ProtectList = { globs: [], written: [] };

/**
 * Protect lists from a project's .mirage.json (only that file: they're project-relative).
 * Throws when the file means to protect something but can't be read, so the hook can fail closed.
 */
export function readProtectList(root: string): ProtectList {
  const file = join(root, '.mirage.json');
  if (!existsSync(file)) return EMPTY;
  const text = readFileSync(file, 'utf8');
  const meantToProtect = /"protect/.test(text);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    if (!meantToProtect) return EMPTY;
    throw new Error(`.mirage.json is not valid JSON (${(e as Error).message})`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (meantToProtect) throw new Error('.mirage.json must hold a JSON object');
    return EMPTY;
  }
  const r = raw as Record<string, unknown>;
  const list = (key: string): string[] => {
    const v = r[key];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`"${key}" in .mirage.json must be a list of paths`);
    return (v as string[]).map((x) => x.trim()).filter(Boolean);
  };
  return { globs: list('protect'), written: list('protectWritten') };
}

/** On-disk path: links resolved, letter case as stored. Works for paths that don't exist yet. */
const real = canonicalPath;

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p;
}

function absPath(cwd: string, p: string): string {
  return real(resolve(cwd, expandHome(p)));
}

/** Everything the checks need about one project, worked out once per tool call. */
interface Ctx {
  root: string;
  list: ProtectList;
  home: string;
  guarded: Set<string>;
  /** Fold letter case when the disk ignores it. */
  fold: (p: string) => string;
}

function makeCtx(root: string, list: ProtectList): Ctx {
  const r = real(root);
  const ic = ignoresCase(r);
  const fold = ic ? (p: string) => p.toLowerCase() : (p: string) => p;
  return { root: r, list: { ...list, ignoreCase: ic }, home: fold(real(mirageHome())), guarded: new Set(guardedFiles(r).map(fold)), fold };
}

function inHome(ctx: Ctx, abs: string): boolean {
  return isInside(ctx.home, ctx.fold(abs));
}

/** A file that controls protection: the guarded settings, or any .mirage.json. */
function isGuarded(ctx: Ctx, abs: string): boolean {
  const f = ctx.fold(abs);
  return ctx.guarded.has(f) || basename(f) === ctx.fold('.mirage.json');
}

function isProt(rel: string, list: ProtectList): boolean {
  return isProtectedPath(rel, list.globs, list.written, list.ignoreCase);
}

function relOf(ctx: Ctx, abs: string): string | undefined {
  if (!isInside(ctx.fold(ctx.root), ctx.fold(abs))) return undefined;
  return relative(ctx.root, abs).split(sep).join('/');
}

const SKIP_DIRS = new Set(['.git', 'node_modules']);
const WALK_LIMIT = 50_000;

/** Does this folder (project-relative, '' for the root) contain any protected file? */
export function folderHasProtected(root: string, relDir: string, list: ProtectList): boolean {
  if (isProt(relDir, list) && relDir !== '') return true;
  const f = list.ignoreCase ? (x: string) => x.toLowerCase() : (x: string) => x;
  if (list.written.some((w) => relDir === '' || f(w).startsWith(f(relDir) + '/'))) return true;
  if (list.globs.length === 0) return false;
  let seen = 0;
  const stack = [relDir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(join(root, d), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > WALK_LIMIT) return true; // Too big to check: assume the worst.
      const rel = d ? `${d}/${e.name}` : e.name;
      if (list.globs.some((g) => matchesGlob(rel, g, list.ignoreCase))) return true;
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) stack.push(rel);
    }
  }
  return false;
}

/** Split a shell command into words. Handles quotes and escapes; operators become separate words. */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  let cur = '';
  let has = false;
  let quote: '"' | "'" | undefined;
  const push = () => {
    if (has) words.push(cur);
    cur = '';
    has = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === '\\' && i + 1 < command.length) {
      cur += command[++i];
      has = true;
    } else if (/\s/.test(c)) push();
    else if ('|&;()<>'.includes(c)) {
      push();
      words.push(c);
    } else if (c === '`' || (c === '$' && command[i + 1] === '(')) {
      // Command substitution: treat as a word break; its inner words are still checked.
      push();
      if (c === '$') i++;
    } else {
      cur += c;
      has = true;
    }
  }
  push();
  return words;
}

/** Shell brace expansion: "{data,src}/x" → ["data/x", "src/x"]. Quoting is ignored, which only checks more. */
export function expandBraces(word: string, limit = 256): string[] {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}' && depth > 0 && --depth === 0) {
      const inner = word.slice(start + 1, i);
      const options: string[] = [];
      let d = 0;
      let from = 0;
      for (let k = 0; k < inner.length; k++) {
        if (inner[k] === '{') d++;
        else if (inner[k] === '}') d--;
        else if (inner[k] === ',' && d === 0) {
          options.push(inner.slice(from, k));
          from = k + 1;
        }
      }
      options.push(inner.slice(from));
      if (options.length < 2) continue;
      const out: string[] = [];
      for (const o of options) {
        for (const e of expandBraces(word.slice(0, start) + o + word.slice(i + 1), limit)) {
          out.push(e);
          if (out.length >= limit) return out;
        }
      }
      return out;
    }
  }
  return [word];
}

const GLOB_CHARS = /[*?[]/;
const EXPAND_LIMIT = 20_000;

function segmentRegExp(part: string, ignoreCase: boolean): RegExp {
  let re = '';
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[') {
      const end = part.indexOf(']', i + 2);
      if (end < 0) {
        re += '\\[';
        continue;
      }
      let cls = part.slice(i + 1, end);
      if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
      re += `[${cls.replace(/\\/g, '\\\\')}]`;
      i = end;
    } else re += c.replace(/[.+^${}()|\\\]]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, ignoreCase ? 'i' : '');
}

/** Every existing path an absolute shell glob matches, or undefined when there are too many to check. */
function expandGlob(pattern: string, ignoreCase: boolean): string[] | undefined {
  const parts = pattern.split('/');
  const first = parts.findIndex((p) => GLOB_CHARS.test(p));
  if (first < 0) return [pattern];
  let current = [parts.slice(0, first).join('/') || '/'];
  let seen = 0;
  for (const part of parts.slice(first)) {
    const next: string[] = [];
    const list = (d: string) => {
      try {
        return readdirSync(d, { withFileTypes: true });
      } catch {
        return [];
      }
    };
    if (part === '**') {
      // globstar: this folder and every folder below it.
      const stack = [...current];
      while (stack.length) {
        const d = stack.pop()!;
        next.push(d);
        if (++seen > EXPAND_LIMIT) return undefined;
        for (const e of list(d)) if (e.isDirectory()) stack.push(join(d, e.name));
      }
    } else if (GLOB_CHARS.test(part)) {
      const re = segmentRegExp(part, ignoreCase);
      for (const d of current) {
        for (const e of list(d)) {
          if (!re.test(e.name)) continue;
          next.push(join(d, e.name));
          if (++seen > EXPAND_LIMIT) return undefined;
        }
      }
    } else {
      for (const d of current) {
        const p = join(d, part);
        if (existsSync(p)) next.push(p);
      }
    }
    current = next;
  }
  return current;
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(['sudo', 'doas', 'command', 'exec', 'time', 'nice', 'nohup', 'env', 'xargs', 'stdbuf', 'builtin']);
const SEARCH_CMDS = new Set(['rg', 'ag', 'ack', 'grep', 'egrep', 'fgrep', 'git']);
/** Commands that only ever touch names, so naming a protected folder is fine. */
const NAME_ONLY = new Set(['ls', 'cd', 'pushd', 'popd', 'tree', 'du', 'mkdir', 'rmdir', 'stat', 'test', '[', '[[', 'file', 'realpath', 'readlink', 'dirname', 'basename', 'echo', 'printf', 'touch', 'pwd', 'find', 'fd', 'fdfind', 'exa', 'eza']);
const GIT_NAME_ONLY = new Set(['status', 'add', 'ls-files', 'check-ignore']);
/** Commands that copy or bundle a whole folder: refused even on the project root when it holds protected files. */
const BULK = new Set(['cp', 'mv', 'ln', 'rsync', 'scp', 'rclone', 'tar', 'bsdtar', 'zip', '7z', '7za', 'cpio', 'ditto', 'gzip', 'xz', 'zstd']);
/** Commands that only read mirage's settings files, never change them. */
const READ_ONLY = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'grep', 'egrep', 'fgrep', 'rg', 'jq', 'wc', 'diff', 'cmp', 'ls', 'stat', 'file', 'test', '[']);

/** Options whose next word is a pattern, not a file. */
const PATTERN_OPTS = new Set(['-name', '-iname', '-path', '-ipath', '-wholename', '-iwholename', '-regex', '-iregex', '-lname', '-ilname', '--include', '--exclude', '--exclude-dir', '-g', '--glob', '-e', '--regexp']);

const cmdName = (w: string | undefined) => (w ?? '').split('/').pop()!;

/** The arguments after `mirage` when this simple command runs mirage, else undefined. */
function mirageArgs(seg: string[]): string[] | undefined {
  const i = seg.findIndex((w) => !ASSIGN.test(w));
  if (i < 0) return undefined;
  const cmd = cmdName(seg[i]);
  if (cmd === 'mirage') return seg.slice(i + 1);
  if (/^node(\.exe)?$/.test(cmd) && /mirage[\\/]dist[\\/]cli\.js$/.test(seg[i + 1] ?? '')) return seg.slice(i + 2);
  if (cmd === 'npx') {
    const k = seg.findIndex((w, n) => n > i && /^mirage-redact(@.*)?$/.test(w));
    if (k > 0) return seg.slice(k + 1);
  }
  return undefined;
}

/** mirage's subcommand words, skipping options and the value of -v/--vault. */
function mirageSub(args: string[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if ('<>'.includes(a)) break;
    if (a === '-v' || a === '--vault') {
      k++;
      continue;
    }
    if (!a.startsWith('-')) out.push(a);
  }
  return out;
}

/** Words of one simple command that may name files to read, skipping mirage's own safe ways in. */
function pathWords(seg: string[]): string[] {
  const i = seg.findIndex((w) => !ASSIGN.test(w));
  if (i < 0) return [];
  const margs = mirageArgs(seg);
  const sub = margs ? mirageSub(margs)[0] : undefined;
  const args = margs ?? seg.slice(i + 1);
  const out: string[] = [];
  for (let k = 0; k < args.length; k++) {
    const w = args[k];
    if (w === '<' || w === '>' || w === '>>') {
      // "mirage restore x > file" writes real details into a file; mirageDecision checks that file.
      if (w !== '<' && sub === 'restore') k++;
      continue;
    }
    if (PATTERN_OPTS.has(w)) {
      k++;
      continue;
    }
    // "mirage redact <file>" prints fakes only; that's the safe way to read a protected file.
    if (sub === 'redact') continue;
    out.push(w);
  }
  if (!margs) out.unshift(seg[i]);
  return out;
}

function deny(what: string): Decision {
  return {
    allow: false,
    reason: `mirage: ${what} is protected and may hold personal details. Read it with the mirage read_redacted tool (or "mirage redact <file>"), and change it with write_restored or edit_restored.`,
  };
}

function denyFolder(rel: string): Decision {
  return {
    allow: false,
    reason: `mirage: this command would reach protected files under ${rel || 'the project'}. Name unprotected paths only, or read protected files with the mirage read_redacted tool.`,
  };
}

function denyHome(what: string): Decision {
  return { allow: false, reason: `mirage: ${what} is inside mirage's own folder, which holds the vault. Agents can't open it.` };
}

function denyGuard(what: string): Decision {
  return {
    allow: false,
    reason: `mirage: ${what} controls mirage's protection. Agents can read it but not change it; ask the user to make this change.`,
  };
}

/** mirage commands that would show real details or turn protection off. */
function mirageDecision(args: string[], seg: string[], ctx: Ctx, bases: string[]): Decision {
  const [s1, s2] = mirageSub(args);
  if (s1 === 'restore') {
    const k = seg.findIndex((w) => w === '>' || w === '>>');
    const target = k >= 0 ? seg[k + 1] : undefined;
    const intoProtected =
      target !== undefined &&
      bases.every((b) => {
        const rel = relOf(ctx, absPath(b, target));
        return rel !== undefined && rel !== '' && isProt(rel, ctx.list);
      });
    if (intoProtected) return ALLOW;
    return {
      allow: false,
      reason:
        'mirage: "mirage restore" here would let you see real details. Use the mirage write_restored or edit_restored tool (they protect the file they write), or restore straight into a file that is already protected.',
    };
  }
  if ((s1 === 'clip' && s2 === 'restore') || s1 === 'allow' || (s1 === 'vault' && ['show', 'clear'].includes(s2))) {
    return { allow: false, reason: `mirage: "mirage ${[s1, s2].filter(Boolean).join(' ')}" would show or expose real details. Agents can't run it while protection is on.` };
  }
  if ((s1 === 'protect' && ['off', 'remove'].includes(s2)) || (s1 === 'agent' && s2 === 'remove')) {
    return denyGuard(`"mirage ${s1} ${s2}"`);
  }
  return ALLOW;
}

function isDir(abs: string): boolean {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

/** Check one path a shell command names. */
function shellPath(abs: string, word: string, ctx: Ctx, cmd: string, args: string[]): Decision {
  if (inHome(ctx, abs)) return denyHome(word);
  if (isGuarded(ctx, abs)) {
    const readOnly = READ_ONLY.has(cmd) || (cmd === 'sed' && !args.some((a) => /^(-[A-Za-z]*i|--in-place)/.test(a)));
    if (!readOnly) return denyGuard(word);
  }
  const rel = relOf(ctx, abs);
  if (rel === undefined) return ALLOW;
  if (rel !== '' && isProt(rel, ctx.list)) return deny(word);
  const nameOnly = NAME_ONLY.has(cmd) || (cmd === 'git' && GIT_NAME_ONLY.has(args.find((a) => !a.startsWith('-')) ?? ''));
  // A folder holding protected files: fine to list, not to copy, archive or read as a whole.
  // The project root itself is only refused for bulk copies, since build tools take "." all the time.
  if (!nameOnly && (rel !== '' || BULK.has(cmd)) && isDir(abs) && folderHasProtected(ctx.root, rel, ctx.list)) return denyFolder(rel);
  return ALLOW;
}

/** The command a simple command really runs, past assignments and wrappers like sudo. */
function commandOf(seg: string[]): { cmd: string; args: string[] } {
  let i = 0;
  while (i < seg.length && (ASSIGN.test(seg[i]) || WRAPPERS.has(cmdName(seg[i])))) {
    i++;
    while (i < seg.length && seg[i].startsWith('-')) i++; // options of the wrapper
  }
  return { cmd: cmdName(seg[i]), args: seg.slice(i + 1) };
}

function shellDecision(command: string, ctx: Ctx, cwd: string): Decision {
  const words = shellWords(command);
  const segs: string[][] = [[]];
  for (const w of words) {
    if (['|', '&', ';', '(', ')'].includes(w)) segs.push([]);
    else segs[segs.length - 1].push(w);
  }
  // Every folder the command may be in when a word runs: where it started, and every `cd` it makes.
  // Checking each word against all of them is stricter than the shell, never looser.
  const bases = [cwd];
  for (const seg of segs) {
    const { cmd, args } = commandOf(seg);
    if (cmd !== 'cd' && cmd !== 'pushd') continue;
    const target = args.find((a) => !a.startsWith('-'));
    if (target === undefined) bases.push(homedir());
    else if (/[$`*?[{]/.test(target) || target === '-' || /^~[^/]/.test(target)) {
      return { allow: false, reason: `mirage: can't tell which folder "cd ${target}" goes to, so the rest of the command can't be checked. Use a plain path.` };
    } else bases.push(absPath(bases[bases.length - 1], target));
  }

  for (const seg of segs) {
    if (seg.length === 0) continue;
    const { cmd, args } = commandOf(seg);
    const margs = mirageArgs(seg);
    if (margs) {
      const d = mirageDecision(margs, seg, ctx, bases);
      if (!d.allow) return d;
    }
    // Redirect targets: writing into mirage's settings or folder.
    for (let k = 0; k < seg.length - 1; k++) {
      if (seg[k] !== '>' && seg[k] !== '>>') continue;
      for (const b of bases) {
        const abs = absPath(b, seg[k + 1]);
        if (isGuarded(ctx, abs)) return denyGuard(seg[k + 1]);
        if (inHome(ctx, abs)) return denyHome(seg[k + 1]);
      }
    }
    // Candidate paths: every word, the part after "=" in --opt=value, after ":" in HEAD:path, braces expanded.
    const candidates = new Set<string>();
    for (const w of pathWords(seg)) {
      if (!w || '|&;()<>'.includes(w)) continue;
      const eq = w.indexOf('=');
      if (eq > 0 && PATTERN_OPTS.has(w.slice(0, eq))) continue; // --exclude-dir=data is a pattern, not a path
      const forms = [w];
      if (eq > 0 && eq < w.length - 1) forms.push(w.slice(eq + 1));
      const colon = w.indexOf(':');
      if (colon > 0 && colon < w.length - 1 && !w.includes('://')) forms.push(w.slice(colon + 1));
      for (const f of forms) for (const e of expandBraces(f)) candidates.add(e);
    }
    for (const w of candidates) {
      for (const [n, b] of bases.entries()) {
        const abs = absPath(b, w);
        // In a folder the command cd's into, only words naming something there count ("cd data && ls" is fine).
        if (n > 0 && !GLOB_CHARS.test(w) && !existsSync(abs)) continue;
        if (GLOB_CHARS.test(w)) {
          const hits = expandGlob(abs, !!ctx.list.ignoreCase);
          if (hits === undefined) return { allow: false, reason: `mirage: ${w} matches too many files to check. Use a narrower path.` };
          for (const h of hits) {
            const d = shellPath(real(h), w, ctx, cmd, args);
            if (!d.allow) return d;
          }
          continue;
        }
        const d = shellPath(abs, w, ctx, cmd, args);
        if (!d.allow) return d;
      }
    }
  }

  // Recursive searches, and file lists piped into xargs or a read loop, over folders holding protected files.
  const feedsReader = words.some((w, k) => ['xargs', 'parallel'].includes(cmdName(w)) || (w === 'read' && words.slice(0, k).includes('while')));
  for (const seg of segs) {
    const { cmd, args } = commandOf(seg);
    const lister = feedsReader && (['find', 'fd', 'fdfind', 'ls', 'tree'].includes(cmd) || (cmd === 'git' && args[0] === 'ls-files'));
    const recursive =
      ['rg', 'ag', 'ack'].includes(cmd) ||
      (['grep', 'egrep', 'fgrep'].includes(cmd) && args.some((a) => /^-[A-Za-z]*[rR]/.test(a) || a === '--recursive' || a === '--dereference-recursive')) ||
      (cmd === 'git' && args[0] === 'grep') ||
      (cmd === 'find' && args.some((a) => ['-exec', '-execdir', '-ok', '-okdir'].includes(a)));
    if (!recursive && !lister) continue;
    const plain: string[] = [];
    for (let k = 0; k < args.length; k++) {
      if (PATTERN_OPTS.has(args[k])) k++;
      else if (!args[k].startsWith('-') && !'<>'.includes(args[k])) plain.push(args[k]);
    }
    // grep's first plain argument is the pattern; find's paths come before the first expression.
    let dirs: string[];
    if (cmd === 'find') {
      const firstExpr = args.findIndex((a) => a.startsWith('-') || a === '(' || a === '!');
      dirs = firstExpr < 0 ? args : args.slice(0, firstExpr);
    } else if (lister) dirs = cmd === 'git' ? plain.slice(1) : plain;
    else if (SEARCH_CMDS.has(cmd)) dirs = cmd === 'git' ? plain.slice(2) : plain.slice(1);
    else dirs = plain;
    dirs = dirs.filter((p) => !GLOB_CHARS.test(p));
    if (dirs.length === 0) dirs = ['.'];
    for (const d of dirs) {
      for (const b of bases) {
        const rel = relOf(ctx, absPath(b, d));
        if (rel === undefined) continue;
        if (isDir(join(ctx.root, rel)) && folderHasProtected(ctx.root, rel, ctx.list)) return denyFolder(rel);
      }
    }
  }
  return ALLOW;
}

/** Paths named in an apply_patch body ("*** Update File: path" and friends). */
function patchPaths(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm)) out.push((m[1] ?? m[2]).trim());
  return out;
}

const FILE_KEYS = ['file_path', 'path', 'notebook_path', 'filePath', 'file'];
const LIST_TOOLS = new Set(['glob', 'ls', 'find', 'list', 'listdir', 'list_directory']);
const READ_TOOLS = new Set(['read', 'read_file', 'view', 'view_file', 'cat', 'grep', 'search']);

/** Check one path a non-shell tool names. */
function toolPath(ctx: Ctx, cwd: string, p: string, reads: boolean): Decision {
  const abs = absPath(cwd, p);
  if (inHome(ctx, abs)) return denyHome(p);
  if (!reads && isGuarded(ctx, abs)) return denyGuard(p);
  const rel = relOf(ctx, abs);
  if (rel !== undefined && rel !== '' && isProt(rel, ctx.list)) return deny(p);
  return ALLOW;
}

/** A .mirage.json that couldn't be read; `root` is the folder holding it. */
export class ProtectConfigError extends Error {
  constructor(
    message: string,
    readonly root: string,
  ) {
    super(message);
  }
}

/**
 * Every folder at or above `cwd` holding a .mirage.json, nearest first, with its protect list.
 * All of them apply. Stopping at the nearest one would let an agent escape its project's list
 * by making a folder with its own .git or .mirage.json and working from there.
 */
export function protectScopes(cwd: string): { root: string; list: ProtectList }[] {
  const out: { root: string; list: ProtectList }[] = [];
  for (let dir = real(resolve(cwd)); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.mirage.json'))) {
      try {
        out.push({ root: dir, list: readProtectList(dir) });
      } catch (e) {
        throw new ProtectConfigError((e as Error).message, dir);
      }
    }
    if (dirname(dir) === dir) return out;
  }
}

/**
 * Should this tool call be allowed? Checks the protect list of every .mirage.json at or above the
 * call's folder, or only `root`'s when one is given.
 */
export function decide(call: ToolCall, root?: string, list?: ProtectList): Decision {
  if (root !== undefined) return decideIn(call, root, list ?? readProtectList(root));
  for (const scope of protectScopes(call.cwd)) {
    const d = decideIn(call, scope.root, scope.list);
    if (!d.allow) return d;
  }
  return ALLOW;
}

function decideIn(call: ToolCall, root: string, list: ProtectList): Decision {
  if (list.globs.length === 0 && list.written.length === 0) return ALLOW;
  const tool = call.tool;
  const lower = tool.toLowerCase();
  if (lower.startsWith('mcp__mirage__')) return ALLOW;
  const input = call.input ?? {};
  const cwd = call.cwd;
  const ctx = makeCtx(root, list);

  if (lower === 'bash' || lower === 'shell' || lower === 'exec_command' || lower === 'local_shell') {
    const command = typeof input.command === 'string' ? input.command : Array.isArray(input.command) ? (input.command as string[]).join(' ') : '';
    return shellDecision(command, ctx, cwd);
  }
  if (lower === 'apply_patch') {
    const body = typeof input.command === 'string' ? input.command : typeof input.patch === 'string' ? input.patch : typeof input.input === 'string' ? input.input : '';
    for (const p of patchPaths(body)) {
      const d = toolPath(ctx, cwd, p, false);
      if (!d.allow) return d;
    }
    return ALLOW;
  }
  if (lower === 'grep' || lower === 'search') {
    const target = typeof input.path === 'string' && input.path ? input.path : '.';
    const d = toolPath(ctx, cwd, target, true);
    if (!d.allow) return d;
    const abs = absPath(cwd, target);
    const rel = relOf(ctx, abs);
    if (rel !== undefined && isDir(abs) && folderHasProtected(ctx.root, rel, ctx.list)) return denyFolder(rel);
    return ALLOW;
  }
  if (LIST_TOOLS.has(lower)) return ALLOW; // File names only, never contents.
  // Read, Edit, Write, NotebookEdit, MultiEdit and any other tool: check every path-like argument.
  const values: string[] = [];
  for (const k of FILE_KEYS) if (typeof input[k] === 'string') values.push(input[k] as string);
  if (values.length === 0) {
    for (const v of Object.values(input)) if (typeof v === 'string' && v.length < 4096 && !v.includes('\n')) values.push(v);
  }
  for (const v of values) {
    const d = toolPath(ctx, cwd, v, READ_TOOLS.has(lower));
    if (!d.allow) return d;
  }
  return ALLOW;
}

/** Turn an agent's hook payload into a ToolCall. */
export function parsePayload(agent: AgentName, payload: unknown): ToolCall {
  const p = (payload ?? {}) as Record<string, unknown>;
  const cwd = typeof p.cwd === 'string' && isAbsolute(p.cwd) ? p.cwd : process.cwd();
  if (agent === 'pi') {
    return { tool: String(p.toolName ?? p.tool_name ?? ''), input: (p.input ?? p.tool_input ?? {}) as Record<string, unknown>, cwd };
  }
  return { tool: String(p.tool_name ?? ''), input: (p.tool_input ?? {}) as Record<string, unknown>, cwd };
}

/** What a hook prints and its exit code, in the agent's own format. */
export function hookResponse(agent: AgentName, d: Decision): { stdout: string; stderr: string; code: number } {
  if (d.allow) return { stdout: '', stderr: '', code: 0 };
  if (agent === 'pi') return { stdout: '', stderr: d.reason, code: 2 };
  return {
    stdout: JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason },
    }),
    stderr: '',
    code: 0,
  };
}

/** `mirage hook <agent>`: read the payload on stdin, answer in the agent's format. Fails open on bad input. */
export async function runHook(agent: AgentName, stdin: string): Promise<{ stdout: string; stderr: string; code: number }> {
  let call: ToolCall;
  try {
    const payload = JSON.parse(stdin) as Record<string, unknown>;
    // `mirage protect status` sends this to prove the installed hook runs and can block.
    if (payload && payload.mirage_selftest === true) return hookResponse(agent, { allow: false, reason: 'mirage: self-test' });
    call = parsePayload(agent, payload);
  } catch (e) {
    return { stdout: '', stderr: `mirage hook: could not read the tool call (${(e as Error).message})`, code: 1 };
  }
  try {
    return hookResponse(agent, decide(call));
  } catch (e) {
    if (e instanceof ProtectConfigError) {
      // Fail closed: a broken .mirage.json must not quietly switch protection off. The file itself stays editable.
      if (call.tool.toLowerCase().startsWith('mcp__mirage__') || editsMirageJson(call, e.root)) return hookResponse(agent, ALLOW);
      return hookResponse(agent, {
        allow: false,
        reason: `mirage: ${e.message}. Protected files can't be checked until it's fixed, so this tool call is blocked. Fix .mirage.json first (it can still be read and edited).`,
      });
    }
    return hookResponse(agent, { allow: false, reason: `mirage: the protection check failed (${(e as Error).message}), so this tool call is blocked.` });
  }
}

/** A non-shell tool call whose only file is the project's .mirage.json. */
function editsMirageJson(call: ToolCall, root: string): boolean {
  const fold = ignoresCase(root) ? (x: string) => x.toLowerCase() : (x: string) => x;
  const target = fold(real(join(root, '.mirage.json')));
  const values = FILE_KEYS.map((k) => call.input?.[k]).filter((v): v is string => typeof v === 'string');
  return values.length > 0 && values.every((v) => fold(absPath(call.cwd, v)) === target);
}
