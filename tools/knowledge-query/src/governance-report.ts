// src/governance-report.ts — WI9 governance reports as first-class knowledge objects
// (contract: docs/design/nop-platform-knowledge-governance-design.md §4 治理报告 + §7
// risk 4; module pattern: WI11 sibling src/governance-feed.ts — this file deliberately
// does NOT modify src/governance.ts, src/governance-cli.ts, src/governance-feed.ts,
// src/traceability.ts (frozen WI7 API, consumed only) or any HTTP/MCP/openapi surface).
//
// Coverage/gap reports are ordinary KnowledgeObjects of type=governance-state: stored
// through the WI1 write path, referencable through the existing object index, and
// supersedeable through the existing `supersedes` typed-link kind. Design §4 makes two
// rules mechanical here:
//
// 1. Honest envelope — every report body carries a `gaps` array (possibly empty; an
//    empty array is the honest answer for a fully-covered store, never omitted) and is
//    forbidden from "complete coverage"-style conclusion phrasing. The rule is enforced
//    by `validateReportEnvelope`, a PURE publish gate that runs BEFORE `store.put()`:
//    a gate rejection mints NOTHING.
// 2. Fingerprint timepoint (design §7 risk 4) — the graph fingerprint value is pinned
//    into provenance at generation time so consumers see its timepoint. Decision
//    (plan Phase 1, option (a)): `provenance.contentHash` = sha256 of the report body
//    INCLUDING the pinned fingerprint value (so identity changes if the value ever
//    changes), and the value itself is recorded truthfully in the body's `evidence`
//    block. The pin timepoint is `provenance.capturedAt`, which is excluded from
//    canonical identity — keeping the body timestamp-free so identical inputs re-derive
//    the identical content-addressed object id and dedupe (`created=false`, the WI11
//    idempotence pattern). Rejected alternative (option (b)): extending the frozen WI1
//    `ObjectProvenance` shape with a fingerprint field — rejected because it touches the
//    WI1 schema for a value already truthfully `'absent'`. Residual risk: the pinned
//    value is the three-state string, not a concrete graph hex, while the fingerprint
//    source is absent; a live WI10 seam must widen this block additively when it lands.
//
// Gate rule decisions (plan Phase 1 Decision item), recorded for the owner doc:
//
// - (a) shape rule: `gaps` MUST exist and MUST be an array.
// - (b) forbidden-conclusion tokens — case-insensitive whole-claim phrase matches of
//       FORBIDDEN_CONCLUSION_PHRASES — applied SENTENCE-SCOPED to the report's declared
//       conclusion surfaces only: the `summary` string (and any `conclusion` string).
//       Rationale: the rule targets summary/conclusion claims, not facts; per-gap
//       `reason` strings (e.g. the truthful ABSENT_RESOLVER_REASON) are exempt BY
//       CONSTRUCTION because the gate never reads them — a bare word like "complete"
//       inside a gap reason cannot trip the gate. Token-based matching cannot catch
//       novel phrasings; the list is extensible and the test suite pins it.
// - (c) cross-check: `coverage.withGaps === 0` with `requirements.length > 0` requires
//       an empty `gaps` array, else the envelope is inconsistent and rejected.
// Rationale for a mechanical pre-put gate: design §4 makes envelope validation a
// publish gate. Rejected alternative: prompt-time honesty conventions only —
// unverifiable. A failing gate means nothing is minted (honest failure, never a silent
// skip).
//
// Supersede chaining: when a new report id is minted for a scope that already has a
// stored report (matched by producer + deterministic title, latest `capturedAt`), the
// new object receives a `supersedes` typed link to the previous report id through the
// WI3 `addLink` write path — the old report stays stored and back-linked (design §4:
// 可被 supersede).
//
// CLI: `node src/governance-report.ts generate [--db <path>] [--blob-root <dir>]
// [--scope <s>] [--repo-root <dir>] [--help]` — JSON envelope on stdout; exit 0 on mint
// or dedupe, 1 on usage error, 2 on a gate rejection or derivation error. Unlike the
// WI11 feed there is NO merge window: report generation is derived-state recomputation,
// and content addressing already makes repeated invocations dedupe.

