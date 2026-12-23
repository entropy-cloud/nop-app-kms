// src/core/image-quality.mjs — the final image quality gate: one audit over the
// written workdir, the quality report and the shared review queue.
//
// The audit proves two invariants over the durable outputs:
//   1. every image reference in conversion/full.md resolves through resolveRef;
//   2. every registry asset carries a classification and a closed-set action.
//
// Strictness is asymmetric on purpose: a dangling reference (or a stale
// `stats.dangling`) is a stage failure, while an undispositioned asset or any
// other registry problem is only queued for review. `ok` is therefore the
// stage-failure signal, not an overall-quality verdict: a report can be ok with a
// non-empty problems list.
//
// The written artifacts are `images/quality-report.yaml` (no timestamp, no
// absolute path) and the existing `workitems/S4-image-review.yaml`: the quality
// findings merge into the triage queue, they never replace it. Both writes are
// atomic (tmp + rename) and deterministic.

import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  ASSET_ACTIONS,
  dispositionOf,
  resolveRef,
  scanAssetRefs,
  validateRegistry,
} from './asset-registry.mjs';
import { TRIAGE_WORKITEM_GENERATOR, TRIAGE_WORKITEM_ID } from './image-triage.mjs';
import { readYamlFile } from '../config.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

/** Schema version of the written quality report. */
export const QUALITY_REPORT_VERSION = 1;

/** Workdir-relative report path. */
export const QUALITY_REPORT_FILE = 'images/quality-report.yaml';

/** The one aggregate review queue, shared with the triage items. */
export const QUALITY_QUEUE_FILE = `workitems/${TRIAGE_WORKITEM_ID}.yaml`;

/** Quality reasons added to the shared TRIAGE_REASONS set. */
export const QUALITY_REASONS = Object.freeze([
  'dangling-ref',
  'dangling-mismatch',
  'undispositioned',
  'registry-problem',
  'unsupported-ref',
]);

const compareText = (left, right) => (left === right ? 0 : left < right ? -1 : 1);

function compareQueueEntries(left, right) {
  // The pinned queue order; every value is normalized with `?? null` first.
  for (const key of ['assetId', 'kind', 'reason', 'detail']) {
    const order = compareText(String(left?.[key] ?? ''), String(right?.[key] ?? ''));
    if (order !== 0) return order;
  }
  return 0;
}

/** Sort queue entries by (assetId, kind, reason, detail) without mutating the input. */
export function sortQueueEntries(entries) {
  return [...(entries ?? [])].sort(compareQueueEntries);
}

function qualityEntry({ reason, assetId = null, file = null, detail = null } = {}) {
  if (!QUALITY_REASONS.includes(reason)) throw new Error(`unknown quality reason ${reason}`);
  return { kind: 'pipeline', assetId: assetId ?? null, file: file ?? null, reason, detail: detail ?? null };
}

/** Union identity of one queue entry: the exact tuple, normalized with `?? null`. */
function queueKey(entry) {
  return ['kind', 'assetId', 'file', 'reason', 'detail']
    .map((key) => String(entry?.[key] ?? ''))
    .join('\u0000');
}

async function writeYamlAtomic(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, yaml.dump(data, { lineWidth: -1, noRefs: true }), 'utf8');
  await rename(tmp, file);
}

/**
 * Audit one workdir.
 *
 * `registry` wins when given; the on-disk `images/image-registry.yaml` is read
 * only when it is omitted. Only `conversion/full.md` is scanned (never the split
 * chapters) with the registry ref grammar. A missing `conversion/full.md` is an
 * empty document: the audit reports document findings, it does not police the
 * workdir layout.
 *
 * Returns `{ok, refs, assets, metrics, report}` where the four top-level values
 * are the same objects embedded in `report` (the report is authoritative). It
 * never throws for a document-level finding.
 *
 * `ok` is false only for a dangling ref or a `refs.dangling` /
 * `registry.stats.dangling` mismatch (the persisted count is the compared value).
 */
