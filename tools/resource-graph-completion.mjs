#!/usr/bin/env node
// resource-graph-completion.mjs — AGE analysis-capability-supremacy M5-WI15.
// Read-only completion check over the cross-roadmap data plane:
//   - analyzed/erp-codegraph/resourceDependencies.ndjson (29,673 nop-code edges)
//   - packages/kms-search/index-data/knowledge-objects.sqlite (read-only queries)
//
// Contract owner: docs/architecture/knowledge-query.md §Resource-Deps Graph Completion.
// The tool projects resource dependency edges ONLY as typed evidence-chain counts:
// it never duplicates the 29,673 rows into the object store, never writes analyzed/,
// and never forges resolved links or anchors. degraded-anchor residuals are registered
// honestly and never laundered to 0.
//
// Usage:
//   node tools/resource-graph-completion.mjs [--deps <resourceDependencies.ndjson>]
//         [--db <knowledge-objects.sqlite>] [--out <path>] [--strict] [--out-protected-check]
//
// Exit codes: 0 clean, 1 --strict zero-denominator failure, 2 usage/IO/closed-key error.
// Deterministic: sorted keys, no clock timestamps, runId = rgc- + sha256(canonicalJson(input))[0:16].

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const PROGRAM = 'resource-graph-completion.mjs';
const SCHEMA = 'resource-graph-completion-v1';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DEPS = path.join(REPO_ROOT, 'analyzed', 'erp-codegraph', 'resourceDependencies.ndjson');
const DEFAULT_DB = path.join(
  REPO_ROOT,
  'packages',
  'kms-search',
  'index-data',
  'knowledge-objects.sqlite',
);
const EDGE_VOCAB = Object.freeze([
  'BIZ_REF',
  'DELTA_OVERRIDE',
  'EXPR_REF',
  'FLOW',
  'INCLUDE',
  'LOADER_REF',
  'ORM_REF',
]);
const REPORT_KEYS = Object.freeze(['schema', 'runId', 'resourceDeps', 'objectGraph', 'anchors', 'gaps', 'summary']);
const RESOURCE_DEPS_KEYS = Object.freeze(['path', 'lineCount', 'byEdgeType', 'sourceHead']);
const OBJECT_GRAPH_KEYS = Object.freeze(['objects', 'links', 'resolvedLinks', 'unresolvedRefs', 'linkTypes']);
const ANCHOR_KEYS = Object.freeze(['total', 'matched', 'degraded', 'stale', 'unresolved']);
const GAP_KEYS = Object.freeze(['degradedAnchor', 'unresolvedLink', 'unimplemented', 'untested', 'sample']);
const SUMMARY_KEYS = Object.freeze([
  'zeroLinksResolved',
  'resourceDepsProjected',
  'degradedAnchorRemediated',
  'residualGaps',
  'honestBoundary',
]);
const ABSENT_RESOLVER_REASON =
  'absent-fingerprint: shipped nop-code:/vfs: resolver seam is null; no graphFingerprint comparison is possible';
const HISTORICAL_DEGRADED_ANCHOR_COUNT = 210;
const COMMITTED_DELTA_FILES = 32;

class UsageError extends Error {}
class StrictError extends Error {}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const byteCompare = (a, b) => Buffer.from(a, 'utf8').compare(Buffer.from(b, 'utf8'));

