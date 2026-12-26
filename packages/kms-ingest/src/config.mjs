// src/config.mjs — one JSON default file, then optional user JSON, environment
// variables and CLI flags, in ascending precedence. Zero dependencies: the service
// config is JSON so no YAML parser is needed; the ingest pipeline keeps its own YAML
// config and receives it through the child CLI.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AUTH_SCOPES, PUBLISH_CONFLICT_POLICIES } from './contract.mjs';
import { FORMATS } from './formats.mjs';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));

export const PACKAGE_ROOT = path.resolve(SRC_DIR, '..');
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..');

const DEFAULT_CONFIG_PATH = path.join(PACKAGE_ROOT, 'config.default.json');

export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error']);

export const KNOWN_STAGES = Object.freeze([
  'S0-structure-source',
  'S1-classify',
  'S2-convert',
  'S3-split',
  'S4-images',
  'S5-fidelity-review',
  'S6-acceptance',
  'S7-extract',
]);

export const LIMIT_KEYS = Object.freeze([
  'maxUploadBytes',
  'maxBatchFiles',
  'maxBatchBytes',
  'maxQueueDepth',
  'maxJobDurationMs',
  'retentionMs',
  'retentionSweepMs',
  'minFreeBytes',
  'maxAttempts',
  'uploadRatePerMinute',
  'uploadBurst',
]);

// The only token environment names the service reads. The worker strips exactly
// these from the ingest child environment, so restricting the token model to
// them keeps that promise complete.
export const TOKEN_ENV_NAMES = Object.freeze([
  'PDF_PIPELINE_TOKEN',
  'PDF_PIPELINE_TOKEN_PREVIOUS',
]);

const TOKEN_ENTRY_KEYS = Object.freeze(['id', 'tokenEnv', 'scopes']);

// [env key, dotted config path, value kind]. The order is the order of the
// `sources` tokens, not a precedence order: every env key is one layer above the file.
const ENV_OVERRIDES = Object.freeze([
  ['PDF_PIPELINE_HOST', ['server', 'host'], 'string'],
  ['PDF_PIPELINE_PORT', ['server', 'port'], 'number'],
  ['PDF_PIPELINE_DATA_ROOT', ['storage', 'dataRoot'], 'string'],
  ['PDF_PIPELINE_INGEST_CLI', ['pipeline', 'ingestCli'], 'string'],
  ['PDF_PIPELINE_WORKERS', ['workers', 'concurrency'], 'number'],
  ['PDF_PIPELINE_LOG_LEVEL', ['log', 'level'], 'string'],
  ['PDF_PIPELINE_LOG_DIR', ['log', 'dir'], 'string'],
  ['PDF_PIPELINE_AUTH_REQUIRED', ['auth', 'required'], 'boolean'],
  ['PDF_PIPELINE_ANALYZED_ROOT', ['publish', 'analyzedRoot'], 'string'],
  ['PDF_PIPELINE_DEPENDENCIES_PROBE', ['dependencies', 'probe'], 'boolean'],
  ['PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS', ['dependencies', 'timeoutMs'], 'number'],
]);

// [CLI flag without dashes, dotted config path, value kind]
const CLI_OVERRIDES = Object.freeze([
  ['host', ['server', 'host'], 'string'],
  ['port', ['server', 'port'], 'number'],
  ['data-root', ['storage', 'dataRoot'], 'string'],
  ['ingest-cli', ['pipeline', 'ingestCli'], 'string'],
  ['workers', ['workers', 'concurrency'], 'number'],
  ['log-level', ['log', 'level'], 'string'],
  ['log-dir', ['log', 'dir'], 'string'],
]);

export class ConfigError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'invalid-config';
    this.field = field;
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = clone(child);
    return out;
  }
  return value;
}

export function mergeDeep(base, overlay) {
  if (!isPlainObject(base) || !isPlainObject(overlay)) return clone(overlay);
  const out = {};
  for (const key of Object.keys(base)) {
    if (!Object.hasOwn(overlay, key)) out[key] = clone(base[key]);
  }
  for (const [key, value] of Object.entries(overlay)) {
    out[key] = Object.hasOwn(base, key) ? mergeDeep(base[key], value) : clone(value);
  }
  return out;
}

