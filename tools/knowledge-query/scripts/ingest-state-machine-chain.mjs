#!/usr/bin/env node
// scripts/ingest-state-machine-chain.mjs — WI15 batch knowledge-object registration for
// the state-machine proof surface (contract:
// docs/plans/nop-platform-proof-completion/2026-12-20-wi15-knowledge-registration-plan.md;
// object model: docs/design/nop-platform-knowledge-governance-design.md §2).
//
// Per Bean of the erp guard table D.json (105 beans) this registers the four object
// classes of the plan's pinned modeling, through the existing WI1 write path
// (`openKnowledgeStore` + `store.put`) — no direct SQL here:
//
//   1. requirement   — title = Bean FQCN, provenance.sourcePath = the Java state-machine
//                      bean source (repo-relative to the erp checkout) + its local
//                      sha256 as contentHash. Body states explicitly that
//                      `nop-code:bean:<FQCN>` is a SELF-ASSIGNED symbolId under the
//                      pinned anchor convention, NOT a nop-code fingerprint.
//                      carries the stored code-symbol anchor `nop-code:bean:<FQCN>`
//                      (absent + heuristic — the WI6 degraded default) and the
//                      implements typed link onto that anchor ref.
//   2. model (type=design) — one per existing .fsm.xml (103 generated, D-driven,
//                      provenance: dynamic + D sha256 read from the file header; 4
//                      handwritten mapped through the EXPLICIT host-bean table below).
//                      derived-from → the requirement ko (the implements leg is kept
//                      for the requirement→code-symbol anchor leg; the model is a
//                      derived artifact — review adjudication, design §2.4 / WI2
//                      precedent). Degenerate beans (no generated model, 2) have NO
//                      model object; the fact is recorded in their requirement body.
//   3. test-result   — body = the D.json per-Bean record summary, contentHash = the
//                      D.json sha256. Carries TWO verifies links (review adjudication):
//                      → the requirement ko id (this is the leg
//                      `traceability.ts` counts for coverage.verified — the verified
//                      leg only accepts link.to === requirementId from a test-result)
//                      and → the anchor ref `nop-code:bean:<FQCN>` (reverse
//                      symbolTrace lookup side).
//   4. analysis-finding — per-FAIL verdict entries (the WI13 failset baseline,
//                      64 (model, checkId) pairs) each affects → the mapped
//                      requirement ko, plus the four reconcile summary findings
//                      (contradictions / gaps / targetDiff / external categories).
//
// Dedup/idempotence is the WI1 content-hash identity alone: object ids exclude
// `capturedAt`, bodies carry no timestamps, so a re-run over unchanged inputs mints
// nothing (`deduped` counts `put()` returning created=false — observable, not assumed;
// same discipline as src/producers.ts). Registration order (requirements first) is
// load-bearing: ko links only resolve against targets that already exist at write time.
//
// The store is written OFFLINE: nothing here starts or touches the serve process
// (write-then-verify ordering is pinned by the plan; SQLite write/service lock
// semantics are not handled).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(HERE, '..');
export const KMS_REPO_ROOT = path.resolve(PKG_ROOT, '..', '..');
export const DEFAULT_ERP_DIR = '/Volumes/data2/app/nop-app-erp';
export const DEFAULT_DB = path.join(PKG_ROOT, 'index-data', 'knowledge-objects.sqlite');

/** sha256 over the pinned guard-table input; registration refuses to run on drift. */
export const D_JSON_SHA256_RE = /^53377e49/;

/**
 * Handwritten model ↔ host Bean FQCN (plan: the explicit mapping table is registered in
 * this script — the four handwritten models have no same-shaped generated Bean, their
 * requirement is their host Bean by module + axis name correspondence).
 */
export const HANDWRITTEN_MODEL_HOSTS = [
  {
    file: 'state-machines/sal-approval.fsm.xml',
    bean: 'app.erp.sal.service.statemachine.ErpSalOrderApprovalStateMachine',
    note: '销售审批轴 approveStatus 模式模型（全仓 48 列 approveStatus 复用同一模式）',
  },
  {
    file: 'state-machines/ct-contract.fsm.xml',
    bean: 'app.erp.ct.service.statemachine.ErpCtContractStateMachine',
    note: '合同生命周期 docStatus：8 条显式边（源码 ErpCtContractStateMachine.java:172-180）',
  },
  {
    file: 'state-machines/fin-voucher.fsm.xml',
    bean: 'app.erp.fin.service.statemachine.ErpFinVoucherDocumentStateMachine',
    note: '凭证过账轴 docStatus：DRAFT→POSTED 单调',
  },
  {
    file: 'state-machines/inv-move.fsm.xml',
    bean: 'app.erp.inv.service.statemachine.ErpInvStockMoveStateMachine',
    note: '库存移动单轴 docStatus：状态×资源影响矩阵完备',
  },
];

