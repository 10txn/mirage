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

export interface Detection {
  type: EntityType;
  value: string;

  source: 'pattern' | 'nlp' | 'custom' | 'model';
}

export type Direction = 'both' | 'restore';

export interface VaultEntry {
  type: EntityType;
  original: string;
  fake: string;
  caseSensitive: boolean;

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

export interface ModelUse {
  used: boolean;
  error?: string;
}

export interface CustomTerm {
  term: string;
  type?: EntityType;
}

export const REGIONS = ['uk', 'us', 'eu'] as const;

export type Region = (typeof REGIONS)[number];

export function isRegion(value: string): value is Region {
  return (REGIONS as readonly string[]).includes(value);
}

export interface MirageConfig {
  customTerms: CustomTerm[];
  allow: string[];
  disable: EntityType[];

  regions?: Region[];

  model?: boolean;

  protect?: string[];

  protectWritten?: string[];
}
