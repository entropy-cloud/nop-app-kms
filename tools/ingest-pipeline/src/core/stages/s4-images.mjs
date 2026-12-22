// src/core/stages/s4-images.mjs — S4: image pipeline (registry -> crops -> vision classify
// -> textify/remove), closing MinerU's dangling locator references.
//
// Flow per design §7: MinerU locator refs from S2 are exported as real crops
// (`mineru read <locator> --format image`), classified by the vision role into one of
// six classes, then dispositioned: table/form/flow are textified (HTML / mermaid) with
// the source image kept as a link beside the conversion body; photo stays as an image
// link; logo/decorative refs are removed from markdown (asset retained for traceability).
// All references are rewritten to workdir-root-relative asset paths, eliminating
// dangling `doc:` image refs. Low-confidence/failed entries land in a workitem.
// Markdown image references use the doc-workdir-root-relative form
// (`images/assets/img-NNN.png`) — the same path recorded in the sidecar contract.

import { mkdir, writeFile, readFile, access, readdir, appendFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { loadPrompt, renderSegments } from '../prompts.mjs';
import { readNames } from '../naming.mjs';
import { writeYamlFile, readYamlFile } from '../../config.mjs';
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

const require = createRequire(import.meta.url);
const pexecFile = promisify(execFile);
const yaml = require('js-yaml');

const IMG_REF_RE = /!\[([^\]]*)\]\((doc:[^)]+)\)/g;
const CLASSES = ['diagram', 'table', 'form', 'flow', 'photo', 'logo', 'decorative'];
const FENCE_YAML_RE = /```yaml\s*\n([\s\S]*?)```/;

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
// (never textified) and recorded as unsupported.
const VISION_UNSUPPORTED_MIMES = new Set(['image/emf', 'image/wmf']);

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

function parseYamlLoose(text) {
  const t = String(text).trim();
  const fenced = t.match(FENCE_YAML_RE);
  const raw = fenced ? fenced[1] : t.replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, '');
  return yaml.load(raw);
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

