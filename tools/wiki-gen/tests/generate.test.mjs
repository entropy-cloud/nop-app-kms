// tests/generate.test.mjs — G3 renderer, deterministic finish, combined gate
// and `generate --wiki` CLI. All evidence is synthetic; no model/network call.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { clampConcurrency, COST_CAP_FILE, MAX_CONCURRENCY, runFinish } from '../lib/finish.mjs';
import { parseYaml } from '../lib/yaml.mjs';
import { createDeterministicProvider } from '../lib/provider.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/generate/corpus', import.meta.url));

const URI_A = 'analyzed://target-a/pdf-page-1#chars=0-98';
const URI_B = 'analyzed://target-a/pdf-page-2#chars=0-97';

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function tempCorpus(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-generate-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const corpus = path.join(base, 'corpus');
  await cp(fixture, corpus, { recursive: true });
  return { base, corpus, wiki: path.join(corpus, 'wiki', 'target-a') };
}

async function snapshot(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(dir, full)] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await walk(dir);
  return out;
}

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('renderPage emits H1 -> lead -> anchored sections -> Sources -> On this page', async () => {
  const { renderPage } = await import('../lib/render.mjs');
  const { createDeterministicProvider } = await import('../lib/provider.mjs');
  const rendered = await renderPage({
    planPage: { path: 'pages/alpha.md', role: 'chapter' },
    provider: createDeterministicProvider(),
    evidence: [{ uri: URI_A }],
    corpusRoot: fixture,
  });
  assert.equal(rendered.refusals.length, 0);
  const md = rendered.markdown;
  const order = ['# Alpha', '## Overview', '## Sources', '## On this page']
    .map((heading) => md.indexOf(heading));
  assert.ok(order.every((at) => at >= 0), md);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(md, /- The gateway accepts two source shapes[^\n]*— evidence: `analyzed:\/\//);
  assert.match(md, /- \[Overview\]\(#overview\)/);
  assert.equal(rendered.claims.length, 1);
});

test('renderPage refuses an assertion whose quote cannot be located', async () => {
  const { renderPage } = await import('../lib/render.mjs');
  const ghost = 'a claim that does not appear anywhere in the source';
  const provider = {
    id: 'test-ghost',
    async provide() {
      return {
        lead: 'lead',
        sections: [{ title: 'Overview', statements: [{ uri: URI_A, quote: ghost }] }],
        diagrams: [],
      };
    },
  };
  const rendered = await renderPage({
    planPage: { path: 'pages/alpha.md' },
    provider,
    evidence: [{ uri: URI_A }],
    corpusRoot: fixture,
  });
  assert.equal(rendered.claims.length, 0);
  assert.equal(rendered.refusals.length, 1);
  assert.match(rendered.refusals[0].reason, /quote cannot be located/);
  assert.ok(!rendered.markdown.includes(ghost));
});

test('renderPage never treats summaries as evidence', async () => {
  const { renderPage } = await import('../lib/render.mjs');
  const provider = {
    async provide() {
      return {
        lead: 'lead',
        sections: [{ title: 'Overview', statements: [{ uri: 'summary:gateway', quote: 'summary of the gateway' }] }],
        diagrams: [],
      };
    },
  };
  const rendered = await renderPage({
    planPage: { path: 'pages/alpha.md' },
    provider,
    evidence: [{ uri: 'summary:gateway', summary: true, text: 'paraphrased summary' }],
  });
  assert.equal(rendered.claims.length, 0);
  assert.match(rendered.refusals[0].reason, /summary is not evidence/);
  assert.ok(!rendered.markdown.includes('summary of the gateway'));
});

test('renderPage emits diagram fences only when balanced and parseable', async () => {
  const { renderPage, isParseableDiagram } = await import('../lib/render.mjs');
  assert.equal(isParseableDiagram('flowchart TD\n  A[Start] --> B(End)'), true);
  assert.equal(isParseableDiagram('flowchart TD\n  A[Start --> B(End)'), false);
  assert.equal(isParseableDiagram('```mermaid\nflowchart TD\n A --> B\n```'), false);
  const provider = {
    async provide() {
      return {
        lead: 'lead',
        sections: [],
        diagrams: ['flowchart TD\n  A[Start] --> B(End)', 'flowchart TD\n  A[Start --> B(End)'],
      };
    },
  };
  const rendered = await renderPage({ planPage: { path: 'pages/alpha.md' }, provider, evidence: [] });
  assert.equal((rendered.markdown.match(/```mermaid/g) ?? []).length, 1);
  assert.equal(rendered.refusals.length, 1);
  assert.match(rendered.refusals[0].reason, /unbalanced or unparseable/);
});