export function resolveRepoPath(value) {
  if (typeof value !== 'string' || value === '') return value;
  return path.isAbsolute(value) ? value : path.resolve(REPO_ROOT, value);
}

// The effective per-format upload limit: the registry map wins, the flat
// maxUploadBytes is the fallback (a hand-built config may carry only that).
export function maxUploadBytesFor(config, format) {
  const byFormat = config?.limits?.maxUploadBytesByFormat;
  const value = byFormat?.[format];
  return Number.isInteger(value) && value > 0 ? value : config?.limits?.maxUploadBytes;
}

export function untilOptions(config) {
  const stages = Array.isArray(config?.pipeline?.stages) ? config.pipeline.stages : KNOWN_STAGES;
  const codes = [];
  for (const stage of stages) {
    if (stage === 'S7-extract') continue;
    const code = String(stage).split('-')[0];
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

function readJsonFile(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new ConfigError(file, `cannot read config file: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ConfigError(file, `config file is not valid JSON: ${err.message}`);
  }
}

function setPath(target, keys, value) {
  let cursor = target;
  for (const key of keys.slice(0, -1)) {
    if (!isPlainObject(cursor[key])) cursor[key] = {};
    cursor = cursor[key];
  }
  cursor[keys[keys.length - 1]] = value;
}

function isApplied(value) {
  return value !== undefined && value !== null && value !== '';
}

// An empty value is not applied (so an empty variable behaves like an unset one);
// a non-empty value must be exactly `true` or `false`.
function parseBooleanEnv(key, field, raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ConfigError(field, `${key} must be true or false, got ${JSON.stringify(raw)}`);
}

export function loadConfig({ configPath = null, env = process.env, argv = {} } = {}) {
  const sources = ['defaults'];
  let config = readJsonFile(DEFAULT_CONFIG_PATH);

  // PDF_PIPELINE_CONFIG is the config-file path channel for deployments that
  // cannot pass flags (launchd's ProgramArguments, systemd's ExecStart); an
  // explicit --config wins over it.
  const selectedConfigPath = isApplied(configPath) ? configPath : env?.PDF_PIPELINE_CONFIG;
  if (isApplied(selectedConfigPath)) {
    const absolute = resolveRepoPath(String(selectedConfigPath));
    config = mergeDeep(config, readJsonFile(absolute));
    sources.push(`file:${absolute}`);
  }

  for (const [key, target, kind] of ENV_OVERRIDES) {
    const raw = env?.[key];
    if (!isApplied(raw)) continue;
    let value = String(raw);
    if (kind === 'number') value = Number(raw);
    if (kind === 'boolean') value = parseBooleanEnv(key, target.join('.'), raw);
    setPath(config, target, value);
    sources.push(`env:${key}`);
  }

  for (const [flag, target, kind] of CLI_OVERRIDES) {
    const raw = argv?.[flag];
    if (!isApplied(raw)) continue;
    setPath(config, target, kind === 'number' ? Number(raw) : String(raw));
    sources.push(`cli:--${flag}`);
  }

  validateConfig(config);
  return { config, sources };
}

function requirePositiveInteger(value, field) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(field, `${field} must be a positive integer, got ${JSON.stringify(value)}`);
  }
}

function requireIntegerInRange(value, field, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(
      field,
      `${field} must be an integer in ${min}..${max}, got ${JSON.stringify(value)}`,
    );
  }
}

// The SSE lifecycle knobs: a follow poll interval, a heartbeat that must be
// able to fire inside one follow, and the follow deadline itself.
export function validateEventsConfig(events) {
  if (!isPlainObject(events)) throw new ConfigError('events', 'events must be an object');
  requireIntegerInRange(events.followPollMs, 'events.followPollMs', 50, 10000);
  requireIntegerInRange(events.maxFollowMs, 'events.maxFollowMs', 1000, 3600000);
  requireIntegerInRange(events.heartbeatMs, 'events.heartbeatMs', 100, 3600000);
  if (events.heartbeatMs >= events.maxFollowMs) {
    throw new ConfigError(
      'events.heartbeatMs',
      `events.heartbeatMs must be less than events.maxFollowMs, got ${events.heartbeatMs} >= ${events.maxFollowMs}`,
    );
  }
}

// The only callback secret environment name the service reads (and the worker
// strips from the ingest child environment).
export const CALLBACK_SECRET_ENV_NAMES = Object.freeze(['PDF_PIPELINE_CALLBACK_SECRET']);

const HOSTNAME_ENTRY_RE = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;
const IPV6_HOST_ENTRY_RE = /^\[[0-9a-fA-F:]+\](:\d{1,5})?$/;

export function isValidAllowedHost(entry) {
  return (
    typeof entry === 'string' &&
    entry !== '' &&
    (HOSTNAME_ENTRY_RE.test(entry) || IPV6_HOST_ENTRY_RE.test(entry))
  );
}

// The callback dispatcher's knobs plus the SSRF allow-list shape. A callback
// that is enabled but could never be signed or addressed is a config error, not
// a runtime surprise.
export function validateCallbacksConfig(callbacks) {
  if (!isPlainObject(callbacks)) throw new ConfigError('callbacks', 'callbacks must be an object');
  if (typeof callbacks.enabled !== 'boolean') {
    throw new ConfigError('callbacks.enabled', 'callbacks.enabled must be a boolean');
  }
  if (!CALLBACK_SECRET_ENV_NAMES.includes(callbacks.secretEnv)) {
    throw new ConfigError(
      'callbacks.secretEnv',
      `callbacks.secretEnv must be one of ${CALLBACK_SECRET_ENV_NAMES.join(', ')}, got ${JSON.stringify(callbacks.secretEnv)}`,
    );
  }
  if (!Array.isArray(callbacks.allowedHosts)) {
    throw new ConfigError('callbacks.allowedHosts', 'callbacks.allowedHosts must be an array');
  }
  for (const [position, entry] of callbacks.allowedHosts.entries()) {
    if (!isValidAllowedHost(entry)) {
      throw new ConfigError(
        `callbacks.allowedHosts[${position}]`,
        `callbacks.allowedHosts[${position}] must be host[:port] or [ipv6][:port], got ${JSON.stringify(entry)}`,
      );
    }
  }
  requireIntegerInRange(callbacks.maxDeliveries, 'callbacks.maxDeliveries', 1, 10);
  requireIntegerInRange(callbacks.baseDelayMs, 'callbacks.baseDelayMs', 100, 600000);
  if (!Number.isInteger(callbacks.maxDelayMs) || callbacks.maxDelayMs < callbacks.baseDelayMs) {
    throw new ConfigError(
      'callbacks.maxDelayMs',
      `callbacks.maxDelayMs must be an integer >= callbacks.baseDelayMs, got ${JSON.stringify(callbacks.maxDelayMs)}`,
    );
  }
  requireIntegerInRange(callbacks.timeoutMs, 'callbacks.timeoutMs', 1000, 120000);
  requireIntegerInRange(callbacks.pollMs, 'callbacks.pollMs', 100, 60000);
  if (callbacks.enabled && callbacks.allowedHosts.length === 0) {
    throw new ConfigError(
      'callbacks.allowedHosts',
      'callbacks.allowedHosts must not be empty when callbacks are enabled',
    );
  }
}

// The secret value is read from the environment only; it is never part of the
// config object, a record, a log line or an error.
export function resolveCallbackSecret(config, env = process.env) {
  const callbacks = config?.callbacks;
  if (!callbacks?.enabled) return null;
  const raw = env?.[callbacks.secretEnv];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value === '') {
    throw new ConfigError(
      'callbacks.secretEnv',
      `${callbacks.secretEnv} must be set when callbacks are enabled`,
    );
  }
  return value;
}

// The token model, validated wherever config is validated and again by
// createAuthGate: an array of exactly {id, tokenEnv, scopes} entries with unique
// ids and tokenEnv names, and scopes drawn from the closed vocabulary without
// duplicates inside one entry.
export function validateAuthTokens(tokens) {
  if (!Array.isArray(tokens)) {
    throw new ConfigError('auth.tokens', `auth.tokens must be an array, got ${JSON.stringify(tokens)}`);
  }
  const ids = new Set();
  const envNames = new Set();
  tokens.forEach((entry, index) => {
    const field = `auth.tokens[${index}]`;
    if (!isPlainObject(entry)) {
      throw new ConfigError(field, `${field} must be an object`);
    }
    for (const key of Object.keys(entry)) {
      if (!TOKEN_ENTRY_KEYS.includes(key)) {
        throw new ConfigError(`${field}.${key}`, `${field} has an unknown key: ${key}`);
      }
    }
    if (typeof entry.id !== 'string' || entry.id.trim() === '') {
      throw new ConfigError(`${field}.id`, `${field}.id must be a non-empty string`);
    }
    if (ids.has(entry.id)) {
      throw new ConfigError(`${field}.id`, `duplicate auth token id: ${entry.id}`);
    }
    ids.add(entry.id);
    if (!TOKEN_ENV_NAMES.includes(entry.tokenEnv)) {
      throw new ConfigError(
        `${field}.tokenEnv`,
        `${field}.tokenEnv must be one of ${TOKEN_ENV_NAMES.join(', ')}, got ${JSON.stringify(entry.tokenEnv)}`,
      );
    }
    if (envNames.has(entry.tokenEnv)) {
      throw new ConfigError(`${field}.tokenEnv`, `duplicate auth token tokenEnv: ${entry.tokenEnv}`);
    }
    envNames.add(entry.tokenEnv);
    if (!Array.isArray(entry.scopes) || entry.scopes.length === 0) {
      throw new ConfigError(`${field}.scopes`, `${field}.scopes must be a non-empty array`);
    }
    const seen = new Set();
    for (const scope of entry.scopes) {
      if (!AUTH_SCOPES.includes(scope)) {
        throw new ConfigError(
          `${field}.scopes`,
          `unknown scope ${JSON.stringify(scope)}; expected one of ${AUTH_SCOPES.join(', ')}`,
        );
      }
      if (seen.has(scope)) {
        throw new ConfigError(`${field}.scopes`, `duplicate scope ${scope}`);
      }
      seen.add(scope);
    }
  });
}

// KMS publication: opt-in copy into the analyzed corpus plus an optional index
// handoff. `onConflict` is the only overwrite policy and an enabled index
// without a command could never run, so it is a startup error.
export function validatePublishConfig(publish) {
  if (!isPlainObject(publish)) throw new ConfigError('publish', 'publish must be an object');
  if (typeof publish.enabled !== 'boolean') {
    throw new ConfigError('publish.enabled', 'publish.enabled must be a boolean');
  }
  if (typeof publish.analyzedRoot !== 'string' || publish.analyzedRoot.trim() === '') {
    throw new ConfigError(
      'publish.analyzedRoot',
      'publish.analyzedRoot must be a non-empty string path',
    );
  }
  if (!PUBLISH_CONFLICT_POLICIES.includes(publish.onConflict)) {
    throw new ConfigError(
      'publish.onConflict',
      `publish.onConflict must be one of ${PUBLISH_CONFLICT_POLICIES.join(', ')}, got ${JSON.stringify(publish.onConflict)}`,
    );
  }
  const index = publish.index;
  if (!isPlainObject(index)) throw new ConfigError('publish.index', 'publish.index must be an object');
  if (typeof index.enabled !== 'boolean') {
    throw new ConfigError('publish.index.enabled', 'publish.index.enabled must be a boolean');
  }
  if (!Array.isArray(index.command) || !index.command.every((entry) => typeof entry === 'string' && entry !== '')) {
    throw new ConfigError(
      'publish.index.command',
      'publish.index.command must be an array of non-empty strings',
    );
  }
  if (index.enabled && index.command.length === 0) {
    throw new ConfigError(
      'publish.index.command',
      'publish.index.command must not be empty when publish.index.enabled is true',
    );
  }
  requirePositiveInteger(index.timeoutMs, 'publish.index.timeoutMs');
  requirePositiveInteger(index.routeTimeoutMs, 'publish.index.routeTimeoutMs');
}

// The startup dependency probe: on/off plus its one deadline. The probe is
// advisory (it never changes readiness), so a bad value is still a config error
// rather than a silently ignored one.
export function validateDependenciesConfig(dependencies) {
  if (!isPlainObject(dependencies)) {
    throw new ConfigError('dependencies', 'dependencies must be an object');
  }
  if (typeof dependencies.probe !== 'boolean') {
    throw new ConfigError(
      'dependencies.probe',
      `dependencies.probe must be a boolean, got ${JSON.stringify(dependencies.probe)}`,
    );
  }
  requirePositiveInteger(dependencies.timeoutMs, 'dependencies.timeoutMs');
}

export function validateConfig(config) {
  if (!isPlainObject(config)) throw new ConfigError('', 'config must be a JSON object');

  const { server, limits, pipeline, workers, log, auth } = config;

  if (!LOG_LEVELS.includes(log?.level)) {
    throw new ConfigError(
      'log.level',
      `log.level must be one of ${LOG_LEVELS.join(', ')}, got ${JSON.stringify(log?.level)}`,
    );
  }

  if (!Number.isInteger(server?.port) || server.port < 0 || server.port > 65535) {
    throw new ConfigError(
      'server.port',
      `server.port must be an integer in 0..65535, got ${JSON.stringify(server?.port)}`,
    );
  }

  requirePositiveInteger(server?.bodyLimitBytes, 'server.bodyLimitBytes');
  requirePositiveInteger(server?.shutdownGraceMs, 'server.shutdownGraceMs');

  if (
    !Number.isInteger(workers?.concurrency) ||
    workers.concurrency < 1 ||
    workers.concurrency > 8
  ) {
    throw new ConfigError(
      'workers.concurrency',
      `workers.concurrency must be an integer in 1..8, got ${JSON.stringify(workers?.concurrency)}`,
    );
  }

  requirePositiveInteger(workers?.pollMs, 'workers.pollMs');
  requirePositiveInteger(workers?.idlePollMs, 'workers.idlePollMs');
  requirePositiveInteger(workers?.killGraceMs, 'workers.killGraceMs');

  for (const key of LIMIT_KEYS) {
    requirePositiveInteger(limits?.[key], `limits.${key}`);
  }

  // Per-format upload limits are a map, not one of LIMIT_KEYS (that list
  // requires a positive integer per key). The normal deep merge already put a
  // partial user map over the defaults; here the merged map must carry a
  // positive integer for every registered format.
  if (!isPlainObject(limits?.maxUploadBytesByFormat)) {
    throw new ConfigError(
      'limits.maxUploadBytesByFormat',
      `limits.maxUploadBytesByFormat must be an object of per-format byte limits, got ${JSON.stringify(limits?.maxUploadBytesByFormat)}`,
    );
  }
  for (const entry of FORMATS) {
    requirePositiveInteger(
      limits.maxUploadBytesByFormat[entry.format],
      `limits.maxUploadBytesByFormat.${entry.format}`,
    );
  }

  if (typeof pipeline?.ingestCli !== 'string' || pipeline.ingestCli.trim() === '') {
    throw new ConfigError('pipeline.ingestCli', 'pipeline.ingestCli must be a non-empty string');
  }

  if (
    !Array.isArray(pipeline?.stages) ||
    pipeline.stages.length === 0 ||
    !pipeline.stages.every((stage) => KNOWN_STAGES.includes(stage))
  ) {
    throw new ConfigError(
      'pipeline.stages',
      `pipeline.stages must be a non-empty array of known stages (${KNOWN_STAGES.join(', ')})`,
    );
  }

  if (!isPlainObject(pipeline?.profiles)) {
    throw new ConfigError('pipeline.profiles', 'pipeline.profiles must be a plain object of string paths');
  }
  for (const [name, value] of Object.entries(pipeline.profiles)) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new ConfigError(
        `pipeline.profiles.${name}`,
        `pipeline.profiles.${name} must be a non-empty string path`,
      );
    }
  }

  const until = untilOptions(config);
  if (!until.includes(pipeline?.defaultUntil)) {
    throw new ConfigError(
      'pipeline.defaultUntil',
      `pipeline.defaultUntil must be one of ${until.join(', ')}, got ${JSON.stringify(pipeline?.defaultUntil)}`,
    );
  }

  if (typeof auth?.required !== 'boolean') {
    throw new ConfigError('auth.required', 'auth.required must be a boolean');
  }
  validateAuthTokens(auth?.tokens ?? []);

  validateEventsConfig(config.events);
  validateCallbacksConfig(config.callbacks);
  validatePublishConfig(config.publish);
  validateDependenciesConfig(config.dependencies);
}
