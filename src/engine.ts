import { emptyConfig, mergeConfigs } from './config.js';
import { FakeFactory } from './fakes.js';
import { COMMON_WORDS, DEFAULT_ALLOW, detectEntities, escapeRe, TITLES } from './nlp.js';
import { detectPatterns } from './patterns.js';
import type { Detection, EntityType, MirageConfig, Replacement, ReplaceResult, VaultEntry } from './types.js';
import { CASE_SENSITIVE_TYPES, Vault } from './vault.js';

export interface MirageOptions {
  /** A Vault instance, or the name of a vault to load from disk. Default: a fresh in-memory vault. */
  vault?: Vault | string;
  /** Detection settings. Default: no custom terms, nothing allowed, nothing disabled. */
  config?: Partial<MirageConfig>;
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

export class Mirage {
  readonly vault: Vault;
  readonly config: MirageConfig;
  private currentText = '';
  private readonly fakes: FakeFactory;

  constructor(options: MirageOptions = {}) {
    this.vault =
      options.vault instanceof Vault ? options.vault : options.vault ? Vault.load(options.vault) : new Vault('default');
    this.config = mergeConfigs(emptyConfig(), options.config ?? {});
    this.fakes = new FakeFactory(
      (c) => this.vault.isUsed(c) || this.currentText.toLowerCase().includes(c.toLowerCase()),
    );
  }

  private get allowSet(): Set<string> {
    return new Set(this.config.allow.map((a) => a.toLowerCase()));
  }

  /** Find sensitive values in the text. Changes nothing. */
  detect(text: string): Detection[] {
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

    for (const m of detectPatterns(text, disabled)) raw.push({ type: m.type, value: m.value, source: 'pattern' });

    if (NLP_TYPES.some((t) => !disabled.has(t))) {
      for (const m of detectEntities(text, allow)) {
        if (!disabled.has(m.type)) raw.push({ type: m.type, value: m.value, source: 'nlp' });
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
      if (this.vault.entries.some((e) => e.fake.toLowerCase() === key)) continue;
      seen.add(key);
      out.push(d);
    }
    return out;
  }

  /** Locate every detection in the text, for highlighting. */
  scan(text: string): { detections: Detection[]; spans: Span[] } {
    const detections = this.detect(text);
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

  /** Swap real details for fakes, remembering the mapping in the vault. */
  redact(text: string): ReplaceResult {
    this.currentText = text;
    try {
      // Register normal casing before ALL-CAPS forms, so "OLIVER" reuses Oliver's fake.
      const detections = this.detect(text).sort((a, b) => Number(isAllCaps(a.value)) - Number(isAllCaps(b.value)));
      for (const d of detections) this.register(d);
    } finally {
      this.currentText = '';
    }
    const rules: Rule[] = this.vault.entries
      .filter((e) => e.direction === 'both')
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
    return this.toResult(replaceAllOnce(text, rules));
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
    const caseSensitive = d.source === 'custom' ? false : isCaseSensitive(d.type);
    if (this.vault.findOriginal(d.value)) return;
    this.vault.add({ type: d.type, original: d.value, fake: this.fakes.fake(d.type, d.value), caseSensitive });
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

function isAllCaps(value: string): boolean {
  return /\p{Lu}/u.test(value) && value === value.toUpperCase();
}

function isCaseSensitive(type: EntityType): boolean {
  return CASE_SENSITIVE_TYPES.has(type);
}
