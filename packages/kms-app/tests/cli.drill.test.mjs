// tests/cli.drill.test.mjs — M2-WI2 Phase 6 / AC8 drill: one document ingest
// and one retrieval through the LOCAL CLI core, with NO HTTP server running.
//
// ingest: the same jobs.createJob intake + runner + waitForJob the canonical
// /f/upload face serves, against a temp data root and the suite's fake ingest
// pipeline. search: the same ServiceState + search() core the canonical
// NopKmsSearchApi__search op serves, against a freshly built temp index.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // packages/kms-app
const FAKE_INGEST = path.join(PACKAGE_ROOT, '..', 'kms-ingest', 'tests', 'fixtures', 'fake-ingest.mjs');



test('cli.drill: local ingest + search complete with no HTTP server', { timeout: 300_000 }, async (t) => {
  const corpusRoot = mkdtempSync(path.join(tmpdir(), 'kms-drill-corpus-'));
  const indexRoot = mkdtempSync(path.join(tmpdir(), 'kms-drill-index-'));
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'kms-drill-data-'));
  // The analyzed corpus fixture (same shape the conformance/parity rigs use):
  // one S5-done workdir with one chapter mentioning JSON-CODE.
  const doc = path.join(corpusRoot, 'org-b', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: JSON-CODE\npages: [47, 47]\nsummary: JSON-CODE definition\nkeywords: [json, register]\nsource: { pages: [47, 47] }\n',
  );
  const docFile = path.join(corpusRoot, 'drill.md');
  writeFileSync(docFile, '# drill doc\n\nJSON-CODE is a special register.\n');
  t.after(() => {
    rmSync(corpusRoot, { recursive: true, force: true });
    rmSync(indexRoot, { recursive: true, force: true });
    rmSync(dataRoot, { recursive: true, force: true });
  });

  // --- 1. index the temp corpus through the SAME indexer the `kms index`
  //     command runs (packages/kms-search/index.ts main) ---
  const { main: indexMain } = await import('../../kms-search/index.ts');
  const cfgPath = path.join(corpusRoot, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${corpusRoot}`,
      'index:',
      `  root: ${indexRoot}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', corpusRoot, '--config', cfgPath, '--json']), 0);

  // --- 2. local ingest: submit the document and wait, no server anywhere ---
  const { main: cliMain } = await import('../cli.mjs');
  const stdoutChunks = [];
  const originalStdout = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk) => {
    stdoutChunks.push(String(chunk));
    return true;
  });
  let ingestCode;
  try {
    ingestCode = await cliMain([
      'ingest',
      docFile,
      '--data-root',
      dataRoot,
      '--ingest-cli',
      FAKE_INGEST,
      '--until',
      'S6',
      '--timeout',
      '120',
    ]);
  } finally {
    process.stdout.write = originalStdout;
  }
  assert.equal(ingestCode, 0, `cli ingest failed: ${stdoutChunks.join('')}`);
  const ingestLines = stdoutChunks.join('').trim().split('\n').filter((line) => line.startsWith('{'));
  assert.ok(ingestLines.length >= 1, 'the ingest command printed one result line per job');
  const ingestResult = JSON.parse(ingestLines.at(-1));
  assert.equal(ingestResult.status, 'succeeded', JSON.stringify(ingestResult));
  assert.ok(ingestResult.jobId, 'the job id is reported');

  // --- 3. local search: the same search() core the canonical op serves ---
  const searchChunks = [];
  process.stdout.write = ((chunk) => {
    searchChunks.push(String(chunk));
    return true;
  });
  let searchCode;
  try {
    searchCode = await cliMain([
      'search',
      'JSON-CODE',
      '--corpus',
      corpusRoot,
      '--index-root',
      indexRoot,
      '--limit',
      '5',
    ]);
  } finally {
    process.stdout.write = originalStdout;
  }
  assert.equal(searchCode, 0, `cli search failed: ${searchChunks.join('')}`);
  const searchResult = JSON.parse(searchChunks.join(''));
  assert.ok(searchResult.total >= 1, 'the drill query hits the freshly built index');
  assert.ok(
    searchResult.results.some((hit) => String(hit.doc).includes('fee-doc')),
    JSON.stringify(searchResult.results?.slice(0, 2)),
  );
});
