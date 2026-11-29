// tests/bench.test.mjs — structural guard for the WI5 benchmark harness.
//
// It proves the baseline is auditable (every dimension has a cited openwiki
// source fact), every outcome is a machine rule over measured keys (no
// subjective judgment at report time), all ten scenarios are named, and the
// synthetic fixture set is present and valid. It never invokes the CLI; the
// harness itself records real command exit codes when it runs.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BASELINE,
  conditionsOf,
  evaluatePredicate,
  FACT_SOURCES,
  finalVerdict,
  MEASUREMENT_KEYS,
  OPENWIKI_FACTS,
  OPENWIKI_ROOT,
  SCENARIO_NAMES,
  scorecard,
} from '../bench.mjs';
import { loadSubdomains } from '../lib/taxonomy.mjs';
import { readPlan } from '../lib/state.mjs';
import { parseYaml } from '../lib/yaml.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/bench', import.meta.url));
const REQUIRED_DIMENSIONS = [
  'planning', 'page ownership', 'claim decisions', 'verification/fidelity',
  'finalization', 'failure handling', 'resumability', 'cost controls',
  'agent ergonomics', 'Java contract',
];
const ALLOWED_OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'includes', 'notIncludes']);
const CITATION = new RegExp(`^${OPENWIKI_ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^\\s:]+:\\d+(?:-\\d+)?`);

function conditionsIn(row) {
  return row.predicate.flatMap((rule) => conditionsOf(rule.when));
}

test('baseline has exactly ten named dimensions with cited openwiki facts', () => {
  assert.equal(BASELINE.length, 10);
  assert.deepEqual(BASELINE.map((row) => row.dimension), REQUIRED_DIMENSIONS);
  for (const row of BASELINE) {
    assert.ok(row.openwikiFact?.trim(), `${row.dimension}: empty openwiki fact`);
    assert.match(row.citation, CITATION, `${row.dimension}: missing file:line citation`);
    for (const one of row.citation.split(/,\s*/)) {
      assert.match(one, CITATION, `${row.dimension}: un-cited source in ${row.citation}`);
    }
  }
});

test('every baseline row has an objective surpass/tie/lose predicate', () => {
  for (const row of BASELINE) {
    assert.deepEqual(row.predicate.map((rule) => rule.outcome), ['surpass', 'tie', 'lose']);
    assert.equal(row.predicate.at(-1).when.default, true, `${row.dimension}: lose rule must be the default fallback`);
    for (const rule of row.predicate.slice(0, -1)) {
      const conditions = conditionsOf(rule.when);
      assert.ok(conditions.length > 0, `${row.dimension}/${rule.outcome}: empty rule`);
      for (const condition of conditions) {
        assert.ok(ALLOWED_OPS.has(condition.op), `${row.dimension}: unsupported op ${condition.op}`);
        assert.ok(typeof condition.key === 'string' && condition.key.length > 0);
        assert.ok(Object.hasOwn(MEASUREMENT_KEYS, condition.key) || MEASUREMENT_KEYS.includes(condition.key),
          `${row.dimension}: undeclared measurement key ${condition.key}`);
        if (condition.key.startsWith('openwiki.')) {
          assert.ok(Object.hasOwn(OPENWIKI_FACTS, condition.key), `${row.dimension}: unknown openwiki fact ${condition.key}`);
          assert.match(FACT_SOURCES[condition.key] ?? '', CITATION, `${condition.key}: fact has no source citation`);
        }
      }
    }
  }
});

/** Build measurements that make one rule match, then verify the evaluator. */
function measurementsFor(rule) {
  const measurements = { ...OPENWIKI_FACTS };
  for (const condition of conditionsOf(rule.when)) {
    const value = condition.value;
    const synthesized = {
      eq: value,
      neq: `${String(value)}-different`,
      gt: Number(value) + 1,
      gte: value,
      lt: Number(value) - 1,
      lte: value,
      includes: [value],
      notIncludes: [],
    }[condition.op];
    measurements[condition.key] = synthesized;
  }
  return measurements;
}

test('predicate rules are falsifiable: each outcome is reachable and the default loses', () => {
  for (const row of BASELINE) {
    for (const rule of row.predicate.slice(0, -1)) {
      assert.equal(evaluatePredicate(row, measurementsFor(rule)), rule.outcome,
        `${row.dimension}: ${rule.outcome} rule is not reachable`);
    }
    assert.equal(evaluatePredicate(row, {}), 'lose', `${row.dimension}: empty evidence must lose`);
  }
});

test('scorecard and final verdict are derived from measurements only', () => {
  const measurements = { ...OPENWIKI_FACTS };
  for (const row of BASELINE) {
    for (const rule of row.predicate.slice(0, -1)) {
      Object.assign(measurements, measurementsFor(rule));
    }
  }
  // Last surpass rule wins for rows whose rules were all applied above; the
  // important property here is completeness and allowed verdict vocabulary.
  const rows = scorecard(measurements);
  assert.equal(rows.length, 10);
  assert.ok(rows.every((row) => ['surpass', 'tie', 'lose'].includes(row.verdict)));
  const text = finalVerdict(rows);
  assert.match(text, /Measured tally: surpass \d+ \/ tie \d+ \/ lose \d+/);
  assert.match(text, /openwiki was \*\*not\*\* executed locally/);
});

test('all ten executable scenarios are declared', () => {
  assert.equal(SCENARIO_NAMES.length, 10);
  for (const name of [
    'end-to-end-drive', 'review-transition', 'crash-resume',
    'claim-stability-after-revision', 'transient-retry', 'cap-enforcement',
    'json-output', 'lint-warnings', 'evidence-mutation-detection',
    'status-projection',
  ]) {
    assert.ok(SCENARIO_NAMES.includes(name), `missing scenario ${name}`);
  }
});

test('synthetic bench fixtures are present and valid', async () => {
  const required = [
    'corpus/wiki-shape.yaml', 'corpus/evidence-surfaces.yaml',
    'corpus/chapter-list.yaml', 'corpus/subdomains.yaml',
    'corpus/chapters/01-overview.md', 'corpus/chapters/02-methods.md',
    'corpus/target-a/conversion/full.md',
    'corpus/wiki/target-a/PLAN.yaml', 'corpus/wiki/target-a/wiki-state.yaml',
    'revised-full.md',
  ];
  for (const relative of required) {
    const text = await readFile(path.join(fixtures, relative), 'utf8');
    assert.ok(text.trim().length > 0, `${relative} is empty`);
  }
  const taxonomy = await loadSubdomains(path.join(fixtures, 'corpus', 'subdomains.yaml'));
  const pages = taxonomy.subdomains[0].chapters[0].pages;
  assert.deepEqual(pages.map((page) => page.path), ['chapters/01-overview.md', 'chapters/02-methods.md']);
  assert.ok(pages.every((page) => page.instructions && page.relatedPages?.length === 1));
  const plan = await readPlan(path.join(fixtures, 'corpus', 'wiki', 'target-a'));
  assert.equal(plan.pages.length, 2);
  assert.ok(plan.pages.every((page) => page.input.includes('#chars=')), 'fixture PLAN must use byte anchors');

  const base = await readFile(path.join(fixtures, 'corpus', 'target-a', 'conversion', 'full.md'), 'utf8');
  const revised = await readFile(path.join(fixtures, 'revised-full.md'), 'utf8');
  assert.notEqual(base, revised, 'revision fixture must mutate the source');
  assert.equal(
    parseYaml(await readFile(path.join(fixtures, 'corpus', 'wiki-shape.yaml'), 'utf8')).shape,
    'corpus',
  );
});
