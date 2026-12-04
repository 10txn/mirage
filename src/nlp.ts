import nlp from 'compromise';
import type { EntityType } from './types.js';

export interface NlpMatch {
  type: Extract<EntityType, 'PERSON' | 'PLACE' | 'ORG'>;
  value: string;
}

/**
 * First names that are usually ordinary English words. A single word from this
 * set is never redacted on its own ("will", "May", "Mark my words").
 */
export const COMMON_WORDS = new Set(
  [
    'will', 'may', 'june', 'april', 'august', 'january', 'bill', 'mark', 'rose', 'grace',
    'hope', 'joy', 'dawn', 'summer', 'autumn', 'winter', 'rich', 'frank', 'pat', 'art',
    'ray', 'jack', 'sue', 'chase', 'hunter', 'page', 'lane', 'drew', 'don', 'guy', 'reed',
    'brown', 'green', 'white', 'black', 'gray', 'grey', 'young', 'king', 'hill', 'wood',
    'stone', 'rob', 'sky', 'faith', 'iris', 'ivy', 'holly', 'heather', 'violet', 'lily',
    'daisy', 'ruby', 'amber', 'jade', 'pearl', 'crystal', 'olive', 'robin', 'jay', 'wren',
    'river', 'storm', 'rain', 'cliff', 'dale', 'glen', 'forest', 'long', 'short', 'little',
    'bush', 'field', 'ford', 'marsh', 'brook', 'banks', 'bird', 'fox', 'wolf', 'lamb',
    'bell', 'case', 'cash', 'gold', 'silver', 'sterling', 'hall', 'church', 'west',
    'north', 'south', 'east', 'major', 'noble', 'love', 'sunny', 'honey', 'candy',
    'cherry', 'penny', 'sandy', 'buck', 'hunt', 'win', 'hazel', 'basil', 'sage', 'clay',
    'flint', 'heath', 'moss', 'park', 'snow', 'frost', 'day', 'knight', 'well', 'sharp',
    'hardy', 'friend', 'good', 'best', 'kind', 'happy', 'cook', 'price', 'miles',
  ].map((w) => w.toLowerCase()),
);

/** Brands, products, countries, regions and weekdays that are never redacted. */
export const DEFAULT_ALLOW = new Set(
  [
    // Brands / products
    'Google', 'Gmail', 'YouTube', 'Microsoft', 'Apple', 'Amazon', 'Meta', 'Facebook',
    'Instagram', 'WhatsApp', 'Twitter', 'X', 'LinkedIn', 'TikTok', 'Reddit', 'GitHub',
    'GitLab', 'Bitbucket', 'OpenAI', 'ChatGPT', 'GPT', 'Anthropic', 'Claude', 'Gemini',
    'Copilot', 'Mistral', 'Llama', 'Perplexity', 'Discord', 'Slack', 'Zoom', 'Teams',
    'Notion', 'Figma', 'Vercel', 'Netlify', 'Cloudflare', 'Supabase', 'Firebase', 'Heroku',
    'Stripe', 'PayPal', 'AWS', 'Azure', 'GCP', 'Docker', 'Kubernetes', 'Linux', 'Ubuntu',
    'Debian', 'Arch', 'Windows', 'macOS', 'iOS', 'Android', 'iPhone', 'iPad', 'Mac',
    'MacBook', 'Chrome', 'Firefox', 'Safari', 'Edge', 'Node', 'Node.js', 'npm', 'React',
    'Python', 'TypeScript', 'JavaScript', 'Rust', 'Go', 'Java', 'PostgreSQL', 'Postgres',
    'MySQL', 'Redis', 'MongoDB', 'SQLite', 'Excel', 'Word', 'Outlook', 'Office', 'Spotify',
    'Netflix', 'Uber', 'Airbnb', 'Tesla', 'Samsung', 'Nvidia', 'Intel', 'AMD', 'IBM',
    'Oracle', 'Salesforce', 'Shopify', 'Dropbox', 'Jira', 'Confluence', 'Trello', 'Asana',
    'Linear', 'Raycast', 'Hyprland', 'Wikipedia', 'BBC', 'NHS', 'HMRC', 'DVLA', 'Ofcom',
    'Royal Mail', 'Bank of England', 'Monzo', 'Revolut', 'Starling', 'Barclays', 'HSBC', 'Lloyds', 'NatWest',
    'Santander', 'Visa', 'Mastercard', 'Amex', 'Tesco', 'Sainsbury', 'Asda', 'Aldi', 'Lidl',
    'Waitrose', 'Ocado', 'Deliveroo', 'Airtable', 'Zapier', 'Canva', 'Adobe', 'Photoshop',
    // Countries / regions
    'UK', 'U.K.', 'United Kingdom', 'Britain', 'Great Britain', 'England', 'Scotland',
    'Wales', 'Northern Ireland', 'Ireland', 'US', 'U.S.', 'USA', 'U.S.A.', 'United States',
    'America', 'EU', 'Europe', 'European Union', 'Canada', 'Australia', 'New Zealand',
    'France', 'Germany', 'Spain', 'Italy', 'Portugal', 'Netherlands', 'Belgium', 'Sweden',
    'Norway', 'Denmark', 'Finland', 'Poland', 'Switzerland', 'Austria', 'Greece', 'India',
    'China', 'Japan', 'Korea', 'Brazil', 'Mexico', 'Africa', 'Asia', 'London',
    // Weekdays / months
    'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
    'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December', 'Christmas', 'Easter',
  ].map((w) => w.toLowerCase()),
);

