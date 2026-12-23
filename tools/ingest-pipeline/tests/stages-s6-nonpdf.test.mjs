// tests/stages-s6-nonpdf.test.mjs — WI20: S6 acceptance for non-page sources.
//
// Covers the source-kind halt contract, the non-PDF acceptance guidance, the
// vision_line prompt variable (both branches) and stale-claim blocking. The
// classifier is the existing fakeProviders; no model endpoint is touched.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import { readWorkitems } from '../src/core/artifacts.mjs';
import { initialState, writeState } from '../src/core/state.mjs';
import { ACCEPTANCE_SOURCE_KINDS, AcceptanceError, run as s6 } from '../src/core/stages/s6-gate.mjs';
import { fakeProviders, makeCtx } from './helpers/ctx.mjs';

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const ACCEPT = { answers: { q_verdict: { choice: 'accept', confidence: 0.9 } } };

const FULL = ['# One', '', 'First body.', '', '# Two', '', 'Second body.', ''].join('\n');
const oneBody = FULL.slice('# One\n'.length, FULL.indexOf('# Two'));
const oneAt = FULL.indexOf('First body.');

/**
 * A ctx whose workdir declares `sourceFormat` (null = a PDF workdir with no state
 * write), with the classifier call captured in `calls`.
 */
async function makeS6Ctx(t, { sourceFormat = 'doc', decisions = [], onCall = null } = {}) {
  const ctx = await makeCtx({ providers: fakeProviders({ decisions, onCall }) });
  if (sourceFormat !== null) {
    const state = initialState({ target: ctx.target, source: 'in' });
    state['source-format'] = sourceFormat;
    await writeState(ctx.outDir, state);
  }
  return ctx;
}

async function writeFull(ctx, text = FULL) {
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), text, 'utf8');
}

async function writeAcceptance(ctx, extra = {}) {
  await writeYamlFile(path.join(ctx.outDir, 'acceptance.yaml'), {
    status: 'accepted',
    'source-kind': 'nonpdf',
    rounds: [{ round: 2, verdict: 'accept', major: 0, minor: 0 }],
    ...extra,
  });
}

async function writeClaims(ctx, claims) {
  await writeFile(path.join(ctx.outDir, 'claims.yaml'), JSON.stringify({ claims }, null, 2), 'utf8');
}

function mdClaim(claimKey, start, end, textHash, section = 'One') {
  return {
    claimKey,
    evidence: [{ uri: `analyzed://doc/full.md#chars=${start}-${end}&section=${section}`, quote: 'q', textHash }],
  };
}

function visionLine(request) {
  return /^Vision verification: (.*)$/m.exec(request.state)[1];
}

// --- guidance ---------------------------------------------------------------

