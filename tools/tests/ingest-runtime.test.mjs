import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  unwrapApiPayload,
  walkSiteMap,
  pageUrlToRelativePath,
  pageSourceRelativePath,
  modulePathOf,
  validatePage,
  parseArgs,
  isExternalUrl,
  capture
} from '../ingest-runtime.mjs';

const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

const SITE = {
  displayName: 'Test Site',
  locale: 'zh-CN',
  children: [
    {
      id: 'group-md',
      component: 'layout',
      children: [
        { id: 'p-material', component: 'FLUX', resourceType: 'SUBM', url: '/erp/md/pages/ErpMdMaterial/main.page.yaml' },
        { id: 'p-partner', component: 'FLUX', resourceType: 'SUBM', url: '/erp/md/pages/ErpMdPartner/main.page.yaml' }
      ]
    },
    { id: 'p-amis', component: 'AMIS', resourceType: 'SUBM', url: '/erp/md/pages/Legacy/main.page.yaml' }
  ]
};

test('walkSiteMap flattens children and resources without double counting', () => {
  // NOP serializes the same forest twice: `children` and `resources`.
  const walked = walkSiteMap({ ...SITE, resources: SITE.children });
  assert.equal(walked.nodes.length, 4); // 1 group + 3 pages
  assert.equal(walked.pageResources.length, 3);
  assert.deepEqual(walked.pageResources.map((r) => r.id).sort(), ['p-amis', 'p-material', 'p-partner']);
  assert.equal(walked.duplicates.length, 2); // the two duplicated top-level groups
});

test('pageUrlToRelativePath mirrors the VFS path and rewrites the extension', () => {
  assert.equal(
    pageUrlToRelativePath('/erp/md/pages/ErpMdMaterial/main.page.yaml'),
    'erp/md/pages/ErpMdMaterial/main.page.json'
  );
  assert.equal(pageUrlToRelativePath('/nop/main/pages/a/b.page.yaml?x=1#frag'), 'nop/main/pages/a/b.page.json');
  assert.equal(pageUrlToRelativePath('/a/b/page.json'), 'a/b/page.json');
  assert.equal(pageUrlToRelativePath('/a/b/raw'), 'a/b/raw.json');
  assert.throws(() => pageUrlToRelativePath('/a/../etc/passwd.page.yaml'), /unsafe page url/);
  assert.throws(() => pageUrlToRelativePath('C:\\tmp\\x.page.yaml'), /unsafe page url/);
  assert.throws(() => pageUrlToRelativePath(''), /page url is empty/);
});

test('pageSourceRelativePath keeps the source beside the rendered page', () => {
  assert.equal(
    pageSourceRelativePath('/erp/md/pages/ErpMdMaterial/main.page.yaml'),
    'erp/md/pages/ErpMdMaterial/main.page.source.json'
  );
  assert.equal(pageSourceRelativePath('/a/b/page.json'), 'a/b/page.source.json');
  assert.equal(pageSourceRelativePath('/a/b/raw'), 'a/b/raw.source.json');
});

test('modulePathOf derives the VFS module path', () => {
  assert.equal(modulePathOf('/erp/md/pages/ErpMdMaterial/main.page.yaml'), 'erp/md');
  assert.equal(modulePathOf('/nop/main/pages/a.page.yaml'), 'nop/main');
  assert.equal(modulePathOf('/not-a-page'), null);
});

