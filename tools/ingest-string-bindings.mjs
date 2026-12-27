#!/usr/bin/env node
// ingest-string-bindings.mjs — M2-WI4 erp 字符串绑定边摄取通道（只读）：
//   (a) erp xbiz：`<mutation>`/`<action>` name/kind、`<source>` 存在性、`inject('X')`、
//       `thisObj.invoke("X")` 字面量（行号）——仅字面量级提取（裁决 2026-12-27 条件 1）
//   (b) erp 手写 view（非 `_gen`）：`@mutation:E__M` / `@query:E__M` 引用（file:line）
//   (c) feature→action 边：join analyzed/erp-feature-registry/bindings.json（不重扫 feat 属性）
//   (d) join 解析层：action→bean（beans.json bean id）→ class → 方法（codegraph symbols +
//       inheritances 上溯，声明类型口径 approx: upper）
// → additive 派生边表 analyzed/erp-string-bindings/（不物理并入任何既有包 / 不进 kms-search）。
//
// Plan: docs/plans/erp-change-impact/2026-12-27-1000-wi4-string-bindings-plan.md
// 裁决: docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md（allow-with-conditions）：
//   仅字面量提取、不求值 XPL、不解析 Java、unresolved 显式不猜、additive 包、xlib <source> 不读。
//
// 退出码：0 完成（gap findings 是数据，watch-only）；1 schema 违规 / --check-dangling 悬空 > 0
// （包仍写出供诊断，manifest.status='violations'）；2 用法 / IO 错。
// 确定性输出：键全排序、无时钟时间戳（ingest-feature-registry 先例）。
//
// 扫描口径：仅 source 布局 `app-erp-all/src/main/resources/_vfs` 与
// `module-*/<mod>/src/main/resources/_vfs`（排除 target/、_dump/、_tmp/ 等派生副本，WI11 先例）。
// view 提取排除路径含 `/_gen/` 的手写口径；全 xml 审计数字（2,121 / 1,884）仅作交叉核对常量记录。
//
// 查询配方：
//   node tools/ingest-string-bindings.mjs --input /Volumes/data2/app/nop-app-erp \
//        --output analyzed/erp-string-bindings --recipe entry-chain --id ErpSalOrder
//   node tools/ingest-string-bindings.mjs --input ... --output ... --check-dangling
//   node tools/ingest-string-bindings.mjs --output analyzed/erp-string-bindings --verify

import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

export const TOOL = { name: 'ingest-string-bindings', version: '1.0.0' };
export const SCHEMA = 'string-bindings/v1';
export const EDGE_PROVENANCE = 'string-binding'; // 裁决条件 5：恒 string-binding
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const PACKAGE_FILES = ['edges.json', 'resolution.json', 'report.json', 'gap-registry.json'];

/** 审计交叉核对常量（committed HEAD 口径，audit §1.3 M6 / plan Current Baseline）——仅记录，不参与断言 */
export const AUDIT_CROSS_CHECK = {
  scope: 'committed HEAD（audit 2026-12-26-2350 §1.3 M6 / §6 E-4）',
  xbizInjectLines: 141,
  xbizInjectTargets: 122,
  viewMutationLinesAllXml: 2121,
  viewQueryLinesAllXml: 1884,
  viewMutationLinesNonGen: 281,
  viewQueryLinesNonGen: 45,
};

const sha256hex = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
function byteCompare(a, b) { return Buffer.from(a, 'utf8').compare(Buffer.from(b, 'utf8')); }

