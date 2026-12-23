// tests/claims-nonpdf.test.mjs — WI20 evidence URI contract and md claims verification.
//
// Two URI forms share one validator, one body/hash rule and one rework queue:
//   analyzed://<target>/pdf-page-<N>#chars=<a>-<b>
//   analyzed://<target>/full.md#chars=<a>-<b>[&section=<encoded heading>]
//
// Every expected hash is computed independently here with node:crypto (like the
// existing pageHash helper), never with the production bodyHash.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { parseEvidenceUri, verifyClaims } from '../src/core/claims.mjs';
import { outlineFromMarkdown, scanMarkdownHeadings } from '../src/core/conversion-workdir.mjs';

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'claims-nonpdf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'conversion'), { recursive: true });
  return dir;
}

async function writeFull(dir, text) {
  await writeFile(path.join(dir, 'conversion', 'full.md'), text, 'utf8');
}

async function writeClaims(dir, claims) {
  await writeFile(path.join(dir, 'claims.yaml'), JSON.stringify({ claims }, null, 2), 'utf8');
}

function claim(claimKey, uri, textHash) {
  return { claimKey, statement: claimKey, evidence: [{ uri, quote: 'q', textHash }] };
}

const DOC = [
  '# Alpha',
  '',
  'Alpha body line one.',
  'Alpha body line two.',
  '',
  '## Beta',
  '',
  'Beta body.',
  '',
  '```md',
  '# fenced pseudo heading',
  '```',
  '',
  '# Gamma',
  '',
  'Gamma body.',
  '',
].join('\n');

// Alpha's body runs to the next heading of the SAME OR HIGHER level: # Gamma, not ## Beta.
const alphaBody = DOC.slice(DOC.indexOf('\n') + 1, DOC.indexOf('# Gamma'));
const betaBody = DOC.slice(DOC.indexOf('## Beta\n') + '## Beta\n'.length, DOC.indexOf('# Gamma'));
const gammaBody = DOC.slice(DOC.indexOf('# Gamma\n') + '# Gamma\n'.length);
const alphaAt = DOC.indexOf('Alpha body line one.');
const betaAt = DOC.indexOf('Beta body.');
const fencedAt = DOC.indexOf('# fenced pseudo heading');
const gammaAt = DOC.indexOf('Gamma body.');

// --- parseEvidenceUri grammar ------------------------------------------------

test('parseEvidenceUri: both forms share one validator and one return shape', () => {
  assert.deepEqual(parseEvidenceUri('analyzed://doc/pdf-page-3#chars=1-5'), {
    target: 'doc', kind: 'pdf', page: 3, start: 1, end: 5,
  });
  assert.deepEqual(parseEvidenceUri('analyzed://doc/full.md#chars=0-12'), {
    target: 'doc', kind: 'md', start: 0, end: 12,
  });
  assert.deepEqual(parseEvidenceUri('analyzed://doc/full.md#chars=3-9&section=Alpha'), {
    target: 'doc', kind: 'md', start: 3, end: 9, section: 'Alpha',
  });
});

test('parseEvidenceUri: the path is decoded once, the section only after the raw split', () => {
  assert.equal(parseEvidenceUri('analyzed://fee%2Ddoc/full.md#chars=0-1').target, 'fee-doc');
  assert.equal(
    parseEvidenceUri('analyzed://doc/full.md#chars=0-1&section=A%23B%26C%3DD').section,
    'A#B&C=D',
    '%23, %26 and %3D inside a heading survive the one decode',
  );
  assert.equal(parseEvidenceUri('analyzed://doc/full.md#chars=0-1&section=A%20B').section, 'A B');
  // A literal # in the raw fragment is still ambiguous.
  assert.throws(() => parseEvidenceUri('analyzed://doc/full.md#chars=0-1&section=A#B'), /extra fragment/);
});

test('parseEvidenceUri: rejects malformed and unsafe URIs of both forms', () => {
  const bad = [
    '',
    'doc/full.md#chars=0-1',
    'analyzed://doc/full.md',
    'analyzed://doc/full.md#chars=5-5',
    'analyzed://doc/full.md#chars=6-5',
    'analyzed://doc/full.md#chars=a-b',
    'analyzed://doc/full.md#chars=0-1&other=2',
    'analyzed://doc/pdf-page-0#chars=0-1',
    'analyzed://doc/pdf-page-1#chars=0-1&section=X',
    'analyzed://doc/other.md#chars=0-1',
    'analyzed://../doc/full.md#chars=0-1',
    'analyzed:///doc/full.md#chars=0-1',
    'analyzed://doc%2F..%2Fsecret/full.md#chars=0-1',
    'analyzed://doc/full.md#chars=0-1&section=%E0%A4%A',
  ];
  for (const uri of bad) assert.throws(() => parseEvidenceUri(uri), /invalid evidence URI/, uri);
});

// --- scanMarkdownHeadings ---------------------------------------------------