test('validatePage accepts a page root and rejects embedded nop error codes', () => {
  const good = validatePage({ type: 'page', name: 'main', body: { type: 'crud', columns: [{ type: 'grid' }] } });
  assert.equal(good.ok, true);
  assert.equal(good.rootType, 'page');
  assert.deepEqual(good.topLevelKeys, ['type', 'name', 'body']);
  assert.equal(good.typeTokens.page, 1);
  assert.equal(good.typeTokens.crud, 1);

  const bad = validatePage({ type: 'page', body: { type: 'crud' }, msg: 'nop.err.xui.grid.col-not-prop' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errorCodes, ['nop.err.xui.grid.col-not-prop']);

  const notPage = validatePage({ code: 'nop.err.biz.unknown-biz-obj-name', msg: 'x' });
  assert.equal(notPage.ok, false);
  assert.equal(notPage.rootType, null);
});

test('unwrapApiPayload unwraps data and surfaces in-band errors', () => {
  assert.deepEqual(unwrapApiPayload({ data: { accessToken: 't' } }), { accessToken: 't' });
  assert.throws(() => unwrapApiPayload({ code: 'nop.err.biz.unknown-biz-obj-name', msg: 'no' }), /unknown-biz-obj-name/);
  assert.throws(() => unwrapApiPayload({ errors: [{ message: 'bad query' }] }), /bad query/);
});

test('parseArgs supports --key value, --key=value and boolean flags', () => {
  assert.deepEqual(parseArgs(['--base', 'http://x', '--actuator', '--limit=5', '--all-components']), {
    base: 'http://x',
    actuator: true,
    limit: '5',
    allComponents: true
  });
  assert.throws(() => parseArgs(['positional']), /unexpected argument/);
});

test('isExternalUrl only matches absolute http(s) urls', () => {
  assert.equal(isExternalUrl('https://example.com/x'), true);
  assert.equal(isExternalUrl('/erp/md/pages/x.page.yaml'), false);
});

/** Fixture NOP server: sitemap + one page + optional NopActuator handlers. */
function startFixtureServer({
  actuatorHandlers = null,
  pageBody = { password: 'hunter2', apiToken: JWT },
  sitemapDescription = 'jdbc:mysql://root:pa55w0rd@db:3306/x',
  rejectLocale = false,
  sitemapUrls = ['/erp/a/pages/Foo/main.page.yaml']
} = {}) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const send = (payload, status = 200) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
      };
      if (url.pathname === '/r/LoginApi__login') return send({ data: { accessToken: 'session-token' } });
      if (url.pathname === '/r/SiteMapApi__getSiteMap') {
        if (rejectLocale && JSON.parse(body || '{}').locale)
          return send({
            code: 'nop.err.graphql.unknown-operation-arg',
            msg: '操作[SiteMapApi__getSiteMap]没有定义参数[locale],允许的参数为:[siteId, includeFunctionPoints]'
          });
        return send({
          data: {
            displayName: 'Fixture',
            locale: 'en',
            children: sitemapUrls.map((pageUrl, index) => ({
              id: `p${index + 1}`,
              component: 'FLUX',
              url: pageUrl,
              // a credential-bearing connection string inside menu metadata
              description: sitemapDescription
            }))
          }
        });
      }
      if (url.pathname === '/r/PageProvider__getPage')
        return send({ data: { type: 'page', body: pageBody } });
      if (url.pathname === '/r/PageProvider__getPageSource')
        return send({ data: { type: 'page', i18n: { title: 'Hello' } } });
      const prefix = '/r/NopActuator__';
      if (url.pathname.startsWith(prefix)) {
        const id = url.pathname.slice(prefix.length);
        const handler = actuatorHandlers?.[id];
        if (!handler) return send({ code: 'nop.err.biz.unknown-biz-obj-name', msg: '未定义的业务对象:NopActuator' });
        const out = handler(JSON.parse(body || '{}'));
        if (out && out.raw !== undefined) return send(out.raw, out.status ?? 200);
        if (out && out.error) return send({ code: out.error, msg: out.error, status: -1 });
        return send({ data: out });
      }
      return send({}, 404);
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })
    )
  );
}

async function withCapture(options, fn) {
  const fixture = await startFixtureServer(options);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-runtime-'));
  try {
    return await fn({ base: fixture.base, outDir });
  } finally {
    fixture.close();
  }
}

const readAllFiles = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? readAllFiles(path.join(dir, entry.name)) : [fs.readFileSync(path.join(dir, entry.name), 'utf8')]
    )
    .join('\n');

test('capture redacts secrets before writing any artifact and records decisions in the manifest', async () => {
  await withCapture({}, async ({ base, outDir }) => {
    const { manifest, exitCode } = await capture({
      base,
      user: 'fixture-user',
      password: 'fixture-password',
      output: outDir,
      pageSource: true,
      actuator: true
    });

    assert.equal(manifest.pages.captured, 1);
    assert.equal(manifest.pages.sourceCaptured, 1);
    assert.equal(manifest.security.rulesVersion, 'secret-rules-v1');
    assert.ok(manifest.security.scannedFiles >= 5);
    // page: password -> redact, JWT under apiToken -> quarantine; sitemap description -> quarantine
    assert.equal(manifest.security.decisions.redact, 1);
    assert.equal(manifest.security.decisions.quarantine, 2);
    assert.equal(manifest.security.quarantined.length, 2);
    for (const entry of manifest.security.quarantined) {
      assert.match(entry.valueSha256, /^[0-9a-f]{64}$/);
      assert.equal('value' in entry, false);
    }
    // per-file decision counts are present for files that matched
    assert.ok(manifest.security.files.every((entry) => entry.matches > 0 && entry.decisions));
    assert.equal(exitCode, 1); // quarantine keeps the capture non-clean

    const everything = readAllFiles(outDir);
    for (const secret of ['hunter2', 'pa55w0rd', JWT]) {
      assert.equal(everything.includes(secret), false, `secret leaked to disk: ${secret}`);
    }
    assert.match(everything, /\[REDACTED:SEC-KEY-PASSWORD\]/);
    assert.match(everything, /\[QUARANTINED:SEC-VALUE-JWT\]/);
  });
});

