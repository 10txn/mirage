export const ENTITY_TYPES = [
  'PERSON',
  'PLACE',
  'ORG',
  'EMAIL',
  'PHONE',
  'POSTCODE',
  'ADDRESS',
  'CARD',
  'IBAN',
  'ACCOUNT',
  'NINO',
  'SSN',
  'NATIONAL_ID',
  'IP',
  'HOST',
  'SECRET',
  'CUSTOM',
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

export function isEntityType(value: string): value is EntityType {
  return (ENTITY_TYPES as readonly string[]).includes(value);
}

/** Something sensitive found in the input text. */
export interface Detection {
  type: EntityType;
  value: string;
  /** Where it was found ("pattern", "nlp", "custom" or "model"). */
  source: 'pattern' | 'nlp' | 'custom' | 'model';
}

export type Direction = 'both' | 'restore';

export interface VaultEntry {
  type: EntityType;
  original: string;
  fake: string;
  caseSensitive: boolean;
  /** 'both' entries are used to redact and restore; 'restore' entries only to restore. */
  direction: Direction;
}

export interface Replacement {
  type: EntityType;
  original: string;
  fake: string;
  index: number;
}

export interface ReplaceResult {
  text: string;
  replacements: Replacement[];
}

/** Whether the name model ran. `error` says why not, when it's installed but failed. */
export interface ModelUse {
  used: boolean;
  error?: string;
}

export interface CustomTerm {
  term: string;
  type?: EntityType;
}

/** Groups of country-specific detectors. */
export const REGIONS = ['uk', 'us', 'eu'] as const;

export type Region = (typeof REGIONS)[number];

export function isRegion(value: string): value is Region {
  return (REGIONS as readonly string[]).includes(value);
}

export interface MirageConfig {
  customTerms: CustomTerm[];
  allow: string[];
  disable: EntityType[];
  /** Country formats to detect. Undefined means all of them. */
  regions?: Region[];
  /** Use the name model when it's installed. Undefined means yes. */
  model?: boolean;
  /** Project-relative globs agents may only read through mirage (.mirage.json only). */
  protect?: string[];
  /** Files mirage wrote with real details while protection was on (.mirage.json only). */
  protectWritten?: string[];
}
