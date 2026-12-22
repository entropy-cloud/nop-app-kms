// tests/check-results.test.ts — M-K6 Phase 1: check-report / main MC findings
// objectization, identity stability (audit-mk5 P1 lesson), defensive re-validation, dedup.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import {
  CHECK_REPORT_STATUSES,
  DEFAULT_MC_TOOL,
  DEFAULT_REPORT_TOOL,
  checkResultContentHash,
  checkReportObjectInput,
  loadCheckReport,
  loadConsistencyFindings,
  mcFindingObjectInput,
  modelChecksFor,
  type CheckResultContent,
} from '../src/check-results.ts';

function writeReport(dir: string, opts: { generated?: string; file?: string } = {}): string {
  const file = path.join(dir, 'report.json');
  writeFileSync(
    file,
    JSON.stringify({
      _generated: opts.generated ?? 'DO NOT EDIT — marker v1',
      models: [
        {
          file: opts.file ?? 'state-machines/demo.fsm.xml',
          bean: 'demo',
          states: 3,
          transitions: 4,
          checks: [
            { id: 'C0 initial 指向已声明状态', label: 'C0 initial', status: 'PASS', detail: '' },
            {
              id: 'P2 无死锁',
              label: 'P2',
              status: 'VACUOUS-BY-CONSTRUCTION',
              detail: 'inferred-final',
            },
            { id: 'P3 终态封闭', label: 'P3', status: 'NOT-APPLICABLE', detail: '' },
            { id: 'P4 无困局', label: 'P4', status: 'FAIL', detail: '[A,B]' },
            { id: 'bad-status', label: 'bad', status: 'MAYBE', detail: '' },
          ],
        },
        {
          file: 'state-machines/nobean.fsm.xml',
          states: 1,
          transitions: 1,
          checks: [{ id: 'C0', label: 'C0', status: 'PASS', detail: '' }],
        },
      ],
      summary: { total: 2, pass: 2, fail: 1, na: 1, vacuous: 1 },
    }) + '\n',
  );
  return file;
}

/** main native shape: JSON, findings is a KEYED OBJECT {MC-01: [...], ...}. */
function writeFindings(dir: string, opts: { generatedAt?: string } = {}): string {
  const file = path.join(dir, 'consistency-report.json');
  writeFileSync(
    file,
    JSON.stringify({
      tool: { name: 'check-model-consistency', version: '1.0.0' },
      generatedAt: opts.generatedAt ?? '2026-12-20T00:00:00.000Z',
      coverage: { bizObjEntities: 1 },
      checkCounts: { 'MC-01': 3, 'MC-02': 0 },
      findings: {
        'MC-01': [
          {
            check: 'MC-01',
            severity: 'warn',
            code: 'label-mismatch',
            message: 'DemoOrder.x: view label "x" vs xmeta displayName "x-old"',
            backlinks: [
              {
                file: 'module-demo/views/DemoOrder_main.view.xml',
                entity: 'app.demo.DemoOrder',
                field: 'x',
                surface: 'grid',
              },
              {
                file: 'module-demo/meta/DemoOrder.xmeta',
                entity: 'app.demo.DemoOrder',
                field: 'x',
                layer: 'base',
              },
            ],
          },
          {
            check: 'MC-01',
            severity: 'error',
            code: 'unknown-view-field',
            message: 'view field "y" has no xmeta prop',
            backlinks: [],
          },
          {
            check: 'MC-01',
            severity: 'warn',
            code: 'label-mismatch',
            message: 'DemoOrder.z: label drift',
            backlinks: [
              { file: 'module-demo/views/DemoOrder_main.view.xml', entity: 'app.demo.DemoOrder' },
            ],
          },
        ],
        'MC-02': [],
        // a check group whose row carries a closed-union violation
        'MC-03': [
          {
            check: 'MC-03',
            severity: 'critical',
            code: 'not-a-scale',
            message: 'not a closed-union severity',
            backlinks: [],
          },
        ],
      },
    }) + '\n',
  );
  return file;
}

