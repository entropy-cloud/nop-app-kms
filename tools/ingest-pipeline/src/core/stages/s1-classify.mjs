// src/core/stages/s1-classify.mjs — S1: document classification with dual-model arbitration.
//
// Semantics align tools/analyzed/graph.py node_s1_classify: StartLux decides the class
// (A narrative+tables / B api / C notice / D code-dense / E other); class E and
// low-confidence outcomes halt with a workitem for agent arbitration; confidence below
// the floor triggers a second-model arbitration (agree -> averaged confidence,
// diverge -> halt with a workitem). Service unavailability during arbitration falls
// through to the low-confidence escalation path.

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadPrompt, renderSegments } from '../prompts.mjs';
import { loadPdf, pageText } from '../pdfio.mjs';
import { ProviderError } from '../http.mjs';
import { isNonPdfFormat } from '../source-adapter.mjs';
import { CONVERSION_WORKDIR_LAYOUT } from '../conversion-workdir.mjs';
import { readAiOutline } from '../structure-reconstruct.mjs';
import { writeYamlFile, readYamlFile } from '../../config.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const FENCE_RE = /```systemone\s*\n([\s\S]*?)```/;

function extractSystemoneBody(userData, promptFile) {
  const m = userData.match(FENCE_RE);
  if (!m) throw new Error(`${promptFile}: no \`\`\`systemone fence in user-data`);
  return m[1];
}

// Body text signals: 200-char samples at 25/50/75% of the page count (D-class evidence),
// whitespace-collapsed (graph.py parity).
export async function contentSignalsFromPages(ctx, nPages) {
  try {
    const { doc } = await loadPdf(ctx.input);
    const picks = [...new Set([0.25, 0.5, 0.75].map((f) => Math.max(1, Math.floor(nPages * f))))].sort((a, b) => a - b);
    const parts = [];
    for (const p of picks) {
      const txt = (await pageText(doc, p)).replace(/\s+/g, ' ').trim().slice(0, 200);
      parts.push(`p${p}: ${txt}`);
    }
    return parts.join(' | ');
  } catch {
    return '(unreadable)';
  }
}

// A markdown-native source has no pages: the same 25/50/75% picks become character
// offsets into conversion/full.md, each sampled for 200 whitespace-collapsed chars.
export function contentSignalsFromMarkdown(text) {
  const source = String(text ?? '');
  const picks = [...new Set([0.25, 0.5, 0.75].map((f) => Math.max(1, Math.floor(source.length * f))))].sort((a, b) => a - b);
  return picks
    .map((offset) => `c${offset}: ${source.slice(offset, offset + 200).replace(/\s+/g, ' ').trim()}`)
    .join(' | ');
}

async function contentSignals(ctx, nPages) {
  if (!isNonPdfFormat(ctx.sourceFormat)) return contentSignalsFromPages(ctx, nPages);
  try {
    return contentSignalsFromMarkdown(await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8'));
  } catch {
    return '(unreadable)';
  }
}

// Encoded agent rulings (config `models.classifier.overrides`): regex matched against
// the target and the input path; first match wins. An override IS an arbitration
// outcome — it settles the stage without halting, keeping the model result as provenance.
export function matchOverride(config, target, inputPath, log = () => {}) {
  const rules = config.models?.classifier?.overrides || [];
  for (const rule of rules) {
    if (!rule || !rule.match || !rule.class) continue;
    let re;
    try {
      re = new RegExp(rule.match);
    } catch {
      log(`s1: invalid override regex "${rule.match}" — skipped`);
      continue;
    }
    if (re.test(target) || re.test(inputPath)) {
      return { class: String(rule.class).toUpperCase(), reason: String(rule.reason || 'agent ruling'), match: rule.match };
    }
  }
  return null;
}

// Generative AI deciding vote on judge divergence: structured re-judgment over the same
// rendered evidence. Returns {choice, confidence, rationale} or null (unavailable/malformed).
async function aiTiebreak(ctx, body) {
  try {
    const prompt = await loadPrompt(ctx.promptsDir, 's1-tiebreak');
    const rendered = renderSegments(prompt, { target: ctx.target, request_body: body });
    ctx.guard.observe('S1-classify:tiebreak', rendered.system, rendered.userPrefix);
    const completion = await ctx.complete('summarizer', rendered);
    let parsed = null;
    try {
      const raw = String(completion.text).replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, '');
      parsed = yaml.load(raw);
    } catch { /* malformed */ }
    const choice = parsed && /^[ABCDE]$/.test(String(parsed.choice).toUpperCase())
      ? String(parsed.choice).toUpperCase() : null;
    if (!choice) return null;
    return {
      choice,
      confidence: Number(parsed.confidence) || 0,
      rationale: String(parsed.rationale || '').slice(0, 300),
    };
  } catch (e) {
    ctx.log(`ai tiebreaker unavailable: ${e instanceof ProviderError ? `${e.kind}: ${e.message}` : e.message}`);
    return null;
  }
}