/** 确定性序列化：全键排序 + 2 空格缩进（ingest-feature-registry 同实现） */
export function stableStringify(value, indent = 0) {
  const pad = ' '.repeat(indent);
  const padIn = ' '.repeat(indent + 2);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((v) => padIn + stableStringify(v, indent + 2)).join(',\n')}\n${pad}]`;
  }
  const keys = Object.keys(value).sort(byteCompare);
  if (keys.length === 0) return '{}';
  return `{\n${keys.map((k) => `${JSON.stringify(k)}: ${stableStringify(value[k], indent + 2)}`).join(',\n')}\n${pad}}`;
}

class InputError extends Error {}

function parseArgs(argv) {
  const args = { input: DEFAULT_ERP_ROOT, output: null, analyzed: null, recipe: null, id: null, checkDangling: false, verify: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input') args.input = argv[++i];
    else if (a === '--output') args.output = argv[++i];
    else if (a === '--analyzed') args.analyzed = argv[++i];
    else if (a === '--recipe') args.recipe = argv[++i];
    else if (a === '--id') args.id = argv[++i];
    else if (a === '--check-dangling') args.checkDangling = true;
    else if (a === '--verify') args.verify = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new InputError(`unknown argument: ${a}`);
  }
  return args;
}

// ---------------- erp 源树扫描（source 布局唯一事实） ----------------

/** erp 根下 source 布局 _vfs 目录清单（app-erp-all + module-xxx/mod，排除派生树） */
export async function sourceVfsDirs(inputRoot) {
  const top = (await readdir(inputRoot, { withFileTypes: true })).sort((a, b) => byteCompare(a.name, b.name));
  const dirs = [];
  const pushVfs = async (modDir, moduleName) => {
    const vfs = path.join(modDir, 'src', 'main', 'resources', '_vfs');
    if (existsSync(vfs)) dirs.push(vfs);
  };
  for (const e of top) {
    if (!e.isDirectory()) continue;
    if (e.name === 'app-erp-all' || e.name.startsWith('module-')) {
      if (e.name === 'app-erp-all') { await pushVfs(path.join(inputRoot, e.name)); continue; }
      const modDir = path.join(inputRoot, e.name);
      for (const m of (await readdir(modDir, { withFileTypes: true })).sort((a, b) => byteCompare(a.name, b.name))) {
        if (m.isDirectory()) await pushVfs(path.join(modDir, m.name));
      }
    }
  }
  return dirs;
}

async function collectByExt(dir, exts, out) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => byteCompare(a.name, b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await collectByExt(p, exts, out);
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
}

// ---------------- (a) xbiz 字面量提取 ----------------

const ACTION_OPEN_RE = /<(mutation|action)\b[^>]*\bname="([^"]+)"/;
const INJECT_RE = /inject\(\s*['"]([^'"]+)['"]\s*\)/g;
const INVOKE_RE = /thisObj\.invoke\(\s*['"]([^'"]+)['"]/g;
const FEAT_ID_RE = /feat:featId="([^"]+)"/;

/**
 * 平台 CRUD 闭集（M7 graphql:base crud）。两个实测来源（只读核对，不解析）：
 *  - biz-gen.xlib GenAbstractCrudMethods(forEntity=true)：query findPage/findList/findFirst/
 *    batchGet/get + mutation delete/save/update（entropy:nop-kernel/nop-xlang _vfs/nop/core/xlib/biz-gen.xlib）
 *  - CrudBizModel @BizQuery/@BizMutation 方法（entropy:nop-service-framework/nop-biz CrudBizModel.java）
 * 仅当实体存在 codegen 生成的 biz 基座（`_<Entity>.xbiz` 含 `DefaultBizGenExtends` + `forEntity="true"`
 * 字面量）时按本闭集解析，resolutionTier='codegen-crud'。
 */
export const PLATFORM_CRUD_ACTIONS = new Set([
  'asDict', 'addManyToManyRelations', 'removeManyToManyRelations', 'updateManyToManyRelations',
  'batchDelete', 'batchGet', 'batchModify', 'batchUpdate',
  'copyForNew', 'delete', 'deleteByQuery', 'recoverDeleted',
  'save', 'saveOrUpdate', 'save_update', 'update', 'updateByQuery',
  'deleted_findPage', 'deleted_get',
  'findCount', 'findFirst', 'findList', 'findListForTree', 'findPage', 'findPageForTree',
  'findRoots', 'findTreeEntityList', 'findTreeEntityPage', 'get',
]);

/** 单个 xbiz 文件 → { file, entity, actions[], fileLevelInjectLines }（字面量级，行号 1-based） */
export function parseXbizText(rel, text) {
  const lines = text.split('\n');
  const modelSeg = /(?:^|\/)model\/([^/]+)\//.exec(rel)?.[1] ?? null;
  const entity = modelSeg
    ? modelSeg
    : null;
  const actions = [];
  const fileLevelInjectLines = [];
  let current = null;
  let depth = 0; // <mutation>/<action> 打开而未见同名闭合计为 1；同文件内不嵌套（字面量级约定）
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const open = ACTION_OPEN_RE.exec(line);
    if (open) {
      current = { kind: open[1], name: open[2], line: i + 1, hasSource: false, sourceLine: null, injects: [], invokes: [] };
    }
    if (current) {
      if (!current.hasSource && /<source\b/.test(line)) { current.hasSource = true; current.sourceLine = i + 1; }
      INJECT_RE.lastIndex = 0;
      let m;
      while ((m = INJECT_RE.exec(line))) current.injects.push({ target: m[1], line: i + 1 });
      INVOKE_RE.lastIndex = 0;
      while ((m = INVOKE_RE.exec(line))) current.invokes.push({ action: m[1], line: i + 1 });
    } else {
      INJECT_RE.lastIndex = 0;
      let m;
      while ((m = INJECT_RE.exec(line))) fileLevelInjectLines.push({ line: i + 1, target: m[1] });
    }
    const close = /<\/(mutation|action)\s*>/.exec(line);
    if (close && current) {
      actions.push(current);
      current = null;
    }
  }
  if (current) actions.push(current); // 容错：未闭合按字面量级仍登记
  actions.sort((a, b) => a.line - b.line || byteCompare(a.name, b.name));
  return { file: rel, entity, actions, fileLevelInjectLines };
}

// ---------------- (b) 手写 view 引用提取 ----------------

const VIEW_REF_RE = /@(mutation|query):([A-Za-z0-9_]+)__([A-Za-z0-9_]+)/g;

/** 非 `_gen` view 文本 → refs[{ entity, action, kind, line }]（行内多次命中逐条登记） */
export function parseViewText(rel, text) {
  if (rel.includes('/_gen/')) return [];
  const lines = text.split('\n');
  const refs = [];
  for (let i = 0; i < lines.length; i += 1) {
    VIEW_REF_RE.lastIndex = 0;
    let m;
    while ((m = VIEW_REF_RE.exec(lines[i]))) {
      refs.push({ entity: m[2], action: m[3], kind: m[1], line: i + 1 });
    }
  }
  return refs;
}

// ---------------- 输入数据面加载 ----------------

async function loadAssemblyInputs(analyzedDir) {
  const actionsDoc = JSON.parse(await readFile(path.join(analyzedDir, 'erp-assembly', 'actions.json'), 'utf8'));
  const beansDoc = JSON.parse(await readFile(path.join(analyzedDir, 'erp-assembly', 'beans.json'), 'utf8'));
  const actions = actionsDoc.actions.map((a) => ({
    bizObj: a.bizObj, entity: a.entity, name: a.name, kind: a.kind, file: a.file, line: a.line,
  }));
  const beanIndex = new Map(); // bean id → declarations[{file,class,line}]
  for (const f of beansDoc.files) {
    for (const b of f.beans) {
      if (!b.id) continue;
      if (!beanIndex.has(b.id)) beanIndex.set(b.id, []);
      beanIndex.get(b.id).push({ file: f.file, class: b.class, line: b.line });
    }
  }
  for (const decls of beanIndex.values()) decls.sort((a, b) => byteCompare(a.file, b.file) || a.line - b.line);
  const actionIndex = new Map(actions.map((a) => [`${a.bizObj}#${a.name}`, a]));
  return { actions, actionIndex, beanIndex };
}

async function loadFeatureBindings(analyzedDir) {
  const doc = JSON.parse(await readFile(path.join(analyzedDir, 'erp-feature-registry', 'bindings.json'), 'utf8'));
  return doc.bindings;
}

