// src/envelope.mjs — the one JSON envelope and the raw-body helpers.
// Canonical success: { status: 0, data }      (docs/architecture/api-response-conventions.md §2)
// Canonical failure: { status: -1, code, msg, errors? }

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

import { apiCodeFor, HttpError } from './errors.mjs';

const JSON_TYPE = 'application/json; charset=utf-8';

function writeBody(res, status, body, contentType, requestId, headers = {}) {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    'x-request-id': requestId,
    ...headers,
  });
  res.end(body);
}

export function sendJson(res, status, data, requestId, headers = {}) {
  writeBody(res, status, JSON.stringify({ ok: true, data, requestId }), JSON_TYPE, requestId, headers);
}

// Canonical ApiResponse success envelope for /r/ and /f/ operations.
export function sendApi(res, status, data, requestId, headers = {}) {
  writeBody(
    res,
    status,
    JSON.stringify({ status: 0, data }),
    JSON_TYPE,
    requestId,
    headers,
  );
}

export function sendError(res, error, requestId) {
  const code = error?.code ?? 'internal-error';
  const message = error?.message ?? 'Internal error';
  const status = error?.status ?? 500;
  // Error-carried headers (WWW-Authenticate, Retry-After) are applied before
  // the envelope is written; writeBody's own headers win on a collision.
  const headers = error?.headers && typeof error.headers === 'object' ? error.headers : {};
  // ApiResponse failure envelope: status=-1 plus the nop-style code; details
  // travel as `errors` (nop's error-params channel), never inside data.
  const body = { status: -1, code: apiCodeFor(code), msg: message };
  if (error?.details !== undefined) body.errors = error.details;
  writeBody(
    res,
    status,
    JSON.stringify(body),
    JSON_TYPE,
    requestId,
    headers,
  );
}

export function sendText(res, status, text, requestId, contentType = 'text/plain; charset=utf-8') {
  writeBody(res, status, String(text), contentType, requestId);
}

// Raw binary body (ZIP and friends). HEAD writes the same headers and no body.
export function sendBinary(
  res,
  status,
  body,
  { headers = {}, contentType = 'application/octet-stream', method = 'GET', requestId } = {},
) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': buffer.length,
    ...(requestId !== undefined ? { 'x-request-id': requestId } : {}),
    ...headers,
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(buffer);
}

// Stream one file with its real size. The file is stat'ed before any header is
// written, so a stat error is still a standard 500 envelope from the router.
// HEAD ends after the headers and never calls createStream (the no-read seam).
// A stream error after the headers destroys the response and is logged; it can
// never become an unhandled rejection.
// `onDone` runs exactly once when the response is finished, closed or failed
// (and after HEAD headers): derived artifacts use it to unlink themselves.
export async function sendFile(
  res,
  status,
  filePath,
  {
    headers = {},
    contentType,
    method = 'GET',
    requestId,
    log,
    createStream = createReadStream,
    onDone = null,
  } = {},
) {
  const runOnDone = async () => {
    if (typeof onDone !== 'function') return;
    try {
      await onDone();
    } catch (error) {
      log?.error?.({ event: 'result.cleanup-error', path: filePath, message: error.message });
    }
  };

  let info;
  try {
    info = await stat(filePath);
  } catch {
    await runOnDone();
    throw new HttpError('internal-error', 'Internal server error', { reason: 'stat-failed' });
  }

  res.writeHead(status, {
    ...(contentType ? { 'content-type': contentType } : {}),
    'content-length': info.size,
    ...(requestId !== undefined ? { 'x-request-id': requestId } : {}),
    ...headers,
  });

  if (method === 'HEAD') {
    res.end();
    await runOnDone();
    return;
  }

  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      void runOnDone().finally(resolve);
    };

    let stream;
    try {
      stream = createStream(filePath);
    } catch (error) {
      log?.error?.({ event: 'result.stream-error', path: filePath, message: error.message });
      res.destroy?.(error);
      done();
      return;
    }

    stream.on('error', (error) => {
      log?.error?.({ event: 'result.stream-error', path: filePath, message: error.message });
      res.destroy?.(error);
      done();
    });
    res.on('close', done);
    res.on('finish', done);
    stream.pipe(res);
  });
}

export function sendNoContent(res, status, requestId) {
  res.writeHead(status, { 'x-request-id': requestId });
  res.end();
}

// HEAD: same status and headers (Content-Type, Content-Length, X-Request-Id) as
// the GET response would have, with the body suppressed.
export function sendHead(
  res,
  status,
  body,
  requestId,
  { contentType = JSON_TYPE, headers = {} } = {},
) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(text),
    'x-request-id': requestId,
    ...headers,
  });
  res.end();
}
