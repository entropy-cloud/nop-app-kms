// src/core/conversion-workdir.mjs — the canonical conversion workdir contract.
//
// A WI4/WI5 conversion result (out.md + media/ + assets/manifest.yaml) is turned
// into the layout every downstream stage reads:
//
//   conversion/full.md        the primary text (moved from out.md)
//   conversion/full.html      optional, only when the caller supplies an HTML artifact
//   conversion/meta.yaml      converter provenance and the v1 summary
//   media/<name>              assets, already in place; never moved or copied here
//   assets/manifest.yaml      the v1 manifest plus the optional role/role-source
//   outline.yaml              S0's outline schema derived from the markdown headings
//
// Image references in full.md stay workdir-root-relative (`media/<name>`): the
// markdown file lives under conversion/, but a consumer resolves refs against
// the workdir root, so the tests assert `media/<name>` exists and
// `conversion/media/<name>` does not.
//
// Publishing is in-place and ordered (outline -> meta -> full.html -> manifest
// atomic replace -> rename(out.md, conversion/full.md) as the commit point).
// The manifest's original bytes are backed up in memory; a failure before the
// commit restores them and removes every file already published in reverse
// order. The staging directory is always removed.
//
// Error contract: ConversionWorkdirError with a closed code set:
//   destination       a canonical destination already exists
//   source-mismatch   the conversion result does not live in outDir (or is unusable)
//   html-invalid      htmlPath is missing, a symlink, a directory, wrong extension,
//                     over the input ceiling, or inside outDir
//   manifest-invalid  the manifest or the provenance cannot be represented
//   rollback          the publish failed and rollback left residue
//   publish-failed    a publish step failed and rollback completed

import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { dump as dumpYaml, load as parseYaml } from 'js-yaml';

import { OFFICE_ENGINE_DEFAULTS } from '../config.mjs';
import {
  FORMATS,
  OfficeConvertError,
  assertManifestRepresentable,
  defaultRole,
  mediaExtensionOf,
  writeManifest,
} from './office-manifest.mjs';

/** Canonical layout, relative to the workdir root. */
export const CONVERSION_WORKDIR_LAYOUT = Object.freeze({
  conversionDir: 'conversion',
  fullMd: 'conversion/full.md',
  fullHtml: 'conversion/full.html',
  meta: 'conversion/meta.yaml',
  mediaDir: 'media',
  manifest: 'assets/manifest.yaml',
  outline: 'outline.yaml',
  outlineAi: 'outline.ai.yaml',
  outlineAiInvalid: 'outline.ai.yaml.invalid',
});

/**
 * Closed enum of outline provenance values (S0 writes the first two, this
 * module writes `markdown-headings`).
 */
export const OUTLINE_SOURCES = Object.freeze(['pdf-outline', 'ai-reconstruct', 'markdown-headings']);

/** Outline provenance for a markdown-native source. */
export const MARKDOWN_OUTLINE_SOURCE = 'markdown-headings';

/**
 * Outline provenance of the AI structure outline for a flat markdown source.
 * It lives in outline.ai.yaml, never in outline.yaml (which stays
 * heading-canonical), so it is its own enum next to OUTLINE_SOURCES.
 */
export const AI_MARKDOWN_OUTLINE_SOURCE = 'ai-reconstruct-markdown';

/** Closed enum of outline.ai.yaml provenance values. */
export const OUTLINE_AI_SOURCES = Object.freeze([AI_MARKDOWN_OUTLINE_SOURCE]);

/** `page-model: none` distinguishes a page-less outline from a real zero-page PDF. */
export const PAGE_MODEL_NONE = 'none';

/** Top-level fields of conversion/meta.yaml, in write order. */
export const CONVERSION_META_FIELDS = Object.freeze(['format', 'target', 'converter', 'source', 'summary', 'html']);

