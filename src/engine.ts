import { emptyConfig, mergeConfigs } from './config.js';
import { FakeFactory } from './fakes.js';
import { COMMON_WORDS, DEFAULT_ALLOW, detectEntities, escapeRe, notPartOfName, TITLES } from './nlp.js';
import { installedModel, type ModelRunner, type ModelSpan } from './model.js';
import { detectPatterns, type PatternMatch, splitAddress } from './patterns.js';
import type { Detection, EntityType, MirageConfig, ModelUse, Replacement, ReplaceResult, VaultEntry } from './types.js';
import { CASE_SENSITIVE_TYPES, Vault } from './vault.js';

export interface MirageOptions {
  /** A Vault instance, or the name of a vault to load from disk. Default: a fresh in-memory vault. */
  vault?: Vault | string;
  /** Detection settings. Default: no custom terms, nothing allowed, nothing disabled. */
  config?: Partial<MirageConfig>;
  /**
   * Use the name model in the async methods when it's installed (`mirage setup`).
   * Overrides `config.model`. Default: `config.model`, else true.
   */
  model?: boolean;
  /** The model to run instead of the installed one (for tests). */
  modelRunner?: ModelRunner;
  /**
   * The text is the user's own data (e.g. a file read from disk), never mirage's output. A value
   * that equals an existing fake is then still real and gets its own fake, instead of being left
   * alone as "already redacted". Default false (chat text may contain fakes pasted back).
   */
  sourceIsOriginal?: boolean;
  /**
   * The text came from an AI that was shown mirage's fakes. Every known fake is then left as it is,
   * even when the same value is also the original of another entry (a real "Alice" read from a file
   * after Bob became Alice). Default false.
   */
  keepFakes?: boolean;
}

export interface Span {
  type: EntityType;
  value: string;
  start: number;
  end: number;
}

interface Rule {
  from: string;
  to: string;
  entry: VaultEntry;
  caseSensitive: boolean;
}

const BOUNDARY_START = '(?<![\\p{L}\\p{N}_])';
const BOUNDARY_END = '(?![\\p{L}\\p{N}_])';
const NLP_TYPES: EntityType[] = ['PERSON', 'PLACE', 'ORG'];

/**
 * Replace every rule's `from` with its `to` in one pass. Matches never chain:
 * the output of one replacement is never scanned again.
 */
export function replaceAllOnce(text: string, rules: Rule[]): { text: string; hits: Array<{ rule: Rule; index: number; length: number }> } {
  const expanded: Rule[] = [];
  for (const r of rules) {
    if (!r.from) continue;
    expanded.push(r);
    if (r.caseSensitive) {
      const upFrom = r.from.toUpperCase();
      if (upFrom !== r.from) expanded.push({ ...r, from: upFrom, to: r.to.toUpperCase() });
    }
  }

  const sensitive = new Map<string, Rule>();
  const insensitive = new Map<string, Rule>();
  for (const r of expanded) {
    if (r.caseSensitive) {
      if (!sensitive.has(r.from)) sensitive.set(r.from, r);
    } else {
      const k = r.from.toLowerCase();
      if (!insensitive.has(k)) insensitive.set(k, r);
    }
  }

  const hits: Array<{ rule: Rule; index: number; length: number }> = [];
  const collect = (keys: string[], flags: string, lookup: (m: string) => Rule | undefined) => {
    if (keys.length === 0) return;
    keys.sort((a, b) => b.length - a.length);
    const re = new RegExp(`${BOUNDARY_START}(?:${keys.map(escapeRe).join('|')})${BOUNDARY_END}`, flags);
    for (const m of text.matchAll(re)) {
      const rule = lookup(m[0]);
      if (rule) hits.push({ rule, index: m.index ?? 0, length: m[0].length });
    }
  };
  collect([...sensitive.keys()], 'gu', (m) => sensitive.get(m));
  collect([...insensitive.keys()], 'giu', (m) => insensitive.get(m.toLowerCase()));

  hits.sort((a, b) => a.index - b.index || b.length - a.length);
  const kept: typeof hits = [];
  let out = '';
  let cursor = 0;
  for (const h of hits) {
    if (h.index < cursor) continue; // overlaps an earlier, longer match
    out += text.slice(cursor, h.index) + h.rule.to;
    cursor = h.index + h.length;
    kept.push(h);
  }
  out += text.slice(cursor);
  return { text: out, hits: kept };
}

