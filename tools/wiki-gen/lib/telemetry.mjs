// lib/telemetry.mjs — generation cost stream for wiki-gen (design G5 / WI6).
//
// Writes `telemetry/<library>/wiki-cost.jsonl` next to the generator, in a stream
// SEPARATE from the query ledger (`telemetry/<library>/cost.jsonl`). The row contract
// is deliberately identical to `tools/knowledge-query/src/telemetry.ts` `TelemetryCost`:
//   {traceId, library, stage, model, inputTokens, outputTokens, ms, outcome}
// There is no `id` field. Tokens are derived as ceil(chars/4); every row passes a
// local JSON-aware redactor before it reaches disk. Replay dedupe uses `cost:<digest>`
// and is re-checked against active AND rotated files immediately before every append.
//
// Implemented with Node builtins only. Cross-package source imports are forbidden, so
// this file replicates the contract instead of importing the query package's module.

import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WIKI_COST_FILE = 'wiki-cost.jsonl';
/** Exact durable row shape, in serialization order — no `id`, no `ts`, no free text. */
export const WIKI_COST_FIELDS = Object.freeze([
  'traceId', 'library', 'stage', 'model', 'inputTokens', 'outputTokens', 'ms', 'outcome',
]);

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MAX_FILE_BYTES = 4 * 1024 * 1024;
const DEFAULT_RETENTION_FILES = 7;
const ROTATED_RE = /^(\d{4}-\d{2}-\d{2})-(\d{4})$/;

/** LlmCompletion exposes chars, not tokens: ceil(chars/4) in both directions. */
export function tokensFromChars(chars) {
  return Math.ceil((Number.isFinite(chars) ? chars : 0) / 4);
}

function cleanInt(value) {
  const n = Math.round(Number(value) || 0);
  return Math.max(0, Number.isFinite(n) ? n : 0);
}

function cleanString(value) {
  return typeof value === 'string' ? value : String(value ?? '');
}

// ---- local JSON-aware redaction ----
//
// Only the allowlisted cost fields can survive anywhere in a row: unknown keys (incl.
// `id`, `q`, `query`, `text`, `apiKey`) are dropped, and secret-like substrings in the
// surviving strings are masked. No document quote or query text reaches disk.

const SECRET_KEY_SET = new Set(
  ['token', 'api-key', 'apikey', 'authorization', 'secret', 'password', 'q', 'query', 'text', 'fullText', 'id']
    .map((key) => key.toLowerCase().replace(/[-_\s]/g, '')),
);