test('actuator capture is capabilities-driven and distinguishes every endpoint status', async () => {
  const actuatorHandlers = {
    capabilities: () => ({
      debugMode: true,
      endpoints: [
        { id: 'models', enabled: true },
        { id: 'model', enabled: true },
        { id: 'beans', enabled: true },
        { id: 'config', enabled: false },
        { id: 'graphqlSchema', enabled: true },
        { id: 'graphqlOperations', enabled: true },
        { id: 'vfs', enabled: true }
      ]
    }),
    models: () => ({ meta: {}, items: [] }),
    beans: () => ({ error: 'nop.err.actuator.permission-denied' }),
    graphqlSchema: () => ({ raw: 'not-json{' }),
    graphqlOperations: () => ({ meta: { truncated: true, hasMore: true, warnings: ['limit-clamped'] }, items: [] }),
    vfs: () => ({ error: 'nop.err.biz.unknown-biz-obj-name' })
  };
  await withCapture({ actuatorHandlers, pageBody: { ok: true }, sitemapDescription: null }, async ({ base, outDir }) => {
    const { manifest, exitCode } = await capture({
      base,
      user: 'u',
      password: 'p',
      output: outDir,
      actuator: true
    });
    const endpoints = manifest.actuator.endpoints;
    assert.equal(manifest.actuator.available, true);
    assert.equal(manifest.actuator.capabilities.enabled.includes('models'), true);
    assert.equal(manifest.actuator.capabilities.disabled.includes('config'), true);

    assert.equal(endpoints.capabilities.status, 'ok');
    assert.equal(endpoints.models.status, 'ok');
    assert.equal(endpoints.models.file, 'actuator/models.json');
    assert.ok(endpoints.models.bytes > 0);
    assert.match(endpoints.models.sha256, /^[0-9a-f]{64}$/);
    assert.equal(endpoints.model.status, 'skipped'); // requires --model-path
    assert.equal(endpoints.beans.status, 'forbidden');
    assert.equal(endpoints.beans.file, null);
    assert.equal(endpoints.beans.errorCode, 'nop.err.actuator.permission-denied');
    assert.equal(endpoints.config.status, 'gated');
    assert.equal(endpoints.graphqlSchema.status, 'failed');
    assert.equal(endpoints.graphqlOperations.status, 'ok');
    assert.equal(endpoints.graphqlOperations.truncated, true);
    assert.equal(endpoints.graphqlOperations.hasMore, true);
    assert.deepEqual(endpoints.graphqlOperations.warnings, ['limit-clamped']);
    assert.equal(endpoints.vfs.status, 'unsupported');
    assert.equal(exitCode, 1); // one failed endpoint
  });
});

test('an absent actuator surface is recorded as unsupported and never changes page results', async () => {
  await withCapture({ actuatorHandlers: null, pageBody: { ok: true }, sitemapDescription: null }, async ({ base, outDir }) => {
    const { manifest, exitCode } = await capture({ base, user: 'u', password: 'p', output: outDir, actuator: true });
    assert.equal(manifest.pages.captured, 1);
    assert.equal(manifest.actuator.available, false);
    assert.equal(manifest.actuator.endpoints.capabilities.status, 'unsupported');
    for (const entry of Object.values(manifest.actuator.endpoints)) assert.equal(entry.status, 'unsupported');
    assert.equal(exitCode, 0);
  });
});

test('an app that rejects the optional sitemap locale argument degrades instead of aborting', async () => {
  await withCapture({ rejectLocale: true, pageBody: { ok: true }, sitemapDescription: null }, async ({ base, outDir }) => {
    const { manifest } = await capture({
      base,
      user: 'u',
      password: 'p',
      output: outDir,
      locale: 'zh-CN'
    });
    assert.equal(manifest.source.localeArgRejected, true);
    assert.equal(manifest.pages.captured, 1);
  });
});

test('an unsafe sitemap url is recorded as a failed page instead of aborting the capture', async () => {
  await withCapture(
    { sitemapUrls: ['/erp/bad/', '/erp/a/pages/Foo/main.page.yaml'], pageBody: { ok: true }, sitemapDescription: null },
    async ({ base, outDir }) => {
      const { manifest } = await capture({ base, user: 'u', password: 'p', output: outDir });
      assert.equal(manifest.pages.captured, 1);
      assert.equal(manifest.pages.failed, 1);
      const failed = manifest.files.find((file) => file.status === 'failed');
      assert.match(failed.error, /unsafe page url/);
    }
  );
});

test('a gated actuator surface is recorded as gated and never aborts the capture', async () => {
  const actuatorHandlers = { capabilities: () => ({ error: 'nop.err.actuator.feature-disabled' }) };
  await withCapture({ actuatorHandlers, pageBody: { ok: true }, sitemapDescription: null }, async ({ base, outDir }) => {
    const { manifest } = await capture({ base, user: 'u', password: 'p', output: outDir, actuator: true });
    assert.equal(manifest.pages.captured, 1);
    assert.equal(manifest.actuator.available, false);
    assert.equal(manifest.actuator.endpoints.capabilities.status, 'gated');
    for (const entry of Object.values(manifest.actuator.endpoints)) assert.equal(entry.status, 'gated');
  });
});