export const TITLES = ['Mr', 'Mrs', 'Ms', 'Miss', 'Mx', 'Dr', 'Prof', 'Sir', 'Dame', 'Lord', 'Lady', 'Rev', 'Capt', 'Sgt'];

const TITLE_RE = new RegExp(`^(?:(?:${TITLES.join('|')})\\.?\\s+)+`, 'i');
const PUNCT_EDGE_RE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const POSSESSIVE_RE = /['’]s$/i;

/** Normalise a raw compromise match: no possessive, edge punctuation or title. */
export function cleanEntity(raw: string): string {
  let v = raw.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) {
    const before = v;
    v = v.replace(PUNCT_EDGE_RE, '');
    v = v.replace(POSSESSIVE_RE, '');
    v = v.replace(/['’]$/, '');
    v = v.replace(TITLE_RE, '');
    if (v === before) break;
  }
  return v.trim();
}

const SUFFIXES = [
  'Ltd', 'Limited', 'LLC', 'LLP', 'Inc', 'plc', 'PLC', 'Corp', 'Corporation', 'Group',
  'Holdings', 'Analytics', 'Systems', 'Solutions', 'Technologies', 'Labs', 'Consulting',
  'Studios', 'Partners', 'Software', 'Networks', 'Digital', 'Media', 'Services', 'Agency',
  'University', 'College', 'School', 'Council', 'Hospital', 'Bank',
];

const CAP_WORD = "\\p{Lu}[\\p{L}'&-]*";
const ORG_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${CAP_WORD}\\s+){1,4}(?:${SUFFIXES.join('|')})\\.?(?![\\p{L}\\p{N}_])`,
  'gu',
);
/** "University of Warwick", "Royal College of Surgeons", "London School of Economics". */
export const INSTITUTIONS = ['University', 'College', 'School', 'Bank', 'Institute', 'Academy'];
const OF_ORG_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:(?:Royal|National)[ \\t]+)?(?:${CAP_WORD}[ \\t]+)?(?:${INSTITUTIONS.join('|')})[ \\t]+of[ \\t]+(?:the[ \\t]+)?${CAP_WORD}(?:[ \\t]+${CAP_WORD}){0,2}(?![\\p{L}\\p{N}_])`,
  'gu',
);
/** Drop a sentence-opening word ("Then", "Visited") from the front of an "X of Y" match. */
function trimOrgLead(match: string): string {
  const [first, ...rest] = match.split(/[ \t]+/);
  if (INSTITUTIONS.includes(first) || first === 'Royal' || first === 'National') return match;
  return notPartOfName(first) ? rest.join(' ') : match;
}

