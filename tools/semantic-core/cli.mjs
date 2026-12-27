#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SemanticError, canonicalJson } from './lexer.mjs';
import { validateInput, serializeReport } from './validate.mjs';

export const IMPLEMENTED_COMMANDS = Object.freeze(['validate']);
export const DEFERRED_COMMANDS = Object.freeze(['assemble', 'prove', 'coverage', 'analyze-change']);

export function isUnderAnalyzed(target) {
  const abs = path.resolve(target);
  return abs.split(path.sep).filter(Boolean).includes('analyzed');
}

export function assertOutPath(out) {
  if (out && isUnderAnalyzed(out)) {
    throw new SemanticError('E_OUT_PROTECTED', '--out', `--out refuses protected data plane analyzed/: ${out}`, 2);
  }
}

export function parseArgs(argv) {
  if (argv.length === 0) {
    throw new SemanticError('E_SCHEMA', '$', 'missing subcommand; expected "validate"', 2);
  }
  const cmd = argv[0];
  if (DEFERRED_COMMANDS.includes(cmd)) {
    throw new SemanticError('E_SCHEMA', '$', `subcommand "${cmd}" belongs to a later work item (WI5); this CLI implements validate only`, 2);
  }
  if (cmd !== 'validate') {
    throw new SemanticError('E_SCHEMA', '$', `unknown subcommand "${cmd}"; expected "validate"`, 2);
  }
  const opts = { input: null, out: null, strict: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') opts.strict = true;
    else if (a === '--input' || a === '--out') {
      const v = argv[++i];
      if (v === undefined) throw new SemanticError('E_SCHEMA', '$', `missing value for ${a}`, 2);
      opts[a.slice(2)] = v;
    } else throw new SemanticError('E_SCHEMA', '$', `unknown argument: ${a}`, 2);
  }
  if (!opts.input) throw new SemanticError('E_SCHEMA', '$', 'missing required --input <json>', 2);
  assertOutPath(opts.out);
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (!fs.existsSync(opts.input) || !fs.statSync(opts.input).isFile()) {
    throw new SemanticError('E_SCHEMA', '--input', `missing required input file: ${opts.input}`, 2);
  }
  let input;
  try {
    input = JSON.parse(fs.readFileSync(opts.input, 'utf8'));
  } catch (e) {
    throw new SemanticError('E_SCHEMA', '$', `invalid JSON input: ${e.message}`, 2);
  }
  const report = validateInput(input);
  const text = serializeReport(report);
  if (opts.out) {
    assertOutPath(opts.out);
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
    process.stdout.write(`${report.schema} ${report.runId} valid=${report.valid} accepted=${report.summary.accepted} rejected=${report.summary.rejected} errors=${report.summary.errorCount}\n`);
  } else {
    process.stdout.write(text);
  }
  return opts.strict && !report.valid ? 1 : 0;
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
