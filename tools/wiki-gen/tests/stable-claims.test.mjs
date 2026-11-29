// tests/stable-claims.test.mjs — claim keys derived from page path + normalized
// statement, evidence versions, sparse confirm/revise/retract rulings and a
// two-revision fixture that changes one clause.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyClaims } from '../lib/claims.mjs';
import { claimKeyFor, normalizeStatement, runFinish } from '../lib/finish.mjs';
import { buildInitialState, buildPlan } from '../lib/plan.mjs';
import { readWikiState } from '../lib/state.mjs';
import { parseYaml } from '../lib/yaml.mjs';

const fixtureRoot = fileURLToPath(new URL('./fixtures/claims', import.meta.url));
const PAGE_ONE = 'analyzed://claims-target/pdf-page-1#chars=0-100';
const PAGE_TWO = 'analyzed://claims-target/pdf-page-2#chars=0-100';

function syntheticScan() {
  return {
    version: 1,
    shape: 'corpus',
    sourceKind: 'pdf-corpus',
    entries: [
      { id: 'alpha', path: PAGE_ONE, role: 'chapter', evidenceSurface: 'pdf-corpus', fingerprint: 'a'.repeat(64) },
      { id: 'beta', path: PAGE_TWO, role: 'mechanism', evidenceSurface: 'pdf-corpus', fingerprint: 'b'.repeat(64) },
    ],
    gaps: [],
  };
}

async function tempCorpus(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'wg-stable-claims-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'claims-target', 'conversion'), { recursive: true });
  await mkdir(path.join(root, 'wiki', 'target'), { recursive: true });
  return { root, wiki: path.join(root, 'wiki', 'target') };
}

async function setRevision(root, revision) {
  const source = revision === 'v3'
    ? null
    : path.join(fixtureRoot, revision, 'claims-target', 'conversion', 'full.md');
  const text = source
    ? await readFile(source, 'utf8')
    : (await readFile(path.join(fixtureRoot, 'v2', 'claims-target', 'conversion', 'full.md'), 'utf8'))
      .replace('The gate opens a rework queue on error.', 'The gate opens a work queue on error.');
  await writeFile(path.join(root, 'claims-target', 'conversion', 'full.md'), text, 'utf8');
}

async function generate(root, wiki, runId, { fresh = true } = {}) {
  const scan = syntheticScan();
  const plan = fresh ? buildPlan(scan, 'corpus', true) : null;
  const state = fresh ? buildInitialState(scan, plan) : await readWikiState(wiki);
  const activePlan = plan ?? buildPlan(scan, 'corpus', true);
  return runFinish({
    wikiDir: wiki,
    plan: fresh ? activePlan : {
      ...activePlan,
      pages: activePlan.pages.map((page) => ({ ...page, fingerprint: `${runId}-${page.path}` })),
    },
    state,
    corpusRoot: root,
    runId,
  });
}

async function readClaims(wiki) {
  return parseYaml(await readFile(path.join(wiki, 'claims.yaml'), 'utf8')).claims;
}

test('claimKeyFor is a stable safe hash of page path plus normalized statement', () => {
  const first = claimKeyFor('pages/alpha.md', 'The gate  opens a queue.');
  assert.match(first, /^claim-[0-9a-f]{16}$/);
  assert.equal(first, claimKeyFor('pages/alpha.md', '  The gate opens a queue.\n'));
  assert.equal(normalizeStatement(' a   b\t c '), 'a b c');
  assert.notEqual(first, claimKeyFor('pages/beta.md', 'The gate opens a queue.'));
  assert.notEqual(first, claimKeyFor('pages/alpha.md', 'A different statement.'));
});

