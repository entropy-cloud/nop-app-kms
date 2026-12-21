// src/router.mjs — one dispatcher owns routing, method matching, request ids and
// error serialization. Path is matched first, then method; HEAD follows GET.

import { randomBytes } from 'node:crypto';
import { errorFor, HttpError } from './errors.mjs';
import { sendError, sendHead } from './envelope.mjs';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compilePath(pattern, { catchAll = false } = {}) {
  const names = [];
  const segments = String(pattern).split('/');
  if (catchAll) {
    const last = segments.at(-1);
    if (!/^\{[^{}]+\}$/.test(last)) {
      throw new TypeError(`a catch-all route must end with a parameter: ${pattern}`);
    }
  }
  const parts = segments.map((segment, index) => {
    const param = /^\{([^{}]+)\}$/.exec(segment);
    if (param) {
      names.push(param[1]);
      // Only the final segment of a catch-all route spans slashes.
      return catchAll && index === segments.length - 1 ? '(.+)' : '([^/]+)';
    }
    return escapeRegExp(segment);
  });
  return { regex: new RegExp(`^${parts.join('/')}$`), names };
}

function decodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function compileRoutes(routes) {
  if (!Array.isArray(routes)) throw new TypeError('routes must be an array');
  const seen = new Set();
  const compiled = routes.map((route) => {
    if (!route || typeof route !== 'object') throw new TypeError('route must be an object');
    const method = String(route.method ?? '').toUpperCase();
    if (!method) throw new TypeError('route.method is required');
    if (typeof route.path !== 'string' || !route.path.startsWith('/')) {
      throw new TypeError(`route.path must start with "/": ${JSON.stringify(route.path)}`);
    }
    if (typeof route.handler !== 'function') {
      throw new TypeError(`route.handler must be a function: ${method} ${route.path}`);
    }
    const key = `${method} ${route.path}`;
    if (seen.has(key)) throw new Error(`duplicate route: ${key}`);
    seen.add(key);
    return { ...route, method, ...compilePath(route.path, { catchAll: route.catchAll === true }) };
  });
  return {
    routes: compiled,
    match(pathname) {
      const first = compiled.find((route) => route.regex.test(pathname));
      if (!first) return null;
      const matched = first.regex.exec(pathname);
      const params = {};
      first.names.forEach((name, index) => {
        params[name] = decodeParam(matched[index + 1]);
      });
      return { entries: compiled.filter((route) => route.path === first.path), params };
    },
  };
}

function resolveRequestId(req, now) {
  const raw = req.headers?.['x-request-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value === 'string' && REQUEST_ID_RE.test(value)) return value;
  const ms = Number(now());
  return `req_${(Number.isFinite(ms) ? Math.floor(ms) : Date.now()).toString(36)}_${randomBytes(4).toString('hex')}`;
}

// A response stand-in used to run a GET handler for a HEAD request: it captures
// exactly what the handler would have written so the real response can carry the
// same status and headers without a body.
function createCaptureResponse() {
  const state = { status: 200, headers: {}, body: '', sent: false };
  const capture = {
    get statusCode() {
      return state.status;
    },
    set statusCode(value) {
      state.status = value;
    },
    get headersSent() {
      return state.sent;
    },
    get status() {
      return state.status;
    },
    get body() {
      return state.body;
    },
    get headers() {
      return state.headers;
    },
    get contentType() {
      return state.headers['content-type'];
    },
    setHeader(name, value) {
      state.headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return state.headers[String(name).toLowerCase()];
    },
    removeHeader(name) {
      delete state.headers[String(name).toLowerCase()];
    },
    writeHead(status, headers) {
      state.status = status;
      state.sent = true;
      if (headers && typeof headers === 'object') {
        for (const [key, value] of Object.entries(headers)) {
          state.headers[key.toLowerCase()] = value;
        }
      }
      return capture;
    },
    write(chunk) {
      state.body += String(chunk);
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) state.body += String(chunk);
    },
  };
  return capture;
}

export function createRequestHandler({ routes, log = () => {}, now = Date.now } = {}) {
  const compiled = compileRoutes(routes);
  const emitLog = typeof log === 'function' ? log : () => {};

  async function dispatch(req, url, sink, requestId, isHead) {
    const found = compiled.match(url.pathname);
    if (!found) {
      sendError(sink, errorFor('not-found', `No route for ${req.method} ${url.pathname}`), requestId);
      return;
    }

    const { entries, params } = found;
    const methods = entries.map((entry) => entry.method);
    const allow = [...methods];
    if (methods.includes('GET')) allow.push('HEAD');
    allow.sort();

    const method = isHead && methods.includes('GET') ? 'GET' : String(req.method ?? '').toUpperCase();
    const route = entries.find((entry) => entry.method === method);
    if (!route) {
      sink.setHeader('Allow', allow.join(', '));
      sendError(
        sink,
        errorFor('method-not-allowed', `${req.method} is not allowed for ${url.pathname}`),
        requestId,
      );
      return;
    }

    const allowedQuery = Array.isArray(route.query) ? route.query : [];
    for (const key of url.searchParams.keys()) {
      if (!allowedQuery.includes(key)) {
        sendError(
          sink,
          errorFor('invalid-parameter', `Unknown query parameter: ${key}`, {
            field: key,
            allowed: allowedQuery,
          }),
          requestId,
        );
        return;
      }
    }

    const query = {};
    for (const [key, value] of url.searchParams) {
      if (!Object.hasOwn(query, key)) query[key] = value;
      else if (Array.isArray(query[key])) query[key].push(value);
      else query[key] = [query[key], value];
    }

    try {
      await route.handler({ req, res: sink, params, query, requestId, url, now });
    } catch (err) {
      if (err instanceof HttpError) {
        sendError(sink, err, requestId);
        return;
      }
      emitLog('request handler failed', {
        requestId,
        method: route.method,
        path: route.path,
        stack: err?.stack ?? String(err),
      });
      sendError(sink, errorFor('internal-error', 'Internal server error'), requestId);
    }
  }

  return async function requestHandler(req, res) {
    const requestId = resolveRequestId(req, now);
    res.setHeader('X-Request-Id', requestId);
    const isHead = req.method === 'HEAD';
    const sink = isHead ? createCaptureResponse() : res;
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      await dispatch(req, url, sink, requestId, isHead);
    } catch (err) {
      emitLog('request dispatch failed', { requestId, stack: err?.stack ?? String(err) });
      if (!sink.headersSent) {
        sendError(sink, errorFor('internal-error', 'Internal server error'), requestId);
      }
    }
    if (isHead) {
      sendHead(res, sink.status, sink.body, requestId, {
        contentType: sink.contentType,
        headers: sink.headers,
      });
    }
  };
}