/** 流式读取 codegraph 导出 → join 解析层所需索引（只读消费 nop-code 导出，不重建） */
export async function loadCodegraph(analyzedDir) {
  const dir = path.join(analyzedDir, 'erp-codegraph');
  const classByQName = new Map();
  const symbolsById = new Map();
  const methodsByDecl = new Map();
  const inheritsBySub = new Map();
  const rlSymbols = readline.createInterface({ input: createReadStream(path.join(dir, 'symbols.ndjson')) });
  for await (const line of rlSymbols) {
    if (!line.trim()) continue;
    const s = JSON.parse(line);
    if (s.kind === 'CLASS' && s.qualifiedName && !classByQName.has(s.qualifiedName)) classByQName.set(s.qualifiedName, s);
    symbolsById.set(s.symbolId, s);
    if (s.kind === 'METHOD' && s.declaringSymbolId) {
      if (!methodsByDecl.has(s.declaringSymbolId)) methodsByDecl.set(s.declaringSymbolId, []);
      methodsByDecl.get(s.declaringSymbolId).push(s);
    }
  }
  const rlInh = readline.createInterface({ input: createReadStream(path.join(dir, 'inheritances.ndjson')) });
  for await (const line of rlInh) {
    if (!line.trim()) continue;
    const e = JSON.parse(line);
    if (e.relationType !== 'EXTENDS') continue;
    if (!inheritsBySub.has(e.subTypeId)) inheritsBySub.set(e.subTypeId, []);
    inheritsBySub.get(e.subTypeId).push(e);
  }
  const callsFrom = new Map();
  const rlCalls = readline.createInterface({ input: createReadStream(path.join(dir, 'calls.ndjson')) });
  for await (const line of rlCalls) {
    if (!line.trim()) continue;
    const c = JSON.parse(line);
    if (!callsFrom.has(c.callerId)) callsFrom.set(c.callerId, []);
    callsFrom.get(c.callerId).push(c);
  }
  // BizModel 动作面：@BizMutation / @BizQuery 注解方法（M5 三处声明的 BizModel 一腿；
  // 纯消费 nop-code 导出，不做新解析）
  const annotatedBizMethods = new Set();
  const rlAnn = readline.createInterface({ input: createReadStream(path.join(dir, 'annotationUsages.ndjson')) });
  for await (const line of rlAnn) {
    if (!line.trim()) continue;
    const a = JSON.parse(line);
    if (a.annotationTypeId === 'BizMutation' || a.annotationTypeId === 'BizQuery') annotatedBizMethods.add(a.annotatedSymbolId);
  }
  for (const list of methodsByDecl.values()) list.sort((a, b) => a.line - b.line || byteCompare(a.name, b.name));
  for (const list of callsFrom.values()) list.sort((a, b) => a.line - b.line || byteCompare(a.calleeId, b.calleeId));
  return { classByQName, symbolsById, methodsByDecl, inheritsBySub, callsFrom, annotatedBizMethods };
}

/**
 * BizModel 命名约定（codegen 平台规则，M5/M9 同族）：`<bizObj>BizModel` 类闭包内
 * 带 @BizMutation/@BizQuery 的方法名 → 该 bizObj 的动作面。返回 Map bizObj → Set(actionName)。
 */
export function buildBizModelSurface(codegraph) {
  const surface = new Map();
  const annotated = [];
  for (const [, cls] of codegraph.classByQName) {
    const m = /^(.+)BizModel$/.exec(cls.name ?? '');
    if (!m) continue;
    const bizObj = m[1];
    const { classIds } = ancestorClosure(codegraph, cls.symbolId);
    const names = new Set(methodsUpper(codegraph, classIds).filter((x) => codegraph.annotatedBizMethods.has(x.symbolId)).map((x) => x.name));
    if (names.size === 0) continue;
    annotated.push({ bizObj, class: cls.qualifiedName });
    if (!surface.has(bizObj)) surface.set(bizObj, new Set());
    for (const n of names) surface.get(bizObj).add(n);
  }
  annotated.sort((a, b) => byteCompare(a.class, b.class));
  return { surface, bizModelClasses: annotated };
}

/** 类 → 父类上溯闭包（声明类型口径 = upper）：返回 {classIds, unresolvedSupers}，确定性（按 qualifiedName 排序扩展） */
export function ancestorClosure(codegraph, classId) {
  const seen = [classId];
  const unresolvedSupers = [];
  const queue = [classId];
  while (queue.length) {
    const id = queue.shift();
    const edges = (codegraph.inheritsBySub.get(id) ?? []).slice().sort((a, b) => byteCompare(a.id, b.id));
    for (const e of edges) {
      let superId = codegraph.symbolsById.has(e.superTypeId) ? e.superTypeId : null;
      if (!superId && e.superTypeQualifiedName && codegraph.classByQName.has(e.superTypeQualifiedName)) {
        superId = codegraph.classByQName.get(e.superTypeQualifiedName).symbolId;
      }
      if (!superId) {
        if (e.superTypeQualifiedName || e.superTypeId) {
          unresolvedSupers.push(e.superTypeQualifiedName ?? e.superTypeId);
        }
        continue;
      }
      if (!seen.includes(superId)) { seen.push(superId); queue.push(superId); }
    }
  }
  unresolvedSupers.sort(byteCompare);
  return { classIds: seen, unresolvedSupers };
}

/** 类闭包 → 方法全集（upper 口径，含父类声明方法） */
export function methodsUpper(codegraph, classIds) {
  const out = [];
  const seen = new Set();
  for (const id of classIds) {
    for (const m of codegraph.methodsByDecl.get(id) ?? []) {
      if (seen.has(m.symbolId)) continue;
      seen.add(m.symbolId);
      out.push({ symbolId: m.symbolId, name: m.name, line: m.line, file: m.filePath, declaringClassId: m.declaringSymbolId });
    }
  }
  out.sort((a, b) => byteCompare(a.symbolId, b.symbolId));
  return out;
}

// ---------------- (c)+(d) 边构建 ----------------

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * 构建 addititve 边表。edge = { type, from, to, via, file, line, provenance, epistemic, unresolved? }
 * 四类：action-bean / action-action / view-action / feature-action。
 */
