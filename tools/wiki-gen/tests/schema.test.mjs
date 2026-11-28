// tests/schema.test.mjs — YAML subset parser round-trip and artifact schema gates.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseYaml, stringifyYaml } from '../lib/yaml.mjs';
import {
  TRUST_STATES,
  validatePlan,
  validateWikiState,
  isLockedPagePath,
} from '../lib/schema.mjs';

const defective = fileURLToPath(new URL('./fixtures/defective', import.meta.url));
const clean = fileURLToPath(new URL('./fixtures/clean', import.meta.url));

const readYaml = async (dir, name) => parseYaml(await readFile(`${dir}/${name}`, 'utf8'));

function planDoc(overrides = {}) {
  return {
    version: 1,
    pages: [{ path: 'pages/a.md', role: 'chapter', evidenceSurface: 'pdf-corpus' }],
    ...overrides,
  };
}

function stateDoc(overrides = {}) {
  return {
    version: 1,
    sourceKernel: '1'.repeat(64),
    compileKey: 'a'.repeat(64),
    pages: [{
      path: 'pages/a.md',
      inputs: ['source-a'],
      fingerprints: { 'source-a': 'b'.repeat(64) },
      pageVersion: 1,
      completedBy: 'tester',
      completedRunId: 'run-1',
      trust: 'draft',
    }],
    ...overrides,
  };
}

test('parseYaml reads the supported subset: nested maps, lists, quotes, booleans, numbers, comments', () => {
  const doc = parseYaml(`
version: 1 # inline comment
enabled: true
disabled: false
missing: null
quoted: "a: b"
single: 'it''s fine'
inputs: [a, b, 3]
pages:
  - path: pages/a.md # a page
    role: chapter
    fingerprints:
      a: aaaa
  - path: pages/b.md
    role: module
`);
  assert.equal(doc.version, 1);
  assert.equal(doc.enabled, true);
  assert.equal(doc.disabled, false);
  assert.equal(doc.missing, null);
  assert.equal(doc.quoted, 'a: b');
  assert.equal(doc.single, "it's fine");
  assert.deepEqual(doc.inputs, ['a', 'b', 3]);
  assert.deepEqual(doc.pages, [
    { path: 'pages/a.md', role: 'chapter', fingerprints: { a: 'aaaa' } },
    { path: 'pages/b.md', role: 'module' },
  ]);
});

test('stringifyYaml -> parseYaml round-trips artifacts byte-semantically', () => {
  const value = {
    version: 1,
    sourceKernel: '1'.repeat(64),
    flags: { enabled: true, missing: null },
    inputs: [1, 2],
    pages: [
      { path: 'pages/a.md', role: 'chapter', trust: 'reviewed' },
      { path: 'pages/b.md', role: 'topic', trust: 'draft' },
    ],
  };
  assert.deepEqual(parseYaml(stringifyYaml(value)), value);
});

test('validatePlan: accepts both fixture PLAN files and the design artifact shape', async () => {
  for (const dir of [defective, clean]) {
    assert.equal(validatePlan(await readYaml(dir, 'PLAN.yaml')).valid, true, dir);
  }
  assert.equal(validatePlan(planDoc({ pageBudget: 8 })).valid, true);
});

test('validatePlan: rejects duplicate, escaping and absolute paths', () => {
  const duplicate = planDoc({ pages: [
    { path: 'pages/a.md', role: 'chapter', evidenceSurface: 'pdf-corpus' },
    { path: 'pages/a.md', role: 'topic', evidenceSurface: 'git-repo' },
  ] });
  assert.equal(validatePlan(duplicate).valid, false);
  assert.ok(validatePlan(duplicate).errors.some((e) => e.includes('duplicate')));
  for (const bad of ['../secret.md', 'pages/../secret.md', '/abs/page.md', 'C:\\wiki\\page.md', 'pages//a.md']) {
    assert.equal(isLockedPagePath(bad), false, bad);
    assert.equal(validatePlan(planDoc({ pages: [{ path: bad, role: 'chapter', evidenceSurface: 'x' }] })).valid, false, bad);
  }
});

test('validatePlan: rejects missing role/evidenceSurface, unknown role and bad pageBudget', () => {
  for (const mutate of [
    (p) => { delete p.pages[0].role; },
    (p) => { delete p.pages[0].evidenceSurface; },
    (p) => { p.pages[0].role = 'fiction'; },
    (p) => { p.pageBudget = 0; },
    (p) => { p.pages = []; },
  ]) {
    const doc = planDoc();
    mutate(doc);
    assert.equal(validatePlan(doc).valid, false);
  }
});

test('validateWikiState: accepts all trust states and rejects unknown trust / missing fields', () => {
  for (const trust of TRUST_STATES) assert.equal(validateWikiState(stateDoc({ pages: [{ ...stateDoc().pages[0], trust }] })).valid, true, trust);
  const badTrust = stateDoc({ pages: [{ ...stateDoc().pages[0], trust: 'voted' }] });
  assert.equal(validateWikiState(badTrust).valid, false);
  for (const field of ['version', 'sourceKernel', 'compileKey', 'pages', 'inputs', 'fingerprints', 'pageVersion', 'completedBy', 'completedRunId', 'trust']) {
    const doc = structuredClone(stateDoc());
    if (['inputs', 'fingerprints', 'pageVersion', 'completedBy', 'completedRunId', 'trust'].includes(field)) delete doc.pages[0][field];
    else delete doc[field];
    assert.equal(validateWikiState(doc).valid, false, field);
  }
});
