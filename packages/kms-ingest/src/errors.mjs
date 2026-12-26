// src/errors.mjs — the closed error-code registry from the owner doc §Errors.
// One code, exactly one default HTTP status. `disk-full` is 507 (Insufficient
// Storage) and never 503.

export const ERROR_STATUS = Object.freeze({
  'bad-request': 400,
  'invalid-parameter': 400,
  'invalid-content-type': 415,
  'invalid-pdf': 400,
  'invalid-format': 400,
  'upload-empty': 400,
  'upload-too-large': 413,
  unauthorized: 401,
  forbidden: 403,
  'not-found': 404,
  'method-not-allowed': 405,
  conflict: 409,
  'rate-limited': 429,
  'queue-full': 503,
  'disk-full': 507,
  'job-not-active': 409,
  'job-not-retryable': 409,
  'job-not-finished': 409,
  'result-unavailable': 409,
  'path-not-allowed': 400,
  'service-unavailable': 503,
  'internal-error': 500,
});

export const ERROR_CODES = Object.freeze(Object.keys(ERROR_STATUS));

// `headers` is the one channel for response headers that belong to an error
// (WWW-Authenticate on 401, Retry-After on 429). No route sets them ad hoc.
export class HttpError extends Error {
  constructor(code, message, details, headers) {
    super(message);
    this.name = 'HttpError';
    this.code = code;
    this.status = ERROR_STATUS[code] ?? 500;
    if (details !== undefined) this.details = details;
    if (headers !== undefined && headers !== null) this.headers = headers;
  }
}

export function errorFor(code, message, details, headers) {
  return new HttpError(code, message, details, headers);
}

export function isKnownCode(code) {
  return Object.hasOwn(ERROR_STATUS, String(code));
}

// Canonical error-code namespace: every registry code projects as
// `nop.err.kms.ingest.<code>` on the wire (docs/analysis/2026-12-26-unified-canonical-map.md §2).
export function apiCodeFor(code) {
  const raw = String(code ?? 'internal-error');
  if (raw.startsWith('nop.err.')) return raw;
  return `nop.err.kms.ingest.${raw}`;
}