test('S6 non-PDF: missing acceptance.yaml halts with the non-PDF procedure, no page wording', async (t) => {
  const ctx = await makeS6Ctx(t);
  const res = await s6(ctx);
  assert.match(res.halt, /acceptance\.yaml missing/);
  assert.match(res.halt, /summary\.md/);
  assert.match(res.halt, /document\.yaml/);
  assert.match(res.halt, /full\.md#chars=<a>-<b>/);
  assert.match(res.halt, /source-kind: nonpdf/);
  assert.doesNotMatch(res.halt, /pdf-page|page renders|analyzed-acceptance-prompt/);
});

// --- accepted run -----------------------------------------------------------

test('S6 non-PDF: accepted acceptance.yaml cross-verdicts with the non-PDF vision line', async (t) => {
  const calls = [];
  const ctx = await makeS6Ctx(t, {
    decisions: [ACCEPT],
    onCall: (name, request) => { if (name === 'classifier.decide') calls.push(request); },
  });
  await writeFull(ctx);
  await writeAcceptance(ctx);

  assert.deepEqual(await s6(ctx), {});
  assert.equal(calls.length, 1, 'one classifier call');
  assert.equal(
    visionLine(calls[0]),
    'not applicable (non-PDF source: no page renders); markdown evidence was checked against conversion/full.md',
  );
  const decision = await readYamlFile(path.join(ctx.outDir, 'decisions', 'S6-model-verdict.yaml'));
  assert.equal(decision['model-verdict'], 'accept');
});

test('S6 PDF: the vision line keeps the done/pending rendering and source-kind defaults to pdf', async (t) => {
  for (const [coverage, expected] of [[true, 'done'], [false, 'pending']]) {
    const calls = [];
    const ctx = await makeS6Ctx(t, {
      sourceFormat: null,
      decisions: [ACCEPT],
      onCall: (name, request) => { if (name === 'classifier.decide') calls.push(request); },
    });
    await writeAcceptance(ctx, { 'source-kind': undefined, 'vision-coverage': coverage });
    assert.deepEqual(await s6(ctx), {}, 'a missing source-kind on a PDF workdir defaults to pdf');
    assert.equal(visionLine(calls[0]), `${expected} (page renders checked by independent visual judge)`);
  }
});

test('S6 non-PDF: a rejected verdict halts', async (t) => {
  const ctx = await makeS6Ctx(t);
  await writeAcceptance(ctx, { status: 'repair' });
  const res = await s6(ctx);
  assert.match(res.halt, /acceptance status=repair/);
});

// --- source-kind contract ---------------------------------------------------

test('S6 source-kind: a non-PDF workdir requires nonpdf, with the exact halt text', async (t) => {
  assert.deepEqual(ACCEPTANCE_SOURCE_KINDS, ['pdf', 'nonpdf']);
  const cases = [
    [{ 'source-kind': undefined }, 'acceptance-source-kind-missing', 'missing'],
    [{ 'source-kind': 'pdf' }, 'acceptance-source-kind-mismatch', 'pdf'],
    [{ 'source-kind': 'html' }, 'acceptance-invalid', 'html'],
  ];
  for (const [extra, code, kind] of cases) {
    const ctx = await makeS6Ctx(t);
    await writeAcceptance(ctx, extra);
    const res = await s6(ctx);
    const message = `${code}: source-kind ${kind} (expected nonpdf)`;
    assert.equal(res.halt, message);
    assert.ok(res.error instanceof AcceptanceError, 'the halt carries an AcceptanceError');
    assert.equal(res.error.code, code);
    assert.equal(res.error.message, message);
    const decision = await readYamlFile(path.join(ctx.outDir, 'decisions', 'S6-acceptance.yaml'));
    assert.equal(decision.code, code);
    assert.equal(decision['source-kind'], kind === 'missing' ? null : kind);
    assert.equal(decision.expected, 'nonpdf');
    assert.equal(decision.message, message);
    assert.ok(ctx.logs.some((line) => line.includes(code)), 'the code reaches the worker log');
    assert.deepEqual(await readWorkitems(ctx.outDir), [], 'no workitem for a source-kind halt');
  }
});

test('S6 source-kind: a PDF workdir mirrors the mismatch halt', async (t) => {
  const ctx = await makeS6Ctx(t, { sourceFormat: null });
  await writeAcceptance(ctx, { 'source-kind': 'nonpdf' });
  const res = await s6(ctx);
  assert.equal(res.halt, 'acceptance-source-kind-mismatch: source-kind nonpdf (expected pdf)');
  assert.equal(res.error.code, 'acceptance-source-kind-mismatch');

  const invalid = await makeS6Ctx(t, { sourceFormat: null });
  await writeAcceptance(invalid, { 'source-kind': 'html' });
  const invalidRes = await s6(invalid);
  assert.equal(invalidRes.halt, 'acceptance-invalid: source-kind html (expected pdf)');
});

// --- stale claims block before acceptance ------------------------------------

test('S6 non-PDF: a stale claim blocks before an accepted acceptance.yaml, with no classifier call', async (t) => {
  const calls = [];
  const ctx = await makeS6Ctx(t, { onCall: (name) => calls.push(name) });
  await writeFull(ctx);
  await writeClaims(ctx, [mdClaim('stale-md', oneAt, oneAt + 5, sha('wrong'))]);
  await writeAcceptance(ctx); // accepted: only the stale claim can block

  const res = await s6(ctx);
  assert.match(res.halt, /stale claims block S6 acceptance/);
  assert.match(res.halt, /stale-md/);
  assert.doesNotMatch(res.halt, /per-page/, 'the halt no longer promises a per-page queue');
  assert.equal(calls.filter((name) => name === 'classifier.decide').length, 0, 'no S6 cross-verdict call');
  assert.equal(
    await readYamlFile(path.join(ctx.outDir, 'decisions', 'S6-model-verdict.yaml')).catch(() => null),
    null,
    'no S6-model-verdict file',
  );
  assert.ok((await readWorkitems(ctx.outDir)).includes('claim-stale.yaml'));
  const queue = await readYamlFile(path.join(ctx.outDir, 'workitems', 'claim-rework.yaml'));
  assert.deepEqual(queue.queue.map((row) => [row.claimKey, row.page]), [['stale-md', null]]);
  assert.match(queue.queue[0].reason, /textHash mismatch/);
});
