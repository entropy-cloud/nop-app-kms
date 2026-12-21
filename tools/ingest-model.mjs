#!/usr/bin/env node
/**
 * ingest-model.mjs — nop-app-erp xmeta / view.xml / xbiz → normalized JSON knowledge package.
 *
 * Zero-dependency flat script (checker-family convention, M-K3). Parses (src only, never target/):
 *   input/module-(x)/erp-(x)-meta/src/.../_vfs/.../(x).xmeta
 *   input/module-(x)/erp-(x)-web/src/.../_vfs/.../(x).view.xml
 *   input/module-(x)/erp-(x)-service/src/.../_vfs/.../(x).xbiz
 * and emits:
 *   <output>/manifest.json           — tool version, input, per-file sha256, totals, diagnostics
 *   <output>/<module>.json           — per-module normalized meta/view/biz artifact lists
 *   <output>/indexes.json            — entity→module, bizObj→entity, entity→artifact paths, field-name indexes
 *
 * x:extends layer merge: override wins per id/name; x:override ∈ {merge, bounded-merge,
 * replace, remove} supported; any other value is a recorded diagnostic. View layout
 * group-marker tokens `====>group[label]====` / `====^group[label]====` are structural
 * separators (group provenance), never fields. Every emitted node carries a
 * `source: { file, entity, field?, layer }` back-link.
 *
 * CLI:
 *   node tools/ingest-model.mjs [--input <erp-root>] [--output <dir>] [--module <name>…]
 * Exit codes: 0 complete; 1 parse/validation error (stderr names file+line+node).
 */
import { parseXmlLoose, XNode } from './xml-loose.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const TOOL = { name: 'ingest-model', version: '1.2.0' };
export const DEFAULT_INPUT = '/Volumes/data2/app/nop-app-erp';
export const DEFAULT_OUTPUT = 'analyzed/erp-model';

export class IngestError extends Error {
  constructor(message, loc) {
    super(loc ? `${loc}: ${message}` : message);
    this.name = 'IngestError';
  }
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const SUPPORTED_OVERRIDES = new Set(['merge', 'bounded-merge', 'replace', 'remove']);

// Layout group marker: ====>groupId[标题]====== (open) / ====^groupId[标题]===== (close/re-anchor)
const GROUP_MARKER = /^={3,}([>^])([A-Za-z0-9_.-]+)\[([^\]]*)\]={3,}$/;
// Layout field token: fieldName[标签] / @fieldName[标签] (readonly-ish marker) / field[标签](2) span
const FIELD_TOKEN = /^(@?)([A-Za-z][A-Za-z0-9_]*)(?:\[([^\]]*)\])?(?:\((\d+)\))?$/;

const attrsOf = (node) => {
  const out = {};
  for (const [k, v] of node.attrs) out[k] = v;
  return out;
};
// works on both XNode (.attr method) and merged plain nodes (attrs Map)
const textOf = (n) => (typeof n.texts === 'function' ? n.texts() : (n.text ?? ''));
const elemsOf = (n) => (typeof n.elements === 'function' ? n.elements() : (n.children ?? []));
const attr = (node, name) => (node == null ? undefined : typeof node.attr === 'function' ? node.attr(name) : node.attrs.get(name));
const boolAttr = (v) => (v === undefined ? undefined : v === 'true' || v === '');

/* ------------------------------------------------------------------ *
 * Generic x:extends layer merge over parsed XNode trees.
 * Merged node shape: { tag, attrs: Map, text, children: [mergedNode], layers: [..] }
 * ------------------------------------------------------------------ */

// id/name attr key; unkeyed elements (props, actions, layout, entityName…) match by tag
const keyOf = (n) => attr(n, 'id') ?? attr(n, 'name') ?? n.tag;

function mergeAttrs(baseAttrs, ovrAttrs, layers) {
  const out = new Map(baseAttrs);
  for (const [k, v] of ovrAttrs) {
    if (!out.has(k) || out.get(k) !== v) layers.push(`${k}=${v}@override`);
    out.set(k, v);
  }
  return out;
}

