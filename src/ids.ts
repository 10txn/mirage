import { randomInt } from 'node:crypto';

/**
 * Validators and safe fakes for national identifiers outside the UK.
 *
 * Fakes must never belong to a real person:
 * - US SSNs use area 666, which the SSA never issues.
 * - US ITINs use group 93, which the IRS never issues (ITIN groups are 50–65, 70–88, 90–92, 94–99).
 * - The EU IDs have no published fiction range, so their fakes get a deliberately wrong check
 *   digit or letter. Every real ID has a correct one, so a fake can't be anyone's ID.
 */

export type NationalIdKind = 'steuer-id' | 'nir' | 'dni' | 'nie' | 'bsn' | 'ppsn';

const digitsOnly = (v: string) => v.replace(/\D/g, '');

function randomDigits(n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += String(randomInt(10));
  return s;
}

/** Pour new characters into the original's layout, keeping spaces, dots and dashes. */
function reshape(original: string, chars: string): string {
  let i = 0;
  return original.replace(/[0-9A-Za-z]/g, () => chars[i++] ?? '0');
}

// ---------------------------------------------------------------------------
// United States

/** SSN: area not 000, 666 or 900–999; group not 00; serial not 0000. */
export function ssnValid(value: string): boolean {
  const d = digitsOnly(value);
  if (d.length !== 9) return false;
  const area = Number(d.slice(0, 3));
  if (area === 0 || area === 666 || area >= 900) return false;
  if (d.slice(3, 5) === '00' || d.slice(5) === '0000') return false;
  return true;
}

/** ITIN: starts with 9, group in 50–65, 70–88, 90–92 or 94–99. */
export function itinValid(value: string): boolean {
  const d = digitsOnly(value);
  if (d.length !== 9 || d[0] !== '9') return false;
  const g = Number(d.slice(3, 5));
  return (g >= 50 && g <= 65) || (g >= 70 && g <= 88) || (g >= 90 && g <= 92) || g >= 94;
}

export function fakeSsn(original: string): string {
  const itin = digitsOnly(original)[0] === '9';
  const group = itin ? '93' : String(randomInt(1, 100)).padStart(2, '0');
  const area = itin ? '9' + randomDigits(2) : '666';
  const serial = String(randomInt(1, 10000)).padStart(4, '0');
  return reshape(original, area + group + serial);
}

/** ZIP codes 000xx are not assigned to any area. */
export function fakeZip(original: string): string {
  const plus4 = digitsOnly(original).length === 9 ? randomDigits(4) : '';
  return reshape(original, '000' + String(randomInt(1, 100)).padStart(2, '0') + plus4);
}

const US_AREA_CODES = ['201', '206', '212', '303', '312', '404', '415', '503', '617', '702', '713', '808', '917'];

/** US numbers 555-0100 to 555-0199 are reserved for fiction. */
export function fakeUsPhone(original: string): string {
  const country = original.trim().startsWith('+') ? '1' : '';
  const area = US_AREA_CODES[randomInt(US_AREA_CODES.length)];
  return reshape(original, country + area + '55501' + randomDigits(2));
}

// ---------------------------------------------------------------------------
// Germany: Steuerliche Identifikationsnummer (11 digits, ISO 7064 MOD 11,10)