export const ANCHOR_CONVENTION_NOTE =
  'nop-code:bean:<FQCN> is a SELF-ASSIGNED symbolId under the WI15 pinned anchor ' +
  'convention (absent fingerprint + heuristic confidence) — it is NOT a nop-code ' +
  'fingerprint; alignment against real CodeSymbol ids is deferred to the nop-code ' +
  'export work item (roadmap WI17 candidate) and is registered in the gaps report.';

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function stableJson(value) {
  // object identity excludes capturedAt and bodies must be byte-stable across runs
  // (content-hash dedup), so no timestamps and no key-order churn here.
  return JSON.stringify(value, null, 2);
}

const JAVA_WALK_SKIP = new Set(['target', 'node_modules', '.git', '_delta', '_dump', '_tmp']);

/** One lazy filename-keyed walk of the erp checkout (target/node_modules excluded). */
function javaFileIndex(erpRoot) {
    const byRel = new Map(); // java basename -> [erp-relative paths]
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!JAVA_WALK_SKIP.has(e.name)) walk(path.join(dir, e.name));
      } else if (e.name.endsWith('.java')) {
        const rel2 = path.relative(erpRoot, path.join(dir, e.name));
        const list = byRel.get(e.name) ?? [];
        if (!list.includes(rel2)) list.push(rel2);
        byRel.set(e.name, list);
      }
    }
  };
  walk(erpRoot);
  return byRel;
}

/** Resolve the erp-relative Java source path of a state-machine bean FQCN. */
export function javaSourcePath(erpRoot, bean, _module) {
  const rel = `${bean.split('.').join('/')}.java`;
  // module directory names are not mechanically derivable from the D.json module code
  // (module-aps but module-assets for ast), so resolve by one cached per-root walk.
  javaSourcePath._index ??= new Map();
  let index = javaSourcePath._index.get(erpRoot);
  if (!index) {
    index = javaFileIndex(erpRoot);
    javaSourcePath._index.set(erpRoot, index);
  }
  const hits = (index.get(rel.split('/').pop()) ?? []).filter((p) => p.endsWith(rel));
  if (hits.length === 0)
    throw new Error(`java state-machine bean source not found for ${bean} (${rel})`);
  return hits[0];
}

/** Parse the provenance/final/edges header comments of a generated model. */
export function parseGeneratedHeader(text) {
  return {
    provenance: /provenance:\s*dynamic/.test(text) ? 'dynamic' : 'unknown',
    dSha256: text.match(/D\.json\s+sha256=([0-9a-f]{64})/)?.[1] ?? null,
    edgesInferred: /<!--\s*edges:\s*inferred\s*-->/.test(text),
    finalInferred: /<!--\s*final:\s*inferred\s*-->/.test(text),
  };
}

/** Model basename (without .fsm.xml) ↔ the bean FQCN whose last segment matches it. */
export function beanByModelName(beans) {
  const byName = new Map();
  for (const b of beans) byName.set(b.bean.split('.').pop(), b);
  return byName;
}

function requirementBody(bean, dSha256, modelInfo, javaPath, javaSha) {
  return stableJson({
    kind: 'state-machine-requirement',
    bean: bean.bean,
    module: bean.module,
    axis: bean.axis,
    statusDomainSource: bean.statusDomainSource,
    statusDomainPrefix: bean.statusDomainPrefix,
    statusDomain: bean.statusDomain,
    recordCount: bean.records.length,
    javaSource: { path: javaPath, sha256: javaSha },
    model: modelInfo,
    guardTable: { schema: 'erp-state-machine-guard-table/1', dJsonSha256: dSha256 },
    anchorConvention: ANCHOR_CONVENTION_NOTE,
  });
}