/**
 * Merge override child list onto base child list.
 * mode comes from the container's x:override attribute semantics applied at the
 * parent level; per-child x:override attributes refine it.
 */
function mergeChildren(baseChildren, ovrChildren, ctx, layers) {
  const out = [];
  const baseByKey = new Map();
  for (const b of baseChildren) {
    const k = keyOf(b);
    if (k !== null && !baseByKey.has(k)) baseByKey.set(k, out.length);
    out.push(b);
  }
  for (const o of ovrChildren) {
    const ovrOverride = attr(o, 'x:override');
    if (ovrOverride !== undefined && !SUPPORTED_OVERRIDES.has(ovrOverride)) {
      ctx.diagnostics.push({ code: 'unsupported-x-override', value: ovrOverride, file: ctx.ovrFile, node: o.tag });
    }
    const mode = ovrOverride !== undefined && SUPPORTED_OVERRIDES.has(ovrOverride) ? ovrOverride : 'merge';
    const k = keyOf(o);
    const baseIdx = k !== null ? baseByKey.get(k) : undefined;
    if (mode === 'remove') {
      if (baseIdx !== undefined) { out[baseIdx] = null; }
      continue;
    }
    if (mode === 'replace') {
      const node = { tag: o.tag, attrs: new Map(o.attrs), text: textOf(o), children: elemsOf(o).map((c) => ({ tag: c.tag, attrs: new Map(c.attrs), text: textOf(c), children: elemsOf(c).map((c2) => plainNode(c2)), layers: [ctx.ovrLayer] })), layers: [...layers, ctx.ovrLayer], replaced: true };
      if (baseIdx !== undefined) out[baseIdx] = node; else out.push(node);
      continue;
    }
    // merge / bounded-merge
    if (baseIdx !== undefined && out[baseIdx]) {
      const b = out[baseIdx];
      out[baseIdx] = {
        tag: b.tag,
        attrs: mergeAttrs(b.attrs, o.attrs, layers),
        text: textOf(o) !== '' ? textOf(o) : textOf(b),
        children: mergeChildren(b.children ?? [], elemsOf(o).map((c) => plainNode(c)), ctx, layers),
        layers: [...layers, ctx.ovrLayer],
      };
    } else {
      out.push({ tag: o.tag, attrs: new Map(o.attrs), text: textOf(o), children: elemsOf(o).map((c) => plainNode(c)), layers: [...layers, ctx.ovrLayer] });
    }
  }
  return out.filter((n) => n !== null);
}

function plainNode(x) {
  return { tag: x.tag, attrs: new Map(x.attrs), text: textOf(x), children: elemsOf(x).map((c) => plainNode(c)), layers: [] };
}

/** Merge an override tree onto a resolved base tree. Root attrs merge; children merge. */
export function mergeTrees(baseRoot, ovrRoot, ctx) {
  const layers = [];
  const children = mergeChildren(
    baseRoot.elements().map((c) => plainNode(c)),
    ovrRoot.elements().map((c) => plainNode(c)),
    ctx,
    layers,
  );
  return { tag: baseRoot.tag, attrs: mergeAttrs(new Map(baseRoot.attrs), new Map(ovrRoot.attrs), layers), text: '', children, layers: [ctx.baseLayer, ctx.ovrLayer] };
}

/** Resolve an x:extends chain (override file → base file) into a merged root. */
export function resolveExtends(relFile, text, parseCache, diagnostics, layerName) {
  let root;
  try {
    root = parseXmlLoose(text);
  } catch (e) {
    throw new IngestError(`XML parse error: ${e.message}`, `${relFile}:${e.line ?? 1}`);
  }
  if (root instanceof XNode === false) throw new IngestError('parseXmlLoose did not return a root node', `${relFile}:1`);
  const extendsAttr = attr(root, 'x:extends');
  if (!extendsAttr) return { root, layers: [layerName] };
  const dir = path.posix.dirname(relFile);
  const baseRel = path.posix.normalize(path.posix.join(dir, extendsAttr));
  const base = parseCache.get(baseRel);
  if (!base) {
    throw new IngestError(`unresolvable x:extends "${extendsAttr}" (base file not in ingested set)`, relFile);
  }
  const ctx = { diagnostics, ovrFile: relFile, ovrLayer: layerName, baseLayer: 'base' };
  return { root: mergeTrees(base.root, root, ctx), layers: ['base', layerName] };
}

