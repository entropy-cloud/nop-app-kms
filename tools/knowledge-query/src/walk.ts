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
// Runtime capture workdirs are the second package pipeline (src/runtime-corpus.ts
// owns their chunk projection). They are opt-in: the default walker stays
// model-package-only so existing index runs are unchanged.
export const RUNTIME_PACKAGE_PIPELINE = 'runtime-capture-v1';
const DEFAULT_PACKAGE_PIPELINES = [MODEL_PACKAGE_PIPELINE];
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

// M-K5 package walker: a package root carries manifest.json whose pipeline is one
// of `pipelines` (default 'model-package-v1', e.g. analyzed/erp-annotations).
// Manifest-less half-built dirs skip naturally; package roots are never descended
// into, the same rule walkDocs applies to document roots.
export async function readManifest(
  dir: string,
  pipelines: readonly string[] = DEFAULT_PACKAGE_PIPELINES,
): Promise<Record<string, any> | null> {
  let raw;
  try {
    raw = await readFile(path.join(dir, 'manifest.json'), 'utf8');
  } catch {
    return null;
  }
  try {
    const manifest = JSON.parse(raw);
    if (!manifest || !pipelines.includes(String(manifest.pipeline))) return null;
    return manifest as Record<string, any>;
  } catch {
    return null;
  }
}

export async function* walkPackages(
  root: string,
  {
    minDepth = 0,
    maxDepth = 6,
    pipelines = DEFAULT_PACKAGE_PIPELINES,
  }: { minDepth?: number; maxDepth?: number; pipelines?: readonly string[] } = {},
): AsyncGenerator<{ dir: string; manifest: Record<string, any> }, void, undefined> {
  if (!existsSync(root)) return;
  if (minDepth <= 0 && existsSync(path.join(root, 'manifest.json'))) {
    const manifest = await readManifest(root, pipelines);
    if (manifest) yield { dir: root, manifest };
    return;
  }
  yield* recPackages(root, 1, maxDepth, pipelines);
}

