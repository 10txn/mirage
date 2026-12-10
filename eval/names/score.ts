/**
 * Score name, place and organisation detection against a hand-labelled set of realistic
 * messages (eval/names/messages.jsonl). See docs/specs/mir-8-ner-model/02-spec.html, Definitions.
 *
 *   npm run eval:names               rules only, plus rules + model when it's installed
 *   npm run eval:names -- --verbose  also list every miss and false positive
 *   npm run eval:names -- --json     machine-readable
 *
 * Labelling rules: label anything mirage should hide. Leave out public things it deliberately
 * allows (big brands, countries, London, products). OTHER marks structured details (phones,
 * dates, addresses) so a hit on them isn't a false positive. Everything is fictional.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Mirage } from '../../src/engine.js';
import { modelStatus } from '../../src/model.js';

export type GoldType = 'PERSON' | 'PLACE' | 'ORG' | 'OTHER';
export const SCORED = ['PERSON', 'PLACE', 'ORG'] as const;

export interface Message {
  id: number;
  text: string;
  entities: Array<[GoldType, string]>;
}

export interface PredSpan {
  type: string;
  start: number;
  end: number;
}

export type Detector = (text: string) => PredSpan[] | Promise<PredSpan[]>;

interface GoldSpan {
  type: GoldType;
  value: string;
  start: number;
  end: number;
}

type Outcome = 'hidden' | 'partial' | 'missed';

export interface TypeScore {
  total: number;
  hidden: number;
  partial: number;
  missed: number;
}

export interface Result {
  byType: Record<(typeof SCORED)[number] | 'all', TypeScore>;
  falsePositives: number;
  cleanMessages: number;
  cleanMessagesTouched: number;
  msPerMessage: number;
  misses: Array<{ id: number; type: GoldType; value: string; outcome: Outcome }>;
  fps: Array<{ id: number; type: string; value: string }>;
}

export function loadMessages(file = fileURLToPath(new URL('./messages.jsonl', import.meta.url))): Message[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Message);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every whole-word, case-sensitive occurrence of each label. Throws on a label that isn't in the text. */
export function goldSpans(m: Message): GoldSpan[] {
  const out: GoldSpan[] = [];
  for (const [type, value] of m.entities) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(value)}(?![\\p{L}\\p{N}_])`, 'gu');
    const hits = [...m.text.matchAll(re)];
    if (hits.length === 0) throw new Error(`Message ${m.id}: label "${value}" is not in the text`);
    for (const h of hits) out.push({ type, value, start: h.index ?? 0, end: (h.index ?? 0) + value.length });
  }
  // A longer label wins over one inside it ("Will Hargreaves" over "Will").
  return out.filter((g) => !out.some((o) => o !== g && o.start <= g.start && o.end >= g.end && o.end - o.start > g.end - g.start));
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

/** Fully hidden: every letter or digit of the label is inside some predicted span. */
function outcome(g: GoldSpan, preds: PredSpan[], text: string): Outcome {
  let letters = 0;
  let covered = 0;
  for (let i = g.start; i < g.end; i++) {
    if (!/[\p{L}\p{N}]/u.test(text[i])) continue;
    letters++;
    if (preds.some((p) => p.start <= i && i < p.end)) covered++;
  }
  if (covered === letters) return 'hidden';
  return covered > 0 ? 'partial' : 'missed';
}

export async function score(detect: Detector, messages = loadMessages()): Promise<Result> {
  const zero = (): TypeScore => ({ total: 0, hidden: 0, partial: 0, missed: 0 });
  const byType: Result['byType'] = { PERSON: zero(), PLACE: zero(), ORG: zero(), all: zero() };
  const misses: Result['misses'] = [];
  const fps: Result['fps'] = [];
  let cleanMessages = 0;
  let cleanMessagesTouched = 0;
  let ms = 0;

  for (const m of messages) {
    const gold = goldSpans(m);
    const t0 = performance.now();
    const preds = await detect(m.text);
    ms += performance.now() - t0;

    for (const g of gold) {
      if (g.type === 'OTHER') continue;
      const o = outcome(g, preds, m.text);
      for (const s of [byType[g.type], byType.all]) {
        s.total++;
        s[o]++;
      }
      if (o !== 'hidden') misses.push({ id: m.id, type: g.type, value: g.value, outcome: o });
    }
    for (const p of preds) {
      if (!gold.some((g) => overlaps(g, p))) fps.push({ id: m.id, type: p.type, value: m.text.slice(p.start, p.end) });
    }
    if (m.entities.length === 0) {
      cleanMessages++;
      if (preds.length > 0) cleanMessagesTouched++;
    }
  }
  return { byType, falsePositives: fps.length, cleanMessages, cleanMessagesTouched, msPerMessage: ms / messages.length, misses, fps };
}

/** Rules only: a fresh engine with an in-memory vault and default config. */
export const rulesDetector: Detector = (text) => new Mirage({ model: false }).scan(text).spans;

/** Rules + the installed model. Throws if the model is installed but doesn't run. */
export const modelDetector: Detector = async (text) => {
  const r = await new Mirage({ model: true }).scanAsync(text);
  if (!r.model.used) throw new Error(`the model did not run: ${r.model.error ?? 'not installed'}`);
  return r.spans;
};

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '-');

export function report(name: string, r: Result, verbose = false): string {
  const lines = [`== ${name} (${r.msPerMessage.toFixed(1)} ms/message)`, 'type     total  hidden  partly  missed'];
  for (const [t, s] of Object.entries(r.byType)) {
    lines.push(`${t.padEnd(8)} ${String(s.total).padStart(5)}  ${pct(s.hidden, s.total).padStart(6)}  ${pct(s.partial, s.total).padStart(6)}  ${pct(s.missed, s.total).padStart(6)}`);
  }
  lines.push(`false positives: ${r.falsePositives}   clean messages touched: ${r.cleanMessagesTouched} of ${r.cleanMessages}`);
  if (verbose) {
    lines.push('missed or partly hidden:', ...r.misses.map((m) => `  #${m.id} ${m.type} "${m.value}" (${m.outcome})`));
    lines.push('false positives:', ...r.fps.map((f) => `  #${f.id} ${f.type} "${f.value}"`));
  }
  return lines.join('\n');
}

async function main() {
  const verbose = process.argv.includes('--verbose');
  const json = process.argv.includes('--json');
  const results: Record<string, Result> = { rules: await score(rulesDetector) };
  const status = modelStatus();
  if (status.state === 'installed') results['rules + model'] = await score(modelDetector);
  if (json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  console.log(Object.entries(results).map(([n, r]) => report(n, r, verbose)).join('\n\n'));
  if (status.state === 'missing') console.log('\n(name model not installed: run "mirage setup" to score it too)');
  if (status.state === 'broken') console.log(`\n(name model is broken: ${status.reason})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