/** Every whole-word occurrence the replacement will touch: same case rules as replaceAllOnce. */
function occurrences(text: string, d: Detection): Array<[number, number]> {
  const sensitive = d.source !== 'custom' && isCaseSensitive(d.type);
  const forms = sensitive ? [...new Set([d.value, d.value.toUpperCase()])] : [d.value];
  const out: Array<[number, number]> = [];
  for (const f of forms) {
    const re = new RegExp(`${BOUNDARY_START}${escapeRe(f)}${BOUNDARY_END}`, sensitive ? 'gu' : 'giu');
    for (const m of text.matchAll(re)) out.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  }
  return out;
}

/**
 * Drop a detection whose every occurrence sits inside a longer detection, when the model found
 * either of them ("Harborough" inside "Market Harborough"). Never applies to rules-only results.
 */
function dropContained(text: string, detections: Detection[]): Detection[] {
  const occ = new Map(detections.map((d) => [d, occurrences(text, d)]));
  return detections.filter((d) => {
    const mine = occ.get(d)!;
    if (mine.length === 0) return true;
    return !detections.some((l) => {
      if (l === d || l.value.length <= d.value.length) return false;
      if (d.source !== 'model' && l.source !== 'model') return false;
      const theirs = occ.get(l)!;
      return mine.every(([s, e]) => theirs.some(([ls, le]) => ls <= s && e <= le));
    });
  });
}

export class Mirage {
  readonly vault: Vault;
  readonly config: MirageConfig;
  private currentText = '';
  /** People detected in the text being redacted, for building their email addresses. */
  private currentPeople: string[] = [];
  private readonly fakes: FakeFactory;
  private readonly useModel: boolean;
  private readonly modelRunner?: ModelRunner;
  private readonly sourceIsOriginal: boolean;
  private readonly keepFakes: boolean;
  private lastHits: Array<{ rule: Rule; index: number; length: number }> = [];

  constructor(options: MirageOptions = {}) {
    this.vault =
      options.vault instanceof Vault ? options.vault : options.vault ? Vault.load(options.vault) : new Vault('default');
    this.config = mergeConfigs(emptyConfig(), options.config ?? {});
    this.useModel = options.model ?? this.config.model ?? true;
    this.modelRunner = options.modelRunner;
    this.sourceIsOriginal = options.sourceIsOriginal ?? false;
    this.keepFakes = options.keepFakes ?? false;
    this.fakes = new FakeFactory(
      (c) => this.vault.isUsed(c) || this.currentText.toLowerCase().includes(c.toLowerCase()),
    );
  }

  private get allowSet(): Set<string> {
    return new Set(this.config.allow.map((a) => a.toLowerCase()));
  }

  /** Find sensitive values in the text. Changes nothing. Rules only: see detectAsync for the model. */
  detect(text: string): Detection[] {
    return this.detectWith(text, []);
  }

  /** Like detect, plus the name model when it's installed and turned on. */
  async detectAsync(text: string): Promise<{ detections: Detection[]; model: ModelUse }> {
    const { spans, model } = await this.runModel(text);
    return { detections: this.detectWith(text, spans), model };
  }

  /** Like scan, plus the name model when it's installed and turned on. */
  async scanAsync(text: string): Promise<{ detections: Detection[]; spans: Span[]; model: ModelUse }> {
    const { detections, model } = await this.detectAsync(text);
    return { ...this.scanWith(text, detections), model };
  }

  /** Like redact, plus the name model when it's installed and turned on. */
  async redactAsync(text: string): Promise<ReplaceResult & { model: ModelUse }> {
    const { detections, model } = await this.detectAsync(text);
    return { ...this.redactWith(text, detections), model };
  }

  private async runModel(text: string): Promise<{ spans: ModelSpan[]; model: ModelUse }> {
    const disabled = new Set(this.config.disable);
    if (!this.useModel || NLP_TYPES.every((t) => disabled.has(t))) return { spans: [], model: { used: false } };
    try {
      const spans = await (this.modelRunner ?? installedModel()).detect(text);
      if (spans === null) return { spans: [], model: { used: false } };
      return { spans, model: { used: true } };
    } catch (e) {
      return { spans: [], model: { used: false, error: e instanceof Error ? e.message : String(e) } };
    }
  }

