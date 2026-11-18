#!/usr/bin/env node
// backfill-genre.mjs — backfill the doc-genre analysis attribute onto S5-done documents
// whose classify.yaml predates the attribute (added to S1 on 2026-10-15, plan
// docs/plans/2026-10-15-2300-analyzed-doc-genre.md).
//
// Reads richer evidence than S1 has at classify time: the AI document summary
// (document.yaml, produced at S5) heads the state block alongside the S1-style signals.
// Provider is pluggable (--provider startlux|llm); the startlux path issues the same
// single-question systemone request the S1 stage uses for q_genre.
//
// Usage:
//   node backfill-genre.mjs [--root <repo>] [--corpus <dir>] [--provider startlux|llm]
//        [--all] [--limit <n>] [--dry-run] [--json]
//
// Writes into classify.yaml (existing fields preserved): doc-genre, genre-confidence,
// genre-judged-by ('<model> (backfill)'), and genre-escalated: true when confidence is
// below the classifier floor. ASCII-only values (AGENTS rule 17).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadConfig, readYamlFile, writeYamlFile, PACKAGE_ROOT } from './src/config.mjs';
import { makeProviders } from './src/core/providers.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const GENRE_CRITERIA = {
  rulebook: 'Binding rules/regulations/policy: obligations, eligibility, time limits, penalties, compliance procedures',
  'ops-manual': 'Operations/user manual: how-to procedures, screen/tool operation, processing instructions for practitioners',
  'release-notes': 'Periodic change bulletin: dated announcement of changes/additions/effective dates, not a full rulebook',
  'interface-spec': 'Message/interface/format specification: field layouts, wire-format mappings, file structures, API schemas',
  'data-dictionary': 'Code tables/value lists/quick reference: exhaustive code meanings, reason-code tables, report catalogs',
  'test-guide': 'Test scenarios/cases/certification: mandatory test procedures, test cases, implementation testing',
  'overview-other': 'Overview/brochure/presentation/mixed or anything outside the six genres',
};
const GENRE_VALUES = new Set(Object.keys(GENRE_CRITERIA));
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..');

function parseArgs(argv) {
  const args = { _: [], provider: 'startlux' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run' || a === '--json' || a === '--all') args[a.slice(2)] = true;
    else if (a === '--provider' || a === '--root' || a === '--corpus' || a === '--limit') args[a.slice(2)] = argv[++i];
    else if (a === '--help') args.help = true;
    else args._.push(a);
  }
  return args;
}

async function* walkDocs(root) {
  if (!existsSync(root)) return;
  async function* rec(dir, depth) {
    if (depth > 6) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      if (existsSync(path.join(p, 'state.yaml'))) yield p;
      else yield* rec(p, depth + 1);
    }
  }
  yield* rec(root, 1);
}