import path from 'node:path';
import { ConfigError } from './config.ts';
import { isEntrypoint, parseArgs, runMain } from './cli.ts';
import { sha256Hex } from './blobs.ts';
import type { GraphFingerprintState } from './code-anchor.ts';
import type { ObjectProvenance, PutObjectResult } from './knowledge-objects.ts';
import { openKnowledgeStore, type KnowledgeStore } from './knowledge-store.ts';
import {
  TRACEABILITY_GAP_KINDS,
  resolveRequirementVersion,
  traceabilityChain,
  type TraceabilityGap,
  type TraceabilityGapKind,
} from './traceability.ts';
import { defaultRepoRoot } from './producers.ts';

export const REPORT_PRODUCER = 'wi9-governance-report';

/** Default report scope (one scope = one deterministic report title / supersede chain). */
export const DEFAULT_REPORT_SCOPE = 'traceability';

/**
 * Whole-claim conclusion phrases the publish gate rejects (rule (b)). Extensible; the
 * test suite pins this list. Matched case-insensitively, whitespace-collapsed, against
 * sentence-split text of the report's `summary`/`conclusion` fields only.
 */
export const FORBIDDEN_CONCLUSION_PHRASES: readonly string[] = [
  'complete coverage',
  'full coverage',
  'no gaps',
  'no missing',
  'proven complete',
  'coverage is complete',
];

// ---- report shape ---------------------------------------------------------------

export interface GovernanceReportRequirementRow {
  requirementId: string;
  /** present exactly when the row represents a keyed group's accepted vertex (T1) */
  requirementKey?: string;
  versionState: string;
  coverage: { implemented: boolean; verified: boolean };
  gapCount: number;
  fingerprintState: GraphFingerprintState;
  /** T3 (requirements-traceability design §5.3(5)): derived by this WI from the stored
   *  confirmation-v1 objects */
  reviewState: string;
  /** equals `confirmation.state` of the row's requirement (T3 §5.3(5)) */
  confirmationState: string;
}

export interface GovernanceReportKeyConflict {
  logicalKey: string;
  candidateIds: string[];
  reason: 'multiple-accepted-vertices' | 'supersedes-cycle';
}

export interface GovernanceReportUnresolvedKey {
  logicalKey: string;
  state: 'no-accepted-version';
  objectIds: string[];
}

export interface GovernanceReportGap extends TraceabilityGap {
  /** the requirement whose chain produced this gap */
  requirementId: string;
}

export interface GovernanceReport {
  scope: string;
  generatedFrom: { requirementCount: number; kinds: readonly TraceabilityGapKind[] };
  coverage: { requirements: number; implemented: number; verified: number; withGaps: number };
  requirements: GovernanceReportRequirementRow[];
  /** ALWAYS present — an empty array is an honest answer, never omitted (design §4) */
  gaps: GovernanceReportGap[];
  /** T1: ambiguous logical keys — never resolved by a capture-time tiebreak */
  conflicts: GovernanceReportKeyConflict[];
  /** T1: keys with stored versions but no accepted one */
  unresolvedKeys: GovernanceReportUnresolvedKey[];
  fingerprintState: GraphFingerprintState;
  summary: string;
  /** design §7 risk 4: the pinned graph fingerprint VALUE, truthfully recorded */
  evidence: { graphFingerprint: GraphFingerprintState };
}

const FINGERPRINT_RANK: Record<GraphFingerprintState, number> = { absent: 1, matched: 2, stale: 3 };

function reportTitle(scope: string): string {
  return `governance-state: traceability-report ${scope}`;
}

// ---- pure derivation ------------------------------------------------------------

/**
 * Run the frozen WI8 traceability derivation over every stored requirement object and
 * assemble the report payload. No gate, no store writes — the pure core the gate and
 * the mint path consume. An empty store yields the honest empty report.
 */
