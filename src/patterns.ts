import { bsnValid, dniValid, itinValid, nirValid, ppsnValid, ssnValid, steuerIdValid } from './ids.js';
import { REGIONS, type EntityType, type Region } from './types.js';

export interface PatternDetector {
  type: EntityType;
  name: string;
  /** Only runs when this region is enabled. Detectors without one always run. */
  region?: Region;
  /** Must have the global flag. */
  regex: RegExp;
  /** Capture group holding the sensitive value (default: whole match). */
  group?: number;
  validate?: (value: string) => boolean;
}

export interface PatternMatch {
  type: EntityType;
  value: string;
  index: number;
}

// ---------------------------------------------------------------------------
// Validators

export function luhnValid(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function ibanValid(value: string): boolean {
  const iban = value.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const chunk = code >= 65 ? String(code - 55) : ch;
    for (const c of chunk) remainder = (remainder * 10 + (c.charCodeAt(0) - 48)) % 97;
  }
  return remainder === 1;
}

function ipv4Allowed(value: string): boolean {
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => p > 255)) return false;
  if (value === '0.0.0.0') return false;
  if (parts[0] === 127 || parts[0] === 255) return false;
  if (parts[0] === 192 && parts[1] === 0 && parts[2] === 2) return false;
  if (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) return false;
  if (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) return false;
  return true;
}

function ipv6Allowed(value: string): boolean {
  const v = value.toLowerCase();
  if (v === '::' || v === '::1') return false;
  if (v.startsWith('2001:db8:') || v.startsWith('2001:0db8:')) return false;
  // Needs at least two colons and a hex digit in more than one group to look like an address.
  const groups = v.split(':').filter(Boolean);
  if (groups.length < 3 && !v.includes('::')) return false;
  if (groups.length < 2) return false;
  // Avoid matching times like 12:30:45.
  if (groups.every((g) => /^\d{1,2}$/.test(g))) return false;
  return true;
}

function nonExampleHost(value: string): boolean {
  return !/(^|\.)example\.internal$/i.test(value);
}

// ---------------------------------------------------------------------------
// Detectors (order matters: earlier detectors win overlaps)

const IPV6 =
  '(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}' +
  '|(?:[0-9a-fA-F]{1,4}:){1,7}:' +
  '|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}' +
  '|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}' +
  '|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}' +
  '|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}' +
  '|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}' +
  '|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6}' +
  '|:(?::[0-9a-fA-F]{1,4}){1,7})';

// NINO: first letter not D,F,I,Q,U,V; second not D,F,I,O,Q,U,V; banned prefixes excluded.
const NINO =
  '\\b(?!BG|GB|NK|KN|TN|NT|ZZ|QQ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\\d{2} ?\\d{2} ?\\d{2} ?[A-D]\\b';

/** Separators allowed between a label and its value: "SSN: ", "BSN is ", "Steuer-ID #". */
const LABEL_GAP = '(?:[\\s:.#=-]|\\b(?:is|was|ist|es|est)\\b)*';

const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME',
  'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
  'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'PR',
  'Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'Florida', 'Georgia',
  'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland',
  'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire',
  'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania',
  'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont', 'Virginia', 'Washington',
  'West Virginia', 'Wisconsin', 'Wyoming', 'Puerto Rico',
];

const US_STATE_CODES = US_STATES.filter((st) => /^[A-Z]{2}$/.test(st));
const US_STATE_NAMES = US_STATES.filter((st) => !/^[A-Z]{2}$/.test(st));
/** State codes that are also common words or abbreviations ("Thanks, OK"): only trusted before a ZIP. */
const AMBIGUOUS_STATE_CODES = new Set(['AL', 'CO', 'DC', 'DE', 'GA', 'HI', 'ID', 'IN', 'LA', 'MA', 'ME', 'MD', 'MS', 'NE', 'OH', 'OK', 'OR', 'PA', 'SC', 'WA']);
const PLAIN_STATE_CODES = US_STATE_CODES.filter((c) => !AMBIGUOUS_STATE_CODES.has(c));
/** Capitalised words that start a sentence or a line but are never part of a city name. */
const NOT_CITY_WORD = [
  ...['The', 'A', 'An', 'In', 'At', 'To', 'From', 'Near', 'Of', 'By', 'For', 'And', 'Or', 'But', 'My', 'Our', 'Your', 'Their'],
  ...['His', 'Her', 'I', 'We', 'You', 'They', 'He', 'She', 'It', 'This', 'That', 'Hi', 'Hello', 'Hey', 'Dear', 'Thanks'],
  ...['Yes', 'No', 'Regards', 'Cheers', 'Sincerely', 'Visit', 'Call', 'Meet', 'Moved', 'Moving', 'Ship', 'Send', 'Mail'],
  ...['Email', 'Contact', 'Located', 'Based', 'Live', 'Lives', 'Living', 'Born', 'Welcome', 'Address', 'Office', 'HQ'],
];
const CITY_WORD = `(?!(?:${NOT_CITY_WORD.join('|')})(?![\\p{L}'’.-]))\\p{Lu}[\\p{L}'’-]*\\.?`;
/**
 * "Austin, TX 78701", "Charlotte, North Carolina", "San Francisco, CA": up to three capitalised
 * words before a state. A state code that is also a word ("OK", "IN") needs a ZIP after it.
 */
