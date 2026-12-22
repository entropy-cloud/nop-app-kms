#!/usr/bin/env node
/**
 * Format support matrix driver.
 *
 * Reads the WI1 corpus (corpus.yaml + corpus.lock.json), inventories every
 * OOXML source, converts each supported (document, target) pair through a
 * spawnable engine command (nop-cli by default), and records a deterministic
 * row per conversion: exact argv, engine version, exit code, output statistics,
 * verdict, loss note and successor work item.
 *
 *   node matrix.mjs --run     write matrix.json + matrix.md (raw output in matrix-out/)
 *   node matrix.mjs --verify re-run and deep-compare against the committed matrix.json
 *
 * Exit codes: 0 ok, 1 failure or projected drift, 2 engine missing.
 */
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CorpusError, readLock, readManifest, sha256File } from './fetch.mjs';
import { inventoryOoxml } from './ooxml-inventory.mjs';
import { LEGACY_FORMATS, convertLegacy, legacyAdapterInfo } from '../../../src/core/legacy-convert.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const MATRIX_JSON = 'matrix.json';
const MATRIX_MD = 'matrix.md';
const MATRIX_OUT = 'matrix-out';
const DEFAULT_TIMEOUT_MS = 120_000;
const KILL_GRACE_MS = 5_000;
const SCHEMA_VERSION = 1;

/** Targets nop-cli can produce today, per source format. */
const TARGETS = Object.freeze({
  docx: Object.freeze(['md']),
  xlsx: Object.freeze(['md', 'shtml']),
  pptx: Object.freeze(['md']),
});

export class MatrixError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'MatrixError';
    this.code = code;
    this.detail = detail ?? null;
  }
}

function extensionOf(entry) {
  const dot = entry.sourcePath.lastIndexOf('.');
  return dot >= 0 ? entry.sourcePath.slice(dot + 1) : entry.format;
}

function downloadPath(root, entry) {
  return join(root, 'downloads', entry.format, `${entry.id}.${extensionOf(entry)}`);
}

/** The successor work item a non-converting row hands its gap to. */
export function successorFor(format, verdict) {
  if (verdict === 'converts') return null;
  if (format === 'docx' || format === 'xlsx' || format === 'pptx') return 'WI4 OOXML conversion';
  if (['doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf'].includes(format)) return 'WI5 legacy and ODF conversion';
  if (format === 'html' || format === 'md') return 'WI7 source adapter';
  return null;
}

// ---------------------------------------------------------------------------
// Process execution
// ---------------------------------------------------------------------------

/**
 * Run one child process, capturing text output. On timeout the child gets
 * SIGTERM and, after KILL_GRACE_MS, SIGKILL.
 */
export function runProcess(command, args, { timeoutMs = DEFAULT_TIMEOUT_MS, cwd } = {}) {
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolvePromise({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, spawnError: err });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError = null;
    let settled = false;
    let killTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    }, timeoutMs);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolvePromise(result);
    };
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      spawnError = err;
    });
    child.on('close', (code, signal) => finish({ code, signal, stdout, stderr, timedOut, spawnError }));
  });
}

async function readEngineVersion(command, options) {
  const result = await runProcess(command, ['--version'], { timeoutMs: options.timeoutMs, cwd: options.root });
  if (result.spawnError?.code === 'ENOENT') {
    throw new MatrixError('engine-missing', `cannot spawn engine: ${command}`, 'spawn');
  }
  if (result.timedOut) return 'timeout';
  const line = `${result.stdout}\n${result.stderr}`.split(/\r?\n/).find((candidate) => candidate.trim() !== '');
  return line?.trim() || `exit-${result.code ?? 'unknown'}`;
}

async function readJavaVersion(engine) {
  // The JVM is a property of the nop-cli engine; a fake engine has none, so
  // tests never invoke java.
  if (engine !== 'nop-cli') return null;
  const result = await runProcess('java', ['-version'], { timeoutMs: 10_000 });
  const line = `${result.stderr}\n${result.stdout}`.split(/\r?\n/).find((candidate) => candidate.trim() !== '');
  return line?.trim() || 'unknown';
}

// ---------------------------------------------------------------------------
// Output statistics and verdicts
// ---------------------------------------------------------------------------

const HEADING = /^#{1,6}\s/;
const SLIDE_HEADING = /^#{1,6}\s+Slide \d+/;
const TABLE_SEPARATOR = /^\|?[-: |]+\|?$/;
const IMAGE_REF = /!\[[^\]]*\]\([^)]*\)/g;

