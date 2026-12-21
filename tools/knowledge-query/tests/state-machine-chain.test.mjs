// tests/state-machine-chain.test.mjs — WI15 ingest-script unit tests over a TEMP store
// (plan Phase 1: object/anchor/chain schema, content-hash dedup, sha provenance).
//
// The fixture builds a miniature erp checkout (guard table D.json + generated models +
// handwritten model + failset baseline + reconcile report) in a temp dir, so the test is
// self-contained and never touches the real erp checkout or the default db. The same
// `ingestStateMachineChain` entry point the CLI uses is driven directly, and the chain
// is verified through the frozen `traceabilityChain` internal API.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const { openKnowledgeStore } = await import('../src/knowledge-store.ts');
const { traceabilityChain } = await import('../src/traceability.ts');
const {
  ingestStateMachineChain,
  HANDWRITTEN_MODEL_HOSTS,
  parseGeneratedHeader,
  javaSourcePath,
} = await import('../scripts/ingest-state-machine-chain.mjs');

const D_SHA = 'f'.repeat(64); // fixture provenance header value (sha pinning is enforced by the ingest prefix check, not by this literal)

function writeBeanFsm(dir, beanFqcn, dSha, { inferred = false, withEdges = true } = {}) {
  const file = path.join(dir, `${beanFqcn.split('.').pop()}.fsm.xml`);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    `<!-- provenance: dynamic (erp-state-machine-guard-table/1 D.json sha256=${dSha})；生成器 tools/extract-state-machines.mjs（D 驱动） -->`,
  ];
  if (inferred) lines.push('<!-- edges: inferred -->');
  lines.push('<state-machine initial="DRAFT" stateProp="docStatus" stateValueType="string">');
  lines.push('  <state id="DONE" final="true"/>');
  lines.push('  <state id="DRAFT">');
  if (withEdges)
    lines.push('    <transition id="finish_DRAFT_to_DONE" event="finish" target="DONE"/>');
  lines.push('  </state>');
  lines.push('</state-machine>');
  writeFileSync(file, lines.join('\n') + '\n');
}

/** Build the miniature erp checkout and return its root. */
function buildFixture() {
  const erp = mkdtempSync(path.join(tmpdir(), 'wi15-fixture-'));
  const beans = [
    {
      module: 'aps',
      bean: 'app.erp.aps.service.statemachine.ErpApsOperationOrderStateMachine',
      axis: 'opStatus',
      statusDomainSource: 'app.erp.aps.service.ErpApsConstants',
      statusDomainPrefix: 'OP_STATUS_',
      statusDomain: ['DRAFT', 'DONE'],
      records: [
        { status: 'DRAFT', action: 'finish', outcome: 'allowed' },
        { status: 'DONE', action: 'reopen', outcome: 'denied', errorCode: 'erp.err.aps.x' },
      ],
      targets: [],
    },
    {
      // degenerate bean: no records → no generated model
      module: 'hr',
      bean: 'app.erp.hr.service.statemachine.ErpHrEmployeeStateMachine',
      axis: 'empStatus',
      statusDomainSource: 'app.erp.hr.service.ErpHrConstants',
      statusDomainPrefix: 'EMP_STATUS_',
      statusDomain: [],
      records: [],
      targets: [],
    },
  ];
  const guardTable = {
    schema: 'erp-state-machine-guard-table/1',
    generatedBy: 'test-fixture',
    segments: [],
    beans,
  };
  mkdirSync(path.join(erp, '_tmp', 'guard-table'), { recursive: true });
  writeFileSync(
    path.join(erp, '_tmp', 'guard-table', 'D.json'),
    JSON.stringify(guardTable, null, 2),
  );
  // per-bean java sources (the ingest script hashes them into requirement provenance)
  for (const b of beans) {
    const java = path.join(
      erp,
      `module-${b.module}`,
      `erp-${b.module}-service`,
      'src',
      'main',
      'java',
      b.bean.split('.').join('/') + '.java',
    );
    mkdirSync(path.dirname(java), { recursive: true });
    writeFileSync(java, `// fixture state machine bean ${b.bean}\n`);
  }
  // generated models: one healthy + one inferred-fallback for the healthy bean set
  mkdirSync(path.join(erp, 'state-machines', 'generated'), { recursive: true });
  const capturedSha = createHash('sha256')
    .update(readFileSync(path.join(erp, '_tmp', 'guard-table', 'D.json')))
    .digest('hex');
  writeBeanFsm(path.join(erp, 'state-machines', 'generated'), beans[0].bean, capturedSha);
  // handwritten model + its host bean in the guard table would be beans[0]'s sibling;
  // reuse beans[0] as the host to keep the fixture minimal
  const hwFile = path.join(erp, 'state-machines', 'fixture-handwritten.fsm.xml');
  writeFileSync(
    hwFile,
    [
      '<?xml version="1.0" encoding="UTF-8" ?>',
      '<!-- 手写 fixture 模型 -->',
      '<state-machine initial="DRAFT" stateProp="docStatus" stateValueType="string">',
      '  <state id="DRAFT"/>',
      '</state-machine>',
    ].join('\n') + '\n',
  );
  // failset baseline: one FAIL pair against the healthy bean
  const failset = {
    comment: 'fixture failset',
    expectedPairs: [
      {
        model: 'ErpApsOperationOrderStateMachine.fsm.xml',
        checkId: 'P1 可达性',
      },
    ],
  };
  mkdirSync(path.join(erp, 'fixtures'), { recursive: true });
  const failsetPath = path.join(erp, 'fixtures', 'failset-baseline.json');
  writeFileSync(failsetPath, JSON.stringify(failset, null, 2));
  const reconcile = {
    schema: 'guard-model-reconcile/1',
    beans: [
      {
        bean: beans[0].bean,
        declaredAvailable: true,
        contradictions: [],
        gaps: [{ action: 'finish', from: 'DRAFT', to: 'DONE' }],
        targetDiff: [],
        targetExternal: [],
        unresolvedT: [],
      },
      {
        bean: beans[1].bean,
        declaredAvailable: false,
        contradictions: [{ detail: 'fixture contradiction' }],
        gaps: [],
        targetDiff: [],
        targetExternal: ['EXT'],
        unresolvedT: [],
      },
    ],
  };
  const reconcilePath = path.join(erp, '_tmp', 'guard-table', 'reconcile-report.json');
  writeFileSync(reconcilePath, JSON.stringify(reconcile, null, 2));
  return { erp, beans, failsetPath, reconcilePath, capturedSha };
}

