// src/log.ts — the single stderr sink with redaction (deepsearch design §10.2).
//
// Every stderr write in the service funnels through here so secrets (Authorization
// headers, Bearer tokens, api-key query parameters, configured secret VALUES) cannot
// leak through an unredacted backdoor: error stacks from the HTTP 500 handler, the store
// migration notices, CLI error printing and the MCP loop all print through these helpers.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, statSync } from 'node:fs';
import path from 'node:path';

const QUERY_SECRET_KEYS =
  /(^|[?&\s"'])(api[-_]?key|access[-_]?token|token|key|sig|signature)(=)[^&\s'"]+/gi;

const HEADER_PATTERNS: RegExp[] = [
  /(authorization["']?\s*[:=]\s*["']?)(bearer\s+)?[^\s'",}&]{6,}/gi,
  /(bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi,
  /(api[-_]?key["']?\s*[:=]\s*["']?)[^\s'",}&]{6,}/gi,
];

export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  out = out.replace(QUERY_SECRET_KEYS, '$1$2$3[REDACTED]');
  for (const re of HEADER_PATTERNS) out = out.replace(re, '$1[REDACTED]');
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      // split to survive a secret embedded in a longer token (e.g. inside a stack frame)
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

// ---- JSON-aware redaction for durable telemetry (improvement design §6) ----
//
// stderr's text redactor masks VALUES; telemetry needs a stricter rule. Only allowlisted
// fields are serialized at all, and `detail` is a closed map: free-form strings (document
// quotes, query text, messages) are dropped, never merely pattern-redacted. This is the
// single gate every event/cost row passes through before it reaches disk or an API reply.

const SECRET_KEY_SET = new Set(
  ['token', 'api-key', 'authorization', 'secret', 'password', 'q', 'query', 'text', 'fullText'].map(
    (k) => k.toLowerCase().replace(/[-_\s]/g, ''),
  ),
);

function isSecretKey(key: string): boolean {
  return SECRET_KEY_SET.has(key.toLowerCase().replace(/[-_\s]/g, ''));
}

// Only the fields of the two durable schemas can survive anywhere in a telemetry row.
const ALLOWED_JSON_KEYS = new Set([
  'id',
  'ts',
  'traceId',
  'spanId',
  'operation',
  'library',
  'stage',
  'event',
  'outcome',
  'detail',
  'model',
  'inputTokens',
  'outputTokens',
  'ms',
]);

const DETAIL_KEYS = new Set([
  'code',
  'count',
  'model',
  'stage',
  'mode',
  'verdict',
  'scope',
  'latencyMs',
  'indexCallsSaved',
]);

// Fixed string domains for the only string-valued detail fields. Everything not in these
// sets is dropped: a document sentence in `detail.quote` cannot survive via a code path.
const DETAIL_ENUMS: Record<string, ReadonlySet<string> | undefined> = {
  code: new Set([
    'ok',
    'error',
    'nop.err.kq.search.invalid-parameter',
    'nop.err.kq.search.invalid-selection',
    'nop.err.kq.index.not-ready',
    'nop.err.kq.auth.required',
    'nop.err.kq.auth.permission-denied',
    'nop.err.kq.doc.not-found',
    'nop.err.kq.analysis.llm-unavailable',
    'nop.err.kq.internal',
    'nop.err.kq.policy.denied',
    'nop.err.kq.policy.approval-required',
    'nop.err.kq.route.multi-library',
    // accounts: nop-auth codes plus the KMS canonical extensions
    'nop.err.auth.session-expired',
    'nop.err.auth.no-permission',
    'nop.err.auth.login-check-fail',
    'nop.err.auth.login-with-unknown-user',
    'nop.err.auth.login-check-fail-too-many-times',
    'nop.err.auth.user-not-allow-login',
    'nop.err.auth.invalid-login-request',
    'nop.err.auth.password-not-match',
    'nop.err.auth.password-length-too-short',
    'nop.err.kq.user-not-found',
    'nop.err.kq.registry.not-configured',
  ]),
  stage: new Set([
    'dispatch',
    'auth',
    'search',
    'synthesize',
    'deepsearch',
    'compileStatus',
    'claims',
    'lineage',
    'route',
    'events',
    'cost',
  ]),
  mode: new Set(['compact', 'refine', 'tree']),
  verdict: new Set(['unchanged', 'changed', 'drift', 'incomplete']),
  // resource scopes (auth) and route scopes (WI7) share the one closed string field.
  scope: new Set([
    'search',
    'deepsearch',
    'graph',
    'domain',
    'admin',
    'in-scope',
    'needs-retrieval',
    'out-of-scope',
    'unsupported',
  ]),
};

type DetailValue = number | boolean | string;

function redactDetail(value: unknown): Record<string, DetailValue> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, DetailValue> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!DETAIL_KEYS.has(key)) continue;
    if (typeof raw === 'number' && Number.isFinite(raw)) out[key] = raw;
    else if (typeof raw === 'boolean') out[key] = raw;
    else if (typeof raw === 'string' && DETAIL_ENUMS[key]?.has(raw)) out[key] = redact(raw);
    // nested objects/arrays and every other string are dropped
  }
  return out;
}

export function redactJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactJson(v)).filter((v) => v !== undefined);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (!ALLOWED_JSON_KEYS.has(key) || isSecretKey(key)) continue;
      if (key === 'detail') {
        const detail = redactDetail(raw);
        if (detail) out[key] = detail;
        continue;
      }
      const clean = redactJson(raw);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  return undefined;
}

// Replacement for direct process.stderr.write calls. Never throws: a logging failure
// must not take down the request path it is trying to report about.
/** CLI stdout sink: same best-effort contract as stderrLine, no redaction (stdout is
 *  the tool's own envelope, never free-form diagnostics). */
export function stdoutLine(text: string): void {
  try {
    process.stdout.write(`${text}\n`);
  } catch {
    /* best effort */
  }
}

export function stderrLine(text: string, secrets: string[] = []): void {
  try {
    process.stderr.write(`${redact(text, secrets)}\n`);
  } catch {
    /* best effort */
  }
}

// The `log = (...m) => ...` factory used across the service; secrets come from config
// where a logger is built with config in hand (server.ts), plain elsewhere.
export function makeStderrLog(prefix: string, secrets: string[] = []): (...m: unknown[]) => void {
  return (...m: unknown[]) => {
    stderrLine(`${prefix}: ${m.map((x) => String(x)).join(' ')}`, secrets);
  };
}

// ---- rotating file sink (WI-O1) ----
//
// serve-mode deployments write server.log next to the index (deploy runbook §日志): one
// file per UTC day (server.log-YYYY-MM-DD), appended, redacted, flushed synchronously —
// the request path never awaits logging, and a rotation is just "next line, new file".
// stderr keeps mirroring every line: launchd/systemd capture it, and operators tailing
// the console lose nothing.
export interface RotatingLogOptions {
  dir: string;
  prefix?: string; // "server" -> server.log-YYYY-MM-DD
  secrets?: string[];
  maxFileBytes?: number; // hard cap per day-file; beyond it the file is truncated-rotated
}

export function makeRotatingLog(
  prefix: string,
  secrets: string[],
  options: RotatingLogOptions | null,
): (...m: unknown[]) => void {
  const stderr = makeStderrLog(prefix, secrets);
  if (!options) return stderr;
  const { dir, maxFileBytes = 64 * 1024 * 1024 } = options;
  let currentDay = '';
  let fd: number | null = null;
  let currentPath = '';
  const openFor = (day: string): number | null => {
    try {
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${options.prefix ?? 'server'}.log-${day}`);
      if (file !== currentPath) {
        if (fd !== null) closeSync(fd);
        currentPath = file;
        fd = openSync(file, 'a');
      }
      if (existsSync(file) && statSync(file).size > maxFileBytes) {
        // one-day files should never reach this; the cap keeps a runaway loop from
        // filling the disk between operator look-ins
        closeSync(fd as number);
        fd = openSync(file, 'w');
      }
      return fd;
    } catch {
      return null; // disk full, read-only fs: stderr still carries the line
    }
  };
  return (...m: unknown[]) => {
    const line = `${prefix}: ${m.map((x) => String(x)).join(' ')}`;
    stderrLine(line, secrets);
    try {
      const day = new Date().toISOString().slice(0, 10);
      if (day !== currentDay || fd === null) {
        if (fd !== null) closeSync(fd);
        currentDay = day;
        fd = openFor(day);
      }
      if (fd !== null) appendFileSync(fd, `${redact(line, secrets)}\n`);
    } catch {
      /* best effort: stderr already has it */
    }
  };
}