/**
 * Count the fixed output markers for one conversion.
 * `assets` is supplied by the caller (files under the extracted media dir).
 */
export function outputStats(target, text, { sheetNames = [], assets = 0 } = {}) {
  if (target === 'shtml') {
    return {
      sheetHeadings: [...text.matchAll(/data-sheet-name=/g)].length,
      tableElements: [...text.matchAll(/<table\b/gi)].length,
      tableRows: [...text.matchAll(/<tr\b/gi)].length,
      chars: text.replace(/<[^>]*>/g, '').replace(/\s/g, '').length,
      assets: 0,
    };
  }
  const lines = text.split(/\r?\n/);
  const headings = lines.filter((line) => HEADING.test(line));
  const headingText = (line) => line.replace(/^#{1,6}\s+/, '').trim();
  return {
    headings: headings.length,
    slideHeadings: headings.filter((line) => SLIDE_HEADING.test(line)).length,
    sheetHeadings: headings.filter((line) => sheetNames.includes(headingText(line))).length,
    tables: lines.filter((line) => TABLE_SEPARATOR.test(line)).length,
    tableRows: lines.filter((line) => line.startsWith('|')).length,
    imageRefs: [...text.matchAll(IMAGE_REF)].length,
    assets,
    chars: lines
      .filter((line) => !TABLE_SEPARATOR.test(line))
      .map((line) => line.replace(/^#{1,6}\s+/, ''))
      .join('\n')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\s/g, '').length,
  };
}

const ENGINE_ERROR_TEXT = /Exception|Caused by:|^\s+at (io\.nop|java)\./m;

function structuredSource(source) {
  return (
    (source?.headingStyles ?? 0) > 0 || (source?.slides ?? 0) > 0 || (source?.sheets ?? 0) > 0 || (source?.tables ?? 0) > 0
  );
}

function hasHeading(target, stats) {
  return target === 'shtml' ? stats.sheetHeadings > 0 : stats.headings > 0;
}

function hasTable(target, stats) {
  return target === 'shtml' ? stats.tableElements > 0 : stats.tables > 0;
}

/**
 * Classify one spawned conversion.
 * Returns { verdict: 'converts' | 'loses' | 'fails', lossNote }.
 */
export function classifyRow({ format, target, exit, timedOut = false, output, stats, source }) {
  if (timedOut) return { verdict: 'fails', lossNote: 'timeout' };
  if (exit !== 0) return { verdict: 'fails', lossNote: `exit ${exit ?? 'signal'}` };
  if (output.trim() === '') return { verdict: 'fails', lossNote: 'empty-output' };
  if (ENGINE_ERROR_TEXT.test(output)) return { verdict: 'fails', lossNote: 'engine-error-text' };
  const shapeless = structuredSource(source) && !hasHeading(target, stats) && !hasTable(target, stats);
  if (shapeless) return { verdict: 'fails', lossNote: 'shapeless-output' };

  const reasons = [];
  if (target === 'md' && format === 'docx') {
    if (stats.headings < Math.ceil((source.headingStyles ?? 0) / 2)) reasons.push(`headings ${stats.headings}/${source.headingStyles ?? 0}`);
    if (stats.tables === 0 && (source.tables ?? 0) > 0) reasons.push('tables 0');
    if (stats.assets === 0 && (source.mediaCount ?? 0) > 0) reasons.push('assets 0');
    if (stats.chars < 100 && (source.paragraphs ?? 0) > 5) reasons.push(`chars ${stats.chars}`);
  } else if (target === 'md' && format === 'pptx') {
    if (stats.slideHeadings < (source.slides ?? 0)) reasons.push(`slideHeadings ${stats.slideHeadings}/${source.slides ?? 0}`);
    if (stats.tables === 0 && (source.tables ?? 0) > 0) reasons.push('tables 0');
    if (stats.assets === 0 && (source.mediaCount ?? 0) > 0) reasons.push('assets 0');
  } else if (target === 'md' && format === 'xlsx') {
    if (stats.sheetHeadings < (source.sheets ?? 0)) reasons.push(`sheetHeadings ${stats.sheetHeadings}/${source.sheets ?? 0}`);
    if (stats.tableRows === 0 && (source.nonEmptySheets ?? 0) > 0) reasons.push('tableRows 0');
  } else if (target === 'shtml' && format === 'xlsx') {
    if (stats.sheetHeadings < (source.sheets ?? 0)) reasons.push(`sheetHeadings ${stats.sheetHeadings}/${source.sheets ?? 0}`);
    if (stats.tableElements === 0) reasons.push('tableElements 0');
  }
  if (reasons.length > 0) return { verdict: 'loses', lossNote: reasons.join('; ') };
  return { verdict: 'converts', lossNote: null };
}

// ---------------------------------------------------------------------------
// Corpus, rows and projection
// ---------------------------------------------------------------------------

async function verifiedSource(root, entry, lock) {
  const path = downloadPath(root, entry);
  let info;
  try {
    info = await stat(path);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new MatrixError('missing-source', `${entry.format}/${entry.id}: missing ${path}; run fetch.mjs --fetch`, 'download');
    }
    throw err;
  }
  const key = `${entry.format}/${entry.id}`;
  const expected = lock.sources[key];
  if (!expected) throw new MatrixError('missing-lock', `${key}: no source lock entry`, 'source');
  const digest = await sha256File(path);
  if (digest !== expected.sha256 || info.size !== expected.bytes) {
    throw new MatrixError('hash-mismatch', `${key}: download does not match corpus.lock.json`, 'source');
  }
  return readFile(path);
}

function argvFor(format, target, { input, outDir, mediaDir }) {
  const outFile = join(outDir, target === 'shtml' ? 'out.shtml' : 'out.md');
  if (format === 'docx') return ['convert', '-a', mediaDir, '-o', outFile, input];
  return ['convert', '-o', outFile, input];
}

async function countFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) total += await countFiles(join(dir, entry.name));
    else if (entry.isFile()) total += 1;
  }
  return total;
}