export async function auditImages({ workdir, registry } = {}) {
  if (typeof workdir !== 'string' || workdir === '') {
    throw new TypeError('auditImages needs a workdir');
  }
  const root = path.resolve(workdir);
  const resolved = registry ?? await readYamlFile(path.join(root, 'images', 'image-registry.yaml'));

  let fullMd = '';
  try {
    fullMd = await readFile(path.join(root, 'conversion', 'full.md'), 'utf8');
  } catch {
    fullMd = '';
  }

  const scanned = scanAssetRefs(fullMd);
  const refEntries = [...scanned.refs.entries()]
    .map(([ref, count]) => {
      const entry = resolveRef(ref, resolved);
      return { ref, count, resolved: entry !== null, assetId: entry?.assetId ?? null };
    })
    .sort((left, right) => compareText(left.ref, right.ref));
  const danglingRefs = refEntries.filter((entry) => !entry.resolved).length;
  const persistedDangling = Number.isInteger(resolved?.stats?.dangling) ? resolved.stats.dangling : 0;
  const mismatch = persistedDangling === danglingRefs ? null : { refs: danglingRefs, stats: persistedDangling };
  const unsupported = [...scanned.unsupported].sort();
  const refs = {
    total: refEntries.length,
    resolved: refEntries.length - danglingRefs,
    dangling: danglingRefs,
    mismatch,
    unsupported,
    entries: refEntries,
  };

  const assetEntries = (Array.isArray(resolved?.images) ? resolved.images : [])
    .map((entry) => ({
      assetId: entry?.assetId ?? null,
      file: entry?.file ?? null,
      classification: entry?.classification ?? null,
      action: entry?.action ?? null,
      dispositioned: Boolean(entry?.classification) && ASSET_ACTIONS.includes(entry?.action),
    }))
    .sort((left, right) => compareText(String(left.assetId ?? ''), String(right.assetId ?? '')));
  const assets = {
    total: assetEntries.length,
    dispositioned: assetEntries.filter((entry) => entry.dispositioned).length,
    undispositioned: assetEntries.filter((entry) => !entry.dispositioned).length,
    entries: assetEntries,
  };

  const metrics = dispositionOf(resolved);
  const { problems: registryProblems } = await validateRegistry(resolved, { workdir: root, fullMd });
  const problems = registryProblems
    .map((problem) => ({ id: problem.id ?? null, code: problem.code, detail: problem.detail ?? null }))
    .sort((left, right) => compareText(left.code, right.code) || compareText(String(left.detail ?? ''), String(right.detail ?? '')));

  const ok = danglingRefs === 0 && mismatch === null;
  const report = {
    version: QUALITY_REPORT_VERSION,
    'source-format': resolved?.['source-format'] ?? null,
    refs,
    assets,
    problems,
    problemCount: problems.length,
    metrics,
    ok,
  };
  return { ok, refs, assets, metrics, report };
}

/**
 * The queue entries one audit implies, as pipeline items of the shared queue:
 * every dangling ref, the dangling-count mismatch, every undispositioned asset
 * and every registry problem (its problem id is the detail, its location the
 * file). A clean audit yields [].
 */
export function qualityQueueEntries(audit) {
  const entries = [];
  for (const ref of audit?.refs?.entries ?? []) {
    if (ref.resolved) continue;
    entries.push(qualityEntry({ reason: 'dangling-ref', file: ref.ref }));
  }
  if (audit?.refs?.mismatch) {
    const { refs, stats } = audit.refs.mismatch;
    entries.push(qualityEntry({ reason: 'dangling-mismatch', detail: `refs=${refs} stats=${stats}` }));
  }
  for (const form of audit?.refs?.unsupported ?? []) {
    entries.push(qualityEntry({ reason: 'unsupported-ref', file: form }));
  }
  for (const asset of audit?.assets?.entries ?? []) {
    if (asset.dispositioned) continue;
    entries.push(qualityEntry({ reason: 'undispositioned', assetId: asset.assetId, file: asset.file }));
  }
  for (const problem of audit?.report?.problems ?? []) {
    // A dangling ref is already queued by its own reason; only the other
    // registry problems become registry-problem entries.
    if (problem.id === 'ref-dangling') continue;
    entries.push(qualityEntry({ reason: 'registry-problem', file: problem.detail ?? null, detail: problem.id ?? null }));
  }
  return sortQueueEntries(entries);
}

/** Write `images/quality-report.yaml` atomically; returns the absolute path. */
export async function writeQualityReport({ workdir, report } = {}) {
  if (typeof workdir !== 'string' || workdir === '') throw new TypeError('writeQualityReport needs a workdir');
  if (report === null || typeof report !== 'object') throw new TypeError('writeQualityReport needs a report');
  const file = path.join(path.resolve(workdir), QUALITY_REPORT_FILE);
  await writeYamlAtomic(file, report);
  return file;
}

/**
 * Merge quality entries into `workitems/S4-image-review.yaml` by
 * `(kind, assetId, file, reason, detail)`, keeping an existing full entry (its
 * guess/confidence are never rebuilt from the key), then sort by
 * `(assetId, kind, reason, detail)` and write atomically.
 *
 * Returns the written body, or null when there is nothing to merge: a clean run
 * never creates an empty queue file.
 */
export async function mergeReviewQueue({ workdir, entries } = {}) {
  if (typeof workdir !== 'string' || workdir === '') throw new TypeError('mergeReviewQueue needs a workdir');
  const incoming = (entries ?? []).map((entry) => qualityEntry(entry));
  if (incoming.length === 0) return null;
  const file = path.join(path.resolve(workdir), QUALITY_QUEUE_FILE);

  let existing = null;
  if (existsSync(file)) {
    try {
      existing = yaml.load(await readFile(file, 'utf8'));
    } catch (error) {
      throw new Error(`cannot read review queue ${QUALITY_QUEUE_FILE}: ${error.message}`);
    }
  }
  const byKey = new Map();
  for (const entry of Array.isArray(existing?.entries) ? existing.entries : []) {
    byKey.set(queueKey(entry), entry);
  }
  for (const entry of incoming) {
    const key = queueKey(entry);
    if (!byKey.has(key)) byKey.set(key, entry);
  }
  const body = {
    generatedBy: existing?.generatedBy ?? TRIAGE_WORKITEM_GENERATOR,
    entries: sortQueueEntries([...byKey.values()]),
  };
  await writeYamlAtomic(file, body);
  return body;
}