/**
 * S4 for a converted non-PDF source: the assets are already extracted by the
 * converter (assets/manifest.yaml + media/), so there is no MinerU crop export.
 * Every asset is vision-classified once, table/form/flow are textified,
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

  const imgCfg = ctx.config.images || {};
  const removeClasses = new Set(imgCfg.remove_classes || ['logo', 'decorative']);
  const convertClasses = new Set(imgCfg.convert_classes || ['table', 'form', 'flow']);
  const confFloor = Number(imgCfg.confidence_floor ?? 0.5);

  await mkdir(path.join(ctx.outDir, 'images'), { recursive: true });
  if (!assets.length) {
    await settleStats(ctx, registry, md);
    await writeYamlFile(regPath, registry);
    ctx.log('s4: no image assets in the manifest');
    return { skipped: 'no image assets' };
  }

  const classifyPrompt = await loadPrompt(ctx.promptsDir, 's4-image-classify');
  const convertPrompt = await loadPrompt(ctx.promptsDir, 's4-image-convert');
  const reviewItems = [];

  for (const entry of registry.images) {
    const ref = entry.file;
    if (!ref?.startsWith('media/')) continue; // this branch owns manifest assets only
    const name = path.basename(ref);
    if (entry.classification && entry.verification?.status !== 'pending') {
      // A prior S4 verdict is authoritative for an unchanged content-addressed
      // asset: keep it (and its seq/asset-ref) instead of re-burning a vision call.
      ctx.log(`s4: ${name}: prior ${entry.classification} (${entry.verification.status}) kept; no vision call`);
      continue;
    }
    const absPath = path.join(ctx.outDir, 'media', name);
    const mimeType = mimeTypeOf(name);
    // The manifest asset is already published at its workdir-relative path.
    entry['asset-ref'] = ref;

    if (VISION_UNSUPPORTED_MIMES.has(mimeType)) {
      entry.verification = { status: 'unsupported', confidence: null, notes: `vision provider does not accept ${mimeType}; kept as-is` };
      entry.action = 'kept';
      md = replaceAssetRef(md, ref, `![](${ref})`);
      ctx.log(`s4: ${name}: ${mimeType} unsupported by vision - kept, never textified`);
      continue;
    }

    const image = { dataBase64: (await readFile(absPath)).toString('base64'), mimeType };
    const idx = md.indexOf(`](${ref})`);
    const imageContext = idx >= 0 ? surroundingContext(md, idx) : '(reference position not found)';
    const rendered = renderSegments(classifyPrompt, { page_number: null, image_context: imageContext });
    let cls = null;
    let conf = 0;
    let rationale = '';
    try {
      const completion = await ctx.complete('vision', rendered, { images: [image] });
      const parsed = parseYamlLoose(completion.text) || {};
      if (CLASSES.includes(parsed.classification)) {
        cls = parsed.classification;
        conf = Number(parsed.confidence) || 0;
        rationale = String(parsed.rationale || '').slice(0, 300);
      }
    } catch (e) {
      ctx.log(`vision classify failed for ${name}: ${e.message}`);
    }
    if (!cls) {
      entry.verification = { status: 'unclassified', confidence: null, notes: 'vision classification unavailable or malformed; kept' };
      entry.action = 'kept';
      reviewItems.push({ seq: entry.seq, file: ref, reason: 'vision classification unavailable or malformed' });
      md = replaceAssetRef(md, ref, `![](${ref})`);
      continue;
    }
    entry.classification = cls;
    entry.verification = { status: 'classified', confidence: conf, notes: rationale };

    if (removeClasses.has(cls)) {
      entry.action = 'removed';
      entry.verification = { status: 'removed', confidence: conf, notes: rationale };
      registry.discarded.push({ assetId: entry.assetId, seq: entry.seq, file: ref, classification: cls });
      md = replaceAssetRef(md, ref, '');
    } else if (convertClasses.has(cls)) {
      const convRendered = renderSegments(convertPrompt, {
        image_kind: cls,
        image_ref: `![](${ref})`,
        image_context: imageContext,
      });
      try {
        const completion = await ctx.complete('vision', convRendered, { images: [image] });
        const body = String(completion.text).trim();
        entry.action = 'converted';
        entry.converted = { kind: cls === 'flow' ? 'mermaid' : 'html-table', target: ref };
        entry.verification = { status: 'textified', confidence: conf, notes: rationale };
        md = replaceAssetRef(md, ref, `${body}\n\n<details><summary>source image</summary>\n\n![](${ref})\n\n</details>`);
      } catch (e) {
        entry.action = 'kept';
        entry.verification = { status: 'kept', confidence: conf, notes: `textify failed: ${String(e.message).slice(0, 120)}` };
        reviewItems.push({ seq: entry.seq, file: ref, reason: `textify failed: ${String(e.message).slice(0, 120)}` });
        md = replaceAssetRef(md, ref, `![](${ref})`);
      }
    } else {
      entry.action = 'kept';
      entry.verification = { status: 'kept', confidence: conf, notes: rationale };
      md = replaceAssetRef(md, ref, `![](${ref})`);
    }
    if (conf < confFloor && !removeClasses.has(cls)) {
      reviewItems.push({ seq: entry.seq, file: ref, reason: `low classification confidence ${conf.toFixed(2)} (${cls})` });
    }
    ctx.log(`s4: ${name}: ${cls} (conf ${conf.toFixed(2)}) -> ${entry.verification.status}`);
  }

  if (reviewItems.length) {
    await ctx.workitem('S4-image-review', { stage: 'S4-images', kind: 'image-review', detail: reviewItems });
  }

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

  ctx.log(`s4 done (non-PDF): ${registry.stats.disposition.textified} textified, ${registry.stats.disposition.kept} kept, ${registry.stats.disposition.removed} removed, ${registry.stats.disposition.unsupported} unsupported`);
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

  const imgCfg = ctx.config.images || {};
  const removeClasses = new Set(imgCfg.remove_classes || ['logo', 'decorative']);
  const convertClasses = new Set(imgCfg.convert_classes || ['table', 'form', 'flow']);
  const confFloor = Number(imgCfg.confidence_floor ?? 0.5);
  const assetsDir = path.join(ctx.outDir, 'images', 'assets');

  const conv = ctx.config.engines?.converter || {};
  const cli = /^https?:/.test(conv.endpoint || '') ? conv.endpoint
    : (path.isAbsolute(conv.endpoint || '') ? conv.endpoint
      : path.resolve(ctx.packageRoot, '..', '..', conv.endpoint || 'mineru'));
  const cropTimeout = Number(conv['read-timeout-ms'] || 120000);

  const classifyPrompt = await loadPrompt(ctx.promptsDir, 's4-image-classify');
  const convertPrompt = await loadPrompt(ctx.promptsDir, 's4-image-convert');

  const reviewItems = [];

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
  const assets = []; // { entry, locator, refPath, absPath }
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
      reviewItems.push({ seq: entry.seq, reason: 'crop export failed; locator kept as-is' });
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
    assets.push({ entry, locator: r.locator, refPath: `images/assets/${name}`, absPath });
  }

  // pass 2: vision classification + disposition
  for (const a of assets) {
    const { entry, locator, refPath, absPath } = a;
    const j = journaled.get(entry.seq);
    if (j && j.refPath === refPath) {
      entry['asset-ref'] = refPath;
      entry.classification = j.classification;
      entry.verification = {
        status: j.action === 'converted' ? 'textified' : j.action === 'removed' ? 'removed' : j.classification ? 'classified' : 'kept',
        confidence: Number.isFinite(j.confidence) ? j.confidence : null,
        notes: j.rationale ?? '',
      };
      entry.action = j.action;
      if (j.converted) entry.converted = j.converted;
      md = replaceRef(md, locator, j.replacement);
      if (j.confidence < confFloor && entry.action !== 'removed') {
        reviewItems.push({ seq: entry.seq, reason: `low classification confidence ${j.confidence.toFixed(2)} (${j.classification})` });
      }
      ctx.log(`img-${String(entry.seq).padStart(3, '0')}: ${j.classification} (conf ${j.confidence.toFixed(2)}) -> ${entry.action} (replayed)`);
      continue;
    }
    const idx = md.indexOf(`](${locator})`);
    const context = idx >= 0 ? surroundingContext(md, idx) : '(reference position not found)';
    const image = { dataBase64: (await readFile(absPath)).toString('base64'), mimeType: 'image/png' };
    entry['asset-ref'] = refPath;

    const rendered = renderSegments(classifyPrompt, { page_number: entry.page, image_context: context });
    let cls = null;
    let conf = 0;
    let rationale = '';
    try {
      const completion = await ctx.complete('vision', rendered, { images: [image] });
      const parsed = parseYamlLoose(completion.text) || {};
      if (CLASSES.includes(parsed.classification)) {
        cls = parsed.classification;
        conf = Number(parsed.confidence) || 0;
        rationale = String(parsed.rationale || '').slice(0, 300);
      }
    } catch (e) {
      ctx.log(`vision classify failed for img seq ${entry.seq}: ${e.message}`);
    }
    if (!cls) {
      reviewItems.push({ seq: entry.seq, reason: 'vision classification unavailable or malformed' });
      entry.classification = null;
      entry.action = 'kept';
      entry.verification = { status: 'unclassified', confidence: null, notes: 'vision classification unavailable or malformed' };
      continue;
    }
    entry.classification = cls;
    entry.verification = { status: 'classified', confidence: conf, notes: rationale };

    let replacement;
    if (removeClasses.has(cls)) {
      entry.action = 'removed';
      entry.verification = { status: 'removed', confidence: conf, notes: rationale };
      registry.discarded.push({ assetId: entry.assetId, seq: entry.seq, file: entry.file, classification: cls });
      replacement = '';
    } else if (convertClasses.has(cls)) {
      const convRendered = renderSegments(convertPrompt, {
        image_kind: cls,
        image_ref: `![](${refPath})`,
        image_context: context,
      });
      try {
        const completion = await ctx.complete('vision', convRendered, { images: [image] });
        const body = String(completion.text).trim();
        entry.action = 'converted';
        entry.converted = { kind: cls === 'flow' ? 'mermaid' : 'html-table', target: refPath };
        entry.verification = { status: 'textified', confidence: conf, notes: rationale };
        replacement = `${body}\n\n<details><summary>source image</summary>\n\n![](${refPath})\n\n</details>`;
      } catch (e) {
        ctx.log(`textify failed for img seq ${entry.seq}: ${e.message}`);
        entry.action = 'kept';
        entry.verification = { status: 'kept', confidence: conf, notes: `textify failed: ${String(e.message).slice(0, 120)}` };
        replacement = `![](${refPath})`;
        reviewItems.push({ seq: entry.seq, reason: `textify failed: ${String(e.message).slice(0, 120)}` });
      }
    } else {
      entry.action = 'kept';
      entry.verification = { status: 'kept', confidence: conf, notes: rationale };
      replacement = `![](${refPath})`;
    }
    md = replaceRef(md, locator, replacement);
    if (conf < confFloor && entry.action !== 'removed') {
      reviewItems.push({ seq: entry.seq, reason: `low classification confidence ${conf.toFixed(2)} (${cls})` });
    }
    await appendFile(journalPath, `${JSON.stringify({
      seq: entry.seq,
      classification: cls,
      confidence: conf,
      rationale,
      action: entry.action,
      replacement,
      refPath,
      ...(entry.converted ? { converted: entry.converted } : {}),
    })}\n`);
    ctx.log(`img-${String(entry.seq).padStart(3, '0')}: ${cls} (conf ${conf.toFixed(2)}) -> ${entry.action}`);
  }
  if (reviewItems.length) {
    await ctx.workitem('S4-image-review', { stage: 'S4-images', kind: 'image-review', detail: reviewItems });
  }

  await atomicWriteText(fullMdPath, md);

  const all = registry.images;
  await settleStats(ctx, registry, md);
  await writeYamlFile(regPath, registry);

  // pass 3: re-split so the chapters reflect the rewritten markdown (deterministic:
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
  ctx.log(`s4 done: ${registry.stats.disposition.kept} kept, ${registry.stats.disposition.converted} converted, ${registry.stats.disposition.removed} removed, ${registry.stats.disposition.unclassified} unclassified, ${attached} image ref(s) attached to sidecars`);
  return {};
}