test('finish writes drafts only to under_review/ with deterministic state and index', async (t) => {
  const { runFinish } = await import('../lib/finish.mjs');
  const { readWikiState } = await import('../lib/state.mjs');
  const { parseYaml } = await import('../lib/yaml.mjs');
  const { corpus, wiki } = await tempCorpus(t);
  const first = await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  assert.equal(first.cacheHit, false);
  assert.equal(first.providerCalls, 2);
  assert.deepEqual(first.refusals, []);

  assert.ok(await exists(path.join(wiki, 'under_review', 'pages', 'alpha.md')));
  assert.ok(await exists(path.join(wiki, 'under_review', 'pages', 'beta.md')));
  assert.equal(await exists(path.join(wiki, 'pages')), false, 'no page may reach pages/ before WI5');
  assert.match(first.index, /# Wiki index/);
  assert.match(first.index, /\[Alpha\]\(pages\/alpha\.md\) — chapter/);
  assert.match(first.index, /\[Beta\]\(pages\/beta\.md\) — module/);

  const state = await readWikiState(wiki);
  for (const record of state.pages) {
    assert.equal(record.trust, 'draft');
    assert.equal(record.completedBy, 'tester');
    assert.equal(record.completedRunId, 'run-1');
    assert.equal(record.pageVersion, 2);
  }
  const claims = parseYaml(await readFile(path.join(wiki, 'claims.yaml'), 'utf8'));
  assert.equal(claims.claims.length, 2);

  const before = await snapshot(wiki);
  const second = await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  assert.equal(second.cacheHit, true);
  assert.equal(second.providerCalls, 0);
  assert.deepEqual(await snapshot(wiki), before, 'finish is byte-stable and idempotent');
});

test('finish cache guard requires every previously written artifact to still exist', async (t) => {
  const { runFinish } = await import('../lib/finish.mjs');
  const { corpus, wiki } = await tempCorpus(t);
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  await rm(path.join(wiki, 'under_review', 'pages', 'beta.md'));
  const again = await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  assert.equal(again.cacheHit, false);
  assert.ok(again.providerCalls > 0, 'deleted artifact forces regeneration');
  assert.ok(await exists(path.join(wiki, 'under_review', 'pages', 'beta.md')));
});

test('gate clean path has no findings and clears a stale rework queue', async (t) => {
  const { runFinish } = await import('../lib/finish.mjs');
  const { runGate } = await import('../lib/gate.mjs');
  const { corpus, wiki } = await tempCorpus(t);
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  await mkdir(path.join(wiki, 'workitems'), { recursive: true });
  await writeFile(path.join(wiki, 'workitems', 'wiki-rework.yaml'), 'stale: true\n', 'utf8');

  const gate = await runGate({ wikiDir: wiki, corpusRoot: corpus, pagePrefix: 'under_review' });
  assert.equal(gate.exitCode, 0);
  assert.deepEqual(gate.findings, []);
  assert.deepEqual(gate.reworkQueue, []);
  assert.equal(gate.evidence.length, 2, 'verify-evidence results are folded in');
  assert.equal(await exists(path.join(wiki, 'workitems', 'wiki-rework.yaml')), false);
});

test('gate error path writes page-then-key ordered rework and never retries', async (t) => {
  const { runFinish } = await import('../lib/finish.mjs');
  const { runGate } = await import('../lib/gate.mjs');
  const { writeReworkQueue } = await import('../lib/gate.mjs');
  const { parseYaml } = await import('../lib/yaml.mjs');
  const { corpus, wiki } = await tempCorpus(t);
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });

  // Two different pages, two different keys, plus a global key.
  const alpha = path.join(wiki, 'under_review', 'pages', 'alpha.md');
  await writeFile(alpha, `${await readFile(alpha, 'utf8')}\nBroken [link](./missing.md).\n`, 'utf8');
  await rm(path.join(wiki, 'under_review', 'pages', 'beta.md'));
  const statePath = path.join(wiki, 'wiki-state.yaml');
  const stateText = await readFile(statePath, 'utf8');
  await writeFile(statePath, stateText.replace(/compileKey: .*/, 'compileKey: 0000000000000000000000000000000000000000000000000000000000000000'), 'utf8');

  const first = await runGate({ wikiDir: wiki, corpusRoot: corpus, pagePrefix: 'under_review' });
  assert.equal(first.exitCode, 2);
  // measured finding（WG006 compileKey 漂移、WG007 记录页缺失）降为 warning：仍可见，但不阻塞。
  assert.deepEqual(
    first.findings.map((finding) => `${finding.code}:${finding.severity}`),
    ['WG006:warning', 'WG001:error', 'WG007:warning'],
  );
  const keys = first.reworkQueue.map((item) => `${item.page}|${item.key}`);
  assert.deepEqual(keys, [...keys].sort());
  assert.deepEqual(keys, ['pages/alpha.md|link']);

  const doc = parseYaml(await readFile(path.join(wiki, 'workitems', 'wiki-rework.yaml'), 'utf8'));
  assert.deepEqual(doc.rework.map((item) => `${item.page}|${item.key}`), keys);
  await writeReworkQueue(wiki, first.reworkQueue);

  const second = await runGate({ wikiDir: wiki, corpusRoot: corpus, pagePrefix: 'under_review' });
  assert.deepEqual(second, first, 'gate is deterministic with no implicit retry');
});