/* ------------------------------------------------------------------ *
 * Family-specific normalization
 * ------------------------------------------------------------------ */

function normalizeXmeta(relFile, merged) {
  const entityName = childText(merged, 'entityName');
  const primaryKey = childText(merged, 'primaryKey');
  const propsNode = merged.children.find((c) => c.tag === 'props');
  const fields = [];
  for (const p of propsNode?.children ?? []) {
    if (p.tag !== 'prop') continue;
    const name = attr(p, 'name');
    if (!name) continue;
    const schema = p.children.find((c) => c.tag === 'schema');
    fields.push({
      name,
      propId: attr(p, 'propId'),
      type: attr(schema, 'type'),
      domain: attr(schema, 'domain'),
      precision: attr(schema, 'precision'),
      scale: attr(schema, 'scale'),
      dict: attr(schema, 'dict'),
      displayName: attr(p, 'displayName'),
      'i18n-en:displayName': attr(p, 'i18n-en:displayName'),
      mandatory: boolAttr(attr(p, 'mandatory')),
      queryable: boolAttr(attr(p, 'queryable')),
      sortable: boolAttr(attr(p, 'sortable')),
      insertable: boolAttr(attr(p, 'insertable')),
      updatable: boolAttr(attr(p, 'updatable')),
      tagSet: attr(p, 'tagSet'),
      'ext:relation': attr(p, 'ext:relation'),
      'ext:kind': attr(p, 'ext:kind'),
      internal: attr(p, 'internal'),
      source: { file: relFile, entity: entityName, field: name, layer: (p.layers ?? []).join('+') || 'base' },
    });
  }
  return { entityName, primaryKey, fields };
}

function childText(node, tag) {
  const c = node.children.find((c) => c.tag === tag);
  return c ? textOf(c).trim() : undefined;
}

export function parseLayoutTokens(text, relFile, entityHint) {
  const fields = [];
  const groups = [];
  let currentGroup = null;
  // labels may contain spaces: tokenize bracket content atomically
  const TOKEN = /(^|\s)(@?[A-Za-z][A-Za-z0-9_]*(?:\[[^\]]*\])?(?:\(\d+\))?)(?=\s|$)/g;
  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim();
    const g = trimmed.match(GROUP_MARKER);
    if (g) {
      groups.push({ id: g[2], label: g[3], kind: g[1] === '^' ? 'close' : 'open', source: { file: relFile, entity: entityHint, layer: 'layout' } });
      currentGroup = g[2];
      continue;
    }
    let m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(rawLine)) !== null) {
      const tok = m[2];
      const f = tok.match(FIELD_TOKEN);
      if (f) {
        fields.push({
          name: f[2],
          label: f[3],
          readonlyMarker: f[1] === '@',
          span: f[4] ? Number(f[4]) : undefined,
          group: currentGroup,
          source: { file: relFile, entity: entityHint, field: f[2], layer: 'layout' },
        });
      }
    }
  }
  return { fields, groups };
}

