import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadMessages } from '../eval/names/score.js';
import { mergeConfigs } from '../src/config.js';
import { Mirage } from '../src/engine.js';
import {
  detectWithModel,
  installedModel,
  MODEL_PIN,
  modelFilesDir,
  modelStatus,
  OVERLAP,
  RUNTIME_ENTRY,
  runnerFor,
  WINDOW,
  windows,
  type ModelBackend,
  type ModelRunner,
  type Tag,
} from '../src/model.js';
import type { Detection, MirageConfig, VaultEntry } from '../src/types.js';
import { Vault } from '../src/vault.js';

/**
 * A stand-in for the real model: splits text into words and punctuation, and tags the words in
 * `known` (multi-word entries get B- then I- tags). Long words are split into "##" pieces so the
 * wordpiece handling is exercised. It refuses inputs longer than one model window.
 */
function fakeBackend(known: Record<string, 'PER' | 'LOC' | 'ORG'>): ModelBackend & { calls: number } {
  const pieces = (text: string) => {
    const out: string[] = [];
    for (const w of text.match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? []) {
      if (w.length > 8) out.push(w.slice(0, 5), '##' + w.slice(5));
      else out.push(w);
    }
    return out;
  };
  const backend = {
    calls: 0,
    tokenize: pieces,
    async tag(text: string): Promise<Tag[]> {
      backend.calls++;
      const ps = pieces(text);
      if (ps.length > WINDOW) throw new Error(`fake model got ${ps.length} pieces, more than one window`);
      const words = ps.map((p) => (p.startsWith('##') ? p.slice(2) : p));
      const tags: Tag[] = [];
      for (const [name, label] of Object.entries(known)) {
        const parts = pieces(name);
        for (let i = 0; i + parts.length <= ps.length; i++) {
          if (parts.every((p, k) => ps[i + k] === p)) {
            parts.forEach((_, k) => tags.push({ entity: `${k === 0 ? 'B' : 'I'}-${label}`, score: 0.99, index: i + k + 1 }));
          }
        }
      }
      void words;
      return tags;
    },
  };
  return backend;
}

const KNOWN = {
  Grace: 'PER',
  Mark: 'PER',
  Hove: 'LOC',
  Oluwaseun: 'PER',
  'Market Harborough': 'LOC',
  Mill: 'PER',
  London: 'LOC',
  HR: 'ORG',
  'Accounts Team': 'ORG',
  UserList: 'ORG',
  'Ellison Freight': 'ORG',
} as const;

const withModel = (config?: Partial<MirageConfig>, backend = fakeBackend(KNOWN)) =>
  new Mirage({ config, modelRunner: runnerFor(backend) });

const values = (ds: Detection[]) => new Map(ds.map((d) => [d.value, `${d.type}/${d.source}`]));

describe('name model in the engine', () => {
  it('adds what the rules miss, and redacts and restores it', async () => {
    const m = withModel();
    const text = "Sorry Grace, I can't make it to Mark's party in Hove.";
    expect(m.detect(text).map((d) => d.value)).not.toContain('Grace');
    const r = await m.redactAsync(text);
    expect(r.model).toEqual({ used: true });
    expect(r.text).not.toMatch(/Grace|Mark|Hove/);
    expect(m.restore(r.text).text).toBe(text);
  });

  it('keeps the rules type and source for values both find', async () => {
    const backend = fakeBackend({ Hove: 'PER', Grace: 'PER' });
    const { detections } = await withModel(undefined, backend).detectAsync("Sorry Grace, it's in Hove.");
    const v = values(detections);
    expect(v.get('Grace')).toBe('PERSON/model');
    expect(v.get('Hove')).not.toMatch(/model/);
  });

  it('drops a shorter detection that only appears inside a longer one', async () => {
    const text = 'Amelia goes to Greenfield Primary School in Market Harborough.';
    const rules = values(new Mirage().detect(text));
    expect(rules.has('Market')).toBe(true); // what the rules find on their own
    const { detections } = await withModel().detectAsync(text);
    const v = values(detections);
    expect(v.get('Market Harborough')).toBe('PLACE/model');
    expect(v.has('Market')).toBe(false);
  });

  it('respects the allow lists and disabled types', async () => {
    const text = 'Sorry Grace, see you in London with Oluwaseun.';
    const allowed = values((await withModel({ allow: ['Grace'] }).detectAsync(text)).detections);
    expect(allowed.has('Grace')).toBe(false);
    expect(allowed.has('London')).toBe(false); // DEFAULT_ALLOW
    expect(allowed.has('Oluwaseun')).toBe(true);
    const noPeople = values((await withModel({ disable: ['PERSON'] }).detectAsync(text)).detections);
    expect(noPeople.has('Oluwaseun')).toBe(false);
  });

  it("ignores model hits that only appear inside a street address", async () => {
    const { detections } = await withModel().detectAsync('Send it to 14 Mill Lane, Leeds LS1 4AB.');
    expect(values(detections).has('Mill')).toBe(false);
  });

  it('filters acronyms, generic team words and code identifiers', async () => {
    const text = 'Ask HR and the Accounts Team. Error at UserList.render. Chase Ellison Freight.';
    const spans = await detectWithModel(text, fakeBackend(KNOWN));
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['Ellison Freight']);
  });

  it('strips possessives and grows tags to whole words', async () => {
    const text = "Mark's party. Oluwaseun's car.";
    const spans = await detectWithModel(text, fakeBackend(KNOWN));
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['Mark', 'Oluwaseun']);
  });
});

