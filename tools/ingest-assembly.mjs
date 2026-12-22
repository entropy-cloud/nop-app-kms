#!/usr/bin/env node
/**
 * ingest-assembly.mjs — nop-app-erp assembly surface → normalized JSON knowledge package.
 *
 * Zero-dependency flat script (checker-family convention, sibling of ingest-config/model/orm).
 * Reads the erp checkout read-only (never target/, never _dump/) and emits a `model-package-v1`
 * package with `packageKind: 'assembly'`:
 *   <output>/manifest.json  — tool, input, generatedAt, status, per-file sha256, totals, diagnostics
 *   <output>/beans.json     — beans files with x:extends/imports/recursive bean declarations
 *   <output>/xlib.json      — xlib tags with attrs (source scripts are never read)
 *   <output>/tasks.json     — task.xml inventory (empty on the erp checkout)
 *   <output>/actions.json   — every declared biz action + the full 368-entity byEntity projection
 *   <output>/indexes.json    — entityToBeans / actionToBeans / beanToDependents /
 *                             interfaceToImpls / beanIdToDeclarations / entityGeneration
 *
 * Beans (pinned): every `*.beans.xml` outside target/_dump is read; ALL descendants of <beans>
 * are walked (not only direct children), so anonymous nested beans are kept. A bean without an
 * id gets the synthetic id `anonymous:<file>:<line>` and `anonymous: true`. Cross-file duplicate
 * bean ids keep every declaration (diagnostic, never a silent pick).
 *
 * Reference resolution (pinned, replaces a /nop/ prefix guess) for every import / x:extends:
 *   super              → base-layer
 *   /nop/...           → platform
 *   relative path      → resolved (target file in the collected set) | missing
 *   other absolute     → external
 * Only `missing` is a problem; base-layer / platform are normal layering, external is outside
 * the checkout. All four are diagnostics (exit 0), never errors.
 *
 * Joins (pinned): exact, dot-boundary-anchored name matching only. Every edge carries
 * `epistemic: measured | heuristic` and `matchKind`; a heuristic is never reported as measured.
 * `biz-obj-name` is measured (explicit property value); id/class/interface conventions are
 * heuristic. Prefix pairs (ErpAstAsset vs ErpAstAssetCategory) are excluded by the anchoring.
 *
 * Severity (pinned):
 *   error       exit 1; package still written with manifest.status='violations'
 *   diagnostic  exit 0; recorded in manifest.diagnostics
 *   info        exit 0; count summary
 *
 * CLI:
 *   node tools/ingest-assembly.mjs [--input <erp-root>] [--output <dir>] [--verify]
 *   node tools/ingest-assembly.mjs --self-test
 *   node tools/ingest-assembly.mjs --output <dir> --verify        # verify an existing package only
 * Exit codes: 0 complete · 1 error-level violation · 2 usage/IO.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseXmlLoose, XNode } from './xml-loose.mjs';

export const TOOL = { name: 'ingest-assembly', version: '1.0.0' };
export const PIPELINE_ID = 'model-package-v1';
export const PACKAGE_KIND = 'assembly';
export const DEFAULT_INPUT = '/Volumes/data2/app/nop-app-erp';
export const DEFAULT_OUTPUT = 'analyzed/erp-assembly';
/** The five payload files; manifest.json lists them and is verified against them. */
export const PACKAGE_FILES = ['actions.json', 'beans.json', 'indexes.json', 'tasks.json', 'xlib.json'];
export const ALL_PACKAGE_FILES = [...PACKAGE_FILES, 'manifest.json'].sort();
export const EPISTEMIC_MEASURED = 'measured';
export const EPISTEMIC_HEURISTIC = 'heuristic';
export const ACTION_TAGS = new Set(['mutation', 'query', 'transaction']);
export const TASK_NOTE_EMPTY = 'task-orchestration-absent';
export const TASK_NOTE_PRESENT = 'task-orchestration-present';
const MANIFEST_TOTAL_KEYS = [
  'beansFiles', 'beansMain', 'beansTest', 'beanDeclarations', 'uniqueBeanIds', 'anonymousBeans',
  'beanProperties', 'imports', 'importResolved', 'importMissing', 'xextends', 'xextendsBaseLayer',
  'xextendsPlatform', 'iocTypes', 'iocTypeExpressions', 'xlibFiles', 'xlibTags', 'xlibDescriptions',
  'taskFiles', 'taskEntries', 'xbizFiles', 'entities', 'declaredActions', 'entitiesWithActions',
  'entityGeneration', 'entityToBeans', 'actionToBeans', 'beanToDependents', 'interfaceToImpls',
  'beanIdToDeclarations', 'diagnosticsError', 'diagnosticsDiagnostic',
];
const SEVERITY_ORDER = { error: 0, diagnostic: 1, info: 2 };

export class IngestError extends Error {
  constructor(message, loc) {
    super(loc ? `${loc}: ${message}` : message);
    this.name = 'IngestError';
  }
}

class UsageError extends Error {}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export function sortedClone(value) {
  if (Array.isArray(value)) return value.map(sortedClone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).filter((k) => value[k] !== undefined).sort()) out[k] = sortedClone(value[k]);
    return out;
  }
  return value;
}

const jsonText = (value) => `${JSON.stringify(sortedClone(value), null, 2)}\n`;
const uniqueSorted = (items) => [...new Set(items)].sort();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Module id from a repo-relative path: module-<id>/... else the first path segment. */
export const moduleOfPath = (rel) => {
  const m = String(rel).match(/(?:^|\/)module-([^/]+)\//);
  return m ? m[1] : String(rel).split('/')[0] || 'unknown';
};

export const sourceScopeOf = (rel) => (String(rel).includes('/src/test/') ? 'test' : 'main');

/** Dot-boundary anchoring: `ErpAstAsset` matches `...IErpAstAssetBiz`, never `...ErpAstAssetCategoryBiz`. */
export const anchoredSuffix = (value, suffix) => {
  const v = String(value ?? '');
  const s = String(suffix);
  return v === s || v.endsWith(`.${s}`);
};

/** xbiz entity identity is structural: .../model/<Entity>/<file>.xbiz → <Entity>. */
export const xbizEntityOf = (rel) => {
  const m = String(rel).match(/\/model\/([^/]+)\/[^/]+\.xbiz$/);
  return m ? m[1] : null;
};

/** bizObj = xbiz file name without the leading `_` (ingest-model convention). */
export const bizObjOfXbiz = (rel) => path.posix.basename(String(rel), '.xbiz').replace(/^_/, '');

/* ------------------------------------------------------------------ *
 * File collection (read-only; target/ and _dump/ are never sources)
 * ------------------------------------------------------------------ */

export function walkDir(root, onFile) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => cmp(a.name, b.name));
    for (const e of entries) {
      if (e.name === 'target' || e.name === '_dump' || e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(abs);
      else if (e.isFile()) onFile(abs);
    }
  }
}

/** Collect every input family this tool reads. Paths are repo-relative and sorted. */
export function collectInputs(inputRoot) {
  const out = { beans: [], xlib: [], tasks: [], xbiz: [] };
  const rel = (abs) => path.relative(inputRoot, abs).split(path.sep).join('/');
  walkDir(inputRoot, (abs) => {
    const r = rel(abs);
    const base = path.posix.basename(r);
    if (base.endsWith('.beans.xml')) out.beans.push(r);
    else if (base.endsWith('.xlib')) out.xlib.push(r);
    else if (base === 'task.xml') out.tasks.push(r);
    else if (base.endsWith('.xbiz')) out.xbiz.push(r);
  });
  for (const k of Object.keys(out)) out[k] = uniqueSorted(out[k]);
  return out;
}

/* ------------------------------------------------------------------ *
 * XML helpers
 * ------------------------------------------------------------------ */

function parseXml(rel, text) {
  try {
    return parseXmlLoose(text);
  } catch (e) {
    throw new IngestError(`XML parse error: ${e.message}`, rel);
  }
}

/** Depth-first descendants in document order (never the node itself). */
export function* descendants(node) {
  for (const child of node.elements()) {
    yield child;
    yield* descendants(child);
  }
}

/* ------------------------------------------------------------------ *
 * Beans assembly graph
 * ------------------------------------------------------------------ */

/**
 * Classify one import / x:extends target against the collected VFS file set.
 * Pinned: super → base-layer; /nop/ → platform; relative → resolved|missing;
 * other absolute → external.
 *
 * Relative resources resolve in the VFS namespace, not the physical checkout: the
 * erp modules each contribute a slice of one `_vfs/` tree, so `erp/aps/beans/_dao.beans.xml`
 * is provided by `module-aps/erp-aps-dao` even though the importing file lives under
 * `module-aps/erp-aps-service`. VFS resolution is many-to-one (delta/test copies share a
 * path), so every provider is recorded. Files outside a `_vfs/` segment fall back to a
 * physical sibling resolution.
 */