function normalizeView(relFile, merged, diagnostics) {
  const bizObjName = attr(merged, 'bizObjName');
  const objMeta = childText(merged, 'objMeta');
  const grids = [];
  const forms = [];
  for (const gridsNode of merged.children.filter((c) => c.tag === 'grids')) {
    for (const grid of gridsNode.children.filter((c) => c.tag === 'grid')) {
      const gridId = attr(grid, 'id');
      const cols = [];
      for (const colsNode of grid.children.filter((c) => c.tag === 'cols')) {
        for (const col of colsNode.children.filter((c) => c.tag === 'col')) {
          const id = attr(col, 'id');
          if (!id) continue;
          cols.push({
            id,
            label: attr(col, 'label'),
            'i18n-en:label': attr(col, 'i18n-en:label'),
            custom: attr(col, 'custom'),
            mandatory: boolAttr(attr(col, 'mandatory')),
            sortable: boolAttr(attr(col, 'sortable')),
            domain: attr(col, 'domain'),
            source: { file: relFile, entity: bizObjName, field: id, layer: (col.layers ?? []).join('+') || 'base' },
          });
        }
      }
      grids.push({ id: gridId, cols, source: { file: relFile, entity: bizObjName, layer: 'base' } });
    }
  }
  const formNodes = [];
  for (const formsNode of merged.children.filter((c) => c.tag === 'forms')) {
    for (const form of formsNode.children.filter((c) => c.tag === 'form')) formNodes.push(form);
  }
  // mk5c: x:prototype declarations are sibling-form references within one view.
  // Capture the declaration verbatim (x:abstract recorded as declaration-only);
  // projection happens after every form node of this view is normalized.
  const byId = new Map();
  for (const form of formNodes) {
    const formId = attr(form, 'id');
    if (formId === undefined) continue;
    const parsedLayouts = form.children.filter((c) => c.tag === 'layout').map((layout) => parseLayoutTokens(textOf(layout), relFile, bizObjName));
    // mk5c 后续：<cells><cell custom="true"> 是 UI 专用控件（button 等），不是数据字段；
    // 布局 token 只带名字，custom 标记在兄弟 <cells> 节点上，因此按 id 回贴到字段。
    const customCellIds = new Set(
      form.children.filter((c) => c.tag === 'cells')
        .flatMap((cells) => cells.children.filter((c) => c.tag === 'cell'))
        .filter((cell) => attr(cell, 'custom') === 'true')
        .map((cell) => attr(cell, 'id'))
        .filter((id) => id !== undefined),
    );
    const fields = parsedLayouts.flatMap((p) => p.fields)
      .map((f) => (customCellIds.has(f.name) ? { ...f, custom: 'true' } : f));
    const groups = parsedLayouts.flatMap((p) => p.groups);
    const rec = {
      id: formId,
      editMode: attr(form, 'editMode'),
      declaredPrototype: attr(form, 'x:prototype'),
      abstract: attr(form, 'x:abstract'),
      fields,
      groups,
      prototype: undefined,
      source: { file: relFile, entity: bizObjName, layer: fields.length ? 'layout' : 'declared' },
    };
    byId.set(formId, rec);
    forms.push(rec);
  }
  for (const form of forms) {
    if (!form.declaredPrototype || form.abstract === 'true') continue;
    if (form.fields.length > 0) continue; // own layout wins; divergence is the checker's judgment
    const proto = byId.get(form.declaredPrototype);
    if (!proto || proto === form) {
      if (!proto) diagnostics.push({ code: 'unresolvable-form-prototype', file: relFile, bizObj: bizObjName, form: form.id, prototype: form.declaredPrototype });
      continue;
    }
    // x:prototype="list" / abstract prototypes carry no edit semantics — declaration captured, no projection (mk5c Decision 5)
    if (form.declaredPrototype !== proto.id || proto.declaredPrototype || proto.abstract === 'true') continue;
    form.prototype = proto.id;
    form.fields = proto.fields.map((f) => ({ ...f, group: f.group, source: { ...f.source, layer: `prototype:${proto.id}` } }));
    form.groups = proto.groups.map((g) => ({ ...g, source: { ...g.source, layer: `prototype:${proto.id}` } }));
    form.source.layer = `prototype:${proto.id}`;
  }
  if (bizObjName && objMeta && !objMeta.startsWith('/')) {
    diagnostics.push({ code: 'suspicious-objMeta', file: relFile, value: objMeta });
  }
  return { bizObjName, objMeta, grids, forms };
}

const ACTION_TAGS = new Set(['mutation', 'query', 'transaction']);