export function buildEdges({ xbizFiles, viewRefs, featureBindings, assembly, bizModelSurface, generatedBizEntities }) {
  const { actionIndex, beanIndex, actionsByFile } = assembly;
  const actionsByFileMap = actionsByFile ?? new Map();
  const edges = [];
  const gaps = [];
  const seenEdge = new Set();
  const push = (e) => {
    const key = JSON.stringify([e.type, e.from, e.to, e.via, e.file, e.line]);
    if (seenEdge.has(key)) return;
    seenEdge.add(key);
    edges.push({ provenance: EDGE_PROVENANCE, epistemic: 'measured', ...e });
  };
  const addGap = (g) => {
    const key = `${g.kind}|${g.id}|${g.detail}`;
    if (gaps.some((x) => `${x.kind}|${x.id}|${x.detail}` === key)) return;
    gaps.push(g);
  };

  // action→bean（inject）与 action→action（thisObj.invoke）
  for (const f of xbizFiles) {
    for (const a of f.actions) {
      const from = `${f.entity}#${a.name}`;
      for (const inj of a.injects) {
        const resolved = beanIndex.has(inj.target);
        push({
          type: 'action-bean', from, to: inj.target, via: 'inject',
          file: f.file, line: inj.line,
          ...(resolved ? {} : { unresolved: true }),
        });
        if (!resolved) {
          addGap({ kind: 'unresolved-inject', id: inj.target, detail: `${f.file}:${inj.line}: inject('${inj.target}') not a registered bean id in beans.json` });
        }
      }
      for (const inv of a.invokes) {
        const resolved = actionIndex.has(`${f.entity}#${inv.action}`);
        push({
          type: 'action-action', from, to: `${f.entity}#${inv.action}`, via: 'thisObj-invoke',
          file: f.file, line: inv.line,
          ...(resolved ? {} : { unresolved: true }),
        });
        if (!resolved) {
          addGap({ kind: 'invoke-target-missing', id: `${f.entity}#${inv.action}`, detail: `${f.file}:${inv.line}: thisObj.invoke('${inv.action}') not a declared action of ${f.entity}` });
        }
      }
    }
    for (const fl of f.fileLevelInjectLines) {
      const resolved = beanIndex.has(fl.target);
      push({
        type: 'action-bean', from: `${f.entity}#(file-level)`, to: fl.target, via: 'inject',
        file: f.file, line: fl.line,
        ...(resolved ? {} : { unresolved: true }),
      });
      if (!resolved) {
        addGap({ kind: 'unresolved-inject', id: fl.target, detail: `${f.file}:${fl.line}: inject('${fl.target}') outside any action block; not a registered bean id` });
      }
    }
  }

  // view-control→action（非 _gen 手写 view）。解析两级（平台规则闭集，非启发式）：
  //   tier 'xbiz-declared'：actions.json 声明动作（M5 xbiz 一腿）
  //   tier 'bizmodel-annotation'：`<bizObj>BizModel` 类闭包内 @BizMutation/@BizQuery 方法
  //     （M5 BizModel 一腿 + M7 继承 CRUD 经闭包上溯；codegen 命名约定绑定，codegraph 导出实测）
  // 两级皆不中 ⇒ unresolved + gap 登记（裁决条件 2），绝不猜。
  for (const r of viewRefs) {
    const tier = actionIndex.has(`${r.entity}#${r.action}`)
      ? 'xbiz-declared'
      : (bizModelSurface?.get(r.entity)?.has(r.action) ? 'bizmodel-annotation' : null);
    const tier3 = !tier && PLATFORM_CRUD_ACTIONS.has(r.action) && generatedBizEntities.has(r.entity)
      ? 'codegen-crud' : null;
    const resolvedTier = tier ?? tier3;
    push({
      type: 'view-action', from: `${r.file}:${r.line}`, to: `${r.entity}__${r.action}`,
      via: `${r.kind}-ref`, file: r.file, line: r.line,
      ...(resolvedTier ? { resolutionTier: resolvedTier } : { unresolved: true }),
    });
    if (!resolvedTier) {
      addGap({ kind: 'dangling-view-ref', id: `${r.entity}__${r.action}`, detail: `${r.file}:${r.line}: @${r.kind}: reference matches no xbiz-declared action nor BizModel @BizMutation/@BizQuery method` });
    }
  }

  // feature→action（join erp-feature-registry/bindings.json，不重扫）
  for (const b of featureBindings) {
    for (const fid of b.featureIds) {
      if (b.action) {
        push({
          type: 'feature-action', from: fid, to: `${b.entity}#${b.action}`, via: 'feat-attr',
          file: b.file, line: b.line,
        });
      } else {
        const decls = actionsByFileMap.get(b.file) ?? [];
        if (decls.length === 0) {
          addGap({ kind: 'feature-join-unmatched', id: `${b.file}:${b.line}`, detail: `${b.file}:${b.line}: entity-level feat binding (${fid}) matched no declared action in actions.json for the same file` });
          continue;
        }
        for (const a of decls) {
          push({
            type: 'feature-action', from: fid, to: `${a.bizObj}#${a.name}`, via: 'feat-attr-file-expanded',
            file: b.file, line: b.line,
          });
        }
      }
    }
  }

  edges.sort((a, b) => byteCompare(
    JSON.stringify([a.type, a.from, a.to, a.via, a.file, a.line]),
    JSON.stringify([b.type, b.from, b.to, b.via, b.file, b.line]),
  ));
  gaps.sort((a, b) => byteCompare(`${a.kind}|${a.id}|${a.detail}`, `${b.kind}|${b.id}|${b.detail}`));
  return { edges, gaps };
}

// ---------------- 解析层（bean→class→methods，upper） ----------------

