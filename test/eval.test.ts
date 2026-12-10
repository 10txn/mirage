import { describe, expect, it } from 'vitest';
import { goldSpans, loadMessages, rulesDetector, score } from '../eval/names/score.js';

describe('name evaluation set', () => {
  const messages = loadMessages();

  it('every label appears in its message and ids are unique', () => {
    expect(new Set(messages.map((m) => m.id)).size).toBe(messages.length);
    for (const m of messages) expect(() => goldSpans(m)).not.toThrow();
  });

  it('a perfect detector hides everything with no false positives', async () => {
    const byText = new Map(messages.map((m) => [m.text, m]));
    const r = await score((text) => goldSpans(byText.get(text)!));
    expect(r.byType.all.hidden).toBe(r.byType.all.total);
    expect(r.falsePositives).toBe(0);
  });

  it('rules-only numbers match the v0.3.0 baseline', async () => {
    const r = await score(rulesDetector);
    expect(r.byType.all).toEqual({ total: 177, hidden: 120, partial: 9, missed: 48 });
    expect(r.falsePositives).toBe(3);
    expect(r.cleanMessagesTouched).toBe(0);
  });
});