export async function buildTraceabilityReport(
  store: KnowledgeStore,
  opts: { scope?: string } = {},
): Promise<GovernanceReport> {
  const scope = opts.scope ?? DEFAULT_REPORT_SCOPE;
  const rows: GovernanceReportRequirementRow[] = [];
  const gaps: GovernanceReportGap[] = [];
  const conflicts: GovernanceReportKeyConflict[] = [];
  const unresolvedKeys: GovernanceReportUnresolvedKey[] = [];
  let implemented = 0;
  let verified = 0;
  let withGaps = 0;
  let fingerprintState: GraphFingerprintState = 'absent';
  // T1 rowset (requirements-traceability design §2.2(6)): the same aggregation the
  // traceabilityGaps report uses — keyed groups contribute only their uniquely resolved
  // accepted vertex; conflict groups and no-accepted-version keys land in the dedicated
  // channels and are NOT tiebroken into coverage; key-less requirements keep one row
  // each. Coverage and the summary count ROWS only.
  const all = store.list({ type: 'requirement' });
  const keyed = new Map<string, typeof all>();
  const unkeyed: typeof all = [];
  for (const obj of all) {
    if (obj.logicalKey) {
      const group = keyed.get(obj.logicalKey) ?? [];
      group.push(obj);
      keyed.set(obj.logicalKey, group);
    } else unkeyed.push(obj);
  }
  const rowFor = async (
    obj: (typeof all)[number],
    requirementKey?: string,
  ): Promise<void> => {
    const chain = await traceabilityChain(store, obj.id);
    rows.push({
      requirementId: obj.id,
      ...(requirementKey !== undefined ? { requirementKey } : {}),
      versionState: chain.versionState,
      coverage: chain.coverage,
      gapCount: chain.gaps.length,
      fingerprintState: chain.fingerprintState,
      reviewState: chain.reviewState,
      confirmationState: chain.confirmation.state,
    });
    for (const gap of chain.gaps) gaps.push({ ...gap, requirementId: obj.id });
    if (chain.coverage.implemented) implemented += 1;
    if (chain.coverage.verified) verified += 1;
    if (chain.gaps.length > 0) withGaps += 1;
    if (FINGERPRINT_RANK[chain.fingerprintState] > FINGERPRINT_RANK[fingerprintState])
      fingerprintState = chain.fingerprintState;
  };
  for (const [logicalKey, group] of [...keyed.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const resolution = resolveRequirementVersion(store, logicalKey);
    if (resolution.state === 'resolved') {
      const vertex = group.find((o) => o.id === resolution.requirementId)!;
      await rowFor(vertex, logicalKey);
    } else if (resolution.state === 'logical-key-conflict') {
      conflicts.push({
        logicalKey,
        candidateIds: resolution.candidates!,
        reason: resolution.reason!,
      });
    } else if (resolution.state === 'no-accepted-version') {
      unresolvedKeys.push({
        logicalKey,
        state: 'no-accepted-version',
        objectIds: group.map((o) => o.id).sort(),
      });
    }
  }
  for (const obj of unkeyed) await rowFor(obj);
  rows.sort((a, b) => (a.requirementId < b.requirementId ? -1 : 1));
  const summary =
    `Traceability report for scope '${scope}' derived from ${rows.length} rowset rows ` +
    `(${all.length} stored requirement objects; ${conflicts.length} ambiguous keys and ` +
    `${unresolvedKeys.length} keys without an accepted version are reported separately, ` +
    `never tiebroken): ${implemented} implemented, ${verified} verified, ${withGaps} ` +
    `carrying open gap items. The gaps array lists all ${gaps.length} open gap items ` +
    `(an empty list means the store currently exposes none, not that none can ever ` +
    `appear). Graph fingerprint state pinned at generation time: ${fingerprintState}.`;
  return {
    scope,
    generatedFrom: { requirementCount: rows.length, kinds: [...TRACEABILITY_GAP_KINDS] },
    coverage: { requirements: rows.length, implemented, verified, withGaps },
    requirements: rows,
    gaps,
    conflicts,
    unresolvedKeys,
    fingerprintState,
    summary,
    evidence: { graphFingerprint: fingerprintState },
  };
}

// ---- pure publish gate ----------------------------------------------------------

export type ReportEnvelopeVerdict = { ok: true } | { ok: false; violations: string[] };

function conclusionSurfaces(report: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const field of ['summary', 'conclusion']) {
    const value = report[field];
    if (typeof value === 'string') out.push(value);
  }
  return out;
}