function normalizeXbiz(relFile, merged) {
  const actions = [];
  const actionsNodes = merged.children.filter((c) => c.tag === 'actions');
  for (const an of actionsNodes) {
    for (const a of an.children) {
      if (!ACTION_TAGS.has(a.tag)) continue;
      const name = attr(a, 'name');
      if (!name) continue;
      const args = [];
      let ret;
      for (const c of a.children) {
        if (c.tag === 'arg') {
          args.push({
            name: attr(c, 'name'),
            type: attr(c, 'type'),
            mandatory: boolAttr(attr(c, 'mandatory')),
            kind: attr(c, 'kind'),
            source: { file: relFile, entity: undefined, field: attr(c, 'name'), layer: (c.layers ?? []).join('+') || 'base' },
          });
        } else if (c.tag === 'return') {
          const schema = c.children.find((s) => s.tag === 'schema');
          ret = schema ? { bizObjName: attr(schema, 'bizObjName') } : undefined;
        }
      }
      const authNode = a.children.find((c) => c.tag === 'auth');
      actions.push({
        name,
        kind: a.tag,
        permissions: attr(authNode, 'permissions'),
        args,
        return: ret,
        source: { file: relFile, entity: undefined, field: name, layer: (a.layers ?? []).join('+') || 'base' },
      });
    }
  }
  return { actions };
}

/* ------------------------------------------------------------------ *
 * File collection
 * ------------------------------------------------------------------ */

export function collectFiles(inputRoot, moduleFilter) {
  const fams = [
    { family: 'meta', pattern: ['module-*/erp-*-meta/src', '_vfs'], ext: '.xmeta' },
    { family: 'view', pattern: ['module-*/erp-*-web/src', '_vfs'], ext: '.view.xml' },
    { family: 'biz', pattern: ['module-*/erp-*-service/src', '_vfs'], ext: '.xbiz' },
  ];
  const out = { meta: [], view: [], biz: [] };
  for (const mod of fs.readdirSync(inputRoot)) {
    if (!mod.startsWith('module-')) continue;
    const module = mod.slice('module-'.length);
    if (moduleFilter && !moduleFilter.includes(module)) continue;
    for (const fam of fams) {
      const suffix = fam.pattern[0].split('/')[1]; // e.g. erp-*-meta/src
      const kind = suffix.split('/')[0].replace('erp-*-', ''); // meta | web | service
      const re = new RegExp('^erp-[a-z0-9]+-' + kind + '$');
      const familyDirs = fs.readdirSync(path.join(inputRoot, mod), { withFileTypes: true })
        .filter((e) => e.isDirectory() && re.test(e.name))
        .map((e) => path.join(inputRoot, mod, e.name));
      for (const familyDir of familyDirs) {
        const vfsRoots = findVfsRoots(familyDir);
        for (const vfs of vfsRoots) walk(vfs, (abs) => {
          if (!abs.endsWith(fam.ext)) return;
          const rel = path.relative(inputRoot, abs).split(path.sep).join('/');
          const vfsIdx = rel.indexOf('_vfs/');
          const vfsRel = vfsIdx >= 0 ? rel.slice(vfsIdx + '_vfs/'.length) : '';
          out[fam.family].push({ abs, rel, module, vfsRel });
        });
      }
    }
  }
  return out;
}

function findVfsRoots(dir) {
  const hits = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (e.name === 'target') continue;
        const full = path.join(d, e.name);
        if (e.name === '_vfs') hits.push(full); else stack.push(full);
      }
    }
  }
  return hits;
}

function walk(dir, cb) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, cb); else cb(full);
  }
}

/**
 * Canonical bizObj key from artifact file: base `_ErpX.xmeta` and `_gen/_ErpX.view.xml`
 * and override `ErpX.xmeta` all collapse to `ErpX`.
 */
export const bizObjOf = (relFile, ext) => {
  let base = path.posix.basename(relFile, ext);
  if (base.startsWith('_')) base = base.slice(1);
  return base;
};

/* ------------------------------------------------------------------ *
 * Package build
 * ------------------------------------------------------------------ */

