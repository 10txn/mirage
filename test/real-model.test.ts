import { describe, expect, it } from 'vitest';
import { modelDetector, score } from '../eval/names/score.js';
import { Mirage } from '../src/engine.js';
import { modelStatus } from '../src/model.js';

/**
 * Checks against the real installed model (MIR-8 acceptance criteria 1, 2 and 10). They need
 * `mirage setup` first (about 250 MB), so they only run with MIRAGE_TEST_MODEL=1:
 *   MIRAGE_TEST_MODEL=1 npm test
 * MIRAGE_HOME picks the install to use.
 */
describe.runIf(process.env.MIRAGE_TEST_MODEL === '1')('real name model', () => {
  it('is installed', () => {
    expect(modelStatus().state).toBe('installed');
  });

  it('hides at least 92% of names, places and orgs with few false positives', async () => {
    const r = await score(modelDetector);
    expect(r.byType.all.hidden / r.byType.all.total).toBeGreaterThanOrEqual(0.92);
    expect(r.falsePositives).toBeLessThanOrEqual(6);
    expect(r.cleanMessagesTouched).toBeLessThanOrEqual(1);
  }, 60_000);

  it('finds a name after the 20,000th character', async () => {
    const text = 'The weather was fine today. '.repeat(800) + 'Tell my manager Oluwaseun I am off.';
    const r = await new Mirage().redactAsync(text);
    expect(r.model.used).toBe(true);
    expect(r.text).not.toContain('Oluwaseun');
  }, 60_000);
});