void test('check-report four-state objectization: all four statuses indexed verbatim, VACUOUS never folded to PASS', () => {
  const file = writeReport(mkdtempSync(path.join(tmpdir(), 'k6-p1-')));
  const report = loadCheckReport(file);
  assert.equal(report.models.length, 1); // nobean model skipped whole
  assert.deepEqual(
    report.models[0].checks.map((c) => c.status),
    ['PASS', 'VACUOUS-BY-CONSTRUCTION', 'NOT-APPLICABLE', 'FAIL'],
  );
  const input = checkReportObjectInput(
    report.models[0],
    report.models[0].checks[1],
    DEFAULT_REPORT_TOOL,
  );
  assert.equal(input.type, 'model-check-result');
  assert.equal(input.status, 'accepted');
  assert.match(input.body, /status: VACUOUS-BY-CONSTRUCTION/);
  const anchor = input.anchors?.[0];
  assert.equal(anchor?.kind, 'resource-path');
  assert.equal(anchor.ref, 'vfs:state-machines/demo.fsm.xml');
});

void test('defensive re-validation: bad rows skipped with reasons, never dropped silently', () => {
  const file = writeReport(mkdtempSync(path.join(tmpdir(), 'k6-skip-')));
  const report = loadCheckReport(file);
  assert.equal(report.models.length, 1);
  const reasons = report.skipped.map((s) => s.reason);
  assert.ok(reasons.some((r) => r.includes("unknown status 'MAYBE'")));
  assert.ok(reasons.some((r) => r.includes('bean must be a non-empty string')));
  // structural garbage throws
  const dir = mkdtempSync(path.join(tmpdir(), 'k6-bad-'));
  const junk = path.join(dir, 'junk.json');
  writeFileSync(junk, '{"nope": true}\n');
  assert.throws(() => loadCheckReport(junk), /expected a models list/);
  writeFileSync(junk, 'not json\n');
  assert.throws(() => loadCheckReport(junk), /invalid JSON/);
});

void test('MC findings (keyed JSON container): native error|warn scale verbatim, backlink qualifiers on body lines', () => {
  const file = writeFindings(mkdtempSync(path.join(tmpdir(), 'k6-mc-')));
  const loaded = loadConsistencyFindings(file);
  assert.equal(loaded.findings.length, 3);
  assert.deepEqual(
    loaded.skipped.map((s) => s.id),
    ['MC-03'],
  );
  assert.equal(loaded.generatedAt, '2026-12-20T00:00:00.000Z');
  const input = mcFindingObjectInput(loaded.findings[0], DEFAULT_MC_TOOL);
  assert.equal(input.type, 'model-check-result');
  assert.match(input.body, /status: warn/);
  assert.match(input.body, /code: label-mismatch/);
  // ObjectAnchor has no entity/field slots: qualifiers live on the backlink body lines
  assert.match(
    input.body,
    /backlink: vfs:module-demo\/views\/DemoOrder_main\.view\.xml # entity=app\.demo\.DemoOrder; field=x; surface=grid/,
  );
  assert.match(
    input.body,
    /backlink: vfs:module-demo\/meta\/DemoOrder\.xmeta # entity=app\.demo\.DemoOrder; field=x; layer=base/,
  );
  assert.deepEqual(
    input.anchors?.map((a) => a.ref),
    ['vfs:module-demo/views/DemoOrder_main.view.xml', 'vfs:module-demo/meta/DemoOrder.xmeta'],
  );
  // detail is the message only — backlink lines sit in the meta block
  assert.equal(
    input.body.split('\n\n')[1],
    'DemoOrder.x: view label "x" vs xmeta displayName "x-old"',
  );
  const noBacklinks = mcFindingObjectInput(loaded.findings[1], DEFAULT_MC_TOOL);
  assert.match(noBacklinks.title, /^MC-01 :: MC-01\/unknown-view-field/);
});

