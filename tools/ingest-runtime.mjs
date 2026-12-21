#!/usr/bin/env node
/**
 * ingest-runtime.mjs - capture the runtime surface of a running NOP application.
 *
 * Zero-dependency Node ESM (same family as ingest-model.mjs / ingest-orm.mjs).
 * Everything here is read-only against the target application:
 *
 *   1. login                      POST /r/LoginApi__login
 *   2. site map                   POST /r/SiteMapApi__getSiteMap
 *   3. flux page JSON             POST /r/PageProvider__getPage  (per sitemap url)
 *   4. optional page source       POST /r/PageProvider__getPageSource (--page-source)
 *   5. optional NopActuator reads POST /r/NopActuator__<endpoint>, driven by the
 *      capabilities registry (see ACTUATOR_ENDPOINTS)
 *
 * Output is a machine workdir under analyzed/ (gitignored, disposable, regenerable):
 *
 *   <output>/
 *     README.md                 how the snapshot was produced and what it is
 *     manifest.json             source, counts, per-page sha256, failures, actuator status
 *     sitemap.json              SiteMapBean (unwrapped from the REST envelope)
 *     sitemap-summary.json      flattened resources (id, url, component, module path, ...)
 *     validation-report.json    structural smoke validation of every captured page
 *     pages/<mirrored path>.page.json
 *     pages/<mirrored path>.page.source.json   with --page-source (i18n not resolved)
 *     actuator/*.json           only when --actuator is passed and the endpoints are enabled
 *
 * NopActuator is opt-in on the server side (nop.actuator.enabled + per-endpoint
 * switches, admin roles). This tool records its absence as a fact instead of
 * failing the capture: the sitemap/page surface does not depend on it.
 *
 * CLI:
 *   node tools/ingest-runtime.mjs --base <url> (--user <u> --password <p> | --token <t>) [options]
 *
 * Options:
 *   --output <dir>        output workdir (default analyzed/erp-runtime)
 *   --locale <locale>     sitemap locale + Accept-Language (e.g. zh-CN)
 *   --site-id <id>        sitemap siteId
 *   --tenant-id <id>      tenantId sent with login
 *   --no-login            skip login for an anonymously reachable instance
 *                         (auth disabled in a test/dev profile); no token is sent
 *   --actuator            also capture NopActuator endpoints (capabilities-driven)
 *   --model-path <path>   VFS path for the `model` endpoint (skipped when absent)
 *   --page-source         also capture the unresolved page source per page
 *   --all-components      capture every sitemap url, not only component=FLUX
 *   --limit <n>           capture at most n pages (smoke runs)
 *   --concurrency <n>     parallel page requests, 1..8 (default 1)
 *   --timeout <ms>        per-request timeout (default 30000)
 *   --login-path <path>   default /r/LoginApi__login
 *   --sitemap-path <path> default /r/SiteMapApi__getSiteMap
 *   --page-path <path>    default /r/PageProvider__getPage
 *   --page-source-path <path> default /r/PageProvider__getPageSource
 *   --actuator-prefix <p> default /r/NopActuator__
 *   --help
 *
 * Exit codes: 0 complete and clean; 1 capture or validation findings (report files
 * still written); 2 usage/configuration error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createSecurityRecorder,
  classifyAndRedact,
  writeSecureJson,
  redactInline,
  assertNoSecretShapes
} from './secret-scan.mjs';

export const TOOL = { name: 'ingest-runtime', version: '1.0.0' };

/**
 * Corpus marker consumed by knowledge-query (src/walk.ts): a runtime workdir is a
 * package root when manifest.json declares this pipeline and packageKind 'runtime'.
 */
export const RUNTIME_CAPTURE_PIPELINE = 'runtime-capture-v1';

export const DEFAULT_PATHS = Object.freeze({
  login: '/r/LoginApi__login',
  sitemap: '/r/SiteMapApi__getSiteMap',
  page: '/r/PageProvider__getPage',
  pageSource: '/r/PageProvider__getPageSource',
  actuator: '/r/NopActuator__'
});

/**
 * NopActuator endpoint registry: id, request body and output file. `capabilities`
 * is always requested first; every other endpoint is only called when the
 * capabilities payload reports it as enabled (see captureActuator).
 */
