// src/claims.ts — WI10/WI11 claim model, locate-before-write gate and two-tier lint
// (design §4). Claims are authored/generated propositions that may be written ONLY after
// their verbatim quotes are located in the canonical `conversion/full.md` page section via
// the WI9 resolver and the shared exact -> normalized -> fuzzy + number-guard matcher.
// Fuzzy-only matches and summary-sourced claims become workitems, never stored facts.

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { matchEvidence, resolveEvidenceUri, type EvidenceResolution } from './evidence.ts';
import type { MatchMode } from './deepsearch/verify.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

export const CLAIM_STATUSES = ['proposed', 'confirmed', 'conflict', 'stale', 'retracted'] as const;
export const CLAIM_LABELS = ['EXTRACTED', 'INFERRED', 'AMBIGUOUS'] as const;

export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export type ClaimLabel = (typeof CLAIM_LABELS)[number];

/** label -> confidence score; derived from the label, never trusted from YAML. */
export const LABEL_SCORES: Record<ClaimLabel, number> = {
  EXTRACTED: 1.0,
  INFERRED: 0.5,
  AMBIGUOUS: 0.2,
};

export interface ClaimEvidence {
  /** analyzed://<target>/pdf-page-<N>#chars=<a>-<b> (WI9) */
  uri: string;
  /** verbatim span from the canonical page body */
  quote: string;
  /** optional full 64-hex sha256 of the whole page body */
  textHash?: string;
}

export interface ClaimRecord {
  id: string;
  claimKey: string;
  statement: string;
  evidence: ClaimEvidence[];
  status: ClaimStatus;
  label: ClaimLabel;
  labelScore: number;
  source: string;
  compileKey: string;
}

export const WORKITEM_KINDS = [
  'unknown-status',
  'unknown-label',
  'missing-evidence',
  'summary-source',
  'unresolved-uri',
  'non-verbatim-quote',
  'numeric-guard',
  'fuzzy-only-match',
  'conflicting-evidence',
  'ambiguous-statement',
  'inferred-normative',
] as const;

export type WorkitemKind = (typeof WORKITEM_KINDS)[number];

export interface ClaimWorkitem {
  key: string;
  kind: WorkitemKind;
  detail: string;
}

export interface LocateMatch {
  uri: string;
  mode: MatchMode;
  ratio: number;
  text: string;
}

export type LocateVerdict =
  | { decision: 'confirmed'; kind: 'ok'; detail: string; matches: LocateMatch[] }
  | { decision: 'workitem'; kind: WorkitemKind; detail: string; matches: LocateMatch[] };

/** Summary artifacts are never evidence, even when their quote happens to be verbatim.
 *  Covers doc-root `summary.md`, `*-summary*`, a sidecar `summary` field, and
 *  `state.yaml`'s `summary-md` key. */
export function isSummarySource(source: string): boolean {
  return /(^|[^A-Za-z])summary([^A-Za-z]|$)/i.test(String(source ?? ''));
}

/** Numeric tokens in `quote` that are absent from `text` with digit boundaries. */
export function missingNumbers(quote: string, text: string): string[] {
  const numbers = String(quote ?? '').match(/\d+(?:\.\d+)?/g) ?? [];
  return numbers.filter((n) => !new RegExp(`(?<![\\d.])${n}(?![\\d])`).test(String(text ?? '')));
}

function requiredString(value: unknown, field: string, claim: string): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw new Error(`claim ${claim}: ${field} must be a non-empty string`);
  return s;
}

/**
 * Load and structurally validate `<workdir>/claims.yaml`. A missing file is an empty
 * library (no claims). Duplicate claimKey/id is a fail-fast registry-style error: two
 * records competing for one stable key would make lint and chunk output nondeterministic.
 */