const QUERY_SECRET_KEYS =
  /(^|[?&\s"'])(api[-_]?key|access[-_]?token|token|key|sig|signature)(=)[^&\s'"]+/gi;
const HEADER_PATTERNS = [
  /(authorization["']?\s*[:=]\s*["']?)(bearer\s+)?[^\s'",}&]{6,}/gi,
  /(bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi,
  /(api[-_]?key["']?\s*[:=]\s*["']?)[^\s'",}&]{6,}/gi,
];

export function redactString(text) {
  let out = cleanString(text);
  out = out.replace(QUERY_SECRET_KEYS, '$1$2$3[REDACTED]');
  for (const pattern of HEADER_PATTERNS) out = out.replace(pattern, '$1[REDACTED]');
  return out;
}

function isSecretKey(key) {
  return SECRET_KEY_SET.has(String(key).toLowerCase().replace(/[-_\s]/g, ''));
}

/** Drop every non-allowlisted key, coerce the closed row shape, redact surviving text. */
export function redactCostRow(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const row = {
    traceId: cleanString(src.traceId),
    library: cleanString(src.library),
    stage: cleanString(src.stage),
    model: cleanString(src.model),
    inputTokens: cleanInt(src.inputTokens),
    outputTokens: cleanInt(src.outputTokens),
    ms: cleanInt(src.ms),
    outcome: src.outcome === 'error' ? 'error' : 'ok',
  };
  for (const key of WIKI_COST_FIELDS) {
    if (typeof row[key] === 'string') row[key] = redactString(row[key]);
  }
  // Defensive: make sure no secret-named key was smuggled into the durable object.
  for (const key of Object.keys(row)) if (isSecretKey(key) && key !== 'traceId') delete row[key];
  return row;
}

function digest(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Stable replay key. Mirrors the query ledger: ms/outcome are NOT part of the digest. */
export function wikiCostDedupeKey(row) {
  return `cost:${digest([
    row.traceId, row.library, row.stage, row.model, row.inputTokens, row.outputTokens,
  ])}`;
}

/** Deterministic trace id for an operator run (no randomness → replay dedupe works). */
export function wikiCostTraceId(library, stage, runId) {
  return createHash('sha256').update(`${library}|${stage}|${runId}`, 'utf8').digest('hex').slice(0, 32);
}

/** Build a redacted row from character counts, deriving tokens with ceil(chars/4). */
export function buildWikiCostRow({
  traceId, library, stage, model = 'deterministic',
  promptChars = 0, outputChars = 0, ms = 0, outcome = 'ok',
}) {
  return redactCostRow({
    traceId, library, stage, model,
    inputTokens: tokensFromChars(promptChars),
    outputTokens: tokensFromChars(outputChars),
    ms, outcome,
  });
}

function safeLibraryId(library) {
  const id = cleanString(library);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.includes('..'))
    throw new Error(`invalid telemetry library id: ${JSON.stringify(id)}`);
  return id;
}

export class WikiCostWriter {
  constructor({
    library,
    root = null,
    packageRoot = PACKAGE_ROOT,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES,
    retentionFiles = DEFAULT_RETENTION_FILES,
    now = () => new Date(),
  } = {}) {
    this.library = safeLibraryId(library);
    const resolvedRoot = root
      ? path.isAbsolute(root) ? root : path.resolve(packageRoot, root)
      : path.join(packageRoot, 'telemetry');
    this.dir = path.join(resolvedRoot, this.library);
    this.maxFileBytes = Number.isFinite(maxFileBytes) && maxFileBytes > 0 ? maxFileBytes : DEFAULT_MAX_FILE_BYTES;
    this.retentionFiles = Number.isInteger(retentionFiles) && retentionFiles >= 1 ? retentionFiles : DEFAULT_RETENTION_FILES;
    this.now = now;
  }

  file() {
    return path.join(this.dir, WIKI_COST_FILE);
  }

  /** Rotated files chronological, active file last. */
  files() {
    let names = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const prefix = `${WIKI_COST_FILE}-`;
    const rotated = names
      .filter((name) => name.startsWith(prefix) && ROTATED_RE.test(name.slice(prefix.length)))
      .sort()
      .map((name) => path.join(this.dir, name));
    const active = this.file();
    return existsSync(active) ? [...rotated, active] : rotated;
  }

  /** Re-read active + rotated files before EVERY append. */
  dedupeKeys() {
    const keys = new Set();
    for (const file of this.files()) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          keys.add(wikiCostDedupeKey(redactCostRow(row)));
        } catch {
          /* a torn last line is skipped, never fatal */
        }
      }
    }
    return keys;
  }

  dayOf(file) {
    try {
      return (statSync(file).birthtime ?? statSync(file).mtime).toISOString().slice(0, 10);
    } catch {
      return '';
    }
  }

  rotate() {
    const active = this.file();
    if (!existsSync(active)) return;
    const day = this.dayOf(active) || this.now().toISOString().slice(0, 10);
    let counter = 0;
    const prefix = `${WIKI_COST_FILE}-`;
    try {
      for (const name of readdirSync(this.dir)) {
        if (!name.startsWith(prefix)) continue;
        const match = ROTATED_RE.exec(name.slice(prefix.length));
        if (match) counter = Math.max(counter, Number(match[2]));
      }
    } catch {
      /* dir is checked by caller */
    }
    renameSync(active, path.join(this.dir, `${prefix}${day}-${String(counter + 1).padStart(4, '0')}`));
    const rotated = readdirSync(this.dir)
      .filter((name) => name.startsWith(prefix) && ROTATED_RE.test(name.slice(prefix.length)))
      .sort();
    for (const old of rotated.slice(0, Math.max(0, rotated.length - this.retentionFiles))) {
      try {
        unlinkSync(path.join(this.dir, old));
      } catch {
        /* best effort */
      }
    }
  }

  /** Returns true when a row was written, false when an identical row already exists. */
  append(input) {
    const row = redactCostRow(input);
    row.library = this.library;
    const dedupe = wikiCostDedupeKey(row);
    mkdirSync(this.dir, { recursive: true });
    if (this.dedupeKeys().has(dedupe)) return false;
    const active = this.file();
    if (existsSync(active)) {
      const size = statSync(active).size;
      const day = this.dayOf(active);
      const today = this.now().toISOString().slice(0, 10);
      if (size + JSON.stringify(row).length + 1 > this.maxFileBytes || (day && day !== today))
        this.rotate();
    }
    const fd = openSync(active, 'a'); // O_APPEND: one line, one atomic write
    try {
      writeSync(fd, `${JSON.stringify(row)}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  }

  read() {
    const rows = [];
    for (const file of this.files()) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          rows.push(redactCostRow(JSON.parse(line)));
        } catch {
          /* torn line */
        }
      }
    }
    return rows;
  }
}

/** Convenience append for the CLI hooks. */
export function appendWikiCost({ root = null, library, row }) {
  return new WikiCostWriter({ root, library }).append(row);
}