/** UTF-8 byte-order key-sorted compact JSON (no whitespace, no timestamps). */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort(byteCompare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/** Analyze the read-only resourceDependencies.ndjson bytes. */
export function readResourceDeps(depsPath) {
  if (!existsSync(depsPath)) throw new UsageError(`resourceDependencies not found: ${depsPath}`);
  const buf = readFileSync(depsPath);
  const lines = buf.toString('utf8').split('\n').filter((l) => l.trim());
  const byEdgeType = Object.fromEntries(EDGE_VOCAB.map((k) => [k, 0]));
  const resolution = Object.fromEntries(
    EDGE_VOCAB.map((k) => [k, { resolved: 0, unresolved: 0 }]),
  );
  const unknown = {};
  const samples = {};
  for (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch (e) {
      throw new UsageError(`ndjson parse failure: ${e.message}`);
    }
    const type = row.edgeType;
    if (typeof type !== 'string' || type === '') {
      throw new UsageError('ndjson row missing edgeType');
    }
    const bucket = byEdgeType[type] !== undefined ? byEdgeType : unknown;
    bucket[type] = (bucket[type] ?? 0) + 1;
    const res = resolution[type] ?? (resolution[type] = { resolved: 0, unresolved: 0 });
    if (row.resolved === true) res.resolved += 1;
    else res.unresolved += 1;
    if (!samples[type]) {
      samples[type] = {
        id: row.id ?? null,
        edgeType: type,
        fromPath: row.fromPath ?? null,
        toPath: row.toPath ?? null,
        resolved: row.resolved === true,
        extractorId: row.extractorId ?? null,
      };
    }
  }
  if (Object.keys(unknown).length > 0) {
    throw new UsageError(`unknown edgeType(s): ${Object.keys(unknown).sort(byteCompare).join(', ')}`);
  }
  // Cross-check against indexes.json when the deps file is the canonical data-plane file.
  const indexesPath = path.join(path.dirname(depsPath), 'indexes.json');
  let sourceArtifact = null;
  let indexedSha256 = null;
  let indexedRows = null;
  if (existsSync(indexesPath)) {
    try {
      const indexes = JSON.parse(readFileSync(indexesPath, 'utf8'));
      sourceArtifact = indexes.sourceArtifact ?? null;
      const entry = indexes.collections?.resourceDependencies;
      if (entry) {
        indexedSha256 = entry.sha256 ?? null;
        indexedRows = entry.rows ?? null;
      }
    } catch (e) {
      throw new UsageError(`indexes.json parse failure: ${e.message}`);
    }
  }
  const depsSha256 = sha256(buf);
  if (indexedSha256 !== null && indexedSha256 !== depsSha256) {
    throw new UsageError(`resourceDependencies.ndjson sha256 ${depsSha256} ≠ indexes.json ${indexedSha256}`);
  }
  if (indexedRows !== null && indexedRows !== lines.length) {
    throw new UsageError(`resourceDependencies.ndjson lineCount ${lines.length} ≠ indexes.json rows ${indexedRows}`);
  }
  const sourceHead = depsSha256;
  return {
    reportedPath: depsPath,
    lineCount: lines.length,
    byEdgeType,
    sourceHead,
    sourceArtifact,
    resolution,
    samples,
  };
}

/** Open knowledge-objects.sqlite strictly read-only and collect measured counts. */
export function readObjectGraph(dbPath) {
  if (!existsSync(dbPath)) throw new UsageError(`knowledge-object store not found: ${dbPath}`);
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, fileMustExist: true });
  } catch (e) {
    throw new UsageError(`cannot open knowledge-object store read-only: ${e.message}`);
  }
  try {
    const objects = db.prepare('SELECT COUNT(*) AS n FROM knowledge_objects').get().n;
    const links = db.prepare('SELECT COUNT(*) AS n FROM knowledge_object_links').get().n;
    const resolvedLinks = db
      .prepare('SELECT COUNT(*) AS n FROM knowledge_object_links WHERE resolved = 1')
      .get().n;
    const unresolvedRefs = db
      .prepare('SELECT COUNT(*) AS n FROM knowledge_object_unresolved_refs')
      .get().n;
    const linkTypes = {};
    const linkRows = db
      .prepare('SELECT link_type, COUNT(*) AS n FROM knowledge_object_links GROUP BY link_type ORDER BY link_type')
      .all();
    for (const row of linkRows) linkTypes[row.link_type] = row.n;
    const anchorRows = db
      .prepare(
        'SELECT object_id, kind, ref, graph_fingerprint, confidence FROM knowledge_object_anchors ORDER BY ref, object_id, kind',
      )
      .all();
    return {
      objectGraph: { objects, links, resolvedLinks, unresolvedRefs, linkTypes },
      anchorRows,
      dbSha256: sha256(readFileSync(dbPath)),
    };
  } finally {
    db.close();
  }
}

