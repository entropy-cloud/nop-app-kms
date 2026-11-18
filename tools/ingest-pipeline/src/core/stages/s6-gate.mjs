// src/core/stages/s6-gate.mjs — S6: acceptance gate + model cross-verdict.
//
// Semantics align tools/analyzed/graph.py node_s5_s6_gate: without acceptance.yaml the
// gate halts with guidance (an external acceptance agent fills it); with status=accepted
// the StartLux decision model re-judges the round (agent verdict prevails on divergence,
// which is recorded as a workitem); S5+S6 are then closed together.

import { access } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadPrompt, renderSegments } from '../prompts.mjs';
import { readYamlFile } from '../../config.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const FENCE_RE = /```systemone\s*\n([\s\S]*?)```/;

export async function run(ctx) {
  const accPath = path.join(ctx.outDir, 'acceptance.yaml');
  let acc = null;
  try {
    acc = await readYamlFile(accPath);
  } catch (e) {
    // ENOENT = genuinely missing (guidance below); any other read/parse failure must
    // not masquerade as "missing" — the agent would re-run a full acceptance pass for
    // nothing (real instance: hand-written file with an embedded double-quote, parse
    // failed, gate said missing)
    if (!/ENOENT/.test(String(e?.message))) {
      return {
        halt: `acceptance.yaml unreadable (${String(e?.message).split('\n')[0]}) — fix the YAML, then re-invoke with --resume`,
      };
    }
    acc = null;
  }
  if (!acc) {
    return {
      halt: 'acceptance.yaml missing — run the acceptance agent per ' +
        'docs/skills/analyzed-acceptance-prompt.md (three-way comparison: analyzed output vs ' +
        'legacy reference vs source PDF page renders), write acceptance.yaml, then re-invoke with --resume',
    };
  }
  if (acc.status !== 'accepted') {
    return { halt: `acceptance status=${acc.status} — iterate per the gap list, then re-invoke with --resume` };
  }

  // accepted: model cross-verdict (S6-verdict), agent verdict prevails
  const rounds = acc.rounds || [];
  const last = rounds.length ? rounds[rounds.length - 1] : {};
  const variables = {
    target: ctx.target,
    round: last.round ?? '?',
    major_count: last.major ?? '?',
    minor_count: last.minor ?? '?',
    vision_done: acc['vision-coverage'] ? 'done' : 'pending',
    gap_categories: rounds.map((r) => String(r.note ?? '').slice(0, 80)).join('; ') || 'none',
  };
  try {
    const prompt = await loadPrompt(ctx.promptsDir, 's6-verdict');
    const rendered = renderSegments(prompt, variables);
    const body = rendered.userData.match(FENCE_RE);
    if (!body) throw new Error('s6-verdict prompt: no ```systemone fence');
    const request = yaml.load(body[1]);
    const decision = await ctx.decide('classifier', request);
    const verdict = decision.answers.q_verdict;
    await ctx.decision('S6-model-verdict', {
      'agent-verdict': last.verdict ?? '?',
      'model-verdict': verdict.choice,
      'model-confidence': verdict.confidence,
      'judged-by': 'startlux-decision (local)',
    });
    if (last.verdict && verdict.choice !== last.verdict) {
      await ctx.workitem('S6-verdict-divergence', {
        stage: 'S6-acceptance',
        kind: 'S6-verdict-divergence',
        detail: `agent=${last.verdict} model=${verdict.choice} — agent prevails`,
      });
      ctx.log(`S6 verdict divergence: agent=${last.verdict} model=${verdict.choice} (agent prevails)`);
    } else {
      ctx.log(`S6 model review agrees: ${verdict.choice} (conf ${Number(verdict.confidence).toFixed(2)})`);
    }
  } catch (e) {
    // model review unavailability never blocks closure (graph.py parity)
    ctx.log(`S6 model review unavailable (not blocking): ${e.message}`);
  }
  ctx.log('S5/S6 closed from accepted acceptance.yaml');
  return {};
}
