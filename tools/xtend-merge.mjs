/**
 * xtend-merge.mjs — Nop xtend 合并引擎与语义视图节点图（M1-WI2，只读，确定性）。
 *
 * 按 entropy `xdsl.xdef:20-73` 与 `io.nop.xlang.xdef.XDefOverride`（实值：remove/replace/
 * prepend/append/merge/merge-replace/bounded-merge/merge-super，缺省 merge）实现 x:extends
 * 合并链：`x:extends="A,B"` 线性化为 A 最深基类（B extends A），gen-extends 段次序在前段之后、
 * current 之前（F extends E extends currentNode extends D extends C extends B extends A），
 * x:post-extends 在 current 之后。算子组合表逐项取自 `io.nop.xlang.delta.OverrideHelper`，
 * 算子行为逐项取自 `io.nop.xlang.delta.DeltaMerger`（JS 移植，行为对齐）。
 *
 * 边界（M1-WI2，诚实）：
 *  - XPL 生成段（x:gen-extends / x:post-extends）不求值：登记 UNMODELED(xpl-generation) 并
 *    计入该输入文件分母；x:post-parse / x:config 登记 UNMODELED(platform-java-extension)。
 *  - x:inherit 仅见于 xdsl.xdef 注释（:57），不在 DslNode 属性集（:62-67），不实现；输入若带
 *    x:inherit 属性则 fail-loud，不静默忽略。
 *  - 子节点合并键：无逐节点 xdef 元数据（WI3 交付），键解析按 x:id / 父节点 x:key-attr /
 *    x:prototype 引用值，其余按标签名配对；该键解析层级在本工具元数据中标注为
 *    heuristic（不升格 measured）。
 *
 * ERP 只读：全部内容经 `git show <commit>:<path>` / `git ls-tree` / `git grep` 取 committed
 * 内容（默认 DEFAULT_ERP_COMMIT），绝不读 ERP 工作区文件。输出确定性：键排序、无时钟戳、
 * runId 为输入内容哈希；`--out` 含 analyzed 路径段拒绝（exit 2，零写入）。
 *
 * CLI:
 *   node tools/xtend-merge.mjs --schema-root <dir> --erp-root <dir> --out <file>
 *   node tools/xtend-merge.mjs --conformance --erp-root <dir>
 *
 * 零依赖，Node >= 25。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseXmlLoose } from './xml-loose.mjs';
import { assertOutputPathAllowed, enumerateAuthorityXdefs } from './xdef-metamodel.mjs';

export const MERGE_OPERATORS = Object.freeze([
  'remove', 'replace', 'prepend', 'append', 'merge', 'merge-replace', 'bounded-merge', 'merge-super',
]);
export const DEFAULT_MERGE_OPERATOR = 'merge';
export const UNMODELED_XPL_GENERATION = 'UNMODELED(xpl-generation)';
export const UNMODELED_PLATFORM_JAVA_EXTENSION = 'UNMODELED(platform-java-extension)';
export const XPL_GENERATION_KEYS = Object.freeze(['x:gen-extends', 'x:post-extends']);
export const PLATFORM_JAVA_EXTENSION_KEYS = Object.freeze(['x:post-parse', 'x:config']);
export const DEFAULT_ERP_COMMIT = 'c889aab2f';
export const DEFAULT_DELTA_LAYERS = Object.freeze(['default']);
// xdsl.xdef:62-67 DslNode 声明属性集（x:inherit 不在其中：注释-only，不实现）
export const DSL_NODE_MERGE_ATTRS = Object.freeze([
  'x:extends', 'x:override', 'x:key-attr', 'x:id', 'x:before', 'x:after', 'x:abstract',
  'x:final', 'x:virtual', 'x:default-override', 'x:prototype', 'x:prototype-override',
]);
export const CHILD_KEY_RESOLUTION = Object.freeze({
  policy: 'x:id | parent x:key-attr | x:prototype value | tag-name',
  epistemic: 'heuristic',
  note: 'per-node xdef:key-attr/xdef:unique-attr resolution is WI3 scope; tag-name fallback pairs same-tag children in order',
});

// OverrideHelper.s_mapping 的逐项移植；null = 不允许合并（fail-loud）
const OP_COMBINE = (() => {
  const t = {
    remove: {}, replace: {}, prepend: {}, append: {},
    merge: {}, 'merge-replace': {}, 'bounded-merge': {}, 'merge-super': {},
  };
  const d = (a, b, r) => { t[a][b] = r; };
  // APPEND 列
  d('remove', 'append', 'replace'); d('replace', 'append', 'replace'); d('append', 'append', 'append');
  d('prepend', 'append', 'merge-super'); d('merge', 'append', 'replace'); d('merge-super', 'append', 'merge-super');
  d('merge-replace', 'append', 'merge-replace'); d('bounded-merge', 'append', 'replace');
  // PREPEND 列
  d('remove', 'prepend', 'replace'); d('replace', 'prepend', 'replace'); d('append', 'prepend', 'merge-super');
  d('prepend', 'prepend', 'prepend'); d('merge', 'prepend', 'replace'); d('merge-super', 'prepend', 'merge-super');
  d('merge-replace', 'prepend', 'merge-replace'); d('bounded-merge', 'prepend', 'replace');
  // MERGE 列
  d('remove', 'merge', 'replace'); d('replace', 'merge', 'replace'); d('append', 'merge', null);
  d('prepend', 'merge', null); d('merge', 'merge', 'merge'); d('merge-super', 'merge', null);
  d('merge-replace', 'merge', 'merge-replace'); d('bounded-merge', 'merge', 'bounded-merge');
  // MERGE_SUPER 列
  d('remove', 'merge-super', 'replace'); d('replace', 'merge-super', 'replace'); d('append', 'merge-super', 'merge-super');
  d('prepend', 'merge-super', 'merge-super'); d('merge', 'merge-super', null); d('merge-super', 'merge-super', 'merge-super');
  d('merge-replace', 'merge-super', 'merge-replace'); d('bounded-merge', 'merge-super', null);
  // MERGE_REPLACE 列
  d('remove', 'merge-replace', 'replace'); d('replace', 'merge-replace', 'replace'); d('append', 'merge-replace', 'merge-replace');
  d('prepend', 'merge-replace', 'merge-replace'); d('merge', 'merge-replace', 'merge-replace');
  d('merge-super', 'merge-replace', 'merge-replace'); d('merge-replace', 'merge-replace', 'merge-replace');
  d('bounded-merge', 'merge-replace', 'merge-replace');
  // BOUNDED_MERGE 列
  d('remove', 'bounded-merge', 'replace'); d('replace', 'bounded-merge', 'replace'); d('append', 'bounded-merge', null);
  d('prepend', 'bounded-merge', null); d('merge', 'bounded-merge', 'bounded-merge'); d('merge-super', 'bounded-merge', null);
  d('merge-replace', 'bounded-merge', 'merge-replace'); d('bounded-merge', 'bounded-merge', 'bounded-merge');
  return Object.freeze(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Object.freeze(v)])));
})();
export { OP_COMBINE };

const fail = (message, props = {}) => {
  throw Object.assign(new Error(message), { failLoud: true, ...props });
};
const isTruthyFlag = (v) => v === 'true' || v === true || v === '1';

// -------- canonical node model --------

/** xml-loose XNode → 封闭键集规范节点 {tag, attrs, children, text, line, srcFile} */
export function canonicalize(xnode, srcFile) {
  const attrs = {};
  for (const [k, v] of xnode.attrs) attrs[k] = v;
  const children = [];
  const texts = [];
  for (const c of xnode.children) {
    if (c instanceof (xnode.constructor)) children.push(canonicalize(c, srcFile));
    else if (c.text !== undefined) texts.push(c.text);
    else if (c.cdata !== undefined) texts.push(c.cdata);
  }
  return { tag: xnode.tag, attrs, children, text: texts.join(''), line: xnode.line ?? 1, srcFile };
}

