#!/usr/bin/env node
// field-impact.mjs — M3-WI8 read-only field-level impact + exact-contract write semantics
// over the unified artifact graph (`erp-artifact-graph-v1`, or a JSON graph fixture).
//
//   node tools/field-impact.mjs --graph <artifact-graph.sqlite> --field <orm-field id>
//       [--contract <contract.json>] [--include-heuristic] [--strict] [--out <path>]
//
// Exit codes: 0 normal analysis; 1 --strict with missing graph or field not in graph;
// 2 usage / missing graph or field (non-strict) / closed-key error / --out under analyzed/.
// Deterministic `field-impact-v1` report; no timestamps, no writes to analyzed/.

import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  assertOutPath,
  computeFieldImpact,
  FieldImpactError,
} from '../packages/kms-search/src/field-impact.ts';

export function parseArgs(argv) {
  const args = {
    graph: null,
    field: null,
    contract: null,
    includeHeuristic: false,
    strict: false,
    out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--graph') args.graph = argv[++i];
    else if (a === '--field') args.field = argv[++i];
    else if (a === '--contract') args.contract = argv[++i];
    else if (a === '--include-heuristic') args.includeHeuristic = true;
    else if (a === '--strict') args.strict = true;
    else if (a === '--out') args.out = argv[++i];
    else throw new FieldImpactError(`usage: unknown argument ${a}`, 'E_USAGE', 2);
  }
  if (!args.graph || !args.field) {
    throw new FieldImpactError(
      'usage: --graph <artifact-graph.sqlite> and --field <orm-field id> are required',
      'E_USAGE',
      2,
    );
  }
  assertOutPath(args.out);
  return args;
}

function loadContractFile(file) {
  if (!file) return null;
  if (!existsSync(file)) throw new FieldImpactError(`contract file not found: ${file}`, 'E_CONTRACT_IO', 2);
  return readFileSync(file, 'utf8');
}

export function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
    const contract = loadContractFile(args.contract);
    const report = computeFieldImpact({
      graph: args.graph,
      field: args.field,
      contract,
      includeHeuristic: args.includeHeuristic,
      strict: args.strict,
    });
    const text = JSON.stringify(report, null, 2) + '\n';
    if (args.out) {
      const dir = path.dirname(path.resolve(args.out));
      mkdirSync(dir, { recursive: true });
      writeFileSync(args.out, text, 'utf8');
      console.log(
        `field-impact: ${report.runId} candidates=${report.summary.candidateCount} ` +
          `writeCandidates=${report.summary.writeCandidateCount} none=${report.summary.none} out=${args.out}`,
      );
    } else {
      process.stdout.write(text);
    }
    return 0;
  } catch (e) {
    console.error(String(e instanceof FieldImpactError ? e.message : e?.message || e));
    return e instanceof FieldImpactError ? e.exit : 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  process.exitCode = main();
}