void test('flat findings list is accepted as a compatible extension of the keyed container', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'k6-flat-'));
  const file = path.join(dir, 'flat.json');
  writeFileSync(
    file,
    JSON.stringify({
      findings: [
        {
          check: 'MC-05',
          severity: 'error',
          code: 'crud-insert-contradiction',
          message: 'm',
          backlinks: [],
        },
      ],
    }),
  );
  const loaded = loadConsistencyFindings(file);
  assert.equal(loaded.findings.length, 1);
  assert.equal(loaded.findings[0].severity, 'error');
});

void test('mk5c: info severity findings ingest without skip (additive enum widening)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'k6-info-'));
  const file = path.join(dir, 'info.json');
  writeFileSync(
    file,
    JSON.stringify({
      generatedAt: '2026-12-21T00:00:00Z',
      findings: {
        'MC-01': [
          {
            check: 'MC-01',
            severity: 'info',
            code: 'custom-view-field',
            message: 'custom col',
            backlinks: [
              { file: 'module-demo/views/DemoOrder_main.view.xml', entity: 'app.demo.DemoOrder' },
            ],
          },
          {
            check: 'MC-01',
            severity: 'info',
            code: 'label-substring-mismatch',
            message: 'substring',
            backlinks: [],
          },
        ],
        'MC-05': [
          {
            check: 'MC-05',
            severity: 'info',
            code: 'audit-update-info',
            message: 'audit allowlist',
            backlinks: [],
          },
        ],
      },
    }) + '\n',
  );
  const loaded = loadConsistencyFindings(file);
  assert.equal(loaded.skipped.length, 0, `no skips: ${JSON.stringify(loaded.skipped)}`);
  assert.equal(loaded.findings.length, 3);
  assert.deepEqual(
    loaded.findings.map((f) => f.severity),
    ['info', 'info', 'info'],
  );
  const store = openKnowledgeStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
  let minted = 0;
  for (const f of loaded.findings) {
    const { created } = store.put(mcFindingObjectInput(f, DEFAULT_MC_TOOL));
    if (created) minted++;
  }
  assert.equal(minted, 3);
  store.close();
});

void test('identity stability: two runs differing only in report metadata mint the SAME ids', () => {
  const dir1 = mkdtempSync(path.join(tmpdir(), 'k6-id1-'));
  const dir2 = mkdtempSync(path.join(tmpdir(), 'k6-id2-'));
  const r1 = loadCheckReport(
    writeReport(dir1, { generated: 'marker run 1', file: 'state-machines/demo.fsm.xml' }),
  );
  const r2 = loadCheckReport(
    writeReport(dir2, {
      generated: 'marker run 2 — different',
      file: 'state-machines/demo.fsm.xml',
    }),
  );
  assert.notEqual(r1.contentHash, r2.contentHash); // artifact bytes differ
  const f1 = loadConsistencyFindings(writeFindings(dir1, { generatedAt: '2026-12-20T01:00:00Z' }));
  const f2 = loadConsistencyFindings(writeFindings(dir2, { generatedAt: '2026-12-20T02:03:04Z' }));
  const store = openKnowledgeStore(path.join(dir1, 'ko.sqlite'), path.join(dir1, 'blobs'));
  let minted = 0;
  for (const [report, findings] of [
    [r1, f1],
    [r2, f2],
  ] as const) {
    for (const model of report.models)
      for (const check of model.checks) {
        const { created } = store.put(checkReportObjectInput(model, check, DEFAULT_REPORT_TOOL));
        if (created) minted++;
      }
    for (const finding of findings.findings) {
      const { created } = store.put(mcFindingObjectInput(finding, DEFAULT_MC_TOOL));
      if (created) minted++;
    }
  }
  // exactly the distinct content results: 4 checks + 3 findings, minted ONCE across both cycles
  assert.equal(minted, 7);
  assert.equal(store.list({ type: 'model-check-result' }).length, 7);
  store.close();
});

