// tests/retrieve-gate.test.ts — WI-S2 evidence quality gate: hits below
// deepsearch.retrieval.min-evidence-score never become evidence, so corpus-external
// questions converge to the unanswerable degradation instead of manufacturing noise.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';
import { runQueries } from '../src/deepsearch/retrieve.ts';

async function buildFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-retrieve-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'mc', 'fees');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/fees\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-fees.md'),
    'The interchange fee applies to consumer credit transactions in the european region.',
  );
  writeFileSync(
    path.join(ch, '001-fees.yaml'),
    'seq: 1\nfile: 001-fees.md\ntitle: Interchange Fees\nsummary: interchange rates\nkeywords: [interchange]\nsource: { pages: [1] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  return { root, cfgPath };
}

void test('min-evidence-score gate: weak-only hits are not admitted as evidence', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await (await import('../src/config.ts')).loadConfig({ userConfig: cfgPath });
  const store = openStore(path.join(root, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
  t.after(() => {
    store.close();
  });

  const deps = {
    store,
    embedder: null,
    config,
    filter: null,
    limit: 8,
    vectors: null,
    log: () => {},
  };
  const onTarget = await runQueries([{ q: 'interchange fee european region' }], deps);
  assert.ok(onTarget.newEvidence.length >= 1, 'a strong on-target query must yield evidence');

  const wideOpen = await runQueries([{ q: 'interchange fee european region' }], {
    ...deps,
    config: {
      ...config,
      deepsearch: {
        ...config.deepsearch,
        retrieval: { ...config.deepsearch.retrieval, 'min-evidence-score': 0 },
      },
    },
  });
  assert.ok(wideOpen.newEvidence.length >= onTarget.newEvidence.length);

  const gated = await runQueries([{ q: 'interchange fee european region' }], {
    ...deps,
    config: {
      ...config,
      deepsearch: {
        ...config.deepsearch,
        retrieval: { ...config.deepsearch.retrieval, 'min-evidence-score': 0.999 },
      },
    },
  });
  assert.equal(gated.newEvidence.length, 0);
  assert.equal(gated.records[0].hitCount, 0); // hit counts report ADMITTED hits
  assert.equal(gated.candidates.size, 0);
});

void test('default floor keeps on-target evidence while a junk query yields none', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await (await import('../src/config.ts')).loadConfig({ userConfig: cfgPath });
  const store = openStore(path.join(root, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
  t.after(() => {
    store.close();
  });
  const deps = {
    store,
    embedder: null,
    config,
    filter: null,
    limit: 8,
    vectors: null,
    log: () => {},
  };
  const junk = await runQueries([{ q: 'zzqq xyzz quantum blockchain 9999' }], deps);
  // a corpus-external question must not read as productive: no admitted evidence
  assert.equal(junk.newEvidence.length, 0);
});
