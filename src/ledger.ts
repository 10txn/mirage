import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { detectIndent } from './config.js';
import { ensurePrivateDir, mirageHome, tempName, writePrivateFile } from './files.js';
import { projectHash } from './project.js';

/** One edit mirage makes to an agent's file. */
export type Op =
  | { kind: 'json-set'; path: string[]; value: unknown }
  | { kind: 'json-append'; path: string[]; value: unknown }
  | { kind: 'toml-block'; text: string }
  | { kind: 'file'; content: string };

/** A planned change: `owner` (e.g. "agent:claude" or "protect:pi") wants these ops in `file`. */
export interface Change {
  file: string;
  owner: string;
  ops: Op[];
}

interface FileRecord {
  file: string;
  /** mirage created the file (removal deletes it). */
  created: boolean;
  /** Private copy of the file as it was before mirage first touched it. */
  backup?: string;
  /** Folders mirage created for this file, deepest first. */
  createdDirs: string[];
  /** sha256 of the bytes mirage last wrote. */
  writtenSha: string;
  /** False once mirage has had to build on top of someone else's edits: no exact rollback then. */
  exact: boolean;
  owners: Record<string, Op[]>;
}

interface Ledger {
  version: 1;
  files: FileRecord[];
}

export interface Step {
  file: string;
  /** Current content, undefined when the file doesn't exist. */
  before?: string;
  /** New content, undefined to delete the file. */
  after?: string;
  note?: string;
}

