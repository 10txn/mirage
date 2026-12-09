import { randomInt } from 'node:crypto';
import { fakeNationalId, fakeSsn, fakeUsPhone, fakeZip } from './ids.js';
import { INSTITUTIONS } from './nlp.js';
import type { EntityType } from './types.js';

export const FIRST_NAMES = [
  'Orla', 'Silas', 'Juno', 'Arlo', 'Wren', 'Ottilie', 'Caspian', 'Isolde', 'Fenwick', 'Marisol',
  'Leopold', 'Sorrel', 'Thaddeus', 'Elowen', 'Ansel', 'Bryony', 'Lorcan', 'Saoirse', 'Evander', 'Clemence',
  'Ludo', 'Peregrine', 'Imogen', 'Ozias', 'Tamsin', 'Barnaby', 'Delphine', 'Ignatius', 'Linnea', 'Cosmo',
  'Philippa', 'Rafferty', 'Seraphina', 'Alaric', 'Honora', 'Lysander', 'Mabel', 'Florian', 'Romilly', 'Torin',
  'Aurelia', 'Cormac', 'Esmeralda', 'Gideon', 'Kezia', 'Lazlo', 'Morwenna', 'Niamh', 'Osric', 'Perpetua',
  'Quillon', 'Rosalind', 'Severin', 'Thomasina', 'Ulric', 'Verity', 'Wolfgang', 'Xanthe', 'Yannick', 'Zelda',
  'Anouk', 'Benedikt', 'Calla', 'Dashiell', 'Edda', 'Fitzroy', 'Ginevra', 'Hamish', 'Ines', 'Jethro',
  'Kit', 'Lark', 'Magnus', 'Nell', 'Oberon', 'Pippa', 'Quincy', 'Rufus', 'Sunniva', 'Tobiah',
];

export const SURNAMES = [
  'Ashdown', 'Thorne', 'Larkin', 'Blackwood', 'Fairweather', 'Penhallow', 'Quarrington', 'Ravensworth', 'Silverdale', 'Tregarthen',
  'Underhill', 'Vantongeren', 'Winterbourne', 'Yarrowby', 'Ambleside', 'Brackenridge', 'Coldwater', 'Dunmore', 'Everleigh', 'Fenwright',
  'Gallowglass', 'Hollinshead', 'Inchbald', 'Jessop', 'Kettlewell', 'Lockhart', 'Merriweather', 'Nethercott', 'Oakenfold', 'Pendragon',
  'Quenby', 'Rookwood', 'Starling', 'Trevelyan', 'Upshaw', 'Vellacott', 'Whitlock', 'Yeovale', 'Abernethy', 'Birchall',
  'Carrow', 'Darnell', 'Elsworth', 'Foxcroft', 'Greythorpe', 'Halloran', 'Ingleby', 'Jarrold', 'Kinsale', 'Lovelock',
  'Marchbank', 'Northcote', 'Ormerod', 'Pickering', 'Rathbone', 'Stanforth', 'Tolliver', 'Uttley', 'Verrall', 'Wedgwood',
  'Ackroyd', 'Blenkinsop', 'Cattermole', 'Dimbleby', 'Entwistle', 'Fothergill', 'Gilchrist', 'Haverford', 'Illingworth', 'Juniper',
  'Kilbride', 'Lancefield', 'Mortlake', 'Nightingale', 'Oxenham', 'Pemberton', 'Rowntree', 'Sallow', 'Tattersall', 'Wolstenholme',
];

