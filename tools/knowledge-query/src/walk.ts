// src/walk.ts — analyzed/ corpus traversal with completion gating.
//
// Yields every directory that carries a state.yaml with pipeline 'analyzed-pipeline-v1'
// and S5 (fidelity review) done/skipped. A directory containing state.yaml is a document
// root and is never descended into (chapter/image dirs live below it); directories without
// state.yaml are descended at any depth (2/3/4-segment targets coexist, e.g. acme four-segment
// org/system/sub/doc). Half-built workdirs (outline but no state.yaml) are skipped naturally.

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

export const PIPELINE_ID = 'analyzed-pipeline-v1';
export const MODEL_PACKAGE_PIPELINE = 'model-package-v1';
export const DONE = new Set(['done', 'skipped']);

export async function readState(dir: string): Promise<Record<string, any> | null> {
  let raw;
  try {
    raw = await readFile(path.join(dir, 'state.yaml'), 'utf8');
  } catch {
    return null;
  }
  let state;
  try {
    state = yaml.load(raw);
  } catch {
    return null;
  }
  if (!state || (state as Record<string, any>).pipeline !== PIPELINE_ID) return null;
  return state as Record<string, any>;
}

export function isS5Done(state: any): boolean {
  return DONE.has(state?.stages?.['S5-fidelity-review']?.status);
}

// M-K5 model-package walker: a package root carries manifest.json with
// pipeline 'model-package-v1' (e.g. analyzed/erp-annotations). Manifest-less
// half-built dirs skip naturally; package roots are never descended into, the
// same rule walkDocs applies to document roots.
export async function readManifest(dir: string): Promise<Record<string, any> | null> {
  let raw;
  try {
    raw = await readFile(path.join(dir, 'manifest.json'), 'utf8');
  } catch {
    return null;
  }
  try {
    const manifest = JSON.parse(raw);
    if (!manifest || manifest.pipeline !== MODEL_PACKAGE_PIPELINE) return null;
    return manifest as Record<string, any>;
  } catch {
    return null;
  }
}

export async function* walkPackages(
  root: string,
  { minDepth = 0, maxDepth = 6 }: { minDepth?: number; maxDepth?: number } = {},
): AsyncGenerator<{ dir: string; manifest: Record<string, any> }, void, undefined> {
  if (!existsSync(root)) return;
  if (minDepth <= 0 && existsSync(path.join(root, 'manifest.json'))) {
    const manifest = await readManifest(root);
    if (manifest) yield { dir: root, manifest };
    return;
  }
  yield* recPackages(root, 1, maxDepth);
}

async function* recPackages(
  dir: string,
  depth: number,
  maxDepth: number,
): AsyncGenerator<{ dir: string; manifest: Record<string, any> }, void, undefined> {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (existsSync(path.join(p, 'manifest.json'))) {
      const manifest = await readManifest(p);
      if (manifest) yield { dir: p, manifest };
      // package root found: do not descend further
    } else {
      yield* recPackages(p, depth + 1, maxDepth);
    }
  }
}

// M-K5: one annotation record becomes one FTS5 chunk. Anchors stay machine-filterable
// in keywords (featureId=X / entity=X / stateId=X / review:<status> tokens); the text
// body carries content + anchors + provenance so free-text search hits them too.
export function annotationChunk(rec: Record<string, any>, ord: number): Record<string, any> {
  const a = rec.anchors || {};
  const anchorLines = ['featureId', 'entity', 'stateId']
    .filter((k) => a[k])
    .map((k) => `${k}: ${a[k]}`);
  const src = rec.source || {};
  return {
    chapterFile: String(rec.id),
    kind: 'annotation',
    ord,
    title: `${rec.kind || 'annotation'}: ${rec.id}`,
    summary: `${rec.review?.status || 'unknown'} · ${anchorLines.join(' · ') || 'no anchors'}`,
    keywords: [
      String(rec.kind || ''),
      `review:${rec.review?.status || 'unknown'}`,
      ...anchorLines.map((l) => l.replace(': ', '=')),
    ].filter(Boolean),
    pages: [],
    breadcrumb: ['erp-annotations', String(src.file || '')],
    text: [
      String(rec.content || ''),
      ...anchorLines,
      `provenance: ${rec.provenance?.aiModel || ''} ${rec.provenance?.session || ''} ${rec.provenance?.date || ''}`.trim(),
      `source: ${src.file || ''}${src.anchor ? ` :: ${src.anchor}` : ''}`,
    ].join('\n'),
  };
}

// depth limits recursion so a state.yaml-less tree cannot loop the walker; 6 covers
// every observed layout (org/system/sub/doc is 4 segments plus slack).
export async function* walkDocs(
  root: string,
  { minDepth = 0, maxDepth = 6 }: { minDepth?: number; maxDepth?: number } = {},
): AsyncGenerator<{ dir: string; state: Record<string, any> }, void, undefined> {
  if (!existsSync(root)) return;
  if (minDepth <= 0 && existsSync(path.join(root, 'state.yaml'))) {
    const state = await readState(root);
    if (state && isS5Done(state)) yield { dir: root, state };
    return;
  }
  yield* rec(root, 1, maxDepth);
}

async function* rec(
  dir: string,
  depth: number,
  maxDepth: number,
): AsyncGenerator<{ dir: string; state: Record<string, any> }, void, undefined> {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (existsSync(path.join(p, 'state.yaml'))) {
      const state = await readState(p);
      if (state && isS5Done(state)) yield { dir: p, state };
      // document root found: do not descend further
    } else {
      yield* rec(p, depth + 1, maxDepth);
    }
  }
}