async function fileSize(path) {
  try {
    return (await stat(path)).size;
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
}

async function readOutput(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

/** Recorded argv: engine basename first, real paths relative to the corpus root. */
export function projectArgv(argv, { root, engine, paths }) {
  const byPath = new Map(Object.entries(paths).map(([absolute, recorded]) => [resolve(absolute), recorded]));
  return argv.map((arg, index) => {
    if (index === 0) return engine;
    return byPath.get(resolve(arg)) ?? arg;
  });
}

async function convertOne({ root, entry, source, target, engineCommand, engine, engineVersion, timeoutMs, log }) {
  const outDir = join(root, MATRIX_OUT, entry.format, entry.id, target);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const input = downloadPath(root, entry);
  const mediaDir = join(outDir, 'media');
  const outFile = join(outDir, target === 'shtml' ? 'out.shtml' : 'out.md');
  const argv = argvFor(entry.format, target, { input, outDir, mediaDir });

  const started = Date.now();
  const result = await runProcess(engineCommand, argv, { timeoutMs, cwd: root });
  const durationMs = Date.now() - started;
  log(`${entry.format}/${entry.id} ${target} exit=${result.code ?? 'signal'} ${durationMs}ms`);
  if (result.spawnError?.code === 'ENOENT') {
    throw new MatrixError('engine-missing', `cannot spawn engine: ${engineCommand}`, 'spawn');
  }
  await writeFile(join(outDir, 'stdout.log'), result.stdout);
  await writeFile(join(outDir, 'stderr.log'), result.stderr);

  const outputText = await readOutput(outFile);
  const assets = entry.format === 'docx' && target === 'md' ? await countFiles(mediaDir) : 0;
  const stats = outputStats(target, outputText, { sheetNames: source.sheetNames ?? [], assets });
  const { verdict, lossNote } = classifyRow({
    format: entry.format,
    target,
    exit: result.code,
    timedOut: result.timedOut,
    output: outputText,
    stats,
    source,
  });

  return {
    durationMs,
    row: {
      format: entry.format,
      id: entry.id,
      target,
      engine,
      engineVersion,
      argv: projectArgv([engine, ...argv], {
        root,
        engine,
        paths: {
          [input]: relative(root, input).split(sep).join('/'),
          [outDir]: relative(root, outDir).split(sep).join('/'),
          [outFile]: relative(root, outFile).split(sep).join('/'),
          [mediaDir]: relative(root, mediaDir).split(sep).join('/'),
        },
      }),
      exit: result.code,
      outputBytes: await fileSize(outFile),
      source,
      output: stats,
      verdict,
      lossNote,
      successor: successorFor(entry.format, verdict),
    },
  };
}

function unsupportedRow(entry) {
  return {
    format: entry.format,
    id: entry.id,
    target: null,
    engine: null,
    engineVersion: null,
    argv: null,
    exit: null,
    outputBytes: 0,
    source: null,
    output: null,
    verdict: 'unsupported',
    lossNote: `no nop-cli converter for ${entry.format} (${entry.family})`,
    successor: successorFor(entry.format, 'unsupported'),
  };
}

/**
 * Convert one legacy/ODF/RTF corpus entry through convertLegacy (in process, no
 * JVM) and record either a converting row or a refusal row carrying the closed
 * error code as its loss note. `legacyConvertFor` is injectable so the offline
 * tests never need the real libraries' documents.
 */
async function convertLegacyRow({ root, entry, legacyConvertFor, log }) {
  const target = 'md';
  const outDir = join(root, MATRIX_OUT, entry.format, entry.id, target);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const input = downloadPath(root, entry);
  const adapter = legacyAdapterInfo(entry.format);
  const started = Date.now();
  try {
    const result = await legacyConvertFor({ inputPath: input, format: entry.format, target, outDir });
    const durationMs = Date.now() - started;
    log(`${entry.format}/${entry.id} ${target} converts ${durationMs}ms`);
    const outputText = await readOutput(join(outDir, 'out.md'));
    const stats = outputStats(target, outputText, { assets: result.summary?.extracted ?? 0 });
    return {
      durationMs,
      row: {
        format: entry.format,
        id: entry.id,
        target,
        engine: result.provenance?.engine ?? adapter?.name ?? null,
        engineVersion: result.provenance?.engineVersion ?? adapter?.version ?? null,
        argv: null,
        exit: 0,
        outputBytes: await fileSize(join(outDir, 'out.md')),
        source: null,
        output: stats,
        verdict: 'converts',
        lossNote: null,
        successor: null,
      },
    };
  } catch (error) {
    const durationMs = Date.now() - started;
    const code = error?.code ?? 'unknown-error';
    log(`${entry.format}/${entry.id} ${target} refuses ${code} ${durationMs}ms`);
    return {
      durationMs,
      row: {
        format: entry.format,
        id: entry.id,
        target,
        engine: adapter?.name ?? null,
        engineVersion: adapter?.version ?? null,
        argv: null,
        exit: null,
        outputBytes: 0,
        source: null,
        output: null,
        verdict: 'fails',
        lossNote: code,
        successor: successorFor(entry.format, 'fails'),
      },
    };
  }
}

function compareRows(left, right) {
  for (const key of ['format', 'id', 'target']) {
    const a = left[key] ?? '';
    const b = right[key] ?? '';
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return 0;
}

/** The deterministic projection written to matrix.json: duration is dropped. */
export function projectRow(row) {
  const { durationMs, ...projected } = row;
  return projected;
}

async function collectRows(options) {
  const root = resolve(options.root ?? SCRIPT_DIR);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let manifest;
  let lock;
  try {
    manifest = await readManifest(root);
    lock = await readLock(root, { required: true });
  } catch (err) {
    if (err instanceof CorpusError) throw new MatrixError(err.code, err.message, err.detail);
    throw err;
  }
  const engineCommand = options.engine ?? process.env.NOP_CLI ?? 'nop-cli';
  const engine = basename(engineCommand);
  const engineVersion = await readEngineVersion(engineCommand, { root, timeoutMs });
  const inventoryFor = options.inventoryFor ?? inventoryOoxml;
  const legacyConvertFor = options.legacyConvertFor ?? convertLegacy;
  const log = options.log ?? (() => {});
  const rows = [];
  const raw = [];
  for (const entry of manifest.sources) {
    const bytes = await verifiedSource(root, entry, lock);
    if (LEGACY_FORMATS.includes(entry.format)) {
      const converted = await convertLegacyRow({ root, entry, legacyConvertFor, log });
      raw.push(converted);
      rows.push(converted.row);
      continue;
    }
    if (!TARGETS[entry.format]) {
      rows.push(unsupportedRow(entry));
      continue;
    }
    const source = inventoryFor(bytes, entry.format);
    for (const target of TARGETS[entry.format]) {
      const converted = await convertOne({ root, entry, source, target, engineCommand, engine, engineVersion, timeoutMs, log });
      raw.push(converted);
      rows.push(converted.row);
    }
  }
  rows.sort(compareRows);
  return { root, engine, engineVersion, rows, raw };
}

// ---------------------------------------------------------------------------
// Matrix document
// ---------------------------------------------------------------------------

function compactSource(source) {
  if (!source) return '-';
  const parts = [];
  const push = (label, value) => {
    if (value) parts.push(`${label}=${value}`);
  };
  push('h', source.headingStyles);
  push('tbl', source.tables);
  push('p', source.paragraphs);
  push('slides', source.slides);
  push('sheets', source.sheets);
  push('nonEmpty', source.nonEmptySheets);
  push('merges', source.mergedCells);
  push('media', source.mediaCount);
  return parts.length > 0 ? parts.join(',') : '0';
}

function compactOutput(target, output) {
  if (!output) return '-';
  if (target === 'shtml') {
    return `sheetH=${output.sheetHeadings},tbl=${output.tableElements},rows=${output.tableRows},chars=${output.chars}`;
  }
  const parts = [`h=${output.headings}`];
  if (output.slideHeadings) parts.push(`slideH=${output.slideHeadings}`);
  if (output.sheetHeadings) parts.push(`sheetH=${output.sheetHeadings}`);
  parts.push(`tbl=${output.tables}`, `rows=${output.tableRows}`);
  if (output.imageRefs) parts.push(`img=${output.imageRefs}`);
  parts.push(`assets=${output.assets}`, `chars=${output.chars}`);
  return parts.join(',');
}

function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|');
}

/** One line per engine: its version and the formats it converted in this run. */
export function engineSummary(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.engine) continue;
    const key = `${row.engine}\u0000${row.engineVersion ?? ''}`;
    const group = groups.get(key) ?? { engine: row.engine, version: row.engineVersion, formats: new Set() };
    group.formats.add(row.format);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((left, right) => (left.engine < right.engine ? -1 : left.engine > right.engine ? 1 : 0))
    .map((group) => {
      const version = group.version?.startsWith(`${group.engine} `) ? group.version.slice(group.engine.length + 1) : group.version;
      return `\`${group.engine}\` ${version ?? 'unknown'} (${[...group.formats].sort().join(', ')})`;
    })
    .join('; ');
}

export function renderMarkdown({ rows, engine, engineVersion, javaVersion }) {
  const formats = [...new Set(rows.map((row) => row.format))].sort();
  const lines = [
    '# Format support matrix',
    '',
    `- Engines: ${engineSummary(rows)}`,
    ...(javaVersion ? [`- Java: \`${javaVersion}\``] : []),
    `- Documents: ${new Set(rows.map((row) => `${row.format}/${row.id}`)).size} across ${formats.length} formats, from \`corpus.yaml\` + \`corpus.lock.json\``,
    '- Regenerate: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --run` (raw output stays in `matrix-out/`)',
    '- Verify: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --verify`',
    '',
    '## Summary',
    '',
    '| Format | Documents | Rows | converts | loses | fails | unsupported |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const format of formats) {
    const subset = rows.filter((row) => row.format === format);
    const verdicts = (verdict) => subset.filter((row) => row.verdict === verdict).length;
    lines.push(
      `| ${format} | ${new Set(subset.map((row) => row.id)).size} | ${subset.length} | ${verdicts('converts')} | ${verdicts('loses')} | ${verdicts('fails')} | ${verdicts('unsupported')} |`,
    );
  }
  lines.push(
    '',
    '## Rows',
    '',
    '| Format | Document | Target | Engine | Verdict | Exit | Bytes | Source | Output | Loss note | Successor |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const row of rows) {
    lines.push(
      `| ${[
        row.format,
        row.id,
        row.target ?? '-',
        `${row.engine ?? '-'}${row.engineVersion ? ` ${row.engineVersion}` : ''}`,
        row.verdict,
        row.exit ?? '-',
        row.outputBytes,
        compactSource(row.source),
        compactOutput(row.target, row.output),
        row.lossNote ?? '-',
        row.successor ?? '-',
      ]
        .map(escapeCell)
        .join(' | ')} |`,
    );
  }
  lines.push('', '## Gaps', '', 'Every non-converting row and the successor that owns it.', '');
  const gaps = rows.filter((row) => row.verdict !== 'converts');
  if (gaps.length === 0) lines.push('- none');
  for (const row of gaps) {
    const target = row.target ? ` -> ${row.target}` : '';
    lines.push(`- ${row.format}/${row.id}${target}: ${row.verdict}${row.lossNote ? ` (${row.lossNote})` : ''} -> ${row.successor ?? 'unassigned'}`);
  }
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

export async function runMatrix(options = {}) {
  const collected = await collectRows(options);
  const root = collected.root;
  const javaVersion = await readJavaVersion(collected.engine);
  const payload = { schemaVersion: SCHEMA_VERSION, rows: collected.rows.map(projectRow) };
  await writeFile(join(root, MATRIX_JSON), `${JSON.stringify(payload, null, 2)}\n`);
  const markdown = renderMarkdown({ rows: collected.rows, engine: collected.engine, engineVersion: collected.engineVersion, javaVersion });
  await writeFile(join(root, MATRIX_MD), markdown);
  return { code: 0, rows: collected.rows, durations: collected.raw.map((item) => item.durationMs) };
}

function deepEqual(left, right) {
  if (left === right) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => deepEqual(value, right[index]));
  }
  if (typeof left === 'object') {
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    return keys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]));
  }
  return false;
}