test('gate: measured-only findings stay visible and never block', async (t) => {
  const { runFinish } = await import('../lib/finish.mjs');
  const { runGate } = await import('../lib/gate.mjs');
  const { corpus, wiki } = await tempCorpus(t);
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  const statePath = path.join(wiki, 'wiki-state.yaml');
  await writeFile(
    statePath,
    (await readFile(statePath, 'utf8')).replace(/compileKey: .*/, `compileKey: ${'0'.repeat(64)}`),
    'utf8',
  );
  await rm(path.join(wiki, 'under_review', 'pages', 'beta.md'));
  const gate = await runGate({ wikiDir: wiki, corpusRoot: corpus, pagePrefix: 'under_review' });
  assert.equal(gate.exitCode, 0);
  assert.deepEqual(gate.findings.map((finding) => `${finding.code}:${finding.severity}`), ['WG006:warning', 'WG007:warning']);
  assert.deepEqual(gate.reworkQueue, []);
  assert.equal(await exists(path.join(wiki, 'workitems', 'wiki-rework.yaml')), false);
});

test('gate warning-only path never escalates to exit 2', async (t) => {
  const { runFinish } = await import('../lib/finish.mjs');
  const { runGate, DENSITY_CODE } = await import('../lib/gate.mjs');
  const { corpus, wiki } = await tempCorpus(t);
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
  await writeFile(
    path.join(wiki, 'under_review', 'pages', 'alpha.md'),
    `# Alpha\n\n${words}\n\n## Sources\n\n- (none)\n\n## On this page\n\n- (none)\n`,
    'utf8',
  );
  const gate = await runGate({ wikiDir: wiki, corpusRoot: corpus, pagePrefix: 'under_review' });
  assert.equal(gate.exitCode, 0);
  assert.deepEqual(gate.findings.map((finding) => finding.code), [DENSITY_CODE]);
  assert.equal(gate.findings[0].severity, 'warning');
  assert.deepEqual(gate.reworkQueue, []);
  assert.equal(await exists(path.join(wiki, 'workitems', 'wiki-rework.yaml')), false);
});

