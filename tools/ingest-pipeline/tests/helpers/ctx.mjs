// tests/helpers/ctx.mjs — test context factory: temp workdir, fake providers, captured logs.

import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrefixCacheGuard } from '../../src/core/prompts.mjs';
import { writeWorkitem, writeDecision } from '../../src/core/artifacts.mjs';
import { PACKAGE_ROOT } from '../../src/config.mjs';

// fake: queue of startlux-style decisions; openai replies keyed by "contains" text.
export function fakeProviders({ decisions = [], replies = {}, onCall = null, throwOn = null } = {}) {
  let di = 0;
  return {
    classifier: {
      adapter: 'startlux',
      async decide(request) {
        onCall?.('classifier.decide', request);
        if (throwOn?.decide) throw throwOn.decide;
        const d = decisions[di++] || { answers: { q_class: { choice: 'A', confidence: 0.95, probabilities: { A: 0.95 } } } };
        return typeof d === 'function' ? d(request) : d;
      },
    },
    arbiter: {
      adapter: 'openai-compat',
      async complete(call) {
        onCall?.('arbiter.complete', call);
        if (throwOn?.arbitrate) throw throwOn.arbitrate;
        const reply = replies.arbitrate || 'A';
        return { text: typeof reply === 'function' ? reply(call) : reply, usage: null };
      },
    },
    summarizer: {
      adapter: 'openai-compat',
      async complete(call) {
        onCall?.('summarizer.complete', call);
        if (throwOn?.complete) throw throwOn.complete;
        const reply = replies.complete || 'summary: x';
        return { text: typeof reply === 'function' ? reply(call) : reply, usage: null };
      },
    },
    // chapter naming (S3) — same reply queue as summarizer unless replies.namer is set
    namer: {
      adapter: 'openai-compat',
      async complete(call) {
        onCall?.('namer.complete', call);
        if (throwOn?.namer) throw throwOn.namer;
        const reply = replies.namer ?? replies.complete ?? 'names: []';
        return { text: typeof reply === 'function' ? reply(call) : reply, usage: null };
      },
    },
  };
}

export async function makeCtx({ providers, config = null, input = 'doc.pdf' } = {}) {
  const outDir = await mkdtemp(path.join(tmpdir(), 'ap-test-'));
  await mkdir(outDir, { recursive: true });
  const logs = [];
  const guard = new PrefixCacheGuard({ strict: true });
  return {
    config: config || { models: { classifier: { confidence_floor: 0.6 }, arbiter: {} }, images: {}, pipeline: {} },
    input,
    outDir,
    target: 'doc',
    providers: providers || fakeProviders(),
    guard,
    promptsDir: path.join(PACKAGE_ROOT, 'prompts'),
    packageRoot: PACKAGE_ROOT,
    logs,
    log: (m) => logs.push(m),
    workitem: (id, obj) => writeWorkitem(outDir, id, obj),
    decision: (id, obj) => writeDecision(outDir, id, obj),
    decide: async (role, request) => providers[role].decide(request),
    complete: async (role, rendered, opts = {}) => {
      guard.observe(rendered.name || rendered.stage, rendered.system, rendered.userPrefix);
      return providers[role].complete({
        system: rendered.system,
        userPrefix: rendered.userPrefix,
        userData: rendered.userData,
        images: opts.images || null,
      });
    },
  };
}
