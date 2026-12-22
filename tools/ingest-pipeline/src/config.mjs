// src/config.mjs — configuration loading: default file + user deep-merge + ${ENV} interpolation.
//
// Merge rules (design §3): dicts merge recursively; lists and scalars are replaced wholesale.
// Interpolation runs after merge, over the final tree, so user values can reference env vars too.
// `${NAME}` requires the env var to exist (hard error — silent empty endpoints are worse);
// `${NAME:-fallback}` substitutes fallback when NAME is unset/empty.

import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

export class ConfigError extends Error {}

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const REQUIRED_MODEL_ROLES = ['classifier', 'summarizer'];

// engines.office defaults mirror config.default.yaml; the adapter applies them so
// a caller holding only a partial engines.office object still gets one full config.
export const OFFICE_ENGINE_DEFAULTS = Object.freeze({
  command: 'nop-cli',
  'min-version': '2.0',
  'timeout-ms': 120000,
  'kill-grace-ms': 2000,
  'max-input-bytes': 134217728,
  'max-output-bytes': 67108864,
  'max-stdio-bytes': 65536,
});

export const OFFICE_ENGINE_LIMIT_KEYS = Object.freeze([
  'timeout-ms', 'kill-grace-ms', 'max-input-bytes', 'max-output-bytes', 'max-stdio-bytes',
]);

// One executable only: whitespace separates arguments and these characters let a
// shell reinterpret the string. The adapter always spawns with shell: false.
const OFFICE_COMMAND_FORBIDDEN_RE = /[\s;|&$<>(){}[\]*?!#~'"\\`]/;
const DOTTED_NUMERIC_RE = /^\d+(?:\.\d+)*$/;

export function officeEngineConfig(office = {}) {
  const merged = { ...OFFICE_ENGINE_DEFAULTS };
  if (isPlainObject(office)) {
    for (const [k, v] of Object.entries(office)) if (v !== undefined) merged[k] = v;
  }
  return merged;
}

const ENV_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

export function interpolate(value, env = process.env) {
  if (typeof value === 'string') {
    return value.replace(ENV_RE, (raw, name, fallback) => {
      const v = env[name];
      if (v !== undefined && v !== '') return v;
      if (fallback !== undefined) return fallback;
      throw new ConfigError(`environment variable not set for \${${name}} (use \${${name}:-fallback} for a default)`);
    });
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, env));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolate(v, env);
    return out;
  }
  return value;
}

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = k in base ? deepMerge(base[k], v) : v;
  }
  return out;
}

export async function readYamlFile(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new ConfigError(`cannot read yaml file ${file}: ${e.message}`);
  }
  try {
    return yaml.load(text); // empty file -> null (caller decides whether that is acceptable)
  } catch (e) {
    throw new ConfigError(`yaml parse error in ${file}: ${e.message}`);
  }
}

export async function writeYamlFile(file, data) {
  await writeFile(file, yaml.dump(data, { lineWidth: -1, noRefs: true }), 'utf8');
}

// resolve `adapter: inherit:<role>` — the role copies another role's concrete config,
// then applies its own remaining overrides on top.
export function resolveModelRole(models, role, seen = new Set()) {
  const cfg = models[role];
  if (!cfg || typeof cfg !== 'object') throw new ConfigError(`models.${role} is missing (required)`);
  if (seen.has(role)) throw new ConfigError(`models.${role}: circular inherit chain`);
  seen.add(role);
  const adapter = cfg.adapter || '';
  if (adapter.startsWith('inherit:')) {
    const donor = adapter.slice('inherit:'.length);
    const inherited = resolveModelRole(models, donor, seen);
    const { adapter: _drop, ...rest } = cfg;
    return deepMerge(inherited, rest);
  }
  for (const key of ['adapter', 'endpoint', 'model']) {
    if (!cfg[key]) throw new ConfigError(`models.${role}.${key} is required`);
  }
  return cfg;
}

// engines.office: optional section; when present every field is validated against
// the defaults (command and min-version included), so a partial object is fine but
// a bad value always fails fast with its dotted field.
export function validateOfficeConfig(office) {
  if (!isPlainObject(office)) throw new ConfigError('engines.office must be a mapping');
  const cfg = officeEngineConfig(office);
  const prefix = 'engines.office';
  if (typeof cfg.command !== 'string' || cfg.command.trim() === '') {
    throw new ConfigError(`${prefix}.command must be a non-blank executable string`);
  }
  if (OFFICE_COMMAND_FORBIDDEN_RE.test(cfg.command)) {
    throw new ConfigError(`${prefix}.command must be one executable: no whitespace, quotes or shell metacharacters`);
  }
  if (typeof cfg['min-version'] !== 'string') {
    throw new ConfigError(`${prefix}.min-version must be a dotted string such as "2.0" (quote it in YAML)`);
  }
  if (!DOTTED_NUMERIC_RE.test(cfg['min-version'])) {
    throw new ConfigError(`${prefix}.min-version must contain numeric dot segments only`);
  }
  for (const key of OFFICE_ENGINE_LIMIT_KEYS) {
    const value = cfg[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new ConfigError(`${prefix}.${key} must be a positive integer`);
    }
  }
  return cfg;
}

export function validateConfig(config) {
  if (!config.models || typeof config.models !== 'object') {
    throw new ConfigError('models section is missing');
  }
  for (const role of REQUIRED_MODEL_ROLES) {
    resolveModelRole(config.models, role);
  }
  if (!config.pipeline?.split) throw new ConfigError('pipeline.split section is missing');
  if (config.engines?.office !== undefined) validateOfficeConfig(config.engines.office);
  return config;
}

// packageRoot: where config.default.yaml + prompts/ live (tests point this at fixtures).
export async function loadConfig({ userConfig = null, env = process.env, packageRoot = PACKAGE_ROOT } = {}) {
  const defaults = await readYamlFile(path.join(packageRoot, 'config.default.yaml'));
  let merged = defaults;
  if (userConfig) {
    const user = typeof userConfig === 'string' ? await readYamlFile(userConfig) : userConfig;
    if (user !== null && user !== undefined) merged = deepMerge(defaults, user);
  }
  return validateConfig(interpolate(merged, env));
}
