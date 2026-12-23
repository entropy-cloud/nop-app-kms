#!/usr/bin/env node
/**
 * Read-only real-stack probe over the OOXML golden rows.
 *
 * `corpus-golden.mjs --check` skips the docx/pptx/xlsx rows by design (they need
 * nop-cli). This probe is the opt-in path that actually compares their
 * committed goldens: it imports the harness's read-only `runGolden`, never the
 * writer, so it cannot re-baseline.
 *
 *   OFFICE_REAL_STACK=1 node probe-ooxml-golden.mjs [--engine CMD]
 *
 * The engine is `--engine CMD`, else `$NOP_CLI`, else `nop-cli`.
 * Exit codes: 0 all OOXML rows match, 1 a diff or a failure.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GOLDEN_ROOT, GOLDEN_ROWS, OOXML_FORMATS, rowKey, runGolden } from './corpus-golden.mjs';

function usage() {
  return [
    'usage: probe-ooxml-golden.mjs [--engine CMD]',
    '',
    'Compares the committed docx/pptx/xlsx goldens with the real Office engine.',
    'Requires OFFICE_REAL_STACK=1. The engine is --engine, else $NOP_CLI, else nop-cli.',
  ].join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  let engine = process.env.NOP_CLI ?? 'nop-cli';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--engine') {
      engine = argv[index + 1];
      if (!engine) {
        process.stderr.write('--engine needs a command\n');
        return 1;
      }
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${usage()}\n`);
      return 0;
    } else {
      process.stderr.write(`unknown argument: ${arg}\n${usage()}\n`);
      return 1;
    }
  }
  if (process.env.OFFICE_REAL_STACK !== '1') {
    process.stderr.write('probe-ooxml-golden: OFFICE_REAL_STACK=1 is required (the probe runs the real OOXML rows)\n');
    return 1;
  }

  const rows = GOLDEN_ROWS.filter((row) => OOXML_FORMATS.includes(row.format));
  let failed = 0;
  for (const row of rows) {
    try {
      const result = await runGolden({ row, goldenRoot: GOLDEN_ROOT, engine });
      if (result.skipped) {
        process.stdout.write(`skip ${result.row}: ${result.skipped}\n`);
        continue;
      }
      process.stdout.write(`ok ${result.row}\n`);
    } catch (error) {
      failed += 1;
      process.stdout.write(`fail ${rowKey(row)}: ${error?.message ?? error}\n`);
    }
  }
  process.stdout.write(`probe: ${rows.length - failed} ok, ${failed} failed\n`);
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