/** Fields of the v1 manifest summary carried into meta.yaml (skippedAssets is stripped). */
export const CONVERSION_SUMMARY_FIELDS = Object.freeze([
  'sourceMedia', 'engineMedia', 'extracted', 'referenced', 'unreferenced', 'totalRefs',
]);

/** Extensions an htmlPath may have. */
export const HTML_EXTENSIONS = Object.freeze(['.html', '.htm', '.shtml']);

/** Staging directory prefix inside outDir. */
export const CONVERSION_STAGING_PREFIX = '.canonical-tmp-';

/** Publish order; full.html is skipped when no htmlPath was supplied. */
export const CONVERSION_PUBLISH_ORDER = Object.freeze(['outline', 'meta', 'full.html', 'manifest', 'full.md']);

/** Closed error vocabulary. */
export const CONVERSION_WORKDIR_ERROR_CODES = Object.freeze([
  'destination',
  'source-mismatch',
  'html-invalid',
  'manifest-invalid',
  'rollback',
  'publish-failed',
]);

export class ConversionWorkdirError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'ConversionWorkdirError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
  }
}

function fail(code, message, detail) {
  throw new ConversionWorkdirError(code, message, detail === undefined ? {} : { detail });
}

async function pathExists(target) {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    // A path whose parent is a file cannot exist; treat ENOTDIR like ENOENT.
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

async function statOrNull(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/**
 * Every fence-aware ATX heading of a markdown text, in document order.
 *
 * Returns `{level, title, lineStart, contentStart}` with no dedupe and no
 * empty-title filtering (consumers apply their own policy):
 *
 * - `lineStart` is the index of the heading line's first character, including
 *   its 0-3 leading spaces; `contentStart` is the index after the line
 *   terminator (`\n` or `\r\n`; a lone `\r` is not a terminator), or the text
 *   length for a final line without one.
 * - `title` is the raw text between the ATX marker and the line end (untrimmed,
 *   closing sequence kept): `# C#` is `C#`, `# Foo #` is `Foo #`.
 * - Backtick and tilde fences are honored, so a heading-shaped line inside a
 *   fenced block is never a heading.
 */
export function scanMarkdownHeadings(text) {
  const source = String(text ?? '');
  const headings = [];
  let fence = null;
  let lineStart = 0;
  while (lineStart <= source.length) {
    const newline = source.indexOf('\n', lineStart);
    const lineEnd = newline < 0 ? source.length : newline;
    let line = source.slice(lineStart, lineEnd);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    const contentStart = newline < 0 ? source.length : newline + 1;
    const marker = FENCE.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length) fence = null;
    } else if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
    } else {
      const match = ATX_HEADING.exec(line);
      if (match) headings.push({ level: match[1].length, title: match[2] ?? '', lineStart, contentStart });
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  return headings;
}

/**
 * Derive S0's outline schema from markdown headings.
 *
 * ATX headings only (`#` .. `######`), fenced code ignored, empty titles dropped
 * and the first of a duplicate title kept (case-insensitive, like S0's dedupe).
 * Every entry is page-less, so `total-pages` is the number 0, `page-model` is
 * `none` and `unresolved-pages` equals the entry count (S0's null-page rule).
 * `max-depth` is 0 for an empty outline.
 */
export function outlineFromMarkdown(text, { target, source } = {}) {
  const entries = [];
  const seen = new Set();
  for (const heading of scanMarkdownHeadings(text)) {
    const title = heading.title.replace(/\s+#+\s*$/, '').trim();
    if (title === '') continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ title, depth: heading.level, page: null });
  }
  return {
    target,
    source,
    'outline-source': MARKDOWN_OUTLINE_SOURCE,
    'total-pages': 0,
    'page-model': PAGE_MODEL_NONE,
    entries,
    stats: {
      entries: entries.length,
      'max-depth': entries.reduce((max, entry) => Math.max(max, entry.depth), 0),
      'unresolved-pages': entries.length,
    },
  };
}

