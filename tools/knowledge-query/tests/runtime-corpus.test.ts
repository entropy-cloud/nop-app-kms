// tests/runtime-corpus.test.ts - runtime capture workdirs as a knowledge-query
// package: manifest metadata, sitemap pages and analysis findings become chunks with
// backlinks; a failed or quarantined artifact makes the index explicitly incomplete;
// re-indexing is idempotent and the chunks are queryable by url, entity and error code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runtimePackageChunks, RUNTIME_PACKAGE_KIND } from '../src/runtime-corpus.ts';
import { walkPackages, RUNTIME_PACKAGE_PIPELINE } from '../src/walk.ts';
import { openStore } from '../src/store.ts';
import { buildFtsQuery } from '../src/search.ts';

function makeRuntimeWorkdir({ quarantined = false }: { quarantined?: boolean } = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-runtime-'));
  writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({
      pipeline: RUNTIME_PACKAGE_PIPELINE,
      packageKind: RUNTIME_PACKAGE_KIND,
      source: {
        baseUrl: 'http://127.0.0.1:8012',
        locale: 'zh-CN',
        fetchedAt: 'T0',
        completedAt: 'T1',
      },
      sitemap: { displayName: 'Fixture', nodes: 3, pageResources: 2, fluxPageResources: 2 },
      pages: { captured: 2, failed: 1, validationFailures: 0, sourceCaptured: 1, sourceFailed: 1 },
      security: {
        rulesVersion: 'secret-rules-v1',
        matches: quarantined ? 1 : 0,
        decisions: { allow: 0, redact: 0, drop: 0, quarantine: quarantined ? 1 : 0 },
        quarantined: quarantined
          ? [
              {
                file: 'pages/erp/md/pages/ErpMdCurrency/main.page.json',
                path: '$.body.token',
                ruleId: 'SEC-VALUE-JWT',
                valueSha256: 'a'.repeat(64),
              },
            ]
          : [],
      },
      files: [
        {
          url: '/erp/md/pages/ErpMdCurrency/main.page.yaml',
          sourceStatus: 'failed',
          sourceError: 'nop.err.core.json.duplicate-key',
          errorCodes: ['nop.err.xui.grid.col-not-prop'],
        },
        {
          url: '/erp/notify/pages/ErpSysNotification/inbox.page.yaml',
          sourceStatus: 'ok',
          errorCodes: [],
        },
      ],
    }),
  );
  writeFileSync(
    path.join(dir, 'sitemap-summary.json'),
    JSON.stringify({
      displayName: 'Fixture',
      resources: [
        {
          id: 'p1',
          url: '/erp/md/pages/ErpMdCurrency/main.page.yaml',
          displayName: '币种',
          modulePath: 'erp/md',
          component: 'FLUX',
          resourceType: 'SUBM',
        },
        {
          id: 'p2',
          url: '/erp/notify/pages/ErpSysNotification/inbox.page.yaml',
          displayName: '我的通知',
          modulePath: 'erp/notify',
          component: 'FLUX',
          resourceType: 'SUBM',
        },
      ],
    }),
  );
  writeFileSync(
    path.join(dir, 'sitemap.json'),
    JSON.stringify({
      children: [
        {
          id: 'group',
          children: [
            {
              id: 'p1',
              url: '/erp/md/pages/ErpMdCurrency/main.page.yaml',
              roles: ['采购员', 'admin'],
              permissions: [],
            },
            {
              id: 'p2',
              url: '/erp/notify/pages/ErpSysNotification/inbox.page.yaml',
              roles: [],
              permissions: [],
            },
          ],
        },
      ],
    }),
  );
  writeFileSync(
    path.join(dir, 'runtime-analysis.json'),
    JSON.stringify({
      pages: [
        {
          url: '/erp/md/pages/ErpMdCurrency/main.page.yaml',
          entity: 'app.md.dao.entity.ErpMdCurrency',
          ormTable: 'erp_md_currency',
          sourceFiles: [
            'erp-md-web/src/main/resources/_vfs/erp/md/pages/ErpMdCurrency/main.page.yaml',
          ],
          fluxTwin: true,
          sourceStatus: 'failed',
          sourceError: 'nop.err.core.json.duplicate-key',
        },
        {
          url: '/erp/notify/pages/ErpSysNotification/inbox.page.yaml',
          entity: 'app.notify.dao.entity.ErpSysNotification',
          ormTable: 'erp_sys_notification',
          sourceFiles: [
            'erp-notify-web/src/main/resources/_vfs/erp/notify/pages/ErpSysNotification/inbox.page.yaml',
          ],
          fluxTwin: false,
          sourceStatus: 'ok',
        },
      ],
      source: { unresolved: ['/erp/ghost/pages/Ghost/main.page.yaml'], resolved: 2, appPages: 3 },
      model: {
        moduleAliases: { md: 'master-data' },
        moduleAliasConflicts: [],
        moduleMismatches: [
          {
            url: '/erp/md/pages/ErpMdCurrency/main.page.yaml',
            pageName: 'ErpMdCurrency',
            urlModule: 'md',
            entityModule: 'master-data',
            entity: 'app.md.dao.entity.ErpMdCurrency',
          },
        ],
      },
      i18n: {
        pages: [
          {
            url: '/erp/md/pages/ErpMdCurrency/main.page.yaml',
            sourceOnly: 3,
            resolvedOnly: 1,
            changed: 2,
          },
        ],
        totals: { sourceOnly: 3, resolvedOnly: 1, changed: 2 },
        readErrors: [],
      },
      pageSourceFailures: [
        {
          url: '/erp/md/pages/ErpMdCurrency/main.page.yaml',
          error: 'nop.err.core.json.duplicate-key',
          sourceFiles: [
            'erp-md-web/src/main/resources/_vfs/erp/md/pages/ErpMdCurrency/main.page.yaml',
          ],
          sourceFallback:
            'erp-md-web/src/main/resources/_vfs/erp/md/pages/ErpMdCurrency/main.page.yaml',
        },
      ],
      roleExposure: {
        available: true,
        roleCount: 2,
        pageResources: 2,
        pagesWithNoRoles: 1,
        pagesWithNoPermissions: 2,
        devProfileMayDisableAuth: true,
        devProfileWarning: 'every page resource has an empty permissions list',
        roles: { 采购员: 1, admin: 1 },
      },
    }),
  );
  return dir;
}

