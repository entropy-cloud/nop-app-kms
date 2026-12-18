// tests/baseline.test.ts — Appendix A baseline. Two runs, one fixture.
//
// DEFAULT (offline, ~20s): `node --test tests/baseline.test.ts`
//   Builds a fresh index from the real analyzed/ corpus into a temp dir with
//   `embedding.adapter: none`, so search runs the FTS5 channel alone. Queries whose
//   expectation is FTS-reachable assert `expect.top_doc`; queries that need the vector
//   channel assert `expect.degraded.total` — this is the degradation contract.
//
// LIVE (opt-in): `KQS_BASELINE_LIVE=1 node --test tests/baseline.test.ts`
//   Reuses the already-built index-data/kb.sqlite (no rebuild — embedding the whole corpus
//   takes tens of minutes) with the configured embedding model attached, so the vector
//   channel joins the fusion and `expect.live.top_doc` is asserted. Requires
//   docs/architecture/embedding-model-decision.md's endpoint to be reachable; skip with
//   a clear message when it is not.
//
// In both runs every hit must carry complete provenance and a score in [0,1].

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';
import { search } from '../src/search.ts';
import { createEmbedder } from '../src/embed.ts';
import { loadConfig, REPO_ROOT, PACKAGE_ROOT } from '../src/config.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = PACKAGE_ROOT;

const baseline = yaml.load(
  await (
    await import('node:fs/promises')
  ).readFile(path.join(HERE, 'fixtures', 'queries.yaml'), 'utf8'),
);

const LIVE = process.env.KQS_BASELINE_LIVE === '1';
const LIVE_DB = path.join(PKG, 'index-data', 'kb.sqlite');

let store: any = null;
let config: any = null;
let embedder: any = null;
let liveSkipped = false;

test.after(() => {
  store?.close();
});