const HYPHEN_TOWN_RE =
  /(?<![\p{L}\p{N}_])\p{Lu}\p{L}+(?:-(?:on|upon|under|le|by|in|en|cum|super|next|juxta|sub|over|at|the|de|la|sur)-\p{Lu}?\p{L}+)+(?:-\p{L}+)*(?![\p{L}\p{N}_])/gu;

// A capitalised name right after a title, greeting or sign-off: "Mr Smithson", "Dear Priya", "Thanks, Priya".
const NAME_WORD = "\\p{Lu}\\p{Ll}+(?:[-'’]\\p{Lu}?\\p{Ll}+)?";
const NAME_CONTEXT_RE = new RegExp(
  `(?<![\\p{L}])(?:(?:${TITLES.join('|')})\\.?|Dear|Hi|Hello|Hey|Thanks|Thank you|Cheers|Regards|Love|Sincerely|Yours)[,!]?[ \\t]+(${NAME_WORD}(?:[ \\t]+${NAME_WORD})?)(?![\\p{L}])`,
  'gu',
);

/** Words that follow "Hi"/"Thanks" but are not names. */
const NOT_NAMES = new Set([
  'team', 'all', 'everyone', 'everybody', 'there', 'folks', 'guys', 'again', 'both', 'so', 'very', 'for',
  'mate', 'friend', 'friends', 'world', 'sir', 'madam', 'you', 'in', 'advance', 'much',
  'a', 'the', 'and', 'kind', 'best', 'warm', 'warmest', 'many', 'lots', 'claude', 'chatgpt',
  'support', 'customer', 'hiring', 'manager', 'admin', 'colleague', 'colleagues', 'neighbour', 'neighbor',
  'dear', 'hi', 'hello', 'hey', 'thanks', 'regards', 'cheers', 'yours', 'sincerely', 'faithfully',
]);

/** Could this lone capitalised word be part of a name (not a verb, adverb, pronoun…)? */
function nameLike(word: string): boolean {
  const lower = word.toLowerCase();
  if (COMMON_WORDS.has(lower) || DEFAULT_ALLOW.has(lower) || NOT_NAMES.has(lower)) return false;
  if (TITLES.some((t) => t.toLowerCase() === lower)) return false;
  const w = nlp(word);
  return w.has('#Noun') && !w.has('(#Pronoun|#Verb|#Adverb|#Determiner|#Preposition|#Conjunction|#Adjective|#Value|#Date)');
}

/** Is this capitalised word a verb, adverb… that only starts the sentence ("Visited Mill Lane")? */
export function notPartOfName(word: string): boolean {
  return nlp(word).has('(#Verb|#Adverb|#Pronoun|#Determiner|#Preposition|#Conjunction)');
}

/** Grow a person match by one name-like capitalised word on each side, on the same line. */
function widenName(text: string, name: string, isOther: (w: string) => boolean): string[] {
  const out = new Set<string>();
  const re = new RegExp(
    `(?:(${NAME_WORD})[ \\t]+)?(?<![\\p{L}])${escapeRe(name)}(?![\\p{L}])(?:[ \\t]+(${NAME_WORD}))?`,
    'gu',
  );
  for (const m of text.matchAll(re)) {
    const ok = (w: string | undefined): w is string => !!w && !isOther(w) && nameLike(w);
    const before = ok(m[1]) ? m[1] + ' ' : '';
    const after = ok(m[2]) && name.split(' ').length < 3 ? ' ' + m[2] : '';
    if (before || after) out.add(before + name + after);
  }
  return [...out];
}

function isCapitalised(v: string): boolean {
  return /^\p{Lu}/u.test(v);
}

/** Expand a (possibly truncated) match to the full letters-and-hyphens token in the text. */
function expandInText(text: string, value: string): string[] {
  const out: string[] = [];
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/-+$/, '');
  if (!escaped) return out;
  const re = new RegExp(`(?<![\\p{L}-])${escaped}[\\p{L}-]*`, 'gu');
  for (const m of text.matchAll(re)) {
    const v = m[0].replace(/-+$/, '');
    // "Stratford-upon-Avon" yes, "London-based" no: a town's last segment is capitalised.
    out.push(/-\p{Ll}[\p{L}]*$/u.test(v) ? value.replace(/-+$/, '') : v);
  }
  return out;
}