test('gate folds verify-evidence errors into the same finding set', async (t) => {
  const { runFinish } = await import('../lib/finish.mjs');
  const { runGate } = await import('../lib/gate.mjs');
  const { corpus, wiki } = await tempCorpus(t);
  await runFinish({ wikiDir: wiki, corpusRoot: corpus, runId: 'run-1', completedBy: 'tester' });
  const claimsPath = path.join(wiki, 'claims.yaml');
  const claims = await readFile(claimsPath, 'utf8');
  await writeFile(claimsPath, `${claims.replace(/status: draft/g, 'status: stale')}`, 'utf8');
  const gate = await runGate({ wikiDir: wiki, corpusRoot: corpus, pagePrefix: 'under_review' });
  assert.equal(gate.exitCode, 2);
  assert.ok(gate.findings.some((finding) => finding.code === 'EV004'));
  assert.ok(gate.reworkQueue.some((item) => item.key.startsWith('claim-')));
});

test('cli: generate writes drafts only to under_review/ and mirrors gate exit codes', async (t) => {
  const { corpus, wiki } = await tempCorpus(t);
  const good = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--run-id', 'run-cli', '--completed-by', 'tester',
  ]);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /^generate: 2 drafts in under_review\/; cache=miss$/m);
  assert.ok(await exists(path.join(wiki, 'under_review', 'pages', 'alpha.md')));
  assert.equal(await exists(path.join(wiki, 'pages')), false);
  assert.ok(await exists(path.join(wiki, 'index.md')));
  assert.ok(await exists(path.join(wiki, 'claims.yaml')));
  const stateText = await readFile(path.join(wiki, 'wiki-state.yaml'), 'utf8');
  assert.match(stateText, /completedRunId: run-cli/);

  const statePath = path.join(wiki, 'wiki-state.yaml');
  await writeFile(
    statePath,
    (await readFile(statePath, 'utf8')).replace(/compileKey: .*/, 'compileKey: 1111111111111111111111111111111111111111111111111111111111111111'),
    'utf8',
  );
  const bad = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--run-id', 'run-cli-2', '--completed-by', 'tester',
  ]);
  // compileKey 漂移是 measured（WG006 warning）：生成仍成功，且不写 rework 队列。
  assert.equal(bad.status, 0, bad.stderr);
  assert.equal(await exists(path.join(wiki, 'workitems', 'wiki-rework.yaml')), false);
  assert.equal(await exists(path.join(wiki, 'pages')), false);
});

test('cli: check, verify-evidence and plan keep their prior behavior', () => {
  const clean = run(['check', '--wiki', fileURLToPath(new URL('./fixtures/clean', import.meta.url))]);
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout.trim(), 'rework-queue: []');
  const evidence = run([
    'verify-evidence',
    '--wiki', fileURLToPath(new URL('./fixtures/evidence/corpus/wiki/clean', import.meta.url)),
    '--repo', fileURLToPath(new URL('./fixtures/evidence/repo', import.meta.url)),
  ]);
  assert.equal(evidence.status, 0);
  assert.match(evidence.stdout, /claim-intact pages\/gateway.md confirmed relocations=intact/);
  const unknown = run(['frobnicate', '--wiki', fixture]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown verb/);
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /generate --wiki <dir>/);
  assert.match(help.stdout, /lint --wiki <dir>/);
  assert.match(help.stdout, /--max-pages <n>/);
  assert.match(help.stdout, /--concurrency <n>/);
});

// ---- WI4 Phase 2: cost caps and bounded concurrency --------------------------