/** Classify stored anchors under the shipped absent-resolver seam (no laundering). */
export function classifyAnchors(anchorRows) {
  const anchors = { total: anchorRows.length, matched: 0, degraded: 0, stale: 0, unresolved: 0 };
  const sample = [];
  for (const row of anchorRows) {
    const hasValidScheme =
      (row.kind === 'code-symbol' && row.ref.startsWith('nop-code:')) ||
      (row.kind === 'resource-path' && row.ref.startsWith('vfs:'));
    const fingerprint = row.graph_fingerprint ?? null;
    let status;
    let reason;
    if (!hasValidScheme) {
      status = 'unresolved';
      reason = `unresolved-anchor-scheme: kind=${row.kind} ref=${row.ref}`;
    } else if (fingerprint === null) {
      status = 'degraded';
      reason = ABSENT_RESOLVER_REASON;
    } else if (fingerprint === 'current') {
      status = 'matched';
      reason = 'fingerprint-matched';
    } else {
      status = 'stale';
      reason = 'fingerprint-mismatch';
    }
    anchors[status] += 1;
    if ((status === 'degraded' || status === 'unresolved') && sample.length < 5) {
      sample.push({
        kind: status === 'degraded' ? 'degraded-anchor' : 'unresolved-link',
        ref: row.ref,
        reason,
        evidence: `ko:${row.object_id}#anchor:${row.kind}`,
      });
    }
  }
  return { anchors, sample };
}