export async function run(ctx) {
  const outlinePath = path.join(ctx.outDir, CONVERSION_WORKDIR_LAYOUT.outline);
  const outline = await readYamlFile(outlinePath);
  // The flat-source consumer: when S0 reconstructed an AI outline it is the
  // structure authority for these three statistics, while outline.yaml stays
  // canonical for the resume validation and the split. An invalid file degrades
  // to the heading outline (the adapter quarantines it before S1 in a real run).
  const aiOutline = await readAiOutline(ctx.outDir);
  if (aiOutline.status === 'invalid') {
    ctx.log(`S1: ${CONVERSION_WORKDIR_LAYOUT.outlineAi} is invalid (${aiOutline.reason}) - using the heading outline`);
  }
  const ai = aiOutline.status === 'valid' ? aiOutline.outline : null;
  const stats = ai?.stats ?? outline.stats;
  const outlineConsumed = ai
    ? { file: CONVERSION_WORKDIR_LAYOUT.outlineAi, source: ai['outline-source'] ?? null }
    : { file: CONVERSION_WORKDIR_LAYOUT.outline, source: outline['outline-source'] ?? null };
  const nPages = outline['total-pages'];
  ctx.log(`S1 outline: ${outlineConsumed.file} (${outlineConsumed.source ?? 'unknown'}) ${stats.entries} entr(ies), max depth ${stats['max-depth']}, unresolved ${stats['unresolved-pages']}`);

  const floor = Number(ctx.config.models.classifier.confidence_floor ?? 0.6);
  const variables = {
    target: ctx.target,
    total_pages: nPages,
    outline_entries: stats.entries,
    max_depth: stats['max-depth'],
    unresolved: stats['unresolved-pages'],
    name_signals: path.basename(ctx.input),
    content_signals: await contentSignals(ctx, nPages),
    legacy_defects: ctx.config.classify?.['legacy-defects'] || 'none recorded',
  };

  const prompt = await loadPrompt(ctx.promptsDir, 's1-classify');
  const rendered = renderSegments(prompt, variables);
  const body = extractSystemoneBody(rendered.userData, prompt.file);
  const request = yaml.load(body);

  const decision = await ctx.decide('classifier', request);
  const answer = decision.answers.q_class;
  let choice = answer.choice;
  let conf = answer.confidence;
  const probs = answer.probabilities;
  // genre rides the same decision call (roadmap-independent doc-level attribute,
  // 2026-10-15 experiment: single systemone request answers both questions)
  const genreAnswer = decision.answers.q_genre;
  const genre = genreAnswer && /^[a-z-]+$/.test(String(genreAnswer.choice || ''))
    ? String(genreAnswer.choice) : null;
  const genreConf = genreAnswer ? (Number(genreAnswer.confidence) || null) : null;
  let judgedBy = 'startlux-decision (local)';
  ctx.log(`S1 classify: ${choice} (confidence ${Number(conf).toFixed(2)})${genre ? `, genre ${genre} (${Number(genreConf).toFixed(2)})` : ''}`);

  // encoded agent ruling? settles immediately with full model provenance
  const override = matchOverride(ctx.config, ctx.target, ctx.input, ctx.log);
  if (override) {
    const record = {
      target: ctx.target,
      round: 1,
      'judged-by': `agent-override (${override.reason})`,
      'doc-class': override.class,
      confidence: null,
      'model-class': choice,
      'model-confidence': conf,
      'model-probabilities': probs,
      'engine-route': ['A', 'B', 'D'].includes(override.class) ? 'mineru' : 'legacy-pipeline',
      ...(genre ? { 'doc-genre': genre, 'genre-confidence': genreConf, 'genre-judged-by': 'startlux-decision (model, under agent override)' } : {}),
      override: { match: override.match, class: override.class, reason: override.reason },
      'outline-consumed': outlineConsumed,
      'request-variables': variables,
    };
    await writeYamlFile(path.join(ctx.outDir, 'classify.yaml'), record);
    ctx.log(`S1 classify settled by override: ${override.class} (model said ${choice}@${Number(conf).toFixed(2)})`);
    return {};
  }

  let record = null;
  const makeRecord = () => ({
    target: ctx.target,
    round: 1,
    'judged-by': judgedBy,
    'doc-class': choice,
    confidence: conf,
    probabilities: probs,
    'engine-route': ['A', 'B', 'D'].includes(choice) ? 'mineru' : 'legacy-pipeline',
    ...(genre ? { 'doc-genre': genre, 'genre-confidence': genreConf, 'genre-judged-by': judgedBy } : {}),
    'outline-consumed': outlineConsumed,
    'request-variables': variables,
  });

  if (choice === 'E') {
    record = makeRecord();
    record.escalated = true;
    record['escalation-reason'] = 'class E (outside preset classes) — agent must define handling path';
    await ctx.workitem('S1-class-E', record);
    return { halt: 'S1 class E — agent arbitration required for handling path' };
  }

  if (conf < floor) {
    const arbPrompt = await loadPrompt(ctx.promptsDir, 's1-arbitrate');
    const arbRendered = renderSegments(arbPrompt, { request_body: body });
    ctx.guard.observe('S1-classify:arbitrate', arbRendered.system, arbRendered.userPrefix);
    const role = ctx.config.models.arbiter ? 'arbiter' : 'summarizer';
    let qChoice = null;
    try {
      const completion = await ctx.complete(role, arbRendered);
      const m = String(completion.text).match(/\b([ABCDE])\b/);
      qChoice = m ? m[1] : null;
    } catch (e) {
      ctx.log(`arbitration unavailable: ${e instanceof ProviderError ? `${e.kind}: ${e.message}` : e.message}`);
    }
    if (qChoice === choice) {
      conf = Math.round(((conf + 0.85) / 2) * 1000) / 1000; // qwen has no calibrated probability; empirical uplift
      judgedBy = 'dual-model (startlux+arbiter agree)';
    } else if (qChoice !== null) {
      // Divergence: generative AI casts the deciding vote (2-of-3 majority settles;
      // AI is the final fallback instead of an agent halt — AGENTS.md autonomy policy).
      const tie = await aiTiebreak(ctx, body);
      const votes = { startlux: choice, arbiter: qChoice, 'ai-tiebreaker': tie ? tie.choice : null };
      if (tie && tie.choice === choice) {
        conf = Math.max(conf, tie.confidence || 0) === conf ? conf : Math.round(((conf + (tie.confidence || 0)) / 2) * 1000) / 1000;
        judgedBy = 'three-way vote: startlux+ai-tiebreaker over arbiter';
      } else if (tie && tie.choice === qChoice) {
        choice = qChoice;
        conf = tie.confidence || 0;
        judgedBy = 'three-way vote: arbiter+ai-tiebreaker over startlux';
      } else if (tie) {
        // three-way split: settle with the AI tiebreaker at capped confidence, flag for review
        choice = tie.choice;
        conf = Math.min(tie.confidence || 0, floor);
        judgedBy = 'three-way split: ai-tiebreaker decides (all judges disagreed)';
        const splitRecord = { target: ctx.target, kind: 'S1-three-way-split', detail: { votes, rationale: tie.rationale, settled: choice } };
        await ctx.workitem('S1-three-way-split', splitRecord);
      } else {
        // tiebreaker unavailable: the legacy escalation stands (agent arbitration)
        await ctx.workitem('S1-divergence', {
          target: ctx.target,
          kind: 'S1-divergence',
          detail: {
            startlux: choice,
            'startlux-confidence': conf,
            qwen: qChoice,
            'request-variables': variables,
          },
        });
        return { halt: `S1 divergence startlux=${choice} vs qwen=${qChoice} — agent arbitration required` };
      }
      if (judgedBy.includes('three-way')) {
        ctx.log(`S1 divergence resolved by vote: ${choice} (${judgedBy}; votes ${JSON.stringify(votes)})`);
        if (choice === 'E') {
          const er = {
            target: ctx.target, round: 1, 'judged-by': judgedBy, 'doc-class': 'E',
            confidence: conf, 'engine-route': 'legacy-pipeline', escalated: true,
            'escalation-reason': 'class E after three-way vote — agent must define handling path',
            ...(genre ? { 'doc-genre': genre, 'genre-confidence': genreConf, 'genre-judged-by': 'startlux-decision (model, under three-way vote)' } : {}),
            'request-variables': variables,
          };
          await ctx.workitem('S1-class-E', er);
          return { halt: 'S1 class E — agent arbitration required for handling path' };
        }
      }
    }
    // arbiter unreachable: fall through to the low-confidence escalation below
  }

  record = makeRecord();
  const voteSettled = judgedBy.includes('three-way');
  if (voteSettled) {
    // majority/AI decided the class; disagreement and low confidence are flagged, not halts
    record.escalated = true;
    record['escalation-reason'] = judgedBy.includes('split')
      ? 'three-way split: ai-tiebreaker decided — flagged for review'
      : 'majority-vote settlement below first-judge floor — flagged for review';
  } else if (conf < floor) {
    record.escalated = true;
    await ctx.workitem('S1-low-confidence', record);
    ctx.log(`S1 low confidence ${Number(conf).toFixed(2)} — escalated to agent, stage left running`);
    return { halt: `S1 low confidence (${Number(conf).toFixed(2)}) — agent arbitration required` };
  }
  if (choice === 'C') {
    ctx.log('class C — batch rollout policy decides whether re-conversion applies');
  }
  await writeYamlFile(path.join(ctx.outDir, 'classify.yaml'), record);
  ctx.log(`S1 classify settled: ${choice} (confidence ${Number(conf).toFixed(2)}, ${judgedBy})`);
  return {};
}
