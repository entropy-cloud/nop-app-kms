// tests/files.test.mjs — the /f/download record registry: relative dataRoot
// must resolve against the repo root (a raw relative mkdir under a stale cwd
// spins the Node mkdirp loop forever), plus put/get round-trip basics.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { REPO_ROOT } from '../src/config.mjs';
import { FILE_RECORD_KINDS, createFileRegistry } from '../src/files.mjs';

function tmpRoot() {
  return path.join(tmpdir(), 'kms-files-test');
}

test('createFileRegistry resolves a relative dataRoot against the repo root', async () => {
  const base = await mkdtemp(tmpRoot());
  const relative = path.relative(REPO_ROOT, base);
  assert.ok(!path.isAbsolute(relative), 'precondition: the test root is addressed relatively');

  const registry = createFileRegistry({ dataRoot: relative });
  const record = await registry.put({
    kind: 'job-input',
    ownerId: 'job_2026122800000000_00000000',
    fileName: 'sample.pdf',
    mimeType: 'application/pdf',
    sha256: 'aa'.repeat(32),
    bizObjName: 'KmsIngestJob',
    fieldName: 'input',
  });

  // The record must land in the tmp dir (repo-root resolution), never in a
  // cwd-joined relative directory.
  const expectedDir = path.join(base, 'files');
  const expectedFile = path.join(expectedDir, `${record.fileId}.json`);
  assert.ok(existsSync(expectedFile), `record written to ${expectedFile}`);
  const raw = JSON.parse(await readFile(expectedFile, 'utf8'));
  assert.equal(raw.fileId, record.fileId);
  assert.equal(raw.kind, 'job-input');

  const roundtrip = await registry.get(record.fileId);
  assert.equal(roundtrip?.fileName, 'sample.pdf');
  assert.equal(await registry.get('not-a-uuid'), null);

  await rm(base, { recursive: true, force: true });
});

test('createFileRegistry accepts an absolute dataRoot unchanged', async () => {
  const base = await mkdtemp(tmpRoot());
  const registry = createFileRegistry({ dataRoot: base });
  const record = await registry.put({
    kind: 'job-log',
    ownerId: 'job_2026122800000000_00000001',
    fileName: 'worker.log',
    mimeType: 'text/plain',
    sha256: null,
    bizObjName: 'KmsIngestJob',
    fieldName: 'log',
  });
  assert.ok(existsSync(path.join(base, 'files', `${record.fileId}.json`)));
  const names = await readdir(path.join(base, 'files'));
  assert.equal(names.length, 1);
  await rm(base, { recursive: true, force: true });
});

test('file record kinds are exported closed', () => {
  assert.deepEqual([...FILE_RECORD_KINDS], [
    'job-input',
    'job-result',
    'job-file',
    'job-log',
    'batch-result',
  ]);
});
