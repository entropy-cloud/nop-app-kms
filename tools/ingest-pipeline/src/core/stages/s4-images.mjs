// src/core/stages/s4-images.mjs — S4: image pipeline (registry -> crops -> triage
// -> textify/remove), closing MinerU's dangling locator references.
//
// Flow per design §7: MinerU locator refs from S2 are exported as real crops
// (`mineru read <locator> --format image`), triaged by image-triage.mjs (closed
// class set, layered disposition, confidence floor, deterministic fallbacks) and
// dispositioned: table/form are textified as HTML and flow/diagram are
// synthesized as Mermaid through mermaid.mjs (validated by parsing, one repair
// retry, a recorded reason on failure) with the source image kept as a link beside
// the conversion body; photo stays as an
// image link; logo/decorative refs are removed from markdown (asset retained
// for traceability); an untrusted answer is reviewed instead of applied. All
// references are rewritten to workdir-root-relative asset paths, eliminating
// dangling `doc:` image refs. The aggregate workitem is
// `workitems/S4-image-review.yaml`.
// Markdown image references use the doc-workdir-root-relative form
// (`images/assets/img-NNN.png`) — the same path recorded in the sidecar contract.

import { mkdir, writeFile, readFile, access, readdir, appendFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadPrompt, renderSegments } from '../prompts.mjs';
import { readNames } from '../naming.mjs';
import { writeYamlFile, readYamlFile, imageDispositionConfig } from '../../config.mjs';
import { isNonPdfFormat } from '../source-adapter.mjs';
import { outlineFromMarkdown } from '../conversion-workdir.mjs';
import { atomicWriteText } from './s2-convert.mjs';
import {
  dispositionOf,
  emptyRegistry,
  mergeRegistry,
  normalizeRegistry,
  refreshRefs,
  registryFromManifest,
  resolveRef,
  validateRegistry,
} from '../asset-registry.mjs';
import { TRIAGE_WORKITEM_ID, confidenceFloor, triageRegistry, triageWorkitem, workitemEntry } from '../image-triage.mjs';
import { MERMAID_REVIEW_REASONS, synthesizeMermaid } from '../mermaid.mjs';

const pexecFile = promisify(execFile);

const IMG_REF_RE = /!\[([^\]]*)\]\((doc:[^)]+)\)/g;

/**
 * Fixed extension -> MIME map for the non-PDF asset registry. A converter never
 * invents a type: an unknown extension is `application/octet-stream`.
 */
export const MIME_BY_EXTENSION = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  emf: 'image/emf',
  wmf: 'image/wmf',
});

export function mimeTypeOf(name) {
  return MIME_BY_EXTENSION[path.extname(String(name)).slice(1).toLowerCase()] || 'application/octet-stream';
}

// Mimes the multimodal vision provider cannot take: the asset is kept untouched
// (never textified) and recorded as unsupported. Applies to every source kind so
// the emf/wmf fallback rule stays a unit-tested contract, not a live path.
const VISION_UNSUPPORTED_MIMES = new Set(['image/emf', 'image/wmf']);

/**
 * Class -> converted artifact mapping. A class with no entry writes no file even
 * when a config override converts it.
 */
const CONVERTED_ARTIFACTS = Object.freeze({
  flow: Object.freeze({ ext: 'mmd', kind: 'mermaid' }),
  table: Object.freeze({ ext: 'html', kind: 'html-table' }),
  form: Object.freeze({ ext: 'html', kind: 'html-table' }),
  diagram: Object.freeze({ ext: 'mmd', kind: 'mermaid' }),
});

export function convertedArtifactFor(className) {
  return CONVERTED_ARTIFACTS[className] ?? null;
}

/** Classes synthesized as Mermaid (validated) instead of textified verbatim. */
export const MERMAID_CLASSES = Object.freeze(['flow', 'diagram']);

/**
 * One-time migration rule: only a settled diagram whose conversion is the legacy
 * plain-text artifact is re-launched. `converted === null` is the new failure
 * state and stays settled, so a failed diagram is never retried forever.
 */
export function needsMermaidMigration(entry) {
  return entry?.classification === 'diagram' && entry?.converted?.kind === 'text';
}

const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');

