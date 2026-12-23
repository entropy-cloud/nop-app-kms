// src/core/stages/s6-gate.mjs — S6: acceptance gate + model cross-verdict.
//
// Semantics align tools/analyzed/graph.py node_s5_s6_gate: without acceptance.yaml the
// gate halts with guidance (an external acceptance agent fills it); with status=accepted
// the StartLux decision model re-judges the round (agent verdict prevails on divergence,
// which is recorded as a workitem); S5+S6 are then closed together.
//
// WI20: acceptance is source-kind aware. `acceptance.yaml` carries `source-kind`
// (pdf|nonpdf) which must match the workdir's own source format. Every source-kind
// problem is a designed halt carrying an AcceptanceError, recorded in
// decisions/S6-acceptance.yaml (never a stage failure, never a silent mismatch that
// would cross-verdict the wrong source kind).

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadPrompt, renderSegments } from '../prompts.mjs';
import { readYamlFile, writeYamlFile } from '../../config.mjs';
import { readState } from '../state.mjs';
import { isNonPdfFormat } from '../source-adapter.mjs';
import { verifyClaims } from '../claims.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const FENCE_RE = /```systemone\s*\n([\s\S]*?)```/;

/** Closed enum of the acceptance source kinds. */
export const ACCEPTANCE_SOURCE_KINDS = Object.freeze(['pdf', 'nonpdf']);

/** A source-kind contract violation: a halt, not a stage failure. */
export class AcceptanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AcceptanceError';
    this.code = code;
  }
}

/** The workdir's own source kind: `nonpdf` for a converted source, `pdf` otherwise. */
async function workdirSourceKind(ctx) {
  let format = ctx.sourceFormat;
  if (format === undefined || format === null) {
    const state = await readState(ctx.outDir).catch(() => null);
    format = state?.['source-format'] ?? null;
  }
  return isNonPdfFormat(format) ? 'nonpdf' : 'pdf';
}

/**
 * Record and return one source-kind halt: the decisions/S6-acceptance.yaml record
 * `{code, source-kind, expected, message}`, the worker log line, and the halt result
 * carrying the AcceptanceError. No workitem is created.
 */
async function sourceKindHalt(ctx, { code, kind, expected }) {
  const message = `${code}: source-kind ${kind ?? 'missing'} (expected ${expected})`;
  await ctx.decision('S6-acceptance', {
    code,
    'source-kind': kind,
    expected,
    message,
  });
  ctx.log(`S6 acceptance halted: ${code}`);
  return { halt: message, error: new AcceptanceError(code, message) };
}

/**
 * Enforce the source-kind contract. `expected` is the workdir kind; a PDF workdir
 * defaults a missing value to `pdf`, a non-PDF workdir requires `nonpdf`.
 */
async function checkSourceKind(ctx, acc, expected) {
  const declared = acc['source-kind'];
  const kind = declared === undefined || declared === null ? null : String(declared);
  if (kind !== null && !ACCEPTANCE_SOURCE_KINDS.includes(kind)) {
    return sourceKindHalt(ctx, { code: 'acceptance-invalid', kind, expected });
  }
  if (kind === null) {
    if (expected === 'nonpdf') {
      return sourceKindHalt(ctx, { code: 'acceptance-source-kind-missing', kind, expected });
    }
    return null;
  }
  if (kind !== expected) {
    return sourceKindHalt(ctx, { code: 'acceptance-source-kind-mismatch', kind, expected });
  }
  return null;
}

