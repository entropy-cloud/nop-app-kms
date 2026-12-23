// tests/stages-s1.test.mjs — S1 classification paths against fake providers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { run as s1 } from '../src/core/stages/s1-classify.mjs';
import { readYamlFile } from '../src/config.mjs';
import { readWorkitems } from '../src/core/artifacts.mjs';

const OUTLINE = {
  'total-pages': 100,
  stats: { entries: 42, 'max-depth': 3, 'unresolved-pages': 0 },
};

test('S1: confident decision settles into classify.yaml with engine route', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95, B: 0.02 } } } }],
  });
  const ctx = await makeCtx({ providers });
  await readYamlFile; // touch
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.deepEqual(res, {});
  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['doc-class'], 'A');
  assert.equal(cls.confidence, 0.95);
  assert.equal(cls['engine-route'], 'mineru');
  assert.equal(cls['judged-by'], 'startlux-decision (local)');
  assert.equal(cls['request-variables'].total_pages, 100);
  assert.deepEqual(await readWorkitems(ctx.outDir), []);
});

test('S1: q_genre rides the same decision into doc-genre fields; tolerant when absent', async (t) => {
  const providers = fakeProviders({
    decisions: [{ answers: {
      q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } },
      q_genre: { choice: 'rulebook', confidence: 0.97, probabilities: {} },
    } }],
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  await s1(ctx);
  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['doc-genre'], 'rulebook');
  assert.equal(cls['genre-confidence'], 0.97);
  assert.equal(cls['genre-judged-by'], 'startlux-decision (local)');

  // no q_genre in the answer (older providers): genre fields simply absent
  const providers2 = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } } } }],
  });
  const ctx2 = await makeCtx({ providers: providers2 });
  await writeYamlFile(path.join(ctx2.outDir, 'outline.yaml'), OUTLINE);
  await s1(ctx2);
  const cls2 = await readYamlFile(path.join(ctx2.outDir, 'classify.yaml'));
  assert.equal(cls2['doc-genre'], undefined);
  assert.equal(cls2['doc-class'], 'A');
});

test('S1: class E halts with workitem, no classify.yaml', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'E', confidence: 0.9, probabilities: { E: 0.9 } } } }],
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.match(res.halt, /class E/);
  const wis = await readWorkitems(ctx.outDir);
  assert.ok(wis.includes('S1-class-E.yaml'));
  assert.equal(existsSync(path.join(ctx.outDir, 'classify.yaml')), false);
});

test('S1: low confidence + arbiter agreement upgrades confidence (dual-model)', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'B', confidence: 0.4, probabilities: { B: 0.4 } } } }],
    replies: { arbitrate: 'The answer is B.' },
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.deepEqual(res, {});
  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['doc-class'], 'B');
  assert.equal(cls['judged-by'], 'dual-model (startlux+arbiter agree)');
  assert.equal(cls.confidence, Math.round(((0.4 + 0.85) / 2) * 1000) / 1000);
  // guard: arbitration calls share one prefix hash (zero violations)
  assert.equal(ctx.guard.hasViolations(), false);
});

test('S1: low confidence + arbiter divergence halts with workitem', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'B', confidence: 0.4, probabilities: { B: 0.4 } } } }],
    replies: { arbitrate: 'C' },
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.match(res.halt, /divergence startlux=B vs qwen=C/);
  const wis = await readWorkitems(ctx.outDir);
  assert.ok(wis.includes('S1-divergence.yaml'));
});

test('S1: arbiter unreachable falls through to low-confidence escalation halt', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'D', confidence: 0.3, probabilities: { D: 0.3 } } } }],
    throwOn: { arbitrate: Object.assign(new Error('connection refused'), { kind: 'conn' }) },
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.match(res.halt, /low confidence/);
  const wis = await readWorkitems(ctx.outDir);
  assert.ok(wis.includes('S1-low-confidence.yaml'));
});