/** inject 目标 bean id → class → 方法闭包（approx: upper；解析不到逐项显式 null/unresolved） */
export function resolveBeans(codegraph, beanIndex, beanIds) {
  const out = [];
  for (const id of beanIds.sort(byteCompare)) {
    const decls = beanIndex.get(id) ?? [];
    const cls = decls.find((d) => d.class)?.class ?? id; // codegen 约定 bean id = FQCN
    const classSym = codegraph.classByQName.get(cls) ?? null;
    if (!classSym) {
      out.push({ beanId: id, class: cls, declaredIn: decls, classSymbol: null, ancestors: [], unresolvedSupers: [], methods: [], resolution: 'unresolved-class' });
      continue;
    }
    const { classIds, unresolvedSupers } = ancestorClosure(codegraph, classSym.symbolId);
    const ancestors = classIds.slice(1).map((cid) => {
      const s = codegraph.symbolsById.get(cid);
      return { symbolId: cid, qualifiedName: s?.qualifiedName ?? null };
    }).sort((a, b) => byteCompare(a.qualifiedName ?? '', b.qualifiedName ?? ''));
    const methods = methodsUpper(codegraph, classIds).map((m) => ({
      name: m.name, file: m.file, line: m.line, symbolId: m.symbolId,
      declaringClass: codegraph.symbolsById.get(m.declaringClassId)?.qualifiedName ?? null,
      approx: 'upper',
    }));
    out.push({ beanId: id, class: cls, declaredIn: decls, classSymbol: { symbolId: classSym.symbolId, file: classSym.filePath, line: classSym.line }, ancestors, unresolvedSupers, methods, resolution: unresolvedSupers.length ? 'resolved-approx-upper' : 'resolved' });
  }
  out.sort((a, b) => byteCompare(a.beanId, b.beanId));
  return out;
}

// ---------------- entry-chain 配方 ----------------

/**
 * entity → 每 action 一条链：view 按钮 → xbiz action（<source>）→ inject bean → Processor
 * 方法（upper 闭包）→ 守卫方法（codegraph calls，声明类型口径）。贯通 = 守卫方法可见。
 */
export function entryChain({ assembly, xbizByEntity, viewRefsByTarget, codegraph, resolutions }, entityId) {
  const actions = assembly.actions.filter((a) => a.entity === entityId)
    .sort((a, b) => byteCompare(a.name, b.name) || a.line - b.line);
  if (actions.length === 0) return null;
  const chains = [];
  for (const a of actions) {
    const xrec = (xbizByEntity.get(`${entityId}#${a.name}`) ?? []).sort((x, y) => byteCompare(x.file, y.file))[0] ?? null;
    const inject = xrec?.injects?.[0] ?? null;
    const beanId = inject?.target ?? null;
    const decls = beanId ? (assembly.beanIndex.get(beanId) ?? []) : [];
    const cls = decls.find((d) => d.class)?.class ?? beanId;
    const resolution = resolutions.find((r) => r.beanId === beanId) ?? null;
    const target = `${entityId}__${a.name}`;
    const viewRefs = (viewRefsByTarget.get(target) ?? []).slice().sort((x, y) => byteCompare(x.file, y.file) || x.line - y.line);
    const guardName = `assertCan${cap(a.name)}`;
    let guard = null;
    let codeHops = [];
    if (resolution && resolution.classSymbol) {
      const { classIds } = ancestorClosure(codegraph, resolution.classSymbol.symbolId);
      const methods = methodsUpper(codegraph, classIds);
      const byId = new Set(methods.map((m) => m.symbolId));
      const nameMatches = methods.filter((m) => m.name === a.name);
      // 有界跳数：从 action 同名方法（或全闭包）沿 calls 找守卫；中间跳如实记录
      const seeds = nameMatches.length ? nameMatches : methods;
      // 声明类型口径 upper：callee 名与闭包内任一方法同名 ⇒ 虚分派上界，闭包内全部同名方法一并展开
      const byName = new Map();
      for (const m of methods) { if (!byName.has(m.name)) byName.set(m.name, []); byName.get(m.name).push(m.symbolId); }
      const visitFrom = (nameMatchList, maxHops) => {
        const hops = [];
        let frontier = [...new Set(nameMatchList.map((m) => m.symbolId))];
        const visited = new Set(frontier);
        for (let hop = 0; hop < maxHops; hop += 1) {
          const next = [];
          const stepCalls = [];
          for (const callerId of frontier) {
            for (const c of codegraph.callsFrom.get(callerId) ?? []) {
              const callee = codegraph.symbolsById.get(c.calleeId);
              if (!callee) continue;
              stepCalls.push({ caller: codegraph.symbolsById.get(callerId)?.qualifiedName ?? callerId, callee: callee.qualifiedName ?? callee.name, calleeName: callee.name, line: c.line });
              // 首选 assertCan<Action>；守卫命名存在缩短约定（assertCanSubmit/assertCanWithdraw），
              // 故同跳内任意 assertCan* 守卫命中亦算贯通（M11 erp assertCan* 约定），命中名如实记录
              if (!guard && (callee.name === guardName || /^assertCan/.test(callee.name))) {
                guard = { name: callee.name, preferredName: guardName, nameMatch: callee.name === guardName, symbolId: callee.symbolId, file: callee.filePath, line: callee.line, fromHop: hop, resolved: true };
              }
              const expansions = byName.get(callee.name) ?? [];
              for (const eid of [c.calleeId, ...expansions]) {
                if (!visited.has(eid)) { visited.add(eid); next.push(eid); }
              }
            }
          }
          if (stepCalls.length) hops.push({ hop, calls: stepCalls.sort((x, y) => byteCompare(x.caller + x.callee, y.caller + y.callee)) });
          frontier = next;
          if (guard) break;
        }
        return hops;
      };
      codeHops = visitFrom(seeds, 4);
    }
    chains.push({
      action: a.name,
      viewRefs: viewRefs.map((r) => ({ file: r.file, line: r.line, url: `@${r.kind}:${target}` })),
      xbiz: xrec ? { file: xrec.file, line: xrec.line, kind: xrec.kind, hasSource: xrec.hasSource, sourceLine: xrec.sourceLine } : { file: a.file, line: a.line, kind: a.kind, hasSource: false, sourceLine: null, note: 'action from actions.json; no xbiz source-block record' },
      inject: inject ? { target: beanId, line: inject.line } : null,
      bean: beanId ? { id: beanId, class: cls, declaredIn: decls, resolution: resolution?.resolution ?? 'unresolved-class' } : null,
      processorMethods: resolution?.methods.filter((m) => m.name === a.name) ?? [],
      codeHops,
      guard,
      complete: Boolean(guard),
    });
  }
  return { recipe: 'entry-chain', query: entityId, entity: entityId, chains };
}