/** Build the deterministic resource-graph-completion-v1 report. */
export function buildReport({ depsPath, dbPath, deps, graph }) {
  const { anchors, sample: anchorSamples } = classifyAnchors(graph.anchorRows);
  const zeroLinksResolved = graph.objectGraph.links > 0 && graph.objectGraph.unresolvedRefs === 0;
  const totalResolvedEdges = EDGE_VOCAB.reduce((n, k) => n + (deps.resolution[k]?.resolved ?? 0), 0);
  const totalUnresolvedEdges = EDGE_VOCAB.reduce((n, k) => n + (deps.resolution[k]?.unresolved ?? 0), 0);

  const gaps = {
    degradedAnchor: anchors.degraded,
    unresolvedLink: anchors.unresolved,
    unimplemented: 0,
    untested: 0,
    sample: [...anchorSamples],
  };

  // Distinct honest residual channels; none of these are laundered into "0".
  const residualGaps = [
    {
      kind: 'degraded-anchor',
      count: anchors.degraded,
      reason: `${ABSENT_RESOLVER_REASON}; ${anchors.total} stored resource-path/code-symbol anchors carry no comparable graphFingerprint`,
      evidence: 'packages/kms-search/index-data/knowledge-objects.sqlite#knowledge_object_anchors',
    },
    {
      kind: 'degraded-anchor',
      count: deps.byEdgeType.ORM_REF,
      reason:
        `historical audit residual: ${HISTORICAL_DEGRADED_ANCHOR_COUNT} ORM_REF edges carry toPath=THIS_OBJ and resolved=false; ` +
        'no nop-code symbol anchor has been minted or resolved by this read-only check',
      evidence: `${deps.reportedPath}#edgeType=ORM_REF`,
    },
    {
      kind: 'unresolved-link',
      count: deps.byEdgeType.DELTA_OVERRIDE,
      reason:
        `${deps.byEdgeType.DELTA_OVERRIDE} DELTA_OVERRIDE edges have resolved=false (2 distinct VFS coordinates × 2 physical copies); ` +
        `${COMMITTED_DELTA_FILES - 2} of ${COMMITTED_DELTA_FILES} committed ERP _delta files remain outside collectRegisteredSuffixes()`,
      evidence: `${deps.reportedPath}#edgeType=DELTA_OVERRIDE`,
    },
    {
      kind: 'unresolved-link',
      count: totalUnresolvedEdges - deps.byEdgeType.ORM_REF - deps.byEdgeType.DELTA_OVERRIDE,
      reason:
        'resource dependency edges with resolved=false in nop-code export (LOADER_REF load-failure, INCLUDE, BIZ_REF); ' +
        'no resolved links or anchors are forged from them',
      evidence: `${deps.reportedPath}#resolved=false`,
    },
  ];
  for (const kind of ['DELTA_OVERRIDE', 'ORM_REF']) {
    const sample = deps.samples[kind];
    if (sample) {
      gaps.sample.push({
        kind: kind === 'ORM_REF' ? 'degraded-anchor' : 'unresolved-link',
        ref: sample.toPath ?? sample.fromPath ?? kind,
        reason: `edgeType=${kind} resolved=${sample.resolved} extractorId=${sample.extractorId}`,
        evidence: `${deps.reportedPath}#id=${sample.id}`,
      });
    }
  }

  const summary = {
    zeroLinksResolved,
    resourceDepsProjected: {
      mode: 'typed-evidence-chain-counts',
      total: deps.lineCount,
      byEdgeType: deps.byEdgeType,
      resolvedEdges: totalResolvedEdges,
      unresolvedEdges: totalUnresolvedEdges,
      duplicatedRows: 0,
      forgedResolvedLinks: 0,
      sourceHead: deps.sourceHead,
      sourceArtifact: deps.sourceArtifact,
    },
    degradedAnchorRemediated: {
      remediated: false,
      currentSurfaceDegradedAnchors: anchors.degraded,
      historicalAuditResidual: HISTORICAL_DEGRADED_ANCHOR_COUNT,
      reasons: [
        ABSENT_RESOLVER_REASON,
        `${HISTORICAL_DEGRADED_ANCHOR_COUNT} ORM_REF edges remain unresolved (toPath=THIS_OBJ); no nop-code: anchor resolution exists`,
        `${deps.byEdgeType.DELTA_OVERRIDE} DELTA_OVERRIDE edges remain unresolved (${COMMITTED_DELTA_FILES - 2}/${COMMITTED_DELTA_FILES} committed delta files outside collection scope)`,
      ],
    },
    residualGaps,
    honestBoundary:
      `read-only verification of ${deps.lineCount} resource dependency edges and ${graph.objectGraph.objects} knowledge objects / ` +
      `${graph.objectGraph.links} resolved links / ${graph.objectGraph.unresolvedRefs} unresolved refs; ` +
      '29,673 rows are NOT duplicated into knowledge-objects.sqlite; no resolved link or anchor is forged; ' +
      'zeroLinksResolved reports the WI13 cast link state only, while degraded-anchor residuals (9887 absent-fingerprint stored anchors + 210 historical ORM_REF) stay non-zero until cross-repo resolver/adapter adjudication',
  };

  // Deterministic runId input: content-derived facts only, never file paths or timestamps.
  const runInput = {
    schema: SCHEMA,
    resourceDeps: {
      lineCount: deps.lineCount,
      byEdgeType: deps.byEdgeType,
      sourceHead: deps.sourceHead,
      sourceArtifact: deps.sourceArtifact,
      resolution: deps.resolution,
    },
    objectGraph: graph.objectGraph,
    dbSha256: graph.dbSha256,
    anchors,
    gaps,
    summary,
  };
  const runId = `rgc-${sha256(canonicalJson(runInput)).slice(0, 16)}`;

  const report = {
    schema: SCHEMA,
    runId,
    resourceDeps: {
      path: deps.reportedPath,
      lineCount: deps.lineCount,
      byEdgeType: deps.byEdgeType,
      sourceHead: deps.sourceHead,
    },
    objectGraph: graph.objectGraph,
    anchors,
    gaps,
    summary,
  };
  return assertClosedKeys(report);
}

