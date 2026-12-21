// src/router.mjs — one dispatcher owns routing, method matching, request ids,
// the auth gate, query rejection, error serialization, the access log and the
// HTTP metrics. Path is matched first, then method; HEAD follows GET.
//
// Dispatch order is exactly: path/method match -> auth gate -> unknown-query
// rejection -> handler, all inside the one try/catch that serializes HttpError.

import { randomBytes } from 'node:crypto';

import { forbidden, unauthorized } from './auth.mjs';
import { errorFor, HttpError } from './errors.mjs';
import { sendError, sendHead } from './envelope.mjs';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;

const noopLogger = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {},
  event() {},
});

// Accept the object logger (the service's createLogger), a bare function (the
// legacy test seam) or nothing.
function toLogger(value) {
  if (value && typeof value === 'object') {
    const logger = {};
    for (const level of ['debug', 'info', 'warn', 'error']) {
      logger[level] =
        typeof value[level] === 'function' ? value[level].bind(value) : () => {};
    }
    logger.event =
      typeof value.event === 'function'
        ? value.event.bind(value)
        : (name, fields = {}) => logger.info({ event: name, ...fields });
    return logger;
  }
  if (typeof value === 'function') {
    const call = (level) => (fields) => value(level, fields);
    return {
      debug: call('debug'),
      info: call('info'),
      warn: call('warn'),
      error: call('error'),
      event: (name, fields = {}) => value('info', { event: name, ...fields }),
    };
  }
  return noopLogger;
}

// Forgetting to wire the gate must never open a scoped route.
export function failClosedAuthenticate() {
  throw unauthorized();
}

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

function resolveRequestId(req, clock) {
  const raw = req.headers?.['x-request-id'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value === 'string' && REQUEST_ID_RE.test(value)) return value;
  const ms = Number(clock());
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

// Tracks the final status (writeHead or statusCode) of whatever the handler
// writes, without changing the sink's behavior.
function createResponseTracker(sink) {
  const state = { status: Number(sink.statusCode) || 200 };
  const proxy = new Proxy(sink, {
    get(target, prop) {
      if (prop === 'statusCode') return state.status;
      if (prop === 'writeHead') {
        return (status, headers) => {
          state.status = Number(status);
          return target.writeHead(status, headers);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) {
      if (prop === 'statusCode') {
        state.status = Number(value);
        return true;
      }
      return Reflect.set(target, prop, value, target);
    },
  });
  return {
    sink: proxy,
    status: () => state.status,
    body: () => sink.body ?? '',
    headers: () => sink.headers ?? {},
    contentType: () => sink.contentType,
  };
}

export function createRequestHandler({
  routes,
  logger = noopLogger,
  now = Date.now,
  authenticate = failClosedAuthenticate,
  metrics = null,
} = {}) {
  const compiled = compileRoutes(routes);
  const emit = toLogger(logger);
  const clock = typeof now === 'function' ? now : () => now;

  const inc = (name, value) => metrics?.inc?.(name, value);
  const observe = (name, value) => metrics?.observe?.(name, value);

  function recordAuthRejection(error) {
    if (error?.status === 401 || error?.status === 403) inc('auth.rejected');
  }

  async function dispatch(req, url, sink, requestId, isHead, context) {
    const found = compiled.match(url.pathname);
    if (!found) {
      sendError(sink, errorFor('not-found', `No route for ${req.method} ${url.pathname}`), requestId);
      return;
    }

    const { entries, params } = found;
    context.route = entries[0] ?? null;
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
    context.operationId = route.operationId ?? null;

    try {
      let principal = null;
      if (route.scope !== null && route.scope !== undefined) {
        const result = await authenticate(req);
        if (
          !result ||
          typeof result !== 'object' ||
          typeof result.id !== 'string' ||
          !Array.isArray(result.scopes) ||
          !result.scopes.every((scope) => typeof scope === 'string')
        ) {
          throw unauthorized();
        }
        principal = { id: result.id, scopes: [...result.scopes] };
        context.principal = principal;
        if (!principal.scopes.includes(route.scope)) {
          throw forbidden(route.scope, principal.id);
        }
      }

      const allowedQuery = Array.isArray(route.query) ? route.query : [];
      for (const key of url.searchParams.keys()) {
        if (!allowedQuery.includes(key)) {
          throw errorFor('invalid-parameter', `Unknown query parameter: ${key}`, {
            field: key,
            allowed: allowedQuery,
          });
        }
      }

      const query = {};
      for (const [key, value] of url.searchParams) {
        if (!Object.hasOwn(query, key)) query[key] = value;
        else if (Array.isArray(query[key])) query[key].push(value);
        else query[key] = [query[key], value];
      }

      await route.handler({ req, res: sink, params, query, requestId, url, now: clock, principal });
    } catch (err) {
      if (err instanceof HttpError) {
        recordAuthRejection(err);
        sendError(sink, err, requestId);
        return;
      }
      emit.error({
        event: 'request.handler-failed',
        requestId,
        method: route.method,
        route: route.path,
        stack: err?.stack ?? String(err),
      });
      sendError(sink, errorFor('internal-error', 'Internal server error'), requestId);
    }
  }

  return async function requestHandler(req, res) {
    const startedAt = Number(clock());
    const requestId = resolveRequestId(req, clock);
    res.setHeader('X-Request-Id', requestId);
    const isHead = req.method === 'HEAD';
    const tracker = createResponseTracker(isHead ? createCaptureResponse() : res);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const context = { route: null, operationId: null, principal: null };

    try {
      await dispatch(req, url, tracker.sink, requestId, isHead, context);
    } catch (err) {
      emit.error({ event: 'request.dispatch-failed', requestId, stack: err?.stack ?? String(err) });
      if (!tracker.sink.headersSent) {
        sendError(tracker.sink, errorFor('internal-error', 'Internal server error'), requestId);
      }
    }

    if (isHead) {
      sendHead(res, tracker.status(), tracker.body(), requestId, {
        contentType: tracker.contentType(),
        headers: tracker.headers(),
      });
    }

    const status = tracker.status();
    const finishedAt = Number(clock());
    const durationMs =
      Number.isFinite(startedAt) && Number.isFinite(finishedAt)
        ? Math.max(0, finishedAt - startedAt)
        : 0;

    inc('http.requests');
    if (status >= 400) inc('http.errors');
    inc(`http.status.${status}`);
    if (context.operationId) inc(`http.operation.${context.operationId}`);
    observe('http.durationMs', durationMs);

    // Exactly one access line per request: route template and principal only,
    // never the raw URL, query, headers, body or token value.
    emit.info({
      event: 'http.request',
      requestId,
      method: String(req.method ?? ''),
      route: context.route?.path ?? null,
      operationId: context.operationId,
      status,
      durationMs,
      tokenId: context.principal?.id ?? null,
    });
  };
}