function sentencesOf(text: string): string[] {
  return text
    .split(/[.!?;\n]+/)
    .map((s) => s.toLowerCase().replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0);
}

/**
 * The evidence-citation publish gate (design §4): a PURE function — no store, no I/O,
 * same input → same verdict. Rules (a)-(c) as recorded in the module header. A gate
 * rejection must prevent `store.put()` — nothing is minted.
 */
export function validateReportEnvelope(report: unknown): ReportEnvelopeVerdict {
  const violations: string[] = [];
  if (report === null || typeof report !== 'object' || Array.isArray(report)) {
    return { ok: false, violations: ['report envelope is not an object'] };
  }
  const r = report as Record<string, unknown>;
  // (a) gaps field: always present, always an array
  if (!('gaps' in r)) violations.push("rule (a): report must carry a 'gaps' field (missing)");
  else if (!Array.isArray(r.gaps)) violations.push("rule (a): 'gaps' must be an array");
  // (b) forbidden-conclusion phrasing, sentence-scoped to summary/conclusion surfaces
  const phrases = FORBIDDEN_CONCLUSION_PHRASES.map((p) => p.toLowerCase());
  for (const surface of conclusionSurfaces(r)) {
    for (const sentence of sentencesOf(surface)) {
      for (const phrase of phrases) {
        if (sentence.includes(phrase))
          violations.push(
            `rule (b): forbidden conclusion phrasing '${phrase}' in a summary/conclusion sentence: "${sentence}"`,
          );
      }
    }
  }
  // (c) withGaps=0 over a non-empty store requires an empty gaps array
  const coverage = r.coverage;
  const withGaps =
    coverage !== null && typeof coverage === 'object'
      ? (coverage as Record<string, unknown>).withGaps
      : undefined;
  if (
    withGaps === 0 &&
    Array.isArray(r.requirements) &&
    r.requirements.length > 0 &&
    Array.isArray(r.gaps) &&
    r.gaps.length > 0
  ) {
    violations.push(
      'rule (c): inconsistent envelope — coverage.withGaps is 0 over a non-empty requirement set but the gaps array is not empty',
    );
  }
  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

// ---- mint path (gate FIRST, then put) ---------------------------------------------

export interface GenerateReportOptions {
  scope?: string;
  /** shared batch timestamp (tests); default now — excluded from canonical identity */
  capturedAt?: string;
  /** test seam: substitute a (doctored) report payload to exercise the CLI gate path */
  report?: GovernanceReport;
}

export type GateStatus = 'pass' | 'rejected' | 'error';

export interface GovernanceReportResult {
  objectId: string | null;
  created: boolean;
  deduped: boolean;
  gate: GateStatus;
  /** present when gate !== 'pass' */
  violations?: string[];
  /** present when gate !== 'pass' */
  message?: string;
  /** id of the previous same-scope report, when a supersedes link was attached */
  supersedes?: string;
}

/**
 * Full pipeline: derive → validate (pure gate) → `store.put()`. A gate rejection mints
 * NOTHING and returns the violations. On success the report is stored as a
 * `type=governance-state` object with the pinned fingerprint hashed into
 * `provenance.contentHash` (design §7 risk 4, option (a)); when a previous same-scope
 * report exists and a NEW id was minted, a `supersedes` link chains to it.
 */
export async function generateGovernanceReport(
  store: KnowledgeStore,
  opts: GenerateReportOptions = {},
): Promise<GovernanceReportResult> {
  const scope = opts.scope ?? DEFAULT_REPORT_SCOPE;
  const capturedAt = opts.capturedAt ?? new Date().toISOString();
  let verdict: ReportEnvelopeVerdict;
  let body: string;
  try {
    const report = opts.report ?? (await buildTraceabilityReport(store, { scope }));
    verdict = validateReportEnvelope(report);
    body = JSON.stringify(report, null, 2);
  } catch (error) {
    return {
      objectId: null,
      created: false,
      deduped: false,
      gate: 'error',
      message: `derivation failed: ${String(error instanceof Error ? error.message : error)}`,
    };
  }
  if (!verdict.ok) {
    return {
      objectId: null,
      created: false,
      deduped: false,
      gate: 'rejected',
      violations: verdict.violations,
    };
  }
  const title = reportTitle(scope);
  const provenance: ObjectProvenance = {
    // derived-inputs descriptor; the pinned fingerprint value is hashed into contentHash
    sourcePath: `derived://traceability-report/${scope}`,
    contentHash: sha256Hex(body),
    capturedAt,
    producer: REPORT_PRODUCER,
  };
  let put: PutObjectResult;
  try {
    put = store.put({
      type: 'governance-state',
      title,
      status: 'draft',
      provenance,
      body,
    });
  } catch (error) {
    return {
      objectId: null,
      created: false,
      deduped: false,
      gate: 'error',
      message: `store write failed: ${String(error instanceof Error ? error.message : error)}`,
    };
  }
  let supersedes: string | undefined;
  if (put.created) {
    // latest same-scope prior report (producer + title match, newest capturedAt wins)
    const priors = store
      .list({ type: 'governance-state' })
      .filter(
        (o) =>
          o.id !== put.object.id && o.provenance.producer === REPORT_PRODUCER && o.title === title,
      )
      .sort((a, b) => a.provenance.capturedAt.localeCompare(b.provenance.capturedAt));
    const previous = priors.at(-1);
    if (previous) {
      store.addLink(put.object.id, { type: 'supersedes', to: previous.id });
      supersedes = previous.id;
    }
  }
  return {
    objectId: put.object.id,
    created: put.created,
    deduped: !put.created,
    gate: 'pass',
    ...(supersedes !== undefined ? { supersedes } : {}),
  };
}

// ---- CLI ------------------------------------------------------------------------

const USAGE = `Usage: node src/governance-report.ts generate [options]

Derive the coverage/gap report over the stored knowledge-object store (the frozen WI8
traceabilityChain derivation), pass the evidence-citation publish gate, and store the
report as a governance-state knowledge object. Identical inputs re-derive the identical
content-addressed id and dedupe (created=false) — unlike the WI11 feed there is NO merge
window: this is derived-state recomputation, content addressing already idempotent.

  --scope <s>        report scope (default: traceability)
  --db <path>        knowledge-object SQLite file (default: index-data/knowledge-objects.sqlite)
  --blob-root <dir>  blob store root (default: <db dir>/blobs)
  --repo-root <dir>  repo root (tooling/test override)
  --help             print this usage

Exit codes: 0 report minted or deduped; 1 usage error; 2 gate rejection (violations
printed, NOTHING minted) or derivation error.`;

export async function main(
  argv: string[],
  deps: { store?: KnowledgeStore; report?: GovernanceReport } = {},
): Promise<number> {
  const args = parseArgs(argv);
  if (args.help) {
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: governance-feed.ts)
    console.log(USAGE);
    return 0;
  }
  if (args._[0] !== 'generate') throw new ConfigError(USAGE);
  const scope =
    typeof args.scope === 'string' && args.scope !== '' ? args.scope : DEFAULT_REPORT_SCOPE;
  const dbPath = typeof args.db === 'string' ? args.db : undefined;
  const db =
    dbPath ??
    path.join(
      defaultRepoRoot(),
      'tools',
      'knowledge-query',
      'index-data',
      'knowledge-objects.sqlite',
    );
  const blobRoot =
    typeof args['blob-root'] === 'string'
      ? args['blob-root']
      : path.join(path.dirname(db), 'blobs');
  const owned = !deps.store;
  const store = deps.store ?? openKnowledgeStore(db, blobRoot);
  try {
    const result = await generateGovernanceReport(store, { scope, report: deps.report });
    const envelope =
      result.gate === 'pass'
        ? {
            objectId: result.objectId,
            created: result.created,
            deduped: result.deduped,
            gate: result.gate,
            ...(result.supersedes !== undefined ? { supersedes: result.supersedes } : {}),
          }
        : {
            objectId: result.objectId,
            created: false,
            deduped: false,
            gate: result.gate,
            ...(result.violations !== undefined ? { violations: result.violations } : {}),
            ...(result.message !== undefined ? { message: result.message } : {}),
          };
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: governance-feed.ts)
    console.log(JSON.stringify(envelope, null, 2));
    return result.gate === 'pass' ? 0 : 2;
  } finally {
    if (owned) store.close();
  }
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)));
}