export async function verifyMatrix(options = {}) {
  const root = resolve(options.root ?? SCRIPT_DIR);
  const log = options.log ?? (() => {});
  let committed;
  try {
    committed = JSON.parse(await readFile(join(root, MATRIX_JSON), 'utf8'));
  } catch (err) {
    log(`cannot read ${MATRIX_JSON}: ${err.message}`);
    return { code: 1, reason: 'missing-matrix' };
  }
  let collected;
  try {
    collected = await collectRows({ ...options, root });
  } catch (err) {
    if (err instanceof MatrixError && err.code === 'engine-missing') {
      log(`engine-missing: ${err.message}`);
      return { code: 2, reason: 'engine-missing' };
    }
    throw err;
  }
  const recomputed = { schemaVersion: SCHEMA_VERSION, rows: collected.rows.map(projectRow) };
  if (!deepEqual(committed, recomputed)) {
    if (committed.schemaVersion !== recomputed.schemaVersion) log(`drift: schemaVersion ${committed.schemaVersion} != ${recomputed.schemaVersion}`);
    const committedRows = Array.isArray(committed.rows) ? committed.rows : [];
    if (committedRows.length !== recomputed.rows.length) log(`drift: ${committedRows.length} committed rows != ${recomputed.rows.length} recomputed rows`);
    for (let index = 0; index < Math.min(committedRows.length, recomputed.rows.length); index += 1) {
      if (deepEqual(committedRows[index], recomputed.rows[index])) continue;
      const row = recomputed.rows[index];
      log(`drift: row ${index} ${row.format}/${row.id}/${row.target ?? '-'}`);
      for (const key of Object.keys(row)) {
        if (!deepEqual(committedRows[index][key], row[key])) log(`  ${key}: committed ${JSON.stringify(committedRows[index][key])} != recomputed ${JSON.stringify(row[key])}`);
      }
    }
    return { code: 1, reason: 'drift' };
  }
  return { code: 0, rows: collected.rows };
}