const US_CITY_RE = new RegExp(
  `(?<![\\p{L}\\p{N}'’.-])((?:${CITY_WORD}[ \\t]+){0,2}${CITY_WORD})` +
    `(?=,[ \\t]*(?:${US_STATE_NAMES.join('|')}|${PLAIN_STATE_CODES.join('|')})(?![\\p{L}])` +
    `|,?[ \\t]+(?:${US_STATE_NAMES.join('|')}|${US_STATE_CODES.join('|')}),?[ \\t]+\\d{5}(?![\\d]))`,
  'gu',
);

// ---- Street addresses ----

/** Street types that are rarely anything else, so a street needs no house number ("Mill Lane"). */
export const CLEAR_STREET_TYPES = [
  'Road', 'Rd', 'Street', 'Lane', 'Ln', 'Avenue', 'Ave', 'Close', 'Drive', 'Crescent', 'Terrace', 'Gardens', 'Grove', 'Mews',
];
/** Street types that are also ordinary words or surnames: only after a house number ("14 Crown Court"). */
export const NUMBERED_STREET_TYPES = ['St', 'Dr', 'Way', 'Court', 'Place', 'Hill', 'Square', 'Park', 'View', 'Rise', 'Row', 'Walk'];

// "St." is the only word inside a street name that may end in a dot ("St. John's Road"),
// so a match never runs across the end of a sentence.
const STREET_WORD = "(?:St\\.|\\p{Lu}[\\p{L}'’]+(?:-\\p{L}+)*)";
/** "Flat 3, " */
const FLAT_PREFIX = '(?:Flat|Apartment|Apt\\.?|Unit|Suite)[ \\t]+\\d{1,4}[A-Za-z]?,?[ \\t]+';
/** "14 " / "14a " / "14-16 " */
const NUMBER_PREFIX = '\\d{1,4}[A-Za-z]?(?:-\\d{1,4}[A-Za-z]?)?,?[ \\t]+';
/** Everything before the street name: "Flat 3, 14 ". */
const HOUSE_PREFIX = `(?:${FLAT_PREFIX})?${NUMBER_PREFIX}`;
/** Capitalised words that are never part of a street name without a house number. */
const NOT_STREET_START = [
  'The', 'A', 'An', 'Then', 'On', 'At', 'In', 'To', 'From', 'Via', 'Near', 'Off', 'Of', 'By', 'For', 'With', 'Into',
  'Onto', 'Along', 'Past', 'And', 'Or', 'But', 'My', 'Our', 'Your', 'Their', 'His', 'Her', 'Its', 'I', 'We', 'You',
  'They', 'He', 'She', 'It', 'This', 'That', 'Mr', 'Mrs', 'Ms', 'Miss', 'Mx', 'Dr', 'Prof', 'Sir', 'Dame', 'Lord', 'Lady',
];
const STREET_END = '(?![\\p{L}\\p{N}_])';
const STREET_START = '(?<![\\p{L}\\p{N}_.,-])';

