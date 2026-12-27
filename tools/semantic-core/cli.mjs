#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SemanticError, canonicalJson, compareUtf8, fail } from './lexer.mjs';
import { validateInput, serializeReport } from './validate.mjs';
import { ENGINES, solve, serializeVerdictReport, parseCanonicalIR, referencedFields } from './verdict.mjs';
import {
  loadAssemblyInput,
  assembleConstraints,
  makeEvidence,
  buildAnalysisReport,
  serializeAnalysisReport,
  analysisSummaryLine,
} from './assemble.mjs';
import { computeMus } from './mus.mjs';
import { coverageEvidence, dispositionGapEvidence } from './coverage.mjs';
import { diffConstraints, determineStatus, annotateSwitchFields } from './change.mjs';

export const IMPLEMENTED_COMMANDS = Object.freeze(['validate', 'assemble', 'prove', 'coverage', 'analyze-change']);
export const DEFERRED_COMMANDS = Object.freeze([]);

export function isUnderAnalyzed(target) {
  const abs = path.resolve(target);
  return abs.split(path.sep).filter(Boolean).includes('analyzed');
}

export function assertOutPath(out) {
  if (out && isUnderAnalyzed(out)) {
    throw new SemanticError('E_OUT_PROTECTED', '--out', `--out refuses protected data plane analyzed/: ${out}`, 2);
  }
}

function parseOptions(argv, allowed) {
  const opts = { input: null, out: null, strict: false, engine: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') opts.strict = true;
    else if (a === '--input' || a === '--out' || (allowed.includes('--engine') && a === '--engine')) {
      const v = argv[++i];
      if (v === undefined) throw new SemanticError('E_SCHEMA', '$', `missing value for ${a}`, 2);
      opts[a.slice(2)] = v;
    } else throw new SemanticError('E_SCHEMA', '$', `unknown argument: ${a}`, 2);
  }
  if (!opts.input) throw new SemanticError('E_SCHEMA', '$', 'missing required --input <json>', 2);
  if (allowed.includes('--engine') && !opts.engine) {
    throw new SemanticError('E_SCHEMA', '$', 'missing required --engine <name>', 2);
  }
  if (opts.engine !== null && !ENGINES.includes(opts.engine)) {
    throw new SemanticError('E_SCHEMA', '--engine', `unknown engine "${opts.engine}"; expected one of ${ENGINES.join('|')}`, 2);
  }
  assertOutPath(opts.out);
  return opts;
}

export function parseArgs(argv) {
  if (argv.length === 0) {
    throw new SemanticError('E_SCHEMA', '$', `missing subcommand; expected ${IMPLEMENTED_COMMANDS.join('|')}`, 2);
  }
  const cmd = argv[0];
  if (!IMPLEMENTED_COMMANDS.includes(cmd)) {
    throw new SemanticError('E_SCHEMA', '$', `unknown subcommand "${cmd}"; expected ${IMPLEMENTED_COMMANDS.join('|')}`, 2);
  }
  if (cmd === 'validate') return { cmd, ...parseOptions(argv, []) };
  if (cmd === 'prove') return { cmd, ...parseOptions(argv, ['--engine']) };
  return { cmd, ...parseOptions(argv, []) };
}

/** 规范 IR 行 → 报告行键集 + 内部 referencedFields 注解（不进入报告）。 */
function publicRow(row) {
  const ir = parseCanonicalIR(row);
  return {
    id: row.id,
    kind: row.kind,
    subject: row.subject,
    exprHash: row.exprHash,
    verdict: row.verdict,
    ...(row.reason !== undefined ? { reason: row.reason } : {}),
    ...(row.approx !== undefined ? { approx: row.approx } : {}),
    ...(row.assumptions !== undefined ? { assumptions: row.assumptions } : {}),
    ...(row.witness !== undefined ? { witness: row.witness } : {}),
    referencedFields: referencedFields(ir.expr),
  };
}

function solveAssemblyRows(doc, rows) {
  const report = solve('enum', { input: doc, constraints: rows });
  const byId = new Map(report.constraints.map((r) => [r.id, r]));
  const out = rows.map((row) => publicRow({ ...row, ...(byId.get(row.id) ?? {}) }));
  return { report, rows: out };
}

function variantEvidence(assembly) {
  const evidence = [];
  for (const v of assembly.universalVariants) {
    evidence.push(makeEvidence('semantic-assembly', `${v.id}:universal:${v.quantified.assignments}`, 'proved'));
  }
  for (const v of assembly.conditionalVariants) {
    evidence.push(makeEvidence('semantic-assembly', `${v.id}:conditional:${v.quantified.reason}`, 'measured'));
  }
  return evidence;
}

