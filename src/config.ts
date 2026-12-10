import { existsSync, readFileSync } from 'node:fs';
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

function normalise(raw: unknown): MirageConfig {
  const cfg = emptyConfig();
  if (!raw || typeof raw !== 'object') return cfg;
  const r = raw as Record<string, unknown>;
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

function readJson(file: string): MirageConfig {
  if (!existsSync(file)) return emptyConfig();
  try {
    return normalise(JSON.parse(readFileSync(file, 'utf8')));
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
  }
  out.disable = [...new Set(out.disable)];
  out.allow = [...new Set(out.allow)];
  return out;
}

/** Global config ($MIRAGE_HOME/config.json) merged with ./.mirage.json. */
export function loadConfig(cwd = process.cwd()): MirageConfig {
  return mergeConfigs(readJson(globalConfigPath()), readJson(localConfigPath(cwd)));
}

export function loadGlobalConfig(): MirageConfig {
  return readJson(globalConfigPath());
}

/** Read, modify and write the global config file (0600). */
export function updateGlobalConfig(fn: (cfg: MirageConfig) => void): MirageConfig {
  const cfg = loadGlobalConfig();
  fn(cfg);
  ensurePrivateDir(mirageHome());
  writePrivateFile(globalConfigPath(), JSON.stringify(cfg, null, 2) + '\n');
  return cfg;
}