async function exportCrop(cli, locator, outFile, timeoutMs) {
  await mkdir(path.dirname(outFile), { recursive: true });
  try {
    await pexecFile(cli, ['read', locator.replace(/^mineru-locator::/, ''), '--format', 'image', '--output', outFile],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    await access(outFile);
    return true;
  } catch {
    return false;
  }
}

function surroundingContext(md, idx, span = 300) {
  const start = Math.max(0, idx - span);
  const end = Math.min(md.length, idx + span);
  return md.slice(start, end).replace(/\s+/g, ' ').trim();
}

// Replace every `![alt](locator)` occurrence. Empty replacement drops lines that only
// held the ref (other lines keep their content); non-empty replacement is inlined.
function replaceRef(md, locator, replacement) {
  const esc = locator.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const refRe = new RegExp(`!\\[[^\\]]*\\]\\(${esc}\\)`, 'g');
  return md.split('\n').map((line) => {
    refRe.lastIndex = 0;
    if (!refRe.test(line)) return line;
    refRe.lastIndex = 0;
    const replaced = line.replace(refRe, replacement);
    if (replacement === '' && replaced.trim() === '') return null;
    return replaced;
  }).filter((l) => l !== null).join('\n');
}

// Replace every `![alt](ref)` (an optional title is tolerated). Empty replacement
// drops lines that only held the ref; non-empty replacement is inlined.
function replaceAssetRef(md, ref, replacement) {
  const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const refRe = new RegExp(`!\\[[^\\]]*\\]\\(${esc}(?:\\s+"[^"]*")?\\)`, 'g');
  return md.split('\n').map((line) => {
    refRe.lastIndex = 0;
    if (!refRe.test(line)) return line;
    refRe.lastIndex = 0;
    const replaced = line.replace(refRe, replacement);
    if (replacement === '' && replaced.trim() === '') return null;
    return replaced;
  }).filter((l) => l !== null).join('\n');
}

async function readRegistryIfPresent(regPath) {
  if (!existsSync(regPath)) return null;
  return readYamlFile(regPath);
}

/**
 * The asset ref a settled entry persisted: its details source link, its
 * workdir-relative file, or the deterministic crop name as the last resort.
 */
export function persistedAssetRef(entry) {
  if (typeof entry?.['asset-ref'] === 'string' && entry['asset-ref'] !== '') return entry['asset-ref'];
  if (typeof entry?.file === 'string' && entry.file.startsWith('images/')) return entry.file;
  if (Number.isInteger(entry?.seq)) return `images/assets/img-${String(entry.seq).padStart(3, '0')}.png`;
  return null;
}

/**
 * Rewrite a legacy converted entry that has no `doc:` locator left in the
 * markdown. The legacy conversion left `<body>\n\n<details>...![](<ref>)...</details>`,
 * where `<body>` is exactly the old artifact's content: when it still exists the
 * whole block is replaced, otherwise the persisted source ref is the anchor.
 */
async function rewriteLegacyConverted(ctx, md, entry, replacement, legacyTarget) {
  const ref = persistedAssetRef(entry);
  if (ref === null) return md;
  if (legacyTarget) {
    try {
      const body = (await readFile(path.join(ctx.outDir, legacyTarget), 'utf8')).trim();
      const block = `${body}\n\n<details><summary>source image</summary>\n\n![](${ref})\n\n</details>`;
      if (body !== '' && md.includes(block)) return md.replace(block, () => replacement);
    } catch {
      // The legacy artifact may already be gone; fall back to the ref anchor.
    }
  }
  return replaceAssetRef(md, ref, replacement);
}

/**
 * A triaged entry is settled once it has a classification, a non-pending
 * verification and no unfinished conversion. A converted-but-unwritten entry is
 * retried on resume instead of being skipped.
 */
function isSettled(entry) {
  if (!entry?.classification) return false;
  if (!entry.verification?.status || entry.verification.status === 'pending') return false;
  if (entry.action === 'converted' && !entry.converted) return false;
  return true;
}

/**
 * Re-count refs against the final markdown, rebuild the S4 disposition block and
 * refresh the registry-owned base counters through validateRegistry. Problems
 * are logged, never thrown: the counters are the recorded evidence.
 */
async function settleStats(ctx, registry, md) {
  refreshRefs(registry, md);
  registry.stats = { ...registry.stats, disposition: dispositionOf(registry) };
  const { stats, problems } = await validateRegistry(registry, { workdir: ctx.outDir, fullMd: md });
  registry.stats = stats;
  for (const item of problems) ctx.log(`s4: registry problem ${item.code}: ${item.message}`);
  return problems;
}

/** One aggregate review workitem, or nothing when no entry needs review. */
async function writeReviewWorkitem(ctx, entries) {
  const workitem = triageWorkitem(entries);
  if (!workitem) return null;
  return ctx.workitem(TRIAGE_WORKITEM_ID, workitem);
}

/**
 * Per-run reconciliation of `images/converted/`: the expected file set comes from
 * the current `converted.target` values, every other `<assetId>.*` is stale.
 */
async function reconcileConverted(ctx, registry) {
  const dir = path.join(ctx.outDir, 'images', 'converted');
  const expected = new Set();
  for (const entry of registry.images ?? []) {
    if (entry.converted?.target) expected.add(path.basename(entry.converted.target));
  }
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (expected.has(name)) continue;
    if (!/^asset-(?:loc-)?[0-9a-f]{64}\./.test(name)) continue;
    await rm(path.join(dir, name), { force: true, recursive: true });
    ctx.log(`s4: removed stale converted artifact ${name}`);
  }
}

