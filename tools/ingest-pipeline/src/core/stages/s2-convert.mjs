// src/core/stages/s2-convert.mjs — S2: MinerU engine adapter (CLI mode).
//
// Semantics align tools/scripts/analyzed-mineru-convert.py: per-page `mineru read`
// joined into conversion/full.md with standard <a id="pdf-page-N"></a> anchors;
// a failed read triggers `mineru parse --pages N` once, then polls the read; CLI
// page-mark comments and the interactive `<!-- Next: ... -->` residue are stripped.
// MinerU-locator image references are collected into images/image-registry.yaml.
// Per-page checkpoint: each fully-read page lands in conversion/pages/pNNNN.md
// (atomic tmp+rename) so a killed run resumes from the last complete page instead
// of re-burning hours of reads; the dir is removed once full.md is written.

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { accessSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { writeYamlFile, readYamlFile } from '../../config.mjs';
import { isNonPdfFormat } from '../source-adapter.mjs';
import { registryFromMineru } from '../asset-registry.mjs';

const pexecFile = promisify(execFile);

const PAGE_MARK_RE = /^\s*<!--\s*page \d+ of \d+\s*-->\s*\n?/;
const NEXT_RE = /^\s*<!--\s*Next: mineru [^>]*-->\s*$\n?/gm;
const IMG_RE = /!\[[^\]]*\]\((doc:[^)]+)\)/g;

