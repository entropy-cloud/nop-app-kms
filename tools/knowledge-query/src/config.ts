// src/config.ts — configuration loading: default file + user deep-merge + ${ENV} interpolation
// + startup-time validation (haystack principle: init params must be JSON-serializable and
// wrong configs fail at assembly, not at request time).
//
// Merge rules (design S5): dicts merge recursively; lists and scalars are replaced wholesale.
// Interpolation runs after merge, over the final tree. `${NAME}` requires the env var to exist
// (hard error — silent empty endpoints are worse); `${NAME:-fallback}` substitutes fallback
// when NAME is unset/empty.

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from './types.ts';
import { isLoopbackBind } from './auth.ts';
import { CHUNK_KINDS } from './kinds.ts';

const require = createRequire(import.meta.url);
// js-yaml CJS interop via createRequire (zero-config under Node type-stripping)

const yaml = require('js-yaml') as { load(text: string): unknown };

export class ConfigError extends Error {}

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..');

const ENV_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

export function interpolate(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (typeof value === 'string') {
    return value.replace(ENV_RE, (_raw: string, name: string, fallback?: string) => {
      const v = env[name];
      if (v !== undefined && v !== '') return v;
      if (fallback !== undefined) return fallback;
      throw new ConfigError(
        `environment variable not set for \${${name}} (use \${${name}:-fallback} for a default)`,
      );
    });
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, env));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = interpolate(v, env);
    return out;
  }
  return value;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Explicit unknown→text for RPC/YAML inputs: primitives stringify, objects serialize
 *  as JSON (never the misleading '[object Object]'), nullish is empty. */
export function textValue(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value);
  if (typeof value === 'symbol') return value.toString();
  if (typeof value === 'function') return value.name || 'function';
  return JSON.stringify(value);
}

export function deepMerge<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>,
): T {
  if (!isPlainObject(base) || !isPlainObject(override)) return override as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] =
      k in base ? deepMerge(base[k] as Record<string, unknown>, v as Record<string, unknown>) : v;
  }
  return out as T;
}

export async function readYamlFile(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new ConfigError(`cannot read yaml file ${file}: ${(e as Error).message}`);
  }
  try {
    return yaml.load(text); // empty file -> null (caller decides whether that is acceptable)
  } catch (e) {
    throw new ConfigError(`yaml parse error in ${file}: ${(e as Error).message}`);
  }
}

