// src/api.js — single AJAX adapter for the console.
//
// Every component calls `jfetch(...)`; no call site knows about the response envelope,
// the token header, error codes, or the /r/{BizObj}__{method} operation surface. When the
// server moves from the TypeScript adapters to the Java implementation, switch RPC_MODE to
// 'canonical' (window.KQ_RPC_MODE or VITE_KQ_RPC_MODE) — no component changes are needed.

export const $ = (id) => document.getElementById(id);

// RPC_MODE=legacy keeps today's TypeScript routes; RPC_MODE=canonical calls the same
// operations through /r/{operationName}. Both are unwrapped identically below.
const RPC_MODE =
  (typeof window !== 'undefined' && window.KQ_RPC_MODE) ||
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_KQ_RPC_MODE) ||
  'legacy';

// nop-style error codes: nop.err.[module].[subdomain].[error], English messages.
export const KQ_ERRORS = Object.freeze({
  INVALID_PARAMETER: 'nop.err.kq.search.invalid-parameter',
  INVALID_SELECTION: 'nop.err.kq.search.invalid-selection',
  INDEX_NOT_READY: 'nop.err.kq.index.not-ready',
  AUTH_REQUIRED: 'nop.err.kq.auth.required',
  PERMISSION_DENIED: 'nop.err.kq.auth.permission-denied',
  NOT_FOUND: 'nop.err.kq.doc.not-found',
  LLM_UNAVAILABLE: 'nop.err.kq.analysis.llm-unavailable',
  INTERNAL: 'nop.err.kq.internal',
  ROUTE_MULTI_LIBRARY: 'nop.err.kq.route.multi-library',
  POLICY_DENIED: 'nop.err.kq.policy.denied',
  POLICY_APPROVAL_REQUIRED: 'nop.err.kq.policy.approval-required',
});

export class KqsError extends Error {
  constructor(status, code, msg, detail) {
    super(msg || code);
    this.name = 'KqsError';
    this.status = status;
    this.code = code;
    this.msg = msg || '';
    this.detail = detail;
  }
}

