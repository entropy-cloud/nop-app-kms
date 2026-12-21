import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCapture, compareCaptures, renderMarkdown, parseArgs } from '../compare-runtime.mjs';

function writeCapture(dir, { files, resources, actuator }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'sitemap-summary.json'),
    JSON.stringify({ nodeCount: resources.length, pageResourceCount: resources.length, resources })
  );
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ files, actuator: actuator ?? { requested: false } })
  );
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-test-'));
  const baseline = path.join(root, 'baseline');
  const current = path.join(root, 'current');
  const resource = (id, displayName = id) => ({
    id,
    url: `/erp/a/pages/${id}/main.page.yaml`,
    displayName,
    component: 'FLUX',
    modulePath: 'erp/a'
  });
  writeCapture(baseline, {
    files: [
      { url: '/erp/a/pages/A/main.page.yaml', sha256: 'a1', sourceSha256: 'sa1', status: 'ok', sourceStatus: 'ok', bytes: 10 },
      { url: '/erp/a/pages/B/main.page.yaml', sha256: 'b1', sourceSha256: 'sb1', status: 'ok', sourceStatus: 'ok', bytes: 20 },
      { url: '/erp/a/pages/D/main.page.yaml', sha256: 'd1', sourceSha256: 'sd1', status: 'ok', sourceStatus: 'ok', bytes: 30 }
    ],
    resources: [resource('A'), resource('B')],
    actuator: { requested: true, available: false }
  });
  writeCapture(current, {
    files: [
      { url: '/erp/a/pages/A/main.page.yaml', sha256: 'a1', sourceSha256: 'sa1', status: 'ok', sourceStatus: 'ok', bytes: 10 },
      { url: '/erp/a/pages/B/main.page.yaml', sha256: 'b2', sourceSha256: 'sb2', status: 'ok', sourceStatus: 'failed', bytes: 22 },
      { url: '/erp/a/pages/C/main.page.yaml', sha256: 'c1', sourceSha256: 'sc1', status: 'ok', sourceStatus: 'ok', bytes: 40 }
    ],
    resources: [resource('A'), resource('B', 'B renamed'), resource('C')],
    actuator: { requested: true, available: true }
  });
  return { root, baseline, current };
}

test('compareCaptures reports added, removed, changed, status and sitemap deltas', () => {
  const f = fixture();
  const diff = compareCaptures(loadCapture(f.baseline), loadCapture(f.current));

  assert.equal(diff.summary.pagesBefore, 3);
  assert.equal(diff.summary.pagesAfter, 3);
  assert.equal(diff.summary.added, 1);
  assert.equal(diff.summary.removed, 1);
  assert.equal(diff.summary.changed, 1);
  assert.equal(diff.summary.statusChanged, 1);
  assert.equal(diff.summary.sitemapAdded, 1);
  assert.equal(diff.summary.sitemapRemoved, 0);
  assert.equal(diff.summary.sitemapChanged, 1);
  assert.equal(diff.summary.hasDifferences, true);
  assert.equal(diff.actuator.availableBefore, false);
  assert.equal(diff.actuator.availableAfter, true);

  const changed = diff.pages.changed[0];
  assert.equal(changed.url, '/erp/a/pages/B/main.page.yaml');
  assert.equal(changed.pageChanged, true);
  assert.equal(changed.sourceChanged, true);

  const markdown = renderMarkdown(diff);
  assert.match(markdown, /## Added pages/);
  assert.match(markdown, /## Removed pages/);
  assert.match(markdown, /## Changed pages/);
  assert.match(markdown, /## Sitemap resource changes/);
});

test('identical captures report no differences', () => {
  const f = fixture();
  const diff = compareCaptures(loadCapture(f.baseline), loadCapture(f.baseline));
  assert.equal(diff.summary.hasDifferences, false);
  assert.match(renderMarkdown(diff), /No differences\./);
});

test('loadCapture treats the manifest as the captured set when present', () => {
  const f = fixture();
  const manifestFile = path.join(f.current, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.files = manifest.files.filter((file) => file.url.includes('/A/'));
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const capture = loadCapture(f.current);
  assert.equal(capture.summary.resources.length, 3);
  assert.equal(capture.files.size, 1);
});

test('loadCapture falls back to sitemap resources when manifest is absent', () => {
  const f = fixture();
  fs.rmSync(path.join(f.current, 'manifest.json'));
  const capture = loadCapture(f.current);
  assert.equal(capture.manifest, null);
  assert.equal(capture.files.size, 3);
  assert.equal(capture.files.get('/erp/a/pages/A/main.page.yaml').sha256, undefined);
});

test('parseArgs accepts kebab options and rejects positionals', () => {
  assert.deepEqual(parseArgs(['--baseline', 'a', '--current=b']), { baseline: 'a', current: 'b' });
  assert.throws(() => parseArgs(['positional']), /unexpected argument/);
});