// Every section must be present and within its value domain; anything outside fails here.
export function validateConfig(config: unknown): AppConfig {
  const fail: (msg: string) => never = (msg) => {
    throw new ConfigError(msg);
  };
  if (!isPlainObject(config)) fail('config is empty');
  for (const section of ['corpus', 'index', 'embedding', 'search', 'server']) {
    if (!(section in config)) fail(`config.${section} is missing`);
  }
  if (typeof config.corpus !== 'string' || !config.corpus)
    fail('config.corpus must be a non-empty string');
  // Optional library registry path; absent means the built-in single-library registry.
  if (config.libraries !== undefined && (typeof config.libraries !== 'string' || !config.libraries))
    fail('config.libraries must be a non-empty string when present');
  // Optional telemetry root: ledgers default to <packageRoot>/telemetry/<library>/.
  if (config.telemetry !== undefined) {
    if (!isPlainObject(config.telemetry)) fail('config.telemetry must be a mapping when present');
    if (
      config.telemetry.root !== undefined &&
      (typeof config.telemetry.root !== 'string' || !config.telemetry.root)
    )
      fail('config.telemetry.root must be a non-empty string when present');
  }
  // Optional nop VFS collector roots (owner doc § Nop Resource Index): a string or an
  // array of strings; anything else would reach `.includes`/`String()` downstream.
  if (config['nop-resources'] !== undefined) {
    if (!isPlainObject(config['nop-resources']))
      fail('config.nop-resources must be a mapping when present');
    const vfsRoot = config['nop-resources']['vfs-root'];
    if (
      vfsRoot !== undefined &&
      typeof vfsRoot !== 'string' &&
      !(Array.isArray(vfsRoot) && vfsRoot.every((entry) => typeof entry === 'string'))
    )
      fail('config.nop-resources.vfs-root must be a string or an array of strings');
  }

  const idx = config.index;
  if (!isPlainObject(idx)) fail('config.index must be a mapping');
  if (typeof idx.root !== 'string' || !idx.root)
    fail('config.index.root must be a non-empty string');
  if (!['unicode61', 'trigram'].includes(String(idx['fts-tokenizer']))) {
    fail(
      `config.index.fts-tokenizer must be unicode61|trigram, got ${JSON.stringify(idx['fts-tokenizer'])}`,
    );
  }
  for (const key of ['max-chunk-chars', 'embed-batch']) {
    const n = Number(idx[key]);
    if (!Number.isInteger(n) || n <= 0) fail(`config.index.${key} must be a positive integer`);
  }
  const overlap = Number(idx['chunk-overlap']);
  if (!Number.isFinite(overlap) || overlap < 0 || overlap >= 1)
    fail('config.index.chunk-overlap must be in [0,1)');

  const emb = config.embedding;
  if (!isPlainObject(emb)) fail('config.embedding must be a mapping');
  if (!['none', 'openai-compat', 'hash'].includes(String(emb.adapter))) {
    fail(
      `config.embedding.adapter must be none|openai-compat|hash, got ${JSON.stringify(emb.adapter)}`,
    );
  }
  if (emb.adapter === 'openai-compat') {
    if (typeof emb.endpoint !== 'string' || !/^https?:\/\//.test(emb.endpoint)) {
      fail('config.embedding.endpoint must be an http(s) URL when adapter is openai-compat');
    }
    if (typeof emb.model !== 'string' || !emb.model)
      fail('config.embedding.model is required for openai-compat');
  }

  const search = config.search;
  if (!isPlainObject(search)) fail('config.search must be a mapping');
  const k = Number(search['rrf-k']);
  if (!Number.isInteger(k) || k <= 0) fail('config.search.rrf-k must be a positive integer');
  const w = (search.weights || {}) as Record<string, unknown>;
  for (const side of ['text', 'vector']) {
    const n = Number(w[side]);
    if (!Number.isFinite(n) || n < 0)
      fail(`config.search.weights.${side} must be a non-negative number`);
  }
  const factor = Number(search['candidate-factor']);
  if (!Number.isInteger(factor) || factor <= 0)
    fail('config.search.candidate-factor must be a positive integer');
  const rr = search.rerank;
  if (!isPlainObject(rr)) fail('config.search.rerank must be a mapping');
  if (!['none', 'openai-compat', 'llm'].includes(String(rr.adapter))) {
    fail(
      `config.search.rerank.adapter must be none|openai-compat|llm, got ${JSON.stringify(rr.adapter)}`,
    );
  }
  if (rr.adapter === 'openai-compat') {
    if (typeof rr.endpoint !== 'string' || !/^https?:\/\//.test(rr.endpoint)) {
      fail('config.search.rerank.endpoint must be an http(s) URL when adapter is openai-compat');
    }
    if (typeof rr.model !== 'string' || !rr.model)
      fail('config.search.rerank.model is required for openai-compat');
  }
  const lambda = Number(search['mmr-lambda']);
  if (!Number.isFinite(lambda) || lambda < 0 || lambda > 1)
    fail('config.search.mmr-lambda must be in [0,1]');

  const server = config.server;
  if (!isPlainObject(server)) fail('config.server must be a mapping');
  const port = Number(server.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    fail('config.server.port must be 1-65535');
  if (typeof server.mcp !== 'boolean') fail('config.server.mcp must be a boolean');
  if (server['mcp-http'] !== undefined && typeof server['mcp-http'] !== 'boolean')
    fail('config.server.mcp-http must be a boolean when present');
  // WI-O2: a non-loopback bind without a bearer token would publish the corpus to the
  // LAN — refuse at startup (fail fast), never at first request
  const bind = typeof server.bind === 'string' && server.bind ? server.bind : '127.0.0.1';
  const authToken = typeof server['auth-token'] === 'string' ? server['auth-token'] : '';
  // scoped tokens (auth-tokens) count as authentication too (2026-10-19 audit P3-1):
  // a remote bind with only auth-tokens configured was refused at startup despite a
  // complete auth setup.
  const scopedTokens = Array.isArray(server['auth-tokens']) ? server['auth-tokens'] : [];
  if (!isLoopbackBind(bind) && !authToken.trim() && !scopedTokens.length) {
    fail(
      `config.server.bind '${bind}' is non-loopback: set server.auth-token / server.auth-tokens or bind to 127.0.0.1`,
    );
  }
  if (server['auth-token'] !== undefined && typeof server['auth-token'] !== 'string')
    fail('config.server.auth-token must be a string');
  // Optional SQLite project/token registry (design: library-registry-and-access-design.md).
  // Absent = feature off, current behavior unchanged.
  if (server['registry-db'] !== undefined && typeof server['registry-db'] !== 'string')
    fail('config.server.registry-db must be a string path');
  // Accounts session lifetime: access-token TTL in seconds; the refresh token lives twice as long.
  if (server['session-ttl-seconds'] !== undefined) {
    const ttl = Number(server['session-ttl-seconds']);
    if (!Number.isInteger(ttl) || ttl <= 0)
      fail('config.server.session-ttl-seconds must be a positive integer');
  }
  // WI-E1 (improvement design §8): scoped tokens. The env/single token keeps full access
  // (compat); explicit entries name their scopes.
  const SCOPES = ['search', 'deepsearch', 'graph', 'domain', 'admin'];
  if (server['auth-tokens'] !== undefined) {
    if (!Array.isArray(server['auth-tokens']) || !server['auth-tokens'].length)
      fail('config.server.auth-tokens must be a non-empty array when present');
    const seen = new Set<string>();
    for (const entry of server['auth-tokens']) {
      if (!isPlainObject(entry)) fail('config.server.auth-tokens entries must be mappings');
      const token = entry.token;
      if (typeof token !== 'string' || !token.trim())
        fail('config.server.auth-tokens[].token must be a non-empty string');
      if (seen.has(token)) fail('config.server.auth-tokens entries must have unique tokens');
      seen.add(token);
      if (
        !Array.isArray(entry.scopes) ||
        !entry.scopes.length ||
        !entry.scopes.every((sc: unknown) => SCOPES.includes(String(sc)))
      )
        fail(
          `config.server.auth-tokens[].scopes must be a non-empty subset of ${SCOPES.join('|')}`,
        );
    }
  }
  if (server['cors-origins'] !== undefined) {
    if (
      !Array.isArray(server['cors-origins']) ||
      !server['cors-origins'].every((o: unknown) => typeof o === 'string')
    )
      fail('config.server.cors-origins must be an array of origin strings');
  }
  if (server['rate-limit'] !== undefined) {
    if (!isPlainObject(server['rate-limit'])) fail('config.server.rate-limit must be a mapping');
    for (const key of ['search-per-minute', 'deepsearch-per-minute']) {
      if (server['rate-limit'][key] !== undefined) {
        const n = Number(server['rate-limit'][key]);
        if (!Number.isInteger(n) || n < 1 || n > 100_000)
          fail(`config.server.rate-limit.${key} must be an integer 1-100000`);
      }
    }
  }

  validateDomainConfig(config, fail);
  validateDeepsearchConfig(config, fail);

  const qu = search.queryUnderstanding;
  if (!isPlainObject(qu)) fail('config.search.queryUnderstanding must be a mapping');
  if (typeof qu.enabled !== 'boolean')
    fail('config.search.queryUnderstanding.enabled must be a boolean');
  const quMax = Number(qu['max-expansions']);
  if (!Number.isInteger(quMax) || quMax <= 0)
    fail('config.search.queryUnderstanding.max-expansions must be a positive integer');

  // `search.kinds` / `search.contextBudget` removed (2026-10-19 audit P2-6): both were
  // enforced here but consumed by zero code paths — a knob that validates but does
  // nothing is dead config. Served default kinds come from domain.structure
  // ['kinds-default']; the context budget is deepsearch.budget['max-input-chars'].
  return config as AppConfig;
}

type FailFn = (msg: string) => never;

// Domain knowledge layer (offline artifacts). Every knob is validated explicitly:
// validateConfig does not reject unknown keys, so a typo'd section would otherwise
// silently no-op instead of failing at startup.
function validateDomainConfig(config: Record<string, unknown>, fail: FailFn): void {
  const domain = config.domain;
  if (!isPlainObject(domain)) fail('config.domain must be a mapping');
  const structure = domain.structure;
  if (!isPlainObject(structure)) fail('config.domain.structure must be a mapping');
  if (typeof structure.enabled !== 'boolean')
    fail('config.domain.structure.enabled must be a boolean');
  if (!Array.isArray(structure['kinds-default']) || !structure['kinds-default'].length)
    fail('config.domain.structure.kinds-default must be a non-empty array');
  for (const k of structure['kinds-default'])
    if (!CHUNK_KINDS.includes(String(k) as (typeof CHUNK_KINDS)[number]))
      fail(
        `config.domain.structure.kinds-default entries must be one of ${CHUNK_KINDS.join('|')}, got ${String(k)}`,
      );

  const glossary = domain.glossary;
  if (!isPlainObject(glossary)) fail('config.domain.glossary must be a mapping');
  if (typeof glossary.enabled !== 'boolean')
    fail('config.domain.glossary.enabled must be a boolean');
  if (typeof glossary.path !== 'string' || !glossary.path)
    fail('config.domain.glossary.path must be a non-empty string');
  const USE_FOR = ['query-expansion', 'aspect-hints', 'rerank-feature'];
  if (!Array.isArray(glossary['use-for']) || !glossary['use-for'].length)
    fail('config.domain.glossary.use-for must be a non-empty array');
  for (const u of glossary['use-for'])
    if (!USE_FOR.includes(String(u)))
      fail(
        `config.domain.glossary.use-for entries must be one of ${USE_FOR.join('|')}, got ${String(u)}`,
      );
  if (typeof glossary.debug !== 'boolean') fail('config.domain.glossary.debug must be a boolean');

  const bilingual = domain.bilingual;
  if (!isPlainObject(bilingual)) fail('config.domain.bilingual must be a mapping');
  if (typeof bilingual.enabled !== 'boolean')
    fail('config.domain.bilingual.enabled must be a boolean');
  if (typeof bilingual.path !== 'string' || !bilingual.path)
    fail('config.domain.bilingual.path must be a non-empty string');
  if (typeof bilingual['expand-queries'] !== 'boolean')
    fail('config.domain.bilingual.expand-queries must be a boolean');

  const tables = domain.tables;
  if (tables !== undefined) {
    if (!isPlainObject(tables)) fail('config.domain.tables must be a mapping when present');
    if (typeof tables.enabled !== 'boolean') fail('config.domain.tables.enabled must be a boolean');
  }

  const cmap = domain.conceptMap;
  if (!isPlainObject(cmap)) fail('config.domain.conceptMap must be a mapping');
  if (typeof cmap.enabled !== 'boolean') fail('config.domain.conceptMap.enabled must be a boolean');
  if (typeof cmap.path !== 'string' || !cmap.path)
    fail('config.domain.conceptMap.path must be a non-empty string');
  const hops = Number(cmap.neighbors);
  if (!Number.isInteger(hops) || hops < 0)
    fail('config.domain.conceptMap.neighbors must be a non-negative integer');
  // improvement design §3: the concept map serves /v1/graph + guidance graph enrichment
  // by default; opt-in only for the WI-DM5 search-time query expansion (it rewrites the
  // FTS match and shifts every ranking — keep it a deliberate choice, never a side
  // effect of enabling the graph).
  if (cmap['search-expansion'] !== undefined && typeof cmap['search-expansion'] !== 'boolean')
    fail('config.domain.conceptMap.search-expansion must be a boolean when present');
}

// LLM deepsearch layer. enabled=false keeps every default legal (model/api-key may be
// empty); the values are still range-checked so flipping enabled=true cannot start with
// an out-of-domain config.
function validateDeepsearchConfig(config: Record<string, unknown>, fail: FailFn): void {
  const ds = config.deepsearch;
  if (!isPlainObject(ds)) fail('config.deepsearch must be a mapping');
  if (typeof ds.enabled !== 'boolean') fail('config.deepsearch.enabled must be a boolean');
  if (!['langgraph', 'sequential'].includes(String(ds.engine)))
    fail(`config.deepsearch.engine must be langgraph|sequential, got ${String(ds.engine)}`);

  const provider = ds.provider;
  if (!isPlainObject(provider)) fail('config.deepsearch.provider must be a mapping');
  if (String(provider.adapter) !== 'openai-compat')
    fail(
      `config.deepsearch.provider.adapter must be openai-compat, got ${String(provider.adapter)}`,
    );
  if (typeof provider['base-url'] !== 'string' || !/^https?:\/\//.test(provider['base-url']))
    fail('config.deepsearch.provider.base-url must be an http(s) URL');
  if (typeof provider.model !== 'string') fail('config.deepsearch.provider.model must be a string');
  if (typeof provider['api-key'] !== 'string')
    fail('config.deepsearch.provider.api-key must be a string');
  if (typeof provider['allow-remote-endpoint'] !== 'boolean')
    fail('config.deepsearch.provider.allow-remote-endpoint must be a boolean');
  if (ds['coverage-ledger'] !== undefined && typeof ds['coverage-ledger'] !== 'boolean')
    fail('config.deepsearch.coverage-ledger must be a boolean when present');
  const params = provider.params;
  if (!isPlainObject(params)) fail('config.deepsearch.provider.params must be a mapping');
  const temp = Number(params.temperature);
  if (!Number.isFinite(temp) || temp < 0 || temp > 2)
    fail('config.deepsearch.provider.params.temperature must be in [0,2]');
  const maxTokens = Number(params.max_tokens);
  if (!Number.isInteger(maxTokens) || maxTokens <= 0)
    fail('config.deepsearch.provider.params.max_tokens must be a positive integer');
  const timeoutMs = Number(provider['timeout-ms']);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0)
    fail('config.deepsearch.provider.timeout-ms must be a positive integer');

  const graph = ds.graph;
  if (!isPlainObject(graph)) fail('config.deepsearch.graph must be a mapping');
  for (const key of ['recursion-limit', 'max-concurrency']) {
    const n = Number(graph[key]);
    if (!Number.isInteger(n) || n <= 0)
      fail(`config.deepsearch.graph.${key} must be a positive integer`);
  }

  const budget = ds.budget;
  if (!isPlainObject(budget)) fail('config.deepsearch.budget must be a mapping');
  const intKeys: [string, number][] = [
    ['max-rounds', 1],
    ['max-llm-calls', 1],
    ['max-input-chars', 1],
    ['max-output-chars', 1],
    ['wall-clock-ms', 1],
    ['max-evidence', 1],
  ];
  for (const [key, min] of intKeys) {
    const n = Number(budget[key]);
    if (!Number.isInteger(n) || n < min)
      fail(`config.deepsearch.budget.${key} must be an integer >= ${min}`);
  }

  const concurrency = ds.concurrency;
  if (!isPlainObject(concurrency)) fail('config.deepsearch.concurrency must be a mapping');
  if (!['reject', 'queue'].includes(String(concurrency['on-overflow'])))
    fail(
      `config.deepsearch.concurrency.on-overflow must be reject|queue, got ${String(concurrency['on-overflow'])}`,
    );
  for (const key of ['max-jobs', 'max-llm-calls', 'queue-depth']) {
    const n = Number(concurrency[key]);
    if (!Number.isInteger(n) || n <= 0)
      fail(`config.deepsearch.concurrency.${key} must be a positive integer`);
  }

  const retrieval = ds.retrieval;
  if (!isPlainObject(retrieval)) fail('config.deepsearch.retrieval must be a mapping');
  if (typeof retrieval['full-chapter-when-cut'] !== 'boolean')
    fail('config.deepsearch.retrieval.full-chapter-when-cut must be a boolean');
  if (typeof retrieval['inherit-filter'] !== 'boolean')
    fail('config.deepsearch.retrieval.inherit-filter must be a boolean');
  for (const key of ['seed-k', 'per-query-k', 'max-queries-per-round']) {
    const n = Number(retrieval[key]);
    if (!Number.isInteger(n) || n <= 0)
      fail(`config.deepsearch.retrieval.${key} must be a positive integer`);
  }
  const neighbors = Number(retrieval.neighbors);
  if (!Number.isInteger(neighbors) || neighbors < 0)
    fail('config.deepsearch.retrieval.neighbors must be a non-negative integer');
  const minEvidence = Number(retrieval['min-evidence-score']);
  if (!Number.isFinite(minEvidence) || minEvidence < 0 || minEvidence > 1)
    fail('config.deepsearch.retrieval.min-evidence-score must be in [0,1]');

  const jobs = ds.jobs;
  if (!isPlainObject(jobs)) fail('config.deepsearch.jobs must be a mapping');
  if (typeof jobs.db !== 'string' || !jobs.db)
    fail('config.deepsearch.jobs.db must be a non-empty string');

  const synthesis = ds.synthesis;
  if (!isPlainObject(synthesis)) fail('config.deepsearch.synthesis must be a mapping');
  if (typeof synthesis['require-citations'] !== 'boolean')
    fail('config.deepsearch.synthesis.require-citations must be a boolean');
  if (String(synthesis.verify) !== 'exact-then-fuzzy')
    fail(
      `config.deepsearch.synthesis.verify must be exact-then-fuzzy, got ${String(synthesis.verify)}`,
    );
  const rework = Number(synthesis['rework-on-unsupported']);
  if (!Number.isInteger(rework) || rework < 0)
    fail('config.deepsearch.synthesis.rework-on-unsupported must be a non-negative integer');
}

// Resolve corpus/index.root against the repo root unless already absolute.
export function resolvePath(p: string, base: string = REPO_ROOT): string {
  return path.isAbsolute(p) ? p : path.resolve(base, p);
}

const UPSTREAM_TOKEN_ENVS = ['NOP_LLM_TOKEN', 'OMLX_API_KEY', 'DS_LLM_API_KEY'];
const UPSTREAM_TOKEN_FILE = path.join(homedir(), 'ai-stack/llm-servers/.llm-token');

// Same-machine callers of the local model services must send the shared token too: those
// services bind to the LAN with API-key auth on (see docs/references/local-model-deployment.md)
// and omlx has no loopback exemption once a key is configured. Precedence: an explicit
// config value -> env -> the machine token file. An empty config value falls through
// (config.default.yaml interpolates it as ${DS_LLM_API_KEY:-}).
//
// The file fallback is implicit, so it only applies to endpoints on this machine — the
// shared token must never ride along to a third-party API endpoint.
export function isLocalEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint === '') return false;
  let host: string;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return false;
  }
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  if (/^127\./.test(h)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m === null) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function resolveUpstreamApiKey(explicit?: string | null, endpoint?: unknown): string | null {
  if (explicit !== undefined && explicit !== null && explicit.trim() !== '') return explicit.trim();
  for (const name of UPSTREAM_TOKEN_ENVS) {
    const v = process.env[name];
    if (v !== undefined && v.trim() !== '') return v.trim();
  }
  if (!isLocalEndpoint(endpoint)) return null;
  const file = process.env.NOP_LLM_TOKEN_FILE || UPSTREAM_TOKEN_FILE;
  try {
    const line = (readFileSync(file, 'utf8').split(/\r?\n/, 1)[0] ?? '').trim();
    return line === '' ? null : line;
  } catch {
    return null;
  }
}

// packageRoot: where config.default.yaml lives (tests point this at fixtures).
export async function loadConfig({
  userConfig = null,
  env = process.env,
  packageRoot = PACKAGE_ROOT,
}: {
  userConfig?: string | Record<string, unknown> | null;
  env?: NodeJS.ProcessEnv;
  packageRoot?: string;
} = {}): Promise<AppConfig> {
  const defaults = (await readYamlFile(path.join(packageRoot, 'config.default.yaml'))) as Record<
    string,
    unknown
  >;
  let merged: Record<string, unknown> = defaults;
  if (userConfig) {
    const user =
      typeof userConfig === 'string'
        ? ((await readYamlFile(userConfig)) as Record<string, unknown>)
        : userConfig;
    merged = deepMerge(defaults, user);
  }
  return validateConfig(interpolate(merged, env));
}