async function restoreManifest(root, bytes) {
  const manifestPath = path.join(root, CONVERSION_WORKDIR_LAYOUT.manifest);
  const temp = path.join(path.dirname(manifestPath), `.manifest.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, manifestPath);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Undo a failed publish; returns the steps that could not be undone. */
async function rollbackPublish({ root, published, manifestReplaced, manifestBytes }) {
  const problems = [];
  if (manifestReplaced) {
    try {
      await restoreManifest(root, manifestBytes);
    } catch {
      problems.push('manifest-restore');
    }
  }
  for (const relative of [...published].reverse()) {
    if (relative === CONVERSION_WORKDIR_LAYOUT.fullMd) continue;
    try {
      await rm(path.join(root, relative), { force: true });
    } catch {
      problems.push(`remove-${relative}`);
    }
  }
  return problems;
}

function validateProvenance(provenance) {
  if (provenance === null || typeof provenance !== 'object') fail('manifest-invalid', 'conversion provenance is required', 'provenance');
  const { format, target, engine, engineVersion, argvTemplate, sourceSha256 } = provenance;
  if (!FORMATS.includes(format)) fail('manifest-invalid', `provenance format is not a known format: ${String(format)}`, 'provenance-format');
  if (typeof target !== 'string' || target === '') fail('manifest-invalid', 'provenance target is required', 'provenance-target');
  if (typeof engine !== 'string' || engine === '') fail('manifest-invalid', 'provenance engine is required', 'provenance-engine');
  if (typeof engineVersion !== 'string' || engineVersion === '') fail('manifest-invalid', 'provenance engine version is required', 'provenance-version');
  if (!Array.isArray(argvTemplate) || argvTemplate.some((argument) => typeof argument !== 'string' || path.isAbsolute(argument))) {
    fail('manifest-invalid', 'provenance argv template must be a list of relative strings', 'provenance-argv');
  }
  if (typeof sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sourceSha256)) {
    fail('manifest-invalid', 'provenance source sha256 is required', 'provenance-source-sha256');
  }
}

/**
 * Turn one conversion result into the canonical workdir layout, in place.
 *
 * `conversion` is a convertOffice/convertLegacy result: its `outputPath`,
 * `mediaDir` and `manifestPath` must already sit in `outDir`, and its
 * `provenance` carries the format, target and converter identity (no parameter
 * overrides them). `htmlPath` is an optional external HTML artifact; it is
 * validated, copied (never moved) and published as conversion/full.html.
 *
 * Resolves to {fullMdPath, fullHtmlPath|null, metaPath, outlinePath, manifestPath}.
 */
export async function materializeConversion({ conversion, outDir, htmlPath = null } = {}) {
  if (typeof outDir !== 'string' || outDir === '') fail('source-mismatch', 'outDir is required', 'out-dir');
  const root = path.resolve(outDir);
  if (conversion === null || typeof conversion !== 'object') fail('source-mismatch', 'a conversion result is required', 'conversion');

  const { outputPath, mediaDir, manifestPath, provenance } = conversion;
  if (typeof outputPath !== 'string' || outputPath === '' || path.dirname(path.resolve(outputPath)) !== root) {
    fail('source-mismatch', 'conversion output does not live in outDir', 'output');
  }
  const resolvedOutput = path.resolve(outputPath);
  if (typeof mediaDir !== 'string' || path.resolve(mediaDir) !== path.join(root, CONVERSION_WORKDIR_LAYOUT.mediaDir)) {
    fail('source-mismatch', 'conversion media dir is not <outDir>/media', 'media');
  }
  const resolvedMedia = path.resolve(mediaDir);
  if (typeof manifestPath !== 'string' || path.resolve(manifestPath) !== path.join(root, CONVERSION_WORKDIR_LAYOUT.manifest)) {
    fail('source-mismatch', 'conversion manifest is not <outDir>/assets/manifest.yaml', 'manifest');
  }
  const resolvedManifest = path.resolve(manifestPath);

  const outputInfo = await statOrNull(resolvedOutput);
  if (!outputInfo || outputInfo.isSymbolicLink() || !outputInfo.isFile()) {
    fail('source-mismatch', 'conversion output is not a regular file in outDir', 'output');
  }
  const mediaInfo = await statOrNull(resolvedMedia);
  if (!mediaInfo || mediaInfo.isSymbolicLink() || !mediaInfo.isDirectory()) {
    fail('source-mismatch', 'conversion media dir is not a directory in outDir', 'media');
  }

  for (const relative of [
    CONVERSION_WORKDIR_LAYOUT.fullMd,
    CONVERSION_WORKDIR_LAYOUT.fullHtml,
    CONVERSION_WORKDIR_LAYOUT.meta,
    CONVERSION_WORKDIR_LAYOUT.outline,
  ]) {
    if (await pathExists(path.join(root, relative))) {
      fail('destination', `canonical destination already exists: ${relative}`, relative);
    }
  }

  let resolvedHtml = null;
  if (htmlPath !== null && htmlPath !== undefined) {
    if (typeof htmlPath !== 'string' || htmlPath === '') fail('html-invalid', 'htmlPath must be a file path', 'path');
    resolvedHtml = path.resolve(htmlPath);
    if (isInside(root, resolvedHtml)) fail('html-invalid', 'htmlPath must live outside outDir', 'inside-out-dir');
    const info = await statOrNull(resolvedHtml);
    if (!info) fail('html-invalid', 'htmlPath does not exist', 'missing');
    if (info.isSymbolicLink()) fail('html-invalid', 'htmlPath must not be a symlink', 'symlink');
    if (!info.isFile()) fail('html-invalid', 'htmlPath must be a regular file', 'not-a-file');
    if (!HTML_EXTENSIONS.includes(path.extname(resolvedHtml).toLowerCase())) {
      fail('html-invalid', `htmlPath must end in ${HTML_EXTENSIONS.join('/')}`, 'extension');
    }
    if (info.size > OFFICE_ENGINE_DEFAULTS['max-input-bytes']) {
      fail('html-invalid', `htmlPath exceeds ${OFFICE_ENGINE_DEFAULTS['max-input-bytes']} bytes`, 'too-large');
    }
  }

  let manifestBytes;
  try {
    manifestBytes = await readFile(resolvedManifest);
  } catch {
    fail('manifest-invalid', 'asset manifest is not readable', 'manifest-read');
  }
  let manifest;
  try {
    manifest = parseYaml(manifestBytes.toString('utf8'));
  } catch {
    fail('manifest-invalid', 'asset manifest is not valid yaml', 'manifest-yaml');
  }
  try {
    assertManifestRepresentable(manifest);
  } catch (error) {
    fail('manifest-invalid', `asset manifest is not representable: ${error.message}`, error instanceof OfficeConvertError ? error.detail ?? 'asset-set' : 'asset-set');
  }
  validateProvenance(provenance);
  const { format, target, engine, engineVersion, argvTemplate, sourceSha256 } = provenance;
  if (manifest.format !== format) fail('manifest-invalid', 'manifest format disagrees with provenance', 'format');
  if (manifest.target !== target) fail('manifest-invalid', 'manifest target disagrees with provenance', 'target');
  if (manifest.source?.sha256 !== sourceSha256) fail('manifest-invalid', 'manifest source sha256 disagrees with provenance', 'source-sha256');

  let fullMdText;
  try {
    fullMdText = await readFile(resolvedOutput, 'utf8');
  } catch {
    fail('source-mismatch', 'conversion output is not readable', 'output');
  }

  const outline = outlineFromMarkdown(fullMdText, { target, source: manifest.source.name });
  const meta = {
    format,
    target,
    converter: { engine, version: engineVersion, argvTemplate: argvTemplate.slice() },
    source: { name: manifest.source.name, sha256: sourceSha256 },
    summary: Object.fromEntries(CONVERSION_SUMMARY_FIELDS.map((field) => [field, manifest.summary[field]])),
    html: resolvedHtml !== null,
  };

  let stagingDir;
  try {
    stagingDir = await mkdtemp(path.join(root, CONVERSION_STAGING_PREFIX));
  } catch {
    fail('publish-failed', 'cannot create the canonical staging directory', 'staging');
  }

  const conversionDir = path.join(root, CONVERSION_WORKDIR_LAYOUT.conversionDir);
  let createdConversionDir = false;
  let completed = false;
  try {
    try {
      await writeFile(path.join(stagingDir, 'outline.yaml'), dumpYaml(outline, { lineWidth: -1, noRefs: true }), { flag: 'wx' });
      await writeFile(path.join(stagingDir, 'meta.yaml'), dumpYaml(meta, { lineWidth: -1, noRefs: true }), { flag: 'wx' });
      if (resolvedHtml) await copyFile(resolvedHtml, path.join(stagingDir, 'full.html'));
    } catch {
      fail('publish-failed', 'canonical artifacts could not be staged', 'staging-write');
    }

    const canonicalAssets = manifest.assets.map((asset) => ({
      ...asset,
      role: defaultRole(mediaExtensionOf(asset.name)),
      'role-source': 'extension',
    }));
    try {
      await writeManifest({
        outDir: stagingDir,
        format,
        target,
        converter: manifest.converter,
        source: manifest.source,
        assets: canonicalAssets,
        summary: manifest.summary,
      });
    } catch (error) {
      if (error instanceof OfficeConvertError && error.code === 'manifest-invalid') {
        fail('manifest-invalid', `canonical manifest is not representable: ${error.message}`, error.detail ?? 'asset-set');
      }
      fail('publish-failed', 'canonical manifest could not be staged', 'manifest-staging');
    }

    const published = [];
    let manifestReplaced = false;
    let step = 'conversion-dir';
    try {
      if (!(await pathExists(conversionDir))) {
        await mkdir(conversionDir);
        createdConversionDir = true;
      }
      step = 'outline';
      await rename(path.join(stagingDir, 'outline.yaml'), path.join(root, CONVERSION_WORKDIR_LAYOUT.outline));
      published.push(CONVERSION_WORKDIR_LAYOUT.outline);
      step = 'meta';
      await rename(path.join(stagingDir, 'meta.yaml'), path.join(conversionDir, 'meta.yaml'));
      published.push(CONVERSION_WORKDIR_LAYOUT.meta);
      if (resolvedHtml) {
        step = 'full.html';
        await rename(path.join(stagingDir, 'full.html'), path.join(conversionDir, 'full.html'));
        published.push(CONVERSION_WORKDIR_LAYOUT.fullHtml);
      }
      step = 'manifest';
      await rename(path.join(stagingDir, 'assets', 'manifest.yaml'), resolvedManifest);
      manifestReplaced = true;
      // Commit point: after this rename the conversion is canonical.
      step = 'full.md';
      await rename(resolvedOutput, path.join(conversionDir, 'full.md'));
      completed = true;
    } catch {
      const problems = await rollbackPublish({ root, published, manifestReplaced, manifestBytes });
      if (problems.length > 0) fail('rollback', 'canonical publish failed and rollback left residue', problems.join(','));
      fail('publish-failed', `canonical publish failed at ${step}`, step);
    }

    return {
      fullMdPath: path.join(conversionDir, 'full.md'),
      fullHtmlPath: resolvedHtml ? path.join(conversionDir, 'full.html') : null,
      metaPath: path.join(conversionDir, 'meta.yaml'),
      outlinePath: path.join(root, CONVERSION_WORKDIR_LAYOUT.outline),
      manifestPath: resolvedManifest,
    };
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    if (!completed && createdConversionDir) await rmdir(conversionDir).catch(() => {});
  }
}
