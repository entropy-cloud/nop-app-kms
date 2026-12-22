#!/usr/bin/env node
/**
 * Validation-corpus fetch/verify CLI for the multi-format document pipeline.
 *
 * Reads corpus.yaml (the source manifest) and corpus.lock.json (the reviewed,
 * committed lock of resolved size + sha256) and can list, download, copy
 * fixtures, verify, (re)record hashes and report coverage.
 *
 * Layout (all paths relative to this file's directory):
 *   corpus.yaml       source manifest: corpusMaxBytes + sources[]
 *   corpus.lock.json  committed lock: sources/<format>/<id> and fixtures/...
 *   downloads/        full downloads (gitignored)
 *   fixtures/         one small committed fixture per format
 *   NOTICE.md         provenance notice, one line per fixture id
 *
 * Exit codes: 0 success, 1 failure. Failures carry one of the stable codes in
 * ERROR_CODES so callers (and tests) never have to parse prose.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, open, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

import { load } from 'js-yaml';

export const ERROR_CODES = Object.freeze([
  'manifest-invalid',
  'http-status',
  'network-error',
  'too-large',
  'corpus-too-large',
  'hash-mismatch',
  'missing-lock',
  'missing-source',
  'missing-license',
  'missing-notice',
]);

export const COMMANDS = Object.freeze(['list', 'fetch', 'fetch-fixtures', 'check', 'record-hash', 'report']);

const DEFAULT_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 250;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
const MAX_ENTRY_BYTES = 5 * 1024 * 1024;
const FIXTURE_MAX_BYTES = 256 * 1024;
const TOP_LEVEL_KEYS = new Set(['corpusMaxBytes', 'sources']);
const ENTRY_KEYS = new Set(['id', 'format', 'family', 'url', 'revision', 'license', 'sourcePath', 'maxBytes', 'fixture']);
const LOCK_KEYS = new Set(['lockVersion', 'sources', 'fixtures']);
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

export class CorpusError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'CorpusError';
    this.code = code;
    this.detail = detail ?? null;
  }
}

class HttpStatusError extends CorpusError {
  constructor(status, url) {
    super('http-status', `HTTP ${status} for ${url}`, `status-${status}`);
    this.status = status;
  }

  get retryable() {
    return this.status === 429 || this.status >= 500;
  }
}

const isRetryable = (err) => err instanceof CorpusError && (err.code === 'network-error' || (err.code === 'http-status' && err.retryable));

function entryKey(entry) {
  return `${entry.format}/${entry.id}`;
}

function extensionOf(entry) {
  const ext = extname(entry.sourcePath).replace(/^\./, '');
  return ext || entry.format;
}

function assertSafeSegment(value, label) {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value) || value === '.' || value === '..' || value.includes('..')) {
    throw new CorpusError('manifest-invalid', `${label} is not a safe path segment: ${JSON.stringify(value)}`, 'unsafe-segment');
  }
  return value;
}

/** Resolve a child path under root and refuse anything that escapes it. */
function confinedPath(root, ...segments) {
  const base = resolve(root);
  const target = resolve(base, ...segments);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new CorpusError('manifest-invalid', `path escapes corpus root: ${target}`, 'path-escape');
  }
  return target;
}

function downloadPath(root, entry) {
  return confinedPath(root, 'downloads', entry.format, `${entry.id}.${extensionOf(entry)}`);
}

function fixturePath(root, entry) {
  return confinedPath(root, 'fixtures', entry.format, `${entry.id}.${extensionOf(entry)}`);
}

function lockKey(entry) {
  return entryKey(entry);
}

function assertUrlAllowed(rawUrl, { allowInsecureLoopback }, kind = 'url') {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new CorpusError('manifest-invalid', `invalid ${kind}: ${rawUrl}`, 'invalid-url');
  }
  if (url.protocol === 'https:') return url;
  const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (loopback && allowInsecureLoopback) return url;
  throw new CorpusError('manifest-invalid', `${kind} must be HTTPS: ${rawUrl}`, kind === 'redirect' ? 'insecure-redirect' : 'insecure-url');
}

