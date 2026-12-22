#!/usr/bin/env node
// tests/fixtures/fake-ingest.mjs — a scripted stand-in for tools/ingest-pipeline/cli.mjs.
//
// It follows the real CLI's observable contract for the worker: `--input`,
// `--output`, `--target`, `--until`, `--config`, `--resume`; a workdir at
// `<output>/<source-stem>/` with state.yaml; `>>> S<d>-<name>` / `<<< ... done`
// stage markers; and 0 / 2 / 3 / 1 exit codes. Behavior is driven by env:
//   FAKE_INGEST_MODE=success|halt|fail|usage-fail|hang|hold|slow|nonsense
//   FAKE_INGEST_STAGES=<comma separated full stage names>
//   FAKE_INGEST_SLEEP_MS=<ms between markers in slow mode>
//   FAKE_INGEST_IGNORE_TERM=1  (SIGTERM writes the marker but does not exit; not
//                              honored by hold mode, which stays TERM-responsive)
//   FAKE_INGEST_MARKER_DIR=<dir>  (writes <token>-start.json / <token>-end.json
//                              carrying pid, timestamps, target and mode so
//                              concurrency, overlap and wake are observable)
//   FAKE_INGEST_FAIL_NAME=<filename>  (exit 3 for exactly the child whose input
//                              basename matches; lets one batch child fail)

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { formatOfFilename, sourceStem } from '../../src/formats.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--resume' || token === '--strict-prefix') args[token.slice(2)] = true;
    else if (token.startsWith('--')) args[token.slice(2)] = argv[(i += 1)];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const mode = process.env.FAKE_INGEST_MODE ?? 'success';
const stages = (process.env.FAKE_INGEST_STAGES ?? 'S0-structure-source,S1-classify')
  .split(',')
  .map((stage) => stage.trim())
  .filter(Boolean);
const sleepMs = Number(process.env.FAKE_INGEST_SLEEP_MS ?? 0);
const ignoreTerm = process.env.FAKE_INGEST_IGNORE_TERM === '1';
const markerDir = process.env.FAKE_INGEST_MARKER_DIR ?? null;

const inputName = path.basename(args.input ?? 'upload.pdf');
const inputFormat = formatOfFilename(inputName) ?? 'pdf';
const stem = sourceStem(inputName);
const workdir = path.join(args.output ?? '.', stem);
const markerToken = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function writeMarker(kind, extra = {}) {
  if (!markerDir) return;
  try {
    mkdirSync(markerDir, { recursive: true });
    const finalPath = path.join(markerDir, `${markerToken}-${kind}.json`);
    const tmpPath = `${finalPath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify({ pid: process.pid, at: Date.now(), target: args.target ?? stem, mode, ...extra }));
    renameSync(tmpPath, finalPath);
  } catch {
    // Markers are observability only; they never change the fixture's exit.
  }
}

writeMarker('start');
process.on('exit', (code) => writeMarker('end', { code }));

// Same line shape as the real CLI's log(): `[HH:MM:SS analyzed-pipeline] ...`.
function log(message) {
  process.stdout.write(`[${new Date().toISOString().slice(11, 19)} analyzed-pipeline] ${message}\n`);
}

async function main() {
  if (mode === 'usage-fail') {
    process.stderr.write('[FATAL analyzed-pipeline] --input <pdf> and --output <dir> are required\n');
    process.exit(1);
  }

  await mkdir(path.join(workdir, 'chapters'), { recursive: true });
  await writeFile(
    path.join(workdir, 'state.yaml'),
    [
      'pipeline: analyzed-pipeline-v1',
      `target: ${args.target ?? stem}`,
      `source: ${args.input ?? ''}`,
      `until: ${args.until ?? 'none'}`,
      `resume: ${args.resume === true}`,
      '',
    ].join('\n'),
  );
  await writeFile(path.join(workdir, 'chapters', 'chapter-01.md'), '# fake chapter\n');

  // A non-PDF source writes the canonical conversion artifacts the service
  // reads its converter provenance from; a PDF workdir stays as before.
  if (inputFormat !== 'pdf') {
    await mkdir(path.join(workdir, 'conversion'), { recursive: true });
    await writeFile(path.join(workdir, 'conversion', 'full.md'), `# fake ${inputFormat} conversion\n`);
    await writeFile(
      path.join(workdir, 'conversion', 'meta.yaml'),
      [
        `format: ${inputFormat}`,
        'target: md',
        'converter:',
        `  engine: fake-${inputFormat}`,
        "  version: '1.0'",
        'source:',
        `  name: ${inputName}`,
        'summary:',
        '  extracted: 1',
        '',
      ].join('\n'),
    );
  }

  if (mode === 'nonsense') {
    log('this is not a stage marker');
    log('<<< S9-unknown done');
    log('>>> S1');
    process.exit(0);
  }

  for (const stage of stages) {
    if (mode === 'slow' && sleepMs > 0) await sleep(sleepMs);
    log(`>>> ${stage}`);
    if (mode === 'slow' && sleepMs > 0) await sleep(sleepMs);
    log(`<<< ${stage} done in 0s`);
  }

  const failName = process.env.FAKE_INGEST_FAIL_NAME ?? null;
  if (failName !== null && path.basename(args.input ?? '') === failName) {
    log(`failing ${failName} by request`);
    process.exit(3);
  }

  if (mode === 'hang' || mode === 'hold') {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'halt') {
    await mkdir(path.join(workdir, 'workitems'), { recursive: true });
    await writeFile(path.join(workdir, 'workitems', 'S1-classify.yaml'), 'id: S1-classify\n');
    await writeFile(path.join(workdir, 'workitems', 'S2-convert.yaml'), 'id: S2-convert\n');
    process.exit(2);
  }
  if (mode === 'fail') process.exit(3);
  process.exit(0);
}

process.on('SIGTERM', () => {
  mkdirSync(workdir, { recursive: true });
  writeFileSync(path.join(workdir, 'term-received'), `${Date.now()}\n`);
  // hold mode is always TERM-responsive; hang honors the ignore flag.
  if (mode !== 'hold' && ignoreTerm) return;
  process.exit(143);
});

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exit(1);
});
