import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Mirage } from '../src/engine.js';
import type { Detection, MirageConfig, VaultEntry } from '../src/types.js';
import { Vault } from '../src/vault.js';

/**
 * Rules-only detection must match v0.3.0 exactly (MIR-8 acceptance criterion 3).
 * The fixture is v0.3.0's output for every input its test suite passed to detect(), plus the
 * name-eval messages. See fixtures/make-v0.3.0-fixture.ts.
 */
interface Case {
  text: string;
  config: Partial<MirageConfig>;
  vault: VaultEntry[];
  detections: Detection[];
  spans: Array<{ type: string; value: string; start: number; end: number }>;
}

const cases = JSON.parse(readFileSync(new URL('./fixtures/v0.3.0-detections.json', import.meta.url), 'utf8')) as Case[];
const asSet = (ds: Detection[]) => ds.map((d) => `${d.type}\u0000${d.source}\u0000${d.value}`).sort();

describe('rules-only detection matches v0.3.0', () => {
  for (const mode of ['sync', 'model off', 'model not installed'] as const) {
    it(`${mode}: ${cases.length} cases`, async () => {
      for (const c of cases) {
        const vault = new Vault('diff');
        vault.entries = structuredClone(c.vault);
        const m = new Mirage({ vault, config: c.config, modelRunner: { detect: async () => null } });
        const got =
          mode === 'sync'
            ? m.scan(c.text)
            : mode === 'model off'
              ? await new Mirage({ vault, config: { ...c.config, model: false } }).scanAsync(c.text)
              : await m.scanAsync(c.text);
        expect(asSet(got.detections), c.text).toEqual(asSet(c.detections));
        expect(got.spans, c.text).toEqual(c.spans);
      }
    });
  }
});
