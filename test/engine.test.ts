import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeConfigs } from '../src/config.js';
import { Mirage } from '../src/engine.js';
import { FEMALE_FIRST_NAMES, FIRST_NAMES, MALE_FIRST_NAMES, NEUTRAL_FIRST_NAMES, SURNAMES } from '../src/fakes.js';
import { bsnValid, dniValid, itinValid, nirValid, ppsnValid, ssnValid, steuerIdValid } from '../src/ids.js';
import { clearKeyCache } from '../src/keystore.js';
import { luhnValid } from '../src/patterns.js';
import type { Detection, EntityType, MirageConfig } from '../src/types.js';
import { Vault } from '../src/vault.js';

const fresh = (config?: Partial<MirageConfig>) => new Mirage({ config });

const typesOf = (ds: Detection[]) => new Map(ds.map((d) => [d.value, d.type]));
const found = (text: string, config?: Partial<MirageConfig>) => typesOf(fresh(config).detect(text));

const STRUCTURED = [
  ['EMAIL', 'priya.patel@bluewater.co.uk'],
  ['PHONE', '07911 123456'],
  ['PHONE', '+44 20 7946 1234'],
  ['PHONE', '020 7123 4567'],
  ['PHONE', '+1 415 555 2671'],
  ['POSTCODE', 'SW1A 1AA'],
  ['POSTCODE', 'M1 1AE'],
  ['CARD', '4111 1111 1111 1111'],
  ['CARD', '5555-5555-5555-4444'],
  ['IBAN', 'GB29 NWBK 6016 1331 9268 19'],
  ['NINO', 'AB 12 34 56 C'],
  ['IP', '10.0.4.12'],
  ['IP', 'fe80::1ff:fe23:4567:890a'],
  ['HOST', 'db01.corp'],
  ['HOST', 'nas.home.arpa'],
] as const;

const SAMPLE = `Hi, I'm Dr. Priya Patel from Bluewater Analytics in Henley-on-Thames (M1 1AE).
Email priya.patel@bluewater.co.uk or call 07911 123456 / +44 20 7946 1234.
Card 4111 1111 1111 1111, IBAN GB29 NWBK 6016 1331 9268 19, sort code 12-34-56, account number 12345678.
NI: AB 12 34 56 C. Server 10.0.4.12 and fe80::1ff:fe23:4567:890a, also db01.corp.
STRIPE_KEY=sk_live_abcdefghijklmnop1234 and password = correcthorsebattery
Priya's manager, Oliver Hartley, lives in Leeds. Ask Mr Hartley or OLIVER.`;

const SAMPLE_ORIGINALS = [
  'Priya', 'Patel', 'Bluewater Analytics', 'Henley-on-Thames', 'M1 1AE', 'priya.patel@bluewater.co.uk',
  '07911 123456', '+44 20 7946 1234', '4111 1111 1111 1111', 'GB29 NWBK 6016 1331 9268 19', '12-34-56',
  '12345678', 'AB 12 34 56 C', '10.0.4.12', 'fe80::1ff:fe23:4567:890a', 'db01.corp',
  'sk_live_abcdefghijklmnop1234', 'correcthorsebattery', 'Oliver', 'Hartley', 'Leeds', 'OLIVER',
];

describe('structured detection', () => {
  it.each(STRUCTURED)('detects %s: %s', (type, value) => {
    expect(found(`Details: ${value}, thanks.`).get(value)).toBe(type);
  });

  it('detects sort codes and account numbers after "is"', () => {
    const f = found('My sort code is 12-34-56 and my account number is 12345678.');
    expect(f.get('12-34-56')).toBe('ACCOUNT');
    expect(f.get('12345678')).toBe('ACCOUNT');
  });

  it('detects sort codes and account numbers', () => {
    const f = found('sort code 12-34-56, account number 12345678 and acct no 87654321');
    expect(f.get('12-34-56')).toBe('ACCOUNT');
    expect(f.get('12345678')).toBe('ACCOUNT');
    expect(f.get('87654321')).toBe('ACCOUNT');
  });

  it('skips loopback, unspecified and documentation IPs', () => {
    const f = found('127.0.0.1 0.0.0.0 255.255.255.0 192.0.2.4 198.51.100.7 203.0.113.9');
    expect([...f.values()]).not.toContain('IP');
  });

  it('skips example.internal hosts and banned NINO prefixes', () => {
    const f = found('srv1.example.internal QQ 12 34 56 A BG 12 34 56 A');
    expect(f.size).toBe(0);
  });

  it('postcodes must be uppercase', () => {
    expect(found('sw1a 1aa').size).toBe(0);
  });

  it('only accepts + for non-UK international numbers', () => {
    expect(found('order 4155552671 shipped').size).toBe(0);
  });
});

