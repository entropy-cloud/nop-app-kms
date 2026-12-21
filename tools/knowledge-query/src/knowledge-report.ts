// src/knowledge-report.ts — M3-WI8 knowledge-report-v1 ingestion projection.
//
// Contract: docs/design/model-check-ingestion.md ("knowledge-report ingestion").
// Category authority: docs/design/knowledge-surface-epistemics.md §4 (envelope, entry
// contracts, identity) and §5 (consumers must ingest all four classes, never re-class).
//
// What this module is: the KMS-side adapter that projects ONE knowledge-report-v1 entry
// into the WI1 envelope (`KnowledgeObjectInput`) of type `derived-knowledge`
// (src/knowledge-objects.ts). It is NOT the v1 schema author: the envelope kernel and the
// full §4.4 validation live in tools/knowledge-report.mjs. This module performs a
// DEFENSIVE SUBSET re-validation (per-channel required fields, epistemic closed set and
// channel binding) so a truncated or hand-edited report cannot silently project a
// half-entry. "Subset" is deliberate: unknown extra keys are tolerated, and the
// cross-field rules the kernel owns (summary recomputation, id ↔ identity fields, enum
// ranges, ISO observedAt, witness placement, ...) are not re-implemented here.
//
// Decisions:
//
// 1. One object type `derived-knowledge` for all four channels (plan Decision): type is a
//    filter dimension and `epistemic`/`channel` ride in the body lines, so one type keeps
//    the ingest channel single and the public type set small. Alternatives rejected:
//    one type per class (splits one ingest channel), or reusing `analysis-finding` /
//    `decision` (mixes PDF analysis artifacts and derived knowledge in one filter bucket).
// 2. `capturedAt` is injected by the caller (CLI: clock or `--captured-at`; tests: fixed
//    value). It is provenance only: `canonicalIdentity` (knowledge-objects.ts) does not
//    hash it, so it can never change the object id.
// 3. Body lines are `<key>: <JSON.stringify(value)>`, one field per line. This is the
//    single encoding rule: the query face splits on the first `: ` and `JSON.parse`s the
//    rest, so commas, newlines and colons inside free text are unambiguous and lossless
//    (`assumptions`, `inputs`, ... are real JSON arrays, never comma-joined).
//    Set-typed fields (§4.3: `derivedFrom`, `inputs`, `suggests`) are deduped and sorted in
//    UTF-8 byte order before encoding; every other array (`assumptions`, arrays inside a
//    fact `value`) keeps its declared order and duplicates because order may be the
//    measurement itself.
// 4. `canonicalEntry` feeds `provenance.contentHash` only; it is NOT a full §4.3
//    `canonicalJson`: object keys are sorted recursively (same UTF-8 byte order), but
//    set-typed arrays are not normalized and number representation is left to
//    `JSON.stringify`. The difference is documented here, not silently drifted.

import { sha256Hex } from './blobs.ts';
import type { KnowledgeObjectInput } from './knowledge-objects.ts';

/** Report schema constant (§4.1). */
export const KNOWLEDGE_REPORT_SCHEMA = 'knowledge-report-v1';

/** Closed class set (§2): there is no fifth class; `unprovable` is a `measured` state. */
export const EPISTEMIC_CLASSES = ['proved', 'measured', 'heuristic', 'judged'] as const;

/** The four report channels (§4.1); all must exist in a v1 report. */
export const REPORT_CHANNELS = ['checks', 'facts', 'signals', 'judgments'] as const;

export type EpistemicClass = (typeof EPISTEMIC_CLASSES)[number];
export type ReportChannel = (typeof REPORT_CHANNELS)[number];

/** Channel → class binding (§4: the channel IS the class). */
export const CHANNEL_EPISTEMIC: Record<ReportChannel, EpistemicClass> = {
  checks: 'proved',
  facts: 'measured',
  signals: 'heuristic',
  judgments: 'judged',
};