// ---------------------------------------------------------------------------
// Manifest and lock
// ---------------------------------------------------------------------------

export async function readManifest(root) {
  const manifestPath = join(root, 'corpus.yaml');
  let text;
  try {
    text = await readFile(manifestPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new CorpusError('manifest-invalid', `missing manifest: ${manifestPath}`, 'missing-manifest');
    throw err;
  }
  let parsed;
  try {
    parsed = load(text);
  } catch (err) {
    throw new CorpusError('manifest-invalid', `manifest is not valid YAML: ${err.message}`, 'yaml');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CorpusError('manifest-invalid', 'manifest must be a mapping', 'shape');
  }
  for (const key of Object.keys(parsed)) {
    if (!TOP_LEVEL_KEYS.has(key)) throw new CorpusError('manifest-invalid', `unknown top-level key: ${key}`, 'unknown-key');
  }
  if (!Number.isInteger(parsed.corpusMaxBytes) || parsed.corpusMaxBytes <= 0) {
    throw new CorpusError('manifest-invalid', 'corpusMaxBytes must be a positive integer', 'corpus-max-bytes');
  }
  if (!Array.isArray(parsed.sources) || parsed.sources.length === 0) {
    throw new CorpusError('manifest-invalid', 'sources must be a non-empty array', 'sources');
  }
  const seen = new Set();
  const sources = parsed.sources.map((raw, index) => {
    const where = `sources[${index}]`;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new CorpusError('manifest-invalid', `${where} must be a mapping`, 'entry-shape');
    }
    for (const key of Object.keys(raw)) {
      if (!ENTRY_KEYS.has(key)) throw new CorpusError('manifest-invalid', `${where} has unknown key: ${key}`, 'unknown-key');
    }
    const entry = {
      id: assertSafeSegment(raw.id, `${where}.id`),
      format: assertSafeSegment(raw.format, `${where}.format`),
      family: typeof raw.family === 'string' && raw.family.length > 0 ? raw.family : 'unknown',
      url: raw.url,
      revision: raw.revision,
      license: raw.license,
      sourcePath: raw.sourcePath,
      maxBytes: raw.maxBytes,
      fixture: raw.fixture === true,
    };
    if (typeof entry.url !== 'string' || entry.url.length === 0) {
      throw new CorpusError('manifest-invalid', `${where}.url must be a non-empty string`, 'url');
    }
    if (typeof entry.revision !== 'string' || entry.revision.length === 0) {
      throw new CorpusError('manifest-invalid', `${where}.revision must be a non-empty string`, 'revision');
    }
    if (!entry.url.includes(`/${entry.revision}/`)) {
      throw new CorpusError('manifest-invalid', `${where}.url does not embed its pinned revision ${entry.revision}`, 'unpinned-url');
    }
    if (typeof entry.sourcePath !== 'string' || entry.sourcePath.length === 0) {
      throw new CorpusError('manifest-invalid', `${where}.sourcePath must be a non-empty string`, 'source-path');
    }
    if (!Number.isInteger(entry.maxBytes) || entry.maxBytes <= 0) {
      throw new CorpusError('manifest-invalid', `${where}.maxBytes must be a positive integer`, 'max-bytes');
    }
    if (entry.fixture && entry.maxBytes !== FIXTURE_MAX_BYTES) {
      throw new CorpusError('manifest-invalid', `${where}.maxBytes must be ${FIXTURE_MAX_BYTES} for a fixture`, 'fixture-max-bytes');
    }
    if (!entry.fixture && entry.maxBytes > MAX_ENTRY_BYTES) {
      throw new CorpusError('manifest-invalid', `${where}.maxBytes exceeds the ${MAX_ENTRY_BYTES}-byte entry cap`, 'entry-max-bytes');
    }
    if (raw.license !== undefined && raw.license !== null && typeof raw.license !== 'string') {
      throw new CorpusError('manifest-invalid', `${where}.license must be a string`, 'license-type');
    }
    const key = lockKey(entry);
    if (seen.has(key)) throw new CorpusError('manifest-invalid', `duplicate source: ${key}`, 'duplicate');
    seen.add(key);
    return entry;
  });
  // The corpus contract is two entries per format, exactly one of them the
  // small committed fixture: --report and the format matrix both rely on it.
  const byFormat = new Map();
  for (const entry of sources) {
    const list = byFormat.get(entry.format) ?? [];
    list.push(entry);
    byFormat.set(entry.format, list);
  }
  for (const [format, entries] of byFormat) {
    const fixtures = entries.filter((entry) => entry.fixture).length;
    if (entries.length !== 2 || fixtures !== 1) {
      throw new CorpusError(
        'manifest-invalid',
        `${format}: expected exactly 2 entries with exactly 1 fixture, got ${entries.length} entries and ${fixtures} fixture(s)`,
        'format-invariant',
      );
    }
  }
  return { corpusMaxBytes: parsed.corpusMaxBytes, sources };
}