export function makeReferenceIndex(files) {
  const byVfs = new Map();
  const physical = new Set(files);
  for (const f of files) {
    const v = vfsPathOf(f);
    if (v === null) continue;
    (byVfs.get(v) ?? byVfs.set(v, []).get(v)).push(f);
  }
  for (const list of byVfs.values()) list.sort();
  return { byVfs, physical };
}

export const vfsPathOf = (rel) => {
  const s = String(rel);
  const i = s.indexOf('/_vfs/');
  return i < 0 ? null : s.slice(i + '/_vfs/'.length);
};

export function classifyReference(resource, declFile, index) {
  const res = String(resource);
  if (res === 'super') return { resource: res, resolution: 'base-layer' };
  if (res.startsWith('/nop/')) return { resource: res, resolution: 'platform' };
  if (res.startsWith('/')) return { resource: res, resolution: 'external' };
  const base = vfsPathOf(declFile);
  if (base !== null) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(base), res));
    const matches = index.byVfs.get(target);
    if (matches?.length) return { resource: res, resolution: 'resolved', targetFiles: matches };
  }
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(String(declFile)), res));
  if (index.physical.has(target)) return { resource: res, resolution: 'resolved', targetFiles: [target] };
  return { resource: res, resolution: 'missing' };
}

const REFERENCE_CODE = {
  'base-layer': 'reference-base-layer',
  platform: 'reference-platform',
  external: 'reference-external',
  missing: 'reference-missing',
};

function referenceDiagnostics(ref, file, line) {
  const code = REFERENCE_CODE[ref.resolution];
  if (!code) return [];
  const detail =
    ref.resolution === 'missing'
      ? `relative resource "${ref.resource}" does not resolve to a collected file`
      : `resource "${ref.resource}" is ${ref.resolution}`;
  return [{ severity: 'diagnostic', code, message: detail, file, line }];
}

function parseBeanElement(el, file) {
  const rawId = el.attr('id');
  const iocType = el.attr('ioc:type') ?? null;
  return {
    id: rawId ?? `anonymous:${file}:${el.line}`,
    anonymous: rawId === undefined,
    class: el.attr('class') ?? null,
    iocType,
    iocTypeExpression: iocType !== null && iocType.startsWith('@'),
    primary: el.attr('primary') === 'true',
    lazyInit: el.attr('lazy-init') === 'true',
    parent: el.attr('parent'),
    properties: el.elements('property').map((p) => ({
      name: p.attr('name') ?? null,
      value: p.attr('value'),
      ref: p.attr('ref'),
      injectType: p.attr('ioc:type'),
    })),
    line: el.line,
  };
}

/** Parse one beans file. Recursive: every descendant of <beans> is a bean candidate. */
export function parseBeansFile(relFile, text, referenceIndex) {
  const root = parseXml(relFile, text);
  if (root.tag !== 'beans') throw new IngestError(`root element <${root.tag}>, expected <beans>`, relFile);
  const imports = [];
  const beans = [];
  for (const el of descendants(root)) {
    if (el.tag === 'import') imports.push(classifyReference(el.attr('resource') ?? '', relFile, referenceIndex));
    else if (el.tag === 'bean') beans.push(parseBeanElement(el, relFile));
  }
  const xextendsRaw = root.attr('x:extends');
  return {
    file: relFile,
    xextends: xextendsRaw === undefined ? undefined : classifyReference(xextendsRaw, relFile, referenceIndex),
    imports,
    sourceScope: sourceScopeOf(relFile),
    beans,
  };
}

