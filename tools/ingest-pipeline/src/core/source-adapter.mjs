// src/core/source-adapter.mjs — format-neutral source dispatch for the ingest pipeline.
//
// One entry decides what an input document is and prepares the workdir for it:
//
//   pdf                         no-op: the existing S0-S2 MinerU path runs unchanged
//   docx / pptx / xlsx          convertOffice (OOXML engine)
//   doc / xls / ppt / odt /
//   ods / odp / rtf            convertLegacy (in-process JS parsers)
//   md                          identity text: the input bytes are the primary text
//   html                        refused unsupported-format (no vetted converter)
//
// A non-PDF conversion writes the canonical workdir (conversion/full.md,
// conversion/meta.yaml, outline.yaml, assets/manifest.yaml) through
// materializeConversion and then pins the stage plan: only S0 done (the outline
// comes from the converted headings and the canonical artifacts are in place).
// Before the stage plan is written, a flat prose source reconstructs its
// structure into outline.ai.yaml (structure-reconstruct.mjs); a crash during that
// model call therefore leaves S0 pending, and the next run re-validates the
// canonical artifacts instead of refusing them as an existing workdir.
// S1 and S2 stay for the orchestrator: S1 classifies samples of the converted
// markdown and S2 is a no-op that records done, so a classification halt follows
// the normal node-runner path (S1 running, exit 2, --resume legal) instead of a
// pre-written illegal state. The effective `--until` for such a source is capped
// at S6 by the CLI (S3 splits natively, S4 is asset-backed, S5 reads the markdown
// and S6 gates acceptance); S7 extraction stays pending.
//
// Resumability is state-driven: when state.yaml carries `source-format` and
// S0-structure-source is done the canonical artifacts are re-validated instead
// of reconverted (a resume after an S1 halt, or after --until S0/S1); otherwise
// an existing canonical workdir is refused. A workdir is never silently
// overwritten.
//
// Error contract: SourceAdapterError with its own closed vocabulary
// (unsupported-format, output-invalid) or the converter's own error code.

import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { dump as dumpYaml, load as parseYaml } from 'js-yaml';

import { markDone, markSkipped, readState, writeState } from './state.mjs';
import { CONVERSION_WORKDIR_LAYOUT, outlineFromMarkdown } from './conversion-workdir.mjs';
import { scanImageRefs } from './office-manifest.mjs';

/** First bytes of a PDF; the sniff that keeps `--input report` working. */
export const PDF_MAGIC = '%PDF-';

/** Every extension the pipeline recognizes as a source (including a refused html). */
export const SOURCE_FORMATS = Object.freeze([
  'pdf', 'docx', 'pptx', 'xlsx', 'doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'md', 'html',
]);

/**
 * The one dispatch table: format -> dispatch kind.
 * `pdf` is an explicit no-op entry, `refuse` marks a recognized-but-unsupported source.
 */
export const DISPATCH = Object.freeze({
  pdf: 'pdf',
  docx: 'office',
  pptx: 'office',
  xlsx: 'office',
  doc: 'legacy',
  xls: 'legacy',
  ppt: 'legacy',
  odt: 'legacy',
  ods: 'legacy',
  odp: 'legacy',
  rtf: 'legacy',
  md: 'identity',
  html: 'refuse',
});

/**
 * Stages a non-PDF source occupies before the orchestrator runs.
 * Only S0 is done: the converted headings produced outline.yaml and every
 * canonical artifact is written. S1 (markdown samples) and S2 (no-op) run in
 * the orchestrator like any other stage.
 */
export const SOURCE_STAGE_PLAN = Object.freeze({
  'S0-structure-source': Object.freeze({ status: 'done' }),
});

/**
 * The split family of every markdown-native source format: the single owner of
 * "which split policy applies to this format". `pdf` and the refused `html` have
 * no family.
 */
export const FORMAT_FAMILY = Object.freeze({
  xlsx: 'spreadsheet',
  xls: 'spreadsheet',
  ods: 'spreadsheet',
  pptx: 'presentation',
  odp: 'presentation',
  ppt: 'presentation',
  docx: 'prose',
  doc: 'prose',
  odt: 'prose',
  rtf: 'prose',
  md: 'prose',
});