export async function run(ctx) {
  // WI12: claim verification precedes the acceptance gate. A changed evidence hash marks the
  // claim stale; without a recorded ruling (decisions/claim-ruling-<claimKey>.yaml,
  // status: accepted|rejected) acceptance is blocked before acceptance.yaml is read.
  let claims;
  try {
    claims = await verifyClaims(ctx.outDir);
  } catch (e) {
    return {
      halt: `claims.yaml unreadable (${String(e?.message).split('\n')[0]}) — fix the YAML, then re-invoke with --resume`,
    };
  }
  if (claims.present && claims.stale.length) {
    const unruled = [];
    for (const item of claims.stale) {
      // A claim key is a file-name segment in the ruling path; refuse unsafe keys rather
      // than letting a crafted YAML key escape decisions/.
      if (!/^[A-Za-z0-9._-]+$/.test(item.claimKey)) {
        unruled.push({ ...item, reason: `unsafe claimKey: ${item.claimKey}` });
        continue;
      }
      const rulingPath = path.join(ctx.outDir, 'decisions', `claim-ruling-${item.claimKey}.yaml`);
      let ruling = null;
      try {
        ruling = await readYamlFile(rulingPath);
      } catch (e) {
        if (!/ENOENT/.test(String(e?.message))) {
          return {
            halt: `claim ruling ${rulingPath} unreadable (${String(e?.message).split('\n')[0]}) — fix the YAML, then re-invoke with --resume`,
          };
        }
      }
      if (!ruling || !['accepted', 'rejected'].includes(String(ruling.status)))
        unruled.push(item);
    }
    if (unruled.length) {
      const queue = unruled.map((item) => ({
        claimKey: item.claimKey,
        page: item.page,
        uri: item.uri,
        reason: item.reason,
      }));
      await ctx.workitem('claim-stale', {
        stage: 'S6-acceptance',
        kind: 'claim-stale',
        detail: `${unruled.length} stale claim(s) block acceptance; rework queue: workitems/claim-rework.yaml`,
        claimKeys: unruled.map((item) => item.claimKey),
      });
      const queueDir = path.join(ctx.outDir, 'workitems');
      await mkdir(queueDir, { recursive: true });
      await writeYamlFile(path.join(queueDir, 'claim-rework.yaml'), { queue });
      ctx.log(`S6 blocked: ${unruled.length} stale claim(s), rework queue written`);
      return {
        halt:
          `stale claims block S6 acceptance (${unruled.map((item) => item.claimKey).join(', ')}) — ` +
          'refresh the evidence quote/span and full 64-hex textHash of the current ' +
          'conversion/full.md body in claims.yaml (rework queue: ' +
          'workitems/claim-rework.yaml), or record decisions/claim-ruling-<claimKey>.yaml ' +
          'with status: accepted|rejected, then re-invoke with --resume',
      };
    }
  }

  const expectedKind = await workdirSourceKind(ctx);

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
    if (expectedKind === 'nonpdf') {
      return {
        halt: 'acceptance.yaml missing — run the acceptance pass for this non-PDF source: ' +
          'inspect summary.md, document.yaml and the markdown evidence URIs in claims.yaml ' +
          '(analyzed://<target>/full.md#chars=<a>-<b>[&section=<heading>]), write acceptance.yaml ' +
          'with source-kind: nonpdf, then re-invoke with --resume',
      };
    }
    return {
      halt: 'acceptance.yaml missing — run the acceptance agent per ' +
        'docs/skills/analyzed-acceptance-prompt.md (three-way comparison: analyzed output vs ' +
        'legacy reference vs source PDF page renders), write acceptance.yaml, then re-invoke with --resume',
    };
  }

  const kindHalt = await checkSourceKind(ctx, acc, expectedKind);
  if (kindHalt) return kindHalt;

  if (acc.status !== 'accepted') {
    return { halt: `acceptance status=${acc.status} — iterate per the gap list, then re-invoke with --resume` };
  }

  // accepted: model cross-verdict (S6-verdict), agent verdict prevails
  const nonPdf = expectedKind === 'nonpdf';
  const rounds = acc.rounds || [];
  const last = rounds.length ? rounds[rounds.length - 1] : {};
  const variables = {
    target: ctx.target,
    round: last.round ?? '?',
    major_count: last.major ?? '?',
    minor_count: last.minor ?? '?',
    vision_line: nonPdf
      ? 'not applicable (non-PDF source: no page renders); markdown evidence was checked against conversion/full.md'
      : `${acc['vision-coverage'] ? 'done' : 'pending'} (page renders checked by independent visual judge)`,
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
