#!/usr/bin/env node
/**
 * Golden regression harness for the multi-format validation corpus.
 *
 * One row per committed fixture (12 rows). Each row is converted through the
 * production dispatch, the canonical artifacts are normalized and compared
 * against `golden/<format>/<id>/`, so a converter change surfaces as an exact
 * text/asset-manifest diff instead of only a matrix verdict.
 *
 *   node corpus-golden.mjs --check   compare the committed golden tree
 *   node corpus-golden.mjs --write   re-baseline the selected rows
 *
 * The default `--check` run skips the OOXML rows (`docx`, `pptx`, `xlsx`) by
 * design: they need `nop-cli`. They run only with `OFFICE_REAL_STACK=1`, never
 * merely because nop-cli happens to be installed. The opt-in read-only probe is
 * `probe-ooxml-golden.mjs`.
 *
 * A re-baseline is deliberate, never silent:
 *   CORPUS_GOLDEN_REBASELINE=1 + CORPUS_GOLDEN_REASON=<reviewed reason>   required
 *   CORPUS_GOLDEN_ALLOW_NEW_ROW=1        a golden row that did not exist yet
 *   CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1 an outcome class change
 *                                       (converted <-> refused) or an
 *                                       artifact-name set change
 *   CORPUS_GOLDEN_ROWS=<comma globs>     row selector (path-segment globs:
 *                                       `*` never crosses `/`)
 * Every re-baseline appends one section to `golden/REBASE.md` (append-only):
 *   ## <ISO date> reason=<reason> env=<KEY=value,...> rows=<n>
 *   - <row>: <old outcome> -> <new outcome>
 * Outcome labels are `converted`, `refused:<code>` and `(none)` for a row that
 * had no golden.
 *
 * Normalization (the golden is text only):
 *   full.md / full.html  LF line endings, exactly one trailing newline
 *   outline.json / manifest.json  parsed YAML re-emitted as canonical JSON
 *                        (recursive object-key sort, array order preserved)
 *   meta.json            {format, target, converter, summary, html} as JSON
 *   outcome.json         {outcome: 'refused', code} for a refused row
 * A row's normalized artifacts are capped at 64 KiB in total; exceeding the cap
 * fails the row and is never truncated.
 *
 * Exit codes: 0 ok (a scoped OOXML skip is ok), 1 failure.
 */
import { appendFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load as parseYaml } from 'js-yaml';

import { readManifest } from './fetch.mjs';
import { prepareSource, SourceAdapterError } from '../../../src/core/source-adapter.mjs';
import { materializeConversion } from '../../../src/core/conversion-workdir.mjs';
import { createOfficeEngine } from '../../../src/core/office-engine.mjs';
import { convertOffice } from '../../../src/core/office-convert.mjs';
import { MEDIA_EXTENSIONS, OFFICE_MEDIA_PREFIXES, mediaExtensionOf } from '../../../src/core/office-manifest.mjs';
import { initialState, writeState } from '../../../src/core/state.mjs';
import { openZip } from '../../../src/core/zip-reader.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

/** The committed corpus root (this directory). */
export const CORPUS_ROOT = SCRIPT_DIR;
/** The committed golden tree. */
export const GOLDEN_ROOT = path.join(SCRIPT_DIR, 'golden');
/** The append-only re-baseline record at the golden root (never a row artifact). */
export const REBASE_FILE = 'REBASE.md';
/** Cap for the sum of one row's normalized artifacts (bytes). */
export const ROW_CAP_BYTES = 64 * 1024;
/** Formats converted by the external Office engine (gated by OFFICE_REAL_STACK). */
export const OOXML_FORMATS = Object.freeze(['docx', 'pptx', 'xlsx']);
/** Artifacts of a converted row (full.html only for the xlsx row). */
export const CONVERTED_ARTIFACTS = Object.freeze(['full.md', 'outline.json', 'manifest.json', 'meta.json']);
/** The extra HTML artifact the xlsx row carries (the `shtml` engine target). */
export const HTML_ARTIFACT = 'full.html';
/** The only artifact of a refused row. */
export const REFUSED_ARTIFACTS = Object.freeze(['outcome.json']);