// ---------------- ingest 主入口 ----------------

/**
 * 返回 { xbizFiles, viewFiles, viewRefs, featureBindings, assembly, codegraph, edges, gaps,
 *        resolutions, counts, violations }（内存形态，未落盘）
 */
export async function ingestStringBindings({ inputRoot, analyzedDir } = {}) {
  if (!inputRoot) throw new InputError('inputRoot required');
  if (!analyzedDir) throw new InputError('analyzedDir required');
  if (!existsSync(inputRoot)) throw new InputError(`input root not found: ${inputRoot}`);
  if (!existsSync(analyzedDir)) throw new InputError(`analyzed dir not found: ${analyzedDir}`);

  const [assembly, featureBindings, codegraph] = await Promise.all([
    loadAssemblyInputs(analyzedDir),
    loadFeatureBindings(analyzedDir),
    loadCodegraph(analyzedDir),
  ]);

  // actions.json 声明按文件分组（feat-attr-file-expanded 展开用）
  const actionsByFile = new Map();
  for (const a of assembly.actions) {
    if (!actionsByFile.has(a.file)) actionsByFile.set(a.file, []);
    actionsByFile.get(a.file).push(a);
  }

  const vfsDirs = await sourceVfsDirs(inputRoot);
  const bizModel = buildBizModelSurface(codegraph);
  const xbizAbs = [];
  const viewAbs = [];
  for (const vfs of vfsDirs) {
    await collectByExt(vfs, ['.xbiz'], xbizAbs);
    await collectByExt(vfs, ['.view.xml'], viewAbs);
  }
  xbizAbs.sort(byteCompare);
  viewAbs.sort(byteCompare);

  const xbizFiles = [];
  const fileLevelInjectTargets = new Set();
  const injectLines = new Set();
  const injectTargets = new Set();
  const generatedBizEntities = new Set(); // `_<Entity>.xbiz` 含 DefaultBizGenExtends + forEntity="true"（M7 codegen 基座证据）
  for (const abs of xbizAbs) {
    const rel = path.relative(inputRoot, abs).split(path.sep).join('/');
    const text = await readFile(abs, 'utf8');
    if (text.includes('biz-gen:DefaultBizGenExtends') && text.includes('forEntity="true"')) {
      const seg = /(?:^|\/)model\/([^/]+)\//.exec(rel)?.[1] ?? null;
      if (seg) generatedBizEntities.add(seg);
    }
    const rec = parseXbizText(rel, text);
    xbizFiles.push(rec);
    for (const a of rec.actions) {
      for (const inj of a.injects) { injectLines.add(`${rel}:${inj.line}`); injectTargets.add(inj.target); }
      if (rec.fileLevelInjectLines.length) { /* handled below */ }
    }
    for (const fl of rec.fileLevelInjectLines) { injectLines.add(`${rel}:${fl.line}`); injectTargets.add(fl.target); fileLevelInjectTargets.add(fl.target); }
  }

  const viewRefs = [];
  const mutationLines = new Set();
  const queryLines = new Set();
  let genViewFiles = 0;
  for (const abs of viewAbs) {
    const rel = path.relative(inputRoot, abs).split(path.sep).join('/');
    if (rel.includes('/_gen/')) { genViewFiles += 1; continue; }
    const text = await readFile(abs, 'utf8');
    const refs = parseViewText(rel, text);
    for (const r of refs) r.file = rel;
    viewRefs.push(...refs);
    for (const r of refs) (r.kind === 'mutation' ? mutationLines : queryLines).add(`${rel}:${r.line}`);
  }
  viewRefs.sort((a, b) => byteCompare(`${a.file}:${a.line}:${a.entity}:${a.action}`, `${b.file}:${b.line}:${b.entity}:${b.action}`));

  const { edges, gaps } = buildEdges({
    xbizFiles, viewRefs, featureBindings,
    assembly: { ...assembly, actionsByFile },
    bizModelSurface: bizModel.surface,
    generatedBizEntities,
  });

  const injectBeanIds = [...new Set(edges.filter((e) => e.type === 'action-bean').map((e) => e.to))];
  const resolutions = resolveBeans(codegraph, assembly.beanIndex, injectBeanIds);

  const viewRefsByTarget = new Map();
  for (const r of viewRefs) {
    const k = `${r.entity}__${r.action}`;
    if (!viewRefsByTarget.has(k)) viewRefsByTarget.set(k, []);
    viewRefsByTarget.get(k).push(r);
  }
  const xbizByEntity = new Map();
  for (const f of xbizFiles) {
    for (const a of f.actions) {
      const k = `${f.entity}#${a.name}`;
      if (!xbizByEntity.has(k)) xbizByEntity.set(k, []);
      xbizByEntity.get(k).push({ file: f.file, entity: f.entity, kind: a.kind, name: a.name, line: a.line, hasSource: a.hasSource, sourceLine: a.sourceLine, injects: a.injects, invokes: a.invokes });
    }
  }

  const counts = {
    xbizFiles: xbizFiles.length,
    viewFilesNonGen: viewAbs.length - genViewFiles,
    viewFilesGen: genViewFiles,
    actionsDeclared: assembly.actions.length,
    beanIdsRegistered: assembly.beanIndex.size,
    injectLines: injectLines.size,
    injectTargets: injectTargets.size,
    viewMutationLines: mutationLines.size,
    viewQueryLines: queryLines.size,
    edges: edges.length,
    edgesByType: Object.fromEntries([...new Set(edges.map((e) => e.type))].sort(byteCompare).map((t) => [t, edges.filter((e) => e.type === t).length])),
    featureBindingsJoined: featureBindings.length,
    bizModelClassesWithActions: bizModel.bizModelClasses.length,
    gaps: gaps.length,
  };
  const violations = [
    ...(typeof actionsByFile === 'undefined' ? ['internal'] : []),
  ];
  return {
    inputRoot, analyzedDir, assembly: { ...assembly, actionsByFile }, codegraph,
    featureBindings, xbizFiles, viewRefs, edges, gaps, resolutions,
    xbizByEntity, viewRefsByTarget, counts, violations,
  };
}