const PLACE_START = [
  'Ash', 'Bram', 'Thorn', 'Wick', 'Elm', 'Hazel', 'Fern', 'Brack', 'Cold', 'Dun', 'Foss', 'Gil',
  'Harrow', 'Kel', 'Lind', 'Marl', 'Nether', 'Oak', 'Pell', 'Quen', 'Ross', 'Stan', 'Tarn', 'Wren',
  'Yarl', 'Alder', 'Birch', 'Combe', 'Drey', 'Esk', 'Frith', 'Gorse', 'Holm', 'Ivel', 'Lark', 'Moss',
];
const PLACE_END = [
  'bury', 'ford', 'mere', 'wick', 'ton', 'ham', 'leigh', 'stead', 'thorpe', 'by', 'field', 'well',
  'combe', 'worth', 'dale', 'holt', 'minster', 'cot', 'hurst', 'stow', 'wold', 'brook', 'marsh', 'gate',
];
const RIVERS = ['Lissom', 'Wendle', 'Brae', 'Mirren', 'Tarrow', 'Quell', 'Sallen', 'Ebble', 'Corrin', 'Ashbourne', 'Velling', 'Dree'];
const PLACE_PREFIXES = ['North', 'Upper', 'Little', 'South', 'Lower', 'Great', 'East', 'West'];

const ORG_START = [
  'Bluefield', 'Ironbark', 'Kestrel', 'Larchmont', 'Silverbirch', 'Copperleaf', 'Northwind', 'Hollowmere',
  'Brightwater', 'Stonecrop', 'Foxglove', 'Amberline', 'Redwing', 'Greyfriar', 'Oakhaven', 'Tidewell',
  'Mistral', 'Highmoor', 'Lanternfish', 'Quillstone', 'Saltmarsh', 'Thistledown', 'Wayfarer', 'Yewcroft',
];
const ORG_END = [
  'Analytics', 'Labs', 'Partners', 'Systems', 'Solutions', 'Consulting', 'Studios', 'Works',
  'Ventures', 'Dynamics', 'Collective', 'Industries', 'Logistics', 'Research', 'Networks', 'Digital',
];
const LEGAL_SUFFIX_RE =
  /\s+(Ltd\.?|Limited|LLC|LLP|Inc\.?|plc|PLC|Corp\.?|Corporation|GmbH|Group|Holdings|University|College|School|Council|Hospital|Bank)$/;
const OF_ORG_RE = new RegExp(
  `^((?:Royal|National)\\s+)?(?:(\\p{Lu}[\\p{L}'&-]*)\\s+)?(${INSTITUTIONS.join('|')})\\s+of\\s+(.+)$`,
  'u',
);
const INSTITUTION_SUFFIX = new Set(['University', 'College', 'School', 'Council', 'Hospital', 'Bank']);

const SECRET_PREFIX_RE =
  /^(?:(?:sk|rk|pk)_(?:live|test)_|sk-ant-(?:api\d+-)?|sk-proj-|sk-|gh[pousr]_|github_pat_|AKIA|ASIA|AIza|xox[abprs]-|eyJ)/;