describe('secrets', () => {
  const SECRETS = [
    'sk_live_abcdefghijklmnop1234',
    'rk_test_abcdefghijklmnop1234',
    'sk-abcdefghijklmnopqrstuvwx1234',
    'sk-proj-abcdefghijklmnopqrstuvwxyz123',
    'sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz',
    'AKIAIOSFODNN7EXAMPLE',
    'AIzaSyA1234567890abcdefghijklmnopqrstuv',
    'xoxb-1234567890-abcdefghij',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    'MTA1234567890123456789012.GabcDE.abcdefghijklmnopqrstuvwxyz0123456',
  ];
  it.each(SECRETS)('detects %s', (secret) => {
    expect(found(`token: ${secret} end`).get(secret)).toBe('SECRET');
  });

  it('captures the value of a password assignment', () => {
    const f = found('db password = correcthorsebattery\napi_key: "abcd1234efgh"');
    expect(f.get('correcthorsebattery')).toBe('SECRET');
    expect(f.get('abcd1234efgh')).toBe('SECRET');
    expect(f.has('password = correcthorsebattery')).toBe(false);
  });

  it('ignores short assignment values', () => {
    expect(found('password = abc').size).toBe(0);
  });

  it('replaces PEM private keys with a placeholder block', () => {
    const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAabc\ndef123==\n-----END RSA PRIVATE KEY-----';
    const m = fresh();
    const r = m.redact(`key:\n${key}\n`);
    expect(r.text).toMatch(/-----BEGIN RSA PRIVATE KEY-----\n\[MIRAGE_KEY_1\]\n-----END RSA PRIVATE KEY-----/);
    expect(r.text).not.toContain('MIIEow');
    expect(m.restore(r.text).text).toBe(`key:\n${key}\n`);
  });

  it('keeps the recognisable prefix', () => {
    const r = fresh().redact('sk_live_abcdefghijklmnop1234');
    expect(r.text).toMatch(/^sk_live_MIRAGE_SECRET_\d+$/);
  });
});

describe('names, places and organisations', () => {
  it('finds a titled name, an org and a hyphenated town', () => {
    const f = found("Hi, I'm Dr. Priya Patel from Bluewater Analytics in Henley-on-Thames.");
    expect(f.get('Priya Patel')).toBe('PERSON');
    expect(f.get('Bluewater Analytics')).toBe('ORG');
    expect(f.get('Henley-on-Thames')).toBe('PLACE');
  });

  it('catches the first name of an unfamiliar full name with no verb', () => {
    const m = fresh();
    const r = m.redact('Priya Patel 07911 123456');
    expect(r.text).not.toContain('Priya');
    expect(r.text).not.toContain('Patel');
    expect(SURNAMES).toContain(m.vault.findOriginal('Patel')!.fake);
    expect(FIRST_NAMES).toContain(m.vault.findOriginal('Priya')!.fake);
  });

  it('does not stretch a name over a verb or a place', () => {
    expect([...found('Ask Patel about it. Patel Leeds office.').keys()].sort()).toEqual(['Leeds', 'Patel']);
  });

  it('does not turn "London-based" into a place', () => {
    expect(found('a London-based firm').size).toBe(0);
  });

  it('finds a plain city', () => {
    expect(found('She moved to Leeds last year.').get('Leeds')).toBe('PLACE');
  });

  it('finds orgs with legal suffixes', () => {
    expect(found('I work for Acme Widgets Ltd now.').get('Acme Widgets Ltd')).toBe('ORG');
  });

  it('leaves brands and countries alone', () => {
    const f = found('We use Google, Microsoft, GitHub, Claude and ChatGPT across the UK and Europe on Monday.');
    expect(f.size).toBe(0);
  });

  it('leaves Will/May at the start of a sentence and the verbs will/mark alone', () => {
    const text = 'Will you come? May I ask? I will mark it later. Mark my words.';
    const r = fresh().redact(text);
    expect(r.text).toBe(text);
  });
});

describe('card validation', () => {
  it('Luhn rejects random digit runs', () => {
    expect(luhnValid('4111111111111111')).toBe(true);
    expect(luhnValid('4111111111111112')).toBe(false);
    expect(luhnValid('0000000000000000')).toBe(false);
    expect(luhnValid('1234567890123456')).toBe(false);
    expect(found('Order ref 1234567890123456 and 4111111111111112').size).toBe(0);
  });
});