/**
 * The pinned row table: exactly the 12 committed fixtures.
 *
 * `outcome` is the reviewed expectation (`converted` or `refused`), `code` the
 * refusal code, `html` the extra shtml-derived artifact and `media` the pinned
 * source media count (the manifest entry count, filtered by MEDIA_EXTENSIONS).
 * The actual outcome is not forced by the table: the golden comparison decides
 * whether it changed.
 */
export const GOLDEN_ROWS = Object.freeze([
  { format: 'docx', id: 'requirements', target: 'md', outcome: 'converted', media: 0 },
  { format: 'pptx', id: 'crop-to-0', target: 'md', outcome: 'converted', media: 1 },
  { format: 'xlsx', id: 'nop-file-orm', target: 'md', outcome: 'converted', media: 0, html: true },
  { format: 'doc', id: '47304', target: 'md', outcome: 'converted', media: 0 },
  { format: 'xls', id: '48325', target: 'md', outcome: 'converted', media: 0 },
  { format: 'ppt', id: 'text-shapes', target: 'md', outcome: 'converted', media: 0 },
  { format: 'odt', id: 'character-styles', target: 'md', outcome: 'converted', media: 0 },
  { format: 'ods', id: 'test-spreadsheet', target: 'md', outcome: 'converted', media: 0 },
  { format: 'odp', id: 'test-presentation', target: 'md', outcome: 'converted', media: 0 },
  { format: 'rtf', id: 'tracked-changes', target: 'md', outcome: 'converted', media: 0 },
  { format: 'md', id: 'custom-dsl', target: 'md', outcome: 'converted', media: 0 },
  { format: 'html', id: 'flex-layout', target: 'md', outcome: 'refused', code: 'unsupported-format', media: 0 },
].map((row) => Object.freeze(row)));

/** Stable `<format>/<id>` row key. */
export function rowKey(row) {
  return `${row.format}/${row.id}`;
}

/** Closed harness error vocabulary. */
export class GoldenError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'GoldenError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
    if (extra.diffs !== undefined) this.diffs = extra.diffs;
  }
}

// ---------------------------------------------------------------------------
// Fixtures, rows and the selector
// ---------------------------------------------------------------------------

/**
 * Map `<format>/<id>` to the committed fixture path, named by id (not by the
 * URL basename) with the extension of the entry's sourcePath - the same rule as
 * conversion-corpus.test.mjs's fixtureIndex().
 */
export async function fixtureIndex(corpusRoot = CORPUS_ROOT) {
  const manifest = await readManifest(corpusRoot);
  const index = new Map();
  for (const entry of manifest.sources.filter((source) => source.fixture)) {
    const dot = entry.sourcePath.lastIndexOf('.');
    const extension = dot >= 0 ? entry.sourcePath.slice(dot + 1) : entry.format;
    index.set(`${entry.format}/${entry.id}`, path.join(corpusRoot, 'fixtures', entry.format, `${entry.id}.${extension}`));
  }
  return index;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Path-segment glob match: `*` matches inside one segment and never crosses
 * `/`, so `doc/*` cannot match `docx/requirements`.
 */
export function matchGlob(pattern, key) {
  const patternSegments = String(pattern).split('/');
  const keySegments = String(key).split('/');
  if (patternSegments.length !== keySegments.length) return false;
  return patternSegments.every((segment, index) => {
    const expression = segment.split('*').map(escapeRegExp).join('[^/]*');
    return new RegExp(`^${expression}$`).test(keySegments[index]);
  });
}

/**
 * Select rows by a comma-separated glob list. Unset (or an empty value) means
 * every row; a selector that matches nothing is an error, never a vacuous pass.
 */
export function selectRows(rows, selector) {
  const patterns = String(selector ?? '')
    .split(',')
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern !== '');
  if (patterns.length === 0) return [...rows];
  const selected = rows.filter((row) => patterns.some((pattern) => matchGlob(pattern, rowKey(row))));
  if (selected.length === 0) {
    throw new GoldenError('selector', `row selector matched no rows: ${selector}`);
  }
  return selected;
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/** LF line endings and exactly one trailing newline. */
export function normalizeText(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  return source.replace(/\n*$/, '\n');
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = sortKeys(value[key]);
    return sorted;
  }
  return value;
}