const NUMBERED_ADDRESS_RE = new RegExp(
  `${STREET_START}${HOUSE_PREFIX}(?:${STREET_WORD}[ \\t]+){1,3}(?:${[...CLEAR_STREET_TYPES, ...NUMBERED_STREET_TYPES].join('|')})${STREET_END}`,
  'gu',
);
const STREET_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:(?!(?:${NOT_STREET_START.join('|')})\\.?[ \\t])${STREET_WORD}[ \\t]+){1,2}(?:${CLEAR_STREET_TYPES.join('|')})${STREET_END}`,
  'gu',
);

const ADDRESS_PARTS_RE = new RegExp(`^(${FLAT_PREFIX})?(${NUMBER_PREFIX})?(.+)$`, 'u');

/** Split an address into its flat ("Flat 3, "), house number ("14 ") and street ("Orchard Close"). */
export function splitAddress(value: string): { flat: string; number: string; street: string } {
  const m = value.match(ADDRESS_PARTS_RE);
  return { flat: m?.[1] ?? '', number: m?.[2] ?? '', street: m?.[3] ?? value };
}

export const DETECTORS: PatternDetector[] = [
  // ---- Secrets ----
  {
    type: 'SECRET',
    name: 'pem-private-key',
    regex:
      /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g,
  },
  {
    type: 'SECRET',
    name: 'jwt',
    regex: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
  },
  { type: 'SECRET', name: 'stripe', regex: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g },
  { type: 'SECRET', name: 'anthropic', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { type: 'SECRET', name: 'openai-project', regex: /\bsk-proj-[A-Za-z0-9_-]{20,}/g },
  { type: 'SECRET', name: 'openai', regex: /\bsk-[A-Za-z0-9]{20,}\b/g },
  { type: 'SECRET', name: 'github', regex: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g },
  { type: 'SECRET', name: 'github-pat', regex: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g },
  { type: 'SECRET', name: 'aws-access-key', regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { type: 'SECRET', name: 'google-api-key', regex: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  { type: 'SECRET', name: 'slack', regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  {
    type: 'SECRET',
    name: 'discord-bot',
    regex: /\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40}\b/g,
  },
  {
    type: 'SECRET',
    name: 'generic-assignment',
    regex:
      /\b(?:api[_-]?key|apikey|secret|token|password|passwd|pwd)\b["']?\s*[:=]\s*["']?([^\s"'`,;]{8,})/gi,
    group: 1,
  },

  // ---- Contact ----
  {
    type: 'EMAIL',
    name: 'email',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
  },
  {
    type: 'PHONE',
    name: 'uk-phone',
    region: 'uk',
    // 07…, 01…, 02… or +44 (0)…, then digits with optional single spaces/dashes.
    regex: /(?<![\d+])(?:\+44\s?(?:\(0\)\s?)?|0)[127](?:[\s-]?\d){8,9}(?![\d])/g,
    validate: (v) => {
      const d = v.replace(/\D/g, '');
      const national = '0' + (v.trim().startsWith('+') ? d.slice(2) : d).replace(/^0+/, '');
      return national.length >= 10 && national.length <= 11;
    },
  },
  {
    type: 'PHONE',
    name: 'us-phone',
    region: 'us',
    // (415) 555-2671, 415-555-2671, 415.555.2671, +1 415 555 2671. Bare digit runs are left alone.
    regex: /(?<![\w+])(?:\+1[\s.-]?)?(?:\([2-9]\d{2}\)\s?|[2-9]\d{2}[\s.-])[2-9]\d{2}[\s.-]\d{4}(?![\w-])/g,
  },
  {
    type: 'PHONE',
    name: 'intl-phone',
    regex: /(?<![\w+])\+(?!44)[1-9]\d{0,3}(?:[\s.-]?\(?\d{1,4}\)?){2,5}(?!\d)/g,
    validate: (v) => {
      const n = v.replace(/\D/g, '').length;
      return n >= 8 && n <= 15;
    },
  },

  // ---- UK identifiers ----
  {
    type: 'POSTCODE',
    name: 'uk-postcode',
    region: 'uk',
    regex: /\b(?:GIR ?0AA|[A-PR-UWYZ](?:\d[A-HJKPSTUW\d]?|[A-HK-Y]\d[ABEHMNPRV-Y\d]?) ?\d[ABD-HJLNP-UW-Z]{2})\b/g,
  },
  { type: 'NINO', name: 'uk-nino', region: 'uk', regex: new RegExp(NINO, 'g') },
  { type: 'ADDRESS', name: 'uk-numbered-address', regex: NUMBERED_ADDRESS_RE },
  { type: 'ADDRESS', name: 'uk-street', regex: STREET_RE },

  // ---- US identifiers ----
  {
    type: 'SSN',
    name: 'us-ssn-labelled',
    region: 'us',
    regex: new RegExp(`\\b(?:SSN|SSN#|social security(?: number| no\\.?| #)?|ITIN|TIN)${LABEL_GAP}(\\d{3}[- ]?\\d{2}[- ]?\\d{4})(?![\\d-])`, 'gi'),
    group: 1,
    validate: (v) => ssnValid(v) || itinValid(v),
  },
  {
    type: 'SSN',
    name: 'us-ssn',
    region: 'us',
    regex: /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g,
    validate: (v) => ssnValid(v) || itinValid(v),
  },
  {
    type: 'PLACE',
    name: 'us-city',
    region: 'us',
    regex: US_CITY_RE,
    group: 1,
  },
  {
    type: 'POSTCODE',
    name: 'us-zip',
    region: 'us',
    // Only after a state, so ordinary five-digit numbers are left alone: "Austin, TX 78701".
    regex: new RegExp(`(?<![\\p{L}])(?:${US_STATES.join('|')}),?[ \\t]+(\\d{5}(?:-\\d{4})?)(?![\\d-])`, 'gu'),
    group: 1,
  },

  // ---- EU national IDs ----
  {
    type: 'NATIONAL_ID',
    name: 'fr-nir',
    region: 'eu',
    regex: /(?<![\w-])[12] ?\d{2} ?\d{2} ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}(?![\w-])/gi,
    validate: nirValid,
  },
  {
    type: 'NATIONAL_ID',
    name: 'de-steuer-id-labelled',
    region: 'eu',
    regex: new RegExp(
      `\\b(?:Steuer-?ID|Steuer-?IdNr\\.?|Steueridentifikationsnummer|Identifikationsnummer|IdNr\\.?)${LABEL_GAP}(\\d{2} ?\\d{3} ?\\d{3} ?\\d{3})(?!\\d)`,
      'gi',
    ),
    group: 1,
    validate: steuerIdValid,
  },
  {
    type: 'NATIONAL_ID',
    name: 'de-steuer-id',
    region: 'eu',
    // Unlabelled, only in the spaced form printed on letters: "65 929 970 489".
    regex: /(?<![\d.,-] ?)[1-9]\d \d{3} \d{3} \d{3}(?! ?\d|[.,-]\d)/g,
    validate: steuerIdValid,
  },
  {
    type: 'NATIONAL_ID',
    name: 'es-dni-nie',
    region: 'eu',
    regex: /(?<![\w-])(?:\d{8}|[XYZ]\d{7})-?[A-Z](?![\w-])/gi,
    validate: dniValid,
  },
  {
    type: 'NATIONAL_ID',
    name: 'nl-bsn',
    region: 'eu',
    // A random nine-digit number passes the BSN check one time in eleven, so a label is required.
    regex: new RegExp(`\\b(?:BSN|burgerservicenummer|sofinummer)${LABEL_GAP}(\\d{3}[. ]?\\d{3}[. ]?\\d{3})(?![\\d.])`, 'gi'),
    group: 1,
    validate: bsnValid,
  },
  {
    type: 'NATIONAL_ID',
    name: 'ie-ppsn',
    region: 'eu',
    regex: /(?<![\w-])\d{7} ?[A-W][A-IW]?(?![\w-])/gi,
    validate: ppsnValid,
  },

  // ---- Financial ----
  {
    type: 'IBAN',
    name: 'iban',
    regex: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g,
    validate: ibanValid,
  },
  {
    type: 'CARD',
    name: 'card',
    regex: /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g,
    validate: luhnValid,
  },
  {
    type: 'ACCOUNT',
    name: 'sort-code',
    region: 'uk',
    regex: /\bsort[\s-]?code\b(?:[\s:.#=-]|\b(?:is|was|of)\b)*(\d{2}-\d{2}-\d{2})\b/gi,
    group: 1,
  },
  {
    type: 'ACCOUNT',
    name: 'account-number',
    regex: /\b(?:account|acct|a\/c)\.?\s*(?:number|no\.?|num|#)?(?:[\s:.#=-]|\b(?:is|was|of)\b)*(\d{8})\b/gi,
    group: 1,
  },

  // ---- Network ----
  {
    type: 'IP',
    name: 'ipv4',
    regex: /(?<![\d.])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?![\d.]*\d)/g,
    validate: ipv4Allowed,
  },
  {
    type: 'IP',
    name: 'ipv6',
    regex: new RegExp(`(?<![0-9A-Za-z:])${IPV6}(?![0-9A-Za-z:])`, 'g'),
    validate: ipv6Allowed,
  },
  {
    type: 'HOST',
    name: 'internal-host',
    regex:
      /\b(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:local|lan|internal|intranet|corp|home\.arpa|localdomain)\b/gi,
    validate: nonExampleHost,
  },
];

/**
 * Run every regex detector over the text. Overlapping matches are resolved in
 * favour of the detector listed first, so a secret that contains digits never
 * also shows up as a card number.
 */
export function detectPatterns(
  text: string,
  disabled: ReadonlySet<EntityType> = new Set(),
  regions: readonly Region[] = REGIONS,
): PatternMatch[] {
  const claimed: Array<[number, number]> = [];
  const overlaps = (start: number, end: number) => claimed.some(([s, e]) => start < e && end > s);
  const out: PatternMatch[] = [];

  for (const det of DETECTORS) {
    if (disabled.has(det.type)) continue;
    if (det.region && !regions.includes(det.region)) continue;
    det.regex.lastIndex = 0;
    for (const m of text.matchAll(det.regex)) {
      const value = det.group ? m[det.group] : m[0];
      if (!value) continue;
      const index = (m.index ?? 0) + (det.group ? m[0].indexOf(value) : 0);
      if (det.validate && !det.validate(value)) continue;
      const end = index + value.length;
      if (overlaps(index, end)) continue;
      claimed.push([index, end]);
      out.push({ type: det.type, value, index });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}
