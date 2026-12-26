// src/check-results.ts — M-K6 model-check-result channel (query side).
//
// Contract: docs/design/model-check-ingestion.md. Two input formats objectize into WI1
// knowledge objects of type `model-check-result` (closed-enum extension in
// src/knowledge-objects.ts): (1) the nop-app-erp state-machine proof tool's `--report`
// JSON projection, (2) the main consistency-report.json MC findings. This module parses,
// defensively re-validates, and objectizes both; an artifact row that fails
// re-validation is registered in the ingest envelope's `skipped` list (with reason),
// never silently dropped and never a hard error.
//
// Decisions (plan Phase 1 Decision items; port of the audited worktree blueprint,
// adapted to main's native input shapes):
//
// 1. Object shape — one object per check result / finding, type `model-check-result`,
//    reusing the WI1 envelope (design §2.1 mandates one envelope; type is a filtered
//    value). Report-level fields (`_generated` marker, report path, generatedAt, summary
//    tallies, coverage counters) are separated from judgment-level fields and are carried
//    ONLY in the ingest CLI envelope, never in the object.
// 2. Object identity field selection (Decision item) — `checkResultContentHash`
//    (`mkr-v1`) hashes the normalized judgment tuple {tool, source-format, model, checkId,
//    status, detail, model-file, states, transitions} for check-reports, extended with
//    {code + per-backlink qualifiers} for MC findings; report-level generatedAt/summary
//    fields are excluded, so re-ingesting a re-generated report does not mint duplicates.
//    Alternative rejected: hashing the artifact bytes — every rerun with fresh run
//    metadata would churn every object id (the audit-mk5 P1 lesson). `provenance.
//    sourcePath` is a stable logical id (`check-report:<tool>` / `mc-findings:<tool>`),
//    NOT the runtime report path — the WI1 canonicalIdentity hashes sourcePath, so a
//    per-run path would churn ids exactly like the M-K5 generatedAt bug.
// 3. Status honesty — the closed unions keep each input's native scale verbatim (§8
//    four-state PASS|FAIL|NOT-APPLICABLE|VACUOUS-BY-CONSTRUCTION; main MC severities
//    error|warn|info (mk5c additive widening) — deliberately NOT the worktree's gap|warning|info scale). VACUOUS is
//    never folded to PASS; MC severities are never folded into proof verdicts; the
//    projection's lost NOT-APPLICABLE reason is registered as a projection limit, never
//    invented (contract doc).
// 4. Anchors — check-report models anchor `vfs:<model file>`; MC backlinks map one-to-one
//    to `vfs:<file>` refs (erp-repo-relative paths, verbatim). ObjectAnchor has no
//    entity/field slots, so the qualifiers ride on deterministic `backlink:` body lines
//    (contract adaptation section) and participate in the identity hash. No new anchor
//    kinds (smallest correct change).
// 5. Query filters — flat optional `tool` / `status` / `model` matched against the parsed
//    body lines; no enum gate on `status` at query time (an unknown value filters to the
//    honest empty set). An absent store is the empty envelope, never an error.

import { existsSync, readFileSync } from 'node:fs';
import { sha256Hex } from './blobs.ts';
import {
  type KnowledgeObject,
  type KnowledgeObjectInput,
  type ObjectAnchor,
} from './knowledge-objects.ts';
import type { KnowledgeStore } from './knowledge-store.ts';

// ---- closed unions ----------------------------------------------------------------

/** §8 check-report-v1 four-state, verbatim as the erp `--report` projection carries it. */
export const CHECK_REPORT_STATUSES = [
  'PASS',
  'FAIL',
  'NOT-APPLICABLE',
  'VACUOUS-BY-CONSTRUCTION',
] as const;
/** main MC finding severity scale, verbatim — never folded into the four-state. */
export const MC_SEVERITIES = ['error', 'warn', 'info'] as const;

export type CheckReportStatus = (typeof CHECK_REPORT_STATUSES)[number];
export type McSeverity = (typeof MC_SEVERITIES)[number];
export type CheckResultStatus = CheckReportStatus | McSeverity;

export const CHECK_RESULT_SOURCES = ['check-report', 'mc-findings'] as const;
export type CheckResultSource = (typeof CHECK_RESULT_SOURCES)[number];

export const DEFAULT_REPORT_TOOL = 'nop-app-erp:check-state-machine-proofs';
export const DEFAULT_MC_TOOL = 'kms:check-model-consistency';

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function optString(v: unknown): string | undefined {
  return isNonEmptyString(v) ? v : undefined;
}

interface SkippedRow {
  id: string | null;
  /** check-report check rows use `<modelIndex>.<checkIndex>`; findings use `<check>[<i>]` */
  index: number | string;
  reason: string;
}

// ---- check-report --report JSON projection ----------------------------------------