// richer-than-S1 evidence: summary head (S5 product) + chapter sample + name signals
export async function buildState(docDir, target) {
  let pages = 0;
  try {
    const ol = await readYamlFile(path.join(docDir, 'outline.yaml'));
    pages = ol?.['total-pages'] ?? 0;
  } catch { /* outline optional */ }
  let summary = '';
  try {
    const dy = await readYamlFile(path.join(docDir, 'document.yaml'));
    summary = String(dy?.['summary-md'] || '').replace(/[#*>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 600);
  } catch { /* summary optional */ }
  let content = '(unavailable)';
  try {
    const chDir = path.join(docDir, 'split', 'chapters');
    const mds = (await readdir(chDir)).filter((f) => f.endsWith('.md')).sort();
    const picks = [...new Set([0.25, 0.5, 0.75].map((f) => Math.max(0, Math.floor(mds.length * f))))];
    const parts = [];
    for (const p of picks) {
      const txt = (await readFile(path.join(chDir, mds[p]), 'utf8')).replace(/\s+/g, ' ').trim().slice(0, 200);
      parts.push(`${mds[p]}: ${txt}`);
    }
    content = parts.join(' | ');
  } catch { /* chapters optional */ }
  return `  Document: ${target}\n  Total pages: ${pages}\n  Filename signals: ${path.basename(docDir)}\n  Document summary (AI-generated): ${summary || '(unavailable)'}\n  Content signals (sampled chapter text): ${content}`;
}

export function genreRequest(state) {
  return {
    questions: {
      q_genre: {
        type: 'choice',
        instructions: 'Classify this document genre (document type) into exactly one category.',
        criteria: GENRE_CRITERIA,
      },
    },
    state,
  };
}

export function genreMessages(state) {
  const criteria = Object.entries(GENRE_CRITERIA).map(([k, v]) => `  ${k}: ${v}`).join('\n');
  return {
    system: 'You are the document-genre classifier of a card-network specification processing pipeline. Choose exactly one genre from the closed set. Reply with YAML only, no commentary.',
    userPrefix: 'Classify the document described in the state block below.\n\n',
    userData: `${state}\n\ngenre criteria:\n${criteria}\n\nReply with YAML only in exactly this shape:\ngenre: <one value>\nconfidence: <0.00-1.00>\nrationale: <one sentence>`,
  };
}

export function parseGenreAnswer(text) {
  let parsed = null;
  try {
    parsed = yaml.load(String(text).replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, ''));
  } catch { /* malformed */ }
  const genre = parsed && GENRE_VALUES.has(String(parsed.genre)) ? String(parsed.genre) : null;
  return genre ? { genre, confidence: Number(parsed.confidence) || null } : null;
}

// Core loop, dependency-injected for tests: judged docs get genre fields written into
// classify.yaml. Returns the summary the CLI prints.
export async function backfillGenre({ docs, provider, floor = 0.6, dryRun = false, judgedBy, onProgress = () => {} }) {
  const summary = { examined: 0, backfilled: 0, skippedHaveGenre: 0, failed: 0, escalated: 0, results: [] };
  for (const { docDir, target, state } of docs) {
    summary.examined += 1;
    let cls = null;
    try {
      cls = await readYamlFile(path.join(docDir, 'classify.yaml'));
    } catch { cls = null; }
    if (!cls || typeof cls !== 'object') {
      summary.failed += 1;
      summary.results.push({ target, ok: false, reason: 'no classify.yaml' });
      continue;
    }
    const stateBlock = await buildState(docDir, target);
    let genre = null;
    let confidence = null;
    try {
      if (provider.adapter === 'startlux') {
        const answer = await provider.decide(genreRequest(stateBlock));
        const a = answer?.answers?.q_genre;
        genre = a && GENRE_VALUES.has(String(a.choice)) ? String(a.choice) : null;
        confidence = a ? (Number(a.confidence) || null) : null;
      } else {
        const completion = await provider.complete(genreMessages(stateBlock));
        const parsed = parseGenreAnswer(completion.text);
        genre = parsed?.genre ?? null;
        confidence = parsed?.confidence ?? null;
      }
    } catch (e) {
      summary.failed += 1;
      summary.results.push({ target, ok: false, reason: String(e.message).slice(0, 120) });
      onProgress({ target, ok: false });
      continue;
    }
    if (!genre) {
      summary.failed += 1;
      summary.results.push({ target, ok: false, reason: 'malformed genre answer' });
      continue;
    }
    const escalated = confidence !== null && confidence < floor;
    if (escalated) summary.escalated += 1;
    summary.backfilled += 1;
    summary.results.push({ target, ok: true, genre, confidence, escalated });
    onProgress({ target, ok: true, genre, confidence });
    if (!dryRun) {
      cls['doc-genre'] = genre;
      cls['genre-confidence'] = confidence;
      cls['genre-judged-by'] = `${judgedBy} (backfill)`;
      if (escalated) cls['genre-escalated'] = true;
      await writeYamlFile(path.join(docDir, 'classify.yaml'), cls);
    }
  }
  return summary;
}

let args = null;
export async function main(argv = process.argv.slice(2)) {
  args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`backfill-genre.mjs — backfill doc-genre onto S5-done documents

Usage:
  node backfill-genre.mjs [--root <repo>] [--corpus <dir>] [--provider startlux|llm]
       [--all] [--limit <n>] [--dry-run] [--json]

Default: only documents whose classify.yaml lacks doc-genre; provider startlux.
`);
    return 0;
  }
  const root = path.resolve(String(args.root || REPO_ROOT));
  const config = await loadConfig({});
  const providers = makeProviders(config);
  const provider = args.provider === 'llm'
    ? { ...providers.summarizer, adapter: 'openai-compat' }
    : providers.classifier;
  if (!provider || (args.provider !== 'llm' && typeof provider.decide !== 'function')) {
    process.stderr.write(`backfill: provider ${args.provider} unavailable\n`);
    return 1;
  }
  const judgedBy = args.provider === 'llm'
    ? `${config.models.summarizer?.model || 'llm'}`
    : `${config.models.classifier?.model || 'startlux'}`;

  const corpus = path.isAbsolute(String(args.corpus || 'analyzed'))
    ? String(args.corpus || 'analyzed') : path.join(root, String(args.corpus || 'analyzed'));
  const limit = Number(args.limit || 0);
  const docs = [];
  for await (const docDir of walkDocs(corpus)) {
    let st = null;
    try {
      st = yaml.load(await readFile(path.join(docDir, 'state.yaml'), 'utf8'));
    } catch { continue; }
    if (!st || st.pipeline !== 'analyzed-pipeline-v1') continue;
    if (!['done', 'skipped'].includes(st.stages?.['S5-fidelity-review']?.status)) continue;
    const target = String(st.target || path.relative(corpus, docDir));
    let cls = null;
    try {
      cls = await readYamlFile(path.join(docDir, 'classify.yaml'));
    } catch { cls = null; }
    if (!args.all && cls?.['doc-genre']) continue;
    docs.push({ docDir, target, state: st });
    if (limit && docs.length >= limit) break;
  }

  const summary = await backfillGenre({
    docs, provider, dryRun: Boolean(args.dryRun), judgedBy,
    onProgress: (p) => process.stderr.write(`backfill: ${p.target} -> ${p.ok ? `${p.genre} (${Number(p.confidence).toFixed(2)})` : `FAIL ${p.reason}`}\n`),
  });
  const brief = {
    examined: summary.examined,
    backfilled: summary.backfilled,
    skippedHaveGenre: summary.skippedHaveGenre,
    failed: summary.failed,
    escalated: summary.escalated,
    dryRun: Boolean(args.dryRun),
  };
  if (args.json) process.stdout.write(JSON.stringify(args.dryRun ? brief : { ...brief, results: summary.results }, null, 1) + '\n');
  else process.stderr.write(`backfill done: ${JSON.stringify(brief)}\n`);
  return summary.failed && !summary.backfilled ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then(
    (code) => { if (code) process.exitCode = code; },
    (e) => { process.stderr.write(e?.stack || String(e) + '\n'); process.exitCode = 1; },
  );
}