/** Flatten a beans.json document into bean records carrying their declaring file. */
export function allBeanRecords(beansDoc) {
  const out = [];
  for (const f of beansDoc?.files ?? []) {
    for (const b of f?.beans ?? []) out.push({ ...b, file: f.file });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * xlib inventory (tag/attr/description only; <source> scripts are never read)
 * ------------------------------------------------------------------ */

export function parseXlibFile(relFile, text, referenceIndex) {
  const root = parseXml(relFile, text);
  if (root.tag !== 'lib') throw new IngestError(`root element <${root.tag}>, expected <lib>`, relFile);
  const tags = [];
  for (const el of descendants(root)) {
    if (el.tag !== 'tags') continue;
    for (const tag of el.elements()) {
      const desc = tag.elements('description')[0];
      tags.push({
        name: tag.tag,
        description: desc === undefined ? undefined : desc.texts().trim(),
        attrs: tag.elements('attr').map((a) => ({
          name: a.attr('name') ?? null,
          // nop xlib declares required attrs as required="true"; accept the mandatory spelling too
          mandatory: a.attr('mandatory') === 'true' || a.attr('required') === 'true',
        })),
        file: relFile,
        line: tag.line,
      });
    }
  }
  const xextendsRaw = root.attr('x:extends');
  return {
    file: relFile,
    xextends: xextendsRaw === undefined ? undefined : classifyReference(xextendsRaw, relFile, referenceIndex),
    tags,
  };
}

/* ------------------------------------------------------------------ *
 * task.xml inventory
 * ------------------------------------------------------------------ */

export function parseTaskFile(relFile, text) {
  const root = parseXml(relFile, text);
  const entries = [];
  if (root.tag === 'task') {
    if (root.attr('name') !== undefined) entries.push({ file: relFile, tag: root.tag, name: root.attr('name'), line: root.line });
    for (const el of descendants(root)) {
      if (el.attr('name') === undefined) continue;
      entries.push({ file: relFile, tag: el.tag, name: el.attr('name'), line: el.line });
    }
  }
  return { file: relFile, tag: root.tag, entries };
}

/* ------------------------------------------------------------------ *
 * biz action inventory (736 source xbiz → entity identity + declared actions)
 * ------------------------------------------------------------------ */

export function parseXbizFile(relFile, text) {
  const root = parseXml(relFile, text);
  if (root.tag !== 'biz') throw new IngestError(`root element <${root.tag}>, expected <biz>`, relFile);
  const entityNames = [];
  let genForEntity = false;
  const actions = [];
  const scan = (node) => {
    for (const el of node.elements()) {
      if (el.tag === 'biz-gen:DefaultBizGenExtends' && el.attr('forEntity') === 'true') genForEntity = true;
      const en = el.attr('entityName');
      if (en !== undefined) entityNames.push(en);
      if (el.tag === 'actions') {
        for (const a of el.elements()) {
          if (!ACTION_TAGS.has(a.tag)) continue;
          const permissions = uniqueSorted(
            a.elements('auth').flatMap((x) => String(x.attr('permissions') ?? '').split(/\s+/).filter(Boolean)),
          );
          actions.push({
            name: a.attr('name') ?? null,
            kind: a.tag,
            permissions,
            argCount: a.elements('arg').length,
            line: a.line,
          });
        }
      }
      scan(el);
    }
  };
  scan(root);
  return {
    file: relFile,
    entity: xbizEntityOf(relFile),
    bizObj: bizObjOfXbiz(relFile),
    xextends: root.attr('x:extends') ?? null,
    sourceScope: sourceScopeOf(relFile),
    entityNames: uniqueSorted(entityNames),
    genForEntity,
    actions,
  };
}

/**
 * Follow x:extends inside the collected xbiz set (relative, recursive, cycle-safe).
 * A target outside the set is an `external-xbiz-extends` diagnostic, never a stop.
 */
export function followXbizExtends(relFile, byFile, diagnostics, cache = new Map()) {
  if (cache.has(relFile)) return cache.get(relFile);
  const chain = [];
  const seen = new Set();
  let cur = relFile;
  while (cur) {
    if (seen.has(cur)) {
      diagnostics.push({ severity: 'diagnostic', code: 'xbiz-extends-cycle', message: `x:extends cycle at ${cur}`, file: cur });
      break;
    }
    seen.add(cur);
    chain.push(cur);
    const ext = byFile.get(cur)?.xextends;
    if (!ext) break;
    const target = ext.startsWith('/') ? ext : path.posix.normalize(path.posix.join(path.posix.dirname(cur), ext));
    if (!byFile.has(target)) {
      diagnostics.push({
        severity: 'diagnostic',
        code: 'external-xbiz-extends',
        message: `x:extends="${ext}" does not resolve inside the collected xbiz set`,
        file: cur,
      });
      break;
    }
    cur = target;
  }
  cache.set(relFile, chain);
  return chain;
}

/* ------------------------------------------------------------------
 * Assembly surface aggregation
 * ------------------------------------------------------------------ */

const dedupeSorted = (entries, keyOf) => {
  const seen = new Map();
  for (const e of entries) seen.set(keyOf(e), e);
  return [...seen.values()].sort((a, b) => cmp(keyOf(a), keyOf(b)));
};

/**
 * Build the whole in-memory surface from parsed records. Pure over the given inputs; every
 * map is iterated in sorted order so the rendered package is byte-stable.
 */
export function buildAssemblySurface({ beansFiles, xlibLibs, taskFiles, xbizRecords }) {
  const diagnostics = [];

  // ---- beans ----
  for (const f of beansFiles) {
    for (const d of referenceDiagnostics(f.xextends ?? {}, f.file, 1).concat(f.imports.flatMap((i) => referenceDiagnostics(i, f.file, undefined)))) {
      diagnostics.push(d);
    }
    for (const b of f.beans) {
      if (b.anonymous) {
        diagnostics.push({ severity: 'diagnostic', code: 'anonymous-bean', message: `bean without id recorded as ${b.id}`, file: f.file, line: b.line });
      }
    }
  }
  const allBeans = beansFiles.flatMap((f) => f.beans.map((b) => ({ ...b, file: f.file })));
  const byId = new Map();
  for (const b of allBeans) (byId.get(b.id) ?? byId.set(b.id, []).get(b.id)).push(b);
  for (const [id, decls] of [...byId].sort((a, b) => cmp(a[0], b[0]))) {
    if (decls.length < 2) continue;
    const where = decls.map((d) => `${d.file}:${d.line}`).join(', ');
    for (const d of decls) {
      diagnostics.push({
        severity: 'diagnostic',
        code: 'duplicate-bean-id',
        message: `bean id ${id} declared ${decls.length} times (${where}); every declaration kept`,
        file: d.file,
        line: d.line,
      });
    }
  }
  const withinFile = new Map();
  for (const b of allBeans) {
    const k = `${b.file}\u0000${b.id}`;
    if (withinFile.has(k)) {
      diagnostics.push({ severity: 'error', code: 'duplicate-record-id', message: `bean ${b.id} declared twice in one file`, file: b.file, line: b.line });
    }
    withinFile.set(k, true);
  }

  // ---- xlib ----
  for (const lib of xlibLibs) {
    for (const d of referenceDiagnostics(lib.xextends ?? {}, lib.file, 1)) diagnostics.push(d);
  }

  // ---- entities (canonical = path), identity and generation ----
  const byFile = new Map(xbizRecords.map((r) => [r.file, r]));
  const chainCache = new Map();
  for (const rec of xbizRecords) rec.chain = followXbizExtends(rec.file, byFile, diagnostics, chainCache);
  const entities = uniqueSorted(xbizRecords.map((r) => r.entity).filter(Boolean));
  const entityMeta = new Map();
  for (const entity of entities) {
    const records = xbizRecords.filter((r) => r.entity === entity);
    const names = uniqueSorted(records.flatMap((r) => r.chain.flatMap((c) => byFile.get(c)?.entityNames ?? [])));
    const matching = names.filter((n) => n.split('.').pop() === entity);
    const mismatching = names.filter((n) => n.split('.').pop() !== entity);
    for (const n of mismatching) {
      diagnostics.push({
        severity: 'diagnostic',
        code: 'entity-identity-conflict',
        message: `entityName ${n} does not end with the path entity ${entity}; canonical stays the path value`,
        file: records[0]?.file,
      });
    }
    if (matching.length > 1) {
      diagnostics.push({
        severity: 'diagnostic',
        code: 'entity-identity-conflict',
        message: `entity ${entity} has ${matching.length} distinct entityName values (${matching.join(', ')}); entityFqcn left unset`,
        file: records[0]?.file,
      });
    }
    entityMeta.set(entity, {
      entityFqcn: matching.length === 1 ? matching[0] : null,
      generation: records.some((r) => r.chain.some((c) => byFile.get(c)?.genForEntity)) ? 'gen-extends-standard' : null,
    });
  }

  // ---- actions ----
  const actions = [];
  for (const rec of xbizRecords) {
    for (const a of rec.actions) {
      if (rec.entity === null) {
        diagnostics.push({ severity: 'diagnostic', code: 'action-entity-null', message: `action ${a.name ?? '(no name)'} has no /model/<Entity>/ path`, file: rec.file, line: a.line });
      }
      if (a.name === null) {
        diagnostics.push({ severity: 'diagnostic', code: 'action-without-name', message: `a <${a.kind}> action declares no name`, file: rec.file, line: a.line });
      }
      actions.push({
        entity: rec.entity,
        bizObj: rec.bizObj,
        name: a.name,
        kind: a.kind,
        permissions: a.permissions,
        argCount: a.argCount,
        file: rec.file,
        line: a.line,
        sourceScope: rec.sourceScope,
        presence: 'declared',
      });
    }
  }
  actions.sort((a, b) => cmp(a.entity ?? '', b.entity ?? '') || cmp(a.name ?? '', b.name ?? '') || cmp(a.file, b.file) || a.line - b.line || cmp(a.kind, b.kind));

  const byEntity = {};
  for (const entity of entities) {
    byEntity[entity] = {
      actions: uniqueSorted(actions.filter((a) => a.entity === entity && a.name !== null).map((a) => a.name)),
      generation: entityMeta.get(entity)?.generation ?? null,
    };
  }

  // ---- join indexes (exact, anchored; every edge labelled) ----
  const beanIds = new Set(allBeans.map((b) => b.id));
  const beanById = new Map();
  for (const b of allBeans) if (!beanById.has(b.id)) beanById.set(b.id, b);
  const interfaceToDeclarers = new Map();
  for (const b of allBeans) {
    if (!b.iocType || b.iocTypeExpression) continue;
    (interfaceToDeclarers.get(b.iocType) ?? interfaceToDeclarers.set(b.iocType, new Set()).get(b.iocType)).add(b.id);
  }

  const entityToBeans = {};
  for (const entity of entities) {
    const entries = [];
    for (const b of allBeans) {
      if (b.properties.some((p) => p.name === 'bizObjName' && p.value === entity)) {
        entries.push({ bean: b.id, matchKind: 'biz-obj-name', epistemic: EPISTEMIC_MEASURED });
      }
      if (b.id === `biz_${entity}`) entries.push({ bean: b.id, matchKind: 'proxy-bean-id', epistemic: EPISTEMIC_HEURISTIC });
      if (anchoredSuffix(b.id, `${entity}BizModel`) || (b.class && anchoredSuffix(b.class, `${entity}BizModel`))) {
        entries.push({ bean: b.id, matchKind: 'biz-model-class', epistemic: EPISTEMIC_HEURISTIC });
      }
      if (b.iocType && !b.iocTypeExpression && anchoredSuffix(b.iocType, `I${entity}Biz`)) {
        entries.push({ bean: b.id, matchKind: 'biz-interface', epistemic: EPISTEMIC_HEURISTIC });
      }
    }
    entityToBeans[entity] = dedupeSorted(entries, (e) => `${e.bean}\u0000${e.matchKind}`);
    for (const kind of ['proxy-bean-id', 'biz-model-class', 'biz-interface']) {
      if (!entityToBeans[entity].some((e) => e.matchKind === kind)) {
        diagnostics.push({
          severity: 'diagnostic',
          code: 'heuristic-join-miss',
          message: `entity ${entity} has no ${kind} assembly point`,
        });
      }
    }
  }

  // dependency edges: property ref / injectType / ioc:type → bean id (measured) or
  // → the bean declaring that interface through a non-expression ioc:type (heuristic)
  const edges = [];
  const pushEdge = (from, to, matchKind, epistemic) => {
    if (from === to) return;
    edges.push({ from, to, matchKind, epistemic });
  };
  for (const b of allBeans) {
    for (const p of b.properties) {
      for (const [value, kind] of [[p.ref, 'property-ref'], [p.injectType, 'property-inject-type']]) {
        if (!value) continue;
        if (beanIds.has(value)) pushEdge(b.id, value, kind, EPISTEMIC_MEASURED);
        else for (const d of interfaceToDeclarers.get(value) ?? []) pushEdge(b.id, d, `${kind}-interface`, EPISTEMIC_HEURISTIC);
      }
    }
    if (b.iocType && !b.iocTypeExpression) {
      if (beanIds.has(b.iocType)) pushEdge(b.id, b.iocType, 'ioc-type-bean-id', EPISTEMIC_MEASURED);
      else for (const d of interfaceToDeclarers.get(b.iocType) ?? []) pushEdge(b.id, d, 'ioc-type-interface', EPISTEMIC_HEURISTIC);
    }
  }
  const uniqueEdges = dedupeSorted(edges, (e) => `${e.from}\u0000${e.to}\u0000${e.matchKind}`);
  const beanToDependents = {};
  for (const e of uniqueEdges) (beanToDependents[e.to] ??= []).push(e);

  const implCandidates = allBeans
    .filter((b) => b.class && b.class.split('.').pop().endsWith('Impl'))
    .map((b) => ({ bean: b.id, simple: b.class.split('.').pop().slice(0, -'Impl'.length) }));
  const interfaceToImpls = {};
  for (const iface of uniqueSorted([...interfaceToDeclarers.keys()])) {
    const simple = iface.split('.').pop().replace(/^I/, '');
    const impls = implCandidates
      .filter((c) => c.simple === simple)
      .map((c) => ({ impl: c.bean, matchKind: 'impl-class-name', epistemic: EPISTEMIC_HEURISTIC }));
    if (impls.length) interfaceToImpls[iface] = dedupeSorted(impls, (e) => `${e.impl}\u0000${e.matchKind}`);
  }

  const beanIdToDeclarations = {};
  for (const b of allBeans) (beanIdToDeclarations[b.id] ??= []).push(`${b.file}:${b.line}`);
  for (const id of Object.keys(beanIdToDeclarations)) beanIdToDeclarations[id] = uniqueSorted(beanIdToDeclarations[id]);

  // action → assembly points: direct entity beans (measured when any measured match exists)
  // plus a one-hop of their interfaces / dependencies (always heuristic)
  const actionToBeans = {};
  for (const key of uniqueSorted(entities.flatMap((e) => byEntity[e].actions.map((n) => `${e}.${n}`)))) {
    const entity = key.slice(0, key.lastIndexOf('.'));
    const direct = new Map();
    for (const x of entityToBeans[entity] ?? []) {
      const cur = direct.get(x.bean) ?? { kinds: new Set(), measured: false };
      cur.kinds.add(x.matchKind);
      cur.measured ||= x.epistemic === EPISTEMIC_MEASURED;
      direct.set(x.bean, cur);
    }
    const entries = [];
    for (const [bean, cur] of [...direct.entries()].sort((a, b) => cmp(a[0], b[0]))) {
      entries.push({ bean, via: 'direct', matchKind: [...cur.kinds].sort().join('+'), epistemic: cur.measured ? EPISTEMIC_MEASURED : EPISTEMIC_HEURISTIC });
    }
    const hop = new Map();
    const addHop = (bean, kind) => {
      if (direct.has(bean)) return;
      (hop.get(bean) ?? hop.set(bean, new Set()).get(bean)).add(kind);
    };
    for (const bean of direct.keys()) {
      for (const e of uniqueEdges) if (e.from === bean) addHop(e.to, `${e.matchKind}-one-hop`);
      const rec = beanById.get(bean);
      if (rec?.iocType && !rec.iocTypeExpression) {
        for (const x of interfaceToImpls[rec.iocType] ?? []) addHop(x.impl, 'interface-impl-one-hop');
      }
    }
    for (const [bean, kinds] of [...hop.entries()].sort((a, b) => cmp(a[0], b[0]))) {
      entries.push({ bean, via: 'one-hop', matchKind: [...kinds].sort().join('+'), epistemic: EPISTEMIC_HEURISTIC });
    }
    actionToBeans[key] = entries.sort((a, b) => cmp(a.bean, b.bean) || cmp(a.via, b.via) || cmp(a.matchKind, b.matchKind));
  }

  // a bizObjName with no xbiz entity would silently fall out of every join
  const bizObjNames = uniqueSorted(allBeans.flatMap((b) => b.properties.filter((p) => p.name === 'bizObjName' && p.value).map((p) => p.value)));
  for (const n of bizObjNames) {
    if (!entities.includes(n)) diagnostics.push({ severity: 'diagnostic', code: 'bean-entity-unknown', message: `bizObjName ${n} has no xbiz entity directory` });
  }

  const entityGeneration = {};
  for (const entity of entities) entityGeneration[entity] = byEntity[entity].generation;

  const indexes = { entityGeneration, entityToBeans, actionToBeans, beanToDependents, interfaceToImpls, beanIdToDeclarations };

  // ---- totals ----
  const beansMain = beansFiles.filter((f) => f.sourceScope === 'main').length;
  const imports = beansFiles.flatMap((f) => f.imports);
  const xextends = beansFiles.map((f) => f.xextends).filter(Boolean);
  const iocTypes = allBeans.filter((b) => b.iocType !== null);
  const totals = {
    beansFiles: beansFiles.length,
    beansMain,
    beansTest: beansFiles.length - beansMain,
    beanDeclarations: allBeans.length,
    uniqueBeanIds: byId.size,
    anonymousBeans: allBeans.filter((b) => b.anonymous).length,
    beanProperties: allBeans.reduce((n, b) => n + b.properties.length, 0),
    imports: imports.length,
    importResolved: imports.filter((i) => i.resolution === 'resolved').length,
    importMissing: imports.filter((i) => i.resolution === 'missing').length,
    xextends: xextends.length,
    xextendsBaseLayer: xextends.filter((x) => x.resolution === 'base-layer').length,
    xextendsPlatform: xextends.filter((x) => x.resolution === 'platform').length,
    iocTypes: iocTypes.length,
    iocTypeExpressions: iocTypes.filter((b) => b.iocTypeExpression).length,
    xlibFiles: xlibLibs.length,
    xlibTags: xlibLibs.reduce((n, l) => n + l.tags.length, 0),
    xlibDescriptions: xlibLibs.reduce((n, l) => n + l.tags.filter((t) => t.description !== undefined).length, 0),
    taskFiles: taskFiles.length,
    taskEntries: taskFiles.reduce((n, t) => n + t.entries.length, 0),
    xbizFiles: xbizRecords.length,
    entities: entities.length,
    declaredActions: actions.length,
    entitiesWithActions: entities.filter((e) => byEntity[e].actions.length).length,
    entityGeneration: Object.keys(entityGeneration).length,
    entityToBeans: Object.values(entityToBeans).filter((v) => v.length).length,
    actionToBeans: Object.keys(actionToBeans).length,
    beanToDependents: Object.keys(beanToDependents).length,
    interfaceToImpls: Object.keys(interfaceToImpls).length,
    beanIdToDeclarations: Object.keys(beanIdToDeclarations).length,
    diagnosticsError: 0,
    diagnosticsDiagnostic: 0,
  };

  return {
    beansFiles,
    xlibLibs,
    tasks: {
      files: taskFiles.map((t) => t.file),
      entries: taskFiles.flatMap((t) => t.entries),
      note: taskFiles.length ? TASK_NOTE_PRESENT : TASK_NOTE_EMPTY,
    },
    actions: { actions, byEntity },
    indexes,
    totals,
    diagnostics,
  };
}

/* ------------------------------------------------------------------ *
 * Ingest
 * ------------------------------------------------------------------ */

function sortDiagnostics(list) {
  const seen = new Set();
  return list
    .filter((d) => {
      const k = `${d.severity}\u0000${d.code}\u0000${d.file ?? ''}\u0000${d.line ?? ''}\u0000${d.message}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) =>
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9)
      || cmp(a.code, b.code) || cmp(a.file ?? '', b.file ?? '') || (a.line ?? 0) - (b.line ?? 0) || cmp(a.message, b.message));
}

function readRecords(inputRoot, inputs, diagnostics) {
  const abs = (rel) => path.join(inputRoot, rel);
  const beansFiles = [];
  const beansIndex = makeReferenceIndex(inputs.beans);
  for (const rel of inputs.beans) {
    try {
      beansFiles.push(parseBeansFile(rel, fs.readFileSync(abs(rel), 'utf8'), beansIndex));
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'beans-parse-failed', message: `beans source read/parse failed: ${e.message}`, file: rel });
    }
  }
  const xlibLibs = [];
  const xlibIndex = makeReferenceIndex(inputs.xlib);
  for (const rel of inputs.xlib) {
    try {
      xlibLibs.push(parseXlibFile(rel, fs.readFileSync(abs(rel), 'utf8'), xlibIndex));
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'xlib-parse-failed', message: `xlib source read/parse failed: ${e.message}`, file: rel });
    }
  }
  const taskFiles = [];
  for (const rel of inputs.tasks) {
    try {
      taskFiles.push(parseTaskFile(rel, fs.readFileSync(abs(rel), 'utf8')));
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'task-parse-failed', message: `task.xml read/parse failed: ${e.message}`, file: rel });
    }
  }
  const xbizRecords = [];
  for (const rel of inputs.xbiz) {
    try {
      xbizRecords.push(parseXbizFile(rel, fs.readFileSync(abs(rel), 'utf8')));
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'xbiz-parse-failed', message: `xbiz source read/parse failed: ${e.message}`, file: rel });
    }
  }
  return { beansFiles, xlibLibs, taskFiles, xbizRecords };
}

/** Full ingest: read the erp checkout and return the in-memory package (not written). */
export function ingestAssembly({ inputRoot, generatedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z') } = {}) {
  if (!inputRoot || !fs.existsSync(inputRoot)) throw new UsageError(`input root not found: ${inputRoot}`);
  if (!fs.statSync(inputRoot).isDirectory()) throw new UsageError(`input root is not a directory: ${inputRoot}`);
  const inputs = collectInputs(inputRoot);
  const diagnostics = [];
  const records = readRecords(inputRoot, inputs, diagnostics);
  const surface = buildAssemblySurface(records);
  diagnostics.push(...surface.diagnostics);
  surface.totals.diagnosticsError = diagnostics.filter((d) => d.severity === 'error').length;
  surface.totals.diagnosticsDiagnostic = diagnostics.filter((d) => d.severity === 'diagnostic').length;
  diagnostics.push({
    severity: 'info',
    code: 'counts',
    message: `totals: ${JSON.stringify(surface.totals)}`,
  });
  return {
    ...surface,
    inputRoot,
    generatedAt,
    diagnostics: sortDiagnostics(diagnostics),
    errorCount: diagnostics.filter((d) => d.severity === 'error').length,
  };
}

/* ------------------------------------------------------------------ *
 * Package assembly / rendering
 * ------------------------------------------------------------------ */

/** Render the six package files as strings. Only manifest.generatedAt is a timestamp. */
export function renderPackage(result) {
  const pkg = {
    'beans.json': jsonText({ files: result.beansFiles }),
    'xlib.json': jsonText({ libs: result.xlibLibs }),
    'tasks.json': jsonText(result.tasks),
    'actions.json': jsonText(result.actions),
    'indexes.json': jsonText(result.indexes),
  };
  const files = Object.keys(pkg).sort().map((p) => ({ path: p, sha256: sha256(pkg[p]), bytes: Buffer.byteLength(pkg[p]) }));
  const manifest = {
    pipeline: PIPELINE_ID,
    packageKind: PACKAGE_KIND,
    tool: TOOL,
    input: result.inputRoot,
    generatedAt: result.generatedAt,
    status: result.errorCount ? 'violations' : 'complete',
    files,
    totals: result.totals,
    diagnostics: result.diagnostics,
  };
  pkg['manifest.json'] = jsonText(manifest);
  return pkg;
}

export function writePackage(outputDir, pkg) {
  fs.mkdirSync(outputDir, { recursive: true });
  for (const name of Object.keys(pkg).sort()) fs.writeFileSync(path.join(outputDir, name), pkg[name]);
}

/* ------------------------------------------------------------------ *
 * --verify: read-only package self-check (never re-reads the erp source)
 * ------------------------------------------------------------------ */

const REQUIRED_MANIFEST_FIELDS = ['pipeline', 'packageKind', 'tool', 'input', 'generatedAt', 'status', 'files', 'totals', 'diagnostics'];
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Validate a written package: manifest schema, file hashes/bytes, record shapes, and
 * indexes-in-package reference integrity. Exit-code contract for the CLI:
 * 0 = no error (diagnostics allowed), 1 = error, 2 = IO.
 */
export function verifyPackage(outputDir) {
  const errors = [];
  const push = (code, message, extra = {}) => errors.push({ code, message, ...extra });
  const manifestPath = path.join(outputDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new UsageError(`package not found: ${manifestPath}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    push('manifest-unparseable', `manifest.json is not valid JSON: ${e.message}`);
    return { ok: false, errors };
  }
  if (!isObject(manifest)) {
    push('manifest-schema', 'manifest.json must be an object');
    return { ok: false, errors };
  }
  for (const f of REQUIRED_MANIFEST_FIELDS) if (manifest[f] === undefined) push('manifest-schema', `manifest is missing "${f}"`);
  if (manifest.pipeline !== PIPELINE_ID) push('manifest-schema', `manifest.pipeline must be "${PIPELINE_ID}"`);
  if (manifest.packageKind !== PACKAGE_KIND) push('manifest-schema', `manifest.packageKind must be "${PACKAGE_KIND}"`);
  if (!isObject(manifest.tool) || manifest.tool.name !== TOOL.name || !isNonEmptyString(manifest.tool.version)) push('manifest-schema', `manifest.tool must be {name:"${TOOL.name}", version}`);
  if (!isNonEmptyString(manifest.input)) push('manifest-schema', 'manifest.input must be a non-empty string');
  if (!isNonEmptyString(manifest.generatedAt)) push('manifest-schema', 'manifest.generatedAt must be a non-empty string');
  if (!['complete', 'violations'].includes(manifest.status)) push('manifest-schema', 'manifest.status must be complete|violations');
  if (!isObject(manifest.totals)) push('manifest-schema', 'manifest.totals must be an object');
  else for (const k of MANIFEST_TOTAL_KEYS) if (typeof manifest.totals[k] !== 'number') push('manifest-schema', `manifest.totals.${k} must be a number`);
  if (!Array.isArray(manifest.diagnostics)) push('manifest-schema', 'manifest.diagnostics must be an array');
  else for (const d of manifest.diagnostics) {
    if (!isObject(d) || !['error', 'diagnostic', 'info'].includes(d.severity) || !isNonEmptyString(d.code) || !isNonEmptyString(d.message)) {
      push('manifest-schema', 'every diagnostic needs severity error|diagnostic|info, code and message');
    }
  }

  const fileEntries = Array.isArray(manifest.files) ? manifest.files : [];
  const declared = new Set(fileEntries.map((f) => f?.path));
  for (const name of PACKAGE_FILES) if (!declared.has(name)) push('manifest-schema', `manifest.files does not list ${name}`);
  const parsed = {};
  for (const entry of fileEntries) {
    if (!isObject(entry) || !isNonEmptyString(entry.path) || !isNonEmptyString(entry.sha256) || typeof entry.bytes !== 'number') {
      push('manifest-schema', 'manifest.files entries need {path, sha256, bytes}');
      continue;
    }
    const abs = path.join(outputDir, entry.path);
    if (!fs.existsSync(abs)) {
      push('missing-package-file', `${entry.path} is listed in manifest.files but missing`, { file: entry.path });
      continue;
    }
    const raw = fs.readFileSync(abs);
    if (sha256(raw) !== entry.sha256) push('file-hash-mismatch', `${entry.path} sha256 differs from manifest`, { file: entry.path });
    if (raw.length !== entry.bytes) push('file-hash-mismatch', `${entry.path} byte length differs from manifest`, { file: entry.path });
    try {
      parsed[entry.path] = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      push('json-unparseable', `${entry.path} is not valid JSON: ${e.message}`, { file: entry.path });
    }
  }

  const beansDoc = parsed['beans.json'];
  const xlibDoc = parsed['xlib.json'];
  const tasksDoc = parsed['tasks.json'];
  const actionsDoc = parsed['actions.json'];
  const idx = parsed['indexes.json'];

  const beanIds = new Set();
  if (!isObject(beansDoc) || !Array.isArray(beansDoc.files)) push('record-schema', 'beans.json needs files[]');
  else for (const f of beansDoc.files) {
    if (!isObject(f) || !isNonEmptyString(f.file) || !Array.isArray(f.beans)) {
      push('record-schema', 'beans.json file records need {file, beans[]}');
      continue;
    }
    const seen = new Set();
    for (const b of f.beans) {
      if (!isObject(b) || !isNonEmptyString(b.id) || typeof b.line !== 'number') {
        push('record-schema', `beans record in ${f.file} needs {id, line}`);
        continue;
      }
      if (seen.has(b.id)) push('duplicate-record-id', `bean ${b.id} declared twice in ${f.file}`, { file: f.file, line: b.line });
      seen.add(b.id);
      beanIds.add(b.id);
      if (typeof b.anonymous !== 'boolean' || !Array.isArray(b.properties)) push('record-schema', `bean ${b.id} needs {anonymous, properties[]}`);
    }
  }

  if (!isObject(xlibDoc) || !Array.isArray(xlibDoc.libs)) push('record-schema', 'xlib.json needs libs[]');
  else for (const lib of xlibDoc.libs) {
    if (!isObject(lib) || !isNonEmptyString(lib.file) || !Array.isArray(lib.tags)) push('record-schema', 'xlib.json lib records need {file, tags[]}');
    else for (const t of lib.tags) {
      if (!isObject(t) || !isNonEmptyString(t.name) || !Array.isArray(t.attrs) || typeof t.line !== 'number') push('record-schema', `xlib tag in ${lib.file} needs {name, attrs[], line}`);
    }
  }

  if (!isObject(tasksDoc) || !Array.isArray(tasksDoc.files) || !Array.isArray(tasksDoc.entries)) push('record-schema', 'tasks.json needs {files[], entries[]}');

  const byEntity = isObject(actionsDoc?.byEntity) ? actionsDoc.byEntity : null;
  const actionKeys = new Set();
  if (!isObject(actionsDoc) || !Array.isArray(actionsDoc.actions) || !byEntity) {
    push('record-schema', 'actions.json needs {actions[], byEntity{}}');
  } else {
    for (const a of actionsDoc.actions) {
      if (!isObject(a) || !isNonEmptyString(a.kind) || !isNonEmptyString(a.file) || typeof a.line !== 'number') {
        push('record-schema', 'action records need {kind, file, line}');
        continue;
      }
      if (a.entity !== null && !isNonEmptyString(a.entity)) push('record-schema', 'action entity must be a string or null');
      if (a.name !== null && !isNonEmptyString(a.name)) push('record-schema', 'action name must be a string or null');
    }
    for (const [entity, rec] of Object.entries(byEntity)) {
      if (!isNonEmptyString(entity) || !isObject(rec) || !Array.isArray(rec.actions)) {
        push('record-schema', `byEntity[${entity}] needs {actions[]}`);
        continue;
      }
      if (rec.generation !== null && rec.generation !== 'gen-extends-standard') push('record-schema', `byEntity[${entity}].generation must be null|gen-extends-standard`);
      for (const name of rec.actions) {
        if (!isNonEmptyString(name)) push('record-schema', `byEntity[${entity}].actions entries must be names`);
        else actionKeys.add(`${entity}.${name}`);
      }
    }
  }

  if (!isObject(idx)) push('record-schema', 'indexes.json must be an object');
  else {
    for (const [entity, entries] of Object.entries(idx.entityToBeans ?? {})) {
      if (!Array.isArray(entries)) { push('index-dangling-reference', `entityToBeans[${entity}] must be an array`); continue; }
      for (const e of entries) {
        if (!isObject(e) || !beanIds.has(e.bean)) push('index-dangling-reference', `entityToBeans[${entity}] bean ${e?.bean} is not in beans.json`);
        if (![EPISTEMIC_MEASURED, EPISTEMIC_HEURISTIC].includes(e?.epistemic)) push('index-dangling-reference', `entityToBeans[${entity}] needs epistemic measured|heuristic`);
        if (!isNonEmptyString(e?.matchKind)) push('index-dangling-reference', `entityToBeans[${entity}] needs a matchKind`);
      }
    }
    for (const [key, entries] of Object.entries(idx.actionToBeans ?? {})) {
      if (!actionKeys.has(key)) push('index-dangling-reference', `actionToBeans key ${key} is not an actions.json action`);
      if (!Array.isArray(entries) || !entries.length) { push('index-dangling-reference', `actionToBeans[${key}] must be a non-empty array`); continue; }
      for (const e of entries) {
        if (!isObject(e) || !beanIds.has(e.bean)) push('index-dangling-reference', `actionToBeans[${key}] bean ${e?.bean} is not in beans.json`);
        if (![EPISTEMIC_MEASURED, EPISTEMIC_HEURISTIC].includes(e?.epistemic)) push('index-dangling-reference', `actionToBeans[${key}] needs epistemic measured|heuristic`);
      }
    }
    for (const [bean, entries] of Object.entries(idx.beanToDependents ?? {})) {
      if (!Array.isArray(entries)) { push('index-dangling-reference', `beanToDependents[${bean}] must be an array`); continue; }
      for (const e of entries) {
        if (!isObject(e) || !beanIds.has(e.from) || !beanIds.has(e.to)) push('index-dangling-reference', `beanToDependents[${bean}] from/to must be bean ids`);
        if (![EPISTEMIC_MEASURED, EPISTEMIC_HEURISTIC].includes(e?.epistemic)) push('index-dangling-reference', `beanToDependents[${bean}] needs epistemic measured|heuristic`);
      }
    }
    for (const [iface, entries] of Object.entries(idx.interfaceToImpls ?? {})) {
      if (!Array.isArray(entries) || !entries.length) { push('index-dangling-reference', `interfaceToImpls[${iface}] must be a non-empty array`); continue; }
      for (const e of entries) {
        if (!isObject(e) || !beanIds.has(e.impl)) push('index-dangling-reference', `interfaceToImpls[${iface}] impl ${e?.impl} is not in beans.json`);
        if (e?.epistemic !== EPISTEMIC_HEURISTIC) push('index-dangling-reference', `interfaceToImpls[${iface}] is naming-based and must be heuristic`);
      }
    }
    for (const [id, locs] of Object.entries(idx.beanIdToDeclarations ?? {})) {
      if (!beanIds.has(id)) push('index-dangling-reference', `beanIdToDeclarations key ${id} is not in beans.json`);
      if (!Array.isArray(locs) || !locs.every(isNonEmptyString)) push('index-dangling-reference', `beanIdToDeclarations[${id}] must be file:line strings`);
    }
    for (const [entity, generation] of Object.entries(idx.entityGeneration ?? {})) {
      if (!byEntity || !(entity in byEntity)) push('index-dangling-reference', `entityGeneration key ${entity} is not in actions.json byEntity`);
      if (generation !== null && generation !== 'gen-extends-standard') push('index-dangling-reference', `entityGeneration[${entity}] must be null|gen-extends-standard`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/* ------------------------------------------------------------------ *
 * Self-test (embedded fixtures, fault injection)
 * ------------------------------------------------------------------ */

const FIXTURE_BEANS_SERVICE = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<beans xmlns:x="/nop/schema/xdsl.xdef" xmlns:ioc="ioc" x:extends="super">',
  '    <import resource="_dao.beans.xml"/>',
  '    <import resource="_absent.beans.xml"/>',
  '    <import resource="/third-party/beans.xml"/>',
  '    <bean id="app.erp.t.service.entity.ErpAstAssetBizModel" ioc:type="@bean:id" ioc:default="true"/>',
  '    <bean id="biz_ErpAstAsset" class="io.nop.biz.proxy.BizProxyFactoryBean"',
  '          ioc:type="app.erp.t.biz.IErpAstAssetBiz" primary="true" lazy-init="true">',
  '        <property name="bizObjName" value="ErpAstAsset"/>',
  '    </bean>',
  '    <bean id="app.erp.t.biz.ErpAstAssetBizImpl" class="app.erp.t.biz.ErpAstAssetBizImpl"/>',
  '    <bean id="app.erp.t.service.entity.ErpAstAssetCategoryBizModel" ioc:type="@bean:id"/>',
  '    <bean id="biz_ErpAstAssetCategory" class="io.nop.biz.proxy.BizProxyFactoryBean"',
  '          ioc:type="app.erp.t.biz.IErpAstAssetCategoryBiz">',
  '        <property name="bizObjName" value="ErpAstAssetCategory"/>',
  '    </bean>',
  '    <bean id="app.erp.t.biz.ErpAstAssetCategoryBizImpl" class="app.erp.t.biz.ErpAstAssetCategoryBizImpl"/>',
  '    <bean id="consumer" class="app.erp.t.Consumer">',
  '        <property name="assetBiz" ref="app.erp.t.biz.ErpAstAssetBizImpl"/>',
  '    </bean>',
  '    <bean id="dupId" class="app.erp.t.Dup"/>',
  '    <bean id="host">',
  '        <property name="rules">',
  '            <list>',
  '                <bean class="app.erp.t.Rule">',
  '                    <property name="code" value="X"/>',
  '                </bean>',
  '            </list>',
  '        </property>',
  '    </bean>',
  '</beans>',
  '',
].join('\n');

const FIXTURE_BEANS_DAO = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<beans xmlns:x="/nop/schema/xdsl.xdef">',
  '    <bean id="dupId" class="app.erp.t.Dup"/>',
  '</beans>',
  '',
].join('\n');

const FIXTURE_BEANS_TEST = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<beans xmlns:x="/nop/schema/xdsl.xdef">',
  '    <bean id="testOnly" class="app.erp.t.TestOnly"/>',
  '</beans>',
  '',
].join('\n');

const FIXTURE_XLIB = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<lib xmlns:x="/nop/schema/xdsl.xdef" x:extends="/nop/web/xlib/control.xlib" x:schema="/nop/schema/xlib.xdef">',
  '    <tags>',
  '        <demo-tag outputMode="xjson">',
  '            <attr name="precision"/>',
  '            <attr name="downloadUrl" type="string" required="true"/>',
  '            <description>demo tag</description>',
  '            <source>XLIB_SOURCE_SENTINEL_DO_NOT_LEAK</source>',
  '        </demo-tag>',
  '    </tags>',
  '</lib>',
  '',
].join('\n');

const FIXTURE_TASK = [
  '<task>',
  '    <input name="a" type="Integer"/>',
  '    <steps>',
  '        <xpl name="s"><source>return 1</source></xpl>',
  '    </steps>',
  '    <output name="sum" type="Integer"><source>RESULT</source></output>',
  '</task>',
  '',
].join('\n');

const FIXTURE_XBIZ_BASE = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<biz x:schema="/nop/schema/biz/xbiz.xdef" xmlns:x="/nop/schema/xdsl.xdef" xmlns:biz-gen="biz-gen">',
  '    <x:gen-extends>',
  '        <biz-gen:DefaultBizGenExtends forEntity="true" entityName="app.erp.t.dao.entity.ErpAstAsset"/>',
  '    </x:gen-extends>',
  '    <actions/>',
  '</biz>',
  '',
].join('\n');

const FIXTURE_XBIZ_MAIN = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<biz x:schema="/nop/schema/biz/xbiz.xdef" xmlns:x="/nop/schema/xdsl.xdef" x:extends="_ErpAstAsset.xbiz">',
  '    <actions>',
  '        <mutation name="approve">',
  '            <auth permissions="ErpAstAsset:approve"/>',
  '            <arg name="id" type="String" mandatory="true"/>',
  '            <arg name="svcCtx" kind="ServiceContext"/>',
  '        </mutation>',
  '    </actions>',
  '</biz>',
  '',
].join('\n');

const FIXTURE_XBIZ_CATEGORY_BASE = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<biz xmlns:x="/nop/schema/xdsl.xdef" xmlns:biz-gen="biz-gen">',
  '    <x:gen-extends>',
  '        <biz-gen:DefaultBizGenExtends forEntity="true" entityName="app.erp.t.dao.entity.ErpAstAssetCategory"/>',
  '    </x:gen-extends>',
  '    <actions/>',
  '</biz>',
  '',
].join('\n');

