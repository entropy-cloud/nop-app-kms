// lib/llm-provider.mjs — opt-in OpenAI-compatible narrative provider for G3.
//
// Nothing here calls the network on import or on construction. A provider calls
// an endpoint only when `provide()` is invoked with an explicitly supplied
// `fetchImpl`, and even then only after the operator selected `--provider llm`.
// Node builtins only: no cross-package import, no new dependency.
//
// The narrative contract is the one `assertNarrative` enforces; this module adds
// protocol handling and stable error codes around it. The renderer keeps the
// authority on what may be written: every quote is re-located against resolved
// evidence before it reaches a page.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNarrative } from './provider.mjs';
import { buildWikiCostRow, wikiCostTraceId } from './telemetry.mjs';
import { parseYaml } from './yaml.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CONFIG_PATH = path.join(PACKAGE_ROOT, 'config.default.yaml');
export const DEFAULT_PROMPTS_DIR = path.join(PACKAGE_ROOT, 'prompts');
export const USER_DATA_SENTINEL = '{{USER_DATA}}';
export const LLM_PROVIDER_ID = 'llm-openai-compat';
const TOKEN_ENVS = ['NOP_LLM_TOKEN', 'OMLX_API_KEY', 'STARTLUX_API_KEY'];
const DEFAULT_TIMEOUT_MS = 600000;
const INTERPOLATION = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Only transport-layer failures are retried, and only once: two total attempts.
 * The final thrown code is the last transient code observed, so the seam stays
 * stable. Gate findings, HTTP responses and protocol/JSON errors are never
 * retried — a model or gate defect is not a transient condition.
 */
export const RETRYABLE_LLM_CODES = Object.freeze(['LLM_TIMEOUT', 'LLM_CONN']);
export const MAX_LLM_ATTEMPTS = 2;
export const LLM_RETRY_STAGE = 'llm-retry';

/** Stable, machine-checkable codes for every failure this seam can produce. */
export const LLM_ERROR_CODES = Object.freeze([
  'LLM_CONFIG_MISSING',
  'LLM_CONFIG_INVALID',
  'LLM_CONFIG_MISSING_NARRATOR',
  'LLM_CONFIG_ADAPTER',
  'LLM_CONFIG_ENDPOINT',
  'LLM_CONFIG_UNRESOLVED',
  'LLM_PROMPT_MISSING',
  'LLM_PROMPT_SENTINEL',
  'LLM_NO_FETCH',
  'LLM_CONN',
  'LLM_TIMEOUT',
  'LLM_HTTP',
  'LLM_PROTOCOL',
  'LLM_MISSING_CONTENT',
  'LLM_BAD_JSON',
  'LLM_INVALID_NARRATIVE',
]);

export class LlmProviderError extends Error {
  constructor(code, message, { cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'LlmProviderError';
    this.code = code;
  }
}

// ---- config + prompt loading ------------------------------------------------

/** Recursively resolve `${VAR}` / `${VAR:-fallback}` in strings, arrays and maps. */
export function interpolateEnv(value, env = process.env) {
  if (typeof value === 'string') {
    return value.replace(INTERPOLATION, (whole, name, fallback) => {
      const found = env[name];
      if (found !== undefined && found !== null && String(found) !== '') return String(found);
      if (fallback !== undefined) return fallback;
      throw new LlmProviderError('LLM_CONFIG_UNRESOLVED', `unresolved environment variable ${name}`);
    });
  }
  if (Array.isArray(value)) return value.map((item) => interpolateEnv(item, env));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = interpolateEnv(item, env);
    return out;
  }
  return value;
}