function runAssemble(ctx) {
  const { runId, input, baseValidation, variants } = ctx;
  const assembly = assembleConstraints(input.base, baseValidation, variants);
  const solved = solveAssemblyRows(input.base, assembly.unconditionalRows);
  const mus = solved.report.verdict === 'violated'
    ? computeMus({ input: input.base, constraints: assembly.unconditionalRows })
    : { musIds: [], musRows: [], witness: null, replayable: false };
  const rows = solved.rows.concat(assembly.conditionalRows.map((r) => ({ ...r, referencedFields: [] })));
  const evidence = [
    ...variantEvidence(assembly),
    makeEvidence('semantic-assembly', `unconditional=${assembly.unconditionalRows.length}`, 'measured'),
    ...(mus.replayable
      ? [makeEvidence('semantic-mus', `${mus.musIds.join(',')}:${mus.witness.exprHash}`, 'proved')]
      : []),
  ];
  const report = buildAnalysisReport({
    runId,
    command: 'assemble',
    status: 'n/a',
    rows,
    evidence,
    summary: { musSize: mus.musIds.length, conditional: assembly.conditionalRows.length },
    replayInput: input.base,
    replayConstraints: baseValidation.constraints.concat(variants.flatMap((v) => v.validation.constraints)),
  });
  return { report, text: serializeAnalysisReport(report) };
}

function runCoverage(ctx) {
  const { runId, input, baseValidation, variants, denominator } = ctx;
  if (!denominator) fail('E_SCHEMA', 'denominator', 'coverage requires analysis-denominator-v1 denominator');
  const assembly = assembleConstraints(input.base, baseValidation, variants);
  const solved = solveAssemblyRows(input.base, assembly.unconditionalRows);
  const mus = solved.report.verdict === 'violated'
    ? computeMus({ input: input.base, constraints: assembly.unconditionalRows })
    : { musIds: [], musRows: [], witness: null, replayable: false };
  const cov = coverageEvidence(denominator);
  const rows = solved.rows.concat(assembly.conditionalRows.map((r) => ({ ...r, referencedFields: [] })));
  const distGaps = dispositionGapEvidence(rows);
  const evidence = [
    ...variantEvidence(assembly),
    ...cov.evidence,
    ...distGaps,
    ...(cov.gapCount === 0 && distGaps.length === 0
      ? [makeEvidence('semantic-analysis', 'coverage:covered', 'measured')]
      : [makeEvidence('semantic-analysis', 'coverage:model-gap', 'measured')]),
    ...(mus.replayable
      ? [makeEvidence('semantic-mus', `${mus.musIds.join(',')}:${mus.witness.exprHash}`, 'proved')]
      : []),
  ];
  const report = buildAnalysisReport({
    runId,
    command: 'coverage',
    status: 'n/a',
    rows,
    evidence,
    summary: {
      musSize: mus.musIds.length,
      conditional: assembly.conditionalRows.length,
      denominatorTotal: cov.summary.denominatorTotal,
      denominatorModeled: cov.summary.denominatorModeled,
      denominatorGap: cov.summary.denominatorGap + distGaps.length,
    },
    replayInput: input.base,
    replayConstraints: baseValidation.constraints.concat(variants.flatMap((v) => v.validation.constraints)),
  });
  return { report, text: serializeAnalysisReport(report) };
}