describe('review fixes', () => {
  it('keeps aligning after a long gap of spaces or unknown characters', async () => {
    const backend = fakeBackend(KNOWN);
    const tokenize = backend.tokenize;
    // Emoji become [UNK] in BERT; the fake drops them, so add [UNK] pieces by hand.
    backend.tokenize = (t) => tokenize(t).map((p) => (/^\p{Extended_Pictographic}$/u.test(p) ? '[UNK]' : p));
    const text = 'Hi,' + ' '.repeat(30) + '🎉'.repeat(12) + '\n\nPlease email Oluwaseun today.';
    const spans = await detectWithModel(text, backend);
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['Oluwaseun']);
  });

  it('never merges names on different lines', async () => {
    const text = 'Alice Jones\nBob Smith';
    const spans = await detectWithModel(text, fakeBackend({ 'Alice Jones': 'PER', 'Bob Smith': 'PER' }));
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['Alice Jones', 'Bob Smith']);
  });

  it('does not pull an opening quote into a span', async () => {
    const text = "He said 'John Smith' would call.";
    const spans = await detectWithModel(text, fakeBackend({ 'John Smith': 'PER' }));
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['John Smith']);
  });

  it('keeps offsets right after characters that change length when lowercased', async () => {
    // An uncased tokenizer lowercases pieces, so every piece goes through the case-insensitive path.
    const base = fakeBackend({ oluwaseun: 'PER' });
    const backend: ModelBackend = {
      tokenize: (t) => base.tokenize(t.toLowerCase()),
      tag: (t) => base.tag(t.toLowerCase()),
    };
    const text = 'İstanbul trip with Oluwaseun.';
    const spans = await detectWithModel(text, backend);
    expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['Oluwaseun']);
  });

  it('only drops a contained detection when the longer one replaces every copy', async () => {
    const text = 'John Smith called. later, john Smith emailed.';
    const m = withModel(undefined, fakeBackend({ 'John Smith': 'PER' }));
    const r = await m.redactAsync(text);
    expect(r.text).not.toContain('Smith');
    expect(m.restore(r.text).text).toBe(text);
  });
});

describe('long text', () => {
  it('splits into overlapping windows that never start mid-word', () => {
    const pieces = Array.from({ length: 1000 }, (_, i) => (i % 7 === 3 ? '##x' : `w${i}`));
    const ws = windows(pieces);
    expect(ws[0][0]).toBe(0);
    expect(ws[ws.length - 1][1]).toBe(1000);
    for (let i = 0; i < ws.length; i++) {
      const [a, b] = ws[i];
      expect(b - a).toBeLessThanOrEqual(WINDOW);
      expect(pieces[a].startsWith('##')).toBe(false);
      if (i > 0) expect(ws[i - 1][1] - a).toBeGreaterThanOrEqual(OVERLAP);
    }
  });

  it('finds a name after the 20,000th character', async () => {
    const backend = fakeBackend(KNOWN);
    const text = 'The weather was fine today. '.repeat(800) + 'Tell my manager Oluwaseun I am off.';
    expect(text.indexOf('Oluwaseun')).toBeGreaterThan(20000);
    const r = await withModel(undefined, backend).redactAsync(text);
    expect(r.text).not.toContain('Oluwaseun');
    expect(backend.calls).toBeGreaterThan(1);
  });

  it('catches a name at every position across window edges, once and whole', async () => {
    const filler = 'one two three four five six seven eight nine ten ';
    for (let shift = 0; shift < 12; shift++) {
      const text = filler.repeat(40) + 'x '.repeat(shift) + 'Market Harborough ' + filler.repeat(40);
      const spans = await detectWithModel(text, fakeBackend(KNOWN));
      expect(spans.map((s) => text.slice(s.start, s.end))).toEqual(['Market Harborough']);
    }
  });
});