/**
 * Textify one triaged entry, write its artifact and return the markdown
 * replacement. A failing textification call downgrades the entry to kept with a
 * pipeline review item; a failing artifact write aborts the run (the journal
 * keeps the prior entries replayable) rather than leaving a dangling converted.
 */
async function textifyEntry(ctx, { entry, ref, context, image, convertPrompt }) {
  let body;
  try {
    const rendered = renderSegments(convertPrompt, {
      image_kind: entry.classification,
      image_ref: `![](${ref})`,
      image_context: context,
    });
    const completion = await ctx.complete('vision', rendered, { images: [image] });
    body = String(completion.text).trim();
  } catch (e) {
    ctx.log(`textify failed for ${entry.assetId}: ${e.message}`);
    entry.action = 'kept';
    entry.converted = null;
    entry.verification = {
      ...entry.verification,
      status: 'kept',
      notes: `textify failed: ${String(e.message).slice(0, 120)}`,
    };
    return {
      replacement: `![](${ref})`,
      item: workitemEntry({ assetId: entry.assetId, file: ref, reason: 'textify-failed', kind: 'pipeline' }),
    };
  }
  const artifact = convertedArtifactFor(entry.classification);
  let target = null;
  if (artifact) {
    target = `images/converted/${entry.assetId}.${artifact.ext}`;
    await mkdir(path.join(ctx.outDir, 'images', 'converted'), { recursive: true });
    await writeFile(path.join(ctx.outDir, target), body, 'utf8');
  }
  entry.converted = { kind: artifact?.kind ?? 'text', target };
  entry.verification = { ...entry.verification, status: 'textified' };
  return {
    replacement: `${body}\n\n<details><summary>source image</summary>\n\n![](${ref})\n\n</details>`,
    item: null,
  };
}

/**
 * Mermaid synthesis for one triaged flow/diagram entry: validated code is the only
 * thing written to `.mmd`; any failure keeps the entry with `converted: null`, the
 * source ref retained, a bounded reason note and one pipeline review item.
 */
async function mermaidEntry(ctx, { entry, ref, context, image, prompts }) {
  const outcome = await synthesizeMermaid({
    context: {
      assetId: entry.assetId,
      file: entry.file,
      format: entry.format,
      assetKind: entry.classification,
      text: context,
    },
    vision: { complete: (call) => ctx.complete('vision', call, { images: [image] }) },
    prompts,
    config: { maxAttempts: 2, diagramTypeHint: entry.classification === 'flow' ? 'flowchart' : null },
  });
  if (!outcome.ok) {
    entry.action = 'kept';
    entry.converted = null;
    entry.verification = {
      ...entry.verification,
      status: 'kept',
      notes: mermaidFailureNote(outcome).slice(0, 200),
    };
    ctx.log(`s4: ${path.basename(ref)}: Mermaid synthesis failed (${outcome.reason}) - kept, no artifact`);
    return {
      replacement: `![](${ref})`,
      item: workitemEntry({
        assetId: entry.assetId,
        file: ref,
        reason: MERMAID_REVIEW_REASONS[outcome.reason],
        kind: 'pipeline',
      }),
    };
  }
  const target = `images/converted/${entry.assetId}.mmd`;
  await mkdir(path.join(ctx.outDir, 'images', 'converted'), { recursive: true });
  await writeFile(path.join(ctx.outDir, target), outcome.code, 'utf8');
  entry.converted = { kind: 'mermaid', target };
  entry.verification = { ...entry.verification, status: 'textified' };
  return {
    replacement: `${outcome.code}\n\n<details><summary>source image</summary>\n\n![](${ref})\n\n</details>`,
    item: null,
  };
}

