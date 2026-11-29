// tests/reconcile.test.mjs — sparse claim rulings applied by deterministic
// tools, read-only refusals, and evidence versions surfaced in review diffs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildReviewDiff } from '../lib/diff.mjs';
import {
  formatReconcileReport,
  reconcileClaims,
  RECONCILE_CODES,
} from '../lib/reconcile.mjs';
import { parseYaml } from '../lib/yaml.mjs';

const fixtureRoot = fileURLToPath(new URL('./fixtures/review/corpus', import.meta.url));
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const URI = 'analyzed://target-a/pdf-page-1#chars=0-98';
const QUOTE = 'The gateway accepts two source shapes: PDF corpus and repository.';

async function tempWiki(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'wg-reconcile-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(fixtureRoot, root, { recursive: true });
  return { root, wiki: path.join(root, 'wiki', 'target-a') };
}

async function claimsText(wiki) {
  return readFile(path.join(wiki, 'claims.yaml'), 'utf8');
}

test('confirm keeps stored text and leaves claims.yaml untouched', async (t) => {
  const { root, wiki } = await tempWiki(t);
  const before = await claimsText(wiki);
  const result = await reconcileClaims(wiki, {
    'claim-alpha': { status: 'confirm', reviewer: 'human' },
  }, { corpusRoot: root });
  assert.equal(result.ok, true);
  assert.equal(result.changed, 0);
  assert.equal(result.wrote, false);
  assert.deepEqual(result.applied, [{ key: 'claim-alpha', verb: 'confirm' }]);
  assert.equal(await claimsText(wiki), before);
  assert.deepEqual(result.claims[0].statement, QUOTE);
});

test('revise applies a reviewed statement with located evidence and keeps other fields', async (t) => {
  const { root, wiki } = await tempWiki(t);
  const original = parseYaml(await claimsText(wiki)).claims[0];
  const statement = 'Reviewed gateway statement.';
  const result = await reconcileClaims(wiki, {
    'claim-alpha': {
      status: 'revise',
      reviewer: 'human',
      statement,
      evidence: [{ uri: URI, quote: QUOTE }],
    },
  }, { corpusRoot: root });
  assert.equal(result.ok, true);
  assert.equal(result.changed, 1);
  assert.equal(result.wrote, true);
  const claim = parseYaml(await claimsText(wiki)).claims[0];
  assert.equal(claim.statement, statement);
  assert.equal(claim.evidence[0].uri, URI);
  assert.match(claim.evidence[0].textHash, /^[0-9a-f]{64}$/);
  for (const field of ['claimKey', 'page', 'status', 'label', 'compileKey']) {
    assert.deepEqual(claim[field], original[field], `${field} must be retained by code`);
  }
  assert.match(formatReconcileReport(result), /^applied revise claim-alpha$/m);
});

test('retract removes only the ruled claim', async (t) => {
  const { root, wiki } = await tempWiki(t);
  const result = await reconcileClaims(wiki, {
    'claim-alpha': { status: 'retract', reviewer: 'human' },
  }, { corpusRoot: root });
  assert.equal(result.ok, true);
  assert.equal(result.changed, 1);
  assert.deepEqual(parseYaml(await claimsText(wiki)).claims, []);
  assert.equal(formatReconcileReport(result), 'applied retract claim-alpha\nreconcile: 1 claim(s) changed; wrote=true');
});