export function buildPackage(files, inputRoot, ingestedAt) {
  const diagnostics = [];
  const parseCache = new Map(); // relFile -> { root } raw parse (for extends resolution)
  const layersByFile = {};
  const shaByFile = {};
  const normalized = { meta: {}, view: {}, biz: {} }; // family -> bizObj -> normalized
  const moduleOf = {}; // family -> bizObj -> module

  // pass 1: parse raw
  for (const family of ['meta', 'view', 'biz']) {
    for (const f of files[family]) {
      const text = fs.readFileSync(f.abs, 'utf8');
      shaByFile[f.rel] = sha256(Buffer.from(text, 'utf8'));
      try {
        parseCache.set(f.rel, { root: parseXmlLoose(text), family, module: f.module, abs: f.abs });
      } catch (e) {
        throw new IngestError(`XML parse error: ${e.message}`, `${f.rel}:${e.line ?? 1}`);
      }
    }
  }
  // pass 2: resolve extends + normalize
  const extByExt = { meta: '.xmeta', view: '.view.xml', biz: '.xbiz' };
  for (const family of ['meta', 'view', 'biz']) {
    for (const f of files[family]) {
      const cached = parseCache.get(f.rel);
      const bizObj = bizObjOf(f.rel, extByExt[family]);
      const layerName = isBaseFile(f.rel) ? 'base' : 'override';
      const { root } = resolveExtends(f.rel, fs.readFileSync(f.abs, 'utf8'), parseCache, diagnostics, layerName);
      const norm =
        family === 'meta' ? normalizeXmeta(f.rel, root)
          : family === 'view' ? normalizeView(f.rel, root, diagnostics)
            : normalizeXbiz(f.rel, root);
      // base files seed entries; override normalization (base already merged in) wins
      if (!normalized[family][bizObj] || layerName === 'override') normalized[family][bizObj] = norm;
      moduleOf[family] = moduleOf[family] ?? {};
      moduleOf[family][bizObj] = f.module;
      layersByFile[f.rel] = layerName;
      if (family === 'meta' && norm.entityName) normalized[family][bizObj].bizObj = bizObj;
      if (family === 'view' && norm.bizObjName === undefined) normalized[family][bizObj].bizObjName = bizObj;
    }
  }
  // dangling objMeta check (real _vfs-relative path of each meta artifact)
  const metaPaths = new Set();
  for (const f of files.meta) {
    metaPaths.add(`/${f.vfsRel}`);
  }
  for (const [bizObj, v] of Object.entries(normalized.view)) {
    if (v.objMeta && !metaPaths.has(v.objMeta)) {
      diagnostics.push({ code: 'dangling-objMeta', file: v.objMeta, bizObj });
    }
  }

  // per-module JSONs
  const modules = {};
  for (const family of ['meta', 'view', 'biz']) {
    for (const [bizObj, norm] of Object.entries(normalized[family])) {
      const mod = moduleOf[family][bizObj];
      modules[mod] = modules[mod] ?? { module: mod, meta: {}, view: {}, biz: {} };
      modules[mod][family][bizObj] = norm;
    }
  }

  // indexes
  const entityToModule = {};
  const bizObjToEntity = {};
  const entityArtifacts = {};
  const metaFieldNames = {};
  const viewFieldNames = {};
  for (const [bizObj, m] of Object.entries(normalized.meta)) {
    if (!m.entityName) continue;
    entityToModule[m.entityName] = moduleOf.meta[bizObj];
    bizObjToEntity[bizObj] = m.entityName;
    entityArtifacts[m.entityName] = entityArtifacts[m.entityName] ?? {};
    entityArtifacts[m.entityName].meta = `module-${moduleOf.meta[bizObj]}/`;
    for (const f of m.fields) (metaFieldNames[f.name] = metaFieldNames[f.name] ?? []).push(m.entityName);
  }
  for (const [bizObj, v] of Object.entries(normalized.view)) {
    const entity = bizObjToEntity[bizObj];
    if (entity && entityArtifacts[entity]) entityArtifacts[entity].view = `module-${moduleOf.view[bizObj]}/`;
    for (const g of v.grids) for (const c of g.cols) (viewFieldNames[c.id] = viewFieldNames[c.id] ?? []).push(bizObj);
    for (const fm of v.forms) for (const fd of fm.fields) (viewFieldNames[fd.name] = viewFieldNames[fd.name] ?? []).push(bizObj);
  }
  for (const [bizObj, b] of Object.entries(normalized.biz)) {
    const entity = bizObjToEntity[bizObj];
    if (entity && entityArtifacts[entity]) entityArtifacts[entity].biz = `module-${moduleOf.biz[bizObj]}/`;
    for (const a of b.actions) if (!a.source.entity) a.source.entity = entity;
  }

  const totals = {
    metaFiles: files.meta.length,
    viewFiles: files.view.length,
    bizFiles: files.biz.length,
    metaEntities: Object.keys(normalized.meta).length,
    viewEntities: Object.keys(normalized.view).length,
    bizEntities: Object.keys(normalized.biz).length,
    metaFields: Object.values(normalized.meta).reduce((n, m) => n + m.fields.length, 0),
    gridCols: Object.values(normalized.view).reduce((n, v) => n + v.grids.reduce((m, g) => m + g.cols.length, 0), 0),
    layoutFields: Object.values(normalized.view).reduce((n, v) => n + v.forms.reduce((m, f) => m + f.fields.length, 0), 0),
    layoutGroups: Object.values(normalized.view).reduce((n, v) => n + v.forms.reduce((m, f) => m + f.groups.length, 0), 0),
    declaredActions: Object.values(normalized.biz).reduce((n, b) => n + b.actions.length, 0),
    diagnostics: diagnostics.length,
    fullTripleEntities: Object.keys(normalized.meta).filter((b) => normalized.view[b] && normalized.biz[b]).length,
  };

  return {
    // mk5b: model-package-v1 manifest face (additive; appended after the existing keys,
    // construction order preserved). chunkEstimate = one model-artifact chunk per
    // entityArtifact (meta/view/biz triple, MC findings aggregated per entity).
    manifest: {
      tool: TOOL, inputRoot, ingestedAt, totals, diagnostics, files: shaByFile, layerByFile: layersByFile,
      pipeline: 'model-package-v1',
      packageKind: 'model',
      chunkEstimate: Object.keys(entityArtifacts).length,
    },
    modules,
    indexes: { entityToModule, bizObjToEntity, entityArtifacts, metaFieldNames, viewFieldNames },
  };
}

