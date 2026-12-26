#!/usr/bin/env node
// server.mjs — the unified KMS entry app (M2-WI2):
//   one process, one port (KMS_PORT, default 8130), one token (KMS_TOKEN).
// The app mounts the ingest and search packages' own request handlers over a
// single HTTP server — it wires and composes, it never copies business logic.
//
// Public (unauthenticated): /health, /metrics, /openapi.json.
// Everything else requires `Authorization: Bearer <KMS_TOKEN>`; a missing or
// wrong token answers 401 before any package handler runs.
//
// Standalone serve modes of each package keep their own env semantics: this app
// only injects the shared token into their gates at construction time.

import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { ConfigError, loadConfig } from '../kms-ingest/src/config.mjs';
import { createRequestHandler as createIngestRequestHandler, compileRoutes } from '../kms-ingest/src/router.mjs';
import { createIngestRuntime, isLoopbackHost } from '../kms-ingest/server.mjs';
import { createLogger } from '../kms-ingest/src/log.mjs';

const searchHttp = await import('../kms-search/src/http.ts');
const searchConfig = await import('../kms-search/src/config.ts');
const { buildCanonicalOpenApi, ALL_CANONICAL_OPERATIONS } = await import('../kms-search/src/openapi-canonical.ts');
const { buildOpenApi: buildIngestOpenApi } = await import('../kms-ingest/src/openapi.mjs');
const { SERVICE_NAME: INGEST_SERVICE_NAME, VERSION: INGEST_VERSION } = await import('../kms-ingest/src/version.mjs');

const DEFAULT_PORT = 8130;
const PUBLIC_PATHS = new Set(['/health', '/metrics', '/openapi.json']);
const AUTH_SCOPES = Object.freeze(['jobs:read', 'jobs:write', 'queue:admin']);

const USAGE = `Usage: node server.mjs serve [options]

Unified KMS app: ingest + search on one port under one token.

Environment:
  KMS_PORT              listen port (default 8130)
  KMS_HOST              bind address (default 127.0.0.1)
  KMS_TOKEN             shared bearer token; when set, every non-public path
                        requires it; when unset the app runs open (loopback dev)
  KMS_INGEST_DATA_ROOT  ingest job data root (default packages/kms-ingest/pipeline-data)
  KMS_SEARCH_ROOT       search corpus root (default repo root)
  KMS_SEARCH_INDEX_ROOT search index root (default packages/kms-search/index-data)

Options:
  --port <n>              override KMS_PORT
  --help                  show this help
`;

function bearerToken(req) {
  const raw = req.headers?.authorization;
  const text = typeof raw === 'string' ? raw : '';
  const match = /^Bearer\s+(.+)$/i.exec(text);
  return match ? match[1].trim() : null;
}