/**
 * Run ONE registration pass. All writes go through `store.put` on an already-open
 * KnowledgeStore; returns the batch envelope. Re-runs dedupe to zero mints.
 */
export async function ingestStateMachineChain({
  store,
  erpRoot,
  failsetPath = path.join(KMS_REPO_ROOT, 'tools', 'tests', 'fixtures', 'failset-baseline.json'),
  reconcilePath = path.join(erpRoot, '_tmp', 'guard-table', 'reconcile-report.json'),
  capturedAt = new Date().toISOString(),
  /** pinned guard-table sha prefix; injectable only for fixture-driven unit tests */
  dShaPrefix = D_JSON_SHA256_RE,
  /** pinned guard-table size; injectable only for fixture-driven unit tests */
  expectedBeans = 105,
  /** handwritten model table; injectable only for fixture-driven unit tests */
  handwrittenHosts = HANDWRITTEN_MODEL_HOSTS,
}) {
  const dJsonPath = path.join(erpRoot, '_tmp', 'guard-table', 'D.json');
  const dSha256 = sha256File(dJsonPath);
  if (!dShaPrefix.test(dSha256))
    throw new Error(
      `guard table drift: D.json sha256 ${dSha256} does not match the pinned baseline ${dShaPrefix} — re-pin before registering`,
    );
  const guardTable = JSON.parse(readFileSync(dJsonPath, 'utf8'));
  if (guardTable.schema !== 'erp-state-machine-guard-table/1')
    throw new Error(`unexpected guard table schema: ${guardTable.schema}`);
  const beans = guardTable.beans;
  if (beans.length !== expectedBeans)
    throw new Error(`expected ${expectedBeans} beans, got ${beans.length}`);

  const byModelName = beanByModelName(beans);
  const requirementIdByBean = new Map();
  const envelope = {
    capturedAt,
    source: 'state-machine-chain',
    erpRoot: path.resolve(erpRoot),
    dJsonSha256: dSha256,
    minted: 0,
    deduped: 0,
    counts: { requirement: 0, design: 0, 'test-result': 0, 'analysis-finding': 0 },
    beans: beans.length,
    generatedModels: 0,
    handwrittenModels: 0,
    beansWithoutModel: [],
    failsetEntries: 0,
    reconcileFindings: 0,
  };
  const put = (input) => {
    const result = store.put(input);
    if (result.created) {
      envelope.minted += 1;
      envelope.counts[input.type] += 1;
    } else envelope.deduped += 1;
    return result;
  };

  // ---- 1. requirements (write first: ko links only resolve against existing ids) ----
  for (const bean of beans) {
    const javaPath = javaSourcePath(erpRoot, bean.bean, bean.module);
    const javaSha = sha256File(path.join(erpRoot, javaPath));
    const modelName = `${bean.bean.split('.').pop()}.fsm.xml`;
    const generatedFile = path.join(erpRoot, 'state-machines', 'generated', modelName);
    const modelInfo = existsSync(generatedFile)
      ? {
          kind: 'generated',
          file: `state-machines/generated/${modelName}`,
          ...parseGeneratedHeader(readFileSync(generatedFile, 'utf8')),
        }
      : {
          kind: 'absent-degenerate',
          file: null,
          note: 'degenerate Bean: no generated model (guard table records no extractable records)',
        };
    if (modelInfo.kind === 'absent-degenerate') envelope.beansWithoutModel.push(bean.bean);
    if (modelInfo.kind === 'generated' && modelInfo.dSha256 && modelInfo.dSha256 !== dSha256)
      throw new Error(`model ${modelName} provenance sha ${modelInfo.dSha256} != D.json sha`);
    const anchorRef = `nop-code:bean:${bean.bean}`;
    const { object } = put({
      type: 'requirement',
      title: bean.bean,
      status: 'draft',
      provenance: {
        sourcePath: javaPath,
        contentHash: javaSha,
        capturedAt,
        producer: 'wi15-adapter/state-machine-chain',
      },
      body: requirementBody(bean, dSha256, modelInfo, javaPath, javaSha),
      anchors: [{ kind: 'code-symbol', ref: anchorRef, confidence: 'heuristic' }],
      links: [{ type: 'implements', to: anchorRef }],
    });
    requirementIdByBean.set(bean.bean, object.id);
  }

  // ---- 2. model objects (type=design; derived-from → the host requirement) ----
  const generatedDir = path.join(erpRoot, 'state-machines', 'generated');
  const generatedModels = readdirSync(generatedDir)
    .filter((f) => f.endsWith('.fsm.xml'))
    .sort();
  for (const file of generatedModels) {
    const beanName = file.replace(/\.fsm\.xml$/, '');
    const bean = byModelName.get(beanName);
    if (!bean) throw new Error(`generated model ${file} has no D.json bean counterpart`);
    const header = parseGeneratedHeader(readFileSync(path.join(generatedDir, file), 'utf8'));
    put({
      type: 'design',
      title: `state-machine-model: state-machines/generated/${file}`,
      status: 'draft',
      provenance: {
        sourcePath: `state-machines/generated/${file}`,
        contentHash: sha256File(path.join(generatedDir, file)),
        capturedAt,
        producer: 'wi15-adapter/state-machine-model',
      },
      body: stableJson({
        kind: 'state-machine-model',
        modelKind: 'generated',
        file: `state-machines/generated/${file}`,
        bean: bean.bean,
        provenance: header.provenance,
        dJsonSha256: header.dSha256,
        edgesInferred: header.edgesInferred,
        finalInferred: header.finalInferred,
        note: 'derived artifact: D-driven regeneration of the guard-table edges (extract-state-machines.mjs); the implements leg stays on the requirement→anchor side',
      }),
      links: [{ type: 'derived-from', to: requirementIdByBean.get(bean.bean) }],
    });
    envelope.generatedModels += 1;
  }
  for (const hw of handwrittenHosts) {
    const file = path.join(erpRoot, hw.file);
    if (!existsSync(file)) throw new Error(`handwritten model missing: ${hw.file}`);
    const bean = beans.find((b) => b.bean === hw.bean);
    if (!bean) throw new Error(`handwritten host bean not in guard table: ${hw.bean}`);
    put({
      type: 'design',
      title: `state-machine-model: ${hw.file}`,
      status: 'draft',
      provenance: {
        sourcePath: hw.file,
        contentHash: sha256File(file),
        capturedAt,
        producer: 'wi15-adapter/state-machine-model',
      },
      body: stableJson({
        kind: 'state-machine-model',
        modelKind: 'handwritten',
        file: hw.file,
        bean: hw.bean,
        hostMapping: hw.note,
        dJsonSha256: dSha256,
        note: 'handwritten model, no same-shaped generated Bean; requirement = host Bean via the explicit mapping table in scripts/ingest-state-machine-chain.mjs',
      }),
      links: [{ type: 'derived-from', to: requirementIdByBean.get(hw.bean) }],
    });
    envelope.handwrittenModels += 1;
  }

  // ---- 3. test-results: D.json per-Bean record summary, double verifies ----
  for (const bean of beans) {
    const anchorRef = `nop-code:bean:${bean.bean}`;
    const outcomeCounts = {};
    for (const rec of bean.records)
      outcomeCounts[rec.outcome] = (outcomeCounts[rec.outcome] ?? 0) + 1;
    put({
      type: 'test-result',
      title: `state-machine-test-result: ${bean.bean}`,
      status: 'draft',
      provenance: {
        sourcePath: '_tmp/guard-table/D.json',
        contentHash: dSha256,
        capturedAt,
        producer: 'wi15-adapter/state-machine-test-result',
      },
      body: stableJson({
        kind: 'state-machine-test-result',
        bean: bean.bean,
        axis: bean.axis,
        schema: guardTable.schema,
        dJsonSha256: dSha256,
        recordCount: bean.records.length,
        outcomeCounts,
        records: bean.records,
        verifies: [
          'requirement ko (coverage.verified leg — traceability counts only verifies links whose target is the requirement id, from a test-result object)',
          `anchor ref ${anchorRef} (symbolTrace reverse-lookup side)`,
        ],
      }),
      links: [
        { type: 'verifies', to: requirementIdByBean.get(bean.bean) },
        { type: 'verifies', to: anchorRef },
      ],
    });
  }

  // ---- 4. analysis findings: failset FAIL entries + reconcile summaries ----
  const failset = JSON.parse(readFileSync(failsetPath, 'utf8'));
  const failsetSha = sha256File(failsetPath);
  envelope.failsetEntries = failset.expectedPairs.length;
  for (const pair of failset.expectedPairs) {
    const beanName = pair.model.replace(/\.fsm\.xml$/, '');
    const bean = byModelName.get(beanName);
    if (!bean) throw new Error(`failset model ${pair.model} has no D.json bean counterpart`);
    put({
      type: 'analysis-finding',
      title: `state-machine-proof-fail: ${pair.model} ${pair.checkId}`,
      status: 'draft',
      provenance: {
        sourcePath: 'tools/tests/fixtures/failset-baseline.json',
        contentHash: failsetSha,
        capturedAt,
        producer: 'wi15-adapter/state-machine-finding',
      },
      body: stableJson({
        kind: 'state-machine-proof-fail',
        model: pair.model,
        checkId: pair.checkId,
        bean: bean.bean,
        baseline: 'WI13 failset 基线（docs/logs/2026/12-20.md WI13 条目差异归因）',
        note: 'real structural verdict from the proof toolchain (failset-equality 双侧一致), registered as-is, not a coverage claim',
      }),
      links: [{ type: 'affects', to: requirementIdByBean.get(bean.bean) }],
    });
  }

  const reconcileSha = sha256File(reconcilePath);
  const reconcile = JSON.parse(readFileSync(reconcilePath, 'utf8'));
  const categories = [
    { key: 'contradictions', label: 'reconcile-contradictions' },
    { key: 'gaps', label: 'reconcile-gaps' },
    { key: 'targetDiff', label: 'reconcile-target-diff' },
    { key: 'targetExternal', label: 'reconcile-target-external' },
  ];
  for (const cat of categories) {
    const affected = reconcile.beans.filter((b) => (b[cat.key] ?? []).length > 0);
    const total = affected.reduce((sum, b) => sum + b[cat.key].length, 0);
    put({
      type: 'analysis-finding',
      title: `state-machine-reconcile: ${cat.label} (${total})`,
      status: 'draft',
      provenance: {
        sourcePath: '_tmp/guard-table/reconcile-report.json',
        contentHash: reconcileSha,
        capturedAt,
        producer: 'wi15-adapter/state-machine-finding',
      },
      body: stableJson({
        kind: 'state-machine-reconcile-summary',
        category: cat.key,
        total,
        affectedBeans: affected.map((b) => b.bean),
        detail: Object.fromEntries(affected.map((b) => [b.bean, b[cat.key]])),
        note: 'guard-table ↔ model reconcile summary (schema ' + reconcile.schema + ')',
      }),
      links: affected.map((b) => ({ type: 'affects', to: requirementIdByBean.get(b.bean) })),
    });
    envelope.reconcileFindings += 1;
  }

  return envelope;
}