test('scanMarkdownHeadings: every ATX heading in document order, fence-aware, no filtering', () => {
  const headings = scanMarkdownHeadings(DOC);
  assert.deepEqual(headings.map((h) => [h.level, h.title]), [[1, 'Alpha'], [2, 'Beta'], [1, 'Gamma']]);
  assert.deepEqual(headings.map((h) => h.lineStart), [0, DOC.indexOf('## Beta'), DOC.indexOf('# Gamma')]);
  assert.deepEqual(
    headings.map((h) => h.contentStart),
    [DOC.indexOf('\n') + 1, DOC.indexOf('## Beta\n') + '## Beta\n'.length, DOC.indexOf('# Gamma\n') + '# Gamma\n'.length],
  );
  assert.equal(
    headings.some((h) => h.lineStart === fencedAt),
    false,
    'a heading-shaped line inside a fence is not a heading',
  );

  // CRLF: contentStart sits after the two-character terminator; a lone \r is not a terminator.
  const crlf = scanMarkdownHeadings('# A\r\nbody\r\n');
  assert.deepEqual(crlf.map((h) => [h.lineStart, h.contentStart]), [[0, 5]]);
  assert.equal(scanMarkdownHeadings('# A\rtext\n').length, 0, 'a lone \\r does not end the heading line');
});

test('scanMarkdownHeadings: raw titles keep the closing sequence; outlineFromMarkdown filters on top', () => {
  const text = '  ## C# ##  \n# Same\n# Same\n#\n```\n# hidden\n```\n';
  const headings = scanMarkdownHeadings(text);
  assert.deepEqual(headings.map((h) => h.title), ['C# ##', 'Same', 'Same', '']);
  assert.deepEqual(outlineFromMarkdown(text, { target: 'md', source: 'x.md' }).entries, [
    { title: 'C#', depth: 2, page: null },
    { title: 'Same', depth: 1, page: null },
  ]);
});

// --- verifyClaims: md form --------------------------------------------------

test('verifyClaims: a valid md claim verifies with and without a section label', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, DOC);
  await writeClaims(dir, [
    claim('alpha', `analyzed://doc/full.md#chars=${alphaAt}-${alphaAt + 5}&section=Alpha`, sha(alphaBody)),
    claim('beta', `analyzed://doc/full.md#chars=${betaAt}-${betaAt + 4}`, sha(betaBody)),
    claim('gamma', `analyzed://doc/full.md#chars=${gammaAt}-${gammaAt + 5}&section=Gamma`, sha(gammaBody)),
  ]);
  const result = await verifyClaims(dir);
  assert.equal(result.present, true);
  assert.equal(result.claims.length, 3);
  assert.deepEqual(result.stale, []);
});

test('verifyClaims: a claim inside a fence belongs to the enclosing section, not the pseudo heading', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, DOC);
  await writeClaims(dir, [
    claim('fenced', `analyzed://doc/full.md#chars=${fencedAt}-${fencedAt + 5}&section=Beta`, sha(betaBody)),
  ]);
  assert.deepEqual((await verifyClaims(dir)).stale, []);
});

test('verifyClaims: offsets are UTF-16 code units over the raw file (CRLF counts)', async (t) => {
  const dir = await makeWorkdir(t);
  const text = '# T\r\nA😀B\r\n';
  await writeFull(dir, text);
  const body = text.slice('# T\r\n'.length);
  // 'A' is one code unit, the emoji is a surrogate pair (two), 'B' one, then CRLF.
  assert.equal(body.length, 6);
  await writeClaims(dir, [
    claim('emoji', `analyzed://doc/full.md#chars=5-9&section=T`, sha(body)),
  ]);
  assert.deepEqual((await verifyClaims(dir)).stale, []);
});

test('verifyClaims: a wrong md textHash is stale', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, DOC);
  await writeClaims(dir, [claim('alpha', `analyzed://doc/full.md#chars=${alphaAt}-${alphaAt + 5}&section=Alpha`, sha('nope'))]);
  const [stale] = (await verifyClaims(dir)).stale;
  assert.equal(stale.claimKey, 'alpha');
  assert.equal(stale.page, null);
  assert.match(stale.reason, /textHash mismatch/);
});

test('verifyClaims: an out-of-bounds md span is stale, including a span outside the enclosing section', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, DOC);
  const sectionEnd = DOC.indexOf('# Gamma');
  await writeClaims(dir, [
    claim('crosses-heading', `analyzed://doc/full.md#chars=${alphaAt}-${sectionEnd + 2}&section=Alpha`, sha(alphaBody)),
    claim('past-eof', `analyzed://doc/full.md#chars=${DOC.length}-${DOC.length + 2}`, sha(DOC)),
  ]);
  const stale = (await verifyClaims(dir)).stale;
  assert.deepEqual(stale.map((row) => row.claimKey), ['crosses-heading', 'past-eof']);
  for (const row of stale) assert.equal(row.reason, 'character range out of bounds');
});