function isAllowed(v: string, allow: ReadonlySet<string>): boolean {
  const lower = v.toLowerCase();
  return DEFAULT_ALLOW.has(lower) || allow.has(lower);
}

function keepable(v: string): boolean {
  if (v.length < 2 || !isCapitalised(v)) return false;
  if (/\d/.test(v)) return false;
  const words = v.split(/\s+/);
  if (words.length === 1 && COMMON_WORDS.has(v.toLowerCase())) return false;
  if (TITLES.some((t) => t.toLowerCase() === v.toLowerCase().replace(/\.$/, ''))) return false;
  return true;
}

/** Find people, places and organisations with compromise plus a few regexes. */
export function detectEntities(text: string, allow: ReadonlySet<string> = new Set()): NlpMatch[] {
  const doc = nlp(text);
  const found: NlpMatch[] = [];
  const seen = new Set<string>();
  const push = (type: NlpMatch['type'], raw: string) => {
    // compromise glues lists together ("Google, Microsoft, GitHub"): judge each item alone.
    const parts = raw.split(/\s*[,;]\s*/).filter(Boolean);
    if (parts.length > 1) {
      for (const part of parts) push(type, part);
      return;
    }
    const v = cleanEntity(raw);
    if (!keepable(v) || isAllowed(v, allow)) return;
    const key = `${type}:${v}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ type, value: v });
  };

  // Organisations first, so "Bluewater Analytics" is an ORG rather than a person.
  for (const m of text.matchAll(OF_ORG_RE)) push('ORG', trimOrgLead(m[0]));
  for (const m of text.matchAll(ORG_RE)) push('ORG', m[0]);
  for (const raw of doc.organizations().out('array') as string[]) push('ORG', raw);

  for (const m of text.matchAll(HYPHEN_TOWN_RE)) push('PLACE', m[0]);
  for (const raw of doc.places().out('array') as string[]) {
    const v = cleanEntity(raw);
    if (!v) continue;
    const expanded = expandInText(text, v);
    if (expanded.length === 0) push('PLACE', v);
    for (const e of expanded) push('PLACE', e);
  }

  for (const raw of doc.people().out('array') as string[]) {
    const v = cleanEntity(raw.split(/\s*[,;]\s*/)[0] ?? '');
    push('PERSON', raw);
    // compromise often keeps only the surname of an unfamiliar name ("Priya Patel" -> "Patel").
    const isOther = (w: string) => found.some((f) => f.type !== 'PERSON' && f.value.split(/[\s-]+/).includes(w));
    if (v) for (const wider of widenName(text, v, isOther)) push('PERSON', wider);
  }
  for (const m of text.matchAll(NAME_CONTEXT_RE)) {
    // Drop a trailing word that is really the next sentence's verb or a common word ("Hi Priya Thanks").
    const words = m[1].split(/\s+/);
    const weak = (w: string) => COMMON_WORDS.has(w.toLowerCase()) || DEFAULT_ALLOW.has(w.toLowerCase()) || NOT_NAMES.has(w.toLowerCase());
    while (words.length > 1 && weak(words[words.length - 1])) words.pop();
    if (NOT_NAMES.has(words[0].toLowerCase())) continue;
    push('PERSON', words.join(' '));
  }

  // A person or org fragment inside a larger org/place match is not its own entity
  // ("Priya" in "Priya Analytics", "Avon" in "Stratford-upon-Avon").
  // A shorter person match inside a longer one ("Patel" in "Priya Patel") is covered by the
  // per-word mapping of the longer one, and would otherwise get a first-name fake.
  const within = (inner: string, outer: string) =>
    inner !== outer && new RegExp(`(?<![\\p{L}])${escapeRe(inner)}(?![\\p{L}])`, 'u').test(outer);
  const containers = found.filter((f) => f.type !== 'PERSON').map((f) => f.value);
  const people = found.filter((f) => f.type === 'PERSON').map((f) => f.value);
  return found.filter((f) => {
    if (f.type === 'PLACE') return true;
    if (containers.some((c) => within(f.value, c))) return false;
    return f.type !== 'PERSON' || !people.some((p) => within(f.value, p));
  });
}

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