function isBaseFile(relFile) {
  const base = path.posix.basename(relFile);
  return base.startsWith('_') || relFile.includes('/_gen/');
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

export function ingestDir(inputRoot, { moduleFilter, ingestedAt } = {}) {
  const files = collectFiles(inputRoot, moduleFilter);
  return buildPackage(files, inputRoot, ingestedAt ?? new Date().toISOString().replace(/\.\d+Z$/, 'Z'));
}

function main(argv) {
  const args = parseArgs(argv);
  const input = args['--input'] ?? DEFAULT_INPUT;
  const output = args['--output'] ?? DEFAULT_OUTPUT;
  const moduleFilter = args['--module'] ? args['--module'].split(',') : undefined;
  if (!fs.existsSync(input)) {
    console.error(`input root not found: ${input}`);
    process.exitCode = 1;
    return;
  }
  let pkg;
  try {
    pkg = ingestDir(input, { moduleFilter });
  } catch (e) {
    if (!(e instanceof IngestError)) console.error(e); else console.error(`${e.name}: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(output, { recursive: true });
  writeJson(path.join(output, 'manifest.json'), pkg.manifest);
  for (const [mod, m] of Object.entries(pkg.modules)) writeJson(path.join(output, `${mod}.json`), m);
  writeJson(path.join(output, 'indexes.json'), pkg.indexes);
  console.log(`ingest-model: ${JSON.stringify(pkg.manifest.totals)}`);
  console.log(`output: ${output}`);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a] = argv[i + 1]?.startsWith('--') ? true : argv[i + 1];
  }
  return out;
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