const FIXTURE_XBIZ_CATEGORY_MAIN = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<biz xmlns:x="/nop/schema/xdsl.xdef" x:extends="/nop/biz/templates/entity.xbiz">',
  '    <actions/>',
  '</biz>',
  '',
].join('\n');

const FIXTURE_XBIZ_EXTRA = [
  '<?xml version="1.0" encoding="UTF-8" ?>',
  '<biz xmlns:x="/nop/schema/xdsl.xdef">',
  '    <x:gen-extends>',
  '        <biz-gen:DefaultBizGenExtends entityName="app.erp.t.dao.entity.ErpAstAssetExtraX"/>',
  '    </x:gen-extends>',
  '</biz>',
  '',
].join('\n');

export function makeFixtureRoot(root) {
  const w = (rel, body) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  };
  const service = 'module-t/erp-t-service/src/main/resources/_vfs/erp/t';
  w(`${service}/beans/_service.beans.xml`, FIXTURE_BEANS_SERVICE);
  w(`${service}/beans/_dao.beans.xml`, FIXTURE_BEANS_DAO);
  w('module-t/erp-t-service/src/test/resources/_vfs/_delta/test-t/erp/t/beans/_service.beans.xml', FIXTURE_BEANS_TEST);
  w(`${service}/xlib/demo.xlib`, FIXTURE_XLIB);
  w('module-t/erp-t-service/src/main/resources/task.xml', FIXTURE_TASK);
  w(`${service}/model/ErpAstAsset/_ErpAstAsset.xbiz`, FIXTURE_XBIZ_BASE);
  w(`${service}/model/ErpAstAsset/ErpAstAsset.xbiz`, FIXTURE_XBIZ_MAIN);
  w(`${service}/model/ErpAstAssetCategory/_ErpAstAssetCategory.xbiz`, FIXTURE_XBIZ_CATEGORY_BASE);
  w(`${service}/model/ErpAstAssetCategory/ErpAstAssetCategory.xbiz`, FIXTURE_XBIZ_CATEGORY_MAIN);
  w(`${service}/model/ErpAstAssetExtra/_ErpAstAssetExtra.xbiz`, FIXTURE_XBIZ_EXTRA);
  return root;
}