test('invalid status, unsafe key, unknown claim and unresolved evidence are read-only refusals', async (t) => {
  const { root, wiki } = await tempWiki(t);
  const before = await claimsText(wiki);

  const invalid = await reconcileClaims(wiki, {
    'claim-alpha': { status: 'maybe' },
  }, { corpusRoot: root });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.refused[0].code, RECONCILE_CODES.invalidRuling);
  assert.equal(await claimsText(wiki), before);

  const unsafe = await reconcileClaims(wiki, {
    '../escape': { status: 'retract' },
  }, { corpusRoot: root });
  assert.equal(unsafe.refused[0].code, RECONCILE_CODES.unsafeKey);

  const unknown = await reconcileClaims(wiki, {
    'claim-missing': { status: 'retract' },
  }, { corpusRoot: root });
  assert.equal(unknown.ok, true);
  assert.deepEqual(unknown.skipped, [{ key: 'claim-missing', reason: 'no matching claim' }]);
  assert.equal(unknown.wrote, false);

  const unresolved = await reconcileClaims(wiki, {
    'claim-alpha': {
      status: 'revise',
      statement: 'Not located.',
      evidence: [{ uri: 'analyzed://target-a/pdf-page-9#chars=0-10' }],
    },
  }, { corpusRoot: root });
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.refused[0].code, RECONCILE_CODES.unresolvedEvidence);
  assert.equal(await claimsText(wiki), before);
});

test('cli: reconcile keeps text output and adds a stable --json envelope', async (t) => {
  const { root, wiki } = await tempWiki(t);
  await writeFile(
    path.join(wiki, 'decisions', 'claim-ruling-claim-alpha.yaml'),
    'status: retract\nreviewer: human\n',
    'utf8',
  );
  const json = spawnSync(process.execPath, [
    cli, 'reconcile', '--wiki', wiki, '--json',
  ], { encoding: 'utf8' });
  assert.equal(json.status, 0, json.stderr);
  const payload = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(payload).slice(0, 3), ['verb', 'ok', 'exitCode']);
  assert.equal(payload.verb, 'reconcile');
  assert.equal(payload.ok, true);
  assert.equal(payload.changed, 1);
  assert.equal(payload.wrote, true);
  assert.deepEqual(payload.applied, [{ key: 'claim-alpha', verb: 'retract' }]);
  assert.deepEqual(payload.codes, []);
  assert.deepEqual(parseYaml(await claimsText(wiki)).claims, []);

  const text = spawnSync(process.execPath, [
    cli, 'reconcile', '--wiki', wiki,
  ], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^reconcile: 0 claim\(s\) changed; wrote=false$/m);
});

test('review diffs surface evidence versions and stored-vs-current differences', async (t) => {
  const { root, wiki } = await tempWiki(t);
  const claimsPath = path.join(wiki, 'claims.yaml');
  const doc = parseYaml(await claimsText(wiki));
  doc.claims[0].evidence[0].textHash = 'f'.repeat(64);
  await writeFile(claimsPath, `${requireStringify(doc)}\n`, 'utf8');

  const diff = await buildReviewDiff(wiki, 'pages/alpha.md', { corpusRoot: root });
  assert.equal(diff.ok, true);
  assert.equal(diff.needsRuling.length, 1);
  assert.equal(diff.needsRuling[0].evidenceVersions[0].uri, URI);
  assert.equal(diff.needsRuling[0].versionDifferences.length, 1);
  assert.match(diff.text, /^  - version analyzed:\/\/target-a\/pdf-page-1#chars=0-98 textHash=[0-9a-f]{64}$/m);
  assert.match(diff.text, /^  - version-difference textHash stored=f{64} current=[0-9a-f]{64}$/m);
});

function requireStringify(doc) {
  // Local formatter keeps the fixture hand-authored; no generated artifact is edited.
  const lines = ['claims:'];
  for (const claim of doc.claims) {
    lines.push(`  - claimKey: ${claim.claimKey}`);
    lines.push(`    statement: ${JSON.stringify(claim.statement)}`);
    lines.push(`    page: ${claim.page}`);
    lines.push(`    status: ${claim.status}`);
    lines.push(`    label: ${claim.label}`);
    lines.push(`    compileKey: ${claim.compileKey}`);
    lines.push('    evidence:');
    for (const entry of claim.evidence) {
      lines.push(`      - uri: ${entry.uri}`);
      lines.push(`        quote: ${JSON.stringify(entry.quote)}`);
      lines.push(`        textHash: ${entry.textHash}`);
    }
  }
  return lines.join('\n');
}