test('S1: encoded agent override settles with provenance, no halt', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'A', confidence: 0.78, probabilities: { A: 0.78 } } } }],
  });
  const ctx = await makeCtx({
    providers,
    input: '/raw/example-v2/CAXS-UM-User-Guide.pdf',
    config: {
      models: {
        classifier: {
          confidence_floor: 0.6,
          overrides: [{ match: 'CAXS-UM-User-Guide', class: 'D', reason: 'example family: header-bias correction' }],
        },
        arbiter: {},
      },
      images: {},
      pipeline: {},
    },
  });
  ctx.target = 'example-v2/CAXS-UM-User-Guide';
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.deepEqual(res, {});
  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['doc-class'], 'D');
  assert.equal(cls['engine-route'], 'mineru');
  assert.equal(cls['model-class'], 'A');
  assert.equal(cls['model-confidence'], 0.78);
  assert.match(cls['judged-by'], /agent-override/);
  assert.match(cls.override.reason, /header-bias/);
  assert.deepEqual(await readWorkitems(ctx.outDir), []);
});

test('matchOverride: first matching rule wins; invalid regex skipped', async () => {
  const { matchOverride } = await import('../src/core/stages/s1-classify.mjs');
  const config = { models: { classifier: { overrides: [
    { match: '(', class: 'A' },                    // invalid regex -> skipped
    { match: '-User-Guide$', class: 'D', reason: 'r1' },
    { match: '-User-Guide', class: 'B', reason: 'r2' },
  ] } } };
  const hit = matchOverride(config, 'example-v2/CAXS-UM-User-Guide', '/x.pdf', () => {});
  assert.equal(hit.class, 'D');
  assert.equal(matchOverride({ models: { classifier: { overrides: [] } } }, 'anything', 'x'), null);
});

test('S1 divergence: generative tiebreaker votes — majority settles (no halt)', async () => {
  const { writeYamlFile } = await import('../src/config.mjs');
  const setup = async (tieReply) => {
    const providers = fakeProviders({
      decisions: [{ answers: { q_class: { choice: 'B', confidence: 0.4, probabilities: { B: 0.4 } } } }],
      replies: { arbitrate: 'C', complete: tieReply },
    });
    const c = await makeCtx({ providers });
    c.config.models.classifier.confidence_floor = 0.6;
    return c;
  };
  const prep = async (ctx) => writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);

  // startlux + AI tiebreaker over arbiter -> settles B
  let ctx = await setup('```yaml\nchoice: B\nconfidence: 0.7\nrationale: api tables dominate\n```');
  await prep(ctx);
  assert.deepEqual(await s1(ctx), {});
  let cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['doc-class'], 'B');
  assert.match(cls['judged-by'], /startlux\+ai-tiebreaker/);

  // arbiter + AI tiebreaker over startlux -> settles C at tiebreaker confidence
  ctx = await setup('```yaml\nchoice: C\nconfidence: 0.75\nrationale: bulletin tone\n```');
  await prep(ctx);
  assert.deepEqual(await s1(ctx), {});
  cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['doc-class'], 'C');
  assert.equal(cls.confidence, 0.75);
  assert.match(cls['judged-by'], /arbiter\+ai-tiebreaker/);
});

test('S1 three-way split: AI decides at capped confidence with workitem (no halt)', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'B', confidence: 0.4, probabilities: { B: 0.4 } } } }],
    replies: { arbitrate: 'C', complete: '```yaml\nchoice: D\nconfidence: 0.9\nrationale: copybook listings\n```' },
  });
  const ctx = await makeCtx({ providers });
  ctx.config.models.classifier.confidence_floor = 0.6;
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.deepEqual(res, {});
  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['doc-class'], 'D');
  assert.equal(cls.confidence, 0.6, 'confidence capped at floor on three-way split');
  assert.equal(cls.escalated, true);
  assert.match(cls['escalation-reason'], /majority-vote|three-way|flagged/i);
  const wis = await readWorkitems(ctx.outDir);
  assert.ok(wis.includes('S1-three-way-split.yaml'));
});

