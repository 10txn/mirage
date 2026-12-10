import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mirageHome } from './files.js';
import type { EntityType } from './types.js';

/** The model and runtime `mirage setup` installs. Changing any of this needs sign-off (see the MIR-8 spec). */
export const MODEL_PIN = {
  repo: 'Xenova/bert-base-NER',
  revision: '8e892123e8b7c2c0c2bd1dcb598b7d244c4e53aa',
  baseUrl: 'https://huggingface.co',
  runtimeVersion: '4.3.2',
  files: [
    { path: 'config.json', size: 999, sha256: 'a73a2eccc921bbdea95a94b49a157d3694b5c2abbae7a6f3000e14404a9c31a8' },
    { path: 'tokenizer.json', size: 668923, sha256: '343989712a36cd8b253efeaf8baf6a08b9d2583f78e395e83832e8ee9f8d8ee1' },
    { path: 'tokenizer_config.json', size: 385, sha256: '5be1a180e9badb4811a6c31502d70fb35a085af5457982937419c42d7530bae6' },
    { path: 'onnx/model_quantized.onnx', size: 108952255, sha256: 'caaee70a5518ec7f9e46e5308fcc9263a8c227703a9ce46cf61c69a552349648' },
  ],
};

export type ModelPin = typeof MODEL_PIN;