describe('redact and restore', () => {
  it('leaves no original values behind', () => {
    const r = fresh().redact(SAMPLE);
    for (const o of SAMPLE_ORIGINALS) expect(r.text, o).not.toContain(o);
  });

  it('round-trips exactly', () => {
    for (let i = 0; i < 20; i++) {
      const m = fresh();
      const r = m.redact(SAMPLE);
      expect(m.restore(r.text).text).toBe(SAMPLE);
    }
  });

  it('keeps names consistent across full name, first name, Mr Surname and ALL CAPS', () => {
    const m = fresh();
    const r = m.redact('John Smithson called. Later John said Mr Smithson would ring. JOHN SMITHSON signed.');
    const first = m.vault.findOriginal('John')!.fake;
    const last = m.vault.findOriginal('Smithson')!.fake;
    expect(r.text).toBe(
      `${first} ${last} called. Later ${first} said Mr ${last} would ring. ${first.toUpperCase()} ${last.toUpperCase()} signed.`,
    );
  });

  it('does not create a separate entry for an ALL-CAPS name', () => {
    const m = fresh();
    m.redact('OLIVER was cc\'d. Mr Oliver Hartley signed off.');
    expect(m.vault.entries.some((e) => e.original === 'OLIVER')).toBe(false);
    expect(m.vault.entries.map((e) => e.original).sort()).toEqual(['Hartley', 'Oliver']);
  });

  it('restores a reply that only uses the first name and a possessive', () => {
    const m = fresh();
    m.redact('My colleague Priya Patel needs a reference letter.');
    const fakeFirst = m.vault.findOriginal('Priya')!.fake;
    const fakeLast = m.vault.findOriginal('Patel')!.fake;
    const reply = `Sure! Here is ${fakeFirst}'s letter. Dear Ms ${fakeLast}, ${fakeFirst} is great.`;
    expect(m.restore(reply).text).toBe("Sure! Here is Priya's letter. Dear Ms Patel, Priya is great.");
  });

  it('uses the same fake across two redactions in one vault', () => {
    const m = fresh();
    const a = m.redact('Email priya.patel@bluewater.co.uk, from Oliver Hartley.');
    const b = m.redact('Did Oliver reply to priya.patel@bluewater.co.uk?');
    const email = m.vault.findOriginal('priya.patel@bluewater.co.uk')!.fake;
    const oliver = m.vault.findOriginal('Oliver')!.fake;
    expect(a.text).toContain(email);
    expect(b.text).toBe(`Did ${oliver} reply to ${email}?`);
  });

  it('never chains replacements', () => {
    const vault = new Vault('test');
    vault.add({ type: 'PERSON', original: 'Alice', fake: 'Bella' });
    vault.add({ type: 'PERSON', original: 'Bella', fake: 'Cora' });
    const m = new Mirage({ vault });
    expect(m.redact('Alice and Bella').text).toBe('Bella and Cora');
    expect(m.restore('Bella and Cora').text).toBe('Alice and Bella');
  });

  it('handles John Brown without touching the brown fox', () => {
    const m = fresh();
    const r = m.redact('John Brown saw the brown fox.');
    const brown = m.vault.findAnyOriginal('Brown')!;
    expect(brown.direction).toBe('restore');
    expect(r.text).not.toContain('John Brown');
    expect(r.text).toMatch(/ saw the brown fox\.$/);
    expect(m.restore(`Mr ${brown.fake} said hello.`).text).toBe('Mr Brown said hello.');
    expect(m.restore(r.text).text).toBe('John Brown saw the brown fox.');
    expect(m.vault.entries.filter((e) => e.original === 'Brown')).toHaveLength(1);
  });

  it('redacts a common-word surname after a title', () => {
    const m = fresh();
    m.redact('John Brown saw the brown fox.');
    const fake = m.vault.findAnyOriginal('Brown')!.fake;
    const cases: Array<[string, string]> = [
      ['Mr Brown called.', `Mr ${fake} called.`],
      ['Ask Dr. Brown first.', `Ask Dr. ${fake} first.`],
      ['MRS BROWN is here.', `MRS ${fake.toUpperCase()} is here.`],
      ['The brown fox.', 'The brown fox.'],
      ['Brown is my favourite colour.', 'Brown is my favourite colour.'],
    ];
    for (const [input, expected] of cases) {
      const r = m.redact(input);
      expect(r.text).toBe(expected);
      expect(m.restore(r.text).text).toBe(input);
    }
    expect(m.vault.findAnyOriginal('Brown')!.direction).toBe('restore');
  });

  it('stores a single-word name once', () => {
    const m = fresh();
    m.redact('Thanks Priya, see you soon. Priya says hi.');
    expect(m.vault.entries.filter((e) => e.original === 'Priya')).toHaveLength(1);
    expect(m.vault.entries[0].direction).toBe('both');
  });
});

describe('street addresses', () => {
  it('detects numbered streets, flats and unnumbered streets', () => {
    const t = found('Flat 3, 14 Orchard Close, 22b Baker Street, 7 Crown Court and Mill Lane.');
    expect(t.get('Flat 3, 14 Orchard Close')).toBe('ADDRESS');
    expect(t.get('22b Baker Street')).toBe('ADDRESS');
    expect(t.get('7 Crown Court')).toBe('ADDRESS');
    expect(t.get('Mill Lane')).toBe('ADDRESS');
  });

  it('detects "Mill Lane" as an address, not a person or place', () => {
    const t = found('I live on Mill Lane, near the station.');
    expect(t.get('Mill Lane')).toBe('ADDRESS');
    expect([...t.keys()].filter((v) => v !== 'Mill Lane')).toEqual([]);
  });

  it('leaves non-addresses alone', () => {
    for (const text of ['the Supreme Court ruled', 'I have 2 Park passes', 'Ask Mr Lane.', 'The road is closed.']) {
      expect([...found(text).values()]).not.toContain('ADDRESS');
    }
    expect(found('Visited Mill Lane today').get('Mill Lane')).toBe('ADDRESS');
  });

  it('keeps the house number format and the street type', () => {
    const m = fresh();
    const r = m.redact('Flat 3, 14 Orchard Close and 22b Baker Street');
    expect(r.text).toMatch(/^Flat \d, \d\d \p{Lu}\p{Ll}+ Close and \d\db \p{Lu}\p{Ll}+ Street$/u);
    expect(r.text).not.toContain('Orchard');
    expect(r.text).not.toContain('Baker');
  });

  it('uses one fake street for every mention', () => {
    const m = fresh();
    const r = m.redact('Flat 3, 14 Orchard Close. Post goes to 14 Orchard Close. Orchard Close is quiet.');
    const street = m.vault.findOriginal('Orchard Close')!.fake;
    expect(r.text.split(street)).toHaveLength(4);
    const house = m.vault.findOriginal('14 Orchard Close')!.fake;
    expect(r.text.split(house)).toHaveLength(3); // inside the flat address too
    const later = m.redact('ORCHARD CLOSE, again');
    expect(later.text).toBe(`${street.toUpperCase()}, again`);
  });

  it('round-trips exactly', () => {
    const m = fresh();
    const text = 'Priya Patel\nFlat 3, 14 Orchard Close\nAshford TN23 1AB\nPreviously 1-3 Market Place and Mill Lane.';
    const r = m.redact(text);
    for (const s of ['Orchard', 'Market Place', 'Mill Lane']) expect(r.text).not.toContain(s);
    expect(m.restore(r.text).text).toBe(text);
  });
});