test('WI15 ingest: schema, provenance sha, dedup, and traceability chain over a temp store', async () => {
  const fx = buildFixture();
  const dbDir = mkdtempSync(path.join(tmpdir(), 'wi15-db-'));
  const dbPath = path.join(dbDir, 'knowledge-objects.sqlite');
  const store = openKnowledgeStore(dbPath, path.join(dbDir, 'blobs'));
  try {
    const capturedAt = '2026-12-20T00:00:00.000Z';
    const first = await ingestStateMachineChain({
      store,
      erpRoot: fx.erp,
      failsetPath: fx.failsetPath,
      reconcilePath: fx.reconcilePath,
      capturedAt,
      dShaPrefix: new RegExp(`^${fx.capturedSha.slice(0, 8)}`),
      expectedBeans: fx.beans.length,
      handwrittenHosts: [
        {
          file: 'state-machines/fixture-handwritten.fsm.xml',
          bean: fx.beans[0].bean,
          note: 'fixture handwritten host mapping',
        },
      ],
    });
    //量级: 2 requirements + 2 models (1 generated + 1 handwritten) + 2 test-results
    //      + (1 failset + 4 reconcile) findings
    assert.equal(first.counts.requirement, 2);
    assert.equal(first.counts.design, 2);
    assert.equal(first.counts['test-result'], 2);
    assert.equal(first.counts['analysis-finding'], 5);
    assert.equal(first.beans, 2);
    assert.deepEqual(first.beansWithoutModel, [fx.beans[1].bean]);

    // object/anchor/link schema facts
    const reqs = store.list({ type: 'requirement' });
    assert.equal(reqs.length, 2);
    for (const req of reqs) {
      assert.match(req.id, /^ko_[0-9a-f]{32}$/);
      assert.equal(req.anchors.length, 1);
      assert.equal(req.anchors[0].ref, `nop-code:bean:${req.title}`);
      assert.equal(req.anchors[0].confidence, 'heuristic'); // absent + heuristic, pinned
      assert.equal(req.anchors[0].graphFingerprint, undefined); // absent mode
      const impl = req.links.find((l) => l.type === 'implements');
      assert.ok(impl, 'requirement carries the implements anchor leg');
      assert.equal(impl.to, `nop-code:bean:${req.title}`);
      // sha provenance: contentHash = sha256 of the fixture java source bytes
      const javaBytes = readFileSync(path.join(fx.erp, req.provenance.sourcePath));
      assert.equal(
        req.provenance.contentHash,
        createHash('sha256').update(javaBytes).digest('hex'),
      );
      const body = JSON.parse(req.body);
      assert.equal(body.anchorConvention.includes('NOT a nop-code'), true);
    }

    // derived-from: model (design) → requirement, resolved at write time
    const models = store.list({ type: 'design' });
    assert.equal(models.length, 2);
    for (const model of models) {
      const df = model.links.find((l) => l.type === 'derived-from');
      assert.ok(df, 'model carries derived-from');
      assert.equal(df.resolved, true, 'derived-from resolves against the existing requirement');
      assert.match(df.to, /^ko_[0-9a-f]{32}$/);
    }

    // double verifies on test-results
    const results = store.list({ type: 'test-result' });
    assert.equal(results.length, 2);
    for (const tr of results) {
      const verifies = tr.links.filter((l) => l.type === 'verifies');
      assert.equal(verifies.length, 2, 'double verifies (requirement ko id + anchor ref)');
      const toKo = verifies.find((l) => l.to.startsWith('ko_'));
      const toAnchor = verifies.find((l) => l.to.startsWith('nop-code:bean:'));
      assert.ok(toKo && toAnchor);
      assert.equal(toKo.resolved, true);
      assert.equal(tr.provenance.contentHash, first.dJsonSha256);
    }

    // chain: every requirement implemented (degraded anchor counts) + verified
    for (const req of reqs) {
      const chain = await traceabilityChain(store, req.id);
      assert.equal(chain.coverage.implemented, true, `implemented: ${req.title}`);
      assert.equal(chain.coverage.verified, true, `verified: ${req.title}`);
      assert.ok(
        chain.chain.some((leg) => leg.leg === 'implements'),
        'chain carries the implements leg',
      );
      assert.ok(chain.gaps.some((g) => g.kind === 'degraded-anchor'), 'absent-mode gap present');
      assert.equal(chain.fingerprintState, 'absent');
    }

    // dedup: identical re-run mints nothing
    const second = await ingestStateMachineChain({
      store,
      erpRoot: fx.erp,
      failsetPath: fx.failsetPath,
      reconcilePath: fx.reconcilePath,
      capturedAt: '2099-01-01T00:00:00.000Z', // capturedAt is excluded from identity
      dShaPrefix: new RegExp(`^${fx.capturedSha.slice(0, 8)}`),
      expectedBeans: fx.beans.length,
      handwrittenHosts: [
        {
          file: 'state-machines/fixture-handwritten.fsm.xml',
          bean: fx.beans[0].bean,
          note: 'fixture handwritten host mapping',
        },
      ],
    });
    assert.equal(second.minted, 0);
    assert.equal(second.deduped, first.minted);
    assert.equal(store.list({ type: 'requirement' }).length, 2);
  } finally {
    store.close();
  }
});

