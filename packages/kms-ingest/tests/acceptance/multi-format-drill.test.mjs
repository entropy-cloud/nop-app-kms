// tests/acceptance/multi-format-drill.test.mjs - the fast subset of the WI24
// final acceptance drill. It runs by default (no MULTI_FORMAT_ACCEPTANCE gate):
// `md`, `doc` and the html refusal are fast, need no nop-cli and exercise the
// same harness as the full run: upload -> wait -> ZIP download -> artifact
// inspection against the WI21 goldens.
//
// The full 11-format drill is env-gated because it spawns nop-cli/Java:
//   MULTI_FORMAT_ACCEPTANCE=1 node packages/kms-ingest/tests/acceptance/multi-format-drill.mjs \
//     --report /tmp/wi24-report.json

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DRILL_ROWS,
  DrillError,
  assertRowPredicate,
  assertRowShape,
  runDrill,
  selectRows,
} from './multi-format-drill.mjs';

test('row selection uses path-segment globs and rejects an empty match', () => {
  assert.deepEqual(
    selectRows('md,doc,html').map((row) => row.key),
    ['doc/47304', 'md/custom-dsl', 'html/flex-layout'],
  );
  // `*` never crosses a segment, so doc/* cannot match docx/requirements.
  assert.deepEqual(
    selectRows('doc/*').map((row) => row.key),
    ['doc/47304'],
  );
  assert.equal(selectRows('').length, DRILL_ROWS.length);
  assert.throws(() => selectRows('nope/*'), (error) => error instanceof DrillError && error.code === 'selector');
});

test('a row that does not match its expected outcome fails with its artifacts path', () => {
  const sample = {
    format: 'md',
    id: 'custom-dsl',
    input: 'fixtures/md/custom-dsl.md',
    outcome: 'converted',
    httpStatus: 200,
    code: null,
    artifacts: {
      fullMdSha256: 'a'.repeat(64),
      outlineSha256: 'b'.repeat(64),
      manifestSha256: 'c'.repeat(64),
      outlineEntries: 3,
      assets: { count: 0, names: [] },
      summaryChars: 42,
      documentFields: {
        target: 'custom-dsl',
        sourceFormat: 'md',
        converter: { engine: 'identity', version: '1' },
        assetCount: 0,
        summaryLength: 20,
      },
    },
    mermaid: { present: false, parseable: null, embeddedMatches: null, sourceLinked: null },
    evidencePath: '/tmp/wi24-evidence/md-custom-dsl.json',
  };
  assertRowShape(sample);
  assertRowPredicate(sample);

  const failures = [
    [{ ...sample, artifacts: { ...sample.artifacts, summaryChars: 0 } }, /summaryChars/],
    [{ ...sample, httpStatus: 415 }, /upload accepted/],
    [{ ...sample, artifacts: { ...sample.artifacts, documentFields: { ...sample.artifacts.documentFields, converter: null } } }, /documentFields.converter/],
    [{ ...sample, mermaid: { present: true, parseable: false, embeddedMatches: null, sourceLinked: null } }, /Mermaid artifact parses/],
  ];
  for (const [row, pattern] of failures) {
    assert.throws(
      () => assertRowPredicate(row),
      (error) => error instanceof DrillError && error.code === 'assertion' && pattern.test(error.message),
    );
  }
});

test(
  'the fast subset drills md, doc and the html refusal through the real service',
  { timeout: 300000 },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'wi24-fast-'));
    t.after(() => rm(root, { recursive: true, force: true }));

    const rows = selectRows('md,doc,html');
    const report = await runDrill({
      rows,
      workRoot: root,
      reportPath: path.join(root, 'report.json'),
      log: () => {},
    });

    assert.equal(report.ok, true);
    // The PDF row is skipped with its citation, never drilled.
    assert.equal(report.pdfRow.outcome, 'skipped');
    assert.equal(report.pdfRow.reason, 'accepted-by-2026-12-22-report');
    assert.equal(report.rows.length, rows.length);
    for (const row of report.rows) {
      assertRowShape(row);
      assertRowPredicate(row);
    }

    const refused = report.rows.find((row) => row.format === 'html');
    assert.equal(refused.outcome, 'refused');
    assert.equal(refused.httpStatus, 415);
    assert.equal(refused.code, 'nop.err.kms.ingest.invalid-content-type');
    assert.equal(refused.artifacts, null);

    const converted = report.rows.filter((row) => row.outcome === 'converted');
    assert.deepEqual(converted.map((row) => row.key ?? `${row.format}/${row.id}`).sort(), ['doc/47304', 'md/custom-dsl']);
    for (const row of converted) {
      assert.ok(row.artifacts.summaryChars > 0);
      // The WI21 golden of doc/47304 is an empty outline (one line, no
      // headings); every other converted row has entries. The drill asserts
      // exact golden equality live, and non-emptiness wherever the golden has
      // entries - the adjudication the acceptance report records.
      assert.equal(row.artifacts.outlineEntries, row.format === 'doc' ? 0 : 16);
      assert.deepEqual(row.mermaid, {
        present: false,
        parseable: null,
        embeddedMatches: null,
        sourceLinked: null,
      });
    }

    // The retrieval row needs the docx row, so this subset does not run it.
    assert.equal(report.retrieval, null);
  },
);