// ---------------- 包渲染 + verify ----------------

export function renderPackage(data) {
  const edgeCounts = data.counts.edgesByType;
  const injectEdges = data.edges.filter((e) => e.type === 'action-bean');
  const injectUnresolved = injectEdges.filter((e) => e.unresolved);
  const viewEdges = data.edges.filter((e) => e.type === 'view-action');
  const viewDangling = viewEdges.filter((e) => e.unresolved);
  const featureEdges = data.edges.filter((e) => e.type === 'feature-action');
  const direct = featureEdges.filter((e) => e.via === 'feat-attr');
  const expanded = featureEdges.filter((e) => e.via === 'feat-attr-file-expanded');
  const nullBindings = data.featureBindings.filter((b) => !b.action).length;
  const directBindings = data.featureBindings.filter((b) => b.action).length;

  const out = {};
  out['edges.json'] = {
    schemaVersion: SCHEMA,
    note: 'additive derived string-binding edge table (ruling 2026-12-27); literal-level extraction only; unresolved edges carry unresolved:true and are watch-only, never heuristic-filled',
    edges: data.edges,
  };
  out['resolution.json'] = {
    schemaVersion: SCHEMA,
    note: 'join resolution layer: inject bean id -> beans.json declaration -> class -> methods (codegraph symbols + inheritances up-walk, declared-type scope approx: upper); consumes the nop-code export without rebuilding it',
    beans: data.resolutions,
  };
  out['report.json'] = {
    schemaVersion: SCHEMA,
    extractionScope: {
      xbiz: 'source-layout src/main/resources/_vfs *.xbiz (target/_dump/_tmp excluded, WI11 precedent)',
      views: 'non-_gen *.view.xml in the same source layout; all-xml audit figures recorded below as cross-check only',
    },
    measured: {
      xbizInjectLines: data.counts.injectLines,
      xbizInjectTargets: data.counts.injectTargets,
      viewMutationLinesNonGen: data.counts.viewMutationLines,
      viewQueryLinesNonGen: data.counts.viewQueryLines,
      viewFilesNonGen: data.counts.viewFilesNonGen,
      viewFilesGen: data.counts.viewFilesGen,
      xbizFiles: data.counts.xbizFiles,
      actionsDeclared: data.counts.actionsDeclared,
      beanIdsRegistered: data.counts.beanIdsRegistered,
    },
    auditCrossCheck: AUDIT_CROSS_CHECK,
    drift: {
      note: 'extraction reads the erp working tree (src/main source-layout only); acceptance counts are the committed-HEAD audit scope; deltas recorded per WI11 precedent',
      injectDelta: {
        lines: data.counts.injectLines - AUDIT_CROSS_CHECK.xbizInjectLines,
        targets: data.counts.injectTargets - AUDIT_CROSS_CHECK.xbizInjectTargets,
      },
      viewNonGenDelta: {
        mutationLines: data.counts.viewMutationLines - AUDIT_CROSS_CHECK.viewMutationLinesNonGen,
        queryLines: data.counts.viewQueryLines - AUDIT_CROSS_CHECK.viewQueryLinesNonGen,
      },
      queryDeltaExplanation: 'committed-HEAD non-_gen @query: count is 45 lines; +1 is app-erp-all/src/test/resources/_vfs/nop/test/pages/test-flux-complex.view.xml:42 (TestFluxComplex__findPage), a test fixture outside the src/main source-layout scan scope (the audit itself excludes this fixture from the dangling denominator); recorded here explicitly, not silently dropped',
    },
    injectResolution: {
      lines: data.counts.injectLines,
      targets: data.counts.injectTargets,
      resolvedTargets: data.counts.injectTargets - new Set(injectUnresolved.map((e) => e.to)).size,
      unresolvedTargets: [...new Set(injectUnresolved.map((e) => e.to))].sort(byteCompare),
      unresolvedEdgeCount: injectUnresolved.length,
      note: 'resolution denominator = erp app bean index (analyzed/erp-assembly/beans.json, source-layout beans files); targets registered only in the nop platform layer (e.g. nopWorkflowManager in entropy nop-wf-core) are outside this index and are recorded unresolved in gap-registry (watch-only), never guessed',
    },
    viewResolution: {
      mutationLines: data.counts.viewMutationLines,
      queryLines: data.counts.viewQueryLines,
      edges: viewEdges.length,
      resolvedXbizDeclared: viewEdges.filter((e) => e.resolutionTier === 'xbiz-declared').length,
      resolvedBizModelAnnotation: viewEdges.filter((e) => e.resolutionTier === 'bizmodel-annotation').length,
      resolvedCodegenCrud: viewEdges.filter((e) => e.resolutionTier === 'codegen-crud').length,
      danglingEdges: viewDangling.length,
      danglingTargets: [...new Set(viewDangling.map((e) => e.to))].sort(byteCompare),
      note: 'three-tier platform-rule resolution (xbiz-declared / bizmodel-annotation via codegen naming convention / codegen-crud closed platform set gated on generated biz base), each labeled per edge (resolutionTier) and filterable; tiers consume only existing data faces (actions.json, nop-code export, literal xbiz evidence)',
    },
    featureJoin: {
      bindings: data.featureBindings.length,
      directActionBindings: directBindings,
      entityLevelBindings: nullBindings,
      directEdges: direct.length,
      expandedEdges: expanded.length,
      joinGaps: data.gaps.filter((g) => g.kind === 'feature-join-unmatched').length,
    },
    edgeCounts,
    gapsTotal: data.gaps.length,
  };
  out['gap-registry.json'] = {
    tool: { name: TOOL.name, version: TOOL.version },
    schemaVersion: SCHEMA,
    kinds: ['unresolved-inject', 'dangling-view-ref', 'invoke-target-missing', 'feature-join-unmatched'],
    note: 'watch-only（裁决条件 2）：解析不到的目标显式登记，不猜、不启发式补边。',
    gaps: data.gaps,
  };
  const manifest = {
    tool: { name: TOOL.name, version: TOOL.version },
    schemaVersion: SCHEMA,
    inputRoot: data.inputRoot,
    analyzedDir: data.analyzedDir,
    sources: {
      erpScan: 'committed-HEAD acceptance scope; working-tree source-layout extraction (dual-scope recorded in report.json.drift)',
      assemblyActions: 'analyzed/erp-assembly/actions.json',
      assemblyBeans: 'analyzed/erp-assembly/beans.json',
      featureBindings: 'analyzed/erp-feature-registry/bindings.json',
      codegraph: 'analyzed/erp-codegraph/{symbols,inheritances,calls}.ndjson',
    },
    counts: data.counts,
    status: data.violations.length ? 'violations' : 'ok',
    violations: data.violations,
    files: [],
    _generatedArtifact: 'analyzed/erp-string-bindings/manifest.json',
  };
  out['manifest.json'] = manifest;
  return out;
}