  private detectWith(text: string, modelSpans: ModelSpan[]): Detection[] {
    const disabled = new Set(this.config.disable);
    const allow = this.allowSet;
    const raw: Detection[] = [];

    const lower = text.toLowerCase();
    for (const { term, type = 'CUSTOM' } of this.config.customTerms) {
      if (disabled.has(type)) continue;
      const t = term.toLowerCase();
      if (!t) continue;
      const seen = new Set<string>();
      for (let i = lower.indexOf(t); i !== -1; i = lower.indexOf(t, i + t.length)) {
        const value = text.slice(i, i + term.length);
        if (seen.has(value)) continue;
        seen.add(value);
        raw.push({ type, value, source: 'custom' });
      }
    }

    const patterns = detectPatterns(text, disabled, this.config.regions).map(trimStreetLead);
    for (const m of patterns) raw.push({ type: m.type, value: m.value, source: 'pattern' });

    if (NLP_TYPES.some((t) => !disabled.has(t))) {
      // A name or place that only ever appears inside a street address ("Mill" in "Mill Lane")
      // is part of the street, not an entity of its own.
      const addresses = patterns.filter((m) => m.type === 'ADDRESS').map((m) => [m.index, m.index + m.value.length]);
      const outsideAddress = (value: string) => {
        const re = new RegExp(`${BOUNDARY_START}${escapeRe(value)}${BOUNDARY_END}`, 'gu');
        for (const m of text.matchAll(re)) {
          const start = m.index ?? 0;
          if (!addresses.some(([s, e]) => start >= s && start + value.length <= e)) return true;
        }
        return false;
      };
      for (const m of detectEntities(text, allow)) {
        if (disabled.has(m.type)) continue;
        if (addresses.length > 0 && !outsideAddress(m.value)) continue;
        raw.push({ type: m.type, value: m.value, source: 'nlp' });
      }
      // The model comes last, so rules keep their type for anything both find.
      for (const sp of modelSpans) {
        const value = text.slice(sp.start, sp.end);
        if (disabled.has(sp.type)) continue;
        if (addresses.length > 0 && !outsideAddress(value)) continue;
        raw.push({ type: sp.type, value, source: 'model' });
      }
    }

    const out: Detection[] = [];
    const seen = new Set<string>();
    for (const d of raw) {
      const key = d.value.toLowerCase();
      if (seen.has(key)) continue;
      if (allow.has(key)) continue;
      if (d.source !== 'custom' && DEFAULT_ALLOW.has(key)) continue;
      // Already a fake from this vault (text redacted twice): leave it alone.
      if (!this.sourceIsOriginal && this.vault.entries.some((e) => e.fake.toLowerCase() === key)) continue;
      seen.add(key);
      out.push(d);
    }
    return out.some((d) => d.source === 'model') ? dropContained(text, out) : out;
  }

  /** Locate every detection in the text, for highlighting. Rules only: see scanAsync for the model. */
  scan(text: string): { detections: Detection[]; spans: Span[] } {
    return this.scanWith(text, this.detect(text));
  }

  private scanWith(text: string, detections: Detection[]): { detections: Detection[]; spans: Span[] } {
    const rules: Rule[] = detections.map((d) => {
      const entry: VaultEntry = {
        type: d.type,
        original: d.value,
        fake: d.value,
        caseSensitive: d.source === 'custom' ? false : isCaseSensitive(d.type),
        direction: 'both',
      };
      return { from: d.value, to: d.value, entry, caseSensitive: entry.caseSensitive };
    });
    const { hits } = replaceAllOnce(text, rules);
    const spans = hits.map((h) => ({
      type: h.rule.entry.type,
      value: text.slice(h.index, h.index + h.length),
      start: h.index,
      end: h.index + h.length,
    }));
    return { detections, spans };
  }

  /** Swap real details for fakes, remembering the mapping in the vault. Rules only: see redactAsync for the model. */
  redact(text: string): ReplaceResult {
    return this.redactWith(text, this.detect(text));
  }

  private redactWith(text: string, found: Detection[]): ReplaceResult {
    this.currentText = text;
    try {
      // Register normal casing before ALL-CAPS forms, so "OLIVER" reuses Oliver's fake,
      // and emails last, so "priya.patel@…" can be built from Priya Patel's fake name.
      const rank = (d: Detection) => (d.type === 'EMAIL' ? 2 : 0) + Number(isAllCaps(d.value));
      const detections = [...found].sort((a, b) => rank(a) - rank(b));
      this.currentPeople = detections.filter((d) => d.type === 'PERSON').map((d) => d.value);
      for (const d of detections) this.register(d);
    } finally {
      this.currentText = '';
      this.currentPeople = [];
    }
    const fakes = this.keepFakes ? new Set(this.vault.entries.map((e) => e.fake.toLowerCase())) : undefined;
    const rules: Rule[] = this.vault.entries
      .filter((e) => e.direction === 'both' && !fakes?.has(e.original.toLowerCase()))
      .map((e) => ({ from: e.original, to: e.fake, entry: e, caseSensitive: e.caseSensitive }));
    // A restore-only name ("Brown") is still a name straight after a title ("Mr Brown").
    for (const e of this.vault.entries) {
      if (e.type !== 'PERSON' || e.direction !== 'restore') continue;
      for (const title of TITLES) {
        for (const t of [title, `${title}.`]) {
          rules.push({ from: `${t} ${e.original}`, to: `${t} ${e.fake}`, entry: e, caseSensitive: e.caseSensitive });
        }
      }
    }
    const r = replaceAllOnce(text, rules);
    this.lastHits = r.hits;
    return this.toResult(r);
  }