export const RUNTIME_ENTRY = join('runtime', 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs');

export function installDir(home = mirageHome()): string {
  return join(home, 'model');
}

export function modelFilesDir(dir: string, pin: ModelPin = MODEL_PIN): string {
  return join(dir, 'model', ...pin.repo.split('/'));
}

export interface Manifest {
  repo: string;
  revision: string;
  runtimeVersion: string;
  files: Array<{ path: string; size: number; sha256: string }>;
  installedAt: string;
}

export type ModelStatus =
  | { state: 'installed'; revision: string; bytes: number }
  | { state: 'missing' }
  | { state: 'broken'; reason: string };

/** Cheap check: manifest, pinned file sizes and the runtime entry file. No hashing. */
export function modelStatus(dir = installDir(), pin: ModelPin = MODEL_PIN): ModelStatus {
  if (!existsSync(dir)) return { state: 'missing' };
  const manifestFile = join(dir, 'manifest.json');
  if (!existsSync(manifestFile)) return { state: 'broken', reason: 'manifest.json is missing' };
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Manifest;
  } catch {
    return { state: 'broken', reason: 'manifest.json is unreadable' };
  }
  if (manifest.repo !== pin.repo || manifest.revision !== pin.revision) {
    return { state: 'broken', reason: `installed revision ${String(manifest.revision).slice(0, 7)} is not the pinned one` };
  }
  let bytes = 0;
  for (const f of pin.files) {
    const file = join(modelFilesDir(dir, pin), ...f.path.split('/'));
    if (!existsSync(file)) return { state: 'broken', reason: `${f.path} is missing` };
    const size = statSync(file).size;
    if (size !== f.size) return { state: 'broken', reason: `${f.path} is the wrong size` };
    bytes += size;
  }
  if (!existsSync(join(dir, RUNTIME_ENTRY))) return { state: 'broken', reason: 'the model runtime is missing' };
  return { state: 'installed', revision: pin.revision, bytes };
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

/** One tag from a token-classification model. `index` counts wordpieces from 1 ([CLS] is 0). */
export interface Tag {
  entity: string;
  score: number;
  index: number;
}

/** What the detector needs from a model: wordpieces for a text, and tags for the same text. */
export interface ModelBackend {
  tokenize(text: string): string[];
  tag(text: string): Promise<Tag[]>;
}

export interface ModelSpan {
  type: EntityType;
  start: number;
  end: number;
}

export const WINDOW = 384;
export const OVERLAP = 64;

export const GENERIC_WORDS = new Set([
  'team', 'teams', 'department', 'dept', 'board', 'committee', 'council', 'finance', 'accounts',
  'accounting', 'marketing', 'sales', 'operations', 'ops', 'legal', 'support', 'management',
  'ward', 'me', 'it', 'hr', 'staff',
]);

const LABELS: Record<string, EntityType> = { PER: 'PERSON', LOC: 'PLACE', ORG: 'ORG' };
const ACRONYM_RE = /^[A-Z]{2,5}$/;
const CODE_AFTER_RE = /^(?:\.[\p{L}_$]|\()/u;
const CODE_BEFORE_RE = /[\p{L}\p{N}_$)]\.$/u;
const LEFT_WORD_RE = /[\p{L}\p{N}'’-]/u;
const RIGHT_WORD_RE = /[\p{L}\p{N}]/u;

/** Character offsets of each wordpiece, or null where it can't be placed. */
export function alignPieces(text: string, pieces: string[]): Array<[number, number] | null> {
  const out: Array<[number, number] | null> = [];
  let cur = 0;
  for (const p of pieces) {
    const w = p.startsWith('##') ? p.slice(2) : p;
    if (p === '[UNK]' || !w) {
      out.push(null);
      continue;
    }
    // Pieces come in order, so the next occurrence is the right one. Fall back to ignoring case
    // with a regex, which keeps offsets in the original string ("İ".toLowerCase() is longer).
    let at = text.indexOf(w, cur);
    let len = w.length;
    if (at === -1) {
      const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
      re.lastIndex = cur;
      const m = re.exec(text);
      if (m) {
        at = m.index;
        len = m[0].length;
      }
    }
    if (at === -1) {
      out.push(null);
      continue;
    }
    out.push([at, at + len]);
    cur = at + len;
  }
  return out;
}

/** Spans in one model-sized piece of text, with offsets relative to it. */
async function spansIn(text: string, backend: ModelBackend): Promise<ModelSpan[]> {
  const pos = alignPieces(text, backend.tokenize(text));
  const tags = await backend.tag(text);
  const out: Array<ModelSpan> = [];
  for (const t of [...tags].sort((a, b) => a.index - b.index)) {
    const [bio, label] = t.entity.split('-');
    const type = LABELS[label];
    const r = pos[t.index - 1];
    if (!type || !r) continue;
    let s = r[0];
    let e = r[1];
    while (s > 0 && LEFT_WORD_RE.test(text[s - 1])) s--;
    while (e < text.length && RIGHT_WORD_RE.test(text[e])) e++;
    const prev = out[out.length - 1];
    // Same type and overlapping (pieces of one word): one span. An I- tag one space or hyphen
    // after the span continues it ("Market Harborough"); a newline or a B- tag starts a new one.
    const gap = prev && prev.type === type ? text.slice(prev.end, s) : undefined;
    if (prev && gap !== undefined && (s < prev.end || gap === '' || (bio === 'I' && /^[ -]$/.test(gap)))) prev.end = Math.max(prev.end, e);
    else out.push({ type, start: s, end: e });
  }
  for (const sp of out) {
    while (sp.start < sp.end && !RIGHT_WORD_RE.test(text[sp.start])) sp.start++;
    if (/['’]s$/.test(text.slice(sp.start, sp.end))) sp.end -= 2;
  }
  return out.filter((sp) => sp.end > sp.start);
}

/** Window start/end piece indexes: at most WINDOW pieces, OVERLAP shared, never starting mid-word. */
export function windows(pieces: string[], size = WINDOW, overlap = OVERLAP): Array<[number, number]> {
  if (pieces.length <= size) return [[0, pieces.length]];
  const out: Array<[number, number]> = [];
  let start = 0;
  for (;;) {
    const end = Math.min(start + size, pieces.length);
    out.push([start, end]);
    if (end === pieces.length) break;
    let next = end - overlap;
    while (next > start + 1 && pieces[next].startsWith('##')) next--;
    start = next;
  }
  return out;
}

function mergeSpans(spans: ModelSpan[]): ModelSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: ModelSpan[] = [];
  for (const sp of sorted) {
    const prev = out[out.length - 1];
    if (!prev || sp.start >= prev.end) {
      out.push({ ...sp });
      continue;
    }
    if (prev.type === sp.type) prev.end = Math.max(prev.end, sp.end);
    else if (sp.end - sp.start > prev.end - prev.start) out[out.length - 1] = { ...sp };
  }
  return out;
}

function keep(text: string, sp: ModelSpan): boolean {
  const value = text.slice(sp.start, sp.end);
  if (ACRONYM_RE.test(value)) return false;
  const words = value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length > 0 && words.every((w) => GENERIC_WORDS.has(w))) return false;
  // Part of code, not prose: "UserList.render", "Parser(", "obj.Field".
  if (CODE_AFTER_RE.test(text.slice(sp.end, sp.end + 2)) || CODE_BEFORE_RE.test(text.slice(Math.max(0, sp.start - 2), sp.start))) return false;
  return true;
}

/** Names, places and organisations the model finds, with character offsets into `text`. */
export async function detectWithModel(text: string, backend: ModelBackend): Promise<ModelSpan[]> {
  if (!text.trim()) return [];
  const pieces = backend.tokenize(text);
  const wins = windows(pieces);
  let spans: ModelSpan[];
  if (wins.length === 1) {
    spans = await spansIn(text, backend);
  } else {
    const pos = alignPieces(text, pieces);
    spans = [];
    for (const [a, b] of wins) {
      let i = a;
      while (i < b && !pos[i]) i++;
      let j = b - 1;
      while (j > i && !pos[j]) j--;
      if (i >= b || !pos[i] || !pos[j]) continue;
      // Start at the beginning of the word, end at the end of the window's last word.
      let from = pos[i]![0];
      while (from > 0 && LEFT_WORD_RE.test(text[from - 1])) from--;
      let to = pos[j]![1];
      while (to < text.length && RIGHT_WORD_RE.test(text[to])) to++;
      for (const sp of await spansIn(text.slice(from, to), backend)) {
        spans.push({ type: sp.type, start: sp.start + from, end: sp.end + from });
      }
    }
  }
  return mergeSpans(spans).filter((sp) => keep(text, sp));
}

// ---------------------------------------------------------------------------
// Loading the installed model
// ---------------------------------------------------------------------------

interface Runtime {
  env: Record<string, unknown>;
  pipeline: (task: string, model: string, opts: Record<string, unknown>) => Promise<NerPipeline>;
}

interface NerPipeline {
  (text: string): Promise<Tag[]>;
  tokenizer: { tokenize(text: string): string[] };
}

const loaded = new Map<string, Promise<ModelBackend>>();

/** Load the installed model once per process. Never touches the network. */
export function loadModel(dir = installDir(), pin: ModelPin = MODEL_PIN): Promise<ModelBackend> {
  let p = loaded.get(dir);
  if (!p) {
    p = (async () => {
      const rt = (await import(pathToFileURL(join(dir, RUNTIME_ENTRY)).href)) as Runtime;
      rt.env.allowRemoteModels = false;
      rt.env.allowLocalModels = true;
      rt.env.localModelPath = join(dir, 'model') + sep;
      rt.env.useBrowserCache = false;
      rt.env.useFSCache = false;
      const ner = await rt.pipeline('token-classification', pin.repo, { dtype: 'q8' });
      return { tokenize: (t: string) => ner.tokenizer.tokenize(t), tag: (t: string) => ner(t) };
    })();
    p.catch(() => loaded.delete(dir));
    loaded.set(dir, p);
  }
  return p;
}

/** Runs the model for the engine. `detect` returns null when no model is installed. */
export interface ModelRunner {
  detect(text: string): Promise<ModelSpan[] | null>;
}

/** The installed model, if any. Throws with a short reason when it's broken or fails. */
export function installedModel(dir = installDir()): ModelRunner {
  return {
    async detect(text) {
      const status = modelStatus(dir);
      if (status.state === 'missing') return null;
      if (status.state === 'broken') throw new Error(status.reason);
      let backend: ModelBackend;
      try {
        backend = await loadModel(dir);
      } catch (e) {
        throw new Error(`could not load the model: ${firstLine(e, dir)}`);
      }
      try {
        return await detectWithModel(text, backend);
      } catch (e) {
        throw new Error(`the model failed: ${firstLine(e, dir)}`);
      }
    },
  };
}

/** A short reason: first line, paths shown relative to the install dir. */
function firstLine(e: unknown, dir: string): string {
  const msg = (e instanceof Error ? e.message : String(e)).split('\n')[0];
  return msg.split(dir + sep).join('').split(dir).join('').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** A runner backed by any ModelBackend (used by tests and the evaluation). */
export function runnerFor(backend: ModelBackend): ModelRunner {
  return { detect: (text) => detectWithModel(text, backend) };
}