function validateLockShape(lock) {
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) return false;
  for (const key of Object.keys(lock)) {
    if (!LOCK_KEYS.has(key)) return false;
  }
  if (lock.lockVersion !== 1) return false;
  for (const section of ['sources', 'fixtures']) {
    const value = lock[section];
    if (value === undefined) continue;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    for (const [key, record] of Object.entries(value)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key)) return false;
      if (record === null || typeof record !== 'object' || Array.isArray(record)) return false;
      if (!Number.isInteger(record.bytes) || record.bytes < 0) return false;
      if (typeof record.sha256 !== 'string' || !SHA256.test(record.sha256)) return false;
      for (const recordKey of Object.keys(record)) {
        if (recordKey !== 'bytes' && recordKey !== 'sha256') return false;
      }
    }
  }
  return true;
}

/**
 * Read corpus.lock.json. Returns null when absent and not required; a malformed
 * lock is reported as missing-lock with detail lock-invalid (an unusable lock is
 * treated as no lock).
 */
export async function readLock(root, { required = false } = {}) {
  const lockPath = join(root, 'corpus.lock.json');
  let text;
  try {
    text = await readFile(lockPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (required) throw new CorpusError('missing-lock', `missing lock: ${lockPath}`, 'missing-lock');
      return null;
    }
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new CorpusError('missing-lock', `lock is not valid JSON: ${err.message}`, 'lock-invalid');
  }
  if (!validateLockShape(parsed)) {
    throw new CorpusError('missing-lock', 'lock has an invalid shape', 'lock-invalid');
  }
  return {
    lockVersion: 1,
    sources: { ...(parsed.sources ?? {}) },
    fixtures: { ...(parsed.fixtures ?? {}) },
  };
}