/** Parsed YAML re-emitted as canonical JSON: recursive key sort, array order kept. */
export function canonicalJson(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** The meta.yaml projection the golden carries (no source block: sha256 lives in manifest.json). */
export function metaJson(meta) {
  return `${JSON.stringify({
    format: meta.format,
    target: meta.target,
    converter: meta.converter,
    summary: meta.summary,
    html: meta.html,
  }, null, 2)}\n`;
}

/** The outcome artifact of a refused row. */
export function outcomeJson(code) {
  return `${JSON.stringify({ outcome: 'refused', code }, null, 2)}\n`;
}

/** The artifact names a row must have for one outcome, in golden order. */
export function artifactNames(row, outcome = 'converted') {
  if (outcome === 'refused') return [...REFUSED_ARTIFACTS];
  return row.html ? ['full.md', HTML_ARTIFACT, 'outline.json', 'manifest.json', 'meta.json'] : [...CONVERTED_ARTIFACTS];
}

/** Total normalized bytes of one row's artifacts. */
export function rowBytes(artifacts) {
  return Object.values(artifacts).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
}

/** Enforce the row cap: an over-cap row fails, it is never truncated. */
export function assertWithinRowCap(key, artifacts) {
  const total = rowBytes(artifacts);
  if (total > ROW_CAP_BYTES) {
    throw new GoldenError('too-large', `${key}: normalized artifacts are ${total} bytes (cap ${ROW_CAP_BYTES})`);
  }
  return total;
}

function outcomeLabel({ outcome, code }) {
  if (outcome === 'refused') return `refused:${code ?? 'unknown'}`;
  return outcome ?? '(none)';
}

/**
 * Independent heading counter for non-vacuity: the documented outline policy
 * (drop empty titles, keep the first case-insensitive duplicate) over the same
 * fence-aware ATX scan and closing-sequence strip as outlineFromMarkdown, but
 * not the production function, so an outline bug cannot hide behind it.
 */
export function expectedOutlineCount(text) {
  const titles = [];
  const seen = new Set();
  let fence = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    if (!match) continue;
    const title = (match[2] ?? '').replace(/\s+#+\s*$/, '').trim();
    if (title === '') continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    titles.push(title);
  }
  return titles.length;
}

/**
 * Count the source package's media entries filtered by MEDIA_EXTENSIONS: the
 * pinned non-vacuity number of a row's manifest. A non-ZIP format has none.
 */
export async function sourceMediaCount(inputPath, format) {
  const prefix = OFFICE_MEDIA_PREFIXES[format];
  if (!prefix) return 0;
  let zip;
  try {
    zip = openZip(await readFile(inputPath));
  } catch {
    return 0;
  }
  return [...zip.entries.keys()].filter(
    (name) => name.startsWith(prefix) && MEDIA_EXTENSIONS.includes(mediaExtensionOf(name)),
  ).length;
}

// ---------------------------------------------------------------------------
// One conversion
// ---------------------------------------------------------------------------

function recordingProviders(calls) {
  const role = (name) => ({
    adapter: 'recording',
    async complete(request) {
      calls.push({ role: name, request });
      return { text: '', usage: null };
    },
    async decide(request) {
      calls.push({ role: name, request });
      return { answers: {} };
    },
  });
  return {
    classifier: role('classifier'),
    arbiter: role('arbiter'),
    summarizer: role('summarizer'),
    namer: role('namer'),
    vision: role('vision'),
  };
}

function sourceContext({ inputPath, outDir, engineCommand, calls }) {
  return {
    input: inputPath,
    outDir,
    target: 'doc',
    config: { engines: { office: { command: engineCommand } }, pipeline: {} },
    providers: recordingProviders(calls),
    log: () => {},
  };
}

/**
 * Convert the xlsx row the way the plan pins it: convertOffice(md), then the
 * office engine with target shtml into a temp path OUTSIDE the workdir (an
 * htmlPath inside outDir is html-invalid), then exactly one
 * materializeConversion({htmlPath}), so the row directory holds full.md +
 * full.html + outline + manifest + meta.
 */
async function convertWithHtml({ row, inputPath, workdir, workRoot, engineCommand }) {
  const engine = createOfficeEngine({ config: { command: engineCommand }, log: () => {} });
  const conversion = await convertOffice({ engine, inputPath, format: row.format, target: 'md', outDir: workdir });
  const shtmlDir = path.join(workRoot, 'shtml');
  await mkdir(shtmlDir, { recursive: true });
  const shtml = await engine.convert({ inputPath, format: row.format, target: 'shtml', outDir: shtmlDir });
  await materializeConversion({ conversion, outDir: workdir, htmlPath: shtml.outputPath });
}

/**
 * One conversion of one row into a fresh temp workdir. Returns
 * `{outcome, code?, artifacts}` with the normalized artifacts.
 */
async function convertRowOnce(row, inputPath, engineCommand) {
  const key = rowKey(row);
  const workRoot = await mkdtemp(path.join(tmpdir(), 'corpus-golden-'));
  const workdir = path.join(workRoot, 'workdir');
  await mkdir(workdir, { recursive: true });
  const calls = [];
  try {
    await writeState(workdir, initialState({ target: 'doc', source: path.basename(inputPath) }));
    const ctx = sourceContext({ inputPath, outDir: workdir, engineCommand, calls });
    let refusal = null;
    if (row.html) {
      await convertWithHtml({ row, inputPath, workdir, workRoot, engineCommand });
    } else {
      try {
        await prepareSource(ctx, { until: 'S0' });
      } catch (error) {
        if (!(error instanceof SourceAdapterError) || error.code !== 'unsupported-format') throw error;
        refusal = error.code;
      }
    }
    if (calls.length > 0) {
      throw new GoldenError('provider-call', `${key}: the source dispatch made ${calls.length} provider call(s)`);
    }
    if (refusal !== null) {
      return { outcome: 'refused', code: refusal, artifacts: { 'outcome.json': outcomeJson(refusal) } };
    }
    return { outcome: 'converted', artifacts: await collectArtifacts({ row, inputPath, workdir }) };
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }
}

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** Read the canonical workdir, assert non-vacuity, and normalize the artifacts. */
async function collectArtifacts({ row, inputPath, workdir }) {
  const key = rowKey(row);
  const fullMd = await readFile(path.join(workdir, 'conversion', 'full.md'), 'utf8');
  const outline = parseYaml(await readFile(path.join(workdir, 'outline.yaml'), 'utf8'));
  const manifest = parseYaml(await readFile(path.join(workdir, 'assets', 'manifest.yaml'), 'utf8'));
  const meta = parseYaml(await readFile(path.join(workdir, 'conversion', 'meta.yaml'), 'utf8'));

  // Non-vacuity first: an empty or structurally empty conversion never becomes a golden.
  const normalizedMd = normalizeText(fullMd);
  if (normalizedMd.trim() === '') throw new GoldenError('non-vacuous', `${key}: full.md is empty`);
  const outlineCount = expectedOutlineCount(fullMd);
  const outlineEntries = Array.isArray(outline?.entries) ? outline.entries.length : -1;
  if (outlineEntries !== outlineCount) {
    throw new GoldenError('non-vacuous', `${key}: outline has ${outlineEntries} entr(ies), the markdown has ${outlineCount}`);
  }
  const media = await sourceMediaCount(inputPath, row.format);
  if (media !== row.media) {
    throw new GoldenError('non-vacuous', `${key}: pinned source media ${row.media} != ${media} filtered media entr(ies)`);
  }
  const manifestEntries = Array.isArray(manifest?.assets) ? manifest.assets.length : -1;
  if (manifestEntries !== media) {
    throw new GoldenError('non-vacuous', `${key}: manifest has ${manifestEntries} asset(s), the source has ${media} media entr(ies)`);
  }

  const artifacts = { 'full.md': normalizedMd };
  const fullHtml = path.join(workdir, 'conversion', 'full.html');
  if (row.html) {
    artifacts[HTML_ARTIFACT] = normalizeText(await readFile(fullHtml, 'utf8'));
    if (meta?.html !== true) throw new GoldenError('artifact', `${key}: meta.yaml does not record the HTML artifact`);
  } else if (await pathExists(fullHtml)) {
    throw new GoldenError('artifact', `${key}: an unexpected conversion/full.html exists`);
  }
  artifacts['outline.json'] = canonicalJson(outline);
  artifacts['manifest.json'] = canonicalJson(manifest);
  artifacts['meta.json'] = metaJson(meta);
  return artifacts;
}

function assertSameArtifacts(key, first, second) {
  if (first.outcome !== second.outcome || first.code !== second.code) {
    throw new GoldenError('non-deterministic', `${key}: two runs disagree on the outcome (${outcomeLabel(first)} vs ${outcomeLabel(second)})`);
  }
  const names = new Set([...Object.keys(first.artifacts), ...Object.keys(second.artifacts)]);
  for (const name of names) {
    if (first.artifacts[name] !== second.artifacts[name]) {
      throw new GoldenError('non-deterministic', `${key}: ${name} differs between two runs`);
    }
  }
}

// ---------------------------------------------------------------------------
// Golden rows
// ---------------------------------------------------------------------------

function rowDir(goldenRoot, row) {
  return path.join(goldenRoot, row.format, row.id);
}

async function listFiles(root, base = root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(full, base));
    else files.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return files.sort();
}