if (LIVE) {
  void test('setup: reuse the built index with the embedding channel on', async () => {
    if (!existsSync(LIVE_DB)) {
      liveSkipped = true;
      console.log(`# SKIP KQS_BASELINE_LIVE: ${LIVE_DB} not built - run \`node index.ts\` first`);
      return;
    }
    config = await loadConfig({});
    // WI-3 sentinel contract: the frozen top-doc expectations are pinned to the
    // no-query-understanding behaviour (WI-DM3 ON-mode has its own tests + eval gate)
    config.search.queryUnderstanding.enabled = false;
    store = openStore(LIVE_DB, { tokenizer: config.index['fts-tokenizer'] });
    embedder = createEmbedder(config, {});
    if (!embedder) {
      liveSkipped = true;
      console.log('# SKIP KQS_BASELINE_LIVE: config.embedding.adapter is none');
      return;
    }
    try {
      await embedder.probe();
    } catch (e) {
      liveSkipped = true;
      console.log(
        `# SKIP KQS_BASELINE_LIVE: embedding endpoint unreachable (${(e as Error).message.slice(0, 80)})`,
      );
      embedder = null;
      return;
    }
    assert.ok(store.docCount() > 100, 'the built index carries the real corpus');
    assert.ok(
      store.pendingEmbedCount() === 0,
      'the built index is fully vectorized - run backfill-embeddings.ts otherwise',
    );
  });
} else if (!existsSync(path.join(REPO_ROOT, 'analyzed'))) {
  // greenfield: no corpus ingested yet — the Appendix A baseline pins search quality
  // against a real corpus and has nothing to assert; skip with guidance until the
  // first ingest run populates <project-root>/analyzed/.
  void test('setup: no corpus ingested yet — baseline suite skipped', () => {
    console.log(
      '# SKIP baseline: no analyzed/ corpus at project root — ingest documents first',
    );
  });
} else {
  // shared fixture: one full index build for all baseline queries
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-baseline-'));
  const cfgPath = path.join(dir, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${path.join(REPO_ROOT, 'analyzed')}`,
      'index:',
      `  root: ${path.join(dir, 'index-data')}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );

  void test('setup: pre-index the real corpus into a temp dir', async (t) => {
    t.after(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const code = await indexMain(['--root', REPO_ROOT, '--config', cfgPath, '--json']);
    assert.equal(code, 0, 'index build exits clean');
    store = openStore(path.join(dir, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
    config = await loadConfig({ userConfig: cfgPath });
    // WI-3 sentinel contract (see LIVE branch comment)
    config.search.queryUnderstanding.enabled = false;
    // docCount() is the number of DOCUMENTS (the analyzed corpus can be a handful of large
    // manuals); "meaningful" is about indexed content, so gate on chunks.
    const chunkCount = store.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n;
    assert.ok(chunkCount > 100, `a meaningful corpus was indexed (${chunkCount} chunks)`);
  });
}

// FTS-only and live expectations can differ; pick the one this run is entitled to assert.
// A query with no `live` block is expected to behave identically in both runs.
function expectationFor(q: any) {
  const live = LIVE ? q.expect.live : null;
  const chosen = live && live.top_doc ? live.top_doc : q.expect.top_doc;
  return {
    topDoc: chosen,
    topKind: (live && live.top_kind) || q.expect.top_kind,
    note: (live && live.note) || q.expect.note,
  };
}

for (const q of baseline.queries) {
  void test(`baseline #${q.id} [${q.theme}]: ${q.q}`, async (t) => {
    if (liveSkipped) {
      t.skip('live baseline unavailable');
      return;
    }
    if (!store) {
      t.skip('no corpus ingested yet — baseline suite skipped');
      return;
    }
    assert.ok(store, 'index ready');
    const exp = expectationFor(q);
    // The frozen expectations were calibrated against one specific corpus. analyzed/ is
    // gitignored data-plane input and can hold an unrelated corpus, so asserting them here
    // would report fixture/corpus mismatch as a search-quality regression. Skip only when
    // none of the documents the fixture pins is indexed; any present pin keeps the query.
    const pinnedDocs: string[] = [q.expect.top_doc, q.expect.live?.top_doc].filter(Boolean);
    if (pinnedDocs.length) {
      const indexedTargets = new Set(store.listDocs().map((d: any) => d.target));
      if (!pinnedDocs.some((doc) => indexedTargets.has(doc))) {
        t.skip(
          `baseline fixture is calibrated against another corpus: ${pinnedDocs.join(' / ')} not indexed`,
        );
        return;
      }
    }
    const r = await search(store, embedder, config, {
      q: q.q,
      limit: 3,
      filter: q.filter || undefined,
    });

    if (!LIVE && q.expect.degraded) {
      // WI-DM4: cross-lingual sentinels assert min_total (bilingual expansion makes CJK
      // queries FTS-reachable); a plain total would be corpus-dependent
      if (q.expect.degraded.min_total != null) {
        assert.ok(
          r.total >= q.expect.degraded.min_total,
          `degraded-mode floor — ${q.expect.degraded.note}`,
        );
      } else {
        assert.equal(
          r.total,
          q.expect.degraded.total,
          `degraded-mode total — ${q.expect.degraded.note}`,
        );
      }
      return;
    }
    if (LIVE && q.expect.degraded) {
      assert.notEqual(
        r.total,
        q.expect.degraded.total,
        `the vector channel must reach a query that FTS5 alone cannot: ${q.expect.note}`,
      );
    }

    assert.ok(r.total >= 1, 'at least one hit');
    const top = r.results[0];
    assert.equal(top.doc, exp.topDoc, `top doc — ${exp.note}`);
    if (exp.topKind) assert.equal(top.kind, exp.topKind);
    for (const hit of r.results) {
      assert.ok(hit.source.text_hash && hit.source.pages.length, 'provenance complete');
      assert.ok(hit.score >= 0 && hit.score <= 1);
    }
  });
}
