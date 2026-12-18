// src/telemetry.ts — append-only, per-library event and cost ledgers (improvement design §6).
//
// The ledgers live OUTSIDE the disposable index root: reindexing may replace index-data/,
// but incident review and chargeback must survive it. Writes are synchronous O_APPEND lines
// (one syscall per row, atomic per line), and every row passes redactJson before it reaches
// disk or an API response. Replay idempotency is re-checked against active AND rotated files
// immediately before every append, so a second writer instance cannot duplicate an id.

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
import { PACKAGE_ROOT } from './config.ts';
import { redactJson } from './log.ts';

export type TelemetryOutcome = 'ok' | 'error';
export type TelemetryStream = 'events' | 'cost';

/** Exact durable event shape — no message, document text or query text fields. */
export interface TelemetryEvent {
  id: string;
  ts: string;
  traceId: string;
  spanId: string;
  operation: string;
  library: string;
  stage: string;
  event: string;
  outcome: TelemetryOutcome;
  detail: Record<string, unknown>;
}

/** Exact durable cost shape — token counts are derived from LlmCompletion char counts. */
export interface TelemetryCost {
  traceId: string;
  library: string;
  stage: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  outcome: TelemetryOutcome;
}

export type EventInput = Omit<TelemetryEvent, 'id' | 'ts' | 'library'> & {
  id?: string;
  ts?: string;
};
export type CostInput = Omit<TelemetryCost, 'library'>;

export interface TelemetryOptions {
  /** Overrides `<packageRoot>/telemetry`; may be relative to packageRoot or absolute. */
  root?: string | null;
  packageRoot?: string;
  /** Rotate when the active file plus the next line would exceed this size. */
  maxFileBytes?: number;
  /** Number of rotated files retained per stream (active file is never deleted). */
  retentionFiles?: number;
  /** Injectable clock for deterministic rotation tests. */
  now?: () => Date;
}

export interface TelemetryQuery {
  limit?: number;
  since?: string;
  outcome?: TelemetryOutcome;
}

const DEFAULT_MAX_FILE_BYTES = 4 * 1024 * 1024;
const DEFAULT_RETENTION_FILES = 7;
const ROTATED_RE = /^(\d{4}-\d{2}-\d{2})-(\d{4})$/;

/** LlmCompletion exposes chars, not tokens. The documented derivation is ceil(chars/4). */
export function tokensFromChars(chars: number): number {
  return Math.ceil((Number.isFinite(chars) ? chars : 0) / 4);
}

function safeLibraryId(library: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(library) || library.includes('..'))
    throw new Error(`invalid telemetry library id: ${JSON.stringify(library)}`);
  return library;
}