// Legacy path -> canonical operation. One table, not per-component edits.
const OPERATION_BY_PATH = [
  [/^\/search$/, 'KnowledgeQueryApi__search'],
  [/^\/v1\/search$/, 'KnowledgeQueryApi__search'],
  [/^\/deepsearch(?:\/jobs.*)?$/, 'KnowledgeQueryApi__deepsearch'],
  [/^\/v1\/deepsearch(?:\/.*)?$/, 'KnowledgeQueryApi__deepsearch'],
  [/^\/chapter$/, 'KnowledgeQueryApi__readChapter'],
  [/^\/v1\/chapter$/, 'KnowledgeQueryApi__readChapter'],
  [/^\/doc-structure$/, 'KnowledgeQueryApi__readChapter'],
  [/^\/v1\/graph\/neighbors$/, 'KnowledgeQueryApi__graphNeighbors'],
  [/^\/v1\/graph\/path$/, 'KnowledgeQueryApi__graphPath'],
  [/^\/stats$/, 'KnowledgeQueryApi__stats'],
  [/^\/v1\/stats$/, 'KnowledgeQueryApi__stats'],
  [/^\/health$/, 'KnowledgeQueryApi__stats'],
  [/^\/baseline$/, 'KnowledgeQueryApi__stats'],
  [/^\/domain\//, 'KnowledgeQueryApi__domain'],
  [/^\/v1\/domain\//, 'KnowledgeQueryApi__domain'],
  [/^\/admin\/reindex$/, 'KnowledgeQueryApi__reindex'],
  // WI8 traceability (WI10 console views). Rows with a third element carry the flat
  // canonical parameter a trailing path segment maps to (the /r/ face takes flat args,
  // not path parameters).
  [/^\/v1\/traceability\/requirement\/(.+)$/, 'KnowledgeQueryApi__traceability', 'requirementId'],
  [/^\/v1\/traceability\/gaps$/, 'KnowledgeQueryApi__traceabilityGaps'],
  [/^\/v1\/traceability\/symbol\/(.+)$/, 'KnowledgeQueryApi__symbolTrace', 'ref'],
];

function operationFor(path) {
  for (const row of OPERATION_BY_PATH) if (row[0].test(path)) return row;
  return null;
}

// Page-level auth (WI-O2 deployments bind non-loopback and therefore require a token):
// the console is opened as `/?token=<token>`, the token is remembered for the tab session,
// taken out of the address bar, and re-forwarded as an Authorization header on every call.
const TOKEN_KEY = 'kqs-token';

function authToken() {
  const fromUrl = new URLSearchParams(window.location.search).get('token');
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    const page = new URL(window.location.href);
    page.searchParams.delete('token');
    window.history.replaceState(null, '', page);
    return fromUrl;
  }
  return sessionStorage.getItem(TOKEN_KEY) || '';
}

// ApiResponse envelope (nop platform): success = {status:0,data}; failure =
// {status:-1,code,msg}. A legacy body without `status` passes through unchanged so the
// console keeps working against the TypeScript adapters during the migration.
function unwrap(body, response) {
  if (!body || typeof body !== 'object') return body;
  if ('status' in body && ('data' in body || 'code' in body || 'msg' in body)) {
    if (body.status === 0) return body.data;
    throw new KqsError(body.status, body.code || KQ_ERRORS.INTERNAL, body.msg, body.errors);
  }
  if (body.error) {
    const e = body.error;
    throw new KqsError(response?.status ?? -1, e.code || KQ_ERRORS.INTERNAL, e.message || e.msg);
  }
  return body;
}

/**
 * Canonical entry point. `operationName` is e.g. KnowledgeQueryApi__search.
 * `selection` is a nop-style @selection string; it is sent in the body (POST) or as a
 * query parameter (GET) and is interpreted by the server, never by call sites.
 */
export async function rpc(operationName, params = {}, { selection, method = 'POST' } = {}) {
  const url = `/r/${operationName}`;
  const payload = { ...params };
  if (selection) payload['@selection'] = selection;
  return request(
    url,
    {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(payload),
    },
    { selection, method, params },
  );
}

/**
 * Backwards-compatible adapter: components keep calling jfetch('/search', {...}).
 * It resolves the canonical operation, builds the @selection when one is supplied in
 * init.selection, and unwraps either response shape.
 */
export async function jfetch(url, init = {}) {
  const { selection, ...rest } = init;
  const [pathname, query = ''] = url.split('?');
  const row = operationFor(pathname);
  let target = url;
  if (RPC_MODE === 'canonical' && row) {
    // The query string travels to the canonical face too (e.g. ?kind= on the gaps
    // report), and a captured path segment becomes its flat parameter.
    const params = new URLSearchParams(query);
    if (row[2]) params.set(row[2], decodeURIComponent(pathname.match(row[0])[1]));
    const qs = params.toString();
    target = `/r/${row[1]}${qs ? `?${qs}` : ''}`;
  }
  if (selection && typeof rest.body === 'string') {
    try {
      const payload = JSON.parse(rest.body);
      payload['@selection'] = selection;
      rest.body = JSON.stringify(payload);
    } catch {
      // non-JSON body: leave it to the caller; selection is still sent for GET
    }
  }
  return request(target, rest, { selection });
}

async function request(target, init, { selection } = {}) {
  const token = authToken();
  let url = target;
  if (selection && init.method === 'GET') {
    const u = new URL(target, window.location.origin);
    u.searchParams.set('@selection', selection);
    url = u.pathname + u.search;
  }
  const r = await fetch(
    url,
    token
      ? { ...init, headers: { ...(init?.headers ?? {}), authorization: `Bearer ${token}` } }
      : init,
  );
  const body = await r.json().catch(() => ({}));
  if (!r.ok && !('status' in (body || {}))) {
    throw new KqsError(r.status, KQ_ERRORS.INTERNAL, body.error || `${r.status}`);
  }
  return unwrap(body, r);
}

export const fmtInt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
export const fmtMs = (ms) =>
  ms == null ? '—' : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
export const fmtAgo = (iso) => {
  if (!iso) return '—';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

// Initial letter of a document class, for the chip tint (A/B/C/D/E).
export const classTint = (c) => String(c || '?').toLowerCase();

// Keyboard activation for elements that carry an interactive role but are not native
// buttons, so dense console layouts keep Enter/Space support without markup changes.
export const activate = (action) => (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    action();
  }
};
