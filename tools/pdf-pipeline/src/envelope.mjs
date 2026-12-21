// src/envelope.mjs — the one JSON envelope and the raw-body helpers.
// Success: { ok: true, data, requestId }
// Error:   { ok: false, error: { code, message, details? }, requestId }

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

export function sendError(res, error, requestId) {
  const code = error?.code ?? 'internal-error';
  const message = error?.message ?? 'Internal error';
  const errorBody = { code, message };
  if (error?.details !== undefined) errorBody.details = error.details;
  const status = error?.status ?? 500;
  writeBody(
    res,
    status,
    JSON.stringify({ ok: false, error: errorBody, requestId }),
    JSON_TYPE,
    requestId,
  );
}

export function sendText(res, status, text, requestId, contentType = 'text/plain; charset=utf-8') {
  writeBody(res, status, String(text), contentType, requestId);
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