test('verifyClaims: a bad section is stale, including an offset inside a heading line', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, DOC);
  const betaLine = DOC.indexOf('## Beta');
  await writeClaims(dir, [
    claim('wrong-label', `analyzed://doc/full.md#chars=${alphaAt}-${alphaAt + 5}&section=Beta`, sha(alphaBody)),
    claim('in-heading', `analyzed://doc/full.md#chars=${betaLine + 1}-${betaLine + 3}&section=Beta`, sha(betaBody)),
  ]);
  const stale = (await verifyClaims(dir)).stale;
  assert.deepEqual(stale.map((row) => row.claimKey), ['wrong-label', 'in-heading']);
  assert.match(stale[0].reason, /section mismatch \(expected "Alpha"/);
  assert.match(stale[1].reason, /section mismatch \(offset inside a heading line\)/);
});

test('verifyClaims: a preamble claim is stale with its own reason', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, 'intro text\n# A\nbody\n');
  await writeClaims(dir, [claim('pre', 'analyzed://doc/full.md#chars=0-5', sha('intro text\n# A\nbody\n'))]);
  const [stale] = (await verifyClaims(dir)).stale;
  assert.equal(stale.reason, 'preamble claim (no enclosing section)');

  // A heading-less document has no section at all: every md claim is preamble.
  const flat = await makeWorkdir(t);
  await writeFull(flat, 'plain body only\n');
  await writeClaims(flat, [claim('flat', 'analyzed://doc/full.md#chars=0-5', sha('plain body only\n'))]);
  assert.equal((await verifyClaims(flat)).stale[0].reason, 'preamble claim (no enclosing section)');
});

test('verifyClaims: a missing conversion/full.md is stale for both forms', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'claims-nonpdf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeClaims(dir, [
    claim('md', 'analyzed://doc/full.md#chars=0-2', sha('x')),
    claim('page', 'analyzed://doc/pdf-page-1#chars=0-2', sha('x')),
  ]);
  const stale = (await verifyClaims(dir)).stale;
  assert.deepEqual(stale.map((row) => [row.claimKey, row.page, row.reason]), [
    ['page', 1, 'missing conversion/full.md'],
    ['md', null, 'missing conversion/full.md'],
  ]);
});

// --- verifyClaims: one queue for both forms ----------------------------------

test('verifyClaims: mixed page and md claims share one queue, page items first', async (t) => {
  const dir = await makeWorkdir(t);
  const mixed = [
    '## Section',
    '',
    'Markdown body.',
    '',
    '<a id="pdf-page-1"></a>Page one body.',
    '<a id="pdf-page-2"></a>Page two body.',
    '',
  ].join('\n');
  await writeFull(dir, mixed);
  const mdBody = mixed.slice('## Section\n'.length);
  const pageOneBody = mixed.slice(
    mixed.indexOf('<a id="pdf-page-1"></a>') + '<a id="pdf-page-1"></a>'.length,
    mixed.indexOf('<a id="pdf-page-2"></a>'),
  );
  const mdStart = mixed.indexOf('Markdown body.');
  const lateStart = mixed.indexOf('Page two body.');

  await writeClaims(dir, [
    claim('m-valid', `analyzed://doc/full.md#chars=${mdStart}-${mdStart + 5}&section=Section`, sha(mdBody)),
    claim('p-stale', 'analyzed://doc/pdf-page-2#chars=0-4', sha('wrong')),
    claim('p-valid', `analyzed://doc/pdf-page-1#chars=0-4`, sha(pageOneBody)),
    claim('m-stale', `analyzed://doc/full.md#chars=${lateStart}-${lateStart + 4}`, sha('wrong')),
  ]);

  const { stale } = await verifyClaims(dir);
  // Page rank by page, then md rank by start: never claims.yaml order.
  assert.deepEqual(stale.map((row) => [row.claimKey, row.page]), [['p-stale', 2], ['m-stale', null]]);
  assert.match(stale[0].reason, /textHash mismatch/);
  assert.match(stale[1].reason, /textHash mismatch/);
});

test('verifyClaims: malformed rows sort last by claim key then uri', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, DOC);
  await writeClaims(dir, [
    claim('z-bad', 'analyzed://doc/full.md#chars=1', sha('x')),
    claim('md-stale', `analyzed://doc/full.md#chars=${alphaAt}-${alphaAt + 5}&section=Alpha`, sha('wrong')),
    claim('a-bad', 'analyzed://doc/pdf-page-x#chars=1-2', sha('x')),
  ]);
  const { stale } = await verifyClaims(dir);
  assert.deepEqual(stale.map((row) => row.claimKey), ['md-stale', 'a-bad', 'z-bad']);
  assert.equal(stale[0].page, null);
  for (const row of stale.slice(1)) {
    assert.equal(row.page, null);
    assert.match(row.reason, /invalid evidence URI/);
  }
});

test('verifyClaims: a missing claims file is a no-op', async (t) => {
  const dir = await makeWorkdir(t);
  await writeFull(dir, DOC);
  assert.deepEqual(await verifyClaims(dir), { present: false, claims: [], stale: [] });
});
