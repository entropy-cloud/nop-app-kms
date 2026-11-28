// tests/telemetry.test.mjs — WI6 generation cost stream: exact TelemetryCost row
// shape (no `id`), ceil(chars/4) tokens, JSON-aware redaction, `cost:<digest>` replay
// dedupe against active AND rotated files, and additive CLI hooks on generate/publish.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  WIKI_COST_FIELDS,
  WikiCostWriter,
  buildWikiCostRow,
  redactCostRow,
  tokensFromChars,
  wikiCostDedupeKey,
} from '../lib/telemetry.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const generateFixture = fileURLToPath(new URL('./fixtures/generate/corpus', import.meta.url));
const publishFixture = fileURLToPath(new URL('./fixtures/publish/corpus', import.meta.url));

// Mirrors `TelemetryCost` in tools/knowledge-query/src/telemetry.ts. Kept as a literal:
// cross-package source imports are forbidden, so parity is pinned by value here.
const TELEMETRY_COST_KEYS = [
  'traceId', 'library', 'stage', 'model', 'inputTokens', 'outputTokens', 'ms', 'outcome',
];

test('cost row shape matches TelemetryCost exactly; tokens are ceil(chars/4)', () => {
  assert.deepEqual(WIKI_COST_FIELDS, TELEMETRY_COST_KEYS);
  assert.equal(tokensFromChars(0), 0);
  assert.equal(tokensFromChars(1), 1);
  assert.equal(tokensFromChars(4), 1);
  assert.equal(tokensFromChars(5), 2);

  const row = buildWikiCostRow({
    traceId: 'trace-1', library: 'alpha', stage: 'generate',
    promptChars: 5, outputChars: 9, ms: 12,
  });
  assert.deepEqual(Object.keys(row), TELEMETRY_COST_KEYS);
  assert.equal(row.inputTokens, 2);
  assert.equal(row.outputTokens, 3);
  assert.equal(row.model, 'deterministic');
  assert.equal(row.outcome, 'ok');
  assert.equal('id' in row, false, 'cost rows carry no id');
  assert.match(wikiCostDedupeKey(row), /^cost:[0-9a-f]{64}$/);
});

test('JSON-aware redaction drops unknown/secret keys and masks secret-like strings', () => {
  const row = redactCostRow({
    traceId: 'trace-2', library: 'alpha', stage: 'generate', model: 'deterministic',
    inputTokens: 1, outputTokens: 1, ms: 4, outcome: 'ok',
    id: 'must-not-survive', q: 'secret query text', apiKey: 'abc12345',
    text: 'a verbatim document quote', detail: { token: 'nested-secret' },
  });
  assert.deepEqual(Object.keys(row), TELEMETRY_COST_KEYS);
  const serialized = JSON.stringify(row);
  for (const leaked of ['must-not-survive', 'secret query text', 'abc12345', 'verbatim document quote', 'nested-secret'])
    assert.equal(serialized.includes(leaked), false, `no leak: ${leaked}`);

  const masked = redactCostRow({
    traceId: 'Bearer abcdefghijklmnop api-key=supersecret',
    library: 'alpha', stage: 'publish', model: 'deterministic',
  });
  assert.match(masked.traceId, /\[REDACTED\]/);
  assert.equal(masked.traceId.includes('supersecret'), false);
});

test('replay dedupe is rechecked against active and rotated files before every append', async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-telemetry-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'telemetry');
  const writer = new WikiCostWriter({ root, library: 'alpha' });
  const row = buildWikiCostRow({
    traceId: 'replay-1', library: 'alpha', stage: 'generate',
    promptChars: 7, outputChars: 11, ms: 3,
  });

  assert.equal(writer.append(row), true, 'first append lands');
  assert.equal(writer.append(row), false, 'active duplicate refused');
  const fresh = new WikiCostWriter({ root, library: 'alpha' });
  assert.equal(fresh.append({ ...row, ms: 999 }), false, 'new instance dedupes active (ms not in digest)');

  // Rotate the active file: a second writer must still see the row.
  renameSync(writer.file(), path.join(writer.dir, 'wiki-cost.jsonl-2026-11-28-0001'));
  assert.equal(fresh.append(row), false, 'rotated duplicate refused');
  assert.equal(fresh.append({ ...row, traceId: 'replay-2' }), true, 'distinct row lands in fresh active file');
  assert.equal(fresh.read().length, 2, 'active + rotated rows are both readable');
});

test('cli generate/publish emit one cost row each without changing stdout', async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-cost-cli-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'telemetry');
  const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

  const corpus = path.join(base, 'gen-corpus');
  await cp(generateFixture, corpus, { recursive: true });
  const wiki = path.join(corpus, 'wiki', 'target-a');
  const generated = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--run-id', 'run-cli', '--completed-by', 'tester',
    '--library', 'alpha', '--telemetry-root', root,
  ]);
  assert.equal(generated.status, 0, generated.stderr);
  assert.match(generated.stdout, /^generate: 2 drafts in under_review\/; cache=miss$/m);
  assert.equal(generated.stdout.includes('telemetry'), false, 'stdout contract unchanged');

  const genRows = new WikiCostWriter({ root, library: 'alpha' }).read();
  assert.equal(genRows.length, 1);
  assert.deepEqual(Object.keys(genRows[0]), TELEMETRY_COST_KEYS);
  assert.equal(genRows[0].stage, 'generate');
  assert.equal(genRows[0].library, 'alpha');
  assert.equal(genRows[0].outcome, 'ok');
  assert.ok(genRows[0].outputTokens > 0, 'generated page chars become output tokens');

  const pubCorpus = path.join(base, 'pub-corpus');
  await cp(publishFixture, pubCorpus, { recursive: true });
  const published = run([
    'publish', '--wiki', path.join(pubCorpus, 'wiki', 'target-a'),
    '--library', 'alpha', '--telemetry-root', root,
  ]);
  assert.equal(published.status, 0, published.stderr);
  assert.match(published.stdout, /^published: \["pages\/alpha.md"\]$/m);

  const allRows = new WikiCostWriter({ root, library: 'alpha' }).read();
  assert.equal(allRows.length, 2);
  assert.equal(allRows[1].stage, 'publish');
  assert.notEqual(allRows[0].traceId, allRows[1].traceId);
  assert.deepEqual(Object.keys(allRows[1]), TELEMETRY_COST_KEYS);
});