describe('emails built from names', () => {
  const fakeName = (m: Mirage, word: string) => m.vault.findAnyOriginal(word)!.fake.toLowerCase();

  it('builds the fake email from the fake name, keeping order and separator', () => {
    const m = fresh();
    const text = 'Priya Patel <priya.patel@gmail.com>, priya_patel@x.co.uk, patel-priya@x.co.uk, priyapatel@x.co.uk';
    const r = m.redact(text);
    const [f, l] = [fakeName(m, 'Priya'), fakeName(m, 'Patel')];
    for (const local of [`${f}.${l}`, `${f}_${l}`, `${l}-${f}`, `${f}${l}`]) {
      expect(r.text).toMatch(new RegExp(`[ <]${local}\\d{2}@example\\.com`));
    }
    expect(m.restore(r.text).text).toBe(text);
  });

  it('handles an initial plus surname', () => {
    const m = fresh();
    const r = m.redact('Priya Patel, ppatel@bluewater.co.uk');
    expect(r.text).toMatch(new RegExp(`, ${fakeName(m, 'Priya')[0]}${fakeName(m, 'Patel')}\\d{2}@example\\.com$`));
  });

  it('uses a name from an earlier message', () => {
    const m = fresh();
    m.redact('Priya Patel called.');
    const r = m.redact('Reply to priya.patel@work.com');
    expect(r.text).toMatch(new RegExp(`^Reply to ${fakeName(m, 'Priya')}\\.${fakeName(m, 'Patel')}\\d{2}@example\\.com$`));
  });

  it('keeps a random fake for unrelated emails', () => {
    const m = fresh();
    const r = m.redact('Priya Patel, info@bluewater.co.uk, priya.sales@bluewater.co.uk');
    const fake = (e: string) => m.vault.findOriginal(e)!.fake;
    for (const e of ['info@bluewater.co.uk', 'priya.sales@bluewater.co.uk']) {
      expect(fake(e)).toMatch(/^[a-z]+\.[a-z]+\d{2}@example\.com$/);
    }
    // "priya.sales" is not half-mapped to "<fake>.sales".
    expect(fake('priya.sales@bluewater.co.uk')).not.toMatch(/\.sales/);
    expect(fake('info@bluewater.co.uk')).not.toMatch(/^info/);
    expect(m.restore(r.text).text).toBe('Priya Patel, info@bluewater.co.uk, priya.sales@bluewater.co.uk');
  });
});

describe('"X of Y" organisations', () => {
  const PLACE = '\\p{Lu}\\p{Ll}+';
  const cases: Array<[string, string]> = [
    ['University of Warwick', `^University of ${PLACE}$`],
    ['College of Policing', `^College of ${PLACE}$`],
    ['Royal College of Surgeons', `^Royal College of ${PLACE}$`],
    ['Institute of Physics', `^Institute of ${PLACE}$`],
    ['Bank of Scotland', `^Bank of ${PLACE}$`],
    ['London School of Economics', `^${PLACE} School of Economics$`],
  ];
  for (const [org, shape] of cases) {
    it(`keeps the shape of "${org}"`, () => {
      const m = fresh();
      const text = `I was at the ${org} for years.`;
      expect(m.detect(text).map((d) => [d.type, d.value])).toContainEqual(['ORG', org]);
      const r = m.redact(text);
      const fake = m.vault.findOriginal(org)!.fake;
      expect(fake).toMatch(new RegExp(shape, 'u'));
      expect(r.text).toBe(`I was at the ${fake} for years.`);
      expect(m.restore(r.text).text).toBe(text);
    });
  }

  it('leaves the Bank of England alone', () => {
    expect(found('Rates were set by the Bank of England.').size).toBe(0);
  });

  it('does not take in the word that starts the sentence', () => {
    expect(found('Then University of Leeds called.').get('University of Leeds')).toBe('ORG');
  });
});