export interface CheckReportCheck {
  id: string;
  label: string;
  status: CheckReportStatus;
  detail: string;
}

export interface CheckReportModel {
  file: string;
  bean: string;
  states: number;
  transitions: number;
  checks: CheckReportCheck[];
}

export interface LoadedCheckReport {
  models: CheckReportModel[];
  skipped: SkippedRow[];
  sourcePath: string;
  /** the `_generated` marker — report-level metadata, excluded from object identity */
  generatedMarker: string | null;
  contentHash: string;
}

/**
 * Load + defensively re-validate an erp `--report` JSON projection. Structural garbage
 * (non-object file, missing/invalid models list) throws — that is an artifact the tool
 * never writes. Row-level re-validation failures land in `skipped` and keep the rest of
 * the artifact usable.
 */
export function loadCheckReport(file: string): LoadedCheckReport {
  if (!existsSync(file)) throw new Error(`check report not found: ${file}`);
  const raw = readFileSync(file, 'utf8');
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    throw new Error(`malformed check report (invalid JSON): ${file}: ${(e as Error).message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw new Error(`malformed check report (expected a JSON object): ${file}`);
  const d = doc as Record<string, unknown>;
  if (!Array.isArray(d.models))
    throw new Error(`malformed check report (expected a models list): ${file}`);
  const models: CheckReportModel[] = [];
  const skipped: SkippedRow[] = [];
  d.models.forEach((row, index) => {
    const r = row as Record<string, unknown>;
    const bean = isNonEmptyString(r.bean) ? r.bean : null;
    const skip = (reason: string) => skipped.push({ id: bean, index, reason });
    if (!isNonEmptyString(r.file)) return skip(`models[${index}]: file must be a non-empty string`);
    if (!bean) return skip(`models[${index}]: bean must be a non-empty string`);
    if (!isFiniteNumber(r.states) || !isFiniteNumber(r.transitions))
      return skip(`bean=${bean}: states/transitions must be finite numbers`);
    if (!Array.isArray(r.checks)) return skip(`bean=${bean}: checks must be a list`);
    const checks: CheckReportCheck[] = [];
    (r.checks as unknown[]).forEach((c, ci) => {
      const cr = c as Record<string, unknown>;
      const cid = isNonEmptyString(cr.id) ? cr.id : null;
      const skipCheck = (reason: string) =>
        skipped.push({ id: cid, index: `${index}.${ci}`, reason });
      if (!cid) return skipCheck(`bean=${bean} checks[${ci}]: id must be a non-empty string`);
      if (!(CHECK_REPORT_STATUSES as readonly string[]).includes(String(cr.status)))
        return skipCheck(
          `bean=${bean} check=${cid}: unknown status '${String(cr.status)}' (expected one of ${CHECK_REPORT_STATUSES.join(', ')})`,
        );
      checks.push({
        id: cid,
        label: isNonEmptyString(cr.label) ? cr.label : cid,
        status: cr.status as CheckReportStatus,
        detail: typeof cr.detail === 'string' ? cr.detail : '',
      });
    });
    models.push({
      file: r.file,
      bean,
      states: r.states,
      transitions: r.transitions,
      checks,
    });
  });
  return {
    models,
    skipped,
    sourcePath: file,
    generatedMarker: typeof d._generated === 'string' ? d._generated : null,
    contentHash: sha256Hex(raw),
  };
}

// ---- MC findings (main consistency-report.json) -------------------------------------

export interface McBacklink {
  /** erp-repo-relative file path, verbatim (maps to `vfs:<file>`) */
  file: string;
  entity?: string;
  field?: string;
  surface?: string;
  layer?: string;
}

export interface McFinding {
  check: string;
  severity: McSeverity;
  code: string;
  message: string;
  backlinks: McBacklink[];
}

export interface LoadedConsistencyFindings {
  findings: McFinding[];
  skipped: SkippedRow[];
  sourcePath: string;
  /** report-level `generatedAt`, excluded from object identity */
  generatedAt: string | null;
  contentHash: string;
}

/**
 * Load + defensively re-validate the main consistency-report.json MC findings. The
 * `findings` container is a JSON OBJECT keyed by check id (`{MC-01: [...], ...}`) — a
 * flat array with the same row shape is accepted as a compatible extension (contract).
 * Report-level metadata (tool, ingestsWith, generatedAt, coverage, checkCounts) is
 * ignored. A backlink without a non-empty `file` invalidates its whole row: dropping it
 * would silently change the row's identity.
 */
export function loadConsistencyFindings(file: string): LoadedConsistencyFindings {
  if (!existsSync(file)) throw new Error(`consistency findings not found: ${file}`);
  const raw = readFileSync(file, 'utf8');
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    throw new Error(`malformed findings artifact (invalid JSON): ${file}: ${(e as Error).message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw new Error(`malformed findings artifact (expected a JSON object with findings): ${file}`);
  const findingsRaw = (doc as Record<string, unknown>).findings;
  const keyed = !!findingsRaw && typeof findingsRaw === 'object' && !Array.isArray(findingsRaw);
  if (!keyed && !Array.isArray(findingsRaw))
    throw new Error(`malformed findings artifact (expected a keyed findings object or list): ${file}`);
  const findings: McFinding[] = [];
  const skipped: SkippedRow[] = [];
  const groups: [string, unknown[]][] = keyed
    ? Object.entries(findingsRaw as Record<string, unknown>).map(([k, v]) => [
        k,
        Array.isArray(v) ? v : [v],
      ])
    : [['findings', findingsRaw as unknown[]]];
  for (const [checkKey, rows] of groups) {
    rows.forEach((row, index) => {
      const label = `${checkKey}[${index}]`;
      const r = row as Record<string, unknown>;
      const check = isNonEmptyString(r.check) ? r.check : checkKey;
      const skip = (reason: string) => skipped.push({ id: check, index: label, reason });
      if (!isNonEmptyString(r.code))
        return skip(`${label}: code must be a non-empty string`);
      if (!(MC_SEVERITIES as readonly string[]).includes(String(r.severity)))
        return skip(
          `${label}: unknown severity '${String(r.severity)}' (expected one of ${MC_SEVERITIES.join(', ')})`,
        );
      if (!isNonEmptyString(r.message))
        return skip(`${label}: message must be a non-empty string`);
      const backlinks: McBacklink[] = [];
      const links = r.backlinks === undefined ? [] : r.backlinks;
      if (!Array.isArray(links)) return skip(`${label}: backlinks must be a list`);
      for (const [bi, b] of links.entries()) {
        const br = (b ?? {}) as Record<string, unknown>;
        if (!isNonEmptyString(br.file))
          return skip(`${label} backlinks[${bi}]: file must be a non-empty string`);
        backlinks.push({
          file: br.file,
          entity: optString(br.entity),
          field: optString(br.field),
          surface: optString(br.surface),
          layer: optString(br.layer),
        });
      }
      findings.push({
        check,
        severity: r.severity as McSeverity,
        code: r.code,
        message: r.message,
        backlinks,
      });
    });
  }
  return {
    findings,
    skipped,
    sourcePath: file,
    generatedAt: optString((doc as Record<string, unknown>).generatedAt) ?? null,
    contentHash: sha256Hex(raw),
  };
}

// ---- identity + object building -----------------------------------------------------

export interface CheckResultContent {
  tool: string;
  source: CheckResultSource;
  model: string;
  checkId: string;
  status: CheckResultStatus;
  detail: string;
  /** check-report: model file; mc-findings: '' */
  modelFile: string;
  states: number | null;
  transitions: number | null;
  /** mc-findings only */
  code?: string;
  /** mc-findings only — one deterministic qualifier line per backlink (contract) */
  backlinkLines?: string[];
  anchors: string[];
}

/**
 * Identity hash over CHECK CONTENT ONLY (Decision 2): report-level metadata is excluded
 * so re-ingesting a re-generated report is a `put()` no-op. Field order is fixed.
 */
export function checkResultContentHash(c: CheckResultContent): string {
  return sha256Hex(
    [
      'mkr-v1',
      c.tool,
      c.source,
      c.model,
      c.checkId,
      c.status,
      c.detail,
      c.modelFile,
      c.states === null ? '' : String(c.states),
      c.transitions === null ? '' : String(c.transitions),
      c.code ?? '',
      (c.backlinkLines ?? []).join('|'),
      c.anchors.join('|'),
    ].join('\u0000'),
  );
}

function checkReportContent(model: CheckReportModel, check: CheckReportCheck, tool: string): CheckResultContent {
  return {
    tool,
    source: 'check-report',
    model: model.bean,
    checkId: check.id,
    status: check.status,
    detail: check.detail,
    modelFile: model.file,
    states: model.states,
    transitions: model.transitions,
    anchors: [`vfs:${model.file}`],
  };
}

export function checkReportObjectInput(
  model: CheckReportModel,
  check: CheckReportCheck,
  tool: string,
): KnowledgeObjectInput {
  return objectInputFromContent(checkReportContent(model, check, tool));
}

export function mcFindingObjectInput(finding: McFinding, tool: string): KnowledgeObjectInput {
  const backlinkLines = finding.backlinks.map((b) => {
    const parts = [
      b.entity ? `entity=${b.entity}` : null,
      b.field ? `field=${b.field}` : null,
      b.surface ? `surface=${b.surface}` : null,
      b.layer ? `layer=${b.layer}` : null,
    ].filter((p) => p !== null);
    return `backlink: vfs:${b.file}${parts.length ? ` # ${parts.join('; ')}` : ''}`;
  });
  // anchored model: the first backlink's entity is the finding's model face; a finding
  // with no backlinks is honestly modelled under its check id (never invented)
  const model = finding.backlinks.find((b) => b.entity)?.entity ?? finding.check;
  const content: CheckResultContent = {
    tool,
    source: 'mc-findings',
    model,
    checkId: `${finding.check}/${finding.code}`,
    status: finding.severity,
    detail: finding.message,
    modelFile: '',
    states: null,
    transitions: null,
    code: finding.code,
    backlinkLines,
    anchors: finding.backlinks.map((b) => `vfs:${b.file}`),
  };
  return objectInputFromContent(content);
}

function objectInputFromContent(content: CheckResultContent): KnowledgeObjectInput {
  const anchors: ObjectAnchor[] = content.anchors.map((ref) => ({
    kind: 'resource-path' as const,
    ref,
    confidence: 'exact' as const,
  }));
  const meta = [
    `tool: ${content.tool}`,
    `model: ${content.model}`,
    `status: ${content.status}`,
    `source-format: ${content.source}`,
    content.modelFile ? `model-file: ${content.modelFile}` : null,
    content.states !== null ? `states: ${content.states}` : null,
    content.transitions !== null ? `transitions: ${content.transitions}` : null,
    content.code ? `code: ${content.code}` : null,
    ...(content.backlinkLines ?? []),
  ].filter((l) => l !== null);
  const body = [
    `model check ${content.model} :: ${content.checkId}`,
    ...meta,
    '',
    content.detail,
  ].join('\n');
  return {
    type: 'model-check-result',
    title: `${content.model} :: ${content.checkId}`,
    status: 'accepted',
    provenance: {
      // honest provenance: stable logical source id, NOT the per-run report path — the
      // identity hash is check content only (Decision 2)
      sourcePath: `${content.source}:${content.tool}`,
      contentHash: checkResultContentHash(content),
      // report projections carry no timestamps (deterministic by design); the ingest
      // envelope records the real capture time, the object pins a stable value
      capturedAt: 'check-report-run',
      producer: content.tool,
    },
    body,
    anchors,
  };
}

// ---- query face ---------------------------------------------------------------------

export interface ModelCheckFilters {
  tool?: string;
  status?: string;
  model?: string;
}

export interface ModelCheckHit {
  objectId: string;
  tool: string;
  model: string;
  checkId: string;
  status: string;
  sourceFormat: string;
  modelFile: string | null;
  detail: string;
  anchors: string[];
}

export interface ModelChecksResult {
  filters: ModelCheckFilters;
  checks: ModelCheckHit[];
  /** per-status distribution of the tool+model-filtered set (before the status filter) */
  counts: Record<string, number>;
  total: number;
}

export function modelChecksFor(
  store: KnowledgeStore | null,
  filters: ModelCheckFilters = {},
): ModelChecksResult {
  const hits: ModelCheckHit[] = [];
  const counts: Record<string, number> = {};
  if (store) {
    for (const obj of store.list({ type: 'model-check-result' })) {
      const hit = hitFromObject(obj);
      if (!hit) continue;
      if (filters.tool !== undefined && hit.tool !== filters.tool) continue;
      if (filters.model !== undefined && hit.model !== filters.model) continue;
      counts[hit.status] = (counts[hit.status] ?? 0) + 1;
      if (filters.status !== undefined && hit.status !== filters.status) continue;
      hits.push(hit);
    }
  }
  hits.sort((a, b) =>
    a.model !== b.model
      ? a.model < b.model
        ? -1
        : 1
      : a.checkId !== b.checkId
        ? a.checkId < b.checkId
          ? -1
          : 1
        : a.objectId < b.objectId
          ? -1
          : 1,
  );
  return { filters, checks: hits, counts, total: hits.length };
}

function hitFromObject(obj: KnowledgeObject): ModelCheckHit | null {
  // body line convention written by objectInputFromContent (contract doc)
  const field = (name: string): string | null => {
    const m = obj.body.match(new RegExp(`^${name}: (.*)$`, 'm'));
    return m ? m[1] : null;
  };
  const tool = field('tool');
  const model = field('model');
  const status = field('status');
  const sourceFormat = field('source-format');
  if (!tool || !model || !status || !sourceFormat) return null;
  const detail = obj.body.split('\n\n')[1] ?? '';
  return {
    objectId: obj.id,
    tool,
    model,
    checkId: obj.title.replace(/^[^:]+ :: /, ''),
    status,
    sourceFormat,
    modelFile: field('model-file'),
    detail,
    anchors: obj.anchors.map((a) => a.ref),
  };
}
