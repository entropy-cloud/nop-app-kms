// src/auth.mjs — the token model and the one auth gate.
//
// Tokens live only in the two documented environment variables referenced by
// config.auth.tokens; the gate keeps SHA-256 digests and compares them in
// constant time. Plaintext values are returned once as `secrets` so the logger
// can redact them, and are never logged, stored or echoed in an error.

import { createHash, timingSafeEqual } from 'node:crypto';

import { AUTH_SCOPES } from './contract.mjs';
import { ConfigError, validateAuthTokens } from './config.mjs';
import { errorFor } from './errors.mjs';

const CHALLENGE = Object.freeze({ 'WWW-Authenticate': 'Bearer realm="pdf-pipeline"' });

export function unauthorized(message = 'Missing or invalid credentials') {
  return errorFor('unauthorized', message, undefined, CHALLENGE);
}

export function forbidden(requiredScope, tokenId) {
  return errorFor('forbidden', 'Token lacks the required scope', { requiredScope, tokenId });
}

function normalizedHeaders(headers) {
  const map = new Map();
  if (!headers || typeof headers !== 'object') return map;
  for (const [key, value] of Object.entries(headers)) {
    map.set(String(key).toLowerCase(), value);
  }
  return map;
}

// One header value: an array is accepted only when every value is identical.
function headerValue(map, name) {
  const raw = map.get(name);
  if (raw === undefined || raw === null) return null;
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    const first = String(raw[0]);
    if (!raw.every((value) => String(value) === first)) {
      throw errorFor('bad-request', `Duplicate ${name} headers with different values`, {
        reason: 'duplicate-credentials',
      });
    }
    return first;
  }
  return String(raw);
}

// The presented credential, or an HttpError:
//   401 unauthorized              no credential, empty token, non-Bearer scheme
//   400 bad-request               conflicting Authorization / X-Api-Key values,
//                                 or a duplicate header with different values
// Authorization (Bearer) wins over X-Api-Key; identical values are one credential.
export function parseCredential(headers) {
  const map = normalizedHeaders(headers);
  const authorization = headerValue(map, 'authorization');
  const apiKey = headerValue(map, 'x-api-key');

  let bearer = null;
  if (authorization !== null) {
    const match = /^\s*(\S+)(?:\s+([\s\S]*))?\s*$/.exec(authorization);
    const scheme = match ? match[1].toLowerCase() : '';
    if (scheme !== 'bearer') throw unauthorized();
    bearer = (match[2] ?? '').trim();
    if (bearer === '') throw unauthorized();
  }

  const key = apiKey === null ? null : apiKey.trim();
  if (bearer !== null && key !== null && key !== bearer) {
    throw errorFor('bad-request', 'Authorization and X-Api-Key carry different credentials', {
      reason: 'conflicting-credentials',
    });
  }
  if (bearer !== null) return bearer;
  if (key !== null) {
    if (key === '') throw unauthorized();
    return key;
  }
  throw unauthorized();
}

export function createAuthGate({ config, env = process.env, log = null } = {}) {
  const declared = config?.auth?.tokens ?? [];
  validateAuthTokens(declared);
  const required = config?.auth?.required === true;

  const resolved = [];
  for (const entry of declared) {
    const raw = env?.[entry.tokenEnv];
    // Absent and empty/whitespace-only values are skipped: an empty secret is
    // never hashed, so an empty presented token can never authenticate.
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value === '') continue;
    resolved.push({
      id: entry.id,
      digest: createHash('sha256').update(value, 'utf8').digest(),
      scopes: [...entry.scopes],
      secret: value,
    });
  }

  const byDigest = new Map();
  for (const entry of resolved) {
    const hex = entry.digest.toString('hex');
    if (byDigest.has(hex)) {
      throw new ConfigError(
        'auth.tokens',
        `auth.tokens entries ${byDigest.get(hex)} and ${entry.id} resolve to the same token`,
      );
    }
    byDigest.set(hex, entry.id);
  }

  if (required && resolved.length === 0) {
    throw new ConfigError('auth.tokens', 'auth.required needs at least one resolved token');
  }

  const entries = resolved.map(({ id, digest, scopes }) => ({
    id,
    digest,
    scopes: Object.freeze(scopes),
  }));
  const secrets = resolved.map((entry) => entry.secret);

  function authenticate(req) {
    if (!required) return { id: 'anonymous', scopes: [...AUTH_SCOPES] };
    const token = parseCredential(req?.headers ?? {});
    const digest = createHash('sha256').update(token, 'utf8').digest();
    // No early exit: every configured digest is compared on every attempt.
    let matched = null;
    for (const entry of entries) {
      const same = entry.digest.length === digest.length && timingSafeEqual(entry.digest, digest);
      if (same && matched === null) matched = entry;
    }
    if (matched === null) {
      log?.warn?.({ event: 'auth.rejected', reason: 'invalid-token' });
      throw unauthorized();
    }
    return { id: matched.id, scopes: [...matched.scopes] };
  }

  return {
    required,
    tokenCount: entries.length,
    secrets,
    authenticate,
    scopes: [...AUTH_SCOPES],
  };
}