export interface Plan {
  key: string;
  steps: Step[];
  /** Files that can't be changed safely; nothing is applied while this is non-empty. */
  problems: string[];
  next: Ledger;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function ledgerDir(): string {
  return join(mirageHome(), 'agents');
}

/** Ledger key for a project root, or "global" for user-level agent files. */
export function ledgerKey(root: string | 'global'): string {
  return root === 'global' ? 'global' : projectHash(root);
}

function ledgerPath(key: string): string {
  return join(ledgerDir(), `${key}.json`);
}

export function loadLedger(key: string): Ledger {
  const file = ledgerPath(key);
  if (!existsSync(file)) return { version: 1, files: [] };
  return JSON.parse(readFileSync(file, 'utf8')) as Ledger;
}

function saveLedger(key: string, ledger: Ledger): void {
  ensurePrivateDir(ledgerDir());
  if (ledger.files.length === 0) rmSync(ledgerPath(key), { force: true });
  else writePrivateFile(ledgerPath(key), JSON.stringify(ledger, null, 2) + '\n');
}

/** Every owner with something installed under this key. */
export function owners(key: string): string[] {
  return [...new Set(loadLedger(key).files.flatMap((f) => Object.keys(f.owners)))].sort();
}

/** Is read blocking installed for any agent in this project? */
export function protectionOn(root: string): boolean {
  return [...owners(ledgerKey(root)), ...owners('global')].some((o) => o.startsWith('protect:'));
}

const fileKind = (file: string, ops: Op[]): 'json' | 'toml' | 'file' =>
  ops.some((o) => o.kind === 'file') ? 'file' : file.endsWith('.toml') ? 'toml' : 'json';

function readMaybe(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function getAt(obj: Record<string, unknown>, path: string[], create: boolean): Record<string, unknown> | undefined {
  let cur: Record<string, unknown> = obj;
  for (const k of path) {
    let next = cur[k];
    if (next === undefined && create) {
      next = {};
      cur[k] = next;
    }
    if (!next || typeof next !== 'object' || Array.isArray(next)) return undefined;
    cur = next as Record<string, unknown>;
  }
  return cur;
}

function applyJson(obj: Record<string, unknown>, op: Op): void {
  if (op.kind !== 'json-set' && op.kind !== 'json-append') return;
  const parent = getAt(obj, op.path.slice(0, -1), true);
  const key = op.path[op.path.length - 1];
  if (!parent) throw new Error(`can't add ${op.path.join('.')}: something else is already there`);
  if (op.kind === 'json-set') parent[key] = op.value;
  else {
    const arr = parent[key] ?? [];
    if (!Array.isArray(arr)) throw new Error(`can't add to ${op.path.join('.')}: it isn't a list`);
    if (!arr.some((x) => deepEqual(x, op.value))) arr.push(op.value);
    parent[key] = arr;
  }
}

/** Undo one JSON op on a file someone may have edited. Leaves anything that no longer matches alone. */
function unapplyJson(obj: Record<string, unknown>, op: Op): void {
  if (op.kind !== 'json-set' && op.kind !== 'json-append') return;
  const parent = getAt(obj, op.path.slice(0, -1), false);
  if (!parent) return;
  const key = op.path[op.path.length - 1];
  if (op.kind === 'json-set') {
    if (deepEqual(parent[key], op.value)) delete parent[key];
  } else if (Array.isArray(parent[key])) {
    const arr = parent[key] as unknown[];
    const i = arr.findIndex((x) => deepEqual(x, op.value));
    if (i >= 0) arr.splice(i, 1);
    if (arr.length === 0) delete parent[key];
  }
  // Drop containers this left empty, innermost first.
  for (let n = op.path.length - 1; n > 0; n--) {
    const p = getAt(obj, op.path.slice(0, n - 1), false);
    const k = op.path[n - 1];
    const v = p?.[k];
    if (p && v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) delete p[k];
    else break;
  }
}

function stringifyLike(obj: unknown, like: string | undefined): string {
  const indent = like ? detectIndent(like) : 2;
  const nl = like === undefined || like.endsWith('\n') ? '\n' : '';
  return JSON.stringify(obj, null, indent) + nl;
}

const BEGIN = (owner: string) => `# mirage:begin ${owner}`;
const END = (owner: string) => `# mirage:end ${owner}`;

function tomlWithout(text: string, owner: string): string {
  const begin = text.indexOf(BEGIN(owner));
  if (begin < 0) return text;
  const endMark = text.indexOf(END(owner), begin);
  if (endMark < 0) return text;
  let end = endMark + END(owner).length;
  if (text[end] === '\n') end++;
  let start = begin;
  // Take back the blank line mirage put in front of the block.
  if (start >= 2 && text[start - 1] === '\n' && text[start - 2] === '\n') start--;
  return text.slice(0, start) + text.slice(end);
}

function tomlWith(text: string, owner: string, ops: Op[]): string {
  const body = ops.filter((o): o is Extract<Op, { kind: 'toml-block' }> => o.kind === 'toml-block').map((o) => o.text.trimEnd()).join('\n');
  // Replace any block this owner already has (say the ledger was lost), never add a second one.
  let base = text;
  for (let prev = ''; prev !== base; ) {
    prev = base;
    base = tomlWithout(base, owner);
  }
  if (base && !base.endsWith('\n')) base += '\n';
  return `${base}${base ? '\n' : ''}${BEGIN(owner)}\n${body}\n${END(owner)}\n`;
}

/** Build a file's content from a base and every owner's ops. */
function render(file: string, base: string | undefined, owners: Record<string, Op[]>): string | undefined {
  const all = Object.values(owners).flat();
  if (all.length === 0) return base;
  const kind = fileKind(file, all);
  if (kind === 'file') return (all.find((o) => o.kind === 'file') as { content: string }).content;
  if (kind === 'toml') {
    let text = base ?? '';
    for (const [owner, ops] of Object.entries(owners)) text = tomlWith(text, owner, ops);
    return text;
  }
  let obj: Record<string, unknown> = {};
  if (base !== undefined && base.trim()) {
    const parsed = JSON.parse(base) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a JSON object');
    obj = parsed as Record<string, unknown>;
  }
  for (const op of all) applyJson(obj, op);
  return stringifyLike(obj, base);
}

/** Remove one owner's ops from the current text of a file someone may have edited. */
function strip(file: string, current: string, ops: Op[], owner: string): string {
  const kind = fileKind(file, ops);
  if (kind === 'toml') return tomlWithout(current, owner);
  if (kind === 'file') return current;
  const obj = JSON.parse(current) as Record<string, unknown>;
  for (const op of ops) unapplyJson(obj, op);
  return stringifyLike(obj, current);
}

function backupDir(): string {
  return join(ledgerDir(), 'backups');
}

/** Plan adding changes. Re-adding an owner replaces its earlier ops in that file. */
export function planAdd(key: string, changes: Change[]): Plan {
  const next: Ledger = structuredClone(loadLedger(key));
  const steps: Step[] = [];
  const problems: string[] = [];
  const byFile = new Map<string, Change[]>();
  for (const c of changes) byFile.set(c.file, [...(byFile.get(c.file) ?? []), c]);
  for (const [file, cs] of byFile) {
    const current = readMaybe(file);
    let rec = next.files.find((f) => f.file === file);
    try {
      if (!rec) {
        if (current !== undefined && cs.some((c) => c.ops.some((o) => o.kind === 'file')) && current !== render(file, undefined, Object.fromEntries(cs.map((c) => [c.owner, c.ops])))) {
          problems.push(`${file} already exists and wasn't made by mirage; move it away first`);
          continue;
        }
        rec = { file, created: current === undefined, createdDirs: [], writtenSha: '', exact: true, owners: {} };
        next.files.push(rec);
      }
      const unchanged = current !== undefined && sha(current) === rec.writtenSha;
      let base: string | undefined;
      if (Object.keys(rec.owners).length === 0) base = current;
      else if (unchanged && rec.exact) base = rec.created ? undefined : readMaybe(rec.backup!);
      else {
        // Someone edited the file since mirage wrote it: build on their version.
        base = current;
        for (const [o, ops] of Object.entries(rec.owners)) if (base !== undefined) base = strip(file, base, ops, o);
        rec.exact = false;
        if (current === undefined) rec.owners = {};
      }
      for (const c of cs) rec.owners[c.owner] = c.ops;
      const after = render(file, base, rec.owners)!;
      if (after !== current) steps.push({ file, before: current, after });
      rec.writtenSha = sha(after);
    } catch (e) {
      problems.push(`${file}: ${(e as Error).message}`);
    }
  }
  return { key, steps, problems, next };
}

/** Plan removing everything owned by owners matching `match`. */
export function planRemove(key: string, match: (owner: string) => boolean): Plan {
  const next: Ledger = structuredClone(loadLedger(key));
  const steps: Step[] = [];
  const problems: string[] = [];
  for (const rec of [...next.files]) {
    const gone = Object.keys(rec.owners).filter(match);
    if (gone.length === 0) continue;
    const current = readMaybe(rec.file);
    const remaining = Object.fromEntries(Object.entries(rec.owners).filter(([o]) => !gone.includes(o)));
    const unchanged = current !== undefined && sha(current) === rec.writtenSha;
    try {
      let after: string | undefined;
      let note: string | undefined;
      if (current === undefined) {
        after = undefined;
      } else if (unchanged && rec.exact) {
        const base = rec.created ? undefined : readFileSync(rec.backup!, 'utf8');
        after = Object.keys(remaining).length ? render(rec.file, base, remaining) : base;
      } else {
        after = current;
        for (const o of gone) after = strip(rec.file, after, rec.owners[o], o);
        const kind = fileKind(rec.file, rec.owners[gone[0]]);
        if (kind === 'json' && after !== current) note = 'edited since mirage changed it: mirage removed only its own entries, and the file was re-formatted';
        if (kind === 'file' && Object.keys(remaining).length === 0) {
          const ours = (rec.owners[gone[0]].find((o) => o.kind === 'file') as { content: string } | undefined)?.content;
          if (current === ours) after = undefined;
          else note = 'edited since mirage created it, so it was left in place';
        }
        if (rec.created && kind === 'json' && after !== undefined && after.trim() && deepEqual(JSON.parse(after), {})) after = undefined;
      }
      if (after !== current) steps.push({ file: rec.file, before: current, after, note });
      else if (note) steps.push({ file: rec.file, before: current, after: current, note });
      rec.owners = remaining;
      if (after !== undefined) rec.writtenSha = sha(after);
      if (Object.keys(remaining).length === 0) next.files = next.files.filter((f) => f !== rec);
    } catch (e) {
      problems.push(`${rec.file}: ${(e as Error).message}. Nothing was changed; fix the file and try again.`);
    }
  }
  return { key, steps, problems, next };
}

/** Plain line diff for showing a plan. */
export function lineDiff(before: string | undefined, after: string | undefined): string {
  const a = before === undefined ? [] : before.replace(/\n$/, '').split('\n');
  const b = after === undefined ? [] : after.replace(/\n$/, '').split('\n');
  if (a.length * b.length > 4_000_000) return `  (${a.length} lines → ${b.length} lines)`;
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(`  ${a[i]}`);
      i++;
      j++;
    } else if (j < b.length && (i >= a.length || lcs[i][j + 1] >= lcs[i + 1][j])) out.push(`+ ${b[j++]}`);
    else out.push(`- ${a[i++]}`);
  }
  // Keep 2 lines of context around changes.
  const keep = out.map((l, k) => out.slice(Math.max(0, k - 2), k + 3).some((x) => !x.startsWith('  ')));
  const shown: string[] = [];
  let skipped = false;
  out.forEach((l, k) => {
    if (keep[k]) {
      shown.push(l);
      skipped = false;
    } else if (!skipped) {
      shown.push('  …');
      skipped = true;
    }
  });
  return shown.join('\n');
}