/** Default producer for objects minted by the ingest CLI. */
export const DEFAULT_KNOWLEDGE_REPORT_PRODUCER = 'kms:knowledge-report-ingest';

/** One raw v1 entry: arbitrary JSON object, key order as parsed. */
export type KnowledgeReportEntry = Record<string, unknown>;

// ---- defensive subset validation ------------------------------------------------

/**
 * Required fields per channel (§4.2, the subset this adapter consumes). `epistemic` is
 * required in every channel; `subject` is required for checks/facts/signals; `kind` only
 * for facts/signals; judgments have no subject/kind/scope but own question/verdict/actor/
 * rationale/inputs/observedAt. facts also require provenance/derivedFrom and signals
 * provenance/suggests (both are §4.2 required, not optional).
 */
const REQUIRED_FIELDS: Record<ReportChannel, readonly string[]> = {
  checks: ['id', 'subject', 'verdict', 'message', 'epistemic'],
  facts: ['id', 'kind', 'subject', 'epistemic', 'value', 'provenance', 'derivedFrom'],
  signals: [
    'id',
    'kind',
    'subject',
    'epistemic',
    'score',
    'confidence',
    'reason',
    'provenance',
    'suggests',
  ],
  judgments: [
    'id',
    'question',
    'verdict',
    'epistemic',
    'actor',
    'rationale',
    'inputs',
    'observedAt',
  ],
};

/** Entry keys the body projection reads, in §4.2 declaration order (per channel). */
const BODY_FIELDS: Record<ReportChannel, readonly string[]> = {
  checks: [
    'id',
    'subject',
    'verdict',
    'scope',
    'approx',
    'polarity',
    'witness',
    'reason',
    'assumptions',
    'message',
  ],
  facts: [
    'id',
    'kind',
    'subject',
    'scope',
    'unit',
    'state',
    'derivedFrom',
    'provenance',
    'reason',
    'value',
  ],
  signals: ['id', 'kind', 'subject', 'score', 'confidence', 'suggests', 'provenance', 'reason'],
  judgments: ['id', 'question', 'verdict', 'actor', 'observedAt', 'inputs', 'rationale'],
};

/** Fields whose value is a non-empty string when present. */
const STRING_FIELDS = new Set([
  'id',
  'kind',
  'subject',
  'epistemic',
  'verdict',
  'message',
  'reason',
  'provenance',
  'question',
  'actor',
  'rationale',
  'observedAt',
  'scope',
  'unit',
  'state',
  'approx',
  'polarity',
  'witness',
]);

/** Fields whose value is a finite number when present (`0` is a legal value). */
const NUMBER_FIELDS = new Set(['score', 'confidence']);

/** Set-typed arrays (§4.3): deduped + sorted before they are written. */
const SET_FIELDS = new Set(['derivedFrom', 'inputs', 'suggests']);

/** Non-set arrays that must still be arrays when present. */
const ARRAY_FIELDS = new Set(['assumptions']);

const utf8Encoder = new TextEncoder();

/** UTF-8 byte-order comparison (§4.3: string comparison is UTF-8 byte order, not UTF-16). */
export function compareUtf8(a: string, b: string): number {
  const ab = utf8Encoder.encode(a);
  const bb = utf8Encoder.encode(b);
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i++) if (ab[i] !== bb[i]) return ab[i] - bb[i];
  return ab.length - bb.length;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/** Plan-shaped entry result: invalid entries are data (`{ok:false, reason}`), never thrown. */
export type EntryParseResult =
  { ok: true; entry: KnowledgeReportEntry } | { ok: false; reason: string };

/**
 * Defensive subset validation of one entry against its channel. Field presence uses
 * `!== undefined` (never truthiness), so `value: null` and `score: 0` are legal required
 * values.
 */