const cloneNode = (n) => ({
  tag: n.tag,
  attrs: { ...n.attrs },
  children: n.children.map(cloneNode),
  text: n.text,
  line: n.line,
  srcFile: n.srcFile,
});

const truthyAttr = (node, name) => Object.hasOwn(node.attrs, name) && isTruthyFlag(node.attrs[name]);
const getOverride = (node, { forPrototype = false, defaultOverride = null } = {}) => {
  const v = node.attrs[forPrototype ? 'x:prototype-override' : 'x:override'];
  if (v !== undefined) {
    if (!MERGE_OPERATORS.includes(v)) {
      fail(`invalid x:override operator: "${v}" (closed set: ${MERGE_OPERATORS.join('/')})`, { exitCode: 1 });
    }
    return v;
  }
  return defaultOverride;
};

const resolveSuperTag = (node, tag) => node.children.find((c) => c.tag === tag) ?? null;

/** 两节点合并（DeltaMerger.merge 移植）。返回合并后的 base 节点（就地修改）。 */
export function mergeNodes(base, derived, ctx = {}) {
  const { forPrototype = false, defaultOverride = DEFAULT_MERGE_OPERATOR, keyAttr = null } = ctx;
  const opA = base ? getOverride(base, { forPrototype, defaultOverride: null }) : null;
  const opB = getOverride(derived, { forPrototype, defaultOverride });
  if (!base) {
    // 平台 mergeNode(xa==null) 直接返回基类克隆，不写 override 标记
    return cloneNode(derived);
  }
  const combined = opA == null ? opB : OP_COMBINE[opA]?.[opB];
  if (combined === undefined || combined === null) {
    fail(`merge not allowed: base operator "${opA}" with derived operator "${opB}" (OverrideHelper combination is null)`
      + ` @${derived.srcFile}:${derived.line}`, { exitCode: 1 });
  }
  if (base && !forPrototype && truthyAttr(base, 'x:final')) {
    fail(`x:final node <${base.tag}> @${base.srcFile}:${base.line} must not be overridden by @${derived.srcFile}:${derived.line}`,
      { exitCode: 1 });
  }
  if (base) {
    delete base.attrs['x:abstract']; // 被覆盖后不再是 abstract
    for (const marker of ['x:inherit', 'x:virtual']) {
      if (Object.hasOwn(derived.attrs, marker)) {
        if (marker === 'x:inherit') {
          fail(`x:inherit is comment-only in xdsl.xdef (:57) and not part of the DslNode attribute set (:62-67); not implemented @${derived.srcFile}:${derived.line}`,
            { exitCode: 1 });
        }
        delete derived.attrs[marker];
      }
    }
  }
  const childDefault = derived.attrs['x:default-override'] ?? (base?.attrs['x:default-override'] ?? null);
  const childCtx = { forPrototype, defaultOverride: childDefault ?? DEFAULT_MERGE_OPERATOR, keyAttr };

  const mergeAttrs = () => {
    if (base.tag !== derived.tag) base.tag = derived.tag; // 平台 mergeAttrs：异名时以派生方标签为准
    if (base) Object.assign(base.attrs, derived.attrs);
  };
  const replaceBody = () => {
    base.children = derived.children.map(cloneNode);
    base.text = derived.text;
  };

  switch (opB) {
    case 'remove': {
      // overrideRemove：保留唯一键（x:key-attr 命名属性或 x:id），清空其余属性与内容；
      // 标记 abstract 由清理阶段删除
      const ka = keyAttr ?? base.attrs['x:key-attr'];
      const keepKey = ka && Object.hasOwn(base.attrs, ka) ? { [ka]: base.attrs[ka] }
        : (Object.hasOwn(base.attrs, 'x:id') ? { 'x:id': base.attrs['x:id'] } : {});
      base.attrs = { ...keepKey };
      base.children = [];
      base.text = '';
      base.attrs['x:abstract'] = true;
      break;
    }
    case 'replace': {
      base.attrs = {};
      mergeAttrs();
      replaceBody();
      break;
    }
    case 'prepend':
    case 'append': {
      mergeAttrs();
      // normalizeMergeSuper：base 前一算子为 prepend 时补 <x:super/> 于尾，为 append 时补于首
      if (base && (opA === 'prepend' || opA === 'append')) {
        const superTag = forPrototype ? 'x:prototype-super' : 'x:super';
        if (!resolveSuperTag(base, superTag)) {
          const ph = { tag: superTag, attrs: {}, children: [], text: '', line: base.line, srcFile: base.srcFile };
          if (opA === 'prepend') base.children.push(ph); else base.children.unshift(ph);
        }
      }
      base.children = opB === 'append'
        ? [...base.children, ...derived.children.map(cloneNode)]
        : [...derived.children.map(cloneNode), ...base.children];
      if (derived.text.trim()) base.text = derived.text;
      break;
    }
    case 'merge':
    case 'bounded-merge': {
      mergeAttrs();
      const bounded = opB === 'bounded-merge';
      if (derived.children.length > 0) {
        if (base.children.length === 0) {
          base.text = derived.text;
          base.children = derived.children.map(cloneNode);
        } else {
          mergeChildren(base, derived, childCtx, bounded);
        }
      } else if (derived.text.trim()) {
        base.text = derived.text;
      } else if (bounded) {
        base.children = [];
        base.text = '';
      }
      break;
    }
    case 'merge-replace': {
      mergeAttrs();
      replaceBody();
      break;
    }
    case 'merge-super': {
      mergeAttrs();
      const superTag = forPrototype ? 'x:prototype-super' : 'x:super';
      const ph = resolveSuperTag(derived, superTag);
      if (!ph) {
        fail(`merge-super requires <${superTag}/> placeholder in derived node @${derived.srcFile}:${derived.line}`,
          { exitCode: 1 });
      }
      if (ph.children.length || ph.text.trim()) {
        fail(`<${superTag}/> placeholder must not have body @${derived.srcFile}:${derived.line}`, { exitCode: 1 });
      }
      // replaceSuper：占位符被 base 克隆替换 → 结果 = derived（含 base 嵌入）
      const merged = cloneNode(derived);
      const idx = merged.children.findIndex((c) => c.tag === superTag);
      merged.children[idx] = cloneNode(base);
      Object.assign(base, merged);
      break;
    }
    default:
      fail(`unreachable operator ${opB}`, { exitCode: 1 });
  }
  base.attrs['x:override'] = combined;
  return base;
}