void test('real content change mints a new id; backlink qualifier change is a content change too', () => {
  const base: CheckResultContent = {
    tool: DEFAULT_REPORT_TOOL,
    source: 'check-report',
    model: 'demo',
    checkId: 'P4',
    status: 'FAIL',
    detail: '[A,B]',
    modelFile: 'state-machines/demo.fsm.xml',
    states: 3,
    transitions: 4,
    anchors: ['vfs:state-machines/demo.fsm.xml'],
  };
  const changed: CheckResultContent = { ...base, status: 'PASS' };
  assert.notEqual(checkResultContentHash(base), checkResultContentHash(changed));
  assert.equal(checkResultContentHash(base), checkResultContentHash({ ...base }));
  const mcBase: CheckResultContent = {
    ...base,
    source: 'mc-findings',
    model: 'app.demo.DemoOrder',
    checkId: 'MC-01/label-mismatch',
    status: 'warn',
    detail: 'label drift',
    modelFile: '',
    states: null,
    transitions: null,
    code: 'label-mismatch',
    backlinkLines: ['backlink: vfs:a.view.xml # entity=E; field=x'],
    anchors: ['vfs:a.view.xml'],
  };
  assert.notEqual(
    checkResultContentHash(mcBase),
    checkResultContentHash({
      ...mcBase,
      backlinkLines: ['backlink: vfs:a.view.xml # entity=E; field=y'],
    }),
  );
});

void test('query face: filters by tool/status/model; counts reflect the pre-status-filter set; empty is honest', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'k6-q-'));
  const report = loadCheckReport(writeReport(dir));
  const findings = loadConsistencyFindings(writeFindings(dir));
  const store = openKnowledgeStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
  for (const model of report.models)
    for (const check of model.checks)
      store.put(checkReportObjectInput(model, check, DEFAULT_REPORT_TOOL));
  for (const finding of findings.findings)
    store.put(mcFindingObjectInput(finding, DEFAULT_MC_TOOL));

  const all = modelChecksFor(store);
  assert.equal(all.total, 7);
  assert.equal(all.counts['PASS'], 1);
  assert.equal(all.counts['FAIL'], 1);
  assert.equal(all.counts['VACUOUS-BY-CONSTRUCTION'], 1);
  assert.equal(all.counts['NOT-APPLICABLE'], 1);
  assert.equal(all.counts['error'], 1);
  assert.equal(all.counts['warn'], 2);

  const fails = modelChecksFor(store, { status: 'FAIL' });
  assert.equal(fails.total, 1);
  assert.equal(fails.checks[0].model, 'demo');
  const errors = modelChecksFor(store, { status: 'error' });
  assert.equal(errors.total, 1);
  assert.equal(errors.checks[0].sourceFormat, 'mc-findings');
  // MC severities are never folded into proof verdicts: no error hides under FAIL
  assert.equal(modelChecksFor(store, { status: 'error' }).checks[0].status, 'error');

  const byModel = modelChecksFor(store, { model: 'app.demo.DemoOrder' });
  assert.equal(byModel.total, 2);
  const byTool = modelChecksFor(store, {
    tool: DEFAULT_REPORT_TOOL,
    status: 'VACUOUS-BY-CONSTRUCTION',
  });
  assert.equal(byTool.total, 1);
  assert.ok(byTool.checks[0].detail.includes('inferred-final'));

  // unknown status / un-ingested tool / absent store: honest empty envelope
  assert.equal(modelChecksFor(store, { status: 'PASS-ISH' }).total, 0);
  assert.equal(modelChecksFor(store, { tool: 'no-such-tool' }).total, 0);
  const empty = modelChecksFor(null);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.checks, []);
  store.close();
});

void test('closed unions pin the native scales verbatim', () => {
  assert.deepEqual(
    [...CHECK_REPORT_STATUSES],
    ['PASS', 'FAIL', 'NOT-APPLICABLE', 'VACUOUS-BY-CONSTRUCTION'],
  );
});