function parseEntry(channel: ReportChannel, raw: unknown): EntryParseResult {
  if (!isPlainObject(raw)) return { ok: false, reason: 'entry must be a JSON object' };
  for (const field of REQUIRED_FIELDS[channel])
    if (raw[field] === undefined) return { ok: false, reason: `missing required field '${field}'` };
  for (const [key, value] of Object.entries(raw)) {
    if (STRING_FIELDS.has(key) && !isNonEmptyString(value))
      return { ok: false, reason: `field '${key}' must be a non-empty string` };
    if (NUMBER_FIELDS.has(key) && !isFiniteNumber(value))
      return { ok: false, reason: `field '${key}' must be a finite number` };
    if (SET_FIELDS.has(key) && !isStringArray(value))
      return { ok: false, reason: `field '${key}' must be an array of strings` };
    if (ARRAY_FIELDS.has(key) && !Array.isArray(value))
      return { ok: false, reason: `field '${key}' must be an array` };
  }
  const epistemic = raw.epistemic as string; // required + string-checked above
  if (!(EPISTEMIC_CLASSES as readonly string[]).includes(epistemic))
    return {
      ok: false,
      reason: `epistemic '${epistemic}' is not one of ${EPISTEMIC_CLASSES.join(', ')}`,
    };
  const expected = CHANNEL_EPISTEMIC[channel];
  if (epistemic !== expected)
    return {
      ok: false,
      reason: `epistemic '${epistemic}' does not match channel '${channel}' (expected '${expected}')`,
    };
  return { ok: true, entry: raw };
}

/**
 * One channel entry after parsing: valid entries carry the entry, invalid ones the
 * `id`/channel context the CLI needs for `skipped[{file, channel, id, reason}]` on top of
 * the plan's `{ok:false, reason}` failure discriminant.
 */
export type ParsedReportEntry =
  | { ok: true; channel: ReportChannel; entry: KnowledgeReportEntry }
  | { ok: false; channel: ReportChannel; id: string | null; reason: string };

/**
 * Report-level result: `{ok:false, reason}` is fatal for the whole file (the CLI exits 1
 * with zero writes); entry-level failures are nested in `entries` and become `skipped`.
 * `domain` is the report's own domain, or null when it is missing/empty (the CLI then
 * needs `--domain`).
 */
export type KnowledgeReportParseResult =
  { ok: false; reason: string } | { ok: true; domain: string | null; entries: ParsedReportEntry[] };

/**
 * Parse a JSON-decoded knowledge-report-v1 document: report-level checks (schema
 * constant, four channel arrays, summary present) then per-entry subset validation.
 * Never throws on malformed content.
 */
export function parseKnowledgeReport(raw: unknown): KnowledgeReportParseResult {
  if (!isPlainObject(raw)) return { ok: false, reason: 'report must be a JSON object' };
  if (raw.schema !== KNOWLEDGE_REPORT_SCHEMA)
    return {
      ok: false,
      reason: `schema must be '${KNOWLEDGE_REPORT_SCHEMA}' (got ${JSON.stringify(raw.schema)})`,
    };
  for (const channel of REPORT_CHANNELS)
    if (!Array.isArray(raw[channel]))
      return { ok: false, reason: `channel '${channel}' must be an array` };
  if (raw.summary === undefined)
    return { ok: false, reason: "missing required top-level field 'summary'" };
  const entries: ParsedReportEntry[] = [];
  for (const channel of REPORT_CHANNELS) {
    for (const item of raw[channel] as unknown[]) {
      const result = parseEntry(channel, item);
      if (result.ok) entries.push({ ok: true, channel, entry: result.entry });
      else entries.push({ ok: false, channel, id: entryId(item), reason: result.reason });
    }
  }
  return { ok: true, domain: isNonEmptyString(raw.domain) ? raw.domain : null, entries };
}

function entryId(raw: unknown): string | null {
  return isPlainObject(raw) && isNonEmptyString(raw.id) ? raw.id : null;
}

// ---- projection -----------------------------------------------------------------