const childKey = (child, keyAttr) => {
  if (child.attrs['x:id'] !== undefined) return `id:${child.attrs['x:id']}`;
  if (keyAttr && child.attrs[keyAttr] !== undefined) return `kv:${keyAttr}=${child.attrs[keyAttr]}`;
  return null;
};

/** DeltaMerger.mergeChildren 移植：键配对 → 标签配对 → 顺序交织 / bounded 裁剪 */
function mergeChildren(a, b, ctx, bounded) {
  const keyAttr = a.attrs['x:key-attr'] ?? null;

  const indexBy = (list) => {
    const keys = new Map();
    const tags = new Map();
    list.forEach((c, i) => {
      const k = childKey(c, keyAttr);
      if (k) { if (!keys.has(k)) keys.set(k, []); keys.get(k).push(i); }
      if (!tags.has(c.tag)) tags.set(c.tag, []);
      tags.get(c.tag).push(i);
    });
    return { keys, tags };
  };
  const ia = indexBy(a.children);
  const ib = indexBy(b.children);
  const usedA = new Set();
  const matchOfB = new Array(b.children.length).fill(-1);

  // 键配对（x:id / key-attr）
  ib.keys.forEach((bIdxList, k) => {
    const aIdxList = ia.keys.get(k) ?? [];
    aIdxList.forEach((ai, i) => {
      const bi = bIdxList[i];
      if (bi !== undefined && matchOfB[bi] === -1) { matchOfB[bi] = ai; usedA.add(ai); }
    });
  });
  // 标签配对：同标签按序消耗未匹配 a 槽位
  ib.tags.forEach((bIdxList, tag) => {
    const aIdxList = (ia.tags.get(tag) ?? []).filter((ai) => !usedA.has(ai));
    aIdxList.forEach((ai, i) => {
      const bi = bIdxList[i];
      if (bi !== undefined && matchOfB[bi] === -1) { matchOfB[bi] = ai; usedA.add(ai); }
    });
  });

  // 递归合并配对节点
  matchOfB.forEach((ai, bi) => {
    if (ai >= 0) mergeNodes(a.children[ai], b.children[bi], { ...ctx, keyAttr });
  });

  if (bounded) {
    // 只保留派生节点定义过的子节点：配对合并结果按 b 序 + b 独有子节点
    a.children = b.children.map((c, bi) => (matchOfB[bi] >= 0 ? a.children[matchOfB[bi]] : cloneNode(c)));
    return;
  }
  // 非bounded：保 a 序，b 独有子节点按 b 序插入到其后继配对锚之前
  const result = [];
  let bi = 0;
  a.children.forEach((c, ai) => {
    const m = matchOfB.indexOf(ai);
    if (m >= 0) {
      while (bi < m) { result.push(cloneNode(b.children[bi])); bi++; }
      bi = m + 1;
    }
    result.push(c);
  });
  while (bi < b.children.length) { result.push(cloneNode(b.children[bi])); bi++; }

  // x:before / x:after 排序（按 x:id / key-attr 引用值；解析失败 fail-loud）。
  // 每个标记节点只应用一次移动（应用后即从待处理集合移除），保证确定性收敛。
  const findIdx = (list, ref, exclude) => list.findIndex((c, i) => i !== exclude
    && (c.attrs['x:id'] === ref || (keyAttr && c.attrs[keyAttr] === ref) || c.tag === ref));
  const pending = result
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.attrs['x:before'] !== undefined || c.attrs['x:after'] !== undefined)
    .map((e) => e.c);
  for (const c of pending) {
    const i = result.indexOf(c);
    const before = c.attrs['x:before'];
    const after = c.attrs['x:after'];
    let insertIdx;
    if (before !== undefined) {
      const j = findIdx(result, before, i);
      if (j < 0) fail(`x:before reference "${before}" not resolvable @${c.srcFile}:${c.line}`, { exitCode: 1 });
      insertIdx = j > i ? j - 1 : j;
    } else {
      const j = findIdx(result, after, i);
      if (j < 0) fail(`x:after reference "${after}" not resolvable @${c.srcFile}:${c.line}`, { exitCode: 1 });
      insertIdx = j > i ? j : j + 1;
    }
    result.splice(i, 1);
    result.splice(insertIdx, 0, c);
  }
  a.children = result;
}

// -------- prototype / cleanup / strip --------

/**
 * DeltaMerger.processPrototype 移植：兄弟原型继承（递归链）。
 * 键解析：父节点 x:key-attr → x:id → 启发式 id/name 属性（heuristic，标注于 CHILD_KEY_RESOLUTION）。
 * policy='fail' 缺失原型 fail-loud；policy='register'（语料装载，无逐节点 xdef）登记为
 * UNMODELED(prototype-target-unresolved) 分母，不冒充合并成功。
 */