// ---- CLI -------------------------------------------------------------------------

function usage() {
  return `ingest-state-machine-chain.mjs — WI15 state-machine proof-surface registration

Usage:
  node scripts/ingest-state-machine-chain.mjs [--erp-dir <dir>] [--db <file>] [--fresh]

  --erp-dir   erp checkout (read-only input; default ${DEFAULT_ERP_DIR})
  --db        knowledge-object SQLite file (default ${DEFAULT_DB})
  --fresh     delete the db + its blobs dir first (build the store from zero)

Prints the batch envelope as JSON. Exit 0 on success, 2 on registration failure.
The store is written offline — the serve process must NOT be running against it.`;
}

async function main(argv) {
  const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return 0;
  }
  const erpRoot = arg('erp-dir', DEFAULT_ERP_DIR);
  const dbPath = path.resolve(arg('db', DEFAULT_DB));
  if (argv.includes('--fresh')) {
    rmSync(dbPath, { force: true });
    rmSync(path.join(path.dirname(dbPath), 'blobs'), { recursive: true, force: true });
  }
  const { openKnowledgeStore } = await import('../src/knowledge-store.ts');
  const store = openKnowledgeStore(dbPath, path.join(path.dirname(dbPath), 'blobs'));
  try {
    const envelope = await ingestStateMachineChain({ store, erpRoot });
    console.log(JSON.stringify(envelope, null, 2));
    return 0;
  } catch (e) {
    console.error(`ingest-state-machine-chain: ${String(e?.message ?? e)}`);
    return 2;
  } finally {
    store.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(String(e));
      process.exit(2);
    },
  );
}