function digest(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Stable event id: a replay of the same logical completion gets the same id even when
 *  the two writers generate different timestamps. */
export function eventId(input: EventInput): string {
  if (input.id) return input.id;
  return digest([
    input.traceId,
    input.spanId,
    input.operation,
    input.stage,
    input.event,
    input.outcome,
    input.detail ?? {},
  ]);
}

/** Cost rows have no `id` field, so their replay key is derived from their durable fields. */
function costDedupeKey(row: TelemetryCost): string {
  return `cost:${digest([
    row.traceId,
    row.library,
    row.stage,
    row.model,
    row.inputTokens,
    row.outputTokens,
  ])}`;
}

export class TelemetryWriter {
  readonly library: string;
  readonly dir: string;
  readonly maxFileBytes: number;
  readonly retentionFiles: number;
  private readonly now: () => Date;

  constructor(library: string, options: TelemetryOptions = {}) {
    this.library = safeLibraryId(library);
    const packageRoot = options.packageRoot ?? PACKAGE_ROOT;
    const root = options.root
      ? path.isAbsolute(options.root)
        ? options.root
        : path.resolve(packageRoot, options.root)
      : path.join(packageRoot, 'telemetry');
    this.dir = path.join(root, this.library);
    this.maxFileBytes =
      Number.isFinite(options.maxFileBytes) && (options.maxFileBytes as number) > 0
        ? (options.maxFileBytes as number)
        : DEFAULT_MAX_FILE_BYTES;
    this.retentionFiles =
      Number.isInteger(options.retentionFiles) && (options.retentionFiles as number) >= 1
        ? (options.retentionFiles as number)
        : DEFAULT_RETENTION_FILES;
    this.now = options.now ?? (() => new Date());
  }

  file(kind: TelemetryStream): string {
    return path.join(this.dir, `${kind}.jsonl`);
  }

  /** Rotated files in chronological order, active file last. */
  private files(kind: TelemetryStream): string[] {
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const prefix = `${kind}.jsonl-`;
    const rotated = names
      .filter((n) => n.startsWith(prefix) && ROTATED_RE.test(n.slice(prefix.length)))
      .sort()
      .map((n) => path.join(this.dir, n));
    const active = this.file(kind);
    return existsSync(active) ? [...rotated, active] : rotated;
  }

  /** Re-read active + rotated files before EVERY append (not just at construction). */
  private dedupeKeys(kind: TelemetryStream): Set<string> {
    const keys = new Set<string>();
    for (const file of this.files(kind)) {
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
          if (kind === 'events' && typeof row?.id === 'string') keys.add(row.id);
          else if (kind === 'cost') {
            const clean: TelemetryCost = {
              traceId: String(row?.traceId ?? ''),
              library: String(row?.library ?? ''),
              stage: String(row?.stage ?? ''),
              model: String(row?.model ?? ''),
              inputTokens: Number(row?.inputTokens ?? 0),
              outputTokens: Number(row?.outputTokens ?? 0),
              ms: Number(row?.ms ?? 0),
              outcome: row?.outcome === 'error' ? 'error' : 'ok',
            };
            keys.add(costDedupeKey(clean));
          }
        } catch {
          /* a torn last line is skipped, never fatal */
        }
      }
    }
    return keys;
  }

  private dayOf(file: string, kind: TelemetryStream): string {
    if (kind === 'events') {
      try {
        for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
          if (!line.trim()) continue;
          const ts = JSON.parse(line)?.ts;
          return typeof ts === 'string' && ts.length >= 10 ? ts.slice(0, 10) : '';
        }
      } catch {
        /* fall through to birthtime */
      }
    }
    try {
      const st = statSync(file);
      return (st.birthtime ?? st.mtime).toISOString().slice(0, 10);
    } catch {
      return '';
    }
  }

  private rotate(kind: TelemetryStream): void {
    const active = this.file(kind);
    if (!existsSync(active)) return;
    const day = this.dayOf(active, kind) || this.now().toISOString().slice(0, 10);
    let counter = 0;
    const prefix = `${kind}.jsonl-`;
    try {
      for (const name of readdirSync(this.dir)) {
        if (!name.startsWith(prefix)) continue;
        const m = ROTATED_RE.exec(name.slice(prefix.length));
        if (m) counter = Math.max(counter, Number(m[2]));
      }
    } catch {
      /* dir checked by caller */
    }
    renameSync(
      active,
      path.join(this.dir, `${prefix}${day}-${String(counter + 1).padStart(4, '0')}`),
    );
    // Retention cap: oldest rotated suffix first; the active file is never removed.
    // List rotated files directly — at this point the active file does not exist yet.
    const rotated = readdirSync(this.dir)
      .filter((n) => n.startsWith(prefix) && ROTATED_RE.test(n.slice(prefix.length)))
      .sort();
    for (const old of rotated.slice(0, Math.max(0, rotated.length - this.retentionFiles))) {
      try {
        unlinkSync(path.join(this.dir, old));
      } catch {
        /* best effort */
      }
    }
  }

  private append(
    kind: TelemetryStream,
    record: unknown,
    dedupe: string,
    lineLength: number,
  ): boolean {
    mkdirSync(this.dir, { recursive: true });
    if (this.dedupeKeys(kind).has(dedupe)) return false;
    const active = this.file(kind);
    if (existsSync(active)) {
      const size = statSync(active).size;
      const day = this.dayOf(active, kind);
      const today = this.now().toISOString().slice(0, 10);
      if (size + lineLength > this.maxFileBytes || (day && day !== today)) this.rotate(kind);
    }
    const fd = openSync(this.file(kind), 'a'); // O_APPEND: one line, one atomic write
    try {
      writeSync(fd, `${JSON.stringify(record)}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  }

  /** Returns the id of the written (or already-present) event. */
  appendEvent(input: EventInput): string {
    const id = eventId(input);
    const ts = input.ts ?? this.now().toISOString();
    const row: TelemetryEvent = {
      id,
      ts,
      traceId: String(input.traceId ?? ''),
      spanId: String(input.spanId ?? ''),
      operation: String(input.operation ?? ''),
      library: this.library,
      stage: String(input.stage ?? ''),
      event: String(input.event ?? ''),
      outcome: input.outcome === 'error' ? 'error' : 'ok',
      detail: input.detail ?? {},
    };
    const clean = redactJson(row) as TelemetryEvent;
    this.append('events', clean, clean.id, JSON.stringify(clean).length + 1);
    return clean.id;
  }

  appendCost(input: CostInput): void {
    const row: TelemetryCost = {
      traceId: String(input.traceId ?? ''),
      library: this.library,
      stage: String(input.stage ?? ''),
      model: String(input.model ?? ''),
      inputTokens: Math.max(0, Math.round(Number(input.inputTokens) || 0)),
      outputTokens: Math.max(0, Math.round(Number(input.outputTokens) || 0)),
      ms: Math.max(0, Math.round(Number(input.ms) || 0)),
      outcome: input.outcome === 'error' ? 'error' : 'ok',
    };
    const clean = redactJson(row) as TelemetryCost;
    this.append('cost', clean, costDedupeKey(clean), JSON.stringify(clean).length + 1);
  }

  read(kind: TelemetryStream, query: TelemetryQuery = {}): { records: unknown[]; total: number } {
    return readTelemetry(this.dir, kind, query);
  }
}

/** Library-scoped ledger holder owned by ServiceState. */
export class TelemetryStore {
  private readonly options: TelemetryOptions;
  private readonly writers = new Map<string, TelemetryWriter>();

  constructor(options: TelemetryOptions = {}) {
    this.options = options;
  }

  writer(library: string): TelemetryWriter {
    const existing = this.writers.get(library);
    if (existing) return existing;
    const created = new TelemetryWriter(library, this.options);
    this.writers.set(library, created);
    return created;
  }

  read(
    library: string,
    kind: TelemetryStream,
    query: TelemetryQuery = {},
  ): { records: unknown[]; total: number } {
    return this.writer(library).read(kind, query);
  }
}

function clampLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 100;
  return Math.min(1000, Math.max(1, Math.trunc(n)));
}

/** Read active + rotated files; filters apply before the limit, `total` is the full match count. */
export function readTelemetry(
  dir: string,
  kind: TelemetryStream,
  query: TelemetryQuery = {},
): { records: unknown[]; total: number } {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { records: [], total: 0 };
  }
  const prefix = `${kind}.jsonl-`;
  const rotated = names
    .filter((n) => n.startsWith(prefix) && ROTATED_RE.test(n.slice(prefix.length)))
    .sort()
    .map((n) => path.join(dir, n));
  const active = path.join(dir, `${kind}.jsonl`);
  const files = existsSync(active) ? [...rotated, active] : rotated;
  const records: unknown[] = [];
  let total = 0;
  for (const file of files) {
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const implicitTs = (() => {
      try {
        const st = statSync(file);
        return (st.birthtime ?? st.mtime).toISOString();
      } catch {
        return '';
      }
    })();
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const row = redactJson(parsed) as any;
      if (!row || typeof row !== 'object') continue;
      if (query.outcome && row.outcome !== query.outcome) continue;
      if (query.since) {
        const ts = typeof row.ts === 'string' ? row.ts : implicitTs;
        if (!ts || ts < query.since) continue;
      }
      total += 1;
      records.push(row);
    }
  }
  return { records: records.slice(0, clampLimit(query.limit ?? 100)), total };
}