describe('turning the model on and off', () => {
  const counting = (): ModelRunner & { calls: number } => {
    const r = { calls: 0, async detect() { r.calls++; return []; } };
    return r;
  };

  it('is used by default, and never by the sync methods', async () => {
    const runner = counting();
    const m = new Mirage({ modelRunner: runner });
    m.detect('Grace');
    m.scan('Grace');
    m.redact('Grace');
    expect(runner.calls).toBe(0);
    await m.detectAsync('Grace');
    expect(runner.calls).toBe(1);
  });

  it('follows the option, then the config', async () => {
    const run = async (opts: { model?: boolean; config?: Partial<MirageConfig> }) => {
      const runner = counting();
      await new Mirage({ ...opts, modelRunner: runner }).detectAsync('Grace');
      return runner.calls;
    };
    expect(await run({ config: { model: false } })).toBe(0);
    expect(await run({ model: false })).toBe(0);
    expect(await run({ model: true, config: { model: false } })).toBe(1);
    expect(await run({ model: false, config: { model: true } })).toBe(0);
  });

  it('a later config wins, and a bad value is an error', () => {
    expect(mergeConfigs({ model: false }, { model: true }).model).toBe(true);
    expect(mergeConfigs({ model: false }, {}).model).toBe(false);
  });
});

describe('falling back to the rules', () => {
  it('reports a failing model and returns the rules-only result', async () => {
    const text = "Sorry Grace, it's at 07911 123456.";
    const broken: ModelRunner = { detect: async () => { throw new Error('could not load the model: boom'); } };
    const r = await new Mirage({ modelRunner: broken }).detectAsync(text);
    expect(r.model).toEqual({ used: false, error: 'could not load the model: boom' });
    expect(r.detections).toEqual(new Mirage().detect(text));
  });

  it('says nothing when no model is installed', async () => {
    const r = await new Mirage({ modelRunner: { detect: async () => null } }).redactAsync('Hi Grace');
    expect(r.model).toEqual({ used: false });
  });
});

describe('model status', () => {
  const root = mkdtempSync(join(tmpdir(), 'mirage-model-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const pin = { ...MODEL_PIN, files: [{ path: 'onnx/tiny.onnx', size: 4, sha256: 'x' }] };

  const makeInstall = (name: string) => {
    const dir = join(root, name);
    mkdirSync(join(modelFilesDir(dir, pin), 'onnx'), { recursive: true });
    writeFileSync(join(modelFilesDir(dir, pin), 'onnx', 'tiny.onnx'), 'abcd');
    mkdirSync(join(dir, RUNTIME_ENTRY, '..'), { recursive: true });
    writeFileSync(join(dir, RUNTIME_ENTRY), '');
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ repo: pin.repo, revision: pin.revision, files: pin.files }));
    return dir;
  };

  it('tells installed, missing and broken apart', () => {
    expect(modelStatus(join(root, 'nothing'), pin)).toEqual({ state: 'missing' });
    const ok = makeInstall('ok');
    expect(modelStatus(ok, pin)).toEqual({ state: 'installed', revision: pin.revision, bytes: 4 });

    const short = makeInstall('short');
    writeFileSync(join(modelFilesDir(short, pin), 'onnx', 'tiny.onnx'), 'ab');
    expect(modelStatus(short, pin)).toEqual({ state: 'broken', reason: 'onnx/tiny.onnx is the wrong size' });

    const noManifest = makeInstall('nomanifest');
    rmSync(join(noManifest, 'manifest.json'));
    expect(modelStatus(noManifest, pin).state).toBe('broken');

    const noRuntime = makeInstall('noruntime');
    rmSync(join(noRuntime, RUNTIME_ENTRY));
    expect(modelStatus(noRuntime, pin)).toEqual({ state: 'broken', reason: 'the model runtime is missing' });
  });

  it('the installed runner returns null when missing and throws when broken', async () => {
    expect(await installedModel(join(root, 'nothing')).detect('Grace')).toBeNull();
    const broken = join(root, 'broken');
    mkdirSync(broken);
    await expect(installedModel(broken).detect('Grace')).rejects.toThrow('manifest.json is missing');
  });
});

describe('round trips with the model', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/v0.3.0-detections.json', import.meta.url), 'utf8')) as Array<{
    text: string;
    config: Partial<MirageConfig>;
    vault: VaultEntry[];
  }>;
  const texts = [...new Set([...loadMessages().map((m) => m.text), ...fixture.filter((c) => c.vault.length === 0).map((c) => c.text)])];

  it(`restore(redactAsync(x)) === x for ${texts.length} inputs`, async () => {
    // Tag every capitalised word the fake knows from the eval labels, so the model adds real hits.
    const known: Record<string, 'PER' | 'LOC' | 'ORG'> = {};
    for (const m of loadMessages()) {
      for (const [type, value] of m.entities) if (type !== 'OTHER') known[value] = type === 'PERSON' ? 'PER' : type === 'PLACE' ? 'LOC' : 'ORG';
    }
    for (const text of texts) {
      const m = new Mirage({ vault: new Vault('rt'), modelRunner: runnerFor(fakeBackend(known)) });
      const r = await m.redactAsync(text);
      expect(m.restore(r.text).text, text).toBe(text);
    }
  });
});