/** A North American number: "+1 415 555 2671" or "(415) 555-2671". */
const US_PHONE_RE = /^(?:\+1[\s.-]?\(?[2-9]\d{2}|\([2-9]\d{2}\)|[2-9]\d{2}[\s.-][2-9]\d{2}[\s.-]\d{4}$)/;

export function pick<T>(list: readonly T[]): T {
  return list[randomInt(list.length)];
}

function digits(n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += String(randomInt(10));
  return s;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/** Compute the Luhn check digit for a payload of digits. */
export function luhnCheckDigit(payload: string): string {
  let sum = 0;
  let double = true;
  for (let i = payload.length - 1; i >= 0; i--) {
    let d = payload.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return String((10 - (sum % 10)) % 10);
}

/** Pour new digits into the original's layout, keeping spaces, dashes and other separators. */
function reshapeDigits(original: string, newDigits: string): string {
  let i = 0;
  return original.replace(/\d/g, () => newDigits[i++] ?? '0');
}

function matchCase(original: string, fake: string): string {
  if (original.length > 1 && original === original.toUpperCase() && /\p{L}/u.test(original)) return fake.toUpperCase();
  if (original === original.toLowerCase() && /\p{L}/u.test(original)) return fake.toLowerCase();
  return fake;
}

export class FakeFactory {
  private counters = new Map<string, number>();

  constructor(private readonly isTaken: (candidate: string) => boolean) {}

  /** Try a generator up to 500 times until it produces a value nobody is using. */
  private unique(gen: () => string): string {
    for (let i = 0; i < 500; i++) {
      const c = gen();
      if (!this.isTaken(c)) return c;
    }
    throw new Error('mirage: could not generate a unique fake value (vault too full?)');
  }

  /** Sequential values (MIRAGE_SECRET_1, srv2 …) that skip anything already taken. */
  private sequential(key: string, make: (n: number) => string): string {
    let n = this.counters.get(key) ?? 1;
    for (let i = 0; i < 100_000; i++, n++) {
      const c = make(n);
      if (!this.isTaken(c)) {
        this.counters.set(key, n + 1);
        return c;
      }
    }
    throw new Error('mirage: could not generate a unique sequential fake');
  }

  firstName(): string {
    return this.unique(() => pick(FIRST_NAMES));
  }

  surname(): string {
    return this.unique(() => pick(SURNAMES));
  }

  fake(type: EntityType, original: string): string {
    switch (type) {
      case 'PERSON': {
        const words = original.split(/\s+/);
        if (words.length === 1) return this.firstName();
        return this.unique(() => [pick(FIRST_NAMES), ...words.slice(1).map(() => pick(SURNAMES))].join(' '));
      }
      case 'PLACE':
        return this.place(original);
      case 'ORG':
        return this.org(original);
      case 'EMAIL':
        return this.unique(() => `${pick(FIRST_NAMES)}.${pick(SURNAMES)}${pad(randomInt(100), 2)}@example.com`.toLowerCase());
      case 'PHONE':
        return this.phone(original);
      case 'POSTCODE':
        if (/^\d{5}(?:-\d{4})?$/.test(original)) return this.unique(() => fakeZip(original));
        return this.unique(() => {
          const area = pick(['QX', 'QZ', 'XQ', 'XZ']);
          const letters = 'ABDEFGHJLNPQRSTUWXYZ';
          const inward = `${randomInt(10)}${pick([...letters])}${pick([...letters])}`;
          return `${area}${randomInt(1, 100)}${original.includes(' ') ? ' ' : ''}${inward}`;
        });
      case 'ADDRESS':
        return this.street(original);
      case 'CARD':
        return this.unique(() => {
          const len = original.replace(/\D/g, '').length;
          const payload = '4000' + digits(Math.max(0, len - 5));
          return reshapeDigits(original, payload + luhnCheckDigit(payload));
        });
      case 'IBAN':
        return this.unique(() => {
          const raw = `GB00MRGE${digits(14)}`;
          return /\s/.test(original) ? raw.replace(/(.{4})(?=.)/g, '$1 ') : raw;
        });
      case 'ACCOUNT':
        return this.unique(() => reshapeDigits(original, digits(original.replace(/\D/g, '').length)));
      case 'NINO':
        return this.unique(() => {
          const spaced = /\s/.test(original);
          const d = [pad(randomInt(100), 2), pad(randomInt(100), 2), pad(randomInt(100), 2)];
          const suffix = pick(['A', 'B', 'C', 'D']);
          return spaced ? `QQ ${d.join(' ')} ${suffix}` : `QQ${d.join('')}${suffix}`;
        });
      case 'SSN':
        return this.unique(() => fakeSsn(original));
      case 'NATIONAL_ID':
        return this.unique(() => fakeNationalId(original));
      case 'IP':
        if (original.includes(':')) {
          return this.unique(() => `2001:db8::${randomInt(1, 0xffff).toString(16)}`);
        }
        return this.unique(() => `${pick(['192.0.2', '198.51.100', '203.0.113'])}.${randomInt(1, 255)}`);
      case 'HOST':
        return this.sequential('HOST', (n) => `srv${n}.example.internal`);
      case 'SECRET':
        return this.secret(original);
      case 'CUSTOM':
        return this.sequential('CUSTOM', (n) => `REDACTED_${n}`);
    }
  }

  /** "verity.uttley" → "verity.uttley78@example.com", with a suffix nobody is using. */
  emailFor(local: string): string {
    return this.unique(() => `${local}${pad(randomInt(100), 2)}@example.com`);
  }

  private place(original: string): string {
    const name = () => pick(PLACE_START) + pick(PLACE_END);
    const hyphen = original.match(/^[^-]+-(on|upon|under|le|by|in|en|cum|super|next|juxta|sub|over|at|the|de|la|sur)-/i);
    if (hyphen) return this.unique(() => `${name()}-${hyphen[1]}-${pick(RIVERS)}`);
    const words = original.split(/\s+/);
    if (words.length >= 2) return this.unique(() => `${pick(PLACE_PREFIXES)} ${name()}`);
    return this.unique(() => matchCase(original, name()));
  }

  /** "Orchard Close" → "Thornbury Close": an invented name, the same street type. */
  private street(original: string): string {
    const words = original.split(/[ \t]+/);
    const type = words[words.length - 1];
    return this.unique(() => matchCase(words.slice(0, -1).join(' '), pick(PLACE_START) + pick(PLACE_END)) + ' ' + type);
  }

  /**
   * Put a house number or flat in front of an address that already has a fake: "14 " +
   * "Thornbury Close" → "27 Thornbury Close". Every number keeps its length and letter suffix.
   */
  houseOnStreet(house: string, fakeStreet: string): string {
    return this.unique(() => house.replace(/\d+/g, (n) => String(randomInt(1, 10)) + digits(n.length - 1)) + fakeStreet);
  }

  private org(original: string): string {
    const of = original.match(OF_ORG_RE);
    if (of) {
      const [, generic = '', lead, institution, tail] = of;
      const place = () => pick(PLACE_START) + pick(PLACE_END);
      // "London School of Economics": the place is in front, the subject after "of" can stay.
      if (lead) return this.unique(() => `${generic}${place()} ${institution} of ${tail}`);
      // "University of Warwick", "University of the Arts": the name after "of" is replaced.
      return this.unique(() => `${generic}${institution} of ${place()}`);
    }
    const suffix = original.match(LEGAL_SUFFIX_RE)?.[1];
    if (suffix && INSTITUTION_SUFFIX.has(suffix)) return this.unique(() => `${pick(ORG_START)} ${suffix}`);
    if (suffix) return this.unique(() => `${pick(ORG_START)} ${pick(ORG_END)} ${suffix}`);
    return this.unique(() => `${pick(ORG_START)} ${pick(ORG_END)}`);
  }

  private phone(original: string): string {
    const trimmed = original.trim();
    if (US_PHONE_RE.test(trimmed)) return this.unique(() => fakeUsPhone(original));
    const intl = trimmed.startsWith('+');
    const national = intl
      ? trimmed.startsWith('+44')
        ? '0' + trimmed.replace(/\D/g, '').slice(2).replace(/^0/, '')
        : '07' // other countries: use the UK fiction mobile range
      : trimmed.replace(/\D/g, '');
    const mobile = national.startsWith('07');
    return this.unique(() => {
      const n = pad(randomInt(1000), 3);
      if (mobile) return intl ? `+44 7700 900${n}` : `07700 900${n}`;
      return intl ? `+44 1632 960${n}` : `01632 960${n}`;
    });
  }

  private secret(original: string): string {
    const pem = original.match(/^-----BEGIN ((?:[A-Z]+ )*PRIVATE KEY)-----/);
    if (pem) {
      return this.sequential('KEY', (n) => `-----BEGIN ${pem[1]}-----\n[MIRAGE_KEY_${n}]\n-----END ${pem[1]}-----`);
    }
    const prefix = original.match(SECRET_PREFIX_RE)?.[0] ?? '';
    return this.sequential('SECRET', (n) => `${prefix}MIRAGE_SECRET_${n}`);
  }
}