export function processPrototypes(node, stats = { prototypeMerges: 0, unresolvedPrototypes: [] }, policy = 'fail') {
  for (const child of node.children) processPrototypes(child, stats, policy);
  const keyAttr = node.attrs['x:key-attr'] ?? null;
  node.children.forEach((child, i) => {
    const pv = child.attrs['x:prototype'];
    if (pv === undefined) return;
    delete child.attrs['x:prototype'];
    let template = node.children.find((s) => s !== child
      && ((keyAttr && s.attrs[keyAttr] === pv) || s.attrs['x:id'] === pv
        || s.attrs['id'] === pv || s.attrs['name'] === pv));
    if (!template) {
      if (policy === 'register') {
        stats.unresolvedPrototypes.push({
          tag: child.tag, prototype: pv, line: child.line, srcFile: child.srcFile,
          reason: 'UNMODELED(prototype-target-unresolved)',
          note: 'prototype key resolution requires xdef:key-attr/xdef:unique-attr (WI3 scope); heuristic id/name fallback did not resolve',
        });
        return;
      }
      fail(`x:prototype "${pv}" target not found among siblings of <${child.tag}> @${child.srcFile}:${child.line}`,
        { exitCode: 1 });
    }
    const basePv = template.attrs['x:prototype'];
    if (basePv !== undefined) {
      delete template.attrs['x:prototype'];
      template = resolvePrototypeChain(node.children, template, basePv, keyAttr, child);
    }
    const merged = mergeNodes(cloneNode(template), child, { forPrototype: true });
    node.children[i] = merged;
    stats.prototypeMerges++;
  });
  return stats;
}

function resolvePrototypeChain(siblings, template, pv, keyAttr, origin) {
  let next = siblings.find((s) => s !== template
    && ((keyAttr && s.attrs[keyAttr] === pv) || s.attrs['x:id'] === pv
      || s.attrs['id'] === pv || s.attrs['name'] === pv));
  if (!next) {
    fail(`x:prototype chain "${pv}" target not found @${origin.srcFile}:${origin.line}`, { exitCode: 1 });
  }
  const npv = next.attrs['x:prototype'];
  if (npv !== undefined) {
    delete next.attrs['x:prototype'];
    next = resolvePrototypeChain(siblings, next, npv, keyAttr, origin);
  }
  return next;
}

/** 合并整理阶段：未被继承的 abstract / virtual 节点删除（返回删除计数）。 */
export function cleanupAbstractVirtual(node) {
  const kept = [];
  let removed = 0;
  for (const c of node.children) {
    if (truthyAttr(c, 'x:abstract') || truthyAttr(c, 'x:virtual')) { removed++; continue; }
    removed += cleanupAbstractVirtual(c);
    kept.push(c);
  }
  node.children = kept;
  return removed;
}

/** 合并完成后的 x 命名空间剥离（xdsl.xdef:2-4：合并完成后 x 内容删除；保留 x:schema）。 */
export function stripXNamespace(node, record = { attrs: new Set(), children: new Set() }) {
  for (const k of Object.keys(node.attrs)) {
    if (k.startsWith('x:') && k !== 'x:schema') { record.attrs.add(k); delete node.attrs[k]; }
  }
  node.children = node.children.filter((c) => {
    if (c.tag.startsWith('x:')) { record.children.add(c.tag); return false; }
    stripXNamespace(c, record);
    return true;
  });
  return record;
}

// -------- v-path 解析与合并链 --------

/** x:extends v-path 列表：CSV 解析；返回声明序 [A, B]（A 为最深基类，B extends A）。 */
export function parseVPathList(value) {
  if (value === undefined) return null;
  const list = String(value).split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  if (!list.length) fail('x:extends must not be empty', { exitCode: 1 });
  return list;
}

const absoluteVPath = (basePath, rel) => {
  if (rel.startsWith('/')) return rel;
  const dir = basePath.includes('/') ? basePath.slice(0, basePath.lastIndexOf('/')) : '';
  return `${dir}/${rel}`;
};

/** VFS 抽象：resolve(vpath) 层叠选择 _delta/<layer>，read 取 committed 内容。 */
export class Vfs {
  constructor({ index, read, layers = DEFAULT_DELTA_LAYERS }) {
    this.index = index; // { base: Map<vpath, fullpath>, delta: Map<layer, Map<vpath, fullpath>> }
    this.read = read;
    this.layers = layers;
  }
  /** 层叠选择：高优先层（layers 末位）在前；exclude 用于 super 解析跳过当前文件；
   *  layersUpTo：super 向下层解析时只看严格低于当前层的层（平台 delta 层叠语义）。 */
  resolve(vpath, { exclude = null, layersUpTo = null } = {}) {
    const layerList = this.layers.slice(0, layersUpTo ?? this.layers.length);
    for (const layer of [...layerList].reverse()) {
      const list = (this.index.delta.get(layer)?.get(vpath) ?? []).filter((f) => f !== exclude);
      if (list.length === 1) return { kind: 'delta', layer, fullpath: list[0] };
      if (list.length > 1) return { kind: 'delta', layer, fullpath: list[0], ambiguous: list };
    }
    const list = (this.index.base.get(vpath) ?? []).filter((f) => f !== exclude);
    if (list.length === 1) return { kind: 'base', layer: null, fullpath: list[0] };
    if (list.length > 1) return { kind: 'base', layer: null, fullpath: list[0], ambiguous: list };
    return null;
  }
  layerIndex(layer) { return this.layers.indexOf(layer); }
  /** 读取解析后的 v-path 内容（层叠选择后）。 */
  content(vpath, { exclude = null, layersUpTo = null } = {}) {
    const hit = this.resolve(vpath, { exclude, layersUpTo });
    if (!hit) return null;
    if (hit.ambiguous) {
      fail(`ambiguous v-path resolution (${hit.ambiguous.length} candidates) for "${vpath}": ${hit.ambiguous.join(', ')}`, { exitCode: 1 });
    }
    return { ...hit, content: this.read(hit.fullpath) };
  }
}

const normalizeRel = (p) => p.split(path.sep).join('/');