function usage() {
  return [
    'usage: matrix.mjs <--run | --verify> [--timeout MS] [--engine CMD]',
    '',
    'commands:',
    '  --run      convert the corpus and write matrix.json + matrix.md',
    '  --verify   re-run and deep-compare against the committed matrix.json',
    '',
    'options:',
    '  --timeout MS  per-conversion timeout (default 120000)',
    '  --engine CMD  conversion command (default $NOP_CLI or nop-cli)',
  ].join('\n');
}

export async function main(argv = process.argv.slice(2), { root = SCRIPT_DIR } = {}) {
  let mode = null;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let engine;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--run' || arg === '--verify') mode = arg.slice(2);
    else if (arg === '--timeout') {
      timeoutMs = Number(argv[index + 1]);
      if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
        process.stderr.write('--timeout needs a positive integer\n');
        return 1;
      }
      index += 1;
    } else if (arg === '--engine') {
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
  if (!mode) {
    process.stderr.write(`${usage()}\n`);
    return 1;
  }
  const log = (line) => process.stdout.write(`${line}\n`);
  try {
    if (mode === 'run') {
      const result = await runMatrix({ root, engine, timeoutMs, log });
      log(`matrix: ${result.rows.length} rows -> ${MATRIX_JSON} + ${MATRIX_MD}`);
      return result.code;
    }
    const result = await verifyMatrix({ root, engine, timeoutMs, log });
    if (result.code === 0) log('matrix verified');
    return result.code;
  } catch (err) {
    if (err instanceof MatrixError) {
      log(`${err.code}: ${err.message}`);
      return err.code === 'engine-missing' ? 2 : 1;
    }
    throw err;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