async function* recPackages(
  dir: string,
  depth: number,
  maxDepth: number,
  pipelines: readonly string[],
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
      const manifest = await readManifest(p, pipelines);
      if (manifest) yield { dir: p, manifest };
      // package root found: do not descend further
    } else {
      yield* recPackages(p, depth + 1, maxDepth, pipelines);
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

// mk5b: orm package chunkers. One orm entity = one FTS5 chunk; keywords keep the
// machine-filterable ids (entity full name, short name, module, table), the text
// body carries the field/dict/relation summary so free-text search hits them too.
const shortEntityName = (name: string) => name.split('.').pop() || name;

export function ormEntityChunk(
  entity: Record<string, any>,
  module: string,
  ord: number,
): Record<string, any> {
  const fields: any[] = entity.fields || [];
  const relations: any[] = entity.relations || [];
  const dictFields = fields.filter((f) => f.dict);
  const name = String(entity.name || '');
  const fieldLines = fields.map(
    (f) =>
      `${f.mandatory ? '* ' : ''}${f.name}${f.displayName ? ` (${f.displayName})` : ''} ${f.stdSqlType || f.stdDomain || ''}${
        f.dict ? ` dict:${f.dict}` : ''
      }`,
  );
  const relationLines = relations.map(
    (r) => `${r.kind} ${r.name} -> ${r.ref}${r.fk ? ' (fk)' : ''}`,
  );
  return {
    chapterFile: name,
    kind: 'orm-entity',
    ord,
    title: `orm-entity: ${shortEntityName(name)}`,
    summary: `${module} · ${entity.tableName || ''} · ${fields.length} field(s) · ${relations.length} relation(s)${
      dictFields.length ? ` · ${dictFields.length} dict-bound` : ''
    }`,
    keywords: [name, shortEntityName(name), module, String(entity.tableName || '')].filter(Boolean),
    pages: [],
    breadcrumb: ['erp-orm', `${module}.json`],
    text: [
      `entity: ${name}${entity.displayName ? ` (${entity.displayName})` : ''} table=${entity.tableName || ''} pk=${entity.primaryKey || ''}`,
      `module: ${module}`,
      `fields (${fields.length}):`,
      ...fieldLines.map((l) => `  ${l}`),
      ...relationLines.map((l) => `relation ${l}`),
      `source: ${entity.source?.file || ''}`,
    ].join('\n'),
  };
}

// mk5b: per-entity MC aggregation. consistency-report.json findings stay grouped
// per check id (MC-01..MC-05); each finding's entity comes off its backlinks. The
// aggregate rides inside the entityArtifact chunk text instead of one-chunk-per-finding.
export function mcAggregateByEntity(
  report: Record<string, any>,
): Map<string, { total: number; codes: Record<string, number> }> {
  const out = new Map<string, { total: number; codes: Record<string, number> }>();
  const bump = (entity: string, code: string) => {
    const agg = out.get(entity) ?? { total: 0, codes: {} };
    agg.total += 1;
    agg.codes[code] = (agg.codes[code] ?? 0) + 1;
    out.set(entity, agg);
  };
  for (const findings of Object.values(report.findings ?? {})) {
    if (!Array.isArray(findings)) continue;
    for (const f of findings) {
      for (const b of (f.backlinks || []).filter((b: any) => b.entity))
        bump(String(b.entity), String(f.code || f.severity || 'finding'));
    }
  }
  return out;
}

// mk5b: model package chunkers. One entityArtifact (meta/view/biz triple) = one chunk;
// the MC aggregate for the entity is appended to the chunk text. consistency-report.json
// is optional (missing report -> empty aggregate), per-module JSONs are not.
export function modelArtifactChunk(
  artifact: Record<string, any>,
  module: string,
  ord: number,
  mc: { total: number; codes: Record<string, number> } = { total: 0, codes: {} },
): Record<string, any> {
  const entity = String(artifact.entity || '');
  const meta = artifact.meta;
  const view = artifact.view;
  const biz = artifact.biz;
  const metaLines = (meta?.fields || []).map(
    (f: any) =>
      `${f.name}${f.displayName ? ` (${f.displayName})` : ''} ${f.type || ''}${f.dict ? ` dict:${f.dict}` : ''}`,
  );
  const viewLines = [
    ...(view?.grids || []).flatMap((g: any) =>
      (g.cols || []).map((c: any) => `grid ${g.id} col ${c.id}${c.label ? ` (${c.label})` : ''}`),
    ),
    ...(view?.forms || []).flatMap((fm: any) =>
      (fm.fields || []).map(
        (fd: any) => `form ${fm.id} field ${fd.name}${fd.label ? ` (${fd.label})` : ''}`,
      ),
    ),
  ];
  const bizLines = (biz?.actions || []).map(
    (a: any) => `${a.kind} ${a.name}(${(a.args || []).map((x: any) => x.name).join(', ')})`,
  );
  const mcLine =
    mc.total > 0
      ? `model-consistency: ${mc.total} finding(s), top codes: ${Object.entries(mc.codes)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([c, n]) => `${c}=${n}`)
          .join(', ')}`
      : 'model-consistency: 0 findings';
  return {
    chapterFile: entity,
    kind: 'model-artifact',
    ord,
    title: `model-artifact: ${shortEntityName(entity)}`,
    summary: `${module} · ${artifact.bizObj || ''} · meta/view/biz=${meta ? 1 : 0}/${view ? 1 : 0}/${biz ? 1 : 0} · MC ${mc.total} finding(s)`,
    keywords: [entity, shortEntityName(entity), module, String(artifact.bizObj || '')].filter(
      Boolean,
    ),
    pages: [],
    breadcrumb: ['erp-model', `${module}.json`],
    text: [
      `entityArtifact: ${entity} (bizObj ${artifact.bizObj || ''}, module ${module})`,
      meta
        ? `xmeta ${meta.entityName || entity} pk=${meta.primaryKey || ''}, fields (${metaLines.length}):`
        : 'xmeta: absent',
      ...metaLines.map((l: string) => `  ${l}`),
      view ? `view fields/grids/forms (${viewLines.length}):` : 'view: absent',
      ...viewLines.slice(0, 40).map((l: string) => `  ${l}`),
      biz ? `biz actions (${bizLines.length}):` : 'biz: absent',
      ...bizLines.map((l: string) => `  ${l}`),
      mcLine,
    ].join('\n'),
  };
}

async function readJsonIn(dir: string, file: string): Promise<any> {
  return JSON.parse(await readFile(path.join(dir, file), 'utf8'));
}

// mk5b: package chunk projections for packageKind 'orm' / 'model'. Missing or
// corrupt per-module JSONs throw — index.ts counts the package as failed (same
// semantics as a failed annotations.json).
export async function ormPackageChunks(dir: string, manifest: Record<string, any>): Promise<any[]> {
  const files: any[] = Array.isArray(manifest.files) ? manifest.files : [];
  const chunks: any[] = [];
  let ord = 0;
  for (const f of files) {
    const module =
      f.module ??
      String(f.file || '')
        .split('/')[0]
        .replace(/^module-/, '');
    const pkg = await readJsonIn(dir, `${module}.json`);
    if (!pkg || !Array.isArray(pkg.entities)) throw new Error(`${module}.json has no entities[]`);
    for (const entity of pkg.entities) chunks.push(ormEntityChunk(entity, module, ord++));
  }
  return chunks;
}

export async function modelPackageChunks(
  dir: string,
  manifest: Record<string, any>,
): Promise<any[]> {
  const modules = [
    ...new Set(
      Object.keys(manifest.files ?? {}).map((k) => k.split('/')[0].replace(/^module-/, '')),
    ),
  ].sort();
  const indexes = await readJsonIn(dir, 'indexes.json');
  const bizObjsByEntity: Record<string, string[]> = {};
  for (const [bizObj, entity] of Object.entries(indexes.bizObjToEntity ?? {}))
    (bizObjsByEntity[String(entity)] ??= []).push(bizObj);
  const moduleData: Record<string, any> = {};
  for (const module of modules) moduleData[module] = await readJsonIn(dir, `${module}.json`);
  let mc = new Map<string, { total: number; codes: Record<string, number> }>();
  try {
    mc = mcAggregateByEntity(await readJsonIn(dir, 'consistency-report.json'));
  } catch {
    /* consistency report optional: missing report -> empty per-entity aggregates */
  }
  const chunks: any[] = [];
  let ord = 0;
  for (const [entity, paths] of Object.entries(indexes.entityArtifacts ?? {})) {
    const module = indexes.entityToModule?.[entity];
    if (!module || !moduleData[module])
      throw new Error(`no per-module JSON for entity ${entity} (module ${module})`);
    for (const bizObj of bizObjsByEntity[entity] ?? []) {
      chunks.push(
        modelArtifactChunk(
          {
            entity,
            bizObj,
            paths,
            meta: moduleData[module].meta?.[bizObj],
            view: moduleData[module].view?.[bizObj],
            biz: moduleData[module].biz?.[bizObj],
          },
          module,
          ord++,
          mc.get(entity),
        ),
      );
    }
  }
  if (!chunks.length)
    throw new Error('no entityArtifacts indexed (indexes.json entityArtifacts empty)');
  return chunks;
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