/** Parse and interpolate a wiki-gen YAML config. Never imports another package. */
export async function loadConfig(configPath = DEFAULT_CONFIG_PATH, { env = process.env } = {}) {
  let text;
  try {
    text = await readFile(configPath, 'utf8');
  } catch (error) {
    throw new LlmProviderError('LLM_CONFIG_MISSING', `config not found: ${configPath}`, { cause: error });
  }
  let parsed;
  try {
    parsed = parseYaml(text);
  } catch (error) {
    throw new LlmProviderError('LLM_CONFIG_INVALID', `invalid config YAML: ${error.message}`, { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new LlmProviderError('LLM_CONFIG_INVALID', `config must be a mapping: ${configPath}`);
  }
  return interpolateEnv(parsed, env);
}

/** Return the validated `models.narrator` block consumed by createLlmProvider. */
export async function loadNarratorConfig(configPath = DEFAULT_CONFIG_PATH, options = {}) {
  const config = await loadConfig(configPath, options);
  const narrator = config?.models?.narrator;
  if (!narrator || typeof narrator !== 'object' || Array.isArray(narrator)) {
    throw new LlmProviderError('LLM_CONFIG_MISSING_NARRATOR', `models.narrator missing in ${configPath}`);
  }
  if (narrator.adapter !== 'openai-compat') {
    throw new LlmProviderError('LLM_CONFIG_ADAPTER', `models.narrator.adapter must be openai-compat: ${configPath}`);
  }
  if (typeof narrator.endpoint !== 'string' || !narrator.endpoint.trim()) {
    throw new LlmProviderError('LLM_CONFIG_ENDPOINT', `models.narrator.endpoint is required: ${configPath}`);
  }
  return narrator;
}

/**
 * Read the prompt files. `page-user.md` holds a stable prefix followed by the
 * `{{USER_DATA}}` sentinel; everything after it is supplied per call by the
 * provider, so repeated calls with different evidence share a byte-identical
 * prefix.
 */
export async function loadPrompts(
  dir = DEFAULT_PROMPTS_DIR,
  { system: systemName = 'page-system.md', user: userName = 'page-user.md' } = {},
) {
  const systemPath = path.join(dir, systemName);
  const userPath = path.join(dir, userName);
  let systemText;
  let userText;
  try {
    [systemText, userText] = await Promise.all([readFile(systemPath, 'utf8'), readFile(userPath, 'utf8')]);
  } catch (error) {
    throw new LlmProviderError('LLM_PROMPT_MISSING', `prompt file missing: ${error.path ?? dir}`, { cause: error });
  }
  const at = userText.indexOf(USER_DATA_SENTINEL);
  if (at < 0) {
    throw new LlmProviderError('LLM_PROMPT_SENTINEL', `user prompt missing ${USER_DATA_SENTINEL}: ${userPath}`);
  }
  const userPrefix = userText.slice(0, at).trimEnd();
  if (!userPrefix.trim()) {
    throw new LlmProviderError('LLM_PROMPT_SENTINEL', `user prompt has no prefix before ${USER_DATA_SENTINEL}: ${userPath}`);
  }
  return { system: systemText.trim(), userPrefix, userDataSentinel: USER_DATA_SENTINEL };
}

// ---- request assembly -------------------------------------------------------

/** Bearer token is injected from env; the shipped config carries no credential. */
export function resolveBearerToken(modelConfig, env = process.env) {
  const explicit = modelConfig?.['api-key'];
  if (explicit !== undefined && explicit !== null && String(explicit).trim()) return String(explicit).trim();
  const names = typeof modelConfig?.tokenEnv === 'string' && modelConfig.tokenEnv.trim()
    ? [modelConfig.tokenEnv.trim(), ...TOKEN_ENVS]
    : TOKEN_ENVS;
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return null;
}

/** Dynamic tail of the user message: only supplied, non-summary evidence. */
export function buildUserData({ page, evidence = [] } = {}) {
  const records = (Array.isArray(evidence) ? evidence : [])
    .filter((entry) => entry
      && typeof entry === 'object'
      && !Array.isArray(entry)
      && entry.summary !== true
      && typeof entry.uri === 'string'
      && entry.uri
      && typeof entry.text === 'string'
      && entry.text.trim())
    .map((entry) => ({ uri: entry.uri, text: entry.text }));
  return JSON.stringify({
    page: {
      path: typeof page?.path === 'string' ? page.path : '',
      title: typeof page?.title === 'string' ? page.title : '',
    },
    evidence: records,
  });
}

/** Strip an optional ```json fence, parse strictly, then enforce the contract. */
export function parseNarrative(raw) {
  let text = String(raw ?? '');
  const fenced = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?\n?$/i.exec(text);
  if (fenced) text = fenced[1];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new LlmProviderError('LLM_BAD_JSON', `model output is not strict JSON: ${error.message}`, { cause: error });
  }
  if (!Array.isArray(parsed?.diagrams)) {
    throw new LlmProviderError('LLM_INVALID_NARRATIVE', 'provider: diagrams must be a list');
  }
  try {
    return assertNarrative(parsed);
  } catch (error) {
    throw new LlmProviderError('LLM_INVALID_NARRATIVE', error.message, { cause: error });
  }
}

function normalizePrompts(prompts) {
  if (!prompts || typeof prompts !== 'object' || Array.isArray(prompts)
    || typeof prompts.system !== 'string' || !prompts.system.trim()
    || typeof prompts.userPrefix !== 'string' || !prompts.userPrefix.trim()) {
    throw new LlmProviderError('LLM_PROMPT_MISSING', 'prompts must provide system and userPrefix strings');
  }
  return { system: prompts.system, userPrefix: prompts.userPrefix };
}

/**
 * Build one retry telemetry row using the unchanged cost-ledger shape. The
 * per-attempt trace id keeps successive retries distinct under replay dedupe;
 * no new field and no new ledger is introduced.
 */
export function buildRetryCostRow(modelConfig, { library, runId, stage } = {}, attempt = 1, ms = 0) {
  const lib = typeof library === 'string' && library ? library : 'default';
  const run = typeof runId === 'string' && runId ? runId : 'run-local';
  const name = typeof stage === 'string' && stage ? stage : LLM_RETRY_STAGE;
  return buildWikiCostRow({
    traceId: wikiCostTraceId(lib, `${name}#${attempt}`, run),
    library: lib,
    stage: name,
    model: String(modelConfig?.model ?? 'llm'),
    promptChars: 0,
    outputChars: 0,
    ms,
    outcome: 'error',
  });
}

/**
 * Create the opt-in provider. `fetchImpl` is intentionally required at call
 * time: importing or constructing this module never reaches the network.
 */
export function createLlmProvider(modelConfig, options = {}) {
  if (!modelConfig || typeof modelConfig !== 'object' || Array.isArray(modelConfig)) {
    throw new LlmProviderError('LLM_CONFIG_INVALID', 'modelConfig must be a mapping');
  }
  const endpoint = String(modelConfig.endpoint ?? '').replace(/\/+$/, '');
  if (!endpoint) throw new LlmProviderError('LLM_CONFIG_ENDPOINT', 'models.narrator.endpoint is required');
  const url = `${endpoint}/v1/chat/completions`;
  const configuredTimeout = Number(modelConfig['timeout-ms']);
  const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? configuredTimeout
    : DEFAULT_TIMEOUT_MS;
  const defaultParams = modelConfig.params && typeof modelConfig.params === 'object' && !Array.isArray(modelConfig.params)
    ? modelConfig.params
    : {};
  const chatTemplateKwargs = modelConfig.chat_template_kwargs
    && typeof modelConfig.chat_template_kwargs === 'object'
    && !Array.isArray(modelConfig.chat_template_kwargs)
    ? modelConfig.chat_template_kwargs
    : null;
  const token = resolveBearerToken(modelConfig, options.env ?? process.env);
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const prompts = normalizePrompts(options.prompts);
  const fetcher = options.fetchImpl;
  const onRetry = typeof options.onRetry === 'function' ? options.onRetry : null;
  const retryContext = options.retryTelemetry && typeof options.retryTelemetry === 'object'
    && !Array.isArray(options.retryTelemetry)
    ? options.retryTelemetry
    : {};

  return {
    id: LLM_PROVIDER_ID,
    endpoint,

    async provide({ page, evidence = [], params = {} } = {}) {
      if (typeof fetcher !== 'function') {
        throw new LlmProviderError('LLM_NO_FETCH', 'createLlmProvider requires an explicit fetchImpl');
      }
      const body = {
        model: modelConfig.model,
        ...(chatTemplateKwargs ? { chat_template_kwargs: chatTemplateKwargs } : {}),
        ...defaultParams,
        ...params,
        stream: false,
        messages: [
          { role: 'system', content: prompts.system },
          { role: 'user', content: `${prompts.userPrefix}\n\n${buildUserData({ page, evidence })}` },
        ],
      };

      // One attempt covers only the transport and its response. Any protocol,
      // HTTP, JSON or narrative defect is terminal for that attempt and is never
      // retried; only LLM_TIMEOUT / LLM_CONN re-enter the loop.
      const requestOnce = async () => {
        let response;
        try {
          response = await fetcher(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
            throw new LlmProviderError('LLM_TIMEOUT', `request to ${url} timed out after ${timeoutMs}ms`, { cause: error });
          }
          throw new LlmProviderError('LLM_CONN', `cannot reach ${url}: ${error?.message ?? error}`, { cause: error });
        }
        if (!response || typeof response.text !== 'function') {
          throw new LlmProviderError('LLM_PROTOCOL', 'fetch response has no text() method');
        }
        const text = await response.text();
        if (response.ok === false) {
          throw new LlmProviderError('LLM_HTTP', `HTTP ${response.status} from ${url}: ${String(text).slice(0, 120)}`);
        }
        let envelope;
        try {
          envelope = JSON.parse(text);
        } catch (error) {
          throw new LlmProviderError('LLM_PROTOCOL', `non-JSON response from ${url}: ${String(text).slice(0, 120)}`, { cause: error });
        }
        const content = envelope?.choices?.[0]?.message?.content;
        if (typeof content !== 'string') {
          throw new LlmProviderError('LLM_MISSING_CONTENT', `response missing choices[0].message.content: ${JSON.stringify(envelope).slice(0, 120)}`);
        }
        return parseNarrative(content);
      };

      for (let attempt = 1; attempt <= MAX_LLM_ATTEMPTS; attempt += 1) {
        const begunAt = Date.now();
        try {
          return await requestOnce();
        } catch (error) {
          const transient = error instanceof LlmProviderError && RETRYABLE_LLM_CODES.includes(error.code);
          if (!transient || attempt >= MAX_LLM_ATTEMPTS) throw error;
          if (onRetry) {
            try {
              onRetry(buildRetryCostRow(modelConfig, retryContext, attempt, Date.now() - begunAt));
            } catch {
              // Telemetry is observational: a broken sink never breaks generation.
            }
          }
        }
      }
      return undefined; // unreachable: the loop returns or throws on every path
    },
  };
}
