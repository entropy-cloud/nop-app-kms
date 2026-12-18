// src/core/http.mjs — shared provider plumbing: error taxonomy and fetch wiring.
//
// Error kinds: 'conn' (unreachable) | 'timeout' | 'http' (non-2xx) | 'protocol'
// (malformed response). All adapters map transport failures onto these so callers
// can apply uniform retry/fail policy.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

// The model services bind to the LAN with API-key auth on (bin/omlx.sh, bin/startlux.sh).
// One machine-level token file backs both: the launch scripts read it to enable auth, and
// clients read it here so same-machine calls keep working once the bind is no longer
// loopback-only (omlx has no loopback exemption once a key is configured — server.py:363).
// Precedence: config `api-key` -> env -> token file (NOP_LLM_TOKEN_FILE overrides the path,
// pointing it at a non-existent path is how a test disables the fallback).
const DEFAULT_TOKEN_FILE = `${homedir()}/ai-stack/llm-servers/.llm-token`;
const TOKEN_ENVS = ['NOP_LLM_TOKEN', 'OMLX_API_KEY', 'STARTLUX_API_KEY'];

// The token file fallback is implicit, so it is only ever handed to this machine's own
// services: a configured/ambient key is user intent, but the shared file must never ride
// along to a third-party endpoint that happens to sit in the same config block.
export function isLocalEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint) return false;
  let host;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return false;
  }
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  if (/^127\./.test(h)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function resolveLlmToken(config = {}, endpoint = config.endpoint) {
  const explicit = config['api-key'];
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    return String(explicit).trim();
  }
  for (const name of TOKEN_ENVS) {
    const v = process.env[name];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  if (!isLocalEndpoint(endpoint)) return null;
  try {
    const file = process.env.NOP_LLM_TOKEN_FILE || DEFAULT_TOKEN_FILE;
    const line = readFileSync(file, 'utf8').split(/\r?\n/, 1)[0] || '';
    return line.trim() || null;
  } catch {
    return null;
  }
}

export function bearerHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export class ProviderError extends Error {
  constructor(kind, message, { status = null, cause = null } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = status;
    this.cause = cause;
  }
}

export function isProviderError(e) {
  return e instanceof ProviderError;
}

export function normalizeFetch(fetchImpl) {
  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') throw new ProviderError('conn', 'no fetch implementation available');
  return f.bind(globalThis);
}

export async function requestJson(fetchImpl, url, body, { timeoutMs, headers = {} }) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new ProviderError('timeout', `request to ${url} timed out after ${timeoutMs}ms`, { cause: e });
    }
    throw new ProviderError('conn', `cannot reach ${url}: ${e.message}`, { cause: e });
  }
  const text = await res.text();
  if (!res.ok) {
    throw new ProviderError('http', `HTTP ${res.status} from ${url}: ${text.slice(0, 200)}`, { status: res.status });
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ProviderError('protocol', `non-JSON response from ${url}: ${text.slice(0, 120)}`, { cause: e });
  }
}