function cleanup(dir: string) {
  rmSync(dir, { recursive: true, force: true });
}

void test('walkPackages recognizes a runtime-capture-v1 workdir only when asked for it', async () => {
  const dir = makeRuntimeWorkdir();
  try {
    const defaultPipelines: string[] = [];
    for await (const found of walkPackages(dir)) defaultPipelines.push(found.dir);
    assert.deepEqual(defaultPipelines, []); // model-package-v1 only by default

    const runtimePipelines: string[] = [];
    for await (const found of walkPackages(dir, {
      pipelines: ['model-package-v1', RUNTIME_PACKAGE_PIPELINE],
    }))
      runtimePipelines.push(found.dir);
    assert.deepEqual(runtimePipelines, [dir]);
  } finally {
    cleanup(dir);
  }
});

void test('runtimePackageChunks turns manifest, pages and findings into backlinked chunks', async () => {
  const dir = makeRuntimeWorkdir();
  try {
    const manifest = JSON.parse(
      await (await import('node:fs/promises')).readFile(path.join(dir, 'manifest.json'), 'utf8'),
    );
    const { chunks, incompleteReasons } = await runtimePackageChunks(dir, manifest);

    assert.equal(chunks[0].kind, 'runtime-summary');
    assert.match(chunks[0].text, /security: rules=secret-rules-v1/);
    assert.match(chunks[0].text, /roles: 2 over 2 page resources/);

    const currency = chunks.find(
      (chunk) => chunk.chapterFile === 'page:/erp/md/pages/ErpMdCurrency/main.page.yaml',
    );
    assert.ok(currency);
    assert.equal(currency.kind, 'runtime-page');
    assert.match(currency.text, /entity: app\.md\.dao\.entity\.ErpMdCurrency orm: erp_md_currency/);
    assert.match(currency.text, /roles \(2\): 采购员, admin/);
    assert.match(currency.text, /i18n delta: sourceOnly=3 resolvedOnly=1 changed=2/);
    assert.match(currency.text, /backlink: sitemap-summary\.json#\/resources\/0/);
    assert.ok(currency.keywords.includes('app.md.dao.entity.ErpMdCurrency'));

    const kinds = new Set(chunks.map((chunk) => chunk.kind));
    assert.ok(kinds.has('runtime-finding'));
    const sourceFailure = chunks.find((chunk) =>
      chunk.chapterFile.startsWith('finding:source-failure:'),
    );
    assert.match(sourceFailure?.text ?? '', /nop\.err\.core\.json\.duplicate-key/);
    assert.match(sourceFailure?.text ?? '', /source fallback: erp-md-web/);
    assert.match(
      sourceFailure?.text ?? '',
      /backlink: runtime-analysis\.json#\/pageSourceFailures\/0/,
    );
    assert.ok(
      chunks.some((chunk) => chunk.chapterFile === 'finding:module-mismatch:ErpMdCurrency'),
    );
    assert.ok(
      chunks.some(
        (chunk) =>
          chunk.chapterFile === 'finding:unresolved-source:/erp/ghost/pages/Ghost/main.page.yaml',
      ),
    );
    assert.ok(chunks.some((chunk) => chunk.chapterFile.startsWith('finding:validation:')));
    assert.ok(
      chunks.some(
        (chunk) => chunk.chapterFile === 'finding:auth-profile:dev-profile-may-disable-auth',
      ),
    );
    assert.ok(chunks.some((chunk) => chunk.chapterFile === 'finding:i18n-delta:totals'));
    for (const chunk of chunks) assert.match(chunk.text, /backlink: /);

    // only a failed captured page makes the package incomplete; a failed page source
    // stays a finding because the resolved page is still usable
    assert.equal(incompleteReasons.length, 1);
    assert.match(incompleteReasons.join('; '), /1 page\(s\) failed/);
  } finally {
    cleanup(dir);
  }
});

void test('manifest-derived findings point at the original manifest entry', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-runtime-manifest-'));
  try {
    writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        pipeline: RUNTIME_PACKAGE_PIPELINE,
        packageKind: RUNTIME_PACKAGE_KIND,
        source: { baseUrl: 'http://x' },
        pages: { captured: 1, failed: 0 },
        files: [
          { url: '/erp/a/pages/A/main.page.yaml', sourceStatus: 'ok' },
          {
            url: '/erp/b/pages/B/main.page.yaml',
            sourceStatus: 'failed',
            sourceError: 'nop.err.core.json.duplicate-key',
          },
        ],
      }),
    );
    writeFileSync(
      path.join(dir, 'sitemap-summary.json'),
      JSON.stringify({ resources: [{ url: '/erp/a/pages/A/main.page.yaml' }] }),
    );
    const manifest = JSON.parse(
      await (await import('node:fs/promises')).readFile(path.join(dir, 'manifest.json'), 'utf8'),
    );
    const { chunks } = await runtimePackageChunks(dir, manifest);
    const finding = chunks.find((chunk) => chunk.chapterFile.startsWith('finding:source-failure:'));
    assert.match(finding?.text ?? '', /backlink: manifest\.json#\/files\/1/);
    assert.match(finding?.text ?? '', /nop\.err\.core\.json\.duplicate-key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test('a quarantined secret blocks the runtime package instead of indexing it', async () => {
  const dir = makeRuntimeWorkdir({ quarantined: true });
  try {
    const manifest = JSON.parse(
      await (await import('node:fs/promises')).readFile(path.join(dir, 'manifest.json'), 'utf8'),
    );
    await assert.rejects(
      () => runtimePackageChunks(dir, manifest),
      /quarantined secret match\(es\); refusing to index/,
    );
  } finally {
    cleanup(dir);
  }
});

void test('runtime chunks index idempotently and stay queryable by url, entity and error code', async () => {
  const dir = makeRuntimeWorkdir();
  const dbDir = mkdtempSync(path.join(tmpdir(), 'kqs-runtime-db-'));
  const dbFile = path.join(dbDir, 'kb.sqlite');
  const store = openStore(dbFile);
  try {
    const manifest = JSON.parse(
      await (await import('node:fs/promises')).readFile(path.join(dir, 'manifest.json'), 'utf8'),
    );
    const { chunks } = await runtimePackageChunks(dir, manifest);
    const args = {
      target: 'erp-runtime',
      docClass: 'runtime',
      s5At: null,
      chunks,
      contentVersion: 'v1',
    };
    const first = store.upsertDoc(args);
    assert.equal(first.inserted, chunks.length);
    const second = store.upsertDoc(args);
    assert.equal(second.inserted, 0);
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, chunks.length);
    assert.equal(store.docChunkCount('erp-runtime'), chunks.length);

    const reader = new DatabaseSync(dbFile, { readOnly: true });
    const hits = (query: string) => {
      const { match } = buildFtsQuery(query);
      assert.ok(match);
      return reader
        .prepare(
          `SELECT c.chapter_file AS file FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid
           WHERE chunks_fts MATCH ? ORDER BY bm25(chunks_fts), c.id`,
        )
        .all(match) as Array<{ file: string }>;
    };
    try {
      const byUrl = hits('/erp/md/pages/ErpMdCurrency/main.page.yaml');
      assert.ok(
        byUrl.some((row) => row.file === 'page:/erp/md/pages/ErpMdCurrency/main.page.yaml'),
      );
      const byEntity = hits('app.md.dao.entity.ErpMdCurrency');
      assert.ok(
        byEntity.some((row) => row.file === 'page:/erp/md/pages/ErpMdCurrency/main.page.yaml'),
      );
      const byError = hits('nop.err.core.json.duplicate-key');
      assert.ok(byError.some((row) => row.file.startsWith('finding:source-failure:')));
    } finally {
      reader.close();
    }
  } finally {
    store.close();
    cleanup(dir);
    rmSync(dbDir, { recursive: true, force: true });
  }
});
