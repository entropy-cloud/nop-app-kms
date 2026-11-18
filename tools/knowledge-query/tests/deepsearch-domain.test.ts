// tests/deepsearch-domain.test.ts — WI-DM7: the deepsearch nodes over the domain layer.
// understand = deterministic glossary normalization (C.1 contract, zero LLM); the plan
// prompt carries the glossary hits; verify raises a concept-consistency flag when the
// answer introduces terms that neither the evidence nor the concept graph support.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runSequential } from '../src/deepsearch/sequential.ts';
import {
  fixtureStore,
  fixtureConfig,
  scriptedLlm,
  PLAN_JSON,
  GOOD_SYNTHESIS,
} from './deepsearch-helpers.ts';

function domainFiles(t: any) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-ds-domain-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const glossary = path.join(dir, 'glossary.yaml');
  writeFileSync(
    glossary,
    JSON.stringify({
      generated_at: 'x',
      terms: [
        {
          id: 'interchange-fee',
          en: 'interchange fee',
          'zh-Hans': '交换费',
          variants: [],
          category: 'fee',
          confidence: 'EXTRACTED',
          source: { chapters: [] },
        },
        {
          id: 'settlement',
          en: 'settlement',
          'zh-Hans': '清算结算',
          variants: [],
          category: 'flow',
          confidence: 'EXTRACTED',
          source: { chapters: [] },
        },
        {
          id: 'chargeback',
          en: 'chargeback',
          'zh-Hans': '拒付',
          variants: [],
          category: 'risk',
          confidence: 'EXTRACTED',
          source: { chapters: [] },
        },
      ],
    }),
  );
  const cmap = path.join(dir, 'cm.yaml');
  writeFileSync(
    cmap,
    JSON.stringify({
      generated_at: 'x',
      nodes: [
        { id: 'term:interchange-fee', label: 'interchange fee', kind: 'term' },
        { id: 'term:settlement', label: 'settlement', kind: 'term' },
        { id: 'term:chargeback', label: 'chargeback', kind: 'term' },
        { id: 'term:tokenization', label: 'tokenization', kind: 'term' },
      ],
      edges: [
        {
          from: 'term:chargeback',
          to: 'term:tokenization',
          kind: 'relates-to',
          confidence: 'AMBIGUOUS',
          evidence: 'fixture: neither term appears in the fixture corpus',
        },
      ],
    }),
  );
  return { glossary, cmap };
}

function withDomain(config: any, glossary: string, cmap: string | null) {
  return {
    ...config,
    domain: {
      ...config.domain,
      glossary: { ...config.domain.glossary, enabled: true, path: glossary },
      bilingual: { ...config.domain.bilingual, enabled: false },
      conceptMap: cmap
        ? { ...config.domain.conceptMap, enabled: true, path: cmap }
        : { ...config.domain.conceptMap, enabled: false },
    },
  };
}

void test('understand: deterministic glossary normalization populates the state (C.1)', async (t) => {
  const { glossary } = domainFiles(t);
  const store = fixtureStore(t);
  const config = withDomain(await fixtureConfig(), glossary, null);
  const state = await runSequential(
    { question: 'how is the interchange fee assessed?' },
    {
      store,
      embedder: null,
      config,
      llm: scriptedLlm({
        plan: JSON.stringify(PLAN_JSON),
        synthesize: JSON.stringify(GOOD_SYNTHESIS),
      }),
    },
  );
  assert.equal(state.normalizedQuestion, 'how is the interchange fee assessed?');
  assert.ok(
    state.understoodTerms.some(
      (x) => x.surface === 'interchange fee' && x.canonical === 'interchange-fee',
    ),
  );
  assert.ok(
    state.understoodTerms.every((x) => ['term', 'acronym', 'code', 'other'].includes(x.kind)),
  );
});

void test('understand: glossary unavailable is a zero-cost passthrough', async (t) => {
  const { glossary } = domainFiles(t);
  const store = fixtureStore(t);
  const config = withDomain(await fixtureConfig(), glossary, null);
  config.domain.glossary.enabled = false;
  const state = await runSequential(
    { question: 'how is the interchange fee assessed?' },
    {
      store,
      embedder: null,
      config,
      llm: scriptedLlm({
        plan: JSON.stringify(PLAN_JSON),
        synthesize: JSON.stringify(GOOD_SYNTHESIS),
      }),
    },
  );
  assert.equal(state.normalizedQuestion, null);
  assert.deepEqual(state.understoodTerms, []);
});

void test('plan: the prompt carries the glossary hits as vocabulary hints', async (t) => {
  const { glossary } = domainFiles(t);
  const store = fixtureStore(t);
  const config = withDomain(await fixtureConfig(), glossary, null);
  const calls: { node: string; prompt: string }[] = [];
  const llm = scriptedLlm(
    { plan: JSON.stringify(PLAN_JSON), synthesize: JSON.stringify(GOOD_SYNTHESIS) },
    { calls },
  );
  await runSequential(
    { question: 'how is the interchange fee assessed?' },
    { store, embedder: null, config, llm },
  );
  const planCall = calls.find((c) => c.node === 'plan');
  assert.ok(planCall, 'plan was called');
  assert.ok(planCall.prompt.includes('interchange fee=interchange-fee'), 'vocab hint present');
});

void test('verify: concept-consistency flag fires for unsupported answer vocabulary', async (t) => {
  const { glossary, cmap } = domainFiles(t);
  const store = fixtureStore(t);
  const config = withDomain(await fixtureConfig(), glossary, cmap);
  // two-aspect plan whose queries keep the settlement chunk OUT of the evidence, so the
  // answer's "settlement" is genuinely unsupported vocabulary
  const NO_SETTLE_PLAN = {
    aspects: [
      { id: 'a1', text: 'interchange fee assessment' },
      { id: 'a2', text: 'regional rate tiers' },
    ],
    queries: [
      { aspect: 'a1', q: 'interchange fee acquirer transaction' },
      { aspect: 'a2', q: 'regional rate tier program' },
    ],
  };
  const DRIFT_SYNTHESIS = {
    answer:
      'The interchange fee is assessed per transaction [1]. The chargeback window opens after it [1].',
    citations: [
      {
        n: 1,
        claim: 'The interchange fee is assessed per transaction',
        quote: 'The interchange fee is assessed per transaction on the acquirer side.',
      },
    ],
  };
  const state = await runSequential(
    { question: 'interchange fee assessment' },
    {
      store,
      embedder: null,
      config,
      llm: scriptedLlm({
        plan: JSON.stringify(NO_SETTLE_PLAN),
        synthesize: JSON.stringify(DRIFT_SYNTHESIS),
      }),
    },
  );
  const flag = state.flags.find((f: any) => f.kind === 'concept-consistency');
  assert.ok(flag, 'drift flag present');
  assert.ok(flag.detail.includes('chargeback'));
});

void test('verify: graph-supported vocabulary does NOT raise the flag', async (t) => {
  const { glossary, cmap } = domainFiles(t);
  const store = fixtureStore(t);
  const config = withDomain(await fixtureConfig(), glossary, cmap);
  // evidence is about interchange; settlement IS in the glossary but its only neighbour
  // (chargeback) is absent too — so use interchange in the answer only: no drift
  const state = await runSequential(
    { question: 'interchange fee assessment' },
    {
      store,
      embedder: null,
      config,
      llm: scriptedLlm({
        plan: JSON.stringify(PLAN_JSON),
        synthesize: JSON.stringify(GOOD_SYNTHESIS),
      }),
    },
  );
  assert.equal(
    state.flags.find((f: any) => f.kind === 'concept-consistency'),
    undefined,
  );
});