test('WI15 ingest: helper parsing and host mapping table', () => {
  const header = parseGeneratedHeader(
    `<!-- provenance: dynamic (erp-state-machine-guard-table/1 D.json sha256=${'a'.repeat(64)}) -->\n<!-- edges: inferred -->\n<!-- final: inferred -->\n<state-machine/>`,
  );
  assert.equal(header.provenance, 'dynamic');
  assert.equal(header.edgesInferred, true);
  assert.equal(header.finalInferred, true);
  assert.equal(HANDWRITTEN_MODEL_HOSTS.length, 4);
  assert.ok(
    HANDWRITTEN_MODEL_HOSTS.every((h) => h.bean.startsWith('app.erp.')),
    'host mapping table maps each handwritten model to its erp host bean',
  );
});

test('WI15 ingest: guard-table sha drift refuses registration', async () => {
  const fx = buildFixture();
  const dbDir = mkdtempSync(path.join(tmpdir(), 'wi15-db-drift-'));
  const store = openKnowledgeStore(
    path.join(dbDir, 'k.sqlite'),
    path.join(dbDir, 'blobs'),
  );
  try {
    // corrupt the guard table so its sha no longer matches the pinned prefix
    const dJson = path.join(fx.erp, '_tmp', 'guard-table', 'D.json');
    writeFileSync(dJson, readFileSync(dJson, 'utf8').replace('"fixture"', '"drift"'));
    await assert.rejects(
      () =>
        ingestStateMachineChain({
          store,
          erpRoot: fx.erp,
          failsetPath: fx.failsetPath,
          reconcilePath: fx.reconcilePath,
        }),
      /guard table drift/,
    );
    assert.equal(store.list({ type: 'requirement' }).length, 0, 'nothing registered on drift');
  } finally {
    store.close();
  }
});

test('WI15 ingest: java source path resolution misses loudly', () => {
  const fx = buildFixture();
  assert.throws(() => javaSourcePath(fx.erp, 'app.erp.x.service.statemachine.Nope', 'x'), /not found/);
});