export interface KnowledgeEntryOptions {
  /** injected capture time; provenance only, never part of the object id */
  capturedAt: string;
  /** logical source domain → `sourcePath` `knowledge-report:<domain>` */
  domain: string;
  /** producer identifier; defaults to `kms:knowledge-report-ingest` */
  producer?: string;
}

/** Entry title, per channel (checks carry no `kind`; judgments carry no subject/kind). */
function entryTitle(entry: KnowledgeReportEntry, channel: ReportChannel): string {
  const str = (key: string): string => entry[key] as string; // required + validated
  if (channel === 'checks') return `checks :: ${str('id')} :: ${str('subject')}`;
  if (channel === 'judgments') return `judgments :: ${str('question')} :: ${str('actor')}`;
  return `${channel} :: ${str('kind')} :: ${str('subject')}`;
}

/** Set-typed field normalization (§4.3): dedupe, then UTF-8 byte-order sort. */
function normalizeSet(value: unknown): string[] {
  const items = value as string[]; // validated as a string array
  return [...new Set(items)].sort(compareUtf8);
}

function jsonLine(key: string, value: unknown): string {
  return `${key}: ${JSON.stringify(value)}`;
}

/** Stable, lossless body: common lines, then the channel's declared field order. */
function entryBody(entry: KnowledgeReportEntry, channel: ReportChannel): string {
  const lines = [
    jsonLine('epistemic', entry.epistemic),
    jsonLine('channel', channel),
    jsonLine('source-format', KNOWLEDGE_REPORT_SCHEMA),
  ];
  for (const field of BODY_FIELDS[channel]) {
    const value = entry[field];
    // presence check, not truthiness: `value: null` / `score: 0` are legal values
    if (value === undefined) continue;
    lines.push(jsonLine(field, SET_FIELDS.has(field) ? normalizeSet(value) : value));
  }
  return lines.join('\n');
}

/**
 * Project one validated entry into a `derived-knowledge` knowledge object.
 * Throws on an invalid entry (callers that need data-shaped failures use
 * `parseKnowledgeReport` first) and on empty domain/capturedAt.
 */
export function knowledgeEntryInput(
  entry: KnowledgeReportEntry,
  channel: ReportChannel,
  opts: KnowledgeEntryOptions,
): KnowledgeObjectInput {
  const parsed = parseEntry(channel, entry);
  if (!parsed.ok) throw new Error(`invalid knowledge-report ${channel} entry: ${parsed.reason}`);
  if (!isNonEmptyString(opts.domain))
    throw new Error('invalid knowledge-report projection: domain must be a non-empty string');
  if (!isNonEmptyString(opts.capturedAt))
    throw new Error('invalid knowledge-report projection: capturedAt must be a non-empty string');
  return {
    type: 'derived-knowledge',
    title: entryTitle(entry, channel),
    status: 'accepted',
    provenance: {
      // logical source id, never a runtime file path (mirrors check-results.ts)
      sourcePath: `knowledge-report:${opts.domain}`,
      contentHash: sha256Hex(canonicalEntry(entry)),
      capturedAt: opts.capturedAt,
      producer: opts.producer ?? DEFAULT_KNOWLEDGE_REPORT_PRODUCER,
    },
    body: entryBody(entry, channel),
    anchors: [],
    links: [],
  };
}

// ---- canonical entry (content hash input) -----------------------------------------

function sortedJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJsonValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareUtf8)) out[key] = sortedJsonValue(value[key]);
    return out;
  }
  return value;
}

/**
 * Deterministic JSON of one entry for `contentHash`: object keys sorted (UTF-8 byte
 * order), no whitespace. Deliberately narrower than §4.3 `canonicalJson` (header item 4):
 * set-typed arrays keep their input order/duplicates and numbers use `JSON.stringify`.
 */
export function canonicalEntry(entry: KnowledgeReportEntry): string {
  return JSON.stringify(sortedJsonValue(entry));
}