test('cost caps write an ordered workitem and exit 2 without mutating drafts', async (t) => {
  const { corpus, wiki } = await tempCorpus(t);
  const before = await snapshot(wiki);
  const pages = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--max-pages', '1', '--json',
  ]);
  assert.equal(pages.status, 2, pages.stderr);
  const envelope = JSON.parse(pages.stdout);
  assert.equal(envelope.verb, 'generate');
  assert.equal(envelope.code, 'cost-cap');
  assert.deepEqual(envelope.codes, ['CAP001']);
  const capDoc = parseYaml(await readFile(path.join(wiki, COST_CAP_FILE), 'utf8'));
  assert.deepEqual(capDoc.cap.map((entry) => entry.code), ['CAP001']);
  assert.equal(capDoc.cap[0].observed, 2);
  assert.equal(capDoc.cap[0].limit, 1);
  const afterPages = await snapshot(wiki);
  assert.deepEqual(
    Object.keys(afterPages).filter((name) => name !== COST_CAP_FILE).sort(),
    Object.keys(before).sort(),
    'a cap breach writes only the workitem',
  );
  for (const [name, hash] of Object.entries(before)) assert.equal(afterPages[name], hash, name);
  assert.equal(await exists(path.join(wiki, 'under_review', 'pages', 'alpha.md')), false);

  const tokens = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--max-tokens', '1', '--max-pages', '1', '--json',
  ]);
  assert.equal(tokens.status, 2, tokens.stderr);
  assert.deepEqual(JSON.parse(tokens.stdout).codes, ['CAP001', 'CAP002']);
  const both = parseYaml(await readFile(path.join(wiki, COST_CAP_FILE), 'utf8'));
  assert.deepEqual(both.cap.map((entry) => entry.code), ['CAP001', 'CAP002']);
  const afterBoth = await snapshot(wiki);
  for (const [name, hash] of Object.entries(before)) assert.equal(afterBoth[name], hash, name);
  assert.equal(await exists(path.join(wiki, 'under_review', 'pages', 'alpha.md')), false);
});

test('concurrency bounds are clamped and generation applies in input order', async (t) => {
  assert.equal(clampConcurrency(0), 1);
  assert.equal(clampConcurrency(-9), 1);
  assert.equal(clampConcurrency('nonsense'), 1);
  assert.equal(clampConcurrency(999), MAX_CONCURRENCY);

  const makeProbe = () => {
    const base = createDeterministicProvider();
    let inFlight = 0;
    let maxInFlight = 0;
    return {
      provider: {
        id: 'probe',
        async provide(args) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setImmediate(resolve));
          try {
            return await base.provide(args);
          } finally {
            inFlight -= 1;
          }
        },
      },
      maxInFlight: () => maxInFlight,
    };
  };

  const sequential = await tempCorpus(t);
  const seqProbe = makeProbe();
  const seq = await runFinish({
    wikiDir: sequential.wiki,
    corpusRoot: sequential.corpus,
    runId: 'run-parity',
    completedBy: 'tester',
    provider: seqProbe.provider,
    concurrency: 1,
  });
  assert.equal(seqProbe.maxInFlight(), 1);

  const parallel = await tempCorpus(t);
  const parProbe = makeProbe();
  const par = await runFinish({
    wikiDir: parallel.wiki,
    corpusRoot: parallel.corpus,
    runId: 'run-parity',
    completedBy: 'tester',
    provider: parProbe.provider,
    concurrency: 4,
  });
  assert.equal(parProbe.maxInFlight(), 2, 'both planned pages are generated concurrently');
  assert.equal(par.providerCalls, seq.providerCalls);
  assert.deepEqual(par.regeneratedPages, seq.regeneratedPages);
  assert.deepEqual(await snapshot(parallel.wiki), await snapshot(sequential.wiki), 'state bytes equal sequential output');
});

test('cli --concurrency output is byte-identical to the default sequential run', async (t) => {
  const sequential = await tempCorpus(t);
  const plain = run([
    'generate', '--wiki', sequential.wiki, '--corpus-root', sequential.corpus,
    '--run-id', 'run-cli-parity', '--completed-by', 'tester',
  ]);
  assert.equal(plain.status, 0, plain.stderr);

  const parallel = await tempCorpus(t);
  const fanned = run([
    'generate', '--wiki', parallel.wiki, '--corpus-root', parallel.corpus,
    '--run-id', 'run-cli-parity', '--completed-by', 'tester', '--concurrency', '4',
  ]);
  assert.equal(fanned.status, 0, fanned.stderr);
  assert.deepEqual(await snapshot(parallel.wiki), await snapshot(sequential.wiki));
});