/** The stage a non-PDF run stops after: S6 gates acceptance; S7 extraction stays pending. */
export const SOURCE_UNTIL_CAP = 'S6-acceptance';

/**
 * True when a workdir's `source-format` names a converted non-PDF source.
 * An absent value (or the explicit `pdf`) is the PDF path; the stages branch on
 * this helper instead of repeating the comparison.
 */
export function isNonPdfFormat(format) {
  return format !== undefined && format !== null && format !== '' && format !== 'pdf';
}

/** The summary of a conversion that extracted nothing (the md identity). */
export const ZERO_SUMMARY = Object.freeze({
  sourceMedia: 0,
  engineMedia: 0,
  extracted: 0,
  referenced: 0,
  unreferenced: 0,
  totalRefs: 0,
});

/** Converter identity recorded for the md identity path. */
export const IDENTITY_CONVERTER = Object.freeze({ engine: 'identity', version: '1', argvTemplate: [] });

/** Closed vocabulary owned by this adapter (converter codes pass through unchanged). */
export const SOURCE_ADAPTER_ERROR_CODES = Object.freeze(['unsupported-format', 'output-invalid']);

export class SourceAdapterError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SourceAdapterError';
    this.code = code;
    if (typeof extra === 'string') {
      this.detail = extra;
    } else {
      if (extra.detail !== undefined) this.detail = extra.detail;
      if (extra.cause !== undefined) this.cause = extra.cause;
    }
  }
}

