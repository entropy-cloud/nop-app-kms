// src/core/legacy-convert.mjs — legacy/ODF/RTF conversion through JS parsers.
//
// convertLegacy is the JS-library counterpart of convertOffice: it validates one
// input, dispatches it to a per-format adapter, extracts ODF `Pictures/` media,
// scans the produced markdown, and publishes out.md + media/ +
// assets/manifest.yaml all-or-nothing with the same version-1 manifest the OOXML
// path uses (office-manifest.mjs owns that schema).
//
// Error contract: LegacyConvertError with the closed vocabulary below. Legacy
// conversion deliberately does not reuse the engine's OfficeEngineError.
//
// `signal` is checked before parsing and before publishing. The JS parsers are
// synchronous, so an abort cannot interrupt a parse in progress; an aborted
// signal surfaces as its own AbortError (Node's signal.reason) at the next check,
// never as a half-published output.
//
// Code -> raiser:
//   unsupported-format  dispatch with no library / a format outside the legacy set
//   parse-failed        the library throws
//   empty-output        the adapter produced no text
//   asset-unsafe        an ODF Pictures entry has an unsafe name or duplicates another case-insensitively
//   asset-too-large     an ODF Pictures entry exceeds the shared ZIP caps
//   archive-invalid     the ODF container is not a readable ZIP
//   asset-missing       markdown references media that was not extracted
//   manifest-invalid    the manifest shape (or an unresolvable image reference) is invalid
//   output-invalid      publish, target, outDir or a pre-existing destination
//   input-invalid       input checks (regular file, not a symlink, extension, size)

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rmdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { parseOffice } from 'officeparser';
import PPT from 'ppt-to-text';
import WordExtractor from 'word-extractor';
import * as XLSX from 'xlsx';

import { OFFICE_ENGINE_DEFAULTS } from '../config.mjs';
import {
  CONVERT_TARGETS,
  FORMATS,
  MEDIA_EXTENSIONS,
  OFFICE_MEDIA_PREFIXES,
  publishAtomically,
  scanImageRefs,
  writeManifest,
} from './office-manifest.mjs';
import { ZipError, openZip } from './zip-reader.mjs';

/** The closed legacy format set (everything in FORMATS that is not OOXML). */
export const LEGACY_FORMATS = Object.freeze(['doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf']);

/** Closed conversion error vocabulary. */
export const LEGACY_CONVERT_ERROR_CODES = Object.freeze([
  'unsupported-format',
  'parse-failed',
  'empty-output',
  'asset-unsafe',
  'asset-too-large',
  'archive-invalid',
  'asset-missing',
  'manifest-invalid',
  'output-invalid',
  'input-invalid',
]);

export class LegacyConvertError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'LegacyConvertError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
  }
}

/** Relative output layout under outDir (same contract as the OOXML entry). */
export const LEGACY_CONVERT_OUTPUT = Object.freeze({
  output: 'out.md',
  mediaDir: 'media',
  manifest: 'assets/manifest.yaml',
});

const STAGING_PREFIX = '.legacy-convert-';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function mapLegacyZipError(error) {
  if (!(error instanceof ZipError)) return error;
  if (error.code === 'zip-too-large') {
    return new LegacyConvertError('asset-too-large', error.message, { detail: error.detail ?? 'zip' });
  }
  return new LegacyConvertError('archive-invalid', error.message, { detail: error.detail ?? 'zip-invalid' });
}

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function resolveMaxInputBytes(maxInputBytes) {
  if (Number.isInteger(maxInputBytes) && maxInputBytes > 0) return maxInputBytes;
  return OFFICE_ENGINE_DEFAULTS['max-input-bytes'];
}

async function validateInput({ inputPath, format, maxInputBytes }) {
  if (typeof inputPath !== 'string' || inputPath === '') {
    throw new LegacyConvertError('input-invalid', 'input path is required', { detail: 'missing' });
  }
  let info;
  try {
    info = await lstat(inputPath);
  } catch {
    throw new LegacyConvertError('input-invalid', 'input file does not exist', { detail: 'missing' });
  }
  if (info.isSymbolicLink()) {
    throw new LegacyConvertError('input-invalid', 'input must not be a symlink', { detail: 'symlink' });
  }
  if (!info.isFile()) {
    throw new LegacyConvertError('input-invalid', 'input must be a regular file', { detail: 'not-a-file' });
  }
  if (info.size < 1) {
    throw new LegacyConvertError('input-invalid', 'input file is empty', { detail: 'empty' });
  }
  if (info.size > maxInputBytes) {
    throw new LegacyConvertError('input-invalid', `input exceeds ${maxInputBytes} bytes`, { detail: 'too-large' });
  }
  const extension = path.extname(inputPath).slice(1).toLowerCase();
  if (extension !== format) {
    throw new LegacyConvertError('input-invalid', `input extension .${extension} does not match format ${format}`, { detail: 'extension' });
  }
}