function constantTimeEqual(a, b) {
  const ab = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function send401(res) {
  if (res.headersSent) return res.destroy();
  const body = JSON.stringify({ error: 'missing or invalid bearer token' });
  res.writeHead(401, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'www-authenticate': 'Bearer realm="kms-app"',
  });
  res.end(body);
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function redactingLog(level = 'info', secrets = []) {
  // Minimal stderr logger; secret values never reach a line.
  const clean = (text) => {
    let out = String(text);
    for (const secret of secrets) {
      if (secret) out = out.split(String(secret)).join('[redacted]');
    }
    return out;
  };
  return {
    debug: () => {},
    info: (line) => process.stderr.write(`kms-app: ${clean(typeof line === 'string' ? line : JSON.stringify(line))}\n`),
    warn: (line) => process.stderr.write(`kms-app: warn ${clean(typeof line === 'string' ? line : JSON.stringify(line))}\n`),
    error: (line) => process.stderr.write(`kms-app: error ${clean(typeof line === 'string' ? line : JSON.stringify(line))}\n`),
    event: (name, fields = {}) => process.stderr.write(`kms-app: ${clean(name)} ${JSON.stringify(fields)}\n`),
    level,
  };
}

function buildIngestConfig({ ingestDataRoot, token }) {
  // Packaging seam (M2-WI3): the deployed app resolves the ingest CLI through
  // config; the env override must reach the same loader the standalone serve
  // mode uses (deploy drill injects the fake-ingest fixture through it).
  const env = {};
  if (process.env.PDF_PIPELINE_INGEST_CLI) {
    env.PDF_PIPELINE_INGEST_CLI = process.env.PDF_PIPELINE_INGEST_CLI;
  }
  env.PDF_PIPELINE_AUTH_REQUIRED = token ? 'true' : 'false';
  const loaded = loadConfig({
    argv: { 'data-root': ingestDataRoot ?? null },
    env,
  });
  const config = loaded.config;
  return config;
}

export async function createUnifiedApp({
  port = 0,
  host = '127.0.0.1',
  token = null,
  ingestDataRoot = null,
  searchRoot = null,
  searchIndexRoot = null,
  log = null,
} = {}) {
  const logger = log ?? redactingLog('info', token ? [token] : []);

  // Fail closed: a non-loopback bind without a token never starts.
  if (!isLoopbackHost(host) && !token) {
    const error = new Error(
      `a non-loopback bind (${host}) requires KMS_TOKEN`,
    );
    error.name = 'ConfigError';
    throw error;
  }

  // ---- ingest side (same core as the standalone `serve` command) ----
  const ingestConfig = buildIngestConfig({ ingestDataRoot, token });
  const ingestLog = redactingLog('info', token ? [token] : []);
  const ingestRuntime = await createIngestRuntime({
    config: ingestConfig,
    log: ingestLog,
    env: token
      ? { ...process.env, PDF_PIPELINE_TOKEN: token, PDF_PIPELINE_TOKEN_PREVIOUS: '' }
      : process.env,
  });
  // Deploy-drill fix (M2-WI3): the unified app owns the runtime lifecycle —
  // start the runner/retention (the standalone serve mode does the same) so
  // submitted jobs actually execute; close() stops it symmetrically.
  await ingestRuntime.start();
  const ingestMatcher = compileRoutes(ingestRuntime.routes);
  const ingestHandler = createIngestRequestHandler({
    routes: ingestRuntime.routes,
    logger: ingestLog,
    authenticate: () => ({ id: 'host', scopes: [...AUTH_SCOPES] }),
    metrics: ingestRuntime.metrics,
  });

  // ---- search side (same core as the standalone `serve` command) ----
  const sConfig = await searchConfig.loadConfig({});
  if (searchRoot) sConfig.corpus = String(searchRoot);
  if (searchIndexRoot) sConfig.index.root = String(searchIndexRoot);
  // Token injection: the standalone env channel stays untouched; the host
  // sets the resolved single token on the search config.
  if (token) sConfig.server['auth-token'] = token;
  const resolvedIndexRoot = searchConfig.resolvePath(sConfig.index.root, searchConfig.PACKAGE_ROOT);
  const state = await searchHttp.ServiceState.open({
    config: sConfig,
    root: searchConfig.REPO_ROOT,
    indexRoot: resolvedIndexRoot,
    log: (line) => logger.info(`[search] ${line}`),
  });
  const searchHandler = searchHttp.createRequestHandler(state, {});

  // Phase 5: the one merged OpenAPI document — every canonical operation of
  // both packages (ingest /r/NopKmsIngestApi__* + /f/ binary pair, search
  // /r/NopKmsSearchApi__* + /r/NopKmsWikiApi__* + preserved families), plus the
  // public /health /metrics paths. No legacy paths, no old BizObj names.
  function mergedOpenApi() {
    const searchDoc = buildCanonicalOpenApi();
    const ingestDoc = buildIngestOpenApi({
      registry: ingestRuntime.routes,
      config: ingestConfig,
      version: INGEST_VERSION,
    });
    const paths = {
      ...(ingestDoc.paths ?? {}),
      ...(searchDoc.paths ?? {}),
    };
    // The merged document replaces the ingest-only banner/self projections.
    delete paths['/'];
    delete paths['/openapi.json'];
    paths['/health'] = {
      get: {
        operationId: 'getHealth',
        summary: 'Unified liveness/readiness summary (public)',
        tags: ['discovery'],
        security: [],
        responses: { '200': { description: 'Merged health object' } },
      },
    };
    paths['/metrics'] = {
      get: {
        operationId: 'getMetrics',
        summary: 'Unified metrics snapshot (public)',
        tags: ['discovery'],
        security: [],
        responses: { '200': { description: 'Merged metrics object' } },
      },
    };
    return {
      openapi: '3.1.0',
      info: {
        title: 'kms-app unified canonical surface',
        version: '1.0.0',
        description:
          'One merged document: all NopKmsIngestApi__*/NopKmsSearchApi__*/NopKmsWikiApi__*' +
          ' canonical operations plus the preserved LoginApi/NopAuth*/NopKmsLibrary*/NopKmsApiToken' +
          ' families and the /f/ binary pair. Zero legacy paths (docs/analysis/2026-12-26-unified-canonical-map.md §4).',
      },
      servers: [{ url: '/' }],
      tags: [...(ingestDoc.tags ?? []), ...(searchDoc.tags ?? [])].filter(
        (tag, index, all) => all.findIndex((t) => t.name === tag.name) === index,
      ),
      paths,
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' },
        },
      },
    };
  }
  const openapiDoc = mergedOpenApi();

  function mergedHealth() {
    const ingest = ingestRuntime.health();
    return {
      ok: Boolean(ingest.ok) && Boolean(state.store ?? true),
      service: 'kms-app',
      ingest,
      search: {
        index: { present: Boolean(state.store) },
        deepsearch: { enabled: state.deepsearch?.enabled ?? false },
      },
    };
  }

  function mergedMetrics() {
    return { service: 'kms-app', ingest: ingestRuntime.jobs.getMetrics() };
  }

  const server = createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'bad request url' });
      return;
    }
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (PUBLIC_PATHS.has(pathname)) {
      if (pathname === '/health') return sendJson(res, 200, mergedHealth());
      if (pathname === '/metrics') return sendJson(res, 200, mergedMetrics());
      return sendJson(res, 200, openapiDoc);
      return sendJson(res, 200, {
        openapi: '3.1.0',
        info: { title: 'kms-app', version: 'unified', description: 'merged canonical surface lands with M2-WI2 Phase 5' },
        paths: {},
      });
    }

    // One shared token for the whole app; checked before any package handler.
    if (token) {
      const presented = bearerToken(req);
      if (!presented || !constantTimeEqual(presented, token)) return send401(res);
    }

    const ingestMatch = ingestMatcher.match(pathname);
    if (ingestMatch) return void ingestHandler(req, res);
    return void searchHandler(req, res);
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const address = server.address();
  const boundPort = address && typeof address === 'object' ? address.port : port;

  async function close() {
    server.closeIdleConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
    await ingestRuntime.stop();
    try {
      state.close();
    } catch {
      /* idempotent */
    }
  }

  return {
    server,
    port: boundPort,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${boundPort}`,
    ingestRuntime,
    searchState: state,
    openapi: openapiDoc,
    close,
  };
}

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: { port: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (error) {
    process.stderr.write(`kms-app: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (positionals[0] !== 'serve') {
    process.stdout.write(USAGE);
    return positionals.length ? 2 : 0;
  }

  const port = values.port ? Number(values.port) : Number(process.env.KMS_PORT || DEFAULT_PORT);
  const host = process.env.KMS_HOST || '127.0.0.1';
  const rawToken = process.env.KMS_TOKEN ? String(process.env.KMS_TOKEN).trim() : '';
  const token = rawToken || null;
  const log = redactingLog('info', token ? [token] : []);

  let app;
  try {
    app = await createUnifiedApp({
      port: Number.isFinite(port) ? port : DEFAULT_PORT,
      host,
      token,
      ingestDataRoot: process.env.KMS_INGEST_DATA_ROOT || null,
      searchRoot: process.env.KMS_SEARCH_ROOT || null,
      searchIndexRoot: process.env.KMS_SEARCH_INDEX_ROOT || null,
      log,
    });
  } catch (error) {
    if (error?.name === 'ConfigError' || error instanceof ConfigError) {
      process.stderr.write(`kms-app: invalid-config: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`kms-app: startup failed: ${error.message}\n`);
    return 1;
  }

  log.event('kms-app.started', { url: app.url });
  process.stdout.write(`kms-app: listening on ${app.url}\n`);

  return new Promise((resolve) => {
    let stopping = false;
    const shutdown = async (signal) => {
      if (stopping) process.exit(signal === 'SIGINT' ? 130 : 143);
      stopping = true;
      await app.close().catch(() => {});
      log.event('kms-app.stopped', { signal });
      resolve(0);
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  });
}


function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}
if (isMainModule()) {
  const code = await main();
  if (Number.isInteger(code)) process.exitCode = code;
}