  /**
   * Like redactAsync, plus where each replacement sits in both texts: `[inStart, inEnd, outStart, outEnd]`.
   * Lets callers map a position in the redacted text back to the original.
   */
  async redactMappedAsync(text: string): Promise<ReplaceResult & { model: ModelUse; map: Array<[number, number, number, number]> }> {
    const { detections, model } = await this.detectAsync(text);
    this.lastHits = [];
    const result = this.redactWith(text, detections);
    const kept = [...this.lastHits].sort((a, b) => a.index - b.index);
    const map: Array<[number, number, number, number]> = [];
    let cursor = 0;
    let shift = 0;
    for (const h of kept) {
      if (h.index < cursor) continue; // dropped as an overlap
      const outStart = h.index + shift;
      map.push([h.index, h.index + h.length, outStart, outStart + h.rule.to.length]);
      shift += h.rule.to.length - h.length;
      cursor = h.index + h.length;
    }
    return { ...result, model, map };
  }

  /** Swap fakes back to the real details. */
  restore(text: string): ReplaceResult {
    const rules = this.vault.entries.map((e) => ({ from: e.fake, to: e.original, entry: e, caseSensitive: e.caseSensitive }));
    return this.toResult(replaceAllOnce(text, rules));
  }

  save(): void {
    this.vault.save();
  }

  private toResult(r: ReturnType<typeof replaceAllOnce>): ReplaceResult {
    const replacements: Replacement[] = r.hits.map((h) => ({
      type: h.rule.entry.type,
      original: h.rule.entry.original,
      fake: h.rule.entry.fake,
      index: h.index,
    }));
    return { text: r.text, replacements };
  }

  /** An existing case-sensitive entry this ALL-CAPS value is just the shouty form of. */
  private capsTwin(value: string): VaultEntry | undefined {
    if (!isAllCaps(value)) return undefined;
    return this.vault.entries.find((e) => e.caseSensitive && e.original !== value && e.original.toUpperCase() === value);
  }

  private register(d: Detection): void {
    // The ALL-CAPS variant of an existing rule already covers it.
    if (d.source !== 'custom' && this.capsTwin(d.value)?.direction === 'both') return;
    if (d.type === 'PERSON' && d.source !== 'custom') {
      this.registerPerson(d.value);
      return;
    }
    if (d.type === 'ADDRESS' && d.source !== 'custom') {
      this.registerAddress(d.value);
      return;
    }
    const caseSensitive = d.source === 'custom' ? false : isCaseSensitive(d.type);
    if (this.vault.findOriginal(d.value)) return;
    const local = d.type === 'EMAIL' && d.source !== 'custom' ? this.fakeEmailLocal(d.value) : undefined;
    const fake = local ? this.fakes.emailFor(local) : this.fakes.fake(d.type, d.value);
    this.vault.add({ type: d.type, original: d.value, fake, caseSensitive });
  }

  /**
   * If an email's local part is made from a known person's name ("priya.patel", "ppatel",
   * "patel_p"), the same shape built from their fake name ("verity.uttley", "vuttley").
   */
  private fakeEmailLocal(email: string): string | undefined {
    const local = email.slice(0, email.lastIndexOf('@')).toLowerCase().replace(/\d+$/, '');
    const fakeWord = (word: string) =>
      isInitial(word)
        ? word.replace(/\./g, '') // initials stay as they are in the redacted name
        : this.vault.entries.find((e) => e.type === 'PERSON' && e.original.toLowerCase() === word.toLowerCase())?.fake;

    const people = new Set<string>(this.currentPeople);
    for (const e of this.vault.entries) if (e.type === 'PERSON') people.add(e.original);
    for (const person of people) {
      // First and last word only: "Mary Jane Smith" → mary.smith.
      const words = person.split(/\s+/).filter(Boolean);
      const real = words.length > 1 ? [words[0], words[words.length - 1]] : words;
      const fake = real.map(fakeWord);
      if (real.length === 0 || fake.some((f) => !f)) continue;
      const [rf, rl = ''] = real.map((w) => w.replace(/\./g, '').toLowerCase());
      const [ff, fl = ''] = (fake as string[]).map((w) => w.toLowerCase());
      const shapes: Array<[string[], string[]]> = rl
        ? [
            [[rf, rl], [ff, fl]],
            [[rl, rf], [fl, ff]],
            [[rf[0], rl], [ff[0], fl]],
            [[rl, rf[0]], [fl, ff[0]]],
            [[rf, rl[0]], [ff, fl[0]]],
            [[rf], [ff]],
            [[rl], [fl]],
          ]
        : [[[rf], [ff]]];
      for (const sep of ['.', '_', '-', '']) {
        for (const [r, f] of shapes) if (r.join(sep) === local) return f.join(sep);
      }
    }

    // A name from an earlier message: every piece between separators is a known name word.
    const pieces = local.split(/([._-])/);
    if (pieces.length < 3) return undefined;
    const mapped = pieces.map((p, i) => (i % 2 === 1 ? p : !isInitial(p) ? fakeWord(p)?.toLowerCase() : undefined));
    return mapped.every((p) => p !== undefined) ? mapped.join('') : undefined;
  }