export const ACTUATOR_ENDPOINTS = Object.freeze([
  { id: 'capabilities', body: {}, output: 'actuator/capabilities.json' },
  { id: 'models', body: { depth: 2, limit: 200 }, output: 'actuator/models.json' },
  { id: 'model', body: {}, requires: 'modelPath', output: 'actuator/model.json' },
  { id: 'beans', body: { view: 'summary', limit: 200 }, output: 'actuator/beans.json' },
  { id: 'config', body: { includeValues: false, includeStatic: false, limit: 200 }, output: 'actuator/config.json' },
  { id: 'graphqlSchema', body: {}, output: 'actuator/graphql-schema.json' },
  { id: 'graphqlOperations', body: { limit: 200 }, output: 'actuator/graphql-operations.json' },
  { id: 'vfs', body: { path: '/', depth: 2, limit: 200 }, output: 'actuator/vfs.json' }
]);

const ERROR_CODE_RE = /nop\.err\.[A-Za-z0-9_.-]+/g;
const MAX_WALK_NODES = 200000;
const MAX_SITEMAP_DEPTH = 64;

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.exitCode = 2;
  }
}

const boolOf = (value, fallback = false) => {
  if (value === undefined) return fallback;
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return fallback;
};

const intOf = (value, fallback, min, max) => {
  if (value === undefined) return fallback;
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

const countBy = (items, key) => {
  const out = {};
  for (const item of items) {
    const value = item?.[key];
    const k = value === undefined || value === null ? 'null' : String(value);
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
};

/* ------------------------------------------------------------------ *
 * Pure helpers (unit-tested)
 * ------------------------------------------------------------------ */

/**
 * Unwrap the standard NOP REST envelope. Errors carried in-band (HTTP 200 with
 * `code`/`errors`) are thrown so callers never mistake them for payload.
 */
export function unwrapApiPayload(json) {
  if (json == null || typeof json !== 'object') return json;
  if (Array.isArray(json.errors) && json.errors.length > 0) {
    const message = json.errors.map((e) => e?.message ?? String(e)).join('; ');
    throw new Error(`API returned errors: ${message}`);
  }
  if (Object.prototype.hasOwnProperty.call(json, 'data')) return json.data;
  if (typeof json.code === 'string' && json.code.startsWith('nop.err')) {
    throw new Error(`${json.code}${json.msg ? `: ${json.msg}` : ''}`);
  }
  return json;
}

/**
 * Flatten a SiteMapBean tree. Both root `children` and root `resources` are
 * walked because NOP servers expose the same resource forest twice; nodes are
 * deduplicated by id (falling back to url) so counts are not doubled.
 */
export function walkSiteMap(sitemap) {
  const root = sitemap?.data ?? sitemap;
  const nodes = [];
  const seen = new Set();
  const duplicates = [];
  const urlOwner = new Map();

  const visit = (node, depth) => {
    if (node == null || typeof node !== 'object' || depth > MAX_SITEMAP_DEPTH) return;
    const key = node.id != null ? `id:${node.id}` : node.url ? `url:${node.url}` : null;
    if (key && seen.has(key)) {
      duplicates.push({ id: node.id ?? null, url: node.url ?? null, reason: 'duplicate-node' });
      return;
    }
    if (key) seen.add(key);
    nodes.push(node);
    if (typeof node.url === 'string' && node.url) {
      if (!urlOwner.has(node.url)) urlOwner.set(node.url, node);
      else duplicates.push({ id: node.id ?? null, url: node.url, reason: 'duplicate-url' });
    }
    for (const child of Array.isArray(node.children) ? node.children : []) visit(child, depth + 1);
  };

  for (const node of Array.isArray(root?.children) ? root.children : []) visit(node, 0);
  for (const node of Array.isArray(root?.resources) ? root.resources : []) visit(node, 0);

  return { root, nodes, pageResources: [...urlOwner.values()], duplicates };
}

/** Map a sitemap page url to a safe relative output path. */
export function pageUrlToRelativePath(url) {
  if (typeof url !== 'string' || !url.trim()) throw new Error('page url is empty');
  const clean = url.split(/[?#]/, 1)[0];
  if (!clean || clean.endsWith('/') || clean.includes('\0') || clean.includes('\\'))
    throw new Error(`unsafe page url: ${url}`);
  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..'))
    throw new Error(`unsafe page url: ${url}`);
  const last = segments[segments.length - 1];
  let name;
  if (last.endsWith('.page.yaml')) name = last.slice(0, -'.page.yaml'.length) + '.page.json';
  else if (last.endsWith('.json')) name = last;
  else name = last + '.json';
  return [...segments.slice(0, -1), name].join('/');
}

/** Sibling path for the unresolved page source: main.page.json -> main.page.source.json. */
export function pageSourceRelativePath(url) {
  const rel = pageUrlToRelativePath(url);
  if (rel.endsWith('.page.json')) return rel.slice(0, -'.page.json'.length) + '.page.source.json';
  if (rel.endsWith('.json')) return rel.slice(0, -'.json'.length) + '.source.json';
  return rel + '.source.json';
}

/** VFS module path of a page: /erp/md/pages/X/main.page.yaml -> erp/md. */
export function modulePathOf(url) {
  const clean = String(url ?? '').split(/[?#]/, 1)[0];
  const idx = clean.indexOf('/pages/');
  if (idx < 0) return null;
  const modulePath = clean.slice(0, idx).replace(/^\/+/, '');
  return modulePath || null;
}

export const isExternalUrl = (url) => /^https?:\/\//i.test(String(url ?? ''));

/**
 * Structural smoke validation of one flux page JSON. This is deliberately not a
 * flux compiler: renderer existence and expression compilation are owned by
 * nop-chaos-flux's validate-pages.mjs. Here we only assert shape and scan for
 * server-side error codes embedded in the payload.
 */
export function validatePage(page) {
  const text = JSON.stringify(page ?? null);
  const errorCodes = [...new Set(text.match(ERROR_CODE_RE) ?? [])].sort();
  const errorsArray = Array.isArray(page?.errors)
    ? page.errors
    : Array.isArray(page?.data?.errors)
      ? page.data.errors
      : null;
  const rootType = page && typeof page === 'object' && !Array.isArray(page) ? (page.type ?? null) : null;
  const topLevelKeys = page && typeof page === 'object' && !Array.isArray(page) ? Object.keys(page) : [];
  const typeTokens = {};
  let nodes = 0;
  let maxDepth = 0;

  const stack = [[page, 0]];
  while (stack.length > 0) {
    const [value, depth] = stack.pop();
    if (value == null || typeof value !== 'object') continue;
    if (nodes++ > MAX_WALK_NODES) break;
    if (depth > maxDepth) maxDepth = depth;
    if (typeof value.type === 'string') typeTokens[value.type] = (typeTokens[value.type] ?? 0) + 1;
    if (Array.isArray(value)) {
      for (const item of value) stack.push([item, depth + 1]);
    } else {
      for (const key of Object.keys(value)) stack.push([value[key], depth + 1]);
    }
  }

  return {
    ok: rootType === 'page' && errorCodes.length === 0 && !(errorsArray && errorsArray.length),
    rootType,
    topLevelKeys,
    errorCodes,
    errors: errorsArray ? errorsArray.map((e) => e?.message ?? String(e)) : [],
    typeTokens,
    nodes,
    maxDepth
  };
}

/** Minimal --key value / --key=value parser; kebab-case becomes camelCase. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (!arg.startsWith('--')) throw new UsageError(`unexpected argument: ${arg}`);
    const eq = arg.indexOf('=');
    let key;
    let value;
    if (eq >= 0) {
      key = arg.slice(2, eq);
      value = arg.slice(eq + 1);
    } else {
      key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        value = next;
        i++;
      } else {
        value = true;
      }
    }
    if (!key) throw new UsageError(`bad option: ${arg}`);
    out[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * HTTP capture
 * ------------------------------------------------------------------ */

const isRetryable = (error) =>
  error?.name === 'TypeError' || error?.name === 'AbortError' || error?.name === 'TimeoutError';

async function postJson(ctx, pathname, body, { token = ctx.token } = {}) {
  const url = new URL(pathname, ctx.base).toString();
  const payload = JSON.stringify(body ?? {});
  let lastError;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(ctx.locale ? { 'Accept-Language': ctx.locale } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: payload,
        signal: AbortSignal.timeout(ctx.timeoutMs)
      });
      const text = await response.text();
      if (response.status >= 500 && attempt === 0) {
        lastError = new Error(`HTTP ${response.status} from ${pathname}`);
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${pathname}: ${text.slice(0, 300)}`);
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`non-JSON response from ${pathname}: ${text.slice(0, 300)}`);
      }
      return { json, status: response.status, url };
    } catch (error) {
      lastError = error;
      if (attempt === 0 && isRetryable(error)) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

function createContext(opts) {
  if (!opts.base) throw new UsageError('--base <url> is required (e.g. http://127.0.0.1:8011)');
  try {
    // Validate eagerly so a typo fails before the first request.
    new URL(opts.base);
  } catch {
    throw new UsageError(`--base is not a valid URL: ${opts.base}`);
  }
  return {
    base: opts.base,
    token: opts.token ? String(opts.token) : null,
    locale: opts.locale ? String(opts.locale) : null,
    timeoutMs: intOf(opts.timeout, 30000, 1000, 600000),
    paths: {
      login: String(opts.loginPath ?? DEFAULT_PATHS.login),
      sitemap: String(opts.sitemapPath ?? DEFAULT_PATHS.sitemap),
      page: String(opts.pagePath ?? DEFAULT_PATHS.page),
      pageSource: String(opts.pageSourcePath ?? DEFAULT_PATHS.pageSource),
      actuator: String(opts.actuatorPrefix ?? DEFAULT_PATHS.actuator)
    }
  };
}

async function login(ctx, opts) {
  if (ctx.token) return ctx.token;
  if (boolOf(opts.noLogin)) return null;
  if (!opts.user || opts.password == null)
    throw new UsageError('provide --user and --password, --token, or --no-login');
  const body = { loginType: 1, principalId: String(opts.user), principalSecret: String(opts.password) };
  if (opts.tenantId) body.tenantId = String(opts.tenantId);
  const { json } = await postJson(ctx, ctx.paths.login, body, { token: null });
  const data = unwrapApiPayload(json);
  const token = data?.accessToken ?? json?.accessToken;
  if (!token) throw new Error('login succeeded but the response has no accessToken');
  return token;
}

async function capturePage(ctx, resource, outDir, opts, security) {
  const result = {
    resource,
    file: null,
    bytes: 0,
    sha256: null,
    status: 'failed',
    source: null
  };

  try {
    const file = path.join(outDir, 'pages', pageUrlToRelativePath(resource.url));
    const displayName = path.relative(outDir, file);
    result.file = displayName;
    const { json } = await postJson(ctx, ctx.paths.page, { path: resource.url });
    const page = unwrapApiPayload(json);
    if (page == null) throw new Error('empty page payload');
    const written = writeSecureJson(file, page, security, { name: displayName });
    result.bytes = written.bytes;
    result.sha256 = written.sha256;
    result.quarantined = written.quarantined;
    result.status = 'ok';
    result.validation = validatePage(page);
  } catch (error) {
    result.error = String(error?.message ?? error);
  }

  if (boolOf(opts.pageSource)) {
    let sourceFile = null;
    let sourceDisplayName = null;
    try {
      sourceFile = path.join(outDir, 'pages', pageSourceRelativePath(resource.url));
      sourceDisplayName = path.relative(outDir, sourceFile);
      const { json } = await postJson(ctx, ctx.paths.pageSource, { path: resource.url });
      const source = unwrapApiPayload(json);
      if (source == null) throw new Error('empty page source payload');
      const written = writeSecureJson(sourceFile, source, security, { name: sourceDisplayName });
      const validation = validatePage(source);
      result.source = {
        file: sourceDisplayName,
        bytes: written.bytes,
        sha256: written.sha256,
        status: 'ok',
        quarantined: written.quarantined,
        rootType: validation.rootType,
        errorCodes: validation.errorCodes
      };
    } catch (error) {
      result.source = {
        file: sourceDisplayName,
        bytes: 0,
        sha256: null,
        status: 'failed',
        error: String(error?.message ?? error)
      };
    }
  }

  return result;
}

async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Map an actuator failure to a manifest status. The distinctions matter: an
 * endpoint that does not exist in this deployment (`unsupported`) is not the same
 * fact as one that exists but is switched off (`gated`) or denied by roles
 * (`forbidden`), and none of them abort the capture.
 */
export function classifyActuatorFailure(message) {
  const text = String(message ?? '');
  const errorCode = (text.match(/nop\.err\.[A-Za-z0-9_.-]+/) ?? [null])[0];
  const httpStatus = Number((/HTTP (\d{3})/.exec(text) ?? [])[1] ?? 0);
  if (errorCode === 'nop.err.biz.unknown-biz-obj-name') return { status: 'unsupported', errorCode };
  if (errorCode && errorCode.startsWith('nop.err.actuator.')) {
    if (errorCode === 'nop.err.actuator.feature-disabled') return { status: 'gated', errorCode };
    if (
      errorCode === 'nop.err.actuator.permission-denied' ||
      errorCode === 'nop.err.actuator.no-auth' ||
      errorCode === 'nop.err.actuator.no-auth-checker'
    )
      return { status: 'forbidden', errorCode };
    if (errorCode === 'nop.err.actuator.not-supported') return { status: 'unsupported', errorCode };
    return { status: 'failed', errorCode };
  }
  if (httpStatus === 401 || httpStatus === 403) return { status: 'forbidden', errorCode };
  if (httpStatus === 404) return { status: 'unsupported', errorCode };
  return { status: 'failed', errorCode };
}

function actuatorRequestBody(entry, opts) {
  if (entry.requires === 'modelPath') return { path: String(opts.modelPath) };
  return { ...entry.body };
}

async function callActuatorEndpoint(ctx, entry, opts, outDir, security) {
  try {
    const { json } = await postJson(ctx, `${ctx.paths.actuator}${entry.id}`, actuatorRequestBody(entry, opts));
    const payload = unwrapApiPayload(json);
    const written = writeSecureJson(path.join(outDir, entry.output), payload, security, { name: entry.output });
    const meta = payload?.meta ?? {};
    return {
      payload,
      summary: {
        status: 'ok',
        file: entry.output,
        bytes: written.bytes,
        sha256: written.sha256,
        errorCode: null,
        quarantined: written.quarantined,
        // A truncated or paginated payload is recorded as such; it is never
        // reported as a complete endpoint result.
        truncated: meta.truncated ?? null,
        hasMore: meta.hasMore ?? null,
        warnings: Array.isArray(meta.warnings) ? meta.warnings : []
      }
    };
  } catch (error) {
    const message = String(error?.message ?? error);
    const { status, errorCode } = classifyActuatorFailure(message);
    return {
      payload: null,
      summary: { status, file: null, bytes: 0, sha256: null, errorCode, error: message }
    };
  }
}

async function captureActuator(ctx, opts, outDir, security) {
  if (!boolOf(opts.actuator)) return { requested: false };
  const result = { requested: true, available: false, endpoints: {} };
  const [capabilitiesEntry, ...rest] = ACTUATOR_ENDPOINTS;

  const capabilities = await callActuatorEndpoint(ctx, capabilitiesEntry, opts, outDir, security);
  result.endpoints[capabilitiesEntry.id] = capabilities.summary;
  if (capabilities.summary.status !== 'ok') {
    result.error = capabilities.summary.error ?? capabilities.summary.errorCode;
    const status = capabilities.summary.status === 'gated' ? 'gated' : capabilities.summary.status;
    for (const entry of rest) {
      result.endpoints[entry.id] = {
        status,
        file: null,
        bytes: 0,
        sha256: null,
        errorCode: capabilities.summary.errorCode
      };
    }
    return result;
  }

  result.available = true;
  const advertised = Array.isArray(capabilities.payload?.endpoints) ? capabilities.payload.endpoints : [];
  const enabled = new Map(advertised.map((entry) => [entry.id, entry]));
  result.capabilities = {
    endpointCount: advertised.length,
    enabled: advertised.filter((entry) => entry.enabled).map((entry) => entry.id).sort(),
    disabled: advertised.filter((entry) => !entry.enabled).map((entry) => entry.id).sort(),
    debugMode: capabilities.payload?.debugMode ?? null
  };

  for (const entry of rest) {
    const info = enabled.get(entry.id);
    if (!info) {
      result.endpoints[entry.id] = {
        status: 'unsupported',
        file: null,
        bytes: 0,
        sha256: null,
        errorCode: null
      };
      continue;
    }
    if (!info.enabled) {
      result.endpoints[entry.id] = {
        status: 'gated',
        file: null,
        bytes: 0,
        sha256: null,
        errorCode: 'nop.err.actuator.feature-disabled'
      };
      continue;
    }
    if (entry.requires && !opts[entry.requires]) {
      result.endpoints[entry.id] = {
        status: 'skipped',
        file: null,
        bytes: 0,
        sha256: null,
        errorCode: null,
        reason: `missing --${entry.requires.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`
      };
      continue;
    }
    const captured = await callActuatorEndpoint(ctx, entry, opts, outDir, security);
    result.endpoints[entry.id] = captured.summary;
  }
  return result;
}

function buildValidationReport(results) {
  const captured = results.filter((r) => r.status === 'ok');
  const findings = captured.filter((r) => !r.validation.ok);
  const typeTokens = {};
  const topLevelKeys = {};
  for (const r of captured) {
    for (const [k, v] of Object.entries(r.validation.typeTokens)) typeTokens[k] = (typeTokens[k] ?? 0) + v;
    for (const k of r.validation.topLevelKeys) topLevelKeys[k] = (topLevelKeys[k] ?? 0) + 1;
  }
  return {
    generatedAt: new Date().toISOString(),
    pages: {
      total: results.length,
      captured: captured.length,
      failedFetches: results.length - captured.length,
      withFindings: findings.length,
      errorCodePages: captured.filter((r) => r.validation.errorCodes.length > 0).length,
      nonPageRoots: captured.filter((r) => r.validation.rootType !== 'page').length
    },
    findings: findings.map((r) => ({
      url: r.resource.url,
      file: r.file,
      rootType: r.validation.rootType,
      errorCodes: r.validation.errorCodes,
      errors: r.validation.errors
    })),
    rendererTypeTokens: Object.fromEntries(Object.entries(typeTokens).sort((a, b) => b[1] - a[1])),
    pageTopLevelKeys: Object.fromEntries(Object.entries(topLevelKeys).sort((a, b) => b[1] - a[1]))
  };
}

function renderReadme({ opts, ctx, sitemap, walked, resources, results, manifest }) {
  const failures = results.filter((r) => r.status !== 'ok');
  const findings = results.filter((r) => r.status === 'ok' && !r.validation.ok);
  // Untrusted scalars are redacted before interpolation; the rendered text is
  // asserted clean before it is written.
  const safeBase = redactInline(ctx.base).text;
  const safeDisplayName = redactInline(sitemap?.displayName ?? 'unknown').text;
  const safeActuatorError = redactInline(manifest.actuator.error ?? 'endpoints disabled').text;
  const actuatorLine = manifest.actuator.requested
    ? manifest.actuator.available
      ? `captured (${Object.entries(manifest.actuator.endpoints)
          .map(([id, entry]) => `${id}=${entry.status}`)
          .join(', ')})`
      : `not available - ${safeActuatorError}`
    : 'not requested';
  const security = manifest.security;
  const securityLine =
    `${security.matches} matches (allow ${security.decisions.allow}, redact ${security.decisions.redact}, ` +
    `drop ${security.decisions.drop}, quarantine ${security.decisions.quarantine}) ` +
    `over ${security.scannedFiles} files, rules ${security.rulesVersion}`;
  const command = [
    'node tools/ingest-runtime.mjs',
    `--base ${safeBase}`,
    '--user "$ERP_USER" --password "$ERP_PASSWORD"',
    `--output ${opts.output ?? 'analyzed/erp-runtime'}`,
    ...(ctx.locale ? [`--locale ${ctx.locale}`] : []),
    ...(boolOf(opts.actuator) ? ['--actuator'] : []),
    ...(boolOf(opts.pageSource) ? ['--page-source'] : []),
    ...(opts.limit ? [`--limit ${opts.limit}`] : [])
  ].join(' ');

  return [
    '# Runtime capture workdir',
    '',
    '> Machine workdir. Regenerate with the command below; do not hand-edit.',
    '',
    `- Source: \`${safeBase}\``,
    `- Captured at: ${manifest.source.fetchedAt}`,
    `- Sitemap: ${safeDisplayName} (locale ${sitemap?.locale ?? 'unknown'}), ${walked.nodes.length} resources, ${resources.length} page resources`,
    `- Pages: ${manifest.pages.captured} captured, ${failures.length} failed, ${findings.length} validation findings`,
    `- NopActuator: ${actuatorLine}`,
    `- Secrets: ${securityLine}`,
    '',
    '## Layout',
    '',
    '| Path | Content |',
    '| --- | --- |',
    '| `sitemap.json` | `SiteMapApi__getSiteMap` payload (resource tree, roles, permissions) |',
    '| `sitemap-summary.json` | flattened resources with url, component, module path |',
    '| `pages/**/*.page.json` | `PageProvider__getPage` payload per sitemap url (path mirrored, i18n resolved) |',
    '| `pages/**/*.page.source.json` | `PageProvider__getPageSource` payload with `--page-source` (unresolved i18n keys kept) |',
    '| `validation-report.json` | structural smoke validation: root type, embedded error codes, type tokens |',
    '| `manifest.json` | source, counts, per-page sha256, failures, actuator status |',
    '| `actuator/*.json` | NopActuator capabilities/config/models/vfs when enabled |',
    '',
    '## Regenerate',
    '',
    '```bash',
    command,
    '```',
    '',
    '## Notes',
    '',
    '- This is a runtime snapshot, not a deterministic build artifact: ids, generated values and `fetchedAt` change between runs.',
    '- Page files are the unwrapped `data` object of `PageProvider__getPage`, so they can be fed directly to flux tooling.',
    '- With `--page-source`, the sibling `*.page.source.json` keeps `PageProvider__getPageSource` output: same page model before i18n resolution (`i18n:` keys remain), useful for source-vs-rendered diffs.',
    '- Validation here is structural smoke only. Renderer existence and expression compilation belong to nop-chaos-flux `validate-pages.mjs`.',
    '- NopActuator is opt-in on the server (`nop.actuator.enabled` plus per-endpoint switches, admin roles). Its absence is recorded, not treated as a failure.',
    '- The sitemap contains role and permission assignments from the running instance; treat the workdir accordingly.',
    '- Every artifact passes the secret rules of `tools/secret-scan.mjs` before it is written; matched values are replaced by `[REDACTED:<ruleId>]` or `[QUARANTINED:<ruleId>]`, and `manifest.security` records the rule version, per-decision counts and quarantine paths. A quarantined artifact blocks indexing until a human rules on it.'
  ].join('\n') + '\n';
}

/* ------------------------------------------------------------------ *
 * Capture orchestration
 * ------------------------------------------------------------------ */

export async function capture(opts) {
  const ctx = createContext(opts);
  const outDir = path.resolve(String(opts.output ?? 'analyzed/erp-runtime'));
  fs.mkdirSync(outDir, { recursive: true });
  // Every runtime artifact is persisted through the security recorder: values are
  // classified and redacted before they reach disk, and the manifest carries the
  // rule version plus the per-decision counts.
  const security = createSecurityRecorder();

  const fetchedAt = new Date().toISOString();
  ctx.token = await login(ctx, opts);

  const sitemapBody = {};
  if (opts.siteId) sitemapBody.siteId = String(opts.siteId);
  if (ctx.locale) sitemapBody.locale = ctx.locale;
  const fetchSitemap = async (body) => {
    const res = await postJson(ctx, ctx.paths.sitemap, body);
    return { res, payload: unwrapApiPayload(res.json) };
  };
  let sitemap;
  let localeRejected = false;
  try {
    sitemap = (await fetchSitemap(sitemapBody)).payload;
  } catch (error) {
    // NOP resources evolve additively; an older/newer SiteMapApi may not accept the
    // optional locale argument. Degrade instead of aborting and record the fact.
    const message = String(error?.message ?? error);
    if (sitemapBody.locale && /unknown-operation-arg/.test(message) && /\blocale\b/.test(message)) {
      delete sitemapBody.locale;
      localeRejected = true;
      sitemap = (await fetchSitemap(sitemapBody)).payload;
    } else {
      throw error;
    }
  }
  writeSecureJson(path.join(outDir, 'sitemap.json'), sitemap, security, { name: 'sitemap.json' });

  const walked = walkSiteMap(sitemap);
  const allPages = walked.pageResources.filter((r) => typeof r.url === 'string' && r.url);
  const resources = allPages.filter((r) => boolOf(opts.allComponents) || r.component === 'FLUX');
  const external = resources.filter((r) => isExternalUrl(r.url));
  const internal = resources.filter((r) => !isExternalUrl(r.url));
  const selected = opts.limit ? internal.slice(0, intOf(opts.limit, internal.length, 0, internal.length)) : internal;
  const concurrency = intOf(opts.concurrency, 1, 1, 8);

  const results = await mapPool(selected, concurrency, (resource) =>
    capturePage(ctx, resource, outDir, opts, security)
  );

  writeSecureJson(path.join(outDir, 'sitemap-summary.json'), {
    displayName: sitemap?.displayName ?? null,
    locale: sitemap?.locale ?? null,
    configVersion: sitemap?.configVersion ?? null,
    supportDebug: sitemap?.supportDebug ?? null,
    nodeCount: walked.nodes.length,
    pageResourceCount: allPages.length,
    fluxPageResourceCount: resources.length,
    externalSkipped: external.map((r) => r.url),
    duplicateCount: walked.duplicates.length,
    byComponent: countBy(walked.nodes, 'component'),
    byResourceType: countBy(walked.nodes, 'resourceType'),
    resources: allPages.map((r) => ({
      id: r.id ?? null,
      url: r.url,
      displayName: r.displayName ?? null,
      component: r.component ?? null,
      resourceType: r.resourceType ?? null,
      modulePath: modulePathOf(r.url),
      hidden: r.hidden ?? null,
      orderNo: r.orderNo ?? null
    }))
  }, security, { name: 'sitemap-summary.json' });

  const failures = results.filter((r) => r.status !== 'ok');
  const validationFindings = results.filter((r) => r.status === 'ok' && !r.validation.ok);
  const sourceFailures = results.filter((r) => r.source && r.source.status !== 'ok');

  const actuator = await captureActuator(ctx, opts, outDir, security);

  const manifest = {
    pipeline: RUNTIME_CAPTURE_PIPELINE,
    packageKind: 'runtime',
    tool: TOOL,
    source: {
      baseUrl: ctx.base,
      loginPath: ctx.paths.login,
      sitemapPath: ctx.paths.sitemap,
      pagePath: ctx.paths.page,
      actuatorPath: ctx.paths.actuator,
      principal: opts.user ? String(opts.user) : null,
      locale: sitemap?.locale ?? ctx.locale ?? null,
      localeArgRejected: localeRejected,
      siteId: opts.siteId ? String(opts.siteId) : null,
      fetchedAt,
      completedAt: new Date().toISOString()
    },
    sitemap: {
      displayName: sitemap?.displayName ?? null,
      configVersion: sitemap?.configVersion ?? null,
      nodes: walked.nodes.length,
      pageResources: allPages.length,
      fluxPageResources: resources.length,
      capturedPages: selected.length,
      externalSkipped: external.length,
      duplicates: walked.duplicates.length,
      byComponent: countBy(walked.nodes, 'component'),
      byResourceType: countBy(walked.nodes, 'resourceType')
    },
    pages: {
      captured: results.filter((r) => r.status === 'ok').length,
      failed: failures.length,
      validationFailures: validationFindings.length,
      bytes: results.reduce((sum, r) => sum + (r.bytes ?? 0), 0),
      sourceCaptured: results.filter((r) => r.source?.status === 'ok').length,
      sourceFailed: sourceFailures.length,
      sourceBytes: results.reduce((sum, r) => sum + (r.source?.bytes ?? 0), 0)
    },
    actuator,
    files: results.map((r) => ({
      url: r.resource.url,
      id: r.resource.id ?? null,
      displayName: r.resource.displayName ?? null,
      component: r.resource.component ?? null,
      resourceType: r.resource.resourceType ?? null,
      modulePath: modulePathOf(r.resource.url),
      hidden: r.resource.hidden ?? null,
      file: r.file,
      bytes: r.bytes ?? 0,
      sha256: r.sha256 ?? null,
      status: r.status,
      error: r.error ?? null,
      rootType: r.validation?.rootType ?? null,
      errorCodes: r.validation?.errorCodes ?? [],
      sourceFile: r.source?.file ?? null,
      sourceBytes: r.source?.bytes ?? 0,
      sourceSha256: r.source?.sha256 ?? null,
      sourceStatus: r.source?.status ?? null,
      sourceError: r.source?.error ?? null
    }))
  };

  writeSecureJson(path.join(outDir, 'validation-report.json'), buildValidationReport(results), security, {
    name: 'validation-report.json'
  });
  // The manifest is metadata plus error strings, so its body is scanned too; the
  // `security` block itself only carries rule ids, paths and value hashes.
  const manifestScan = classifyAndRedact(manifest);
  security.record('manifest.json', manifestScan.matches);
  // README is a rendered artifact too: scan it before write, then re-render it with
  // the final counts so the manifest's security block covers every written file.
  const provisionalManifest = { ...manifestScan.value, security: security.summary() };
  const provisionalReadme = renderReadme({
    opts,
    ctx,
    sitemap,
    walked,
    resources,
    results,
    manifest: provisionalManifest
  });
  const readmeMatches = assertNoSecretShapes(provisionalReadme, 'README.md');
  security.record('README.md', readmeMatches);
  const finalManifest = { ...manifestScan.value, security: security.summary() };
  writeJson(path.join(outDir, 'manifest.json'), finalManifest);
  fs.writeFileSync(
    path.join(outDir, 'README.md'),
    renderReadme({ opts, ctx, sitemap, walked, resources, results, manifest: finalManifest })
  );

  return {
    manifest: finalManifest,
    outDir,
    exitCode:
      failures.length > 0 ||
      validationFindings.length > 0 ||
      sourceFailures.length > 0 ||
      finalManifest.security.quarantined.length > 0 ||
      Object.values(finalManifest.actuator.endpoints ?? {}).some((entry) => entry.status === 'failed')
        ? 1
        : 0
  };
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (boolOf(opts.help)) {
    console.log('See the header of tools/ingest-runtime.mjs for usage.');
    return 0;
  }
  const { manifest, outDir, exitCode } = await capture(opts);
  const security = manifest.security;
  console.log(
    `ingest-runtime: ${manifest.pages.captured} pages, ${manifest.pages.failed} failed, ` +
      `${manifest.pages.validationFailures} validation findings, ` +
      `${manifest.pages.sourceCaptured} sources (${manifest.pages.sourceFailed} source failures), ` +
      `${security.matches} secret matches (${security.decisions.quarantine} quarantined) -> ${outDir}`
  );
  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error?.stack ?? String(error));
      process.exitCode = error?.exitCode ?? 1;
    });
}