async function readGoldenRow(goldenRoot, row) {
  const dir = rowDir(goldenRoot, row);
  const files = new Map();
  for (const name of await listFiles(dir)) files.set(name, await readFile(path.join(dir, name), 'utf8'));
  let outcome = null;
  let code = null;
  if (files.has('outcome.json')) {
    outcome = 'refused';
    try {
      code = JSON.parse(files.get('outcome.json')).code ?? null;
    } catch {
      code = null;
    }
  } else if (files.size > 0) {
    outcome = 'converted';
  }
  return { dir, files, outcome, code, label: outcomeLabel({ outcome, code }) };
}

async function writeGoldenRow(goldenRoot, row, artifacts, { replace = false } = {}) {
  const dir = rowDir(goldenRoot, row);
  if (replace) await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const [name, text] of Object.entries(artifacts)) await writeFile(path.join(dir, name), text);
}

/**
 * Any golden row directory that is not in the row table is a failure: the tree
 * and the table must describe the same 12 fixtures.
 */
export async function assertNoOrphanRows(goldenRoot = GOLDEN_ROOT, rows = GOLDEN_ROWS) {
  const known = new Set(rows.map(rowKey));
  let entries;
  try {
    entries = await readdir(goldenRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name === REBASE_FILE && entry.isFile()) continue;
    if (!entry.isDirectory()) throw new GoldenError('orphan-row', `unexpected entry under golden/: ${entry.name}`);
    const formatDir = path.join(goldenRoot, entry.name);
    for (const child of await readdir(formatDir, { withFileTypes: true })) {
      const key = `${entry.name}/${child.name}`;
      if (!child.isDirectory() || !known.has(key)) {
        throw new GoldenError('orphan-row', `golden row directory not in the row table: ${key}`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

function diffLines(expected, actual, { maxLines = 40 } = {}) {
  const left = String(expected).split('\n');
  const right = String(actual).split('\n');
  const lines = [];
  const max = Math.max(left.length, right.length);
  for (let index = 0; index < max && lines.length < maxLines; index += 1) {
    if (left[index] === right[index]) continue;
    lines.push(`    at line ${index + 1}:`);
    lines.push(`    - ${left[index] ?? '<missing>'}`);
    lines.push(`    + ${right[index] ?? '<missing>'}`);
  }
  return lines.join('\n');
}

function compareArtifacts(goldenFiles, artifacts) {
  const diffs = [];
  for (const name of Object.keys(artifacts)) {
    if (!goldenFiles.has(name)) {
      diffs.push({ name, kind: 'missing' });
      continue;
    }
    const expected = goldenFiles.get(name);
    if (expected !== artifacts[name]) diffs.push({ name, kind: 'changed', diff: diffLines(expected, artifacts[name]) });
  }
  for (const name of goldenFiles.keys()) {
    if (!(name in artifacts)) diffs.push({ name, kind: 'extra' });
  }
  return diffs;
}

function formatDiffs(key, diffs) {
  const lines = [`golden mismatch for ${key}:`];
  for (const item of diffs) {
    if (item.kind === 'extra') lines.push(`  ${item.name} (unexpected file)`);
    else if (item.kind === 'missing') lines.push(`  ${item.name} (missing from the golden)`);
    else lines.push(`  ${item.name} (changed):`, item.diff);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// One row: runGolden
// ---------------------------------------------------------------------------

/**
 * Convert one row and either compare it with its committed golden or write it
 * into `goldenRoot`. The tests always pass a temp `goldenRoot`; only the pinned
 * creation commands write the committed tree.
 *
 * Returns `{row, skipped?, outcome?, previous?, written: [], changed: []}`.
 * Throws GoldenError on every contract violation.
 */
export async function runGolden({
  row,
  goldenRoot = GOLDEN_ROOT,
  rebaseline = false,
  allowNewRow = false,
  allowVerdictChange = false,
  reason = null,
  engine = null,
  inputPath = null,
} = {}) {
  const key = rowKey(row);
  // Decided before the missing-golden gate: a skipped OOXML row is never "missing".
  if (OOXML_FORMATS.includes(row.format) && process.env.OFFICE_REAL_STACK !== '1') {
    return { row: key, skipped: 'needs-nop-cli (OFFICE_REAL_STACK=1)', written: [], changed: [] };
  }
  if (rebaseline && (typeof reason !== 'string' || reason.trim() === '')) {
    throw new GoldenError('rebaseline-reason', 'a re-baseline needs a non-empty reason (CORPUS_GOLDEN_REASON)');
  }
  const engineCommand = engine ?? process.env.NOP_CLI ?? 'nop-cli';
  const input = inputPath ?? (await fixtureIndex()).get(key);
  if (!input) throw new GoldenError('row-input', `${key}: no committed fixture for this row`);

  // Two independent runs: every normalized artifact must be byte-identical.
  const first = await convertRowOnce(row, input, engineCommand);
  const second = await convertRowOnce(row, input, engineCommand);
  assertSameArtifacts(key, first, second);

  const artifacts = first.artifacts;
  assertWithinRowCap(key, artifacts);

  const prior = await readGoldenRow(goldenRoot, row);
  const label = outcomeLabel(first);
  if (prior.files.size === 0) {
    if (!rebaseline) {
      throw new GoldenError('missing-golden', `${key}: no golden; create it with --write and the re-baseline gates`);
    }
    if (!allowNewRow) {
      throw new GoldenError('new-row', `${key}: missing golden needs CORPUS_GOLDEN_ALLOW_NEW_ROW=1`);
    }
    if (!allowVerdictChange) {
      throw new GoldenError('verdict-change', `${key}: missing golden needs CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1`);
    }
    await writeGoldenRow(goldenRoot, row, artifacts);
    return { row: key, outcome: label, previous: '(none)', written: Object.keys(artifacts), changed: [] };
  }

  const verdictChanged = prior.outcome !== first.outcome;
  const priorNames = [...prior.files.keys()].sort();
  const nextNames = Object.keys(artifacts).sort();
  const setChanged = JSON.stringify(priorNames) !== JSON.stringify(nextNames);
  const diffs = compareArtifacts(prior.files, artifacts);

  if (!rebaseline) {
    if (verdictChanged) {
      throw new GoldenError('verdict-change', `${key}: outcome ${prior.label} -> ${label}; review it (a re-baseline needs the gates)`);
    }
    if (diffs.length > 0) throw new GoldenError('changed', formatDiffs(key, diffs), { diffs });
    return { row: key, outcome: label, previous: prior.label, written: [], changed: [] };
  }

  if ((verdictChanged || setChanged) && !allowVerdictChange) {
    const parts = [];
    if (verdictChanged) parts.push(`outcome ${prior.label} -> ${label}`);
    if (setChanged) parts.push(`artifact set [${priorNames.join(', ')}] -> [${nextNames.join(', ')}]`);
    throw new GoldenError('verdict-change', `${key}: ${parts.join('; ')} needs CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1`);
  }
  if (diffs.length === 0 && !setChanged) {
    return { row: key, outcome: label, previous: prior.label, written: [], changed: [] };
  }
  await writeGoldenRow(goldenRoot, row, artifacts, { replace: setChanged });
  return {
    row: key,
    outcome: label,
    previous: prior.label,
    written: nextNames,
    changed: diffs.map((item) => item.name),
  };
}

// ---------------------------------------------------------------------------
// REBASE.md
// ---------------------------------------------------------------------------

function oneLine(text) {
  return String(text ?? '').replace(/\s*\n\s*/g, ' ').trim();
}

function renderEnv(env) {
  const entries = Object.entries(env ?? {}).filter(([, value]) => value !== undefined && value !== null && value !== '');
  return entries.length > 0 ? entries.map(([key, value]) => `${key}=${value}`).join(',') : '-';
}

/** Append one re-baseline section (append-only: an existing record is never rewritten). */
export async function appendRebaseRecord({ goldenRoot = GOLDEN_ROOT, reason, env = {}, records = [], date = new Date() } = {}) {
  if (records.length === 0) return null;
  const lines = [
    `## ${date.toISOString()} reason=${oneLine(reason)} env=${renderEnv(env)} rows=${records.length}`,
    ...records.map((record) => `- ${record.row}: ${record.previous} -> ${record.outcome}`),
    '',
  ];
  const file = path.join(goldenRoot, REBASE_FILE);
  const existing = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  await mkdir(goldenRoot, { recursive: true });
  const separator = existing === '' ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  await appendFile(file, `${separator}${lines.join('\n')}`);
  return file;
}

// ---------------------------------------------------------------------------
// All rows: runRows
// ---------------------------------------------------------------------------

/**
 * Run rows in order, collect failures, and append one REBASE.md section when a
 * re-baseline wrote anything. An orphan golden row aborts before any row runs.
 */
export async function runRows({
  rows = GOLDEN_ROWS,
  goldenRoot = GOLDEN_ROOT,
  rebaseline = false,
  allowNewRow = false,
  allowVerdictChange = false,
  reason = null,
  env = {},
  engine = null,
  inputIndex = null,
} = {}) {
  await assertNoOrphanRows(goldenRoot, GOLDEN_ROWS);
  const index = inputIndex ?? await fixtureIndex();
  const results = [];
  const failures = [];
  const records = [];
  for (const row of rows) {
    try {
      const result = await runGolden({
        row,
        goldenRoot,
        rebaseline,
        allowNewRow,
        allowVerdictChange,
        reason,
        engine,
        inputPath: index.get(rowKey(row)) ?? null,
      });
      results.push(result);
      if (result.written.length > 0) {
        records.push({ row: result.row, previous: result.previous, outcome: result.outcome });
      }
    } catch (error) {
      failures.push({ row: rowKey(row), error });
    }
  }
  if (rebaseline && records.length > 0) await appendRebaseRecord({ goldenRoot, reason, env, records });
  return { results, failures, records };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** The gate env keys recorded in REBASE.md (the reason is already in the header). */
export const REBASE_ENV_KEYS = Object.freeze([
  'CORPUS_GOLDEN_REBASELINE',
  'CORPUS_GOLDEN_ALLOW_NEW_ROW',
  'CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE',
  'CORPUS_GOLDEN_ROWS',
  'OFFICE_REAL_STACK',
]);

function usage() {
  return [
    'usage: corpus-golden.mjs <--check | --write> [--engine CMD]',
    '',
    'commands:',
    '  --check   compare the committed golden tree (OOXML rows need OFFICE_REAL_STACK=1)',
    '  --write   re-baseline the selected rows (needs CORPUS_GOLDEN_REBASELINE=1 and CORPUS_GOLDEN_REASON)',
    '',
    'environment:',
    '  CORPUS_GOLDEN_REBASELINE=1          enable a re-baseline',
    '  CORPUS_GOLDEN_REASON=<reason>      reviewed reason recorded in REBASE.md',
    '  CORPUS_GOLDEN_ALLOW_NEW_ROW=1      allow a row without a golden',
    '  CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1  allow an outcome class or artifact set change',
    '  CORPUS_GOLDEN_ROWS=<comma globs>   row selector (path-segment globs)',
    '  OFFICE_REAL_STACK=1               run the OOXML rows (needs nop-cli)',
    '  NOP_CLI=<command>                 Office engine command',
  ].join('\n');
}

export async function main(argv = process.argv.slice(2), { root = CORPUS_ROOT } = {}) {
  let mode = null;
  let engine = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check' || arg === '--write') mode = arg.slice(2);
    else if (arg === '--engine') {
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
  const rebaseline = mode === 'write';
  const reason = process.env.CORPUS_GOLDEN_REASON ?? null;
  if (rebaseline && process.env.CORPUS_GOLDEN_REBASELINE !== '1') {
    process.stderr.write('--write needs CORPUS_GOLDEN_REBASELINE=1\n');
    return 1;
  }
  if (rebaseline && (reason === null || reason.trim() === '')) {
    process.stderr.write('--write needs a non-empty CORPUS_GOLDEN_REASON\n');
    return 1;
  }
  let rows;
  try {
    rows = selectRows(GOLDEN_ROWS, process.env.CORPUS_GOLDEN_ROWS);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  const env = Object.fromEntries(
    REBASE_ENV_KEYS.filter((key) => process.env[key] !== undefined && process.env[key] !== '').map((key) => [key, process.env[key]]),
  );
  const { results, failures } = await runRows({
    rows,
    goldenRoot: path.join(root, 'golden'),
    rebaseline,
    allowNewRow: process.env.CORPUS_GOLDEN_ALLOW_NEW_ROW === '1',
    allowVerdictChange: process.env.CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE === '1',
    reason,
    env,
    engine,
    inputIndex: await fixtureIndex(root),
  });
  let ok = 0;
  let skipped = 0;
  for (const result of results) {
    if (result.skipped) {
      skipped += 1;
      process.stdout.write(`skip ${result.row}: ${result.skipped}\n`);
    } else if (result.written.length > 0) {
      ok += 1;
      process.stdout.write(`write ${result.row}: ${result.previous} -> ${result.outcome} [${result.written.join(', ')}]\n`);
    } else {
      ok += 1;
      process.stdout.write(`ok ${result.row}\n`);
    }
  }
  for (const failure of failures) {
    process.stdout.write(`fail ${failure.row}: ${failure.error?.message ?? failure.error}\n`);
  }
  process.stdout.write(`golden: ${ok} ok, ${skipped} skipped, ${failures.length} failed\n`);
  return failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