export async function atomicWriteText(file, data) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, data, 'utf8');
  await rename(tmp, file);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function resolveCliPath(endpoint, packageRoot) {
  if (/^https?:\/\//.test(endpoint)) return endpoint; // http service mode (reserved)
  if (path.isAbsolute(endpoint)) return endpoint;
  // The shipped default (vendor/mineru-venv/bin/mineru) lives inside the pipeline
  // package, so resolve relative paths against packageRoot first; fall back to the
  // repo root for older configs written repo-root-relative.
  const inPackage = path.resolve(packageRoot, endpoint);
  const atRepoRoot = path.resolve(packageRoot, '..', '..', endpoint);
  try {
    accessSync(inPackage);
    return inPackage;
  } catch {
    return atRepoRoot;
  }
}

export function mineruDocId(pdfBytes) {
  return createHash('sha256').update(pdfBytes).digest('hex').slice(0, 7);
}

async function mineru(cli, args, timeoutMs) {
  try {
    const { stdout } = await pexecFile(cli, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, stdout };
  } catch (e) {
    if (e.killed) return { code: 124, stdout: e.stdout || '', stderr: `timeout after ${timeoutMs}ms` };
    return { code: e.code ?? 1, stdout: e.stdout || '', stderr: String(e.stderr || e.message) };
  }
}

export async function run(ctx) {
  // The source adapter already converted a non-PDF input into the canonical
  // workdir (conversion/full.md, outline.yaml, assets/manifest.yaml): S2 only
  // records that fact. Return before any MinerU path is resolved or spawned.
  if (isNonPdfFormat(ctx.sourceFormat)) {
    ctx.log('non-PDF source: already converted by the source adapter; MinerU not called');
    return {};
  }
  const conv = ctx.config.engines?.converter || {};
  if (conv.mode && conv.mode !== 'cli') {
    throw new Error(`engines.converter.mode "${conv.mode}" is not implemented (use mode: cli)`);
  }
  const cli = resolveCliPath(conv.endpoint || 'mineru', ctx.packageRoot);
  if (!/^https?:/.test(cli)) {
    // fail fast on a bad CLI path instead of timing out per page
    await readFile(cli);
  }
  const tier = conv.tier || 'standard';
  const readTimeout = Number(conv['read-timeout-ms'] || 120000);
  const parseTimeout = Number(conv['parse-timeout-ms'] || 600000);
  const pollInterval = Number(conv['poll-interval-ms'] || 5000);
  const pollMax = Number(conv['poll-max'] || 60);

  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  const nPages = outline['total-pages'];

  const pdfBytes = await readFile(ctx.input);
  const docId = mineruDocId(pdfBytes);

  const readPage = async (p) => {
    const r = await mineru(cli, ['read', `doc:${docId}/tier:${tier}/page:${p}`], readTimeout);
    return r.code === 0 ? r.stdout : null;
  };

  // Prime (lazy): the per-page `parse` fallback is the slow path, and a single
  // whole-document job can exceed practical parse time on large PDFs — so the
  // FIRST read failure triggers whole-document priming in fixed-size page
  // batches instead (prime-pages, 0 disables). Batches are enqueued with
  // --no-wait: a CLI wait timeout would fail the server-side job and discard
  // its output, while a no-wait job always runs to completion; the settle poll
  // below waits for the queued batches to finish.
  const primePages = Number(conv['prime-pages'] || 100);
  const primePollMax = Number(conv['prime-poll-max'] || 240);
  let primed = false;
  const primeBatches = async () => {
    if (primed || primePages <= 0 || nPages <= 0) return;
    primed = true;
    ctx.log(`s2: page reads miss the library — priming ${nPages}-page parse in ${primePages}-page batches`);
    const batchIds = [];
    for (let s = 1; s <= nPages; s += primePages) {
      const e = Math.min(s + primePages - 1, nPages);
      const r = await mineru(cli, ['parse', ctx.input, '--tier', tier, '--pages', `${s}-${e}`, '--no-wait'], 120000);
      // MinerU CLI output drifted: older builds print `任务 ID: <n>`, 4.x prints
      // `Parse IDs: <n>, <m>` (one id per queued page chunk). Accept both.
      const m = (r.stdout || '').match(/(?:任务 ID|Parse IDs):\s*([\d,\s]+)/);
      const ids = m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
      if (ids.length) {
        batchIds.push(...ids);
      } else {
        ctx.log(`s2: prime batch ${s}-${e} enqueue failed (${r.code}) — per-page fallback covers this range`);
      }
    }
    // settle: wait until none of this document's batches is still parsing
    for (let i = 0; i < primePollMax; i++) {
      const states = [];
      for (const id of batchIds) {
        const q = await mineru(cli, ['show', 'parse', id], 60000);
        const head = (q.stdout || '').split('\n')[0] || '';
        states.push(head.includes('parsing') ? 'parsing' : head.includes('done') ? 'done' : 'failed');
      }
      if (!states.includes('parsing')) {
        const failed = states.filter((s) => s === 'failed').length;
        if (failed) ctx.log(`s2: prime settled with ${failed}/${states.length} failed batches — per-page fallback covers gaps`);
        break;
      }
      await sleep(pollInterval * 12);
    }
  };
  const ensurePage = async (p) => {
    // read failure: prime the whole document in batches once, then poll the read
    // (per-page parse remains the last-resort fallback if priming did not fill it)
    if (!primed) await primeBatches();
    if ((await readPage(p)) !== null) return readPage(p);
    await mineru(cli, ['parse', ctx.input, '--pages', String(p)], parseTimeout);
    for (let i = 0; i < pollMax; i++) {
      const out = await readPage(p);
      if (out !== null) return out;
      await sleep(pollInterval);
    }
    return null;
  };

  const convDir = path.join(ctx.outDir, 'conversion');
  await mkdir(convDir, { recursive: true });
  const pagesDir = path.join(convDir, 'pages');
  await mkdir(pagesDir, { recursive: true });

  // checkpoint restore: only fully-formed per-page files count; a foreign or
  // truncated file is ignored and the page is re-read
  const restored = new Map();
  try {
    for (const f of await readdir(pagesDir)) {
      const m = f.match(/^p(\d+)\.md$/);
      if (!m) continue;
      const p = Number(m[1]);
      if (!(p >= 1 && p <= nPages)) continue;
      const chunk = await readFile(path.join(pagesDir, f), 'utf8');
      if (!chunk.startsWith(`<a id="pdf-page-${p}"></a>`)) continue;
      restored.set(p, chunk);
    }
  } catch { /* fresh run: no checkpoint dir */ }
  if (restored.size) ctx.log(`s2: restored ${restored.size}/${nPages} page(s) from checkpoint`);

  const chunks = [];
  const images = [];
  let seq = 0;
  for (let p = 1; p <= nPages; p++) {
    let chunk = restored.get(p);
    if (chunk === undefined) {
      let out = await readPage(p);
      if (out === null) out = await ensurePage(p);
      if (out === null) {
        ctx.log(`page ${p} read failed after retry`);
        chunks.push(`<a id="pdf-page-${p}"></a>\n\n<!-- mineru read failed -->\n`);
        continue;
      }
      let body = out.replace(PAGE_MARK_RE, '');
      body = body.replace(NEXT_RE, '');
      chunk = `<a id="pdf-page-${p}"></a>\n\n${body.trim()}\n`;
      await atomicWriteText(path.join(pagesDir, `p${String(p).padStart(4, '0')}.md`), chunk);
    }
    chunks.push(chunk);
    for (const m of chunk.matchAll(IMG_RE)) {
      seq += 1;
      const loc = m[1];
      const pageM = loc.match(/page:(\d+)/);
      images.push({
        seq,
        file: `mineru-locator::${loc}`,
        page: pageM ? Number(pageM[1]) + 1 : p,
        verification: {
          status: 'extracted',
          confidence: 0.5,
          notes: 'crop not exported by mineru export; locator kept',
        },
      });
    }
    if (p % 25 === 0) ctx.log(`... ${p}/${nPages}`);
  }

  await atomicWriteText(path.join(convDir, 'full.md'), chunks.join('\n'));
  await rm(pagesDir, { recursive: true, force: true });
  // The unified registry: locator-derived ids, full source hash, no timestamp or
  // absolute input path. This PDF path is always `pdf` (ctx.sourceFormat is null
  // for a PDF source), so the format is passed explicitly.
  const reg = registryFromMineru({
    workdir: ctx.outDir,
    registry: {
      doc: ctx.target,
      'tool-version': 'analyzed-pipeline s2 v1 (mineru standard)',
      images,
      discarded: [],
    },
    source: {
      name: path.basename(ctx.input),
      sha256Full: createHash('sha256').update(pdfBytes).digest('hex'),
    },
    sourceFormat: 'pdf',
  });
  await mkdir(path.join(ctx.outDir, 'images'), { recursive: true });
  await writeYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'), reg);
  ctx.log(`conversion/full.md: ${nPages} pages, ${images.length} image ref(s)`);
  return {};
}