/** Canonical artifacts a prepared non-PDF workdir must have (full.html stays optional). */
export const CANONICAL_SOURCE_FILES = Object.freeze([
  CONVERSION_WORKDIR_LAYOUT.fullMd,
  CONVERSION_WORKDIR_LAYOUT.meta,
  CONVERSION_WORKDIR_LAYOUT.outline,
  CONVERSION_WORKDIR_LAYOUT.manifest,
]);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function statOrNull(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

async function pathExists(target) {
  return (await statOrNull(target)) !== null;
}

async function readHead(file, length) {
  let handle;
  try {
    handle = await open(file, 'r');
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead).toString('latin1');
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The lowercase extension without the dot ('' when the path has none). */
export function sourceFormatOf(inputPath) {
  return path.extname(String(inputPath ?? '')).slice(1).toLowerCase();
}

/**
 * Resolve the source format of one input path.
 *
 * A recognized extension wins. An empty or unknown extension sniffs the first
 * bytes for `%PDF-` and resolves to `pdf` when it matches (the existing
 * `--input report` behavior); otherwise it resolves to null (unsupported).
 */
export async function resolveSourceFormat(inputPath) {
  const extension = sourceFormatOf(inputPath);
  if (SOURCE_FORMATS.includes(extension)) return extension;
  return (await readHead(inputPath, PDF_MAGIC.length)) === PDF_MAGIC ? 'pdf' : null;
}

/**
 * Workdir stem for one input path: a recognized extension (case-insensitive,
 * including a refused .html) is stripped; an unrecognized one keeps the full
 * basename so the refusal still names the real input.
 */
export function sourceStem(inputPath) {
  const base = path.basename(String(inputPath ?? ''));
  const extension = sourceFormatOf(inputPath);
  if (extension === '' || !SOURCE_FORMATS.includes(extension)) return base;
  return base.slice(0, base.length - extension.length - 1);
}

async function canonicalArtifactsPresent(outDir) {
  const present = [];
  for (const relative of CANONICAL_SOURCE_FILES) {
    if (await pathExists(path.join(outDir, relative))) present.push(relative);
  }
  return present;
}

function resumeMismatch(message) {
  throw new SourceAdapterError('output-invalid', `resume validation failed: ${message}`, 'resume-mismatch');
}

/**
 * Re-validate a workdir whose state says S2-convert is done.
 *
 * Checks every canonical file, the outline against the markdown headings, each
 * manifest asset against media/<name>, the source hash against the input and the
 * meta summary against the manifest summary. Any mismatch is output-invalid
 * detail resume-mismatch and nothing is reconverted.
 */
export async function validateCanonicalSource({ input, outDir }) {
  const root = path.resolve(outDir);
  const missing = [];
  for (const relative of CANONICAL_SOURCE_FILES) {
    const info = await statOrNull(path.join(root, relative));
    if (!info || info.isSymbolicLink() || !info.isFile()) missing.push(relative);
  }
  if (missing.length > 0) resumeMismatch(`missing canonical file(s): ${missing.join(', ')}`);

  let fullText;
  let meta;
  let outline;
  let manifest;
  try {
    fullText = await readFile(path.join(root, CONVERSION_WORKDIR_LAYOUT.fullMd), 'utf8');
    meta = parseYaml(await readFile(path.join(root, CONVERSION_WORKDIR_LAYOUT.meta), 'utf8'));
    outline = parseYaml(await readFile(path.join(root, CONVERSION_WORKDIR_LAYOUT.outline), 'utf8'));
    manifest = parseYaml(await readFile(path.join(root, CONVERSION_WORKDIR_LAYOUT.manifest), 'utf8'));
  } catch (error) {
    resumeMismatch(`canonical artifacts are not readable: ${error?.message ?? error}`);
  }
  if (meta === null || typeof meta !== 'object') resumeMismatch('conversion/meta.yaml is not an object');
  if (manifest === null || typeof manifest !== 'object') resumeMismatch('assets/manifest.yaml is not an object');
  if (!Array.isArray(manifest.assets)) resumeMismatch('assets/manifest.yaml has no asset list');

  const expectedOutline = outlineFromMarkdown(fullText, { target: meta.target, source: meta.source?.name });
  if (!isDeepStrictEqual(outline, expectedOutline)) resumeMismatch('outline.yaml does not match the markdown headings');

  let inputBytes;
  try {
    inputBytes = await readFile(input);
  } catch {
    resumeMismatch('the input is not readable');
  }
  if (meta.source?.sha256 !== sha256(inputBytes)) resumeMismatch('meta.source.sha256 does not match the input');

  if (!isDeepStrictEqual(meta.summary, manifest.summary)) resumeMismatch('meta.summary does not match the manifest summary');

  for (const asset of manifest.assets) {
    const file = path.join(root, CONVERSION_WORKDIR_LAYOUT.mediaDir, String(asset?.name));
    const info = await statOrNull(file);
    if (!info || info.isSymbolicLink() || !info.isFile()) resumeMismatch(`media asset is missing: ${asset?.name}`);
    const bytes = await readFile(file);
    if (bytes.length !== asset.bytes) resumeMismatch(`media asset size mismatch: ${asset.name}`);
    if (sha256(bytes) !== asset.sha256) resumeMismatch(`media asset sha256 mismatch: ${asset.name}`);
  }
}

async function markSourceStages(outDir, format) {
  const state = await readState(outDir);
  state['source-format'] = format;
  for (const [stage, entry] of Object.entries(SOURCE_STAGE_PLAN)) {
    if (entry.status === 'done') markDone(state, stage);
    else if (entry.status === 'skipped') markSkipped(state, stage, entry.reason);
  }
  await writeState(outDir, state);
}

async function writeIdentitySource({ input, outDir }) {
  let bytes;
  try {
    bytes = await readFile(input);
  } catch {
    throw new SourceAdapterError('input-invalid', `input is not readable: ${path.basename(input)}`, 'unreadable');
  }
  const text = bytes.toString('utf8');
  const { refs, unsupported } = scanImageRefs(text);
  if (refs.size > 0 || unsupported.length > 0) {
    const forms = [...refs.keys(), ...unsupported];
    throw new SourceAdapterError(
      'asset-missing',
      `md identity cannot resolve image reference(s): ${forms.join(', ')}`,
      'image-refs',
    );
  }
  const source = { name: path.basename(input), sha256: sha256(bytes) };
  const summary = { ...ZERO_SUMMARY };
  const converter = { ...IDENTITY_CONVERTER, argvTemplate: [] };

  await mkdir(path.join(outDir, CONVERSION_WORKDIR_LAYOUT.conversionDir), { recursive: true });
  await mkdir(path.dirname(path.join(outDir, CONVERSION_WORKDIR_LAYOUT.manifest)), { recursive: true });
  await writeFile(path.join(outDir, CONVERSION_WORKDIR_LAYOUT.fullMd), bytes);
  await writeFile(
    path.join(outDir, CONVERSION_WORKDIR_LAYOUT.outline),
    dumpYaml(outlineFromMarkdown(text, { target: 'md', source: source.name }), { lineWidth: -1, noRefs: true }),
    'utf8',
  );
  await writeFile(
    path.join(outDir, CONVERSION_WORKDIR_LAYOUT.meta),
    dumpYaml({ format: 'md', target: 'md', converter, source, summary, html: false }, { lineWidth: -1, noRefs: true }),
    'utf8',
  );
  await writeFile(
    path.join(outDir, CONVERSION_WORKDIR_LAYOUT.manifest),
    dumpYaml({ version: 1, format: 'md', target: 'md', converter, source, assets: [], summary }, { lineWidth: -1, noRefs: true }),
    'utf8',
  );
}

/** The real OOXML converter: the engine is built from the resolved config at call time. */
async function defaultConvertOffice(ctx, options) {
  const [{ createOfficeEngine }, { convertOffice }] = await Promise.all([
    import('./office-engine.mjs'),
    import('./office-convert.mjs'),
  ]);
  const engine = createOfficeEngine({
    config: ctx.config?.engines?.office ?? {},
    log: ctx.log ?? (() => {}),
  });
  return convertOffice({ engine, ...options });
}

async function defaultConvertLegacy(options) {
  const { convertLegacy } = await import('./legacy-convert.mjs');
  return convertLegacy(options);
}

async function defaultMaterializeConversion(options) {
  const { materializeConversion } = await import('./conversion-workdir.mjs');
  return materializeConversion(options);
}

function resolveConverters(ctx, converters) {
  return {
    convertOffice: converters.convertOffice ?? ((options) => defaultConvertOffice(ctx, options)),
    convertLegacy: converters.convertLegacy ?? defaultConvertLegacy,
    materializeConversion: converters.materializeConversion ?? defaultMaterializeConversion,
  };
}

async function convertSource(ctx, { input, format, converters }) {
  const outDir = ctx.outDir;
  const kind = DISPATCH[format];
  const resolved = resolveConverters(ctx, converters);
  const options = { inputPath: input, format, target: 'md', outDir };

  let conversion;
  try {
    conversion = kind === 'office'
      ? await resolved.convertOffice(options)
      : await resolved.convertLegacy(options);
  } catch (error) {
    if (error instanceof SourceAdapterError) throw error;
    const code = error?.code ?? 'output-invalid';
    ctx.log?.(`source: ${format} conversion failed (${code}): ${error?.message ?? error}`);
    throw new SourceAdapterError(code, `${format} conversion failed: ${error?.message ?? error}`, { detail: error?.detail, cause: error });
  }

  try {
    await resolved.materializeConversion({ conversion, outDir });
  } catch (error) {
    // The converter staging (out.md, media/, manifest) stays in place for a retry;
    // no canonical file is published and the stage plan is not written.
    ctx.log?.(`source: ${format} materialize failed (${error?.code ?? 'unknown'}): ${error?.message ?? error} — staging kept for retry`);
    throw new SourceAdapterError('output-invalid', `canonical materialization failed: ${error?.message ?? error}`, { detail: error?.code ?? 'materialize', cause: error });
  }
  ctx.log?.(`source: ${format} converted and canonicalized (MinerU not called)`);
}

// The reconstruction module imports FORMAT_FAMILY from this file, so it is loaded
// lazily here: the adapter stays the single dispatch point without a load cycle.
async function reconstructStructure({ ctx, format, until }) {
  const { prepareAiOutline } = await import('./structure-reconstruct.mjs');
  return prepareAiOutline({ ctx, format, until });
}

/**
 * Prepare one source document for the orchestrator.
 *
 * Resolves to `{ format, pdf, converted, validated }`. A pdf input is an
 * explicit no-op (nothing is written). A non-PDF input either validates an
 * already-completed workdir, converts (canonical artifacts + stage plan), or
 * writes the md identity. `converters` injects `convertOffice`, `convertLegacy`
 * and `materializeConversion` for tests.
 *
 * `until` is the effective stop stage (null = a default run). It is an option,
 * not a ctx field: structure reconstruction only runs when the run reaches S1,
 * so `--until S0` makes no model call while a later `--resume --until S3` still
 * reconstructs.
 */
export async function prepareSource(ctx, { converters = {}, until = null } = {}) {
  const input = path.resolve(String(ctx.input));
  const format = await resolveSourceFormat(input);
  if (format === null) {
    throw new SourceAdapterError('unsupported-format', `unsupported source format: ${path.basename(input)}`, 'extension');
  }
  if (format === 'pdf') {
    ctx.log?.('source: pdf — existing S0-S2 MinerU path (no adapter)');
    return { format, pdf: true, converted: false, validated: false };
  }
  if (DISPATCH[format] === 'refuse') {
    throw new SourceAdapterError('unsupported-format', `no converter for ${format} sources (html refuses in this plan)`, format);
  }

  const state = await readState(ctx.outDir);
  if (!state) {
    throw new SourceAdapterError('output-invalid', `no state.yaml in ${path.resolve(ctx.outDir)}`, 'state-missing');
  }

  // State is the authority, not --resume: a prepared workdir (source-format
  // pinned, S0 done) means "validate"; anything else means "convert (but never
  // overwrite an existing canonical workdir)". S1/S2 may still be pending or
  // running here (a halt, or an --until S0/S1 run): validation is exactly what
  // makes the resume legal.
  const prepared = state['source-format'] !== undefined
    && state['source-format'] !== null
    && state.stages['S0-structure-source']?.status === 'done';
  if (prepared) {
    await validateCanonicalSource({ input, outDir: ctx.outDir });
    // The resume path reconstructs too: a --until S0 run skipped it, a later
    // --resume --until S3 must not. An invalid outline.ai.yaml is quarantined here
    // so S1 always reads a valid file or none.
    await reconstructStructure({ ctx, format, until });
    ctx.log?.(`source: ${format} already prepared (S0 done) — canonical artifacts re-validated (MinerU not called)`);
    return { format, pdf: false, converted: false, validated: true };
  }

  const existing = await canonicalArtifactsPresent(ctx.outDir);
  if (existing.length > 0) {
    if (existing.length < CANONICAL_SOURCE_FILES.length) {
      throw new SourceAdapterError(
        'output-invalid',
        `workdir already has canonical artifacts: ${existing.join(', ')}`,
        'existing-workdir',
      );
    }
    // Crash-window recovery: the source was materialized but the stage plan was
    // never written (for example the process died during the S0 reconstruction
    // model call). Re-validating is what proves the artifacts belong to this
    // input; the existing-workdir refusal applies only to a partial workdir.
    await validateCanonicalSource({ input, outDir: ctx.outDir });
    ctx.log?.('source: canonical artifacts present with S0 pending — re-validated (crash-window recovery)');
  }

  if (existing.length === 0) {
    if (DISPATCH[format] === 'identity') {
      await writeIdentitySource({ input, outDir: ctx.outDir });
      ctx.log?.('source: md identity written (MinerU not called)');
    } else {
      await convertSource(ctx, { input, format, converters });
    }
  }

  // Before the stage plan: a crash during the reconstruction model call leaves
  // S0 pending (never a done stage with a missing artifact), which is exactly the
  // crash-window recovery above.
  await reconstructStructure({ ctx, format, until });
  await markSourceStages(ctx.outDir, format);
  return { format, pdf: false, converted: existing.length === 0, validated: false };
}