async function writeLock(root, lock) {
  const sorted = (record) =>
    Object.fromEntries(Object.keys(record).sort().map((key) => [key, { bytes: record[key].bytes, sha256: record[key].sha256 }]));
  const body = JSON.stringify({ lockVersion: 1, sources: sorted(lock.sources), fixtures: sorted(lock.fixtures) }, null, 2) + '\n';
  const lockPath = join(root, 'corpus.lock.json');
  const tmpPath = `${lockPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  await writeFile(tmpPath, body);
  await rename(tmpPath, lockPath);
}

// ---------------------------------------------------------------------------
// Hashing and transfer
// ---------------------------------------------------------------------------

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function fileRecord(path) {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    return { bytes: info.size, sha256: await sha256File(path) };
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function walkFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const files = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

async function totalDownloadBytes(root, excludePath) {
  const excluded = excludePath ? resolve(excludePath) : null;
  let total = 0;
  for (const file of await walkFiles(join(root, 'downloads'))) {
    if (excluded && resolve(file) === excluded) continue;
    total += (await stat(file)).size;
  }
  return total;
}

async function transferToTemp(entry, response, { tmpPath, baseTotal, corpusMaxBytes }) {
  const handle = await open(tmpPath, 'wx');
  const hash = createHash('sha256');
  let written = 0;
  try {
    if (response.body) {
      for await (const chunk of response.body) {
        written += chunk.length;
        if (written > entry.maxBytes) {
          throw new CorpusError('too-large', `${entryKey(entry)} exceeds maxBytes ${entry.maxBytes}`, `max-bytes-${entry.maxBytes}`);
        }
        if (baseTotal + written > corpusMaxBytes) {
          throw new CorpusError('corpus-too-large', `corpus exceeds corpusMaxBytes ${corpusMaxBytes}`, `corpus-max-bytes-${corpusMaxBytes}`);
        }
        hash.update(chunk);
        await handle.write(chunk);
      }
    }
  } catch (err) {
    await handle.close();
    await rm(tmpPath, { force: true });
    await response.body?.cancel?.().catch(() => {});
    throw err;
  }
  await handle.close();
  return { bytes: written, sha256: hash.digest('hex') };
}

async function attemptTransfer(entry, options) {
  let url = entry.url;
  let redirects = 0;
  for (;;) {
    const checked = assertUrlAllowed(url, options, redirects === 0 ? 'url' : 'redirect');
    let response;
    try {
      response = await options.fetchImpl(checked.href, {
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch (err) {
      throw new CorpusError('network-error', `${entryKey(entry)}: ${err.cause?.code ?? err.name ?? err.message}`, err.name ?? 'fetch');
    }
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')) {
      if (redirects >= MAX_REDIRECTS) {
        await response.body?.cancel?.().catch(() => {});
        throw new CorpusError('manifest-invalid', `${entryKey(entry)}: more than ${MAX_REDIRECTS} redirects`, 'too-many-redirects');
      }
      url = new URL(response.headers.get('location'), checked).href;
      redirects += 1;
      await response.body?.cancel?.().catch(() => {});
      continue;
    }
    if (response.status === 429 || response.status >= 500 || !response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw new HttpStatusError(response.status, checked.href);
    }
    const finalPath = downloadPath(options.root, entry);
    await mkdir(dirname(finalPath), { recursive: true });
    const tmpPath = `${finalPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    const record = await transferToTemp(entry, response, { tmpPath, baseTotal: options.baseTotal, corpusMaxBytes: options.corpusMaxBytes });
    return { tmpPath, finalPath, ...record };
  }
}

async function withRetries(entry, options, run) {
  let attempt = 0;
  for (;;) {
    try {
      return await run();
    } catch (err) {
      if (!isRetryable(err) || attempt >= options.retries) throw err;
      const delay = options.retryDelayMs * 2 ** attempt;
      options.log(`retry ${entryKey(entry)} in ${delay}ms after ${err.code}: ${err.message}`);
      attempt += 1;
      await sleep(delay);
    }
  }
}

function failure(code, entry, detail, message) {
  return { code, id: entry ? entryKey(entry) : null, detail: detail ?? null, message: message ?? `${code}${entry ? ` ${entryKey(entry)}` : ''}` };
}

async function checkLicenses(sources) {
  const failures = [];
  for (const entry of sources) {
    if (typeof entry.license !== 'string' || entry.license.trim() === '') {
      failures.push(failure('missing-license', entry, 'license-required', `${entryKey(entry)} has no license`));
    }
  }
  return failures;
}