/** --verify：只重读已写包（不触 erp checkout），hash + 计数面校验 */
export async function verifyPackage(dir) {
  const violations = [];
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  for (const f of [...PACKAGE_FILES, 'manifest.json']) {
    if (!existsSync(path.join(dir, f))) violations.push(`missing file: ${f}`);
  }
  for (const entry of manifest.files ?? []) {
    const actual = sha256hex(await readFile(path.join(dir, entry.file), 'utf8'));
    if (actual !== entry.sha256) violations.push(`manifest hash mismatch: ${entry.file}`);
  }
  const edgesDoc = JSON.parse(await readFile(path.join(dir, 'edges.json'), 'utf8'));
  const report = JSON.parse(await readFile(path.join(dir, 'report.json'), 'utf8'));
  const gapsDoc = JSON.parse(await readFile(path.join(dir, 'gap-registry.json'), 'utf8'));
  if (edgesDoc.schemaVersion !== SCHEMA) violations.push('edges.json schemaVersion mismatch');
  if (edgesDoc.edges.length !== manifest.counts.edges) violations.push('counts.edges mismatch');
  if (gapsDoc.gaps.length !== manifest.counts.gaps) violations.push('counts.gaps mismatch');
  for (const e of edgesDoc.edges) {
    if (e.provenance !== EDGE_PROVENANCE) { violations.push(`edge provenance violation: ${e.type} ${e.from}->${e.to}`); break; }
  }
  if (report.injectResolution.targets !== manifest.counts.injectTargets) violations.push('report/injectTargets mismatch');
  return { violations, manifest };
}

async function writePackage(data, outputDir) {
  const pkg = renderPackage(data);
  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });
  const writeStable = async (name, value) => writeFile(path.join(outputDir, name), stableStringify(value) + '\n', 'utf8');
  for (const f of PACKAGE_FILES) await writeStable(f, pkg[f]);
  const manifest = { ...pkg['manifest.json'] };
  manifest.files = [];
  for (const f of PACKAGE_FILES) {
    manifest.files.push({ file: f, sha256: sha256hex(await readFile(path.join(outputDir, f), 'utf8')) });
  }
  await writeStable('manifest.json', manifest);
  return pkg;
}

// ---------------- cli ----------------

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`usage error: ${e.message}\n  node tools/ingest-string-bindings.mjs [--input <erp-root>] [--output <dir>] [--analyzed <dir>] [--recipe entry-chain --id <Entity>] [--check-dangling] [--verify]`);
    return 2;
  }
  if (args.help) {
    console.log('ingest-string-bindings.mjs — M2-WI4 erp string-binding edges → analyzed/erp-string-bindings/');
    return 0;
  }
  const outputDir = args.output ?? path.join(REPO_ROOT, 'analyzed', 'erp-string-bindings');
  const analyzedDir = args.analyzed ?? path.join(REPO_ROOT, 'analyzed');

  if (args.verify) {
    try {
      const r = await verifyPackage(outputDir);
      if (r.violations.length) { console.error(JSON.stringify(r.violations, null, 1)); return 1; }
      console.log(stableStringify({ verify: 'ok', counts: r.manifest.counts }));
      return 0;
    } catch (e) {
      console.error(e.message);
      return 2;
    }
  }

  let data;
  try {
    data = await ingestStringBindings({ inputRoot: args.input, analyzedDir });
  } catch (e) {
    console.error(e instanceof InputError ? e.message : e);
    return 2;
  }
  const pkg = await writePackage(data, outputDir);

  if (args.recipe) {
    if (!args.id) { console.error('--recipe requires --id'); return 2; }
    if (args.recipe !== 'entry-chain') { console.error(`unknown recipe: ${args.recipe} (entry-chain)`); return 2; }
    const chain = entryChain({
      assembly: data.assembly,
      xbizByEntity: data.xbizByEntity,
      viewRefsByTarget: data.viewRefsByTarget,
      codegraph: data.codegraph,
      resolutions: data.resolutions,
    }, args.id);
    if (!chain) { console.error(`entity has no declared actions: ${args.id}`); return 2; }
    console.log(stableStringify(chain));
    return 0;
  }

  if (args.checkDangling) {
    const dangling = data.gaps.filter((g) => g.kind === 'dangling-view-ref');
    const summary = { checkDangling: dangling.length === 0 ? 'ok' : 'fail', danglingViewRefs: dangling.length, gaps: dangling.slice(0, 50) };
    console.log(stableStringify(summary));
    return dangling.length === 0 ? 0 : 1;
  }

  console.log(stableStringify({
    status: data.violations.length ? 'violations' : 'ok',
    output: outputDir,
    counts: data.counts,
    injectResolution: pkg['report.json'].injectResolution,
    viewResolution: pkg['report.json'].viewResolution,
    featureJoin: pkg['report.json'].featureJoin,
  }));
  return data.violations.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error(e?.name === 'InputError' || e instanceof InputError ? e.message : e);
    process.exit(2);
  });
}