function assert(cond, label, passed) {
  if (!cond) throw new IngestError(`self-test failed: ${label}`, 'self-test');
  passed.push(label);
}

export function selfTest() {
  const passed = [];
  const root = fs.mkdtempSync(path.join(process.env.TEMP_DIR || process.env.TMPDIR || '/tmp', 'ingest-assembly-selftest-'));
  try {
    makeFixtureRoot(root);
    const r1 = ingestAssembly({ inputRoot: root, generatedAt: 'T1' });
    const r2 = ingestAssembly({ inputRoot: root, generatedAt: 'T2' });
    const t = r1.totals;
    const diagCodes = new Set(r1.diagnostics.map((d) => d.code));

    // ---- Phase 1: beans surface ----
    assert(t.beansFiles === 3 && t.beansMain === 2 && t.beansTest === 1, `beans files by scope (${t.beansFiles}/${t.beansMain}/${t.beansTest})`, passed);
    assert(t.beanDeclarations === 12 && t.anonymousBeans === 1 && t.uniqueBeanIds === 11, `recursive bean walk keeps anonymous nested beans (${t.beanDeclarations} decl / ${t.anonymousBeans} anon / ${t.uniqueBeanIds} ids)`, passed);
    assert(t.beanProperties === 5, `property declarations counted recursively (${t.beanProperties})`, passed);
    assert(t.imports === 3 && t.importResolved === 1 && t.importMissing === 1, `import resolution classes (${t.imports}/${t.importResolved}/${t.importMissing})`, passed);
    assert(t.xextends === 1 && t.xextendsBaseLayer === 1, 'x:extends super → base-layer', passed);
    assert(t.iocTypes === 4 && t.iocTypeExpressions === 2, `ioc:type expression split (${t.iocTypes}/${t.iocTypeExpressions})`, passed);
    const service = r1.beansFiles.find((f) => f.file.endsWith('_service.beans.xml') && f.sourceScope === 'main');
    assert(service.imports.some((i) => i.resolution === 'resolved' && i.targetFiles[0].endsWith('_dao.beans.xml')), 'sibling import resolves in the VFS namespace', passed);
    assert(service.imports.some((i) => i.resolution === 'missing'), 'missing relative import is classified', passed);
    assert(service.imports.some((i) => i.resolution === 'external'), 'absolute non-/nop/ import is external', passed);
    assert(service.xextends?.resolution === 'base-layer', 'file-level x:extends recorded', passed);
    const anonFile = r1.beansFiles.find((f) => f.beans.some((b) => b.anonymous));
    const anon = anonFile?.beans.find((b) => b.anonymous);
    assert(anon?.id === `anonymous:${anonFile?.file}:${anon?.line}`, 'anonymous bean gets a synthetic file:line id', passed);
    const proxy = r1.beansFiles.flatMap((f) => f.beans).find((b) => b.id === 'biz_ErpAstAsset');
    assert(proxy.primary === true && proxy.lazyInit === true && proxy.iocTypeExpression === false, 'bean flags and interface type recorded', passed);
    assert(diagCodes.has('duplicate-bean-id') && diagCodes.has('anonymous-bean'), 'duplicate-bean-id and anonymous-bean diagnosed', passed);
    assert(diagCodes.has('reference-missing') && diagCodes.has('reference-external') && diagCodes.has('reference-base-layer') && diagCodes.has('reference-platform'), 'all four reference classes diagnosed', passed);

    // ---- Phase 2: xlib / task / package contract ----
    assert(t.xlibFiles === 1 && t.xlibTags === 1 && t.xlibDescriptions === 1, `xlib tag inventory (${t.xlibFiles}/${t.xlibTags}/${t.xlibDescriptions})`, passed);
    const tag = r1.xlibLibs[0].tags[0];
    assert(tag.name === 'demo-tag' && tag.description === 'demo tag', 'xlib tag name/description', passed);
    assert(tag.attrs.find((a) => a.name === 'downloadUrl')?.mandatory === true && tag.attrs.find((a) => a.name === 'precision')?.mandatory === false, 'xlib attr mandatory from required="true"', passed);
    assert(r1.xlibLibs[0].xextends?.resolution === 'platform', 'xlib x:extends /nop/ → platform', passed);
    assert(t.taskFiles === 1 && t.taskEntries === 3, `task.xml collected when present (${t.taskFiles}/${t.taskEntries})`, passed);
    assert(r1.tasks.note === TASK_NOTE_PRESENT, 'task note reflects a present task file', passed);

    // ---- Phase 3: entity identity, actions, joins ----
    assert(t.xbizFiles === 5 && t.entities === 3, `xbiz files and canonical entities (${t.xbizFiles}/${t.entities})`, passed);
    assert(t.declaredActions === 1 && t.entitiesWithActions === 1, `declared actions and entities with actions (${t.declaredActions}/${t.entitiesWithActions})`, passed);
    assert(r1.actions.byEntity.ErpAstAsset.actions.join(',') === 'approve', 'byEntity carries declared action names', passed);
    assert(r1.actions.byEntity.ErpAstAsset.generation === 'gen-extends-standard' && r1.actions.byEntity.ErpAstAssetExtra.generation === null, 'generation marker present/absent', passed);
    assert(Object.keys(r1.actions.byEntity).length === 3, 'every entity appears in byEntity (verify has no dangling key)', passed);
    assert(diagCodes.has('external-xbiz-extends'), 'external xbiz x:extends diagnosed', passed);
    assert(diagCodes.has('entity-identity-conflict'), 'entity short-name mismatch diagnosed', passed);
    assert(diagCodes.has('heuristic-join-miss'), 'heuristic join miss diagnosed for the bean-less entity', passed);
    const e2b = r1.indexes.entityToBeans;
    const assetBeans = e2b.ErpAstAsset.map((e) => e.bean);
    assert(assetBeans.includes('biz_ErpAstAsset') && assetBeans.includes('app.erp.t.service.entity.ErpAstAssetBizModel'), 'entityToBeans joins the proxy and BizModel beans', passed);
    assert(!assetBeans.some((b) => b.includes('ErpAstAssetCategory')), 'prefix entity (ErpAstAssetCategory) never joins ErpAstAsset', passed);
    assert(e2b.ErpAstAsset.find((e) => e.bean === 'biz_ErpAstAsset' && e.matchKind === 'biz-obj-name')?.epistemic === EPISTEMIC_MEASURED, 'bizObjName join is measured', passed);
    assert(e2b.ErpAstAsset.filter((e) => e.matchKind !== 'biz-obj-name').every((e) => e.epistemic === EPISTEMIC_HEURISTIC), 'naming joins are heuristic, never measured', passed);
    const atb = r1.indexes.actionToBeans['ErpAstAsset.approve'] ?? [];
    assert(atb.some((e) => e.bean === 'biz_ErpAstAsset' && e.via === 'direct'), 'actionToBeans has direct assembly points', passed);
    assert(atb.some((e) => e.bean === 'app.erp.t.biz.ErpAstAssetBizImpl' && e.via === 'one-hop' && e.epistemic === EPISTEMIC_HEURISTIC), 'actionToBeans adds a one-hop interface impl as heuristic', passed);
    assert(!atb.some((e) => e.bean.includes('ErpAstAssetCategory')), 'actionToBeans keeps prefix entities out', passed);
    const dep = r1.indexes.beanToDependents['app.erp.t.biz.ErpAstAssetBizImpl'] ?? [];
    assert(dep.some((e) => e.from === 'consumer' && e.to === 'app.erp.t.biz.ErpAstAssetBizImpl' && e.epistemic === EPISTEMIC_MEASURED), 'property ref → exact bean id is a measured dependency edge', passed);
    assert(r1.indexes.interfaceToImpls['app.erp.t.biz.IErpAstAssetBiz']?.[0]?.impl === 'app.erp.t.biz.ErpAstAssetBizImpl', 'interfaceToImpls matches Impl class by name', passed);
    assert((r1.indexes.beanIdToDeclarations.dupId ?? []).length === 2, 'beanIdToDeclarations keeps every declaration of a duplicate id', passed);
    assert(Object.keys(r1.indexes.entityGeneration).length === 3, 'entityGeneration covers every entity', passed);

    // ---- determinism + --verify contract ----
    const a = renderPackage(r1);
    const b = renderPackage({ ...r2, generatedAt: 'T1' });
    assert(Object.keys(a).every((f) => a[f] === b[f]), 'deterministic bytes (only manifest.generatedAt differs)', passed);
    assert((a['manifest.json'].match(/"generatedAt"/g) ?? []).length === 1, 'exactly one timestamp in the package', passed);
    assert(!Object.values(a).some((text) => text.includes('XLIB_SOURCE_SENTINEL_DO_NOT_LEAK')), 'xlib <source> script content never leaks', passed);
    assert(Object.keys(a).sort().join(',') === ALL_PACKAGE_FILES.join(','), 'fixed six-file package contract', passed);

    const out = path.join(root, '_out');
    writePackage(out, a);
    assert(verifyPackage(out).ok, '--verify accepts the complete package', passed);

    // inject an in-package broken index back-link and refresh the manifest hash
    const idxPath = path.join(out, 'indexes.json');
    const brokenIdx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    brokenIdx.entityToBeans.ErpAstAsset.push({ bean: 'ghost.Bean', matchKind: 'biz-obj-name', epistemic: 'measured' });
    const brokenText = jsonText(brokenIdx);
    fs.writeFileSync(idxPath, brokenText);
    const manPath = path.join(out, 'manifest.json');
    const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
    const entry = man.files.find((f) => f.path === 'indexes.json');
    entry.sha256 = sha256(brokenText);
    entry.bytes = Buffer.byteLength(brokenText);
    fs.writeFileSync(manPath, jsonText(man));
    const v1 = verifyPackage(out);
    assert(!v1.ok && v1.errors.some((e) => e.code === 'index-dangling-reference'), '--verify returns an error for an in-package broken link', passed);

    // a hash mismatch alone is also an error
    fs.writeFileSync(idxPath, jsonText({ entityGeneration: {}, entityToBeans: {}, actionToBeans: {}, beanToDependents: {}, interfaceToImpls: {}, beanIdToDeclarations: {} }));
    const v2 = verifyPackage(out);
    assert(!v2.ok && v2.errors.some((e) => e.code === 'file-hash-mismatch'), '--verify catches a manifest hash mismatch', passed);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return passed;
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

const USAGE = `ingest-assembly.mjs — nop-app-erp assembly surface ingest (model-package-v1, packageKind=assembly)

Usage:
  node tools/ingest-assembly.mjs [--input <erp-root>] [--output <dir>] [--verify]
  node tools/ingest-assembly.mjs --output <dir> --verify     # verify an existing package (read-only)
  node tools/ingest-assembly.mjs --self-test

Defaults: --input ${DEFAULT_INPUT} --output ${DEFAULT_OUTPUT}
Exit codes: 0 complete · 1 error-level violation (package still written) · 2 usage/IO
`;

export function main(argv = process.argv.slice(2)) {
  const args = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test' || a === '--verify' || a === '--help') { args.flags.add(a); continue; }
    if (a === '--input' || a === '--output') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) { process.stderr.write(`${USAGE}\nerror: ${a} needs a value\n`); return 2; }
      args.values[a] = v;
      i += 1;
      continue;
    }
    process.stderr.write(`${USAGE}\nerror: unexpected argument ${a}\n`);
    return 2;
  }
  if (args.flags.has('--help')) { process.stdout.write(USAGE); return 0; }
  if (args.flags.has('--self-test')) {
    try {
      const passed = selfTest();
      process.stdout.write(`[self-test] ${passed.length}/${passed.length} assertions pass, exit 0\n`);
      for (const p of passed) process.stdout.write(`[self-test] ok ${p}\n`);
      return 0;
    } catch (e) {
      process.stderr.write(`[ingest-assembly] SELF-TEST FAILED: ${e.message}\n`);
      return 1;
    }
  }
  const output = path.resolve(String(args.values['--output'] || DEFAULT_OUTPUT));
  const input = args.values['--input'] ? path.resolve(String(args.values['--input'])) : null;
  const verify = args.flags.has('--verify');
  let ingestErrors = 0;

  if (input || !verify) {
    try {
      const result = ingestAssembly({ inputRoot: input ?? DEFAULT_INPUT });
      ingestErrors = result.errorCount;
      writePackage(output, renderPackage(result));
      process.stdout.write(`[ingest-assembly] status=${result.errorCount ? 'violations' : 'complete'} totals=${JSON.stringify(result.totals)}\n`);
      process.stdout.write(`[ingest-assembly] output: ${output}\n`);
      for (const d of result.diagnostics.filter((d) => d.severity !== 'info')) {
        process.stderr.write(`[${d.severity}] ${d.code}: ${d.message}${d.file ? ` (${d.file}${d.line ? `:${d.line}` : ''})` : ''}\n`);
      }
      if (!verify) return result.errorCount ? 1 : 0;
      if (result.errorCount) {
        process.stderr.write(`[ingest-assembly] ${result.errorCount} error-level violation(s); package written with status=violations\n`);
      }
    } catch (e) {
      if (e instanceof UsageError) { process.stderr.write(`[ingest-assembly] ${e.message}\n`); return 2; }
      process.stderr.write(`[ingest-assembly] ERROR ${e.message}\n`);
      return 1;
    }
  }
  try {
    const v = verifyPackage(output);
    for (const e of v.errors) process.stderr.write(`[verify] error ${e.code}: ${e.message}\n`);
    process.stdout.write(`[verify] ${v.ok ? 'ok' : `FAILED (${v.errors.length} error(s))`}: ${output}\n`);
    return v.ok && ingestErrors === 0 ? 0 : 1;
  } catch (e) {
    if (e instanceof UsageError) { process.stderr.write(`[ingest-assembly] ${e.message}\n`); return 2; }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
