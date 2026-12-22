// tests/stages-s2.test.mjs — S2 per-page checkpoint/resume (offline fake mineru CLI).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { run as s2 } from '../src/core/stages/s2-convert.mjs';
import { writeYamlFile, readYamlFile } from '../src/config.mjs';

// fake mineru: serves deterministic per-page bodies, counts every invocation into
// a log file, and fails reads for pages listed in a fail-pages file (one run's
// crash point must not be baked into the script — the test edits the file).
const FAKE_CLI_TEMPLATE = [
  '#!/bin/sh',
  'echo "$@" >> "__LOG__"',
  'FAIL_PAGES="$(cat "__FAIL__" 2>/dev/null || true)"',
  'case "$1" in',
  '  read)',
  '    page="${2##*:}"',
  '    case ",$FAIL_PAGES," in *",$page,"*) exit 1;; esac',
  "    printf 'body of page %s\\n' \"$page\"",
  "    [ \"$page\" = \"2\" ] && printf '![fig](doc:imgs/page:1/fig.png)\\n'",
  '    exit 0',
  '    ;;',
  '  parse)',
  '    exit 0',
  '    ;;',
  'esac',
  '',
].join('\n');

// chunk the pipeline builds for page p (page 2 carries one mineru-locator image)
const expectedChunk = (p) => (p === 2
  ? '<a id="pdf-page-2"></a>\n\nbody of page 2\n![fig](doc:imgs/page:1/fig.png)\n'
  : `<a id="pdf-page-${p}"></a>\n\nbody of page ${p}\n`);
const expectedFull = () => [1, 2, 3, 4, 5].map(expectedChunk).join('\n');

async function readCount(logFile) {
  const lines = (await readFile(logFile, 'utf8')).trim().split('\n').filter((l) => l.startsWith('read '));
  return lines.map((l) => Number(l.match(/page:(\d+)$/)[1]));
}

async function makeS2Env({ failPages = '' } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 's2-test-'));
  const logFile = path.join(dir, 'calls.log');
  const failFile = path.join(dir, 'fail-pages');
  await writeFile(failFile, failPages);
  const cliPath = path.join(dir, 'fake-mineru.sh');
  await writeFile(cliPath, FAKE_CLI_TEMPLATE.replace('__LOG__', logFile).replace('__FAIL__', failFile));
  await chmod(cliPath, 0o755);
  const input = path.join(dir, 'in.pdf');
  await writeFile(input, 'pdf-bytes');
  const ctx = await makeCtx({
    config: {
      models: { classifier: { confidence_floor: 0.6 }, arbiter: {} },
      images: {},
      pipeline: {},
      engines: { converter: {
        endpoint: cliPath,
        'read-timeout-ms': 5000,
        'parse-timeout-ms': 5000,
        'poll-interval-ms': 1,
        'poll-max': 2,
      } },
    },
    input,
  });
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), { 'total-pages': 5 });
  return { ctx, logFile, failFile, pagesDir: path.join(ctx.outDir, 'conversion', 'pages') };
}

// place per-page checkpoints as if a previous run died right after page p
async function seedCheckpoints(pagesDir, pages) {
  await mkdir(pagesDir, { recursive: true });
  for (const p of pages) {
    await writeFile(path.join(pagesDir, `p${String(p).padStart(4, '0')}.md`), expectedChunk(p));
  }
}

test('S2: fresh run — full.md bytes, image registry, checkpoint dir cleaned up', async () => {
  const { ctx, logFile, pagesDir } = await makeS2Env();
  await s2(ctx);
  const full = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  assert.equal(full, expectedFull());
  const reg = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  assert.equal(reg.images.length, 1);
  assert.equal(reg.images[0].seq, 1);
  assert.equal(reg.images[0].page, 2, 'locator page:1 maps to pdf page 2');
  // The unified S2 registry: explicit source identity, no timestamp, no absolute path.
  const sha256Full = createHash('sha256').update('pdf-bytes').digest('hex');
  assert.equal(reg.source, 'in.pdf');
  assert.equal(reg['source-format'], 'pdf');
  assert.equal(reg['source-sha256-full'], sha256Full);
  assert.equal(reg['source-sha256'], sha256Full.slice(0, 12));
  assert.equal(reg['source-pdf'], undefined);
  assert.equal(reg['generated-at'], undefined);
  assert.equal(reg.images[0].file, 'mineru-locator::doc:imgs/page:1/fig.png');
  assert.match(reg.images[0].assetId, /^asset-loc-[0-9a-f]{64}$/);
  assert.equal(reg.images[0].verification.status, 'extracted');
  await assert.rejects(readFile(path.join(pagesDir, 'p0001.md')), /ENOENT/);
  assert.deepEqual(await readCount(logFile), [1, 2, 3, 4, 5]);
});

test('S2: resume reads only missing pages and reproduces byte-identical full.md', async () => {
  const { ctx, logFile, pagesDir } = await makeS2Env();
  await s2(ctx);
  const full1 = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');

  await seedCheckpoints(pagesDir, [1, 2, 3]);
  await rm(path.join(ctx.outDir, 'conversion', 'full.md'));
  await rm(logFile);
  await s2(ctx);

  const full2 = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  assert.equal(full2, full1, 'resume output must be byte-identical');
  assert.deepEqual(await readCount(logFile), [4, 5], 'checkpointed pages are not re-read');
  assert.ok(ctx.logs.some((l) => l.includes('restored 3/5')));
  await assert.rejects(readFile(path.join(pagesDir, 'p0001.md')), /ENOENT/, 'checkpoint dir removed on success');
});

test('S2: failed page is not checkpointed; resume retries it once failure clears', async () => {
  const { ctx, logFile, failFile, pagesDir } = await makeS2Env({ failPages: '3' });
  await s2(ctx);
  const full1 = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  assert.match(full1, /<!-- mineru read failed -->/);

  // simulate a kill with pages 1,2,4,5 checkpointed (page 3 always failed)
  await seedCheckpoints(pagesDir, [1, 2, 4, 5]);
  await rm(path.join(ctx.outDir, 'conversion', 'full.md'));
  await rm(logFile);
  await writeFile(failFile, '');
  await s2(ctx);

  const full2 = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  assert.equal(full2, expectedFull(), 'previously failed page is now really read');
  assert.deepEqual(await readCount(logFile), [3], 'only the failed page is retried');
  assert.ok(ctx.logs.some((l) => l.includes('restored 4/5')));
});

test('S2: corrupt and stray checkpoint files are ignored, their pages re-read', async () => {
  const { ctx, logFile, pagesDir } = await makeS2Env();
  await s2(ctx);
  const full1 = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');

  await seedCheckpoints(pagesDir, [1, 3, 4, 5]);
  await writeFile(path.join(pagesDir, 'p0002.md'), 'garbage without anchor');
  await writeFile(path.join(pagesDir, 'p0002.md.tmp'), 'leftover temp');
  await writeFile(path.join(pagesDir, 'p0099.md'), '<a id="pdf-page-99"></a>\n\nout of range\n');
  await rm(path.join(ctx.outDir, 'conversion', 'full.md'));
  await rm(logFile);
  await s2(ctx);

  const full2 = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  assert.equal(full2, full1);
  assert.deepEqual(await readCount(logFile), [2], 'only the corrupt page is re-read');
  assert.ok(ctx.logs.some((l) => l.includes('restored 4/5')));
});