function hasNoticeId(text, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9._-])${escaped}(?![A-Za-z0-9._-])`).test(text);
}

/**
 * Check one fixture's NOTICE entry: the line carrying its id must also carry
 * the pinned source URL and the license. Returns the failure detail, or null.
 */
function noticeEntryDetail(text, entry) {
  const lines = text.split(/\r?\n/).filter((line) => hasNoticeId(line, entry.id));
  if (lines.length === 0) return 'notice-entry';
  const license = typeof entry.license === 'string' ? entry.license.trim() : '';
  for (const line of lines) {
    if (!line.includes(entry.url)) return 'notice-url';
    if (license === '' || !line.includes(license)) return 'notice-license';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function commandList(root, options) {
  const manifest = await readManifest(root);
  const rows = manifest.sources.map((entry) => ({
    id: entry.id,
    format: entry.format,
    family: entry.family,
    fixture: entry.fixture,
    license: entry.license ?? null,
    url: entry.url,
  }));
  if (options.json) options.log(JSON.stringify(rows, null, 2));
  else for (const row of rows) options.log(`${row.format} ${row.id}${row.fixture ? ' (fixture)' : ''} ${row.url}`);
  return { code: 0, failures: [], rows };
}

async function commandFetch(root, options) {
  const manifest = await readManifest(root);
  const licenseFailures = await checkLicenses(manifest.sources);
  if (licenseFailures.length > 0) return { code: 1, failures: licenseFailures };

  let lock;
  try {
    lock = await readLock(root);
  } catch (err) {
    return { code: 1, failures: [failure(err.code, null, err.detail, err.message)] };
  }
  const locked = lock?.sources ?? {};
  const failures = [];
  const fetched = [];
  let runningTotal = await totalDownloadBytes(root);

  for (const entry of manifest.sources) {
    const key = lockKey(entry);
    const target = downloadPath(root, entry);
    const current = await fileRecord(target);
    const expected = locked[key];
    if (current && expected && current.sha256 === expected.sha256 && current.bytes === expected.bytes) {
      options.log(`skip ${key} (verified ${current.bytes} bytes)`);
      continue;
    }
    const baseTotal = runningTotal - (current?.bytes ?? 0);
    try {
      const result = await withRetries(entry, options, () =>
        attemptTransfer(entry, { ...options, baseTotal, corpusMaxBytes: manifest.corpusMaxBytes }),
      );
      if (expected && result.sha256 !== expected.sha256) {
        await rm(result.tmpPath, { force: true });
        throw new CorpusError('hash-mismatch', `${key}: downloaded sha256 ${result.sha256} != locked ${expected.sha256}`, 'locked-hash');
      }
      if (expected && result.bytes !== expected.bytes) {
        await rm(result.tmpPath, { force: true });
        throw new CorpusError('hash-mismatch', `${key}: downloaded ${result.bytes} bytes != locked ${expected.bytes}`, 'locked-size');
      }
      await rename(result.tmpPath, result.finalPath);
      runningTotal = baseTotal + result.bytes;
      fetched.push({ id: key, bytes: result.bytes, sha256: result.sha256 });
      options.log(`fetched ${key} ${result.bytes} bytes ${result.sha256}`);
    } catch (err) {
      const code = err instanceof CorpusError ? err.code : 'network-error';
      failures.push(failure(code, entry, err.detail, err.message));
      options.log(`fail ${code} ${key}: ${err.message}`);
    }
  }
  return { code: failures.length === 0 ? 0 : 1, failures, fetched };
}

async function commandFetchFixtures(root, options) {
  const manifest = await readManifest(root);
  const licenseFailures = await checkLicenses(manifest.sources);
  if (licenseFailures.length > 0) return { code: 1, failures: licenseFailures };

  let lock;
  try {
    lock = await readLock(root, { required: true });
  } catch (err) {
    return { code: 1, failures: [failure(err.code, null, err.detail, err.message)] };
  }
  const failures = [];
  const copied = [];
  for (const entry of manifest.sources.filter((candidate) => candidate.fixture)) {
    const key = lockKey(entry);
    const sourcePath = downloadPath(root, entry);
    const targetPath = fixturePath(root, entry);
    const expected = lock.sources[key];
    if (!expected) {
      failures.push(failure('missing-lock', entry, 'source-lock', `${key}: no source lock entry`));
      continue;
    }
    const source = await fileRecord(sourcePath);
    if (!source) {
      failures.push(failure('missing-source', entry, 'download', `${key}: missing download ${sourcePath}`));
      continue;
    }
    if (source.sha256 !== expected.sha256 || source.bytes !== expected.bytes) {
      failures.push(failure('hash-mismatch', entry, 'source', `${key}: download does not match the lock`));
      continue;
    }
    const existing = await fileRecord(targetPath);
    if (existing && existing.sha256 === source.sha256) {
      options.log(`skip fixture ${key} (verified)`);
      continue;
    }
    await mkdir(dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    await copyFile(sourcePath, tmpPath);
    await rename(tmpPath, targetPath);
    copied.push({ id: key, bytes: source.bytes, sha256: source.sha256 });
    options.log(`fixture ${key} ${source.bytes} bytes ${source.sha256}`);
  }
  return { code: failures.length === 0 ? 0 : 1, failures, copied };
}

async function commandCheck(root, options) {
  const manifest = await readManifest(root);
  const failures = [...(await checkLicenses(manifest.sources))];
  let lock;
  try {
    lock = await readLock(root, { required: true });
  } catch (err) {
    failures.push(failure(err.code, null, err.detail, err.message));
    return finishCheck(options, failures);
  }
  let notice = null;
  try {
    notice = await readFile(join(root, 'NOTICE.md'), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const checked = [];
  for (const entry of manifest.sources) {
    const key = lockKey(entry);
    const sourceLock = lock.sources[key];
    const download = await fileRecord(downloadPath(root, entry));
    if (!sourceLock) failures.push(failure('missing-lock', entry, 'source', `${key}: no source lock entry`));
    if (!download) failures.push(failure('missing-source', entry, 'download', `${key}: missing download`));
    if (sourceLock && download && (download.sha256 !== sourceLock.sha256 || download.bytes !== sourceLock.bytes)) {
      failures.push(failure('hash-mismatch', entry, 'download', `${key}: download does not match the lock`));
    }
    if (entry.fixture) {
      const fixtureLock = lock.fixtures[key];
      const fixture = await fileRecord(fixturePath(root, entry));
      if (!fixtureLock) failures.push(failure('missing-lock', entry, 'fixture', `${key}: no fixture lock entry`));
      if (!fixture) failures.push(failure('missing-source', entry, 'fixture', `${key}: missing fixture`));
      if (fixtureLock && fixture && (fixture.sha256 !== fixtureLock.sha256 || fixture.bytes !== fixtureLock.bytes)) {
        failures.push(failure('hash-mismatch', entry, 'fixture', `${key}: fixture does not match the lock`));
      }
      if (sourceLock && fixtureLock && sourceLock.sha256 !== fixtureLock.sha256) {
        failures.push(failure('hash-mismatch', entry, 'fixture-source', `${key}: fixture is not a copy of its source`));
      }
      if (!notice) {
        failures.push(failure('missing-notice', entry, 'notice-file', `${key}: NOTICE.md is missing`));
      } else {
        const detail = noticeEntryDetail(notice, entry);
        if (detail) failures.push(failure('missing-notice', entry, detail, `${key}: NOTICE.md entry ${detail}`));
      }
    }
    if (!sourceLock || !download) checked.push({ id: key, ok: false });
    else checked.push({ id: key, ok: sourceLock.sha256 === download.sha256 && (!entry.fixture || Boolean(lock.fixtures[key])) });
  }
  return finishCheck(options, failures, checked);
}

function finishCheck(options, failures, checked = []) {
  if (options.json) {
    options.log(JSON.stringify({ ok: failures.length === 0, failures, checked }, null, 2));
  } else {
    for (const item of checked) options.log(`${item.ok ? 'ok' : 'fail'} ${item.id}`);
    for (const item of failures) options.log(`fail ${item.code} ${item.id ?? '-'}: ${item.message}`);
    options.log(failures.length === 0 ? 'corpus ok' : `corpus has ${failures.length} failure(s)`);
  }
  return { code: failures.length === 0 ? 0 : 1, failures, checked };
}

async function commandRecordHash(root, options) {
  const manifest = await readManifest(root);
  const licenseFailures = await checkLicenses(manifest.sources);
  if (licenseFailures.length > 0) return { code: 1, failures: licenseFailures };

  let lock;
  try {
    lock = await readLock(root);
  } catch (err) {
    return { code: 1, failures: [failure(err.code, null, err.detail, err.message)] };
  }
  const next = lock ?? { lockVersion: 1, sources: {}, fixtures: {} };
  const failures = [];
  const recorded = [];
  for (const entry of manifest.sources) {
    const key = lockKey(entry);
    const download = await fileRecord(downloadPath(root, entry));
    if (download) {
      const expected = next.sources[key];
      if (expected && (expected.sha256 !== download.sha256 || expected.bytes !== download.bytes)) {
        failures.push(failure('hash-mismatch', entry, 'download', `${key}: download does not match the reviewed lock`));
      } else {
        next.sources[key] = { bytes: download.bytes, sha256: download.sha256 };
        recorded.push({ id: key, kind: 'source', ...download });
      }
    }
    if (entry.fixture) {
      const fixture = await fileRecord(fixturePath(root, entry));
      if (fixture) {
        if (download && fixture.sha256 !== download.sha256) {
          failures.push(failure('hash-mismatch', entry, 'fixture', `${key}: fixture is not a copy of the download`));
        } else {
          const expected = next.fixtures[key];
          if (expected && (expected.sha256 !== fixture.sha256 || expected.bytes !== fixture.bytes)) {
            failures.push(failure('hash-mismatch', entry, 'fixture', `${key}: fixture does not match the reviewed lock`));
          } else {
            next.fixtures[key] = { bytes: fixture.bytes, sha256: fixture.sha256 };
            recorded.push({ id: key, kind: 'fixture', ...fixture });
          }
        }
      }
    }
  }
  if (failures.length === 0) await writeLock(root, next);
  if (!options.json) {
    for (const item of recorded) options.log(`record ${item.kind} ${item.id} ${item.bytes} bytes ${item.sha256}`);
    options.log(failures.length === 0 ? 'lock written' : `lock not written: ${failures.length} failure(s)`);
  } else {
    options.log(JSON.stringify({ ok: failures.length === 0, recorded, failures }, null, 2));
  }
  return { code: failures.length === 0 ? 0 : 1, failures, recorded };
}

async function commandReport(root, options) {
  const manifest = await readManifest(root);
  let lock;
  try {
    lock = await readLock(root);
  } catch (err) {
    return { code: 1, failures: [failure(err.code, null, err.detail, err.message)] };
  }
  const locked = lock?.sources ?? {};
  const fixtureLocked = lock?.fixtures ?? {};
  const formats = [...new Set(manifest.sources.map((entry) => entry.format))].sort();
  const rows = [];
  let totalBytes = 0;
  let totalDownloads = 0;
  let totalFixtures = 0;
  for (const format of formats) {
    const entries = manifest.sources.filter((entry) => entry.format === format);
    let downloads = 0;
    let fixtures = 0;
    let bytes = 0;
    for (const entry of entries) {
      const key = lockKey(entry);
      const download = await fileRecord(downloadPath(root, entry));
      if (download && locked[key] && download.sha256 === locked[key].sha256 && download.bytes === locked[key].bytes) {
        downloads += 1;
        bytes += download.bytes;
      }
      if (entry.fixture) {
        const fixture = await fileRecord(fixturePath(root, entry));
        if (fixture && fixtureLocked[key] && fixture.sha256 === fixtureLocked[key].sha256) fixtures += 1;
      }
    }
    totalBytes += bytes;
    totalDownloads += downloads;
    totalFixtures += fixtures;
    const short = downloads < 2 || fixtures < 1;
    rows.push({ format, downloads, fixtures, bytes, short });
  }
  const overCap = totalBytes > manifest.corpusMaxBytes;
  const ok = !overCap && rows.every((row) => !row.short);
  if (options.json) {
    options.log(JSON.stringify({ ok, corpusMaxBytes: manifest.corpusMaxBytes, totalBytes, formats: rows }, null, 2));
  } else {
    options.log('format downloads fixtures bytes');
    for (const row of rows) {
      options.log(`${row.format} ${row.downloads} ${row.fixtures} ${row.bytes}${row.short ? ' SHORT' : ''}`);
    }
    options.log(`total ${totalDownloads} downloads ${totalFixtures} fixtures ${totalBytes} bytes / cap ${manifest.corpusMaxBytes}`);
    options.log(ok ? 'report ok' : `report failed${overCap ? ' (corpus over cap)' : ''}`);
  }
  const failures = [];
  for (const row of rows) {
    if (row.downloads < 2) failures.push({ code: 'missing-source', id: row.format, detail: 'fewer-than-two-downloads', message: `${row.format}: fewer than two verified downloads` });
    if (row.fixtures < 1) failures.push({ code: 'missing-source', id: row.format, detail: 'no-fixture', message: `${row.format}: no verified fixture` });
  }
  if (overCap) failures.push({ code: 'corpus-too-large', id: null, detail: 'corpus-total', message: `corpus total ${totalBytes} exceeds ${manifest.corpusMaxBytes}` });
  return { code: ok ? 0 : 1, failures, rows, totalBytes };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const COMMAND_HANDLERS = {
  list: commandList,
  fetch: commandFetch,
  'fetch-fixtures': commandFetchFixtures,
  check: commandCheck,
  'record-hash': commandRecordHash,
  report: commandReport,
};

/**
 * Run one corpus command against `root`.
 * allowInsecureLoopback is a test-only escape hatch accepted for 127.0.0.1.
 */
export async function runCorpus({
  root = SCRIPT_DIR,
  command = 'check',
  retries = DEFAULT_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  allowInsecureLoopback = false,
  fetchImpl = globalThis.fetch,
  json = false,
  log = () => {},
} = {}) {
  if (!COMMANDS.includes(command)) {
    throw new CorpusError('manifest-invalid', `unknown command: ${command}`, 'command');
  }
  if (!Number.isInteger(retries) || retries < 0) throw new CorpusError('manifest-invalid', '--retries must be a non-negative integer', 'retries');
  if (typeof fetchImpl !== 'function') throw new CorpusError('network-error', 'no fetch implementation available', 'fetch');
  const options = { root: resolve(root), retries, retryDelayMs, timeoutMs, allowInsecureLoopback, fetchImpl, json, log };
  try {
    return await COMMAND_HANDLERS[command](options.root, options);
  } catch (err) {
    if (err instanceof CorpusError) {
      log(`fail ${err.code}: ${err.message}`);
      return { code: 1, failures: [{ code: err.code, id: null, detail: err.detail, message: err.message }] };
    }
    throw err;
  }
}

function usage() {
  return [
    'usage: fetch.mjs <command> [--retries N] [--json]',
    '',
    'commands:',
    '  --list            list manifest entries',
    '  --fetch           download missing/unverified entries',
    '  --fetch-fixtures  copy verified fixture entries into fixtures/',
    '  --check           verify downloads, fixtures, lock and NOTICE',
    '  --record-hash     write corpus.lock.json from verified local files',
    '  --report          per-format coverage and total bytes',
    '',
    'options:',
    '  --retries N       bounded retries for transient failures (default 3)',
    '  --json            machine-readable output',
  ].join('\n');
}

export async function main(argv = process.argv.slice(2), { root = SCRIPT_DIR, fetchImpl = globalThis.fetch } = {}) {
  const flags = [];
  let retries = DEFAULT_RETRIES;
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') json = true;
    else if (arg === '--retries') {
      const value = Number(argv[index + 1]);
      if (!Number.isInteger(value) || value < 0) {
        process.stderr.write('--retries needs a non-negative integer\n');
        return 1;
      }
      retries = value;
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${usage()}\n`);
      return 0;
    } else if (arg.startsWith('--')) flags.push(arg.slice(2));
    else {
      process.stderr.write(`unknown argument: ${arg}\n${usage()}\n`);
      return 1;
    }
  }
  if (flags.length !== 1 || !COMMANDS.includes(flags[0])) {
    process.stderr.write(`${usage()}\n`);
    return 1;
  }
  const result = await runCorpus({ root, command: flags[0], retries, json, fetchImpl, log: (line) => process.stdout.write(`${line}\n`) });
  return result.code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