  /**
   * Addresses are mapped street first, so "14 Orchard Close", "Flat 3, 14 Orchard Close"
   * and a later "Orchard Close" on its own all use the same fake street.
   */
  private registerAddress(full: string): void {
    const { flat, number, street } = splitAddress(full);
    // Street, then house on the street, then flat in the house: each fake builds on the one before.
    let original = street;
    let entry =
      this.vault.findOriginal(street) ??
      this.vault.add({ type: 'ADDRESS', original: street, fake: this.fakes.fake('ADDRESS', street) });
    for (const part of [number, flat]) {
      if (!part) continue;
      const parent = entry;
      original = part + original;
      entry =
        this.vault.findOriginal(original) ??
        this.vault.add({ type: 'ADDRESS', original, fake: this.fakes.houseOnStreet(part, parent.fake) });
    }
  }

  /**
   * People are mapped word by word so "John Smith", "John", "Mr Smith" and
   * "John's" all stay consistent.
   */
  private registerPerson(full: string): void {
    const words = full.split(/\s+/).filter(Boolean);
    if (words.length === 1) {
      const existing = this.vault.findOriginal(full);
      if (existing) return;
      const anyEntry = this.vault.findAnyOriginal(full);
      if (anyEntry) {
        // Upgrade a restore-only mapping: the name now appears on its own.
        anyEntry.direction = 'both';
        return;
      }
      this.vault.add({ type: 'PERSON', original: full, fake: this.fakes.firstName() });
      return;
    }

    const fakeWords: string[] = [];
    let needsFullEntry = false;
    words.forEach((word, i) => {
      // Initials ("J.", "F") stay as they are.
      if (word.replace(/\./g, '').length < 2) {
        fakeWords.push(word);
        needsFullEntry = true;
        return;
      }
      const twin = this.capsTwin(word);
      if (twin) {
        fakeWords.push(twin.fake.toUpperCase());
        if (twin.direction !== 'both') needsFullEntry = true;
        return;
      }
      const existing = this.vault.findAnyOriginal(word);
      if (existing) {
        fakeWords.push(existing.fake);
        if (existing.direction !== 'both') needsFullEntry = true;
        return;
      }
      const fake = i === 0 ? this.fakes.firstName() : this.fakes.surname();
      const weak = !/^\p{Lu}/u.test(word) || COMMON_WORDS.has(word.toLowerCase()) || DEFAULT_ALLOW.has(word.toLowerCase());
      this.vault.add({ type: 'PERSON', original: word, fake, direction: weak ? 'restore' : 'both' });
      if (weak) needsFullEntry = true;
      fakeWords.push(fake);
    });

    if (needsFullEntry && !this.vault.findOriginal(full)) {
      this.vault.add({ type: 'PERSON', original: full, fake: fakeWords.join(' ') });
    }
  }
}

/** Drop a sentence-opening verb from a street with no house number: "Visited Mill Lane" → "Mill Lane". */
function trimStreetLead(m: PatternMatch): PatternMatch {
  if (m.type !== 'ADDRESS' || splitAddress(m.value).number) return m;
  const words = m.value.split(/[ \t]+/);
  if (words.length < 3 || !notPartOfName(words[0])) return m;
  const cut = m.value.indexOf(words[1], words[0].length);
  return { ...m, value: m.value.slice(cut), index: m.index + cut };
}

function isInitial(word: string): boolean {
  return word.replace(/\./g, '').length < 2;
}

function isAllCaps(value: string): boolean {
  return /\p{Lu}/u.test(value) && value === value.toUpperCase();
}

function isCaseSensitive(type: EntityType): boolean {
  return CASE_SENSITIVE_TYPES.has(type);
}
