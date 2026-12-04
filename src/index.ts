export { Mirage, replaceAllOnce, type MirageOptions, type Span } from './engine.js';
export { Vault, CASE_SENSITIVE_TYPES, mirageHome, vaultDir, vaultPath, validateVaultName } from './vault.js';
export { FakeFactory } from './fakes.js';
export { detectPatterns, DETECTORS, luhnValid, ibanValid } from './patterns.js';
export { detectEntities, cleanEntity, COMMON_WORDS, DEFAULT_ALLOW } from './nlp.js';
export { loadConfig, loadGlobalConfig, updateGlobalConfig, mergeConfigs, emptyConfig } from './config.js';
export * from './types.js';