describe('config', () => {
  it('redacts custom terms case-insensitively', () => {
    const m = fresh({ customTerms: [{ term: 'Project Falcon' }, { term: 'Zed', type: 'PERSON' }] });
    const r = m.redact('Project Falcon is late; project falcon needs Zed.');
    expect(r.text).not.toMatch(/falcon/i);
    expect(r.text).not.toContain('Zed');
    expect(r.text).toMatch(/REDACTED_\d+ is late; REDACTED_\d+ needs/);
    // Case-insensitive terms share one fake, so every casing restores to the first one seen.
    expect(m.restore(r.text).text).toBe('Project Falcon is late; Project Falcon needs Zed.');
  });

  it('honours the allow list', () => {
    const text = 'Ask Priya Patel in Leeds.';
    expect(found(text, { allow: ['Leeds'] }).has('Leeds')).toBe(false);
    expect(found(text, { allow: ['leeds'] }).has('Priya Patel')).toBe(true);
  });

  it('disable turns a type off', () => {
    const text = 'Mail priya@bluewater.co.uk or call 07911 123456.';
    const f = found(text, { disable: ['EMAIL'] });
    expect(f.has('priya@bluewater.co.uk')).toBe(false);
    expect(f.get('07911 123456')).toBe('PHONE');
    expect(found('Ask Priya Patel.', { disable: ['PERSON'] }).size).toBe(0);
  });
});

describe('gender of fake first names', () => {
  const pool = (name: string) =>
    FEMALE_FIRST_NAMES.includes(name) ? 'F' : MALE_FIRST_NAMES.includes(name) ? 'M' : NEUTRAL_FIRST_NAMES.includes(name) ? 'N' : '?';
  const fakeFirst = (m: Mirage, original: string) => m.vault.findAnyOriginal(original)!.fake;

  it('follows the title', () => {
    for (let i = 0; i < 30; i++) {
      const m = fresh();
      m.redact('Mrs Zorbla Thompson met Mr Quentavo Hughes, Ms Yarvi Cole, Miss Oskel Grant and Sir Pilbe Wyatt.');
      expect(['Zorbla', 'Yarvi', 'Oskel'].map((n) => pool(fakeFirst(m, n)))).toEqual(['F', 'F', 'F']);
      expect(['Quentavo', 'Pilbe'].map((n) => pool(fakeFirst(m, n)))).toEqual(['M', 'M']);
    }
  });

  it('follows the title on a surname used alone', () => {
    for (let i = 0; i < 30; i++) {
      const m = fresh();
      m.redact('Mrs Okafor called.');
      expect(pool(fakeFirst(m, 'Okafor'))).toBe('F');
    }
  });

  it('follows common first names without a title', () => {
    for (let i = 0; i < 30; i++) {
      const m = fresh();
      m.redact('Sarah Thompson asked James Hughes and Priya Patel about Raj Kumar.');
      expect(['Sarah', 'James', 'Priya', 'Raj'].map((n) => pool(fakeFirst(m, n)))).toEqual(['F', 'M', 'F', 'M']);
    }
  });

  it('uses a neutral name when the gender is unclear', () => {
    const m = fresh();
    m.redact('Taylor Hughes and Dr Zorbla Thompson were there.');
    expect(pool(fakeFirst(m, 'Taylor'))).toBe('N');
    expect(pool(fakeFirst(m, 'Zorbla'))).toBe('N');
  });

  it('keeps fakes an existing vault already has', () => {
    const vault = new Vault('test');
    vault.add({ type: 'PERSON', original: 'Sarah', fake: 'Barnaby' });
    const m = new Mirage({ vault });
    const r = m.redact('Mrs Sarah Thompson called.');
    expect(r.text).toMatch(/^Mrs Barnaby \p{Lu}\p{Ll}+ called\.$/u);
    expect(m.restore(r.text).text).toBe('Mrs Sarah Thompson called.');
  });

  it('falls back to any name when a pool runs out', () => {
    const women = Array.from({ length: FEMALE_FIRST_NAMES.length + 5 }, (_, i) => `Mrs ${'Zorb' + 'abcdefghijklmnopqrstuvwxyz'[i % 26] + 'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}a Thompson`);
    const m = fresh();
    const text = women.join(', ') + '.';
    const r = m.redact(text);
    expect(m.restore(r.text).text).toBe(text);
  });
});

describe('fakes are safe', () => {
  const fakeFor = (text: string, type: EntityType) => {
    const m = fresh();
    m.redact(text);
    const e = m.vault.entries.find((x) => x.type === type);
    expect(e, `no ${type} entry for ${text}`).toBeDefined();
    return e!.fake;
  };

  it('uses Ofcom drama ranges for phones', () => {
    for (let i = 0; i < 20; i++) {
      expect(fakeFor('call 07911 123456', 'PHONE')).toMatch(/^07700 900\d{3}$/);
      expect(fakeFor('call +447911123456', 'PHONE')).toMatch(/^\+44 7700 900\d{3}$/);
      expect(fakeFor('call 0113 496 0000', 'PHONE')).toMatch(/^01632 960\d{3}$/);
    }
  });

  it('uses documentation IPs, example.com emails and Q/X postcodes', () => {
    for (let i = 0; i < 20; i++) {
      expect(fakeFor('ip 10.1.2.3', 'IP')).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/);
      expect(fakeFor('ip fe80::1ff:fe23:4567:890a', 'IP')).toMatch(/^2001:db8::[0-9a-f]+$/);
      expect(fakeFor('mail a.b@c.co.uk', 'EMAIL')).toMatch(/^[a-z]+\.[a-z]+\d{2}@example\.com$/);
      expect(fakeFor('postcode SW1A 1AA', 'POSTCODE')).toMatch(/^(QX|QZ|XQ|XZ)\d{1,2} \d[A-Z]{2}$/);
      expect(fakeFor('NI AB123456C', 'NINO')).toMatch(/^QQ\d{6}[A-D]$/);
      expect(fakeFor('host db01.corp', 'HOST')).toMatch(/^srv\d+\.example\.internal$/);
    }
  });

  it('makes Luhn-valid cards with the same grouping', () => {
    for (let i = 0; i < 50; i++) {
      const spaced = fakeFor('card 4111 1111 1111 1111', 'CARD');
      expect(spaced).toMatch(/^4000 \d{4} \d{4} \d{4}$/);
      expect(luhnValid(spaced)).toBe(true);
      const dashed = fakeFor('card 378282246310005', 'CARD');
      expect(dashed).toMatch(/^4000\d{11}$/);
      expect(luhnValid(dashed)).toBe(true);
    }
  });

  it('never reuses a value that appears in the input', () => {
    const m = fresh({ customTerms: [{ term: 'Secret Thing' }] });
    const r = m.redact('Secret Thing and REDACTED_1 are different.');
    expect(r.text).toBe('REDACTED_2 and REDACTED_1 are different.');
  });
});