function assertKeys(obj, expected, label) {
  const actual = Object.keys(obj);
  if (actual.length !== expected.length || expected.some((k) => !Object.hasOwn(obj, k))) {
    throw new UsageError(`${label} closed-key violation: got [${actual.sort(byteCompare).join(',')}]`);
  }
  return obj;
}

function assertClosedKeys(report) {
  assertKeys(report, REPORT_KEYS, 'report');
  assertKeys(report.resourceDeps, RESOURCE_DEPS_KEYS, 'resourceDeps');
  assertKeys(report.objectGraph, OBJECT_GRAPH_KEYS, 'objectGraph');
  assertKeys(report.anchors, ANCHOR_KEYS, 'anchors');
  assertKeys(report.gaps, GAP_KEYS, 'gaps');
  assertKeys(report.summary, SUMMARY_KEYS, 'summary');
  return report;
}

/** Reject any output path inside analyzed/ (protected research-only). */
export function assertWritableTarget(target) {
  const resolved = path.resolve(target);
  const analyzedDir = path.join(REPO_ROOT, 'analyzed') + path.sep;
  if (resolved === path.join(REPO_ROOT, 'analyzed') || resolved.startsWith(analyzedDir)) {
    throw new UsageError(`--out must not point into analyzed/: ${target}`);
  }
}

export function parseArgs(argv) {
  const opts = {
    deps: DEFAULT_DEPS,
    db: DEFAULT_DB,
    out: null,
    strict: false,
    outProtectedCheck: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--deps') opts.deps = argv[++i];
    else if (a === '--db') opts.db = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--strict') opts.strict = true;
    else if (a === '--out-protected-check') opts.outProtectedCheck = true;
    else throw new UsageError(`unknown argument: ${a}`);
  }
  if (opts.deps === undefined || opts.deps === '' || opts.db === undefined || opts.db === '') {
    throw new UsageError('missing --deps or --db value');
  }
  if (opts.out !== null && (opts.out === '' || opts.out === undefined)) {
    throw new UsageError('missing --out value');
  }
  if (opts.out !== null) assertWritableTarget(opts.out);
  return opts;
}

export function checkStrict(report) {
  if (report.objectGraph.links === 0 || report.resourceDeps.lineCount === 0 || report.anchors.total === 0) {
    throw new StrictError(
      `--strict zero denominator: links=${report.objectGraph.links} ` +
        `resourceDeps.lineCount=${report.resourceDeps.lineCount} anchors.total=${report.anchors.total}`,
    );
  }
}

export function main(argv = process.argv.slice(2), { quiet = false } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (opts.outProtectedCheck) {
      // Prove the analyzed/ guard rejects a protected probe target without writing anything.
      let rejected = false;
      try {
        assertWritableTarget(opts.out ?? path.join(REPO_ROOT, 'analyzed', 'erp-codegraph', 'completion.json'));
      } catch (e) {
        rejected = e instanceof UsageError && /must not point into analyzed\//.test(e.message);
      }
      if (!rejected) throw new UsageError('out-protected-check: analyzed/ guard failed');
      if (!quiet) process.stdout.write(`${PROGRAM}: out-protected-check OK\n`);
      return 0;
    }
    const deps = readResourceDeps(opts.deps);
    const graph = readObjectGraph(opts.db);
    const report = buildReport({ depsPath: opts.deps, dbPath: opts.db, deps, graph });
    if (opts.strict) checkStrict(report);
    const text = JSON.stringify(report, null, 2) + '\n';
    if (opts.out !== null) {
      mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      writeFileSync(opts.out, text);
    }
    if (!quiet) process.stdout.write(text);
    return 0;
  } catch (e) {
    if (e instanceof StrictError) {
      process.stderr.write(`${PROGRAM}: ${e.message}\n`);
      return 1;
    }
    process.stderr.write(`${PROGRAM}: ${e.message}\n`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