async function assertDestinationsAbsent(outDir) {
  for (const [relative, detail] of [
    [LEGACY_CONVERT_OUTPUT.output, 'output-destination'],
    [LEGACY_CONVERT_OUTPUT.mediaDir, 'asset-destination'],
    ['assets', 'manifest-destination'],
  ]) {
    if (await pathExists(path.join(outDir, relative))) {
      throw new LegacyConvertError('output-invalid', `destination already exists: ${relative}`, { detail });
    }
  }
}

async function writeStaged(destination, bytes) {
  const temp = path.join(path.dirname(destination), `.${path.basename(destination)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, destination);
  } catch {
    await rm(temp, { force: true }).catch(() => {});
    throw new LegacyConvertError('output-invalid', 'media asset could not be staged', { detail: 'staging-write' });
  }
}

const isSingleSegment = (name) => typeof name === 'string'
  && name !== ''
  && name !== '.'
  && name !== '..'
  && !name.includes('\0')
  && !name.includes('/')
  && !name.includes('\\')
  && path.basename(name) === name;

/**
 * Extract the ODF `Pictures/` media part of one container.
 *
 * Accepted entries become `{ name, origin, bytes, sha256 }` sorted by name; a
 * non-media entry (for example `.svm` or `.bin`) is skipped and counted, never
 * published. Returns `{ assets, sourceMedia, skippedAssets }`.
 */
async function extractOdfPictures({ bytes, format, stagingDir }) {
  const prefix = OFFICE_MEDIA_PREFIXES[format];
  if (!prefix) return { assets: [], sourceMedia: 0, skippedAssets: 0 };
  let zip;
  try {
    zip = openZip(bytes);
  } catch (error) {
    throw mapLegacyZipError(error);
  }
  const root = path.resolve(stagingDir);
  await mkdir(root, { recursive: true });
  const names = [...zip.entries.keys()].filter((name) => name.startsWith(prefix)).sort();
  const seenLower = new Set();
  const assets = [];
  let skippedAssets = 0;
  for (const origin of names) {
    const name = origin.slice(prefix.length);
    if (!isSingleSegment(name)) {
      throw new LegacyConvertError('asset-unsafe', 'ODF media entry is not safe to extract', { detail: 'entry-name' });
    }
    if (!MEDIA_EXTENSIONS.includes(path.extname(name).toLowerCase())) {
      skippedAssets += 1;
      continue;
    }
    const lower = name.toLowerCase();
    if (seenLower.has(lower)) {
      throw new LegacyConvertError('asset-unsafe', 'ODF media entries collide case-insensitively', { detail: 'case-duplicate' });
    }
    seenLower.add(lower);
    let data;
    try {
      data = zip.read(origin);
    } catch (error) {
      throw mapLegacyZipError(error);
    }
    await writeStaged(path.join(root, name), data);
    assets.push({ name, origin, bytes: data.length, sha256: sha256(data) });
  }
  assets.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return { assets, sourceMedia: assets.length, skippedAssets };
}

// Adapters are registered below by the Phase 3 section: { name, version, parse }.
// `parse({ bytes, inputPath, format })` resolves to `{ text }` or throws.
const ADAPTERS = new Map();

/**
 * Convert one legacy/ODF/RTF document and publish its markdown, media and asset manifest.
 *
 * Resolves to `{ outputPath, mediaDir, manifestPath, assets, summary, provenance }`.
 * The returned summary carries `skippedAssets`; the committed manifest keeps the
 * exact version-1 shape without it. `maxInputBytes` defaults to the shipped
 * engines.office limit from config.mjs.
 */
export async function convertLegacy({
  inputPath,
  format,
  target = 'md',
  outDir,
  signal,
  maxInputBytes,
} = {}) {
  if (!CONVERT_TARGETS.legacy.includes(target)) {
    throw new LegacyConvertError('output-invalid', `target ${String(target)} is not supported by convertLegacy`, { detail: 'target' });
  }
  if (!LEGACY_FORMATS.includes(format)) {
    throw new LegacyConvertError('unsupported-format', `no legacy converter for ${String(format)}`, { detail: 'format' });
  }
  if (typeof outDir !== 'string' || outDir === '') {
    throw new LegacyConvertError('output-invalid', 'outDir is required', { detail: 'out-dir' });
  }
  outDir = path.resolve(outDir);
  await validateInput({ inputPath, format, maxInputBytes: resolveMaxInputBytes(maxInputBytes) });
  signal?.throwIfAborted();

  const adapter = ADAPTERS.get(format);
  if (!adapter) {
    throw new LegacyConvertError('unsupported-format', `no legacy converter for ${format}`, { detail: 'dispatch' });
  }

  const outDirExisted = await pathExists(outDir);
  try {
    await mkdir(outDir, { recursive: true });
  } catch {
    throw new LegacyConvertError('output-invalid', 'cannot create the output directory', { detail: 'out-dir' });
  }
  await assertDestinationsAbsent(outDir);

  let stageDir;
  try {
    stageDir = await mkdtemp(path.join(outDir, STAGING_PREFIX));
  } catch {
    throw new LegacyConvertError('output-invalid', 'cannot create the staging directory', { detail: 'out-dir' });
  }

  let completed = false;
  try {
    let bytes;
    try {
      bytes = await readFile(inputPath);
    } catch {
      throw new LegacyConvertError('input-invalid', 'input file could not be read', { detail: 'unreadable' });
    }
    const sourceSha256 = sha256(bytes);

    const sourceMediaDir = path.join(stageDir, 'source-media');
    const pictures = await extractOdfPictures({ bytes, format, stagingDir: sourceMediaDir });

    let text;
    try {
      ({ text } = await adapter.parse({ bytes, inputPath, format }));
    } catch (error) {
      if (error instanceof LegacyConvertError) throw error;
      throw new LegacyConvertError('parse-failed', `${adapter.name} could not parse ${format}: ${error?.message ?? error}`, {
        detail: 'library',
      });
    }
    if (typeof text !== 'string' || text.trim() === '') {
      throw new LegacyConvertError('empty-output', `${adapter.name} produced no text for ${format}`, { detail: 'empty' });
    }

    const { refs, unsupported } = scanImageRefs(text);
    if (unsupported.length > 0) {
      throw new LegacyConvertError('manifest-invalid', 'markdown contains an image form the ref scanner cannot resolve', {
        detail: 'unsupported-ref-syntax',
      });
    }
    const assetNames = new Set(pictures.assets.map((asset) => asset.name));
    const missing = [...refs.keys()].filter((name) => !assetNames.has(name)).sort();
    if (missing.length > 0) {
      throw new LegacyConvertError('asset-missing', 'markdown references media that was not extracted', { detail: { missing } });
    }
    let totalRefs = 0;
    for (const count of refs.values()) totalRefs += count;
    const assets = pictures.assets.map((asset) => ({ ...asset, refs: refs.get(asset.name) ?? 0 }));
    const summary = {
      sourceMedia: pictures.sourceMedia,
      engineMedia: 0,
      extracted: assets.length,
      referenced: assets.filter((asset) => asset.refs > 0).length,
      unreferenced: assets.filter((asset) => asset.refs === 0).length,
      totalRefs,
      skippedAssets: pictures.skippedAssets,
    };

    signal?.throwIfAborted();

    const publishRoot = path.join(stageDir, 'publish');
    const publishMedia = path.join(publishRoot, LEGACY_CONVERT_OUTPUT.mediaDir);
    await mkdir(publishMedia, { recursive: true });
    for (const asset of assets) {
      try {
        await rename(path.join(sourceMediaDir, asset.name), path.join(publishMedia, asset.name));
      } catch {
        throw new LegacyConvertError('output-invalid', 'media asset could not be staged for publishing', { detail: 'staging-move' });
      }
    }
    try {
      await writeFile(path.join(publishRoot, LEGACY_CONVERT_OUTPUT.output), text, { flag: 'wx' });
    } catch {
      throw new LegacyConvertError('output-invalid', 'converted markdown could not be staged for publishing', { detail: 'staging-write' });
    }

    const { skippedAssets, ...manifestSummary } = summary;
    const manifestPath = await writeManifest({
      outDir: publishRoot,
      format,
      target,
      converter: { engine: adapter.name, version: adapter.version, argvTemplate: [] },
      source: { name: path.basename(inputPath), sha256: sourceSha256 },
      assets,
      summary: manifestSummary,
    });
    const manifestSha256 = sha256(await readFile(manifestPath));

    await publishAtomically({
      stagingDir: publishRoot,
      outDir,
      entries: [
        { stagingName: LEGACY_CONVERT_OUTPUT.mediaDir, finalName: LEGACY_CONVERT_OUTPUT.mediaDir, kind: 'dir' },
        { stagingName: 'assets', finalName: 'assets', kind: 'dir' },
        { stagingName: LEGACY_CONVERT_OUTPUT.output, finalName: LEGACY_CONVERT_OUTPUT.output, kind: 'file' },
      ],
    });
    completed = true;
    return {
      outputPath: path.join(outDir, LEGACY_CONVERT_OUTPUT.output),
      mediaDir: path.join(outDir, LEGACY_CONVERT_OUTPUT.mediaDir),
      manifestPath: path.join(outDir, LEGACY_CONVERT_OUTPUT.manifest),
      assets: assets.map(({ name, origin, bytes: size, sha256: hash, refs }) => ({ name, origin, bytes: size, sha256: hash, refs })),
      summary,
      provenance: {
        engine: adapter.name,
        engineVersion: adapter.version,
        format,
        target,
        argvTemplate: [],
        sourceSha256,
        manifestSha256,
      },
    };
  } finally {
    try {
      await rm(stageDir, { recursive: true, force: true });
    } catch {
      if (completed) {
        throw new LegacyConvertError('output-invalid', 'staging directory could not be removed', { detail: 'cleanup' });
      }
    }
    if (!completed && !outDirExisted) {
      await rmdir(outDir).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);

/** Installed version of one dependency (package.json may be hidden by `exports`). */
function libraryVersion(name) {
  try {
    const pkg = require(`${name}/package.json`);
    if (pkg?.version) return pkg.version;
  } catch {
    // Fall through: walk up from the resolved entry point.
  }
  let dir = path.dirname(require.resolve(name));
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === name && pkg.version) return pkg.version;
    } catch {
      // Keep walking to the package root.
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`cannot resolve the installed version of ${name}`);
}

const oneLine = (text) => String(text ?? '').replace(/\s*\n\s*/g, ' ').trim();
const escapeCell = (text) => oneLine(text).replace(/\|/g, '\\|');

/** Render rows of cell text as one markdown table (the first row is the header). */
function markdownTable(rows) {
  const cells = rows
    .map((row) => row.map((cell) => escapeCell(cell)))
    .filter((row) => row.some((cell) => cell !== ''));
  if (cells.length === 0) return [];
  const width = Math.max(...cells.map((row) => row.length));
  const normalized = cells.map((row) => [...row, ...Array(width - row.length).fill('')]);
  const lines = [];
  normalized.forEach((row, index) => {
    lines.push(`| ${row.join(' | ')} |`);
    if (index === 0) lines.push(`| ${row.map(() => '---').join(' | ')} |`);
  });
  return lines;
}

const astRow = (row) => (row.children ?? []).filter((child) => child.type === 'cell').map((cell) => cell.text);

/**
 * Render officeparser content nodes as markdown.
 *
 * Covers the contract's text/headings/lists/tables; images, charts and drawings
 * are dropped because no library asset is merged (ODF Pictures come from the
 * container, not the parser). `headingOffset` demotes headings inside a slide.
 */
function renderNodes(nodes, { headingOffset = 0 } = {}) {
  const out = [];
  const push = (lines) => {
    for (const line of lines) out.push(line);
  };
  for (const node of nodes ?? []) {
    switch (node.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.metadata?.level ?? 1) + headingOffset));
        const text = oneLine(node.text);
        if (text) push([`${'#'.repeat(level)} ${text}`, '']);
        break;
      }
      case 'paragraph': {
        const text = String(node.text ?? '').trim();
        if (text) push([text, '']);
        break;
      }
      case 'list': {
        const text = String(node.text ?? '').trim();
        if (text) {
          const indent = '  '.repeat(Math.max(0, Number(node.metadata?.indentation ?? 0)));
          const marker = node.metadata?.listType === 'ordered' ? '1.' : '-';
          push([`${indent}${marker} ${text}`]);
        }
        break;
      }
      case 'table': {
        const lines = markdownTable((node.children ?? []).filter((child) => child.type === 'row').map(astRow));
        if (lines.length) push([...lines, '']);
        break;
      }
      case 'break':
        push(['']);
        break;
      case 'image':
      case 'chart':
      case 'drawing':
        break;
      default: {
        if (Array.isArray(node.children) && node.children.length > 0) {
          push(renderNodes(node.children, { headingOffset }));
          break;
        }
        const text = String(node.text ?? '').trim();
        if (text) push([text, '']);
      }
    }
  }
  return out;
}

/** Render one ODF/RTF AST as markdown, keeping the sheet/slide grouping. */
function renderOfficeAst(ast, format) {
  const lines = [];
  if (format === 'ods') {
    const sheets = (ast.content ?? []).filter((node) => node.type === 'sheet').map((sheet) => {
      const body = markdownTable((sheet.children ?? []).filter((child) => child.type === 'row').map(astRow));
      for (const line of renderNodes((sheet.children ?? []).filter((child) => child.type !== 'row'))) body.push(line);
      return { name: oneLine(sheet.metadata?.sheetName) || 'Sheet', body };
    });
    if (!sheets.some((sheet) => sheet.body.some((line) => line.trim() !== ''))) return '';
    for (const sheet of sheets) {
      lines.push(`# ${sheet.name}`, '');
      if (sheet.body.length > 0) lines.push(...sheet.body, '');
    }
  } else if (format === 'odp') {
    const slides = (ast.content ?? []).filter((node) => node.type === 'slide').map((slide, index) => {
      const body = renderNodes(slide.children ?? [], { headingOffset: 2 });
      while (body.length > 0 && body[body.length - 1] === '') body.pop();
      return { number: slide.metadata?.slideNumber ?? index + 1, body };
    });
    if (slides.length > 0) {
      if (!slides.some((slide) => slide.body.some((line) => line.trim() !== ''))) return '';
      for (const slide of slides) {
        lines.push(`## Slide ${slide.number}`, '');
        if (slide.body.length > 0) lines.push(...slide.body, '');
      }
    } else {
      lines.push(...renderNodes(ast.content ?? []));
    }
  } else {
    lines.push(...renderNodes(ast.content ?? []));
  }
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text === '' ? '' : `${text}\n`;
}