export function loadClaims(workdir: string): ClaimRecord[] {
  const file = path.join(workdir, 'claims.yaml');
  if (!existsSync(file)) return [];
  let doc: any;
  try {
    doc = yaml.load(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read claims file ${file}: ${(e as Error).message}`);
  }
  const entries: unknown[] = Array.isArray(doc)
    ? doc
    : doc && typeof doc === 'object' && Array.isArray(doc.claims)
      ? doc.claims
      : [];
  if (!entries.length && doc != null && !Array.isArray(doc) && doc.claims === undefined)
    throw new Error(`claims file ${file} must define a claims array`);
  const keys = new Set<string>();
  const ids = new Set<string>();
  return entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error(`claims file ${file}: entry ${index} must be a mapping`);
    const src = entry as Record<string, any>;
    const where = `entry ${index}`;
    const id = requiredString(src.id, 'id', where);
    const claimKey = requiredString(src.claimKey, 'claimKey', where);
    if (keys.has(claimKey)) throw new Error(`duplicate claim key: ${claimKey}`);
    keys.add(claimKey);
    if (ids.has(id)) throw new Error(`duplicate claim id: ${id}`);
    ids.add(id);
    const rawEvidence = Array.isArray(src.evidence) ? src.evidence : [];
    const evidence: ClaimEvidence[] = rawEvidence.map((item: unknown, i: number) => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw new Error(`claim ${claimKey}: evidence[${i}] must be a mapping`);
      const e = item as Record<string, any>;
      const out: ClaimEvidence = {
        uri: typeof e.uri === 'string' ? e.uri : '',
        quote: typeof e.quote === 'string' ? e.quote : '',
      };
      if (typeof e.textHash === 'string' && e.textHash) out.textHash = e.textHash;
      return out;
    });
    const label = String(src.label ?? '');
    const labelScore = LABEL_SCORES[label as ClaimLabel] ?? 0;
    if (src.labelScore !== undefined && Number(src.labelScore) !== labelScore)
      throw new Error(`claim ${claimKey}: labelScore must match label ${label || '(unknown)'}`);
    return {
      id,
      claimKey,
      statement: requiredString(src.statement, 'statement', claimKey),
      evidence,
      // Unknown values survive the loader so lint can report them in the mechanical tier.
      status: String(src.status ?? '') as ClaimStatus,
      label: label as ClaimLabel,
      labelScore,
      source: requiredString(src.source, 'source', claimKey),
      compileKey: requiredString(src.compileKey, 'compileKey', claimKey),
    };
  });
}

/**
 * The locate-before-write gate. EVERY evidence item must resolve (WI9 confines the target
 * to `corpusRoot` and reads `conversion/full.md`) and match at `exact` or `normalized`.
 * A fuzzy-only match, a number-guard failure, an unresolved URI, or a summary `source`
 * produces a workitem verdict — the caller never promotes it to a stored claim.
 */
export function locateBeforeWrite(claim: ClaimRecord, corpusRoot: string): LocateVerdict {
  if (isSummarySource(claim.source))
    return {
      decision: 'workitem',
      kind: 'summary-source',
      detail: `summary-sourced claim is never evidence: ${claim.source}`,
      matches: [],
    };
  if (!claim.evidence || claim.evidence.length === 0)
    return {
      decision: 'workitem',
      kind: 'missing-evidence',
      detail: `claim ${claim.claimKey} has no evidence`,
      matches: [],
    };

  const matches: LocateMatch[] = [];
  for (const item of claim.evidence) {
    const resolved: EvidenceResolution = resolveEvidenceUri(item.uri, corpusRoot, {
      textHash: item.textHash,
    });
    if (resolved.status !== 'resolved')
      return {
        decision: 'workitem',
        kind: 'unresolved-uri',
        detail: `${item.uri}: ${resolved.reason}`,
        matches,
      };
    const { mode, ratio } = matchEvidence(item.quote, resolved.text);
    if (mode !== 'exact' && mode !== 'normalized') {
      const missing = missingNumbers(item.quote, resolved.text);
      const kind: WorkitemKind =
        mode === 'fuzzy'
          ? 'fuzzy-only-match'
          : missing.length
            ? 'numeric-guard'
            : 'non-verbatim-quote';
      const detail =
        kind === 'fuzzy-only-match'
          ? `${item.uri}: fuzzy-only match (${mode}, ratio=${ratio.toFixed(3)})`
          : kind === 'numeric-guard'
            ? `${item.uri}: number guard failed for ${missing.join(', ')}`
            : `${item.uri}: quote is not verbatim (${mode}, ratio=${ratio.toFixed(3)})`;
      return { decision: 'workitem', kind, detail, matches };
    }
    matches.push({ uri: item.uri, mode, ratio, text: resolved.text });
  }
  return { decision: 'confirmed', kind: 'ok', detail: 'all evidence located verbatim', matches };
}

const AMBIGUOUS_STATEMENT =
  /\b(?:may|might|maybe|possibly|probably|unclear|ambiguous|appears? to|seems? to)\b/i;
const NORMATIVE_STATEMENT =
  /\b(?:must|shall|required|prohibited|compliance|policy|regulation|should)\b/i;

function numericSequence(text: string): string {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).join('|');
}

/**
 * Deterministic two-tier lint. Mechanical tier blocks (no accepted claim may violate the
 * locate-before-write gate); judgment tier records non-blocking workitems while keeping
 * the claim accepted. Order is stable: input claim order, mechanical then judgment, and
 * no rejected claim is ever silently dropped.
 */
export function lintClaims(
  claims: readonly ClaimRecord[],
  corpusRoot: string,
): { accepted: ClaimRecord[]; workitems: ClaimWorkitem[] } {
  const accepted: ClaimRecord[] = [];
  const workitems: ClaimWorkitem[] = [];
  for (const claim of claims) {
    const key = claim.claimKey || claim.id;
    let mechanicallyBlocked = false;
    if (!(CLAIM_STATUSES as readonly string[]).includes(String(claim.status))) {
      workitems.push({
        key,
        kind: 'unknown-status',
        detail: `unknown status: ${String(claim.status)}`,
      });
      mechanicallyBlocked = true;
    }
    if (!(CLAIM_LABELS as readonly string[]).includes(String(claim.label))) {
      workitems.push({
        key,
        kind: 'unknown-label',
        detail: `unknown label: ${String(claim.label)}`,
      });
      mechanicallyBlocked = true;
    }

    const located = locateBeforeWrite(claim, corpusRoot);
    if (located.decision !== 'confirmed') {
      workitems.push({ key, kind: located.kind, detail: located.detail });
      continue;
    }
    if (mechanicallyBlocked) continue;
    accepted.push(claim);

    // Judgment tier: heuristic workitems, never a reason to drop an otherwise located claim.
    const sequences = new Set(located.matches.map((m) => numericSequence(m.text)).filter(Boolean));
    if (sequences.size > 1)
      workitems.push({
        key,
        kind: 'conflicting-evidence',
        detail: `evidence carries differing numbers: ${[...sequences].join(' / ')}`,
      });
    if (AMBIGUOUS_STATEMENT.test(claim.statement))
      workitems.push({
        key,
        kind: 'ambiguous-statement',
        detail: 'statement uses hedging language',
      });
    if (claim.label === 'INFERRED' && NORMATIVE_STATEMENT.test(claim.statement))
      workitems.push({
        key,
        kind: 'inferred-normative',
        detail: 'INFERRED label used for a normative fact',
      });
  }
  return { accepted, workitems };
}
