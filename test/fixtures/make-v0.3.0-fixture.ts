/**
 * Builds v0.3.0-detections.json: what mirage v0.3.0 detected for every input its own test suite
 * passed to detect(), plus the name-eval messages. The differential test checks that rules-only
 * detection still matches it exactly (MIR-8 acceptance criterion 3).
 *
 * How it was made:
 *   git archive v0.3.0 | tar -x -C /tmp/v030 && ln -s "$PWD/node_modules" /tmp/v030/node_modules
 *   patch /tmp/v030/src/engine.ts so detect() appends {text, config, vault: entries} to $MIRAGE_RECORD
 *   (cd /tmp/v030 && MIRAGE_RECORD=/tmp/rec.jsonl npx vitest run)
 *   V030=/tmp/v030 npx tsx test/fixtures/make-v0.3.0-fixture.ts /tmp/rec.jsonl
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const v030 = process.env.V030;
if (!v030) throw new Error('Set V030 to a checkout of tag v0.3.0');
const { Mirage } = await import(pathToFileURL(join(v030, 'src/engine.ts')).href);
const { Vault } = await import(pathToFileURL(join(v030, 'src/vault.ts')).href);

const recorded = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const evalMessages = readFileSync(new URL('../../eval/names/messages.jsonl', import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((l) => ({ text: JSON.parse(l).text, config: {}, vault: [] }));

const seen = new Set<string>();
const cases = [];
for (const c of [...recorded, ...evalMessages]) {
  const key = JSON.stringify(c);
  if (seen.has(key)) continue;
  seen.add(key);
  const vault = new Vault('fixture');
  vault.entries = c.vault;
  const m = new Mirage({ vault, config: c.config });
  const { detections, spans } = m.scan(c.text);
  cases.push({ ...c, detections, spans });
}
writeFileSync(new URL('./v0.3.0-detections.json', import.meta.url), JSON.stringify(cases));
console.log(`${cases.length} cases`);
