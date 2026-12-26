#!/usr/bin/env node
// client.mjs — the zero-dependency agent client for the PDF pipeline service.
//
// Human-readable by default; --json prints the pinned machine payload per verb.
// Token precedence: --token > --token-file > PDF_PIPELINE_TOKEN >
// PDF_PIPELINE_TOKEN_FILE. The token is never printed, echoed or put in an error.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { open, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { VERSION } from './src/version.mjs';
import { FORMATS, contentTypesFor, extensionFor, formatOfFilename } from './src/formats.mjs';
import { sanitizeFilename } from './src/upload.mjs';

const DEFAULT_URL = 'http://127.0.0.1:8130';
const DEFAULT_REQUEST_TIMEOUT_SEC = 30;
const DEFAULT_WAIT_TIMEOUT_SEC = 120;
const MAX_WAIT_TIMEOUT_SEC = 120;
const WAIT_REQUEST_MARGIN_MS = 5000;

const VERBS = new Set([
  'upload',
  'status',
  'wait',
  'list',
  'cancel',
  'retry',
  'queue',
  'pause',
  'resume',
  'purge',
  'metrics',
  'download',
  'files',
  'batch',
  'events',
  'deadletter',
  'publish',
  'doctor',
]);

const OPTIONS = {
  url: { type: 'string' },
  token: { type: 'string' },
  'token-file': { type: 'string' },
  json: { type: 'boolean', default: false },
  'request-timeout': { type: 'string' },
  'wait-timeout': { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', default: false },
  until: { type: 'string' },
  profile: { type: 'string' },
  target: { type: 'string' },
  priority: { type: 'string' },
  filename: { type: 'string' },
  'idempotency-key': { type: 'string' },
  'callback-url': { type: 'string' },
  since: { type: 'string' },
  follow: { type: 'boolean', default: false },
  status: { type: 'string' },
  limit: { type: 'string' },
  cursor: { type: 'string' },
  out: { type: 'string' },
  force: { type: 'boolean', default: false },
  wait: { type: 'boolean', default: false },
  download: { type: 'string' },
};

const USAGE = `Usage: node client.mjs <command> [options]

Commands:
  upload <file>... [--until S0..S6] [--profile p] [--target t] [--priority 0..9]
                [--filename name] [--idempotency-key k] [--callback-url <url>]
                [--wait] [--download <path>]
  status <id>              One job record
  wait <id>                Long-poll until terminal or --wait-timeout
  list [--status s] [--limit n] [--cursor c]
  cancel <id>              Cancel a queued job or request cancellation of a running one
  retry <id>               Requeue a failed or cancelled job
  publish <id>             Publish a succeeded job or repair its index handoff (admin)
  queue                    Queue and worker summary
  pause | resume           Pause or resume claiming
  purge                    Run one retention sweep
  metrics                  JSON metrics snapshot
  download <id> --out <path> [--force]
  files <id> [<path>] [--out <path>]
  events <id> [--since <seq>] [--follow]
  deadletter [--limit n] [--cursor c]
  batch status <id>        One aggregate batch view
  batch wait <id>          Long-poll until every child is terminal or --wait-timeout
  batch download <id> --out <path> [--force]
  doctor                   Probe health, discovery and token scope

Global options:
  --url <base>             Base URL (default $PDF_PIPELINE_URL or http://127.0.0.1:8130)
  --token <value>          Bearer token (highest precedence)
  --token-file <path>      Read the token from a file
  --json                   Print the pinned machine payload
  --request-timeout <sec>  HTTP abort deadline for one request (default 30)
  --wait-timeout <sec>     Wait deadline 1..120 for wait and upload --wait (default 120)
  --help, -h               Show this help
  --version                Show the client version

Token precedence: --token > --token-file > $PDF_PIPELINE_TOKEN > $PDF_PIPELINE_TOKEN_FILE

Exit codes: 0 success, 1 server/network failure, 2 usage error
`;

class ClientError extends Error {
  constructor(code, message, status = null, details = null) {
    super(message);
    this.name = 'ClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

function formatTable(rows) {
  if (rows.length === 0) return '';
  const widths = rows[0].map((_, index) =>
    Math.max(...rows.map((row) => String(row[index] ?? '').length)),
  );
  return `${rows
    .map((row) =>
      row
        .map((cell, index) =>
          index === row.length - 1 ? String(cell ?? '') : String(cell ?? '').padEnd(widths[index]),
        )
        .join('  '),
    )
    .join('\n')}\n`;
}

function keyValueTable(object) {
  return formatTable(
    Object.entries(object).map(([key, value]) => [
      key,
      value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value),
    ]),
  );
}

function jobBlock(job, extra = {}) {
  const stage = job.progress
    ? `${job.progress.stage ?? '-'} (${job.progress.stageIndex}/${job.progress.totalStages})`
    : '-';
  const links = Object.entries(job.links ?? {})
    .map(([name, value]) => `${name}=${value}`)
    .join(' ');
  const lines = [
    `id: ${job.id}`,
    `status: ${job.status}`,
    `stage: ${stage}`,
    `attempts: ${job.attempts}`,
    `createdAt: ${job.createdAt}`,
    `links: ${links}`,
  ];
  for (const [key, value] of Object.entries(extra)) lines.push(`${key}: ${value}`);
  return `${lines.join('\n')}\n`;
}

function jobErrorLine(job) {
  const reason = job.error?.reason ?? job.status;
  const message = job.error?.message ? `: ${job.error.message}` : '';
  return `pdf-pipeline-client: job ${job.id} ${job.status} (${reason})${message}\n`;
}

function batchBlock(batch, extra = {}) {
  const counts = batch.counts ?? {};
  const lines = [
    `id: ${batch.id}`,
    `status: ${batch.status}`,
    `jobs: ${counts.total ?? batch.jobs?.length ?? 0} (queued ${counts.queued ?? 0}, running ${counts.running ?? 0}, succeeded ${counts.succeeded ?? 0}, failed ${counts.failed ?? 0}, cancelled ${counts.cancelled ?? 0}, expired ${counts.expired ?? 0})`,
    `createdAt: ${batch.createdAt}`,
    `updatedAt: ${batch.updatedAt}`,
    `expiresAt: ${batch.expiresAt}`,
  ];
  for (const job of batch.jobs ?? []) {
    lines.push(
      `- ${job.id} ${job.status} ${job.target}${job.errorReason ? ` (${job.errorReason})` : ''}`,
    );
  }
  for (const [key, value] of Object.entries(extra)) lines.push(`${key}: ${value}`);
  return `${lines.join('\n')}\n`;
}

function batchErrorLine(batch) {
  const reason = batch.errorReason ?? batch.status;
  return `pdf-pipeline-client: batch ${batch.id} ${batch.status} (${reason})\n`;
}

// Repeated `file` parts with one boundary; the same field name as the parser,
// the server tests and the OpenAPI document.
function buildMultipartBody(files, boundary) {
  const chunks = [];
  for (const file of files) {
    const filename = sanitizeFilename(file.name, file.format);
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      ),
    );
    chunks.push(file.bytes);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

const SUPPORTED_EXTENSIONS = FORMATS.flatMap((entry) => entry.extensions.map((extension) => `.${extension}`));

function supportedExtensionText() {
  return SUPPORTED_EXTENSIONS.join(', ');
}

// An explicit --filename always ends in the uploaded file's own extension, so
// the content type and the filename can never disagree.
function filenameForFormat(name, format) {
  const text = String(name);
  const extension = extensionFor(format);
  const current = path.extname(text);
  return current === '' ? `${text}${extension}` : `${text.slice(0, text.length - current.length)}${extension}`;
}

function parseStrictInteger(raw, { field, min, max }) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new UsageError(`--${field} must be an integer in ${min}..${max}`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UsageError(`--${field} must be an integer in ${min}..${max}`);
  }
  return value;
}

function parsePositiveSeconds(raw, field, fallback) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new UsageError(`--${field} must be a positive number of seconds`);
  }
  return value;
}

function normalizeBaseUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new UsageError(`invalid --url: ${JSON.stringify(String(raw))}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError(`--url must be http(s), got ${url.protocol}`);
  }
  return url.href.replace(/\/+$/, '');
}

async function resolveToken({ token, tokenFile, env, cwd }) {
  if (token !== undefined) {
    const value = String(token).trim();
    if (value === '') throw new UsageError('--token must not be empty');
    return value;
  }
  if (tokenFile !== undefined) return readTokenFile(tokenFile, cwd);
  const envToken = env?.PDF_PIPELINE_TOKEN;
  if (typeof envToken === 'string' && envToken.trim() !== '') return envToken.trim();
  const envFile = env?.PDF_PIPELINE_TOKEN_FILE;
  if (typeof envFile === 'string' && envFile.trim() !== '') return readTokenFile(envFile, cwd);
  return null;
}

async function readTokenFile(file, cwd) {
  const resolved = path.resolve(cwd, file);
  let text;
  try {
    text = await readFile(resolved, 'utf8');
  } catch (error) {
    throw new UsageError(`cannot read token file ${resolved}: ${error.code ?? error.message}`);
  }
  const value = text.trim();
  if (value === '') throw new UsageError(`token file is empty: ${resolved}`);
  return value;
}

// Race the fetch against the signal so a stub fetch that never observes the
// signal still cannot outlive the deadline. The losing fetch keeps a handler,
// so an abort never becomes an unhandled rejection.
function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  promise.catch(() => {});
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), {
        once: true,
      });
    }),
  ]);
}

async function envelopeError(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    // fall through to the status-only error
  }
  try {
    const envelope = JSON.parse(text);
    if (envelope?.status === -1) {
      return new ClientError(
        envelope.code ?? 'bad-response',
        envelope.msg ?? 'request failed',
        response.status,
        envelope.errors ?? null,
      );
    }
  } catch {
    // fall through to the status-only error
  }
  return new ClientError('bad-response', `unexpected status ${response.status}`, response.status);
}

export async function main(
  argv = process.argv.slice(2),
  {
    env = process.env,
    fetchImpl = globalThis.fetch,
    stdout = process.stdout,
    stderr = process.stderr,
    cwd = process.cwd(),
  } = {},
) {
  const writeOut = (text) => stdout.write(text);
  const writeErr = (text) => stderr.write(text);
  const printJson = (value) => writeOut(`${JSON.stringify(value, null, 2)}\n`);

  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: OPTIONS });
  } catch (error) {
    writeErr(`pdf-pipeline-client: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;

  if (values.help) {
    writeOut(USAGE);
    return 0;
  }
  if (values.version) {
    writeOut(`${VERSION}\n`);
    return 0;
  }

  const verb = positionals[0];
  if (!verb) {
    writeErr(`pdf-pipeline-client: missing command\n\n${USAGE}`);
    return 2;
  }
  if (!VERBS.has(verb)) {
    writeErr(`pdf-pipeline-client: unknown command: ${verb}\n\n${USAGE}`);
    return 2;
  }

  let baseUrl;
  let token;
  let requestTimeoutSec;
  let waitTimeoutSec;
  try {
    baseUrl = normalizeBaseUrl(values.url ?? env?.PDF_PIPELINE_URL ?? DEFAULT_URL);
    token = await resolveToken({
      token: values.token,
      tokenFile: values['token-file'],
      env,
      cwd,
    });
    requestTimeoutSec = parsePositiveSeconds(
      values['request-timeout'],
      'request-timeout',
      DEFAULT_REQUEST_TIMEOUT_SEC,
    );
    waitTimeoutSec =
      values['wait-timeout'] === undefined
        ? DEFAULT_WAIT_TIMEOUT_SEC
        : parseStrictInteger(values['wait-timeout'], {
            field: 'wait-timeout',
            min: 1,
            max: MAX_WAIT_TIMEOUT_SEC,
          });
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(`pdf-pipeline-client: ${error.message}\n`);
      return 2;
    }
    throw error;
  }

  const json = values.json === true;

  async function request(
    routePath,
    { method = 'GET', body, contentType, headers = {}, expectBinary = false, timeoutMs } = {},
  ) {
    const url = `${baseUrl}${routePath}`;
    const init = { method, headers: { ...headers } };
    if (token !== null) init.headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) {
      init.body = body;
      if (contentType) init.headers['Content-Type'] = contentType;
    }
    const effectiveMs = Math.max(1, Math.round((timeoutMs ?? requestTimeoutSec * 1000)));
    let signal = null;
    if (typeof AbortSignal?.timeout === 'function') {
      signal = AbortSignal.timeout(effectiveMs);
      init.signal = signal;
    }

    let response;
    try {
      response = await raceWithSignal(fetchImpl(url, init), signal);
    } catch (error) {
      const timedOut = signal !== null && signal.aborted === true;
      throw new ClientError(
        'net-error',
        timedOut
          ? `request timed out after ${effectiveMs}ms`
          : `request failed: ${error?.message ?? String(error)}`,
      );
    }

    if (expectBinary) {
      if (!response.ok) throw await envelopeError(response);
      return response;
    }

    let text;
    try {
      text = await response.text();
    } catch {
      throw new ClientError('bad-response', 'response body could not be read', response.status);
    }
    let envelope;
    try {
      envelope = JSON.parse(text);
    } catch {
      throw new ClientError(
        'bad-response',
        `unparsable response body (status ${response.status})`,
        response.status,
      );
    }
    if (envelope && envelope.status === -1) {
      throw new ClientError(
        envelope.code ?? 'bad-response',
        envelope.msg ?? 'request failed',
        response.status,
        envelope.errors ?? null,
      );
    }
    if (!response.ok) {
      throw new ClientError('bad-response', `unexpected status ${response.status}`, response.status);
    }
    return envelope;
  }

  // Raw streaming path (events): the server owns the end of the stream, so no
  // abort is installed by default; an explicit --request-timeout adds one.
  async function streamRequest(routePath, { headers = {}, timeoutMs = null } = {}) {
    const url = `${baseUrl}${routePath}`;
    const init = { method: 'GET', headers: { ...headers } };
    if (token !== null) init.headers.Authorization = `Bearer ${token}`;
    let signal = null;
    if (timeoutMs !== null) {
      const effectiveMs = Math.max(1, Math.round(timeoutMs));
      if (typeof AbortSignal?.timeout === 'function') {
        signal = AbortSignal.timeout(effectiveMs);
        init.signal = signal;
      }
    }
    let response;
    try {
      response = await raceWithSignal(fetchImpl(url, init), signal);
    } catch (error) {
      const timedOut = signal !== null && signal.aborted === true;
      throw new ClientError(
        'net-error',
        timedOut
          ? `request timed out after ${Math.round(timeoutMs)}ms`
          : `request failed: ${error?.message ?? String(error)}`,
      );
    }
    if (!response.ok) throw await envelopeError(response);
    return response;
  }

  async function writeRawStream(response) {
    for await (const chunk of response.body) {
      stdout.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
  }

  function requirePositional(index, name) {
    const value = positionals[index];
    if (value === undefined || value === '') {
      throw new UsageError(`missing argument: ${name}`);
    }
    return value;
  }

  function uploadQuery({ filenameFormat = null } = {}) {
    const query = new URLSearchParams();
    if (values.until !== undefined) {
      if (!/^S[0-6]$/.test(values.until)) {
        throw new UsageError('--until must be one of S0..S6');
      }
      query.set('until', values.until);
    }
    if (values.profile !== undefined) query.set('profile', values.profile);
    if (values.target !== undefined) query.set('target', values.target);
    if (values.priority !== undefined) {
      parseStrictInteger(values.priority, { field: 'priority', min: 0, max: 9 });
      query.set('priority', values.priority);
    }
    if (values.filename !== undefined) {
      // Only a single-file upload has one format to agree with; a batch refuses
      // filename on the server, so its value is forwarded unchanged.
      query.set(
        'filename',
        filenameFormat === null ? values.filename : filenameForFormat(values.filename, filenameFormat),
      );
    }
    if (values['callback-url'] !== undefined) query.set('callbackUrl', values['callback-url']);
    return query;
  }

  async function waitRequest(id) {
    return request(
      `/r/NopKmsIngestApi__waitJob?jobId=${encodeURIComponent(id)}&timeout=${waitTimeoutSec}`,
      {
        timeoutMs: waitTimeoutSec * 1000 + WAIT_REQUEST_MARGIN_MS,
      },
    );
  }

  async function waitBatchRequest(id) {
    return request(
      `/r/NopKmsIngestApi__waitBatch?batchId=${encodeURIComponent(id)}&timeout=${waitTimeoutSec}`,
      {
        timeoutMs: waitTimeoutSec * 1000 + WAIT_REQUEST_MARGIN_MS,
      },
    );
  }

  function oneFileEncodedPath(rawPath) {
    return String(rawPath)
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
  }

  async function checkDestination(destination, { overwrite }) {
    const outPath = path.resolve(cwd, destination);
    const parent = path.dirname(outPath);
    const parentInfo = await stat(parent).catch(() => null);
    if (!parentInfo || !parentInfo.isDirectory()) {
      throw new UsageError(`destination directory does not exist: ${parent}`);
    }
    if (!overwrite && existsSync(outPath)) {
      throw new UsageError(`destination exists (use --force): ${outPath}`);
    }
    return outPath;
  }

  async function writeStreamToFile(response, destination, { overwrite }) {
    const outPath = await checkDestination(destination, { overwrite });
    const tmp = `${outPath}.tmp.${process.pid}`;
    const handle = await open(tmp, 'w');
    const hash = createHash('sha256');
    let bytes = 0;
    let closed = false;
    try {
      for await (const chunk of response.body) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(buffer);
        bytes += buffer.length;
        await handle.write(buffer);
      }
      await handle.sync();
      await handle.close();
      closed = true;
      await rename(tmp, outPath);
      return { path: destination, bytes, sha256: hash.digest('hex') };
    } catch (error) {
      if (!closed) await handle.close().catch(() => {});
      await unlink(tmp).catch(() => {});
      throw error;
    }
  }

  // Resolve one {value:"/f/download/{fileId}"} link into a written file.
  async function downloadValue(value, destination, { force }) {
    await checkDestination(destination, { overwrite: force });
    if (typeof value !== 'string' || !value.startsWith('/f/download/')) {
      throw new ClientError('bad-response', `no download link for ${destination}`);
    }
    const response = await request(value, { expectBinary: true });
    return writeStreamToFile(response, destination, { overwrite: force });
  }

  async function downloadResult(id, destination, { force }) {
    await checkDestination(destination, { overwrite: force });
    const manifest = (await request(`/r/NopKmsIngestApi__jobFiles?jobId=${encodeURIComponent(id)}`))
      .data;
    if (!manifest?.result?.value) {
      throw new ClientError('result-unavailable', 'Result is not available', 409);
    }
    return downloadValue(manifest.result.value, destination, { force });
  }

  async function downloadBatchResult(id, destination, { force }) {
    await checkDestination(destination, { overwrite: force });
    const aggregate = (await request(`/r/NopKmsIngestApi__batch?batchId=${encodeURIComponent(id)}`))
      .data;
    if (!aggregate?.result?.value) {
      throw new ClientError('result-unavailable', 'Batch result is not available', 409);
    }
    return downloadValue(aggregate.result.value, destination, { force });
  }

  async function runDoctor() {
    const checks = [];
    let health = null;
    let healthOk = false;
    let healthDetail = '';
    try {
      health = (await request('/health')).data;
      healthOk = health?.ok === true;
      healthDetail = healthOk ? 'ok' : (health?.reasons ?? []).join(',') || 'not-ready';
    } catch (error) {
      if (error instanceof ClientError && error.details?.health) {
        health = error.details.health;
        healthOk = false;
        healthDetail = (health?.reasons ?? []).join(',') || error.code;
      } else {
        healthOk = false;
        healthDetail = error?.code ?? 'net-error';
      }
    }

    let capabilities = null;
    try {
      capabilities = (await request('/r/NopKmsIngestApi__capabilities')).data;
    } catch {
      capabilities = null;
    }

    let auth;
    let authOk;
    if (health?.auth?.required === false) {
      auth = 'not-required';
      authOk = true;
    } else if (token === null) {
      auth = 'missing-token';
      authOk = false;
    } else {
      try {
        await request('/r/NopKmsIngestApi__queue');
        auth = 'ok';
        authOk = true;
      } catch (error) {
        if (error instanceof ClientError && error.status === 401) auth = 'invalid-token';
        else if (error instanceof ClientError && error.status === 403) auth = 'insufficient-scope';
        else auth = error?.code ?? 'net-error';
        authOk = false;
      }
    }

    checks.push({
      name: 'service',
      ok: Boolean(capabilities?.service),
      detail: capabilities?.service ?? 'unavailable',
    });
    checks.push({
      name: 'version',
      ok: Boolean(capabilities?.version),
      detail: capabilities?.version ?? 'unavailable',
    });
    checks.push({ name: 'health', ok: healthOk, detail: healthDetail });
    checks.push({ name: 'auth', ok: authOk, detail: auth });
    checks.push({
      name: 'ingestCli',
      ok: health?.pipeline?.available === true,
      detail: health?.pipeline?.ingestCli ?? 'unavailable',
    });
    checks.push({
      name: 'dataRoot',
      ok: health?.storage?.ok === true,
      detail: health?.storage?.dataRoot ?? 'unavailable',
    });

    const ok = healthOk && (auth === 'not-required' || auth === 'ok');
    if (json) {
      printJson({ checks, ok });
    } else {
      for (const check of checks) {
        writeOut(`${check.name}: ${check.ok ? 'ok' : 'fail'} (${check.detail})\n`);
      }
      writeOut(`doctor: ${ok ? 'ok' : 'failed'}\n`);
    }
    return ok ? 0 : 1;
  }

  async function run() {
    switch (verb) {
      case 'upload': {
        const inputs = positionals.slice(1);
        if (inputs.length === 0) throw new UsageError('missing argument: file');
        if (values.download !== undefined && values.wait !== true) {
          throw new UsageError('--download requires --wait');
        }
        const headers = {};
        if (values['idempotency-key'] !== undefined) {
          headers['Idempotency-Key'] = values['idempotency-key'];
        }
        const files = [];
        for (const file of inputs) {
          const name = path.basename(file);
          // The registry is the only format table: the extension names the
          // format, and the format names its canonical content type.
          const format = formatOfFilename(name);
          if (format === null) {
            throw new UsageError(
              `unsupported file type: ${name} (expected one of ${supportedExtensionText()})`,
            );
          }
          try {
            files.push({
              name,
              bytes: await readFile(path.resolve(cwd, file)),
              format,
              contentType: contentTypesFor(format)[0],
            });
          } catch (error) {
            throw new UsageError(
              `cannot read input file ${path.resolve(cwd, file)}: ${error.code ?? error.message}`,
            );
          }
        }
        const query = uploadQuery({ filenameFormat: files.length === 1 ? files[0].format : null });
        let body;
        let contentType;
        if (files.length === 1) {
          body = files[0].bytes;
          contentType = files[0].contentType;
        } else {
          const boundary = `----pdf-pipeline-${randomBytes(8).toString('hex')}`;
          body = buildMultipartBody(files, boundary);
          contentType = `multipart/form-data; boundary=${boundary}`;
        }
        const suffix = query.size > 0 ? `?${query.toString()}` : '';
        const envelope = await request(`/f/upload${suffix}`, {
          method: 'POST',
          body,
          contentType,
          headers,
        });
        const isBatch = envelope.data?.batch !== undefined;

        if (values.wait !== true) {
          if (json) printJson(envelope);
          else if (isBatch) writeOut(batchBlock(envelope.data.batch));
          else writeOut(jobBlock(envelope.data.job));
          return 0;
        }

        if (isBatch) {
          const batchId = envelope.data.batch.id;
          const waited = await waitBatchRequest(batchId);
          const aggregate = waited.data.batch;

          if (values.download === undefined) {
            if (json) printJson(waited);
            else writeOut(batchBlock(aggregate, { timedOut: waited.data.timedOut }));
            if (aggregate.status === 'failed' || aggregate.status === 'cancelled') {
              writeErr(batchErrorLine(aggregate));
              return 1;
            }
            return 0;
          }

          if (waited.data.timedOut) {
            if (json) printJson({ batch: aggregate, download: null });
            else {
              writeOut(batchBlock(aggregate));
              writeErr(batchErrorLine(aggregate));
            }
            return 1;
          }

          let download;
          try {
            download = await downloadBatchResult(batchId, values.download, {
              force: values.force === true,
            });
          } catch (error) {
            if (error instanceof UsageError) {
              writeErr(`pdf-pipeline-client: ${error.message}\n`);
              return 2;
            }
            if (json) printJson({ batch: aggregate, download: null });
            else writeOut(batchBlock(aggregate));
            writeErr(`pdf-pipeline-client: ${error.code ?? 'error'}: ${error.message}\n`);
            return 1;
          }
          if (json) printJson({ batch: aggregate, download });
          else {
            writeOut(batchBlock(aggregate));
            writeOut(`download: ${download.path} (${download.bytes} bytes, sha256 ${download.sha256})\n`);
          }
          return 0;
        }

        const uploaded = envelope.data.job;

        if (values.wait !== true) {
          if (json) printJson(envelope);
          else writeOut(jobBlock(uploaded));
          return 0;
        }

        const waited = await waitRequest(uploaded.id);
        const finalJob = waited.data.job;

        if (values.download === undefined) {
          if (json) printJson(waited);
          else writeOut(jobBlock(finalJob, { timedOut: waited.data.timedOut }));
          if (finalJob.status === 'failed' || finalJob.status === 'cancelled') {
            writeErr(jobErrorLine(finalJob));
            return 1;
          }
          return 0;
        }

        if (finalJob.status !== 'succeeded') {
          if (json) printJson({ job: finalJob, download: null });
          else {
            writeOut(jobBlock(finalJob));
            writeErr(jobErrorLine(finalJob));
          }
          return 1;
        }

        let download;
        try {
          download = await downloadResult(finalJob.id, values.download, {
            force: values.force === true,
          });
        } catch (error) {
          if (error instanceof UsageError) {
            writeErr(`pdf-pipeline-client: ${error.message}\n`);
            return 2;
          }
          if (json) printJson({ job: finalJob, download: null });
          else writeOut(jobBlock(finalJob));
          writeErr(`pdf-pipeline-client: ${error.code ?? 'error'}: ${error.message}\n`);
          return 1;
        }
        if (json) printJson({ job: finalJob, download });
        else {
          writeOut(jobBlock(finalJob));
          writeOut(`download: ${download.path} (${download.bytes} bytes, sha256 ${download.sha256})\n`);
        }
        return 0;
      }

      case 'batch': {
        const action = requirePositional(1, 'batch command');
        const id = requirePositional(2, 'batch id');
        if (action === 'status') {
          const envelope = await request(`/r/NopKmsIngestApi__batch?batchId=${encodeURIComponent(id)}`);
          if (json) printJson(envelope);
          else writeOut(batchBlock(envelope.data.batch));
          return 0;
        }
        if (action === 'wait') {
          const envelope = await waitBatchRequest(id);
          if (json) printJson(envelope);
          else writeOut(batchBlock(envelope.data.batch, { timedOut: envelope.data.timedOut }));
          return 0;
        }
        if (action === 'download') {
          if (values.out === undefined) throw new UsageError('batch download requires --out <path>');
          const result = await downloadBatchResult(id, values.out, { force: values.force === true });
          if (json) printJson(result);
          else {
            writeOut(`path: ${result.path}\n`);
            writeOut(`bytes: ${result.bytes}\n`);
            writeOut(`sha256: ${result.sha256}\n`);
          }
          return 0;
        }
        throw new UsageError(`unknown batch command: ${action}`);
      }

      case 'status': {
        const id = requirePositional(1, 'id');
        const envelope = await request(`/r/NopKmsIngestApi__job?jobId=${encodeURIComponent(id)}`);
        if (json) printJson(envelope);
        else writeOut(jobBlock(envelope.data.job));
        return 0;
      }

      case 'wait': {
        const id = requirePositional(1, 'id');
        const envelope = await waitRequest(id);
        if (json) printJson(envelope);
        else writeOut(jobBlock(envelope.data.job, { timedOut: envelope.data.timedOut }));
        return 0;
      }

      case 'list': {
        const query = new URLSearchParams();
        if (values.status !== undefined) query.set('status', values.status);
        if (values.limit !== undefined) {
          parseStrictInteger(values.limit, { field: 'limit', min: 1, max: 100 });
          query.set('limit', values.limit);
        }
        if (values.cursor !== undefined) query.set('cursor', values.cursor);
        const suffix = query.size > 0 ? `?${query.toString()}` : '';
        const envelope = await request(`/r/NopKmsIngestApi__findJobs${suffix}`);
        if (json) {
          printJson(envelope);
        } else {
          const { items, nextCursor, total } = envelope.data;
          writeOut(
            formatTable([
              ['ID', 'STATUS', 'ATTEMPTS', 'CREATED'],
              ...items.map((item) => [
                item.id,
                item.status,
                String(item.attempts),
                item.createdAt,
              ]),
            ]),
          );
          writeOut(`total: ${total}\nnextCursor: ${nextCursor ?? '-'}\n`);
        }
        return 0;
      }

      case 'cancel': {
        const id = requirePositional(1, 'id');
        const envelope = await request('/r/NopKmsIngestApi__cancelJob', {
          method: 'POST',
          body: JSON.stringify({ jobId: id }),
          contentType: 'application/json',
        });
        if (json) printJson(envelope);
        else writeOut(jobBlock(envelope.data.job));
        return 0;
      }

      case 'retry': {
        const id = requirePositional(1, 'id');
        const envelope = await request('/r/NopKmsIngestApi__retryJob', {
          method: 'POST',
          body: JSON.stringify({ jobId: id }),
          contentType: 'application/json',
        });
        if (json) printJson(envelope);
        else writeOut(jobBlock(envelope.data.job));
        return 0;
      }

      case 'publish': {
        const id = requirePositional(1, 'id');
        // The handoff is bounded by publish.index.routeTimeoutMs on the
        // server; --request-timeout raises the client's own deadline if needed.
        const envelope = await request('/r/NopKmsIngestApi__publishJob', {
          method: 'POST',
          body: JSON.stringify({ jobId: id }),
          contentType: 'application/json',
        });
        if (json) printJson(envelope);
        else writeOut(jobBlock(envelope.data.job));
        return 0;
      }

      case 'queue': {
        const envelope = await request('/r/NopKmsIngestApi__queue');
        if (json) printJson(envelope);
        else writeOut(keyValueTable(envelope.data));
        return 0;
      }

      case 'pause':
      case 'resume': {
        const envelope = await request(`/r/NopKmsIngestApi__${verb === 'pause' ? 'pauseQueue' : 'resumeQueue'}`, { method: 'POST' });
        if (json) printJson(envelope);
        else writeOut(`paused: ${envelope.data.paused}\n`);
        return 0;
      }

      case 'purge': {
        const envelope = await request('/r/NopKmsIngestApi__purgeJobs', { method: 'POST' });
        if (json) printJson(envelope);
        else {
          writeOut(`purged: ${envelope.data.purged?.length ?? 0}\n`);
          writeOut(`failed: ${envelope.data.failed?.length ?? 0}\n`);
        }
        return 0;
      }

      case 'metrics': {
        const envelope = await request('/metrics');
        if (json) printJson(envelope);
        else writeOut(keyValueTable(envelope.data));
        return 0;
      }

      case 'download': {
        const id = requirePositional(1, 'id');
        if (values.out === undefined) throw new UsageError('download requires --out <path>');
        const result = await downloadResult(id, values.out, { force: values.force === true });
        if (json) printJson(result);
        else {
          writeOut(`path: ${result.path}\n`);
          writeOut(`bytes: ${result.bytes}\n`);
          writeOut(`sha256: ${result.sha256}\n`);
        }
        return 0;
      }

      case 'files': {
        const id = requirePositional(1, 'id');
        const requested = positionals[2];
        if (requested === undefined) {
          const envelope = await request(`/r/NopKmsIngestApi__jobFiles?jobId=${encodeURIComponent(id)}`);
          if (json) {
            printJson(envelope);
          } else {
            const { files, total } = envelope.data;
            writeOut(
              formatTable([
                ['PATH', 'SIZE', 'SHA256'],
                ...files.map((file) => [file.path, String(file.size), file.sha256]),
              ]),
            );
            writeOut(`total: ${total}\n`);
          }
          return 0;
        }

        if (json && values.out === undefined) {
          throw new UsageError('--json requires --out for a single file');
        }
        const manifest = (
          await request(`/r/NopKmsIngestApi__jobFiles?jobId=${encodeURIComponent(id)}`)
        ).data;
        const entry = manifest.files.find((file) => file.path === requested);
        if (!entry?.value) {
          throw new ClientError('not-found', `File not found: ${requested}`, 404);
        }
        const response = await request(entry.value, { expectBinary: true });
        if (values.out !== undefined) {
          const result = await writeStreamToFile(response, values.out, { overwrite: true });
          if (json) printJson({ path: result.path, bytes: result.bytes });
          else {
            writeOut(`path: ${result.path}\n`);
            writeOut(`bytes: ${result.bytes}\n`);
          }
          return 0;
        }

        for await (const chunk of response.body) {
          stdout.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        return 0;
      }

      case 'events': {
        const id = requirePositional(1, 'id');
        const query = new URLSearchParams();
        if (values.since !== undefined) {
          if (typeof values.since !== 'string' || !/^-?\d+$/.test(values.since) || Number(values.since) < -1) {
            throw new UsageError('--since must be an integer >= -1');
          }
          query.set('since', values.since);
        }
        if (values.follow === true) query.set('follow', '1');
        const suffix = query.size > 0 ? `?${query.toString()}` : '';
        const response = await streamRequest(
          `/r/NopKmsIngestApi__jobEvents?jobId=${encodeURIComponent(id)}${
            suffix ? `&${suffix.replace(/^\?/, '')}` : ''
          }`,
          {
            headers: { Accept: values.follow === true ? 'text/event-stream' : 'application/x-ndjson' },
            timeoutMs:
              values['request-timeout'] === undefined ? null : requestTimeoutSec * 1000,
          },
        );
        await writeRawStream(response);
        return 0;
      }

      case 'deadletter': {
        const query = new URLSearchParams();
        if (values.limit !== undefined) {
          parseStrictInteger(values.limit, { field: 'limit', min: 1, max: 100 });
          query.set('limit', values.limit);
        }
        if (values.cursor !== undefined) query.set('cursor', values.cursor);
        const suffix = query.size > 0 ? `?${query.toString()}` : '';
        const envelope = await request(`/r/NopKmsIngestApi__deadLetter${suffix}`);
        if (json) {
          printJson(envelope);
        } else {
          const { items, nextCursor, total } = envelope.data;
          writeOut(
            formatTable([
              ['ID', 'STATUS', 'ERROR', 'RETRYABLE'],
              ...items.map((entry) => [
                entry.job.id,
                entry.job.status,
                entry.errorReason ?? '-',
                String(entry.retryable),
              ]),
            ]),
          );
          writeOut(`total: ${total}\nnextCursor: ${nextCursor ?? '-'}\n`);
        }
        return 0;
      }

      case 'doctor':
        return runDoctor();

      default:
        throw new UsageError(`unknown command: ${verb}`);
    }
  }

  try {
    return await run();
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(`pdf-pipeline-client: ${error.message}\n`);
      return 2;
    }
    if (error instanceof ClientError) {
      writeErr(`pdf-pipeline-client: ${error.code}: ${error.message}\n`);
      return 1;
    }
    writeErr(`pdf-pipeline-client: internal error: ${error?.message ?? String(error)}\n`);
    return 1;
  }
}


function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}
// realpath comparison: symlinked path components (/tmp -> /private/tmp) must
// not silently skip main in a copied/deployed tree (M2-WI3 deploy drill).
if (isMainModule()) {
  const code = await main();
  if (Number.isInteger(code)) process.exitCode = code;
}