const documentAdapter = (format) => ({
  name: 'officeparser',
  version: libraryVersion('officeparser'),
  parse: async ({ bytes }) => ({ text: renderOfficeAst(await parseOffice(bytes), format) }),
});

ADAPTERS.set('doc', {
  name: 'word-extractor',
  version: libraryVersion('word-extractor'),
  // word-extractor exposes body text only: no paragraph styles, so no headings.
  parse: async ({ bytes }) => ({ text: (await new WordExtractor().extract(bytes)).getBody() }),
});

ADAPTERS.set('xls', {
  name: 'xlsx',
  version: libraryVersion('xlsx'),
  parse: async ({ bytes }) => {
    // SheetJS happily reads arbitrary text as a one-cell worksheet; a legacy
    // .xls is an OLE2 compound file, so anything else is refused as malformed.
    const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (!OLE2_MAGIC.every((byte, index) => bytes[index] === byte)) throw new Error('not an OLE2 compound file');
    const workbook = XLSX.read(bytes, { type: 'buffer' });
    const sections = workbook.SheetNames.map((name) => {
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: false, defval: '' });
      return { name, rows: rows.filter((row) => row.some((cell) => String(cell).trim() !== '')) };
    });
    const lines = [];
    for (const section of sections) {
      lines.push(`# ${section.name}`, '');
      const table = markdownTable(section.rows.map((row) => row.map(String)));
      if (table.length > 0) lines.push(...table, '');
    }
    return { text: `${lines.join('\n').trim()}\n` };
  },
});

ADAPTERS.set('ppt', {
  name: 'ppt-to-text',
  version: libraryVersion('ppt-to-text'),
  parse: async ({ bytes }) => {
    const presentation = PPT.readBuffer(bytes);
    const slides = PPT.utils.to_text(presentation);
    if (!slides.some((slide) => String(slide).trim() !== '')) return { text: '' };
    const lines = [];
    slides.forEach((slide, index) => {
      lines.push(`## Slide ${index + 1}`, '');
      const text = String(slide).trim();
      if (text) lines.push(text, '');
    });
    return { text: `${lines.join('\n').trim()}\n` };
  },
});

for (const format of ['odt', 'ods', 'odp', 'rtf']) ADAPTERS.set(format, documentAdapter(format));

/** The library behind one legacy format, or null when the format is not legacy. */
export function legacyAdapterInfo(format) {
  const adapter = ADAPTERS.get(format);
  return adapter ? { name: adapter.name, version: adapter.version } : null;
}

// Keep the closed-set relationship explicit: every legacy format is a manifest format.
for (const legacyFormat of LEGACY_FORMATS) {
  if (!FORMATS.includes(legacyFormat)) throw new Error(`legacy format ${legacyFormat} is not in the manifest FORMATS set`);
}
