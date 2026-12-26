// tests/backfill-genre.test.mjs — genre backfill tool against fake providers:
// startlux path, llm path, have-genre skip, escalation flag, dry-run, malformed answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { backfillGenre, parseGenreAnswer, genreRequest, genreMessages } from '../backfill-genre.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';

async function makeCorpus(t, n = 2) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-genre-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const docs = [];
  const writes = [];
  for (let i = 1; i <= n; i++) {
    const docDir = path.join(root, 'org', `doc-${i}`);
    const ch = path.join(docDir, 'split', 'chapters');
    mkdirSync(ch, { recursive: true });
    writeFileSync(path.join(docDir, 'state.yaml'),
      `pipeline: analyzed-pipeline-v1\ntarget: org/doc-${i}\nsource: ${root}/org/doc-${i}.pdf\nstages:\n  S5-fidelity-review:\n    status: done\n`);
    writeFileSync(path.join(ch, '001-intro.md'), 'rules and time limits for disputes');
    writes.push(writeYamlFile(path.join(docDir, 'classify.yaml'), {
      target: `org/doc-${i}`, round: 1, 'judged-by': 'startlux-decision (local)',
      'doc-class': 'A', confidence: 0.9, 'engine-route': 'mineru',
    }));
    docs.push({
      docDir, target: `org/doc-${i}`,
      state: { pipeline: 'analyzed-pipeline-v1', target: `org/doc-${i}` },
    });
  }
  await Promise.all(writes);
  return { root, docs };
}

const startluxProvider = (genre = 'rulebook', confidence = 0.91) => ({
  adapter: 'startlux',
  decide: async (request) => ({
    answers: { q_genre: { choice: genre, confidence, probabilities: {} } },
  }),
});

const llmProvider = (text = 'genre: interface-spec\nconfidence: 0.8\nrationale: field layouts') => ({
  adapter: 'openai-compat',
  complete: async () => ({ text }),
});

test('backfill: startlux path writes genre fields into classify.yaml', async (t) => {
  const { docs } = await makeCorpus(t);
  const summary = await backfillGenre({
    docs, provider: startluxProvider('rulebook', 0.93), judgedBy: 'StartLux-Decision-v1-27B',
  });
  assert.equal(summary.backfilled, 2);
  assert.equal(summary.failed, 0);
  const cls = await readYamlFile(path.join(docs[0].docDir, 'classify.yaml'));
  assert.equal(cls['doc-genre'], 'rulebook');
  assert.equal(cls['genre-confidence'], 0.93);
  assert.equal(cls['genre-judged-by'], 'StartLux-Decision-v1-27B (backfill)');
  assert.equal(cls['genre-escalated'], undefined);
  assert.equal(cls['doc-class'], 'A', 'existing fields preserved');
});

test('backfill: llm path parses YAML reply; malformed reply counts as failure', async (t) => {
  const { docs } = await makeCorpus(t);
  const ok = await backfillGenre({ docs: [docs[0]], provider: llmProvider(), judgedBy: 'm' });
  assert.equal(ok.backfilled, 1);
  const cls = await readYamlFile(path.join(docs[0].docDir, 'classify.yaml'));
  assert.equal(cls['doc-genre'], 'interface-spec');
  const bad = await backfillGenre({ docs: [docs[1]], provider: llmProvider('I think it is a manual.'), judgedBy: 'm' });
  assert.equal(bad.backfilled, 0);
  assert.equal(bad.failed, 1);
});

test('backfill: low confidence flags genre-escalated', async (t) => {
  const { docs } = await makeCorpus(t);
  const summary = await backfillGenre({ docs: [docs[0]], provider: startluxProvider('test-guide', 0.4), judgedBy: 'm', floor: 0.6 });
  assert.equal(summary.escalated, 1);
  const cls = await readYamlFile(path.join(docs[0].docDir, 'classify.yaml'));
  assert.equal(cls['genre-escalated'], true);
});

test('backfill: dry-run leaves classify.yaml untouched', async (t) => {
  const { docs } = await makeCorpus(t);
  const summary = await backfillGenre({ docs: [docs[0]], provider: startluxProvider(), judgedBy: 'm', dryRun: true });
  assert.equal(summary.backfilled, 1);
  const cls = await readYamlFile(path.join(docs[0].docDir, 'classify.yaml'));
  assert.equal(cls['doc-genre'], undefined, 'no write in dry-run');
});

test('backfill: provider throw is isolated per doc', async (t) => {
  const { docs } = await makeCorpus(t);
  const boom = {
    adapter: 'startlux',
    decide: async (request) => {
      if (request.state.includes('doc-1')) throw new Error('conn refused');
      return { answers: { q_genre: { choice: 'rulebook', confidence: 0.9 } } };
    },
  };
  const summary = await backfillGenre({ docs, provider: boom, judgedBy: 'm' });
  assert.equal(summary.failed, 1);
  assert.equal(summary.backfilled, 1);
  assert.ok(summary.results[0].reason.includes('conn refused'));
});

test('genreRequest/genreMessages carry the closed criteria set; parse is whitelist-bound', () => {
  const req = genreRequest('STATE');
  assert.deepEqual(Object.keys(req.questions.q_genre.criteria).sort(),
    ['data-dictionary', 'interface-spec', 'ops-manual', 'overview-other', 'release-notes', 'rulebook', 'test-guide']);
  assert.ok(req.state.includes('STATE'));
  const msgs = genreMessages('STATE');
  assert.ok(msgs.system.includes('genre'));
  assert.equal(parseGenreAnswer('genre: mystery-genre\nconfidence: 0.9'), null, 'non-whitelist genre rejected');
  assert.deepEqual(parseGenreAnswer('```yaml\ngenre: test-guide\nconfidence: 0.7\n```'),
    { genre: 'test-guide', confidence: 0.7 });
});

test('CLI: --help exits 0', async () => {
  const { main } = await import('../backfill-genre.mjs');
  const orig = process.stdout.write.bind(process.stdout);
  let out = '';
  process.stdout.write = (s) => { out += s; return true; };
  try {
    assert.equal(await main(['--help']), 0);
  } finally {
    process.stdout.write = orig;
  }
  assert.match(out, /backfill-genre/);
});

test('makeCorpus settles all fixture writes before the test may end', async (t) => {
  for (let i = 0; i < 20; i += 1) {
    const { docs } = await makeCorpus(t, 2);
    for (const { docDir } of docs) {
      const cls = await readYamlFile(path.join(docDir, 'classify.yaml'));
      assert.equal(cls['doc-class'], 'A');
    }
  }
});