test('two revisions: unchanged claims keep keys and evidence versions; changed clause is stale', async (t) => {
  const v1 = await tempCorpus(t);
  const v2 = await tempCorpus(t);
  await setRevision(v1.root, 'v1');
  await setRevision(v2.root, 'v2');
  await generate(v1.root, v1.wiki, 'rev1');
  await generate(v2.root, v2.wiki, 'rev2');
  const before = await readClaims(v1.wiki);
  const after = await readClaims(v2.wiki);

  assert.deepEqual(before.map((claim) => claim.claimKey), after.map((claim) => claim.claimKey));
  assert.equal(before.length, 2);
  assert.equal(before[0].evidence[0].textHash, after[0].evidence[0].textHash);
  assert.notEqual(before[1].evidence[0].textHash, after[1].evidence[0].textHash);
  assert.match(after[0].evidence[0].textHash, /^[0-9a-f]{64}$/);

  // The unchanged clause keeps its claim identity AND its evidence version;
  // checking the v1 ledger against v2 finds exactly the changed clause stale.
  const result = await verifyClaims({ wikiDir: v1.wiki, corpusRoot: v2.root });
  const byKey = Object.fromEntries(result.results.map((claim) => [claim.claimKey, claim]));
  assert.deepEqual(Object.keys(byKey), before.map((claim) => claim.claimKey));
  assert.equal(byKey[before[0].claimKey].outcome, 'verified');
  assert.equal(byKey[before[1].claimKey].outcome, 'stale-unruled');
  assert.equal(byKey[before[1].claimKey].versionDifference.field, 'textHash');
  assert.equal(byKey[before[1].claimKey].versionDifference.stored, before[1].evidence[0].textHash);
  assert.equal(byKey[before[1].claimKey].versionDifference.current, after[1].evidence[0].textHash);
  assert.equal(result.exitCode, 2);

  await mkdir(path.join(v1.wiki, 'decisions'), { recursive: true });
  await writeFile(
    path.join(v1.wiki, 'decisions', `claim-ruling-${before[1].claimKey}.yaml`),
    'status: confirm\nreviewer: human\n',
    'utf8',
  );
  const confirmed = await verifyClaims({ wikiDir: v1.wiki, corpusRoot: v2.root });
  assert.equal(confirmed.exitCode, 0);
  assert.equal(confirmed.results.find((claim) => claim.claimKey === before[1].claimKey).outcome, 'ruled-confirmed');
  assert.deepEqual(confirmed.results.find((claim) => claim.claimKey === before[0].claimKey).statement, after[0].statement);
});

test('confirm/revise/retract are settled rulings; an unknown status still exits 2', async (t) => {
  const { root: rootV1, wiki } = await tempCorpus(t);
  const { root: rootV2 } = await tempCorpus(t);
  await setRevision(rootV1, 'v1');
  await setRevision(rootV2, 'v2');
  await generate(rootV1, wiki, 'rev1');
  const claims = await readClaims(wiki);
  const staleKey = claims[1].claimKey;
  const decision = path.join(wiki, 'decisions', `claim-ruling-${staleKey}.yaml`);
  await mkdir(path.join(wiki, 'decisions'), { recursive: true });

  // Check the v1 ledger against v2 without rewriting generated artifacts.
  const before = await verifyClaims({ wikiDir: wiki, corpusRoot: rootV2 });
  assert.equal(before.exitCode, 2);
  assert.equal(before.results[1].outcome, 'stale-unruled');

  for (const [status, expected] of [
    ['confirm', 'ruled-confirmed'],
    ['revise', 'ruled-revised'],
    ['retract', 'ruled-retracted'],
  ]) {
    await writeFile(decision, `status: ${status}\nreviewer: human\n`, 'utf8');
    const result = await verifyClaims({ wikiDir: wiki, corpusRoot: rootV2 });
    assert.equal(result.results[1].outcome, expected);
    assert.equal(result.exitCode, 0);
  }

  await writeFile(decision, 'status: maybe\nreviewer: human\n', 'utf8');
  const invalid = await verifyClaims({ wikiDir: wiki, corpusRoot: rootV2 });
  assert.equal(invalid.results[1].outcome, 'stale-unruled');
  assert.equal(invalid.exitCode, 2);
  assert.ok(invalid.findings.some((finding) => finding.code === 'EV003'));
});

test('a changed clause retains the old ruled claim as stale with a version difference', async (t) => {
  const { root, wiki } = await tempCorpus(t);
  await setRevision(root, 'v1');
  await generate(root, wiki, 'rev1');
  const before = await readClaims(wiki);
  assert.equal(before.length, 2);

  await setRevision(root, 'v3');
  await generate(root, wiki, 'rev2', { fresh: false });
  const after = await readClaims(wiki);
  const stale = after.find((claim) => claim.status === 'stale');
  assert.ok(stale, 'the superseded claim is retained as stale');
  assert.equal(stale.versionDifferences.length, 1);
  assert.equal(stale.versionDifferences[0].field, 'textHash');
  assert.ok(stale.supersededBy, 'the stale claim points at its replacement');
  assert.ok(after.some((claim) => claim.claimKey === stale.supersededBy));
  assert.equal(claimKeyFor(stale.page, stale.statement), stale.claimKey);

  const result = await verifyClaims({ wikiDir: wiki, corpusRoot: root });
  assert.equal(result.results.find((claim) => claim.claimKey === stale.claimKey).outcome, 'stale-unruled');
});