/** A path as people read it: relative to the working folder when inside it, else with ~ for home. */
export function displayPath(file: string, cwd = process.cwd()): string {
  const rel = relative(cwd, file);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel;
  const home = homedir();
  return file.startsWith(home + sep) ? `~${file.slice(home.length)}` : file;
}

export function describePlan(plan: Plan): string {
  const parts: string[] = [];
  for (const s of plan.steps) {
    const what = s.after === s.before ? 'leave' : s.before === undefined ? 'create' : s.after === undefined ? 'delete' : 'change';
    const settings = /\.(json|toml)$/.test(s.file);
    const lines = s.after ? s.after.replace(/\n$/, '').split('\n').length : 0;
    const size = what === 'create' && !settings ? ` (${lines} lines)` : '';
    parts.push(`${what} ${displayPath(s.file)}${size}${s.note ? ` (${s.note})` : ''}`);
    if (settings && (what === 'create' || what === 'change')) parts.push(lineDiff(s.before, s.after));
  }
  return parts.join('\n');
}

/** Write the planned files and the ledger. */
export function applyPlan(plan: Plan): void {
  if (plan.problems.length) throw new Error(plan.problems.join('\n'));
  ensurePrivateDir(backupDir());
  // Keep the original of every file mirage starts changing, before anything is written.
  for (const rec of plan.next.files) {
    if (rec.created || rec.backup) continue;
    const step = plan.steps.find((s) => s.file === rec.file);
    const original = step ? step.before : readMaybe(rec.file);
    if (original === undefined) continue;
    rec.backup = join(backupDir(), `${sha(rec.file).slice(0, 16)}-${Date.now()}`);
    writePrivateFile(rec.backup, original);
  }
  for (const s of plan.steps) {
    const rec = plan.next.files.find((f) => f.file === s.file);
    if (s.after === s.before) continue;
    if (s.after === undefined) {
      rmSync(s.file, { force: true });
      continue;
    }
    if (rec && s.before === undefined) {
      const dirs: string[] = [];
      for (let d = dirname(s.file); !existsSync(d); d = dirname(d)) dirs.push(d);
      rec.createdDirs = [...new Set([...rec.createdDirs, ...dirs])];
    }
    mkdirSync(dirname(s.file), { recursive: true });
    const tmp = tempName(s.file);
    // Keep the file's permissions: agent configs can hold tokens and be private (0600).
    const mode = existsSync(s.file) ? statSync(s.file).mode & 0o7777 : undefined;
    writeFileSync(tmp, s.after, { mode: mode ?? 0o644, flag: 'wx' });
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, s.file);
  }
  // Clean up after files that are gone for good: their backups and the folders mirage made.
  const old = loadLedger(plan.key);
  for (const rec of old.files) {
    if (plan.next.files.some((f) => f.file === rec.file)) continue;
    if (rec.backup) rmSync(rec.backup, { force: true });
    for (const d of [...rec.createdDirs].sort((x, y) => y.length - x.length)) {
      try {
        if (readdirSync(d).length === 0) rmdirSync(d);
      } catch {
        // Already gone or not empty.
      }
    }
  }
  saveLedger(plan.key, plan.next);
}