test('S1 divergence with unusable tiebreaker output still halts (legacy escalation)', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'B', confidence: 0.4, probabilities: { B: 0.4 } } } }],
    replies: { arbitrate: 'C', complete: 'summary: x' },
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  const res = await s1(ctx);
  assert.match(res.halt, /divergence/);
});

test('S1: class D routes to mineru, class C to legacy-pipeline', async () => {
  const { writeYamlFile } = await import('../src/config.mjs');
  for (const [choice, route] of [['D', 'mineru'], ['C', 'legacy-pipeline']]) {
    const providers = fakeProviders({
      decisions: [{ answers: { q_class: { choice, confidence: 0.88, probabilities: {} } } }],
    });
    const ctx = await makeCtx({ providers });
    await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
    await s1(ctx);
    const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
    assert.equal(cls['engine-route'], route, choice);
  }
});

test('S1: a non-PDF source samples conversion/full.md at 25/50/75% character offsets', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } } } }],
  });
  const ctx = await makeCtx({ providers, input: 'doc.md' });
  ctx.sourceFormat = 'md';
  const text = [
    'a'.repeat(100), 'ALPHA25', 'b'.repeat(93),
    'BETA50', 'c'.repeat(94), 'GAMMA75', 'd'.repeat(93),
  ].join('');
  assert.equal(text.length, 400);
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), text, 'utf8');
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), {
    'total-pages': 0,
    stats: { entries: 0, 'max-depth': 0, 'unresolved-pages': 0 },
  });

  await s1(ctx);

  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  const signals = cls['request-variables'].content_signals;
  assert.match(signals, /^c100: /, 'first sample at 25% of the character count');
  assert.match(signals, /\| c200: /);
  assert.match(signals, /\| c300: /);
  for (const marker of ['ALPHA25', 'BETA50', 'GAMMA75']) assert.ok(signals.includes(marker), marker);
  assert.equal(signals.includes('(unreadable)'), false, 'the markdown path did not fall back to the page reader');
});

test('S1 consumes outline.ai.yaml stats (three numbers) and records the source', async () => {
  const requests = [];
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } } } }],
    onCall: (name, request) => { if (name === 'classifier.decide') requests.push(request); },
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  await writeYamlFile(path.join(ctx.outDir, 'outline.ai.yaml'), {
    target: 'md',
    source: 'doc.md',
    'outline-source': 'ai-reconstruct-markdown',
    'total-pages': 0,
    'page-model': 'none',
    entries: [{ title: 'One', depth: 1, page: null }],
    stats: { entries: 7, 'max-depth': 2, 'unresolved-pages': 7 },
  });

  await s1(ctx);

  assert.equal(requests.length, 1);
  assert.match(String(requests[0].state), /Outline entries: 7 \(max depth 2, unresolved pages 7\)/);
  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['request-variables'].outline_entries, 7);
  assert.equal(cls['request-variables'].max_depth, 2);
  assert.equal(cls['request-variables'].unresolved, 7);
  assert.equal(cls['request-variables'].total_pages, 100, 'the page model stays outline.yaml\'s');
  assert.deepEqual(cls['outline-consumed'], { file: 'outline.ai.yaml', source: 'ai-reconstruct-markdown' });
});

test('S1 still runs after a corrupt outline.ai.yaml, falling back to the heading outline', async () => {
  const providers = fakeProviders({
    decisions: [{ answers: { q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } } } }],
  });
  const ctx = await makeCtx({ providers });
  const { writeYamlFile } = await import('../src/config.mjs');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), OUTLINE);
  await writeFile(path.join(ctx.outDir, 'outline.ai.yaml'), 'entries: not-a-list\nstats: nope\n', 'utf8');

  assert.deepEqual(await s1(ctx), {});

  const cls = await readYamlFile(path.join(ctx.outDir, 'classify.yaml'));
  assert.equal(cls['request-variables'].outline_entries, 42);
  assert.equal(cls['outline-consumed'].file, 'outline.yaml');
  assert.ok(ctx.logs.some((line) => line.includes('outline.ai.yaml is invalid')), 'the fallback is logged, not silent');
});