/** Bounded verification note for a failed synthesis; never the provider's message. */
function mermaidFailureNote(outcome) {
  switch (outcome.reason) {
    case 'provider-error':
      return 'provider-error: provider call failed';
    case 'unsupported-type':
      return `unsupported-type: ${outcome.type ?? 'unknown'}`;
    case 'empty-output':
      return 'empty-output: empty answer';
    default: {
      const first = outcome.errors?.[0];
      return first
        ? `mermaid-invalid: line ${first.line}: ${first.message}`
        : 'mermaid-invalid: parser rejected the diagram';
    }
  }
}

/**
 * S4 for a converted non-PDF source: the assets are already extracted by the
 * converter (assets/manifest.yaml + media/), so there is no MinerU crop export.
 * Launched assets are triaged once, table/form/flow/diagram are textified,
 * photos stay, logo/decorative refs are removed and every ref is rewritten to
 * the workdir-root-relative `media/<name>`. The chapters are then re-split from
 * the final markdown and outline.yaml is regenerated so a later resume validates
 * like with like. An empty asset list writes the empty registry and skips the
 * stage with an explicit reason (S5 still runs).
 */
async function runFromManifest(ctx) {
  const regPath = path.join(ctx.outDir, 'images', 'image-registry.yaml');
  const fullMdPath = path.join(ctx.outDir, 'conversion', 'full.md');
  let md = await readFile(fullMdPath, 'utf8');
  const manifest = await readYamlFile(path.join(ctx.outDir, 'assets', 'manifest.yaml'));
  const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];

  // Pinned path for both branches: read the existing registry (if any) ->
  // normalize (legacy entries get an assetId on read, seq/asset-ref kept) ->
  // build from the manifest -> merge -> write.
  const existing = await readRegistryIfPresent(regPath);
  const normalized = existing === null ? null : await normalizeRegistry(existing, { workdir: ctx.outDir });
  const incoming = await registryFromManifest({ workdir: ctx.outDir, manifest });
  const registry = mergeRegistry(normalized, incoming);

  await mkdir(path.join(ctx.outDir, 'images'), { recursive: true });
  if (!assets.length) {
    await settleStats(ctx, registry, md);
    await writeYamlFile(regPath, registry);
    ctx.log('s4: no image assets in the manifest');
    return { skipped: 'no image assets' };
  }

  imageDispositionConfig(ctx.config.images || {});
  const classifyPrompt = await loadPrompt(ctx.promptsDir, 's4-image-classify');
  const convertPrompt = await loadPrompt(ctx.promptsDir, 's4-image-convert');
  const mermaidPrompts = {
    synthesize: await loadPrompt(ctx.promptsDir, 's4-mermaid-synthesize'),
    repair: await loadPrompt(ctx.promptsDir, 's4-mermaid-repair'),
  };

  const byId = new Map(registry.images.map((entry) => [entry.assetId, entry]));
  const launched = [];
  const migration = [];
  for (const entry of registry.images) {
    const ref = entry.file;
    if (!ref?.startsWith('media/')) continue; // this branch owns manifest assets only
    entry['asset-ref'] = ref;
    const mimeType = mimeTypeOf(ref);
    if (VISION_UNSUPPORTED_MIMES.has(mimeType)) {
      entry.verification = { status: 'unsupported', confidence: null, notes: `vision provider does not accept ${mimeType}; kept as-is` };
      entry.action = 'kept';
      md = replaceAssetRef(md, ref, `![](${ref})`);
      ctx.log(`s4: ${path.basename(ref)}: ${mimeType} unsupported by vision - kept, never textified`);
      continue;
    }
    if (isSettled(entry)) {
      // A prior S4 verdict is authoritative for an unchanged content-addressed
      // asset: keep it (and its seq/asset-ref/converted) instead of re-burning a
      // vision call.
      if (needsMermaidMigration(entry)) {
        migration.push(entry.assetId);
        ctx.log(`s4: ${path.basename(ref)}: legacy text diagram re-launched for Mermaid synthesis; classification preserved`);
        continue;
      }
      ctx.log(`s4: ${path.basename(ref)}: prior ${entry.classification} (${entry.verification.status}) kept; no vision call`);
      continue;
    }
    launched.push(entry.assetId);
  }

  const vision = async (entry) => {
    const ref = entry.file;
    const absPath = path.join(ctx.outDir, ref);
    const idx = md.indexOf(`](${ref})`);
    const imageContext = idx >= 0 ? surroundingContext(md, idx) : '(reference position not found)';
    const rendered = renderSegments(classifyPrompt, { page_number: null, image_context: imageContext });
    return ctx.complete('vision', rendered, {
      images: [{ dataBase64: (await readFile(absPath)).toString('base64'), mimeType: mimeTypeOf(ref) }],
    });
  };
  const triaged = await triageRegistry({ registry, launched, vision, config: ctx.config });

  const pipelineItems = [];
  for (const id of [...launched, ...migration].sort()) {
    const entry = byId.get(id);
    const ref = entry['asset-ref'] ?? entry.file;
    let replacement;
    if (entry.action === 'converted') {
      const absPath = path.join(ctx.outDir, entry.file);
      const idx = md.indexOf(`](${entry.file})`);
      const context = idx >= 0 ? surroundingContext(md, idx) : '(reference position not found)';
      const image = { dataBase64: (await readFile(absPath)).toString('base64'), mimeType: mimeTypeOf(entry.file) };
      const outcome = MERMAID_CLASSES.includes(entry.classification)
        ? await mermaidEntry(ctx, { entry, ref, context, image, prompts: mermaidPrompts })
        : await textifyEntry(ctx, { entry, ref, context, image, convertPrompt });
      replacement = outcome.replacement;
      if (outcome.item) pipelineItems.push(outcome.item);
    } else if (entry.action === 'removed') {
      replacement = '';
    } else {
      replacement = `![](${ref})`;
    }
    md = replaceAssetRef(md, entry.file, replacement);
  }

  await writeReviewWorkitem(ctx, [...(triaged.workitem?.entries ?? []), ...pipelineItems]);
  await reconcileConverted(ctx, registry);

  await atomicWriteText(fullMdPath, md);
  // The source adapter re-validates outline.yaml against full.md on resume; the ref
  // rewrite changed the text, so regenerate the outline from the final markdown.
  const meta = await readYamlFile(path.join(ctx.outDir, 'conversion', 'meta.yaml'));
  await writeYamlFile(
    path.join(ctx.outDir, 'outline.yaml'),
    outlineFromMarkdown(md, { target: meta?.target, source: meta?.source?.name }),
  );
  await settleStats(ctx, registry, md);
  await writeYamlFile(regPath, registry);

  const { reSplitNative } = await import('./s3-split.mjs');
  await reSplitNative(ctx);

  ctx.log(`s4 done (non-PDF): ${registry.stats.disposition.textified} textified, ${registry.stats.disposition.kept} kept, ${registry.stats.disposition.removed} removed, ${registry.stats.disposition.review} review, ${registry.stats.disposition.unsupported} unsupported`);
  return {};
}