/** ERP committed VFS：git ls-tree/grep/show，绝不读工作区文件。 */
export class ErpVfs extends Vfs {
  constructor({ erpRoot, commit = DEFAULT_ERP_COMMIT, layers = DEFAULT_DELTA_LAYERS } = {}) {
    const git = (args, opts = {}) => {
      const r = spawnSync('git', args, { cwd: erpRoot, encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
      if (r.status !== 0) fail(`git ${args.join(' ')} failed in ${erpRoot}: ${r.stderr.trim()}`, { exitCode: 1 });
      return r.stdout;
    };
    git(['cat-file', '-e', `${commit}^{commit}`]);
    const files = git(['ls-tree', '-r', '--name-only', commit]).split('\n').filter((f) => f.includes('/_vfs/'));
    const base = new Map();
    const delta = new Map();
    for (const f of files) {
      const vpath = normalizeRel(f.slice(f.indexOf('/_vfs/') + 6));
      const m = vpath.match(/^_delta\/([^/]+)\/(.+)$/);
      if (m) {
        if (!delta.has(m[1])) delta.set(m[1], new Map());
        const cur = delta.get(m[1]).get(m[2]) ?? [];
        delta.get(m[1]).set(m[2], [...cur, f]);
      } else {
        const cur = base.get(vpath) ?? [];
        base.set(vpath, [...cur, f]);
      }
    }
    super({ index: { base, delta }, read: null, layers });
    this.commit = commit;
    this.erpRoot = erpRoot;
    this.allFiles = files;
    this.cache = new Map();
    this._git = git;
  }

  grepFiles(pattern, pathspec = []) {
    const args = ['grep', '-l', pattern, this.commit, ...pathspec];
    const r = this._git(args);
    return r.split('\n').filter((l) => l.trim().length > 0).map((l) => l.replace(new RegExp(`^${this.commit}:`), ''));
  }

  readContent(fullpath) {
    if (!this.cache.has(fullpath)) {
      const r = spawnSync('git', ['show', `${this.commit}:${fullpath}`], { cwd: this.erpRoot, encoding: 'utf8', maxBuffer: 1 << 28 });
      if (r.status !== 0) fail(`git show ${this.commit}:${fullpath} failed: ${r.stderr.trim()}`, { exitCode: 1 });
      this.cache.set(fullpath, r.stdout);
    }
    return this.cache.get(fullpath);
  }

  content(vpath, { exclude = null } = {}) {
    const hit = this.resolve(vpath, { exclude });
    if (!hit) return null;
    return { ...hit, content: this.readContent(hit.fullpath) };
  }
}

const XPL_GENERATION_SET = new Set(XPL_GENERATION_KEYS);
const PLATFORM_JAVA_SET = new Set(PLATFORM_JAVA_EXTENSION_KEYS);

function collectUnmodeled(node, sink) {
  for (const [k, v] of Object.entries(node.attrs)) {
    if (XPL_GENERATION_SET.has(k)) sink.push({ key: k, reason: UNMODELED_XPL_GENERATION, value: v, line: node.line });
    else if (PLATFORM_JAVA_SET.has(k)) sink.push({ key: k, reason: UNMODELED_PLATFORM_JAVA_EXTENSION, value: v, line: node.line });
  }
  for (const c of node.children) {
    if (XPL_GENERATION_SET.has(c.tag)) sink.push({ key: c.tag, reason: UNMODELED_XPL_GENERATION, value: '', line: c.line });
    else if (PLATFORM_JAVA_SET.has(c.tag)) sink.push({ key: c.tag, reason: UNMODELED_PLATFORM_JAVA_EXTENSION, value: '', line: c.line });
    collectUnmodeled(c, sink);
  }
  return sink;
}

/** 记录源树中带 x:override 的节点 tag 链（合并存活重放用）。 */
function collectOverrideNodes(node, chain = [], sink = []) {
  const op = node.attrs['x:override'];
  const nextChain = [...chain, node.tag];
  if (op !== undefined) sink.push({ operator: op, tagChain: nextChain, line: node.line });
  for (const c of node.children) collectOverrideNodes(c, nextChain, sink);
  return sink;
}

/** tag 链在合并结果中的存活判定（按序严格匹配 tag 序列）。 */
function tagChainSurvives(node, tagChain) {
  if (node.tag !== tagChain[0]) return false;
  if (tagChain.length === 1) return true;
  return node.children.some((c) => tagChainSurvives(c, tagChain.slice(1)));
}

const detachXMergeChildren = (root, unmodeled) => {
  const keep = [];
  for (const c of root.children) {
    if (XPL_GENERATION_SET.has(c.tag) || PLATFORM_JAVA_SET.has(c.tag)) continue; // 登记后不求值/不参与合并
    keep.push(c);
  }
  root.children = keep;
  return unmodeled;
};

/**
 * 解析并合并一个 v-path 模型（x:extends 链 + gen/post-extends 登记 + prototype + 清理 + 剥离）。
 * 返回 { root, chain, unmodeled, overrides, stats, resolution }；missing/cyclic fail-loud。
 */
export function loadMergedModel(vfs, vpath, { stack = [], origin = null, implicitSuper = false, excludeSelf = null, layersUpTo = null } = {}) {
  const hit = vfs.content(vpath, { exclude: excludeSelf, layersUpTo });
  if (!hit) {
    fail(`v-path not resolvable in VFS: "${vpath}"${origin ? ` (referenced from ${origin})` : ''}`, { exitCode: 1 });
  }
  if (stack.includes(hit.fullpath) || stack.includes(vpath)) {
    fail(`cyclic x:extends chain: ${[...stack, hit.fullpath].join(' -> ')}`, { exitCode: 1 });
  }
  const root = canonicalize(parseXmlLoose(hit.content, { loose: true, onDuplicate: () => {} }), hit.fullpath);
  const unmodeled = collectUnmodeled(root, []).map((u) => ({ ...u, file: hit.fullpath }));
  const overrides = collectOverrideNodes(root);
  detachXMergeChildren(root, unmodeled);

  let extendsList = parseVPathList(root.attrs['x:extends']);
  // 平台 delta 装载器：无 x:extends 的 delta 文件隐式继承基础模型（仅对真正落在 delta 层的文件生效）
  if (!extendsList && implicitSuper && hit.kind === 'delta') extendsList = ['super'];
  let chain = [];
  if (extendsList) {
    for (let declared of extendsList) {
      let parentVpath;
      if (declared === 'none') { chain = []; continue; }
      if (declared === 'super') {
        parentVpath = vpath; // super: 解析同 v-path 的下层基模型
      } else {        parentVpath = absoluteVPath(vpath, declared);
      }
      const parent = loadMergedModel(vfs, parentVpath, {
        stack: [...stack, hit.fullpath], origin: hit.fullpath,
        excludeSelf: declared === 'super' ? hit.fullpath : null,
        // super 只向下层解析：当前文件在 delta 层 i 时，父层限于 0..i-1 与 base
        layersUpTo: declared === 'super' && hit.kind === 'delta' ? vfs.layerIndex(hit.layer) : null,
      });
      unmodeled.push(...parent.unmodeled.filter((u) => u.file !== hit.fullpath));
      chain.push(...parent.chainNodes, parent.root);
    }
  }
  // 从最深基类向 current 逐层合并（xdsl.xdef:20-35 合并链）
  const merged = chain.length
    ? mergeNodes(chain.reduce((acc, n) => mergeNodes(acc, n, {})), root, {})
    : mergeNodes(null, root, {});

  const stats = processPrototypes(merged, undefined, 'register');
  const removed = cleanupAbstractVirtual(merged);
  const stripped = stripXNamespace(merged);
  for (const u of stats.unresolvedPrototypes) unmodeled.push({ key: `x:prototype:${u.tag}`, reason: u.reason, line: u.line, note: u.note });
  // 聚合去重（同链父模型可能被多个父引用装载两次）
  const seen = new Set();
  const unmodeledDedup = unmodeled.filter((u) => {
    const k = JSON.stringify([u.key, u.reason, u.line, u.file, u.note ?? '']);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return {
    root: merged,
    chainNodes: chain,
    chain: [...chain.map((n) => n.srcFile), hit.fullpath],
    unmodeled: unmodeledDedup,
    overrides,
    stats: { ...stats, abstractVirtualRemoved: removed, strippedAttrs: [...stripped.attrs].sort(), strippedChildren: [...stripped.children].sort() },
    resolution: hit,
    declaredExtends: extendsList,
  };
}

// -------- ERP 语义视图与一致性夹具 --------

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort((x, y) => x.localeCompare(y)).map((k) => [k, canonical(value[k])]));
  }
  return value;
}
export const stableStringify = (v) => JSON.stringify(canonical(v));

const originOf = (fullpath) => {
  if (fullpath.includes('/_delta/')) return 'delta';
  if (fullpath.includes('/_gen/')) return '_gen';
  return 'handwritten';
};

/**
 * 构建 ERP xtend 合并语义视图：_delta 全量合并重放 + replace 布局字段存活重放 +
 * x:gen-extends UNMODELED 分母登记。全部确定性、键排序、runId 内容哈希。
 */
export function buildXtendSemanticView({ erpRoot, erpCommit = DEFAULT_ERP_COMMIT, schemaRoot = null, deltaLayers = DEFAULT_DELTA_LAYERS } = {}) {
  const vfs = new ErpVfs({ erpRoot, commit: erpCommit, layers: deltaLayers });

  const schemaFiles = schemaRoot ? enumerateAuthorityXdefs(schemaRoot).map((f) => normalizeRel(path.relative(path.resolve(schemaRoot), f))) : null;
  if (schemaFiles && schemaFiles.length !== 117) {
    fail(`authority schema expected 117 xdefs, found ${schemaFiles.length} at ${schemaRoot}`, { exitCode: 1 });
  }

  const deltaPaths = vfs.allFiles.filter((f) => f.includes('/_delta/'));
  const productionDeltaPaths = deltaPaths.filter((f) => !f.includes('/src/test/resources/'));
  const anyReplacePaths = vfs.grepFiles('x:override="replace"', ['*.view.xml']);
  const layoutReplacePaths = vfs.grepFiles('<layout x:override="replace"', ['*.view.xml']);
  const genExtendsPaths = vfs.grepFiles('x:gen-extends');
  const genExtendsByExtension = {};
  for (const f of genExtendsPaths) {
    const ext = path.posix.extname(f) || '(none)';
    genExtendsByExtension[ext] = (genExtendsByExtension[ext] ?? 0) + 1;
  }

  const nodes = [];
  const pushNode = (rec) => nodes.push(rec);

  // 1) _delta 全量：合并重放（显式 super / 显式链 / 隐式 delta 影子继承 / 无基新资源）
  for (const full of deltaPaths) {
    const vpath = normalizeRel(full.slice(full.indexOf('/_vfs/') + 6)).replace(/^_delta\/[^/]+\//, '');
    const declared = vfs.readContent(full).match(/x:extends="([^"]*)"/)?.[1] ?? null;
    const baseHit = vfs.resolve(vpath, { exclude: full });
    const ownLayer = hit2Layer(full);
    const sameLayerList = vfs.index.delta.get(ownLayer)?.get(vpath) ?? [];
    if (sameLayerList.length > 1) {
      // 同层多模块候选（测试 classpath 影子）：登记歧义，不做合并重放
      pushNode({
        subject: `vfs:${vpath}`,
        file: full,
        line: 2,
        layerChain: [ownLayer],
        origin: originOf(full),
        mechanism: 'delta-ambiguous-layer',
        resolvedFrom: [],
        baseResolvable: false,
        replacedNodes: [],
        operators: {},
        unmodeled: [{ key: '_delta', reason: 'UNMODELED(delta-layer-ambiguous)', line: 2, note: `${sameLayerList.length} same-layer candidates for this v-path across test classpaths; merged replay not attributable to a single VFS root` }],
      });
      continue;
    }
    if (!baseHit && !declared) {
      pushNode({
        subject: `vfs:${vpath}`,
        file: `${full}:2`,
        line: 2,
        layerChain: [hit2Layer(full)],
        origin: originOf(full),
        mechanism: 'delta-new-resource',
        resolvedFrom: [],
        baseResolvable: false,
        replacedNodes: [],
        operators: {},
        unmodeled: [],
      });
      continue;
    }
    if (!baseHit && declared.split(',').map((s) => s.trim()).includes('super')) {
      // x:extends="super" 的基模型不在语料内（同 v-path 无 _delta 外文件）：
      // 按独立解析类登记，不做合并重放，不冒充通过
      pushNode({
        subject: `vfs:${vpath}`,
        file: full,
        line: 2,
        layerChain: [hit2Layer(full)],
        origin: originOf(full),
        mechanism: 'x-extends-super-base-absent',
        resolvedFrom: [],
        baseResolvable: false,
        replacedNodes: [],
        operators: {},
        unmodeled: [{ key: 'x:extends', reason: 'UNMODELED(super-base-absent)', line: 2, note: 'declared super extends but no base resource at the same v-path; replay impossible, registered not simulated' }],
      });
      continue;
    }
    if (!baseHit) fail(`delta base not resolvable for ${vpath} (declared x:extends="${declared}")`, { exitCode: 1 });
    const model = loadMergedModel(vfs, vpath, {
      origin: full,
      implicitSuper: !declared, // 平台 delta 装载器：无 x:extends 的 delta 文件隐式继承基础模型
      excludeSelf: full,
    });
    const mechanism = declared
      ? (declared.split(',').map((s) => s.trim()).includes('super') ? 'x-extends-super' : 'x-extends-explicit')
      : 'delta-dir-shadow';
    const replaceChecks = model.overrides.filter((o) => o.operator === 'replace')
      .map((o) => ({ ...o, survived: tagChainSurvives(model.root, o.tagChain) }));
    pushNode({
      subject: `vfs:${vpath}`,
      file: full,
      line: 2,
      layerChain: [hit2Layer(full)],
      origin: originOf(full),
      mechanism,
      ...(mechanism === 'delta-dir-shadow' ? { implicitSuper: true, epistemic: 'heuristic' } : {}),
      resolvedFrom: [full, ...model.chain],
      replacedNodes: replaceChecks,
      operators: countOperators(model.overrides),
      unmodeled: model.unmodeled.map(({ key, reason, line }) => ({ key, reason, line })),
      prototypeMerges: model.stats.prototypeMerges,
      abstractVirtualRemoved: model.stats.abstractVirtualRemoved,
    });
  }

  // 2) 242 any-replace view.xml：replace 字段存活重放（合并链含 x:extends 基模型）
  for (const full of anyReplacePaths) {
    const vpath = normalizeRel(full.slice(full.indexOf('/_vfs/') + 6));
    if (full.includes('/_delta/')) continue; // 已在 delta 全量中
    const model = loadMergedModel(vfs, vpath, { origin: full });
    const replaceChecks = model.overrides.filter((o) => o.operator === 'replace')
      .map((o) => ({ ...o, survived: tagChainSurvives(model.root, o.tagChain) }));
    const replaceLines = replaceChecks.filter((o) => o.survived === false);
    pushNode({
      subject: `vfs:${vpath}`,
      file: `${full}:2`,
      line: 2,
      layerChain: [hit2Layer(full)],
      origin: originOf(full),
      mechanism: model.declaredExtends ? 'x-extends-explicit' : 'self-contained',
      resolvedFrom: [full, ...model.chain],
      replacedNodes: replaceChecks,
      operators: countOperators(model.overrides),
      unmodeled: model.unmodeled.map(({ key, reason, line }) => ({ key, reason, line })),
      prototypeMerges: model.stats.prototypeMerges,
      abstractVirtualRemoved: model.stats.abstractVirtualRemoved,
      allReplacedSurvived: replaceChecks.every((r) => r.survived),
      ...(replaceLines.length ? { unSurvived: replaceLines } : {}),
    });
  }

  nodes.sort((a, b) => a.subject.localeCompare(b.subject));

  // 口径交叉对账：anyReplace(242) vs layoutReplace(241)，归因 x:override=replace 出现在非 <layout>
  const layoutSet = new Set(layoutReplacePaths);
  const attribution = anyReplacePaths.filter((f) => !layoutSet.has(f)).map((f) => {
    const text = vfs.readContent(f);
    const lines = [];
    text.split('\n').forEach((l, i) => { if (l.includes('x:override="replace"')) lines.push(i + 1); });
    const tags = lines.map((ln) => text.split('\n')[ln - 1].trim().match(/^<([A-Za-z-]+)/)?.[1] ?? null);
    return { file: f, replaceLines: lines, elements: tags };
  });

  const denominators = {
    deltaFiles: deltaPaths.length,
    productionDeltaFiles: productionDeltaPaths.length,
    testDeltaFiles: deltaPaths.length - productionDeltaPaths.length,
    deltaDeclaredXExtendsSuper: deltaPaths.filter((f) => vfs.readContent(f).includes('x:extends="super"')).length,
    deltaWithXExtendsSuper: nodes.filter((n) => n.mechanism === 'x-extends-super' || n.mechanism === 'x-extends-super-base-absent').length,
    deltaSuperBaseAbsentFiles: nodes.filter((n) => n.mechanism === 'x-extends-super-base-absent').length,
    deltaDirShadowOrExplicit: nodes.filter((n) => n.file.includes('/_delta/')
      && (n.mechanism === 'delta-dir-shadow' || n.mechanism === 'x-extends-explicit')).length,
    deltaNewResourceFiles: nodes.filter((n) => n.mechanism === 'delta-new-resource').length,
    deltaAmbiguousLayerFiles: nodes.filter((n) => n.mechanism === 'delta-ambiguous-layer').length,
    anyReplaceViewFiles: anyReplacePaths.length,
    layoutReplaceViewFiles: layoutReplacePaths.length,
    genExtendsFiles: genExtendsPaths.length,
    genExtendsByExtension: Object.fromEntries(Object.entries(genExtendsByExtension).sort(([a], [b]) => a.localeCompare(b))),
    genExtendsDisposition: UNMODELED_XPL_GENERATION,
    genExtendsEvaluated: 0,
    xplGenerationKeys: [...XPL_GENERATION_KEYS],
    platformJavaExtensionKeys: [...PLATFORM_JAVA_EXTENSION_KEYS],
    ...(schemaFiles ? { schemaXdefFiles: schemaFiles.length } : {}),
  };

  const runId = sha256(stableStringify({
    erpCommit, fileIndex: vfs.allFiles, deltaLayers: [...deltaLayers], ...(schemaFiles ? { schemaFiles } : {}),
  }));

  return {
    viewKind: 'xtend-merged-view-v1',
    domain: 'dsl-semantic-analysis',
    workItem: 'M1-WI2',
    erpCommit,
    erpReadPolicy: 'git-show-committed-content-only',
    ...(schemaFiles ? { schemaRootLabel: 'entropy:nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema', schemaXdefFiles: schemaFiles.length } : {}),
    runId,
    childKeyResolution: CHILD_KEY_RESOLUTION,
    unmodeledPolicy: {
      xplGeneration: UNMODELED_XPL_GENERATION,
      platformJavaExtension: UNMODELED_PLATFORM_JAVA_EXTENSION,
      xInherit: 'comment-only in xdsl.xdef (:57), not a DslNode attr (:62-67); input carrying it fails loud',
    },
    mergeChainSemantics: {
      declaredChain: 'F extends E extends currentNode extends D extends C extends B extends A (xdsl.xdef:29-32)',
      linearization: 'x:extends="A,B" -> A deepest base (B extends A), gen-extends segments after static parents, post-extends after current',
      operators: [...MERGE_OPERATORS],
      defaultOperator: DEFAULT_MERGE_OPERATOR,
      combinationTable: OP_COMBINE,
      combinationSource: 'io.nop.xlang.delta.OverrideHelper.s_mapping (entropy HEAD, ported verbatim)',
    },
    denominators,
    crossCheck: {
      anyReplaceMinusLayoutReplace: attribution,
      layoutOverrideReportAlignment: attribution.length === 1,
    },
    nodes,
  };
}

const hit2Layer = (full) => {
  const m = full.match(/\/_delta\/([^/]+)\//);
  return m ? m[1] : 'base';
};
const countOperators = (overrides) => {
  const c = {};
  for (const o of overrides) c[o.operator] = (c[o.operator] ?? 0) + 1;
  return Object.fromEntries(Object.entries(c).sort(([a], [b]) => a.localeCompare(b)));
};

/** ERP 一致性夹具断言（--conformance）。全部通过返回 { ok: true, checks }，否则 ok:false。 */
export function runConformance({ erpRoot, erpCommit = DEFAULT_ERP_COMMIT } = {}) {
  const view = buildXtendSemanticView({ erpRoot, erpCommit });
  const d = view.denominators;
  const checks = [];
  const chk = (id, ok, expected, actual) => checks.push({ id, ok, expected, actual });

  chk('erp-commit-present', true, erpCommit, view.erpCommit);
  chk('any-replace-view-files', d.anyReplaceViewFiles === 242, 242, d.anyReplaceViewFiles);
  chk('layout-replace-view-files', d.layoutReplaceViewFiles === 241, 241, d.layoutReplaceViewFiles);
  const att = view.crossCheck.anyReplaceMinusLayoutReplace;
  chk('replace-attribution-single-file', att.length === 1, 1, att.length);
  chk('replace-attribution-file',
    att.length === 1 && att[0].file.endsWith('ErpMdMaterialCategory/ErpMdMaterialCategory.view.xml'),
    'ErpMdMaterialCategory.view.xml', att.map((a) => a.file.split('/').pop()).join(','));
  chk('replace-attribution-lines', att.length === 1 && JSON.stringify(att[0].replaceLines) === JSON.stringify([71, 87]), '71,87',
    att.map((a) => a.replaceLines.join(',')).join(';'));
  chk('replace-attribution-elements', att.length === 1 && JSON.stringify(att[0].elements) === JSON.stringify(['table', 'table']),
    'table,table', att.map((a) => a.elements.join(',')).join(';'));
  chk('delta-files', d.deltaFiles === 32, 32, d.deltaFiles);
  chk('delta-production-files', d.productionDeltaFiles === 4, 4, d.productionDeltaFiles);
  chk('delta-super-declared', d.deltaDeclaredXExtendsSuper === 22, 22, d.deltaDeclaredXExtendsSuper);
  chk('delta-super-base-absent-registered', d.deltaSuperBaseAbsentFiles === 3, 3, d.deltaSuperBaseAbsentFiles);
  chk('delta-nonsuper-registered', d.deltaDirShadowOrExplicit === 9, 9, d.deltaDirShadowOrExplicit);
  chk('delta-new-resource-registered', d.deltaNewResourceFiles === 1, 1, d.deltaNewResourceFiles);
  chk('delta-ambiguous-layer-registered', d.deltaAmbiguousLayerFiles === 18, 18, d.deltaAmbiguousLayerFiles);
  const superNodes = view.nodes.filter((n) => n.mechanism === 'x-extends-super');
  chk('delta-super-base-resolvable', superNodes.every((n) => n.resolvedFrom.length >= 2), true,
    superNodes.filter((n) => n.resolvedFrom.length < 2).length);
  const allNodes = view.nodes.filter((n) => Array.isArray(n.replacedNodes));
  chk('replace-replay-all-survived', allNodes.every((n) => n.allReplacedSurvived !== false), true,
    allNodes.filter((n) => n.allReplacedSurvived === false).length);
  chk('replace-replay-count-positive', allNodes.reduce((s, n) => s + n.replacedNodes.length, 0) > 0, '>0',
    allNodes.reduce((s, n) => s + n.replacedNodes.length, 0));
  chk('gen-extends-registered-unmodeled', d.genExtendsFiles > 0 && d.genExtendsDisposition === UNMODELED_XPL_GENERATION
    && d.genExtendsEvaluated === 0, 'registered-not-evaluated', `${d.genExtendsFiles}/${d.genExtendsDisposition}/evaluated=${d.genExtendsEvaluated}`);
  chk('processed-files-unmodeled-registered', view.nodes.every((n) => Array.isArray(n.unmodeled)), true,
    view.nodes.filter((n) => !Array.isArray(n.unmodeled)).length);

  const summary = {
    conformanceKind: 'xtend-conformance-v1',
    domain: 'dsl-semantic-analysis',
    workItem: 'M1-WI2',
    erpCommit: view.erpCommit,
    runId: view.runId,
    denominators: d,
    checks,
    ok: checks.every((c) => c.ok),
  };
  return summary;
}

// -------- CLI --------

const DEFAULT_SCHEMA_ROOT = '/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema';
const DEFAULT_ERP_ROOT = '/Volumes/data2/app/nop-app-erp';

function parseArgs(argv) {
  const opts = { schemaRoot: null, erpRoot: DEFAULT_ERP_ROOT, out: null, conformance: false, erpCommit: DEFAULT_ERP_COMMIT, layers: [...DEFAULT_DELTA_LAYERS] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--schema-root') opts.schemaRoot = argv[++i];
    else if (a === '--erp-root') opts.erpRoot = argv[++i];
    else if (a === '--erp-commit') opts.erpCommit = argv[++i];
    else if (a === '--delta-layers') opts.layers = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--conformance') opts.conformance = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else fail(`unknown option: ${a}`, { exitCode: 2 });
  }
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write('usage: node tools/xtend-merge.mjs [--conformance] [--schema-root <dir>] --erp-root <dir> [--erp-commit <sha>] [--delta-layers l1,l2] [--out <file>]\n');
    return 0;
  }
  if (opts.out) assertOutputPathAllowed(opts.out);

  if (opts.conformance) {
    const summary = runConformance({ erpRoot: opts.erpRoot, erpCommit: opts.erpCommit });
    process.stdout.write(`${stableStringify(summary)}\n`);
    return summary.ok ? 0 : 1;
  }

  const view = buildXtendSemanticView({ erpRoot: opts.erpRoot, erpCommit: opts.erpCommit, schemaRoot: opts.schemaRoot, deltaLayers: opts.layers });
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, `${stableStringify(view)}\n`, 'utf8');
  }
  process.stdout.write(`${stableStringify({
    viewKind: view.viewKind,
    runId: view.runId,
    erpCommit: view.erpCommit,
    nodeCount: view.nodes.length,
    denominators: view.denominators,
    ...(opts.out ? { out: opts.out } : {}),
  })}\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[xtend-merge] ${err.message}\n`);
    process.exitCode = err.exitCode ?? 1;
  }
}