function runAnalyzeChange(ctx) {
  const { runId, input, variants, denominator } = ctx;
  if (!input.change) fail('E_SCHEMA', 'change', 'analyze-change requires change.before and change.after');
  const { before, after, beforeValidation, afterValidation } = ctx.change;
  const diff = diffConstraints(beforeValidation.constraints, afterValidation.constraints);
  const beforeAssembly = assembleConstraints(before, beforeValidation, []);
  const afterAssembly = assembleConstraints(after, afterValidation, variants);
  const beforeSolved = solveAssemblyRows(before, beforeAssembly.unconditionalRows);
  const afterSolved = solveAssemblyRows(after, afterAssembly.unconditionalRows);
  const mus = afterSolved.report.verdict === 'violated'
    ? computeMus({ input: after, constraints: afterAssembly.unconditionalRows })
    : { musIds: [], musRows: [], witness: null, replayable: false };
  const rows = annotateSwitchFields(
    afterSolved.rows.concat(afterAssembly.conditionalRows.map((r) => ({ ...r, referencedFields: [] }))),
    after,
  );
  const cov = coverageEvidence(denominator);
  const statusResult = determineStatus({
    diff,
    targetDoc: after,
    targetRows: rows,
    afterVerdict: afterSolved.report.verdict,
    denominator,
    mus,
    evidence: [],
  });
  const evidence = [
    ...variantEvidence(afterAssembly),
    ...cov.evidence,
    ...statusResult.evidence,
    ...diff.removed.map((r) => makeEvidence('semantic-change', `removed:${r.id}`, 'measured')),
    ...diff.added.map((a) => makeEvidence('semantic-change', `added:${a.id}`, 'measured')),
    ...diff.changed.map((c) => makeEvidence('semantic-change', `changed:${c.id}`, 'measured')),
    makeEvidence('semantic-change', `before=${beforeSolved.report.verdict}`, 'measured'),
  ];
  const report = buildAnalysisReport({
    runId,
    command: 'analyze-change',
    status: statusResult.status,
    rows,
    evidence,
    summary: {
      musSize: mus.musIds.length,
      conditional: afterAssembly.conditionalRows.length,
      removed: diff.removed.length,
      added: diff.added.length,
      changed: diff.changed.length,
      denominatorTotal: cov.summary.denominatorTotal,
      denominatorModeled: cov.summary.denominatorModeled,
      denominatorGap: cov.summary.denominatorGap,
    },
    replayInput: after,
    replayConstraints: afterValidation.constraints.concat(variants.flatMap((v) => v.validation.constraints)),
  });
  // 状态自带的封闭 reason 并入报告 reasons（仍须落在 WI4 封闭集内）。
  for (const reason of statusResult.reasons) {
    if (!report.reasons.includes(reason)) report.reasons.push(reason);
  }
  report.reasons.sort(compareUtf8);
  return { report, text: serializeAnalysisReport(report) };
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (!fs.existsSync(opts.input) || !fs.statSync(opts.input).isFile()) {
    throw new SemanticError('E_SCHEMA', '--input', `missing required input file: ${opts.input}`, 2);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(opts.input, 'utf8'));
  } catch (e) {
    throw new SemanticError('E_SCHEMA', '$', `invalid JSON input: ${e.message}`, 2);
  }
  if (opts.cmd === 'validate') {
    const report = validateInput(raw);
    const text = serializeReport(report);
    const summaryLine = `${report.schema} ${report.runId} valid=${report.valid} accepted=${report.summary.accepted} rejected=${report.summary.rejected} errors=${report.summary.errorCount}`;
    if (opts.out) {
      assertOutPath(opts.out);
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, text, 'utf8');
      process.stdout.write(`${summaryLine}\n`);
    } else process.stdout.write(text);
    return opts.strict && !report.valid ? 1 : 0;
  }
  if (opts.cmd === 'prove') {
    const validation = validateInput(raw);
    if (!validation.valid) {
      throw new SemanticError('E_SCHEMA', '$', `cannot prove invalid semantic input (${validation.summary.errorCount} validation errors)`, 2);
    }
    const report = solve(opts.engine, { input: raw, constraints: validation.constraints });
    const text = serializeVerdictReport(report);
    const summaryLine = `${report.schema} ${report.runId} engine=${report.engine} verdict=${report.verdict} proved=${report.summary.proved} violated=${report.summary.violated} unprovable=${report.summary.unprovable} skipped=${report.summary.skipped}`;
    if (opts.out) {
      assertOutPath(opts.out);
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, text, 'utf8');
      process.stdout.write(`${summaryLine}\n`);
    } else process.stdout.write(text);
    return opts.strict && report.verdict !== 'proved' ? 1 : 0;
  }
  const ctx = loadAssemblyInput(raw);
  const result = opts.cmd === 'assemble' ? runAssemble(ctx)
    : opts.cmd === 'coverage' ? runCoverage(ctx)
      : runAnalyzeChange(ctx);
  if (opts.out) {
    assertOutPath(opts.out);
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, result.text, 'utf8');
    process.stdout.write(`${analysisSummaryLine(result.report)}\n`);
  } else process.stdout.write(result.text);
  return opts.strict && result.report.verdict !== 'proved' ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    if (e instanceof SemanticError) {
      process.stderr.write(`semantic-core: ${canonicalJson({ code: e.code, path: e.path, message: e.message })}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`semantic-core: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
