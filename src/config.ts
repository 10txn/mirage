import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isEntityType, isRegion, type EntityType, type MirageConfig } from './types.js';
import { ensurePrivateDir, mirageHome, writePrivateFile } from './vault.js';

export function emptyConfig(): MirageConfig {
  return { customTerms: [], allow: [], disable: [] };
}

export function globalConfigPath(): string {
  return join(mirageHome(), 'config.json');
}

export function localConfigPath(cwd = process.cwd()): string {
  return join(cwd, '.mirage.json');
}

function stringList(r: Record<string, unknown>, key: string): string[] {
  const v = r[key];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`"${key}" must be a list of paths`);
  return [...new Set((v as string[]).map((x) => x.trim()).filter(Boolean))];
}

function normalise(raw: unknown, scope: 'global' | 'local' = 'local'): MirageConfig {
  const cfg = emptyConfig();
  if (!raw || typeof raw !== 'object') return cfg;
  const r = raw as Record<string, unknown>;
  for (const key of ['protect', 'protectWritten'] as const) {
    if (r[key] === undefined) continue;
    if (scope === 'global') throw new Error(`"${key}" only works in a project's .mirage.json, not the global config`);
    cfg[key] = stringList(r, key);
  }
  if (Array.isArray(r.customTerms)) {
    for (const t of r.customTerms) {
      if (typeof t === 'string' && t.trim()) cfg.customTerms.push({ term: t.trim() });
      else if (t && typeof t === 'object' && typeof (t as { term?: unknown }).term === 'string') {
        const term = (t as { term: string }).term.trim();
        const type = (t as { type?: unknown }).type;
        if (!term) continue;
        cfg.customTerms.push(typeof type === 'string' && isEntityType(type) ? { term, type } : { term });
      }
    }
  }
  if (Array.isArray(r.allow)) cfg.allow = r.allow.filter((a): a is string => typeof a === 'string' && !!a.trim());
  if (Array.isArray(r.disable)) cfg.disable = r.disable.filter((d): d is EntityType => typeof d === 'string' && isEntityType(d));
  if (Array.isArray(r.regions)) {
    const bad = r.regions.filter((g) => typeof g !== 'string' || !isRegion(g.toLowerCase()));
    if (bad.length) throw new Error(`Unknown region ${JSON.stringify(bad[0])}: use "uk", "us" or "eu"`);
    cfg.regions = [...new Set((r.regions as string[]).map((g) => g.toLowerCase()))].filter(isRegion);
  }
  if (r.model !== undefined) {
    if (typeof r.model !== 'boolean') throw new Error('"model" must be true or false');
    cfg.model = r.model;
  }
  return cfg;
}

function readJson(file: string, scope: 'global' | 'local' = 'local'): MirageConfig {
  if (!existsSync(file)) return emptyConfig();
  try {
    return normalise(JSON.parse(readFileSync(file, 'utf8')), scope);
  } catch (err) {
    throw new Error(`Could not parse ${file}: ${(err as Error).message}`);
  }
}

export function mergeConfigs(...configs: Partial<MirageConfig>[]): MirageConfig {
  const out = emptyConfig();
  for (const c of configs) {
    out.customTerms.push(...(c.customTerms ?? []));
    out.allow.push(...(c.allow ?? []));
    out.disable.push(...(c.disable ?? []));
    // Regions narrow detection, so a later config (./.mirage.json) replaces an earlier one.
    if (c.regions) out.regions = [...c.regions];
    if (c.model !== undefined) out.model = c.model;
    if (c.protect) out.protect = [...c.protect];
    if (c.protectWritten) out.protectWritten = [...c.protectWritten];
  }
  out.disable = [...new Set(out.disable)];
  out.allow = [...new Set(out.allow)];
  return out;
}

/** Global config ($MIRAGE_HOME/config.json) merged with ./.mirage.json. */
export function loadConfig(cwd = process.cwd()): MirageConfig {
  return mergeConfigs(readJson(globalConfigPath(), 'global'), readJson(localConfigPath(cwd)));
}

export function loadGlobalConfig(): MirageConfig {
  return readJson(globalConfigPath(), 'global');
}

/**
 * Change keys in a project's .mirage.json without touching the others. The file is
 * read as plain JSON, so keys mirage doesn't know survive. Returns the new raw object.
 */
export function updateLocalConfigRaw(root: string, fn: (raw: Record<string, unknown>) => void): Record<string, unknown> {
  const file = localConfigPath(root);
  let raw: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
      else throw new Error('not a JSON object');
    } catch (err) {
      throw new Error(`Could not parse ${file}: ${(err as Error).message}`);
    }
  }
  fn(raw);
  normalise(raw, 'local');
  const indent = existsSync(file) ? detectIndent(readFileSync(file, 'utf8')) : 2;
  writeFileSync(file, JSON.stringify(raw, null, indent) + '\n');
  return raw;
}

/** The indentation a JSON file uses (spaces or a tab), defaulting to 2 spaces. */
export function detectIndent(text: string): string | number {
  const m = /^[ \t]+(?=")/m.exec(text);
  if (!m) return 2;
  return m[0].startsWith('\t') ? '\t' : m[0].length;
}

/** Read, modify and write the global config file (0600). */
export function updateGlobalConfig(fn: (cfg: MirageConfig) => void): MirageConfig {
  const cfg = loadGlobalConfig();
  fn(cfg);
  ensurePrivateDir(mirageHome());
  writePrivateFile(globalConfigPath(), JSON.stringify(cfg, null, 2) + '\n');
  return cfg;
}
