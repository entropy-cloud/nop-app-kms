// tests/packager.test.mjs — the result packager: manifest content and hashes
// matching the archive, the public result identity (no filesystem path), the
// atomic rename, workdir discovery failures and temp-file cleanup.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { loadConfig } from '../src/config.mjs';
import { createJobRecord } from '../src/job.mjs';
import { PackagingError, packageJob, normalizeManifest } from '../src/packager.mjs';
import { JobStore } from '../src/store.mjs';
import { SERVICE_NAME, VERSION } from '../src/version.mjs';

const AT = Date.parse('2026-12-21T13:55:00.123Z');
const ID = 'job_20261221135500_ab12cd34';
const SHA = 'a'.repeat(64);

const config = loadConfig({ env: {} }).config;

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function readZipEntries(buffer) {
  const eocdOffset = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(eocdOffset), 0x06054b50, 'EOCD signature');
  const total = buffer.readUInt16LE(eocdOffset + 10);
  let cursor = buffer.readUInt32LE(eocdOffset + 16);
  const entries = [];
  for (let i = 0; i < total; i += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, 'central header signature');
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const payload = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? inflateRawSync(payload) : Buffer.from(payload);
    entries.push({ name, crc, data });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

async function setup(t, { workdirs = ['manual'], input = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-packager-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await JobStore.open({ dataRoot: root, now: () => AT });
  t.after(() => store.close());

  const staged = path.join(store.tmpDir, 'upload.pdf');
  await writeFile(staged, '%PDF-1.4 test');
  const record = createJobRecord({
    id: ID,
    at: AT,
    input: { filename: 'manual.pdf', size: 12, sha256: SHA, ...input },
    options: { until: 'S6', profile: 'default', target: 'manual', priority: 0 },
    retentionMs: 604800000,
    maxAttempts: 3,
  });
  await store.findOrCreate({
    makeRecord: () => structuredClone(record),
    contentKey: record.contentKey,
    stagedInput: staged,
  });
  const job = await store.claimNext({ at: AT + 1000, totalStages: config.pipeline.stages.length });
  const paths = await store.jobPaths(job);
  for (const name of workdirs) await mkdir(path.join(paths.outputRoot, name), { recursive: true });
  return { root, store, job, paths };
}

async function writeWorkdirFile(workdir, relative, content) {
  const file = path.join(workdir, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

test('packageJob writes a ZIP whose entries match the manifest hashes', async (t) => {
  const { store, job, paths } = await setup(t);
  const workdir = path.join(paths.outputRoot, 'manual');
  const sources = {
    'state.yaml': 'pipeline: analyzed-pipeline-v1\n',
    'chapters/ch1.md': '# chapter one\n',
    'empty.bin': '',
    '章节/报告.md': 'unicode\n',
  };
  for (const [relative, content] of Object.entries(sources)) {
    await writeWorkdirFile(workdir, relative, content);
  }

  const at = AT + 5000;
  const result = await packageJob({ store, job, config, at });

  assert.equal(result.workdir, workdir);
  assert.equal(result.zip.filename, `manual-${ID.slice(-8)}.zip`);
  assert.deepEqual(Object.keys(result.zip).sort(), ['filename', 'sha256', 'size']);
  const zipBytes = await readFile(paths.resultPath);
  assert.equal(result.zip.size, zipBytes.length);
  assert.equal(result.zip.sha256, sha256(zipBytes));

  const manifestBytes = await readFile(paths.manifestPath);
  const manifest = JSON.parse(manifestBytes);
  const expectedFiles = Object.entries(sources)
    .map(([relative, content]) => ({
      path: relative,
      size: Buffer.byteLength(content),
      sha256: sha256(Buffer.from(content)),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  assert.deepEqual(manifest, {
    schemaVersion: 1,
    jobId: ID,
    target: 'manual',
    input: {
      filename: 'manual.pdf',
      sha256: SHA,
      size: 12,
      format: 'pdf',
      detectedBy: 'content-type+extension',
    },
    converter: null,
    assets: { count: 0, bytes: 0 },
    options: { until: 'S6', profile: 'default', target: 'manual' },
    pipeline: { stages: config.pipeline.stages },
    createdAt: job.createdAt,
    finishedAt: new Date(at).toISOString(),
    files: expectedFiles,
    generator: { service: SERVICE_NAME, version: VERSION },
  });
  assert.equal(result.manifest.path, paths.manifestPath);
  assert.equal(result.manifest.sha256, sha256(manifestBytes));
  assert.deepEqual(result.files, {
    count: expectedFiles.length,
    bytes: expectedFiles.reduce((sum, file) => sum + file.size, 0),
  });

  const entries = readZipEntries(zipBytes);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    [...expectedFiles.map((file) => file.path), '_pipeline/manifest.json'].sort(),
  );
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  for (const file of expectedFiles) {
    const entry = byName.get(file.path);
    assert.equal(entry.data.length, file.size, file.path);
    assert.equal(sha256(entry.data), file.sha256, file.path);
  }
  assert.deepEqual(byName.get('_pipeline/manifest.json').data, manifestBytes);
});

test('the public result carries no filesystem path and validates as a terminal record', async (t) => {
  const { root, store, job, paths } = await setup(t);
  await writeWorkdirFile(path.join(paths.outputRoot, 'manual'), 'state.yaml', 'x\n');

  const at = AT + 5000;
  const packaged = await packageJob({ store, job, config, at });
  const result = {
    workdir: path.basename(packaged.workdir),
    zip: packaged.zip,
    files: packaged.files,
    published: null,
  };
  assert.equal(result.workdir, 'manual');
  const text = JSON.stringify(result);
  assert.ok(!text.includes(root), 'the data root never appears in the public result');
  assert.ok(!text.includes(paths.jobDir), 'the job directory never appears in the public result');
  assert.ok(!text.includes(paths.outputRoot), 'the workdir path never appears in the public result');

  const finished = await store.finish(job.id, { status: 'succeeded', at, exitCode: 0, result });
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.result, result);
});

test('the ZIP appears only by rename and leaves no staging artifacts', async (t) => {
  const { store, job, paths } = await setup(t);
  await writeWorkdirFile(path.join(paths.outputRoot, 'manual'), 'state.yaml', 'x\n');
  await packageJob({ store, job, config, at: AT + 5000 });

  assert.equal(existsSync(paths.resultPath), true);
  await assert.rejects(stat(`${paths.resultPath}.tmp`), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(paths.jobDir, '.manifest')), { code: 'ENOENT' });
});

test('packaging is deterministic for the same workdir and timestamp', async (t) => {
  const { store, job, paths } = await setup(t);
  const workdir = path.join(paths.outputRoot, 'manual');
  await writeWorkdirFile(workdir, 'state.yaml', 'pipeline: analyzed-pipeline-v1\n');
  await writeWorkdirFile(workdir, 'chapters/ch1.md', '# one\n');

  const at = AT + 5000;
  const first = await packageJob({ store, job, config, at });
  const firstBytes = await readFile(paths.resultPath);
  const second = await packageJob({ store, job, config, at });
  const secondBytes = await readFile(paths.resultPath);

  assert.equal(first.zip.sha256, second.zip.sha256);
  assert.equal(first.manifest.sha256, second.manifest.sha256);
  assert.deepEqual(firstBytes, secondBytes);
});

test('a PDF manifest has converter null and counts assets under images/assets', async (t) => {
  const { store, job, paths } = await setup(t);
  const workdir = path.join(paths.outputRoot, 'manual');
  await writeWorkdirFile(workdir, 'state.yaml', 'pipeline: analyzed-pipeline-v1\n');
  await writeWorkdirFile(workdir, 'images/assets/fig-1.png', Buffer.from([1, 2, 3]));
  await writeWorkdirFile(workdir, 'images/assets/nested/fig-2.png', Buffer.from([4, 5]));
  // Both asset roots are counted for every format; PDF images happen to live
  // under images/assets/.
  await writeWorkdirFile(workdir, 'media/also-counted.bin', Buffer.from([9, 9, 9, 9]));

  const packaged = await packageJob({ store, job, config, at: AT + 5000 });
  const manifest = JSON.parse(await readFile(paths.manifestPath, 'utf8'));
  assert.equal(manifest.input.format, 'pdf');
  assert.equal(manifest.input.detectedBy, 'content-type+extension');
  assert.equal(manifest.converter, null);
  assert.deepEqual(manifest.assets, { count: 3, bytes: 9 });
  assert.equal(JSON.stringify(manifest).includes(paths.jobDir), false);
});

test('a docx manifest carries its converter and counts assets under media', async (t) => {
  const converter = { engine: 'nop-cli', version: '2.0' };
  const { store, job, paths } = await setup(t, {
    workdirs: ['report'],
    input: {
      filename: 'report.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      format: 'docx',
      detectedBy: 'content-type+extension',
    },
  });
  const workdir = path.join(paths.outputRoot, 'report');
  await writeWorkdirFile(workdir, 'conversion/meta.yaml', 'converter:\n  engine: nop-cli\n  version: "2.0"\n');
  await writeWorkdirFile(workdir, 'media/image-1.png', Buffer.from([1, 2, 3, 4]));
  await writeWorkdirFile(workdir, 'media/nested/image-2.png', Buffer.from([5, 6]));
  await writeWorkdirFile(workdir, 'images/assets/pdf-only.png', Buffer.from([7]));

  const packaged = await packageJob({ store, job, config, at: AT + 5000, converter });
  const manifest = JSON.parse(await readFile(paths.manifestPath, 'utf8'));
  assert.equal(manifest.input.format, 'docx');
  assert.equal(manifest.input.detectedBy, 'content-type+extension');
  assert.deepEqual(manifest.converter, converter);
  // Both roots count: media/ (2 files, 6 bytes) plus images/assets/ (1 file).
  assert.deepEqual(manifest.assets, { count: 3, bytes: 7 });
});

test('a legacy manifest normalizes to the documented defaults', () => {
  const legacy = {
    schemaVersion: 1,
    jobId: ID,
    target: 'manual',
    input: { filename: 'manual.pdf', sha256: SHA, size: 12 },
    options: { until: 'S6', profile: 'default', target: 'manual' },
    pipeline: { stages: ['S0-structure-source'] },
    createdAt: '2026-12-21T13:55:00.123Z',
    finishedAt: '2026-12-21T13:55:05.123Z',
    files: [],
    generator: { service: SERVICE_NAME, version: VERSION },
  };
  const normalized = normalizeManifest(legacy);
  assert.deepEqual(normalized.input, {
    filename: 'manual.pdf',
    sha256: SHA,
    size: 12,
    format: 'pdf',
    detectedBy: 'content-type+extension',
  });
  assert.equal(normalized.converter, null);
  assert.deepEqual(normalized.assets, { count: 0, bytes: 0 });
  assert.equal(normalized.schemaVersion, 1);
});

test('zero or several workdirs is a packaging error and writes nothing', async (t) => {
  for (const [workdirs, reason] of [
    [[], 'workdir-missing'],
    [['one', 'two'], 'workdir-ambiguous'],
  ]) {
    const { store, job, paths } = await setup(t, { workdirs });
    await assert.rejects(packageJob({ store, job, config, at: AT + 5000 }), (error) => {
      assert.ok(error instanceof PackagingError);
      assert.equal(error.code, 'packaging-failed');
      assert.equal(error.reason, reason);
      assert.equal(error.details.reason, reason);
      return true;
    });
    assert.equal(existsSync(paths.resultPath), false);
    await assert.rejects(stat(`${paths.resultPath}.tmp`), { code: 'ENOENT' });
    await store.close();
  }
});

test('a mid-package failure removes the temp ZIP and the manifest staging', async (t) => {
  const { store, job, paths } = await setup(t);
  const workdir = path.join(paths.outputRoot, 'manual');
  await writeWorkdirFile(workdir, 'state.yaml', 'x\n');
  await symlink(path.join(workdir, 'state.yaml'), path.join(workdir, 'link.yaml'));

  await assert.rejects(packageJob({ store, job, config, at: AT + 5000 }), (error) => {
    assert.equal(error.name, 'ZipPathError');
    return true;
  });
  assert.equal(existsSync(paths.resultPath), false);
  await assert.rejects(stat(`${paths.resultPath}.tmp`), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(paths.jobDir, '.manifest')), { code: 'ENOENT' });
});

test('a workdir file colliding with the manifest path is refused', async (t) => {
  const { store, job, paths } = await setup(t);
  const workdir = path.join(paths.outputRoot, 'manual');
  await writeWorkdirFile(workdir, '_pipeline/manifest.json', '{"mine":true}\n');

  await assert.rejects(packageJob({ store, job, config, at: AT + 5000 }), (error) => {
    assert.ok(error instanceof PackagingError);
    assert.equal(error.reason, 'manifest-collision');
    return true;
  });
  assert.equal(existsSync(paths.resultPath), false);
});