function steuerCheckDigit(first10: string): number {
  let product = 10;
  for (const ch of first10) {
    let sum = (Number(ch) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  const check = 11 - product;
  return check === 10 ? 0 : check;
}

export function steuerIdValid(value: string): boolean {
  const d = digitsOnly(value);
  if (d.length !== 11 || d[0] === '0') return false;
  const first10 = d.slice(0, 10);
  // Exactly one digit repeats (twice, or three times but not all in a row); the rest appear once.
  const counts = new Map<string, number>();
  for (const ch of first10) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  const repeated = [...counts.entries()].filter(([, n]) => n > 1);
  if (repeated.length !== 1 || repeated[0][1] > 3) return false;
  if (repeated[0][1] === 3 && first10.includes(repeated[0][0].repeat(3))) return false;
  return steuerCheckDigit(first10) === Number(d[10]);
}

export function fakeSteuerId(original: string): string {
  // Any check digit except the right one.
  const head = String(randomInt(1, 10)) + randomDigits(9);
  const wrong = (steuerCheckDigit(head) + randomInt(1, 10)) % 10;
  return reshape(original, head + wrong);
}

// ---------------------------------------------------------------------------
// France: NIR / numéro de sécurité sociale (13 characters + 2-digit key)

function nirKey(first13: string): number {
  const numeric = first13.toUpperCase().replace('2A', '19').replace('2B', '18');
  return 97 - Number(BigInt(numeric) % 97n);
}

export function nirValid(value: string): boolean {
  const v = value.replace(/[\s.-]/g, '').toUpperCase();
  if (!/^[12]\d{4}(?:\d{2}|2[AB])\d{8}$/.test(v)) return false;
  return nirKey(v.slice(0, 13)) === Number(v.slice(13));
}

export function fakeNir(original: string): string {
  const dept = String(randomInt(1, 96)).padStart(2, '0');
  const head =
    String(randomInt(1, 3)) +
    String(randomInt(100)).padStart(2, '0') +
    String(randomInt(1, 13)).padStart(2, '0') +
    (dept === '20' ? '21' : dept) +
    String(randomInt(1, 991)).padStart(3, '0') +
    String(randomInt(1, 1000)).padStart(3, '0');
  const wrong = ((nirKey(head) + randomInt(1, 97) - 1) % 97) + 1;
  return reshape(original, head + String(wrong).padStart(2, '0'));
}

// ---------------------------------------------------------------------------
// Spain: DNI (8 digits + letter) and NIE (X/Y/Z + 7 digits + letter)

const DNI_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';

function dniNumber(v: string): number {
  return Number(v.replace(/^[XYZ]/, (p) => String('XYZ'.indexOf(p))).slice(0, 8));
}

export function dniValid(value: string): boolean {
  const v = value.replace(/[\s-]/g, '').toUpperCase();
  if (!/^(?:\d{8}|[XYZ]\d{7})[A-Z]$/.test(v)) return false;
  return DNI_LETTERS[dniNumber(v) % 23] === v[8];
}

export function fakeDni(original: string): string {
  const v = original.replace(/[\s-]/g, '').toUpperCase();
  const head = /^[XYZ]/.test(v) ? 'XYZ'[randomInt(3)] + randomDigits(7) : randomDigits(8);
  const wrong = DNI_LETTERS[(dniNumber(head) + randomInt(1, 23)) % 23];
  const fake = head + wrong;
  return original === original.toLowerCase() ? reshape(original, fake.toLowerCase()) : reshape(original, fake);
}

// ---------------------------------------------------------------------------
// Netherlands: BSN (9 digits, "11-proof")

function bsnSum(d: string): number {
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(d[i]) * (9 - i);
  return sum - Number(d[8]);
}

export function bsnValid(value: string): boolean {
  const d = digitsOnly(value);
  return d.length === 9 && !/^0+$/.test(d) && bsnSum(d) % 11 === 0;
}

export function fakeBsn(original: string): string {
  let d: string;
  do d = String(randomInt(1, 10)) + randomDigits(8);
  while (bsnSum(d) % 11 === 0);
  return reshape(original, d);
}

// ---------------------------------------------------------------------------
// Ireland: PPSN (7 digits + check letter + optional second letter)

function ppsnCheck(digits7: string, second = ''): string {
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(digits7[i]) * (8 - i);
  if (second) sum += (second === 'W' ? 0 : second.charCodeAt(0) - 64) * 9;
  const r = sum % 23;
  return r === 0 ? 'W' : String.fromCharCode(64 + r);
}

export function ppsnValid(value: string): boolean {
  const v = value.replace(/\s/g, '').toUpperCase();
  const m = v.match(/^(\d{7})([A-W])([A-IW]?)$/);
  return !!m && ppsnCheck(m[1], m[3]) === m[2];
}

export function fakePpsn(original: string): string {
  const v = original.replace(/\s/g, '').toUpperCase();
  const second = v.length === 9 ? v[8] : '';
  const digits7 = randomDigits(7);
  const right = ppsnCheck(digits7, second);
  let wrong: string;
  do wrong = String.fromCharCode(65 + randomInt(23));
  while (wrong === right);
  return reshape(original, digits7 + wrong + second);
}

// ---------------------------------------------------------------------------

/** Which EU ID a detected value is, judged by its shape and checksum. */
export function nationalIdKind(value: string): NationalIdKind | undefined {
  if (dniValid(value)) return /^[XYZ]/i.test(value.trim()) ? 'nie' : 'dni';
  if (ppsnValid(value)) return 'ppsn';
  if (nirValid(value)) return 'nir';
  if (steuerIdValid(value)) return 'steuer-id';
  if (bsnValid(value)) return 'bsn';
  return undefined;
}

export function fakeNationalId(original: string): string {
  switch (nationalIdKind(original)) {
    case 'dni':
    case 'nie':
      return fakeDni(original);
    case 'ppsn':
      return fakePpsn(original);
    case 'nir':
      return fakeNir(original);
    case 'steuer-id':
      return fakeSteuerId(original);
    case 'bsn':
      return fakeBsn(original);
    default:
      // Custom terms typed as NATIONAL_ID: keep the shape, swap every digit.
      return reshape(original, [...original.replace(/[^0-9A-Za-z]/g, '')].map((c) => (/\d/.test(c) ? String(randomInt(10)) : c)).join(''));
  }
}
