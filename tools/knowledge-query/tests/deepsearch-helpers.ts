// tests/deepsearch-helpers.ts — shared fixtures for the deepsearch engine tests: a fixture
// store, a node-aware scripted LLM (keys off each node's system prompt), and a config
// builder. Kept typed with no `any` (the package gates `any` growth).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStore } from '../src/store.ts';
import { loadConfig } from '../src/config.ts';
import type { LlmClient } from '../src/deepsearch/llm.ts';
import type { AppConfig } from '../src/types.ts';

export function fixtureStore(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-ds-kernel-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const store = openStore(path.join(dir, 'kb.sqlite'));
  store.upsertDoc({
    target: 'mc/fee-doc',
    docClass: 'B',
    s5At: 's5',
    contentVersion: 'v1',
    chunks: [
      {
        chapterFile: '001-fee.md',
        kind: 'text',
        ord: 0,
        title: 'Interchange Fee Assessment',
        summary: 'per transaction',
        keywords: ['interchange'],
        pages: [4],
        breadcrumb: ['Interchange Fee Assessment'],
        text: 'The interchange fee is assessed per transaction on the acquirer side.',
      },
      {
        chapterFile: '001-fee.md',
        kind: 'text',
        ord: 1,
        title: 'Interchange Fee Assessment (cont)',
        summary: 'settlement',
        keywords: ['settlement'],
        pages: [5],
        breadcrumb: ['Interchange Fee Assessment'],
        text: 'Settlement of the assessed fee occurs at the next clearing cycle.',
      },
      {
        chapterFile: '002-rates.md',
        kind: 'text',
        ord: 0,
        title: 'Regional Fee Rates',
        summary: 'tiers',
        keywords: ['rates'],
        pages: [8],
        breadcrumb: ['Regional Fee Rates'],
        text: 'Regional rates are published per program tier and region.',
      },
    ],
  });
  return store;
}

export async function fixtureConfig(
  over: { budget?: Record<string, number> } = {},
): Promise<AppConfig> {
  const cfg = await loadConfig({ userConfig: { embedding: { adapter: 'none' } }, env: {} });
  for (const [k, v] of Object.entries(over.budget || {})) {
    (cfg.deepsearch.budget as unknown as Record<string, number>)[k] = v;
  }
  return cfg;
}

export const PLAN_JSON = {
  aspects: [
    { id: 'a1', text: 'interchange fee assessment' },
    { id: 'a2', text: 'settlement timing' },
  ],
  queries: [
    { aspect: 'a1', q: 'interchange fee assessment' },
    { aspect: 'a2', q: 'settlement clearing cycle' },
  ],
};

export const GOOD_SYNTHESIS = {
  answer: 'The interchange fee is assessed per transaction [1].',
  citations: [
    {
      n: 1,
      claim: 'The interchange fee is assessed per transaction',
      quote: 'The interchange fee is assessed per transaction on the acquirer side.',
    },
  ],
};

const NODE_MARKERS: [string, string][] = [
  ['plan', 'decompose a research question'],
  ['assess', 'assess retrieval progress'],
  ['refine', 'rewrite retrieval queries'],
  ['synthesize', 'answer questions strictly from numbered evidence'],
];

function classify(messages: { role: string; content: string }[]): string {
  const system = messages.find((m) => m.role === 'system')?.content || '';
  for (const [node, marker] of NODE_MARKERS) if (system.includes(marker)) return node;
  return 'synthesize';
}

export interface ScriptedCall {
  node: string;
  prompt: string;
}

// A mock LlmClient that answers per NODE (plan/assess/refine/synthesize). Each script
// entry is a fixed JSON string or a function of that node's call number.
export function scriptedLlm(
  script: Partial<Record<string, string | ((n: number) => string)>>,
  opts: { delayMs?: number; calls?: ScriptedCall[] } = {},
): LlmClient {
  const counts: Record<string, number> = {};
  return {
    model: 'scripted',
    timeoutMs: 60000,
    complete: (messages) => {
      const node = classify(messages);
      const n = (counts[node] = (counts[node] || 0) + 1);
      opts.calls?.push({ node, prompt: messages.map((m) => m.content).join('\n') });
      const spec = script[node];
      const text = typeof spec === 'function' ? spec(n) : (spec ?? '');
      const respond = () =>
        Promise.resolve({
          text,
          ms: 1,
          promptChars: messages.reduce((s, m) => s + m.content.length, 0),
          outputChars: text.length,
        });
      if (!opts.delayMs) return respond();
      return new Promise<Awaited<ReturnType<typeof respond>>>((resolve) => {
        setTimeout(() => {
          void respond().then(resolve);
        }, opts.delayMs);
      });
    },
  };
}