/** Point mirage at a temporary home that uses a key file, never the real keychain. */
function useTempHome(): () => string {
  let home = '';
  const keys = ['MIRAGE_HOME', 'MIRAGE_KEY_STORE', 'MIRAGE_PASSPHRASE'] as const;
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'mirage-test-'));
    process.env.MIRAGE_HOME = home;
    process.env.MIRAGE_KEY_STORE = 'file';
    delete process.env.MIRAGE_PASSPHRASE;
    clearKeyCache();
  });
  afterAll(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    clearKeyCache();
    rmSync(home, { recursive: true, force: true });
  });
  return () => home;
}

describe('vault persistence', () => {
  const tempHome = useTempHome();

  it('saves and reloads', () => {
    const m = new Mirage({ vault: 'chat-1' });
    const r = m.redact('Ask Priya Patel at priya@bluewater.co.uk.');
    m.save();
    const home = tempHome();
    const file = join(home, 'vaults', 'chat-1.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, 'vaults')).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, 'key')).mode & 0o777).toBe(0o600);

    const again = new Mirage({ vault: 'chat-1' });
    expect(again.vault.entries).toEqual(m.vault.entries);
    expect(again.restore(r.text).text).toBe('Ask Priya Patel at priya@bluewater.co.uk.');
    expect(again.redact('Priya again').text).toBe(r.text.match(/^Ask (\S+)/)![1] + ' again');
    expect(Vault.list()).toContain('chat-1');

    again.vault.clear();
    expect(Vault.load('chat-1').entries).toHaveLength(0);
  });

  it('rejects invalid vault names', () => {
    for (const bad of ['../etc', 'a/b', '', 'a b', '..', 'x\\y']) {
      expect(() => new Vault(bad), bad).toThrow(/Invalid vault name/);
    }
    expect(() => new Vault('chat-2024.v1_ok')).not.toThrow();
  });
});

describe('encrypted vaults', () => {
  const tempHome = useTempHome();
  const vaultFile = (name: string) => join(tempHome(), 'vaults', `${name}.json`);

  function saveSample(name: string): Vault {
    const v = new Vault(name);
    v.add({ type: 'PERSON', original: 'Priya Patel', fake: 'Sarah Jones' });
    v.add({ type: 'EMAIL', original: 'priya@bluewater.co.uk', fake: 'sarah@example.com' });
    v.save();
    return v;
  }

  it('stores no real values in the file', () => {
    saveSample('secret');
    const text = readFileSync(vaultFile('secret'), 'utf8');
    expect(text).not.toMatch(/Priya|bluewater|Sarah|example\.com/);
    const data = JSON.parse(text);
    expect(data).toMatchObject({ version: 2, cipher: 'aes-256-gcm', key: 'file' });
    expect(Vault.load('secret').entries.map((e) => e.original)).toEqual(['Priya Patel', 'priya@bluewater.co.uk']);
  });

  it('uses a fresh IV on every save', () => {
    const v = saveSample('ivs');
    const first = JSON.parse(readFileSync(vaultFile('ivs'), 'utf8')).iv;
    v.save();
    expect(JSON.parse(readFileSync(vaultFile('ivs'), 'utf8')).iv).not.toBe(first);
  });

  it('migrates a plain vault to an encrypted one on load', () => {
    mkdirSync(join(tempHome(), 'vaults'), { recursive: true });
    const entries = [{ type: 'PERSON', original: 'John Brown', fake: 'Tom Green', caseSensitive: true, direction: 'both' }];
    writeFileSync(vaultFile('old'), JSON.stringify({ version: 1, entries }));
    expect(Vault.load('old').entries).toEqual(entries);
    const text = readFileSync(vaultFile('old'), 'utf8');
    expect(JSON.parse(text).version).toBe(2);
    expect(text).not.toContain('John Brown');
    expect(Vault.load('old').entries).toEqual(entries);
  });

  it('refuses a vault that was tampered with', () => {
    saveSample('tampered');
    const data = JSON.parse(readFileSync(vaultFile('tampered'), 'utf8'));
    const bytes = Buffer.from(data.data, 'base64');
    bytes[0] ^= 1;
    data.data = bytes.toString('base64');
    writeFileSync(vaultFile('tampered'), JSON.stringify(data));
    expect(() => Vault.load('tampered')).toThrow(/Could not decrypt vault "tampered"/);
  });

  it('refuses a vault whose key source was changed', () => {
    saveSample('relabelled');
    const data = JSON.parse(readFileSync(vaultFile('relabelled'), 'utf8'));
    data.key = 'keychain';
    writeFileSync(vaultFile('relabelled'), JSON.stringify(data));
    clearKeyCache();
    expect(() => Vault.load('relabelled')).toThrow();
  });

  it('refuses to read without the key file', () => {
    saveSample('nokey');
    rmSync(join(tempHome(), 'key'));
    clearKeyCache();
    expect(() => Vault.load('nokey')).toThrow(/key file .* is missing/);
  });

  it('uses MIRAGE_PASSPHRASE when it is set', () => {
    process.env.MIRAGE_PASSPHRASE = 'correct horse battery staple';
    try {
      saveSample('pass');
      expect(JSON.parse(readFileSync(vaultFile('pass'), 'utf8'))).toMatchObject({ key: 'passphrase' });
      clearKeyCache();
      expect(Vault.load('pass').entries).toHaveLength(2);

      process.env.MIRAGE_PASSPHRASE = 'wrong';
      clearKeyCache();
      expect(() => Vault.load('pass')).toThrow(/Check MIRAGE_PASSPHRASE/);

      delete process.env.MIRAGE_PASSPHRASE;
      clearKeyCache();
      expect(() => Vault.load('pass')).toThrow(/Set MIRAGE_PASSPHRASE/);
    } finally {
      delete process.env.MIRAGE_PASSPHRASE;
      clearKeyCache();
    }
  });

  it('rejects vaults from a newer mirage', () => {
    mkdirSync(join(tempHome(), 'vaults'), { recursive: true });
    writeFileSync(vaultFile('future'), JSON.stringify({ version: 3 }));
    expect(() => Vault.load('future')).toThrow(/newer version/);
  });
});

describe('US formats', () => {
  it.each([
    ['SSN', 'SSN: 123-45-6789', '123-45-6789'],
    ['SSN', 'my social security number is 123 45 6789', '123 45 6789'],
    ['SSN', 'SSN 123456789', '123456789'],
    ['SSN', 'ITIN 912-70-1234', '912-70-1234'],
    ['SSN', 'ref 078-05-1120 on file', '078-05-1120'],
    ['POSTCODE', '500 Congress Ave, Austin, TX 78701', '78701'],
    ['POSTCODE', 'San Francisco, California 94105-1234', '94105-1234'],
    ['PHONE', 'call (415) 555-2671', '(415) 555-2671'],
    ['PHONE', 'call 415-555-2671', '415-555-2671'],
    ['PHONE', 'call 415.555.2671', '415.555.2671'],
    ['PHONE', 'call +1 (212) 555-0199 now', '+1 (212) 555-0199'],
  ])('detects %s in "%s"', (type, text, value) => {
    expect(found(text).get(value)).toBe(type);
  });

  it.each([
    ['Austin, TX 78701.', 'Austin'],
    ['Charlotte, North Carolina', 'Charlotte'],
    ['San Francisco, CA 94105', 'San Francisco'],
    ['Salt Lake City, UT 84101', 'Salt Lake City'],
    ['St. Louis, MO 63101', 'St. Louis'],
    ['Portland OR 97201', 'Portland'],
    ['Visit Austin, TX', 'Austin'],
    ['Moved to New York, NY last year', 'New York'],
  ])('treats the city in "%s" as a PLACE', (text, city) => {
    expect(found(text).get(city)).toBe('PLACE');
  });

  it('keeps a first name on its own as a PERSON', () => {
    expect(found('Ask Austin about it.').get('Austin')).toBe('PERSON');
    expect(found('Dear Jackson, thanks').get('Jackson')).toBe('PERSON');
  });

  it('needs a ZIP after a state code that is also a word', () => {
    expect(found('Thanks, OK').size).toBe(0);
    expect(found('Hello, IN').size).toBe(0);
    expect(found('Madison, IN 47250').get('Madison')).toBe('PLACE');
  });

  it('gives a city a place-style fake', () => {
    const m = fresh();
    const r = m.redact('Austin, TX 78701');
    expect(r.text).toMatch(/^\p{Lu}\p{Ll}+, TX 000\d{2}$/u);
    expect(FIRST_NAMES).not.toContain(m.vault.entries.find((e) => e.original === 'Austin')!.fake);
    expect(m.restore(r.text).text).toBe('Austin, TX 78701');
  });

  it('rejects SSNs that are never issued', () => {
    for (const bad of ['000-12-3456', '666-12-3456', '900-12-3456', '123-00-4567', '123-45-0000', '912-93-1234']) {
      expect(found(`SSN: ${bad}`).size, bad).toBe(0);
    }
  });

  it('leaves bare numbers and unlabelled ZIPs alone', () => {
    expect(found('Order 78701 shipped, invoice 123456789, ext 4155552671.').size).toBe(0);
  });

  it('uses SSN area 666, ITIN group 93, ZIP 000xx and 555-01xx phones', () => {
    for (let i = 0; i < 20; i++) {
      const m = fresh();
      const r = m.redact('SSN 123-45-6789, ITIN 912-70-1234, Austin, TX 78701-1234, call (415) 555-2671.');
      const fake = (o: string) => m.vault.entries.find((e) => e.original === o)!.fake;
      expect(fake('123-45-6789')).toMatch(/^666-\d{2}-\d{4}$/);
      expect(fake('912-70-1234')).toMatch(/^9\d{2}-93-\d{4}$/);
      expect(fake('78701-1234')).toMatch(/^000\d{2}-\d{4}$/);
      expect(fake('(415) 555-2671')).toMatch(/^\(\d{3}\) 555-01\d{2}$/);
      for (const f of [fake('123-45-6789'), fake('912-70-1234')]) expect(ssnValid(f) || itinValid(f)).toBe(false);
      expect(m.restore(r.text).text).toBe('SSN 123-45-6789, ITIN 912-70-1234, Austin, TX 78701-1234, call (415) 555-2671.');
    }
  });
});

describe('EU national IDs', () => {
  const IDS = [
    ['DE Steuer-ID (labelled)', 'Steuer-ID: 65929970489', '65929970489', steuerIdValid],
    ['DE Steuer-ID (spaced)', 'meine Nummer 86 095 742 719 bitte', '86 095 742 719', steuerIdValid],
    ['FR NIR', 'NIR 1 85 05 78 006 084 91', '1 85 05 78 006 084 91', nirValid],
    ['FR NIR (Corsica)', 'NIR 185052A00400181', '185052A00400181', nirValid],
    ['ES DNI', 'DNI 12345678Z', '12345678Z', dniValid],
    ['ES NIE', 'NIE X1234567L', 'X1234567L', dniValid],
    ['NL BSN', 'mijn BSN is 111222333', '111222333', bsnValid],
    ['IE PPSN', 'PPS 1234567T', '1234567T', ppsnValid],
    ['IE PPSN (two letters)', 'PPSN 1234567FA', '1234567FA', ppsnValid],
  ] as const;

  it.each(IDS)('detects %s', (_, text, value) => {
    expect(found(text).get(value)).toBe('NATIONAL_ID');
  });

  it('rejects IDs with a wrong check digit or letter', () => {
    const text = 'Steuer-ID 65929970488, 1 85 05 78 006 084 92, 12345678A, X1234567M, BSN 111222334, 1234567A';
    expect([...found(text).values()]).not.toContain('NATIONAL_ID');
  });

  it('needs a label before a BSN', () => {
    expect(found('reference 111222333').size).toBe(0);
  });

  it('leaves longer spaced numbers alone', () => {
    expect(found('total 1 86 095 742 719 and 86 095 742 719 5').size).toBe(0);
  });

  it('makes fakes with a wrong check character, in the same layout', () => {
    for (let i = 0; i < 20; i++) {
      for (const [name, text, value, valid] of IDS) {
        const m = fresh();
        const r = m.redact(text);
        const fake = m.vault.entries.find((e) => e.original === value)!.fake;
        expect(valid(fake), `${name}: ${fake}`).toBe(false);
        expect(fake.replace(/[0-9A-Z]/gi, 'x'), name).toBe(value.replace(/[0-9A-Z]/gi, 'x'));
        expect(m.restore(r.text).text).toBe(text);
      }
    }
  });
});

describe('regions', () => {
  const text = 'Call 07911 123456 or (415) 555-2671. SSN 123-45-6789, DNI 12345678Z, NI AB 12 34 56 C.';

  it('detects every region by default', () => {
    const f = found(text);
    expect(f.get('07911 123456')).toBe('PHONE');
    expect(f.get('(415) 555-2671')).toBe('PHONE');
    expect(f.get('123-45-6789')).toBe('SSN');
    expect(f.get('12345678Z')).toBe('NATIONAL_ID');
    expect(f.get('AB 12 34 56 C')).toBe('NINO');
  });

  it('only runs the chosen regions', () => {
    const f = found(text, { regions: ['uk'] });
    expect(f.get('07911 123456')).toBe('PHONE');
    expect(f.get('AB 12 34 56 C')).toBe('NINO');
    expect(f.has('(415) 555-2671')).toBe(false);
    expect(f.has('123-45-6789')).toBe(false);
    expect(f.has('12345678Z')).toBe(false);

    const us = found(text, { regions: ['us'] });
    expect(us.has('07911 123456')).toBe(false);
    expect(us.get('123-45-6789')).toBe('SSN');
  });

  it('keeps region-free detectors on', () => {
    expect(found('mail a.b@bluewater.co.uk', { regions: [] }).get('a.b@bluewater.co.uk')).toBe('EMAIL');
  });

  it('lets a later config replace the regions', () => {
    expect(mergeConfigs({ regions: ['uk', 'us'] }, { regions: ['eu'] }).regions).toEqual(['eu']);
    expect(mergeConfigs({ regions: ['uk'] }, {}).regions).toEqual(['uk']);
    expect(mergeConfigs({}, {}).regions).toBeUndefined();
  });
});