export async function run(ctx) {
  // A converted source already owns its assets: no MinerU locator, no crop export.
  // Branch before any converter path is resolved so the MinerU sentinel is never hit.
  if (isNonPdfFormat(ctx.sourceFormat)) return runFromManifest(ctx);
  const regPath = path.join(ctx.outDir, 'images', 'image-registry.yaml');
  // Same pinned path as the non-PDF branch: read -> normalize -> (no manifest for
  // a PDF; S2 already produced the registry) -> merge -> write.
  const rawRegistry = await readRegistryIfPresent(regPath);
  const normalized = rawRegistry === null ? null : await normalizeRegistry(rawRegistry, { workdir: ctx.outDir });
  const registry = normalized === null
    ? emptyRegistry({ doc: ctx.target, source: path.basename(String(ctx.input)), 'source-format': 'pdf' })
    : mergeRegistry(normalized, null);
  const fullMdPath = path.join(ctx.outDir, 'conversion', 'full.md');
  let md = await readFile(fullMdPath, 'utf8');

  imageDispositionConfig(ctx.config.images || {});
  const floor = confidenceFloor(ctx.config);
  const assetsDir = path.join(ctx.outDir, 'images', 'assets');

  const conv = ctx.config.engines?.converter || {};
  const cli = /^https?:/.test(conv.endpoint || '') ? conv.endpoint
    : (path.isAbsolute(conv.endpoint || '') ? conv.endpoint
      : path.resolve(ctx.packageRoot, '..', '..', conv.endpoint || 'mineru'));
  const cropTimeout = Number(conv['read-timeout-ms'] || 120000);

  const classifyPrompt = await loadPrompt(ctx.promptsDir, 's4-image-classify');
  const convertPrompt = await loadPrompt(ctx.promptsDir, 's4-image-convert');
  const mermaidPrompts = {
    synthesize: await loadPrompt(ctx.promptsDir, 's4-mermaid-synthesize'),
    repair: await loadPrompt(ctx.promptsDir, 's4-mermaid-repair'),
  };

  // Per-image disposition journal (images/.s4-journal.jsonl): one JSON line per
  // finished image so a killed run replays completed classifications instead of
  // re-burning vision calls. Only final dispositions are journaled (classify
  // failures retry); a trailing partial line from a kill mid-append is dropped.
  // Removed once S4 completes. replaceRef is idempotent, so replaying onto an
  // already-rewritten full.md (crash after the md write, before pass 3) is a no-op.
  const journalPath = path.join(ctx.outDir, 'images', '.s4-journal.jsonl');
  const journaled = new Map();
  try {
    for (const line of (await readFile(journalPath, 'utf8')).split('\n')) {
      if (!line) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { break; }
      if (rec && typeof rec.seq === 'number') journaled.set(rec.seq, rec);
    }
  } catch { /* fresh run: no journal */ }
  if (journaled.size) ctx.log(`s4: ${journaled.size} disposition(s) available in journal`);

  // pass 1: export a crop for every locator referenced in the markdown
  const refs = [...md.matchAll(IMG_REF_RE)].map((m) => ({ locator: m[2], index: m.index }));
  ctx.log(`s4: ${refs.length} image reference(s) in conversion/full.md`);
  const pipelineItems = [];
  const records = new Map(); // assetId -> {entry, locators, refPath, absPath}
  for (const r of refs) {
    const entry = resolveRef(r.locator, registry);
    if (!entry) continue;
    const name = `img-${String(entry.seq).padStart(3, '0')}.png`;
    const absPath = path.join(assetsDir, name);
    let ok = true;
    let exported = false;
    try {
      await access(absPath);
    } catch {
      ok = await exportCrop(cli, r.locator, absPath, cropTimeout);
      exported = ok;
    }
    if (!ok) {
      ctx.log(`crop export failed for seq ${entry.seq}: ${r.locator}`);
      pipelineItems.push(workitemEntry({
        assetId: entry.assetId, file: r.locator, reason: 'export-failed', kind: 'pipeline',
      }));
      continue;
    }
    if (exported) {
      // The exported bytes are recorded separately from the locator identity.
      try {
        const data = await readFile(absPath);
        entry.bytes = data.length;
        entry.sha256 = sha256Hex(data);
      } catch {
        // Leave it to validation: an unreadable export is reported there.
      }
    }
    const record = records.get(entry.assetId) ?? {
      entry, locators: [], refPath: `images/assets/${name}`, absPath,
    };
    record.locators.push(r.locator);
    records.set(entry.assetId, record);
  }

  // pass 1.5: unsupported mimes stay out of triage; journaled dispositions replay;
  // an already-settled entry from a completed run is not re-burned.
  const launched = [];
  const migration = [];
  const migrationRecords = new Map();
  const replayedItems = [];
  for (const id of [...records.keys()].sort()) {
    const record = records.get(id);
    const { entry } = record;
    entry['asset-ref'] = record.refPath;
    const originMime = mimeTypeOf(entry.file ?? record.refPath);
    if (VISION_UNSUPPORTED_MIMES.has(originMime)) {
      entry.verification = { status: 'unsupported', confidence: null, notes: `vision provider does not accept ${originMime}; kept as-is` };
      entry.action = 'kept';
      for (const locator of record.locators) md = replaceRef(md, locator, `![](${record.refPath})`);
      ctx.log(`s4: seq ${entry.seq}: ${originMime} unsupported by vision - kept, never textified`);
      continue;
    }
    const j = journaled.get(entry.seq);
    if (j && j.refPath === record.refPath) {
      entry.classification = j.classification ?? null;
      entry.verification = {
        status: j.action === 'converted' ? 'textified'
          : j.action === 'removed' ? 'removed'
            : j.action === 'review' ? 'unclassified'
              : j.classification ? 'kept' : 'pending',
        confidence: Number.isFinite(j.confidence) ? j.confidence : null,
        notes: j.rationale ?? '',
      };
      entry.action = j.action;
      entry.converted = j.converted ?? null;
      if (j.action === 'removed' && !registry.discarded.some((item) => item?.assetId === entry.assetId)) {
        registry.discarded.push({ assetId: entry.assetId, seq: entry.seq, file: entry.file, classification: entry.classification });
      }
      for (const locator of record.locators) md = replaceRef(md, locator, j.replacement);
      // `reviews` is the aggregate journal field; a legacy line carried one `review`.
      const reviews = Array.isArray(j.reviews) ? j.reviews : (j.review ? [j.review] : []);
      for (const review of reviews) replayedItems.push({ ...review, file: j.refPath });
      if (!reviews.length && Number(j.confidence) < floor && j.action !== 'removed') {
        replayedItems.push(workitemEntry({
          assetId: entry.assetId, file: j.refPath, guess: j.classification ?? null,
          confidence: Number.isFinite(j.confidence) ? j.confidence : null, reason: 'low-confidence',
        }));
      }
      ctx.log(`img-${String(entry.seq).padStart(3, '0')}: ${j.classification} (conf ${Number(j.confidence ?? 0).toFixed(2)}) -> ${j.action} (replayed)`);
      continue;
    }
    if (isSettled(entry)) {
      if (needsMermaidMigration(entry)) {
        migration.push(id);
        ctx.log(`s4: seq ${entry.seq}: legacy text diagram re-launched for Mermaid synthesis; classification preserved`);
        continue;
      }
      ctx.log(`s4: seq ${entry.seq}: prior ${entry.classification} (${entry.verification.status}) kept; no vision call`);
      continue;
    }
    launched.push(id);
  }

  // A legacy converted entry has no `doc:` locator left in the markdown (it was
  // replaced by the converted body plus a details source link), so it never
  // appears in `records`. Migrate those settled entries from the registry through
  // their persisted asset ref instead.
  for (const entry of registry.images) {
    if (records.has(entry.assetId)) continue;
    if (!isSettled(entry) || !needsMermaidMigration(entry)) continue;
    const ref = persistedAssetRef(entry);
    if (ref === null) continue;
    migrationRecords.set(entry.assetId, {
      entry,
      locators: [],
      refPath: ref,
      absPath: path.join(ctx.outDir, ref),
    });
    migration.push(entry.assetId);
    ctx.log(`s4: seq ${entry.seq}: legacy text diagram re-launched from the registry; classification preserved`);
  }

  // pass 2: triage the launched entries (closed classes, layered disposition, floor)
  const vision = async (entry) => {
    const record = records.get(entry.assetId);
    const idx = md.indexOf(`](${record.locators[0]})`);
    const context = idx >= 0 ? surroundingContext(md, idx) : '(reference position not found)';
    const rendered = renderSegments(classifyPrompt, { page_number: entry.page, image_context: context });
    return ctx.complete('vision', rendered, {
      images: [{ dataBase64: (await readFile(record.absPath)).toString('base64'), mimeType: 'image/png' }],
    });
  };
  const triaged = await triageRegistry({ registry, launched, vision, config: ctx.config });
  const triageReview = new Map((triaged.workitem?.entries ?? []).map((entry) => [entry.assetId, entry]));
  const byId = new Map(registry.images.map((entry) => [entry.assetId, entry]));

  // pass 3: synthesize/textify converted entries, rewrite every launched ref, journal.
  for (const id of [...launched, ...migration].sort()) {
    const entry = byId.get(id);
    const record = records.get(id) ?? migrationRecords.get(id);
    const ref = record?.refPath ?? persistedAssetRef(entry) ?? entry.file;
    // The synthesis below replaces `converted`, so the legacy artifact is captured first.
    const legacyTarget = entry.converted?.kind === 'text' ? entry.converted.target : null;
    const entryReviews = [];
    let replacement;
    if (entry.action === 'converted') {
      const anchor = record.locators[0] ?? ref;
      const idx = anchor ? md.indexOf(`](${anchor})`) : -1;
      const context = idx >= 0 ? surroundingContext(md, idx) : '(reference position not found)';
      const image = { dataBase64: (await readFile(record.absPath)).toString('base64'), mimeType: mimeTypeOf(ref) };
      const outcome = MERMAID_CLASSES.includes(entry.classification)
        ? await mermaidEntry(ctx, { entry, ref, context, image, prompts: mermaidPrompts })
        : await textifyEntry(ctx, { entry, ref, context, image, convertPrompt });
      replacement = outcome.replacement;
      if (outcome.item) {
        pipelineItems.push(outcome.item);
        entryReviews.push(outcome.item);
      }
    } else if (entry.action === 'removed') {
      replacement = '';
    } else {
      replacement = `![](${ref})`;
    }
    if (record.locators.length) {
      for (const locator of record.locators) md = replaceRef(md, locator, replacement);
    } else {
      md = await rewriteLegacyConverted(ctx, md, entry, replacement, legacyTarget);
    }
    const triageItem = triageReview.get(id);
    await appendFile(journalPath, `${JSON.stringify({
      seq: entry.seq,
      classification: entry.classification,
      confidence: entry.verification.confidence,
      rationale: entry.verification.notes,
      action: entry.action,
      replacement,
      refPath: ref,
      ...(entry.converted ? { converted: entry.converted } : {}),
      reviews: [...(triageItem ? [triageItem] : []), ...entryReviews],
    })}\n`);
    ctx.log(`img-${String(entry.seq).padStart(3, '0')}: ${entry.classification} (conf ${Number(entry.verification.confidence ?? 0).toFixed(2)}) -> ${entry.action}`);
  }

  await writeReviewWorkitem(ctx, [...(triaged.workitem?.entries ?? []), ...replayedItems, ...pipelineItems]);
  await reconcileConverted(ctx, registry);

  await atomicWriteText(fullMdPath, md);

  const all = registry.images;
  await settleStats(ctx, registry, md);
  await writeYamlFile(regPath, registry);

  // pass 4: re-split so the chapters reflect the rewritten markdown (deterministic:
  // same outline + anchors -> same boundaries), then attach image entries to sidecars.
  const { stripMineruHeadings, stripOptionsFor, execSplit, writeChapterSidecars } = await import('./s3-split.mjs');
  const { text: strippedMd } = stripMineruHeadings(md, stripOptionsFor(ctx));
  await writeFile(path.join(ctx.outDir, 'split', 'full-stripped.md'), strippedMd, 'utf8');
  await execSplit(ctx);
  // Split rebuilds chapters/ with source-title slugs; re-apply the naming table (same
  // second-pass contract as s3-split run) or the English filenames from S3's naming
  // pass are silently wiped on every doc with images.
  const names = await readNames(ctx.outDir);
  if (names?.entries?.length) await execSplit(ctx, { names: true });
  await writeChapterSidecars(ctx);

  const chaptersDir = path.join(ctx.outDir, 'split', 'chapters');
  let chapterFiles = [];
  try {
    chapterFiles = (await readdir(chaptersDir)).filter((f) => f.endsWith('.md'));
  } catch { /* split not run yet (e.g. --until S2) */ }
  let attached = 0;
  for (const f of chapterFiles) {
    const text = await readFile(path.join(chaptersDir, f), 'utf8');
    const sidecarPath = path.join(chaptersDir, f.replace(/\.md$/, '.yaml'));
    let sidecar;
    try {
      sidecar = await readYamlFile(sidecarPath);
    } catch { continue; }
    const imgs = [];
    for (const e of all) {
      // every registry entry that carries an asset (persisted asset-ref, this run or earlier)
      if (!e['asset-ref'] || !text.includes(path.basename(e['asset-ref']))) continue;
      imgs.push({
        ref: e['asset-ref'],
        classification: e.classification ?? null,
        action: e.action ?? 'kept',
        ...(e.converted ? { converted: e.converted } : {}),
      });
    }
    if (imgs.length) {
      sidecar.images = imgs;
      attached += imgs.length;
      await writeYamlFile(sidecarPath, sidecar);
    }
  }

  await rm(journalPath, { force: true });
  ctx.log(`s4 done: ${registry.stats.disposition.kept} kept, ${registry.stats.disposition.converted} converted, ${registry.stats.disposition.removed} removed, ${registry.stats.disposition.review} review, ${registry.stats.disposition.unclassified} unclassified, ${attached} image ref(s) attached to sidecars`);
  return {};
}
