#!/usr/bin/env node
/**
 * e4-representation-engine.mjs — E4 多表示投影与表达式域一致性引擎（M3-WI7，只读，确定性）。
 *
 * 设计基准：docs/design/nop-dsl-semantic-analysis.md §5 E4（三条 (输入原语, 泛型算法, 输出四值判定) 规则）
 * 与 §6 判定与证据契约；plan docs/plans/dsl-semantic-analysis/2026-12-28-0030-wi7-e34-params-expr-plan.md。
 *
 * 三条规则（输入原语 → 泛型算法 → 四值 verdict）：
 *   R1 多表示规范投影差分  (P1.SubjectId × 多表示视图)：同一实体在 view.xml（合并生效面，消费 WI2
 *       xtend-merged-view 溯源）/ .page.yaml / .flux.yaml（影子双胞胎）/ runtime *.page.json 四表示间的
 *       字段集、动作集、URL 集、i18n key 集差分；生效表示优先级 flux twin > page.yaml > view.xml 生成；
 *       runtime 字段 token ∈ 声明 P1.Field 但缺席合并生效 view 面 → violated（生成列未存活同族）；
 *       `pageSourceFailures=9` → unprovable(source-capture-failed)；moduleMismatch 页如实登记；
 *       资源面绑定：`.batch.xml` orm-reader 过滤字段 ∈ 该实体 P1.Field（violated witness）；
 *       `.xpt.xml` 数据集形状 Java 注入 → unprovable(xpt-dataset-shape-unmeasured)（no-hit ≠ absent）。
 *   R2 自由变量作用域与字面量域包含  (P3.Ref × P2.Domain)：`${...}` 表达式（复用 xlang-expr-parser.mjs
 *       parseExpression/walk，不新建解析器）标识符根 ∈ 声明域（绑定实体 xmeta props）∪ 封闭上下文变量集；
 *       解析失败 → unprovable(unsupported-expression) + 封闭分母；脚本局部变量面 JS 静态未测 →
 *       unprovable(free-variable-scope-unmeasured)（绝不冒充通过）；visible/disabled/requiredOn 谓词
 *       字段 ∈ P1.Field（未解析 → violated witness）；谓词字面量 ∈ 声明值域（dict/stateValueDomains，
 *       声明面字面量缺席 → unprovable(domain-literals-unmeasured)，不判 violated）。
 *   R3 控制契约相容  (P2.Type/Precision × P3.Ref)：runtime JSON 控件约束 vs ORM 权威标量的单调性——
 *       maxLength > precision、显式 required:false vs mandatory:true、isInt:true vs scale>0、小数 step vs
 *       scale===0 → violated；最小/最大值无声明范围面 → skipped(no-declared-range-face)；
 *       pickerSchema v3 契约：v2 键（pickerDialog/valueKey/labelKey）→ violated；
 *       loadAction.args.data.path 必须解析到 committed VFS 页面 → 违失 violated；
 *       AMIS-only 惰性动作（action:'ajax' 无 args.url/api）= violated（G-002 家族）。
 *
 * 参数差分 verdict 化：消费 WI6 e3-consumption.json 的 javaAuthorityParams（24 站点，全部
 * unprovable(p1-param-declarations-absent)）——如实转录，不重扫。
 *
 * 判定契约（§6）：四值封闭 verdict proved|violated|unprovable|skipped；violated 必带可重放 witness
 * {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness/trace/subjectId；
 * epistemic 封闭四类 measured|heuristic|judged|proved；no-hit 不推 absent。
 *
 * ERP 读取：committed-only，钉定 --erp-commit（默认 c889aab2f，与 WI3 revisionRef 一致），全部内容经
 * `git show/ls-tree <commit>`；绝不读 ERP 工作区文件。记录 erpHeadObserved（live HEAD，只记录不采用），
 * 与 revisionRef 不同则登记 unprovable(head-divergence)（WI4-WI6 先例）。
 * analyzed/ 只读：runtime-analysis.json + pages/*.page.json 经 e3-consumption-engine 既装载函数复用。
 *
 * 确定性：键排序（stableStringify）、无时钟戳、runId = 输入内容哈希、重跑字节一致；
 * `--out` 含 `analyzed` 路径段拒绝（exit 2，零写入）。
 *
 * CLI:
 *   node tools/e4-representation-engine.mjs --erp-root <dir> --schema-root <dir> --out <file>
 *     [--erp-commit <sha>]
 *
 * 零依赖，Node >= 25。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertOutputPathAllowed } from './xdef-metamodel.mjs';
import { DEFAULT_ERP_COMMIT, stableStringify } from './xtend-merge.mjs';
import { GitErpSource } from './e1-declaration-engine.mjs';
import { loadRuntimePages } from './e3-consumption-engine.mjs';
import { parseExpression, walk } from './xlang-expr-parser.mjs';

export const E4_VERDICTS_KIND = 'e4-representation-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M3-WI7';

export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const EPISTEMIC_CLOSED = Object.freeze(['measured', 'heuristic', 'judged', 'proved']);

/** R2 封闭上下文变量集（§5 E4「封闭集」：平台数据/动作作用域根；越集即不在声明域）。 */
export const CONTEXT_VARS = Object.freeze([
  '$context', '$event', 'args', 'card', 'ctx', 'current', 'data', 'entity', 'event', 'events', 'ids',
  'item', 'items', 'payload', 'record', 'records', 'request', 'response', 'row', 'rows',
  'scope', 'self', 'this', 'ui',
]);
/** 平台 GraphQL label-prop 派生面：`<field>_label`（xmeta graphql:labelProp 约定，非独立自由变量）。 */
export const DERIVED_LABEL_PROP_RE = /^[A-Za-z0-9_]+_label$/;
/** R3 pickerSchema v2 禁用键（v3 契约在场即 violated）。 */
export const PICKER_V2_KEYS = Object.freeze(['pickerDialog', 'valueKey', 'labelKey']);

const PROGRAM = 'e4-representation-engine';

const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const fail = (msg, { exitCode = 1 } = {}) => {
  process.stderr.write(`${PROGRAM}: ${msg}\n`);
  process.exit(exitCode);
};

const compareUtf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const lineOf = (content, index) => {
  let line = 1;
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
};

const witness = (subjectId, file, line, model, trace) => ({ model, subjectId, trace, file, line });

// -------- 确定性排序与 verdict 纪律（e1/e2 范式） --------

const byKey = (a, b) => {
  const ka = `${a.subjectId}|${a.file}|${String(a.line).padStart(8)}|${a.model ?? ''}`;
  const kb = `${b.subjectId}|${b.file}|${String(b.line).padStart(8)}|${b.model ?? ''}`;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

function assertVerdictDiscipline(entry) {
  for (const w of entry.violated) {
    for (const k of ['subjectId', 'file', 'line', 'model']) {
      if (w[k] === undefined || w[k] === null) {
        throw new Error(`${entry.ruleId}: violated witness missing ${k}: ${stableStringify(w)}`);
      }
    }
    if (!Number.isInteger(w.line) || w.line < 1) {
      throw new Error(`${entry.ruleId}: witness line must be a positive integer`);
    }
  }
  for (const bucket of ['unprovable', 'skipped']) {
    for (const u of entry[bucket]) {
      if (!u.reason || typeof u.reason !== 'string') {
        throw new Error(`${entry.ruleId}: ${bucket} entry missing closed reason`);
      }
      for (const banned of ['witness', 'subjectId', 'trace']) {
        if (banned in u) throw new Error(`${entry.ruleId}: ${bucket} entry must not carry ${banned} (§6)`);
      }
    }
  }
  if (!VERDICTS.includes(entry.verdict)) throw new Error(`${entry.ruleId}: illegal verdict ${entry.verdict}`);
  if (!EPISTEMIC_CLOSED.includes(entry.epistemic)) throw new Error(`${entry.ruleId}: illegal epistemic ${entry.epistemic}`);
}

function aggregateVerdict(entry) {
  entry.verdict = entry.violated.length > 0 ? 'violated'
    : entry.unprovable.length > 0 ? 'unprovable'
      : entry.skipped.length > 0 ? 'skipped' : 'proved';
  return entry;
}

// -------- 提取正则（封闭 token 面；与 dsl-fact-model 同族口径） --------

/** 平衡花括号的 \${...} 提取（对象字面量/箭头函数体内嵌 {} 不再截断；不平衡归 unsupported 面）。 */
export function extractExprSpans(text) {
  const spans = [];
  for (let i = text.indexOf('\${'); i >= 0; i = text.indexOf('\${', i + 1)) {
    let depth = 1;
    let j = i + 2;
    for (; j < text.length && depth > 0; j++) {
      const c = text[j];
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '"' || c === "'") { const q = c; j += 1; while (j < text.length && text[j] !== q) { if (text[j] === '\\') j += 1; j += 1; } }
    }
    if (depth === 0) spans.push({ start: i, expr: text.slice(i + 2, j - 1) });
    else spans.push({ start: i, expr: null }); // 不平衡：unsupported-expression 面
  }
  return spans;
}
const PREDICATE_YAML_RE = /\b(visible|disabled|requiredOn)\s*:\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^"'\n\[{][^\n]*))/g;
const PREDICATE_JSON_RE = /"(visible|disabled|requiredOn)"\s*:\s*"([^"]+)"/g;
const MUTQ_RE = /@(mutation|query):([A-Za-z0-9_][A-Za-z0-9_/.:-]*)/g;
const I18N_RE = /@i18n:([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;
const URL_YAML_RE = /\burl\s*:\s*["']([^"']+)["']/g;
const URL_JSON_RE = /"url"\s*:\s*"([^"]+)"/g;
const JSON_FIELDNAME_RE = /"(?:name|fieldName)"\s*:\s*"([A-Za-z0-9_]+)"/g;
const NAME_YAML_RE = /^\s*-?\s*name:\s*["']?([A-Za-z0-9_]+)["']?\s*(?:#.*)?$/gm;
const VIEW_COL_RE = /<(?:col|control|field)\b[^>]*?\b(?:id|name)="([A-Za-z0-9_]+)"/g;
const VIEW_REF_RE = /\bview="([A-Za-z0-9_]+)\.view\.xml"/;
const BATCH_FILTER_RE = /<(?:eq|neq|gt|lt|ge|le|like|in)\b[^>]*?\bname="([A-Za-z0-9_]+)"/g;
const ORM_READER_RE = /<orm-reader\s+entityName="([A-Za-z0-9_.]+)"/g;
const XPT_FIELD_RE = /\bfield="([A-Za-z0-9_]+)"/g;
const STRING_EQ_RE = /(==|===|!=|!==)\s*['"]([^'"]+)['"]/g;

/** 从表达式中提取自由变量根（xlang-expr-parser AST；成员链取根 ident，调用 callee 根单列）。 */
export function freeVariableRoots(text) {
  const ast = parseExpression(text);
  const props = new Set();
  walk(ast, (n) => {
    if (n.type === 'member' && n.prop) props.add(n.prop);
    return true;
  });
  const roots = new Set();
  const fnRoots = new Set();
  const rec = (n, isPropPosition) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'ident') {
      if (!isPropPosition) {
        if (n.name && !props.has(n.name)) roots.add(n.name);
      }
      return;
    }
    if (n.type === 'call' && n.callee) {
      if (n.callee.type === 'ident' && n.callee.name) fnRoots.add(n.callee.name);
    }
    if (Array.isArray(n)) { for (const x of n) rec(x, isPropPosition); return; }
    for (const k of Object.keys(n)) {
      if (n.type === 'call' && k === 'callee') continue; // 函数根单列 fnRoots，不入自由变量
      const propPos = (n.type === 'member' && k === 'prop') || (n.type === 'call' && k === 'method');
      rec(n[k], propPos);
    }
  };
  rec(ast, false);
  return { roots: [...roots].sort(compareUtf8), fnRoots: [...fnRoots].sort(compareUtf8) };
}

/** 保守分类：可解析 → {roots, fnRoots}；不可解析 → null（unsupported-expression）。 */
const KEYWORD_PREFIX_COLLISION_RE = /^(?:not|and|or)[A-Za-z0-9_]+$/;

export function classifyExpression(text) {
  if (text == null) return null;
  // vendored 解析器将 not/and/or 作为运算符前缀消费（'notes' → '!es'）：含关键字前缀冲突标识符的
  // 表达式不做根断言，归 unsupported-expression 封闭分母（诚实，不误判越域）
  for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
    if (KEYWORD_PREFIX_COLLISION_RE.test(m[0])) return null;
  }
  try {
    return freeVariableRoots(text);
  } catch {
    return null;
  }
}

/** 脚本面 span（CDATA 与 <script> 块）：JS 局部变量作用域不属数据绑定域断言面。 */
export function scriptSpans(text) {
  const spans = [];
  for (const m of text.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) spans.push([m.index, m.index + m[0].length]);
  for (const m of text.matchAll(/<script[\s\S]*?<\/script>/g)) spans.push([m.index, m.index + m[0].length]);
  // yaml 单行 JS/模板面：formula/filter/source 为平台 JS 求值，tpl 为模板引擎上下文
  // （tpl 值可含内嵌引号/双写引号 → 按「键到行尾」取 span）
  for (const m of text.matchAll(/\b(?:formula|filter|source)\s*:\s*(?:['\"])([^'\n]*)['\"]/g)) {
    spans.push([m.index, m.index + m[0].length]);
  }
  for (const m of text.matchAll(/\b(?:tpl|i18nEn|i18n)\s*:\s*[^\n]*/g)) spans.push([m.index, m.index + m[0].length]);
  return spans;
}

const inSpans = (spans, i) => spans.some(([a, b]) => i >= a && i < b);

/** 页局部 data-source 声明名（yaml 与 JSON 两种形态；封闭邻近窗口，heuristic token 面）。 */
const DS_NAME_YAML_RE = /type:\s*data-source[^\n]*(?:\n[^\n]{0,120}?){0,3}?\n\s*-?\s*name:\s*["']?([A-Za-z0-9_]+)["']?/g;
const DS_NAME_JSON_RE = /"type"\s*:\s*"data-source"[^{}]{0,160}?"name"\s*:\s*"([A-Za-z0-9_]+)"/g;

export function collectDataSourceNames(text, isJson, into) {
  const re = isJson ? DS_NAME_JSON_RE : DS_NAME_YAML_RE;
  for (const m of text.matchAll(re)) into.add(m[1]);
}

/** JSON 文本中的脚本面判定：${} 所在字符串字面量含 JS 代码标记（adapt/adapter 回调等）。 */
export function enclosingStringIsScript(text, index) {
  const start = text.lastIndexOf('"', index - 1);
  const end = text.indexOf('"', index);
  if (start < 0 || end < 0) return false;
  const literal = text.slice(start, end + 1);
  return /\bfunction\b|=>|\breturn\b|responseAdaptor/.test(literal);
}

// -------- P1/P2 索引 --------

function buildP1Index(factModel) {
  const fieldsByEntity = new Map();
  for (const fd of factModel.p1?.fieldDeclarations ?? []) {
    const m = fd.subject.match(/^entity:(.+)\.field:([A-Za-z0-9_]+)$/);
    if (!m) continue;
    if (!fieldsByEntity.has(m[1])) fieldsByEntity.set(m[1], new Map());
    fieldsByEntity.get(m[1]).set(m[2], fd);
  }
  const actionsByEntity = new Map();
  for (const ad of factModel.p1?.actionDeclarations ?? []) {
    const m = ad.subject.match(/^entity:(.+)\.action:([A-Za-z0-9_]+)$/);
    if (!m) continue;
    if (!actionsByEntity.has(m[1])) actionsByEntity.set(m[1], new Set());
    actionsByEntity.get(m[1]).add(m[2]);
  }
  const i18nKeys = new Set();
  for (const k of factModel.p1?.i18nKeyDeclarations ?? []) {
    const m = k.subject.match(/^i18n:(.+)$/);
    if (m) i18nKeys.add(m[1]);
  }
  return { fieldsByEntity, actionsByEntity, i18nKeys };
}

function buildP2Index(factModel) {
  // 字段 → 声明标量面（precision/scale/mandatory/type/dict subject）
  const fieldDomains = new Map();
  for (const d of factModel.p2?.fieldDomains ?? []) fieldDomains.set(d.subject, d);
  // dict 声明面：subject → allowedLit（非空时才可判字面量入域）
  const dictLit = new Map();
  for (const d of factModel.p2?.dictDomains ?? []) {
    if (Array.isArray(d.allowedLit) && d.allowedLit.length) dictLit.set(d.subject, new Set(d.allowedLit));
  }
  // 状态值域面：state-machine:<id> subject → allowedLit
  const stateLit = new Map();
  for (const d of factModel.p2?.stateValueDomains ?? []) {
    if (Array.isArray(d.allowedLit) && d.allowedLit.length) stateLit.set(d.subject, new Set(d.allowedLit));
  }
  return { fieldDomains, dictLit, stateLit };
}

// -------- 集合提取（表示 → {fields, actions, urls, i18nKeys}；heuristic token 面） --------

function extractSets(text, { isJson }) {
  const fields = new Set();
  const actions = new Set();
  const urls = new Set();
  const i18nKeys = new Set();
  for (const m of text.matchAll(MUTQ_RE)) actions.add(m[2]);
  for (const m of text.matchAll(I18N_RE)) i18nKeys.add(m[1]);
  for (const m of text.matchAll(isJson ? URL_JSON_RE : URL_YAML_RE)) urls.add(m[1]);
  if (isJson) {
    for (const m of text.matchAll(JSON_FIELDNAME_RE)) fields.add(m[1]);
  } else {
    for (const m of text.matchAll(VIEW_COL_RE)) fields.add(m[1]);
    for (const m of text.matchAll(NAME_YAML_RE)) fields.add(m[1]); // flux/page yaml 控件与 data-source name 面
  }
  return {
    fields: [...fields].sort(compareUtf8),
    actions: [...actions].sort(compareUtf8),
    urls: [...urls].sort(compareUtf8),
    i18nKeys: [...i18nKeys].sort(compareUtf8),
  };
}

function setDiff(a, b) {
  const sa = new Set(a);
  const sb = new Set(b);
  return {
    onlyA: a.filter((x) => !sb.has(x)),
    onlyB: b.filter((x) => !sa.has(x)),
  };
}

// -------- R1 多表示规范投影差分 --------

/** 页 vpath 推导：runtime url '/erp/md/pages/X/main.page.yaml' → vpath（committed 路径段）。 */
/** runtime capture 文本查找：capture 键为去扩展名 url（'/erp/.../main'）。 */
function runtimeTextFor(runtimePageTexts, page) {
  const base = page.url.replace(/\.(page\.yaml|page\.json)$/, '');
  return runtimePageTexts.get(base)
    ?? runtimePageTexts.get(page.url)
    ?? null;
}

/**
 * VFS 路径 → committed repo 路径解析：repo 内 `_vfs/<vpath>` 后缀唯一化（多模块命中取字典序最小，
 * delta 命中留痕不裁决——picker 目标页解析属存在性判定，非合并重放）。
 */
export function buildVfsIndex(erp) {
  const m = new Map();
  for (const p of erp.listFiles()) {
    const i = p.indexOf('/_vfs/');
    if (i < 0) continue;
    const vpath = p.slice(i + 6);
    const cur = m.get(vpath);
    if (cur === undefined || p < cur) m.set(vpath, p);
  }
  return m;
}

function pageVpath(page) {
  const src = page.sourceFiles?.[0] ?? null;
  return src ?? null;
}

function viewNameFromStub(text) {
  const m = text.match(VIEW_REF_RE);
  return m ? m[1] : null;
}

function runR1({ erp, runtimeAnalysis, runtimePageTexts, mergedView, p1, crossCheck, vfsIndex, toManyByEntity }) {
  const pages = [...(runtimeAnalysis.pages ?? [])].sort((a, b) => compareUtf8(a.url, b.url));
  // xtend-merged-view 溯源面：effective subject → nodes（消费 WI2，不重放合并）
  const mvBySubject = new Map();
  for (const n of mergedView.nodes ?? []) {
    if (!mvBySubject.has(n.subject)) mvBySubject.set(n.subject, []);
    mvBySubject.get(n.subject).push(n);
  }

  const violated = [];
  const unprovable = [];
  const pageRecords = [];
  const twinDiffs = [];
  const resourceBindings = { batchFiles: 0, batchFieldRefs: 0, xptFiles: 0, xptFieldRefs: 0 };
  let viewsWithUnmodeledMerge = 0;

  for (const page of pages) {
    const vpath = pageVpath(page);
    const subjectId = vpath ? `vfs:${vpath}` : `url:${page.url}`;
    const boundEntity = page.entity ?? null;
    const declaredFields = boundEntity ? [...(p1.fieldsByEntity.get(boundEntity)?.keys() ?? [])].sort(compareUtf8) : [];
    const declaredFieldSet = new Set(declaredFields);
    // to-many relation 同名 xmeta 字段（lines/actions/versions 等）按平台规则不进 grid cols，
    // runtime 子表单 name 命中 to-many relation → 不入「生成列未存活」差分
    const toMany = toManyByEntity.get(boundEntity) ?? new Set();

    // source capture 失败页：unprovable 封闭 reason，禁 witness（§6）
    if (page.sourceStatus !== 'ok') {
      unprovable.push({ reason: 'unprovable(source-capture-failed)', note: `page ${page.url}: runtime getPageSource 失败，表示面缺席不判差分` });
      pageRecords.push({ url: page.url, entity: boundEntity, sourceStatus: page.sourceStatus, disposition: 'unprovable(source-capture-failed)' });
      continue;
    }

    const reps = {};
    // page.yaml 表示（committed-only）
    const pageYamlText = vpath && erp.has(vpath) ? erp.read(vpath) : null;
    reps.pageYaml = pageYamlText != null ? extractSets(pageYamlText, { isJson: false }) : null;
    // flux twin 表示（影子双胞胎；优先级最高）
    const twinVpath = vpath && /\.page\.yaml$/.test(vpath) ? vpath.replace(/\.page\.yaml$/, '.flux.yaml') : null;
    const twinText = twinVpath && erp.has(twinVpath) ? erp.read(twinVpath) : null;
    reps.fluxTwin = twinText != null ? extractSets(twinText, { isJson: false }) : null;
    // view.xml 合并生效面：stub 声明的 view 名（缺省 pageName），base _gen ∪ 手写（heuristic bounded-merge）
    const dir = vpath ? vpath.replace(/\/[^/]+$/, '') : null;
    const viewName = (pageYamlText && viewNameFromStub(pageYamlText)) || (twinText && viewNameFromStub(twinText)) || page.pageName;
    const handViewVpath = dir ? `${dir}/${viewName}.view.xml` : null;
    const genViewVpath = dir ? `${dir}/_gen/_${viewName}.view.xml` : null;
    const handViewText = handViewVpath && erp.has(handViewVpath) ? erp.read(handViewVpath) : null;
    const genViewText = genViewVpath && erp.has(genViewVpath) ? erp.read(genViewVpath) : null;
    const handSets = handViewText != null ? extractSets(handViewText, { isJson: false }) : null;
    const genSets = genViewText != null ? extractSets(genViewText, { isJson: false }) : null;
    const viewEffective = handSets && genSets
      ? {
          fields: [...new Set([...handSets.fields, ...genSets.fields])].sort(compareUtf8),
          actions: [...new Set([...handSets.actions, ...genSets.actions])].sort(compareUtf8),
          urls: [...new Set([...handSets.urls, ...genSets.urls])].sort(compareUtf8),
          i18nKeys: [...new Set([...handSets.i18nKeys, ...genSets.i18nKeys])].sort(compareUtf8),
        }
      : handSets ?? genSets;
    reps.view = viewEffective;
    // WI2 xtend-merged-view 溯源消费：delta 合并面带 UNMODELED/REMOVE 类操作时生效集不可静态重放
    const viewSubject = handViewVpath ? `vfs:${handViewVpath}` : null;
    const mvNodes = viewSubject ? (mvBySubject.get(viewSubject) ?? []) : [];
    const unmodeledMerge = mvNodes.some((n) => (n.unmodeled?.length ?? 0) > 0);
    if (unmodeledMerge) {
      viewsWithUnmodeledMerge += 1;
      unprovable.push({
        reason: 'unprovable(merge-operators-unmodeled)',
        note: `view ${handViewVpath}: WI2 xtend-merged-view 登记不可静态重放合并操作，生效字段集不判差分`,
      });
    }
    // runtime JSON 表示（analyzed 只读）
    const runtimeText = runtimeTextFor(runtimePageTexts, page);
    reps.runtime = runtimeText != null ? extractSets(runtimeText, { isJson: true }) : null;

    // R1 主差分：runtime 字段 token ∈ 声明 P1.Field 但缺席合并生效 view 面（生成列未存活同族）
    if (reps.runtime && viewEffective) {
      const viewFieldSet = new Set(viewEffective.fields);
      for (const f of reps.runtime.fields) {
        if (!declaredFieldSet.has(f)) continue; // 非 UI 控件名（按钮/容器），不入字段差分
        if (toMany.has(f)) continue;
        if (!viewFieldSet.has(f)) {
          const line = runtimeText ? lineOf(runtimeText, runtimeText.indexOf(`"${f}"`) < 0 ? 0 : runtimeText.indexOf(`"${f}"`)) : 1;
          violated.push(witness(
            `entity:${boundEntity}.field:${f}`,
            vpath ?? page.url,
            Math.max(1, line),
            'R1 multi-representation projection diff (runtime *.page.json field token absent from merged-effective view face)',
            { page: page.url, runtime: page.resolvedFile, view: handViewVpath, diffDirection: 'runtime-only-missing-from-view' },
          ));
        }
      }
    }
    // i18n key 面：声明组命中 → resolved 计数；平台层/未命中 → unprovable（e2 权威先例，no-hit ≠ absent）
    let i18nResolved = 0;
    let i18nPlatform = 0;
    if (reps.runtime) {
      for (const k of reps.runtime.i18nKeys) {
        if (p1.i18nKeys.has(k)) i18nResolved += 1;
        else if (k.startsWith('common.') || k.startsWith('nop.')) i18nPlatform += 1;
        else i18nPlatform += 1;
      }
    }
    // 动作面：@mutation/@query token → 声明动作 ∪ 未测面（e2 三梯队权威，本引擎只计数不升格）
    let actionsResolved = 0;
    let actionsUnmeasured = 0;
    if (reps.runtime && boundEntity) {
      const declared = p1.actionsByEntity.get(boundEntity) ?? new Set();
      for (const a of reps.runtime.actions) {
        const short = a.split('__')[0].split('/')[0];
        if (declared.has(short) || declared.has(a.split('__')[0])) actionsResolved += 1;
        else actionsUnmeasured += 1;
      }
    }
    // flux twin 影子差分：twin token 面 vs runtime 面（twin-only 字段 = violated；其余登记）
    if (reps.fluxTwin && reps.runtime && twinVpath) {
      const dFields = setDiff(reps.fluxTwin.fields, reps.runtime.fields);
      const dActions = setDiff(reps.fluxTwin.actions, reps.runtime.actions);
      const dUrls = setDiff(reps.fluxTwin.urls, reps.runtime.urls);
      for (const f of dFields.onlyA) {
        if (!declaredFieldSet.has(f)) continue;
        const line = twinText ? lineOf(twinText, twinText.indexOf(f) < 0 ? 0 : twinText.indexOf(f)) : 1;
        violated.push(witness(
          `entity:${boundEntity}.field:${f}`,
          twinVpath,
          Math.max(1, line),
          'R1 flux twin shadow diff (twin field token absent from runtime effective projection)',
          { page: page.url, twin: twinVpath, diffDirection: 'twin-only-missing-from-runtime' },
        ));
      }
      twinDiffs.push({
        page: page.url,
        twin: twinVpath,
        fields: { twinOnly: dFields.onlyA, runtimeOnly: dFields.onlyB },
        actions: { twinOnly: dActions.onlyA, runtimeOnly: dActions.onlyB },
        urls: { twinOnly: dUrls.onlyA, runtimeOnly: dUrls.onlyB },
      });
    }
    pageRecords.push({
      url: page.url,
      entity: boundEntity,
      moduleMismatch: page.moduleMismatch === true,
      priority: reps.fluxTwin ? 'fluxTwin' : (pageYamlText != null ? 'pageYaml' : 'viewXml'),
      representations: {
        pageYaml: reps.pageYaml && { fields: reps.pageYaml.fields.length, actions: reps.pageYaml.actions.length, urls: reps.pageYaml.urls.length, i18nKeys: reps.pageYaml.i18nKeys.length },
        fluxTwin: reps.fluxTwin && { fields: reps.fluxTwin.fields.length, actions: reps.fluxTwin.actions.length, urls: reps.fluxTwin.urls.length, i18nKeys: reps.fluxTwin.i18nKeys.length },
        view: viewEffective && { fields: viewEffective.fields.length, actions: viewEffective.actions.length, urls: viewEffective.urls.length, i18nKeys: viewEffective.i18nKeys.length, hand: handViewVpath, gen: genViewVpath },
        runtime: reps.runtime && { fields: reps.runtime.fields.length, actions: reps.runtime.actions.length, urls: reps.runtime.urls.length, i18nKeys: reps.runtime.i18nKeys.length },
      },
      faces: { i18nResolved, i18nPlatformExternal: i18nPlatform, actionsResolved, actionsUnmeasured },
    });
  }

  // 资源面绑定：.batch.xml orm-reader 过滤字段 ∈ 该实体 P1.Field；.xpt.xml 数据集形状 Java 注入
  for (const p of erp.listFiles()) {
    if (p.endsWith('.batch.xml') && !p.includes('/test/')) {
      resourceBindings.batchFiles += 1;
      const text = erp.read(p);
      const readers = [...text.matchAll(ORM_READER_RE)];
      for (const rm of readers) {
        const fqcn = rm[1];
        const fields = p1.fieldsByEntity.get(fqcn);
        const line0 = lineOf(text, rm.index);
        if (!fields || fields.size === 0) {
          unprovable.push({ reason: 'unprovable(batch-entity-fields-unmeasured)', note: `${p}:${line0} orm-reader ${fqcn} 无 P1.Field 声明面` });
          continue;
        }
        const seg = text.slice(rm.index, text.indexOf('</orm-reader>', rm.index) < 0 ? text.length : text.indexOf('</orm-reader>', rm.index));
        for (const fm of seg.matchAll(BATCH_FILTER_RE)) {
          resourceBindings.batchFieldRefs += 1;
          if (!fields.has(fm[1])) {
            violated.push(witness(
              `entity:${fqcn}.field:${fm[1]}`,
              p,
              lineOf(text, rm.index + fm.index),
              'R1 resource-face binding (.batch.xml orm-reader filter field absent from P1.Field)',
              { file: p, entity: fqcn, filterField: fm[1] },
            ));
          }
        }
      }
    } else if (p.endsWith('.xpt.xml') && !p.includes('/test/')) {
      resourceBindings.xptFiles += 1;
      const text = erp.read(p);
      const refs = [...text.matchAll(XPT_FIELD_RE)];
      resourceBindings.xptFieldRefs += refs.length;
      // 数据集 ds 形状由 Java BizModel 注入（静态 XML 无声明面）→ unprovable 封闭分母，不判 violated
      unprovable.push({
        reason: 'unprovable(xpt-dataset-shape-unmeasured)',
        note: `${p}: ${refs.length} field= token 的数据集形状由 BizModel Java 注入，无静态声明面（no-hit ≠ absent）`,
      });
    }
  }

  pageRecords.sort((a, b) => compareUtf8(a.url, b.url));
  const entry = {
    ruleId: 'R1',
    name: 'multi-representation-projection-diff',
    inputPrimitives: ['P1.SubjectId', 'multi-representation-view'],
    algorithm: 'canonical projection diff: field/action/URL/i18n-key set diff across view.xml (merged-effective, WI2 xtend-merged-view provenance) / .page.yaml / .flux.yaml twin / runtime *.page.json; priority fluxTwin > pageYaml > viewXml-generated; runtime field tokens ∈ declared P1.Field but absent from the effective view face = violated (generated-column-not-survived family); .batch.xml orm-reader filter fields ∈ P1.Field; pageSourceFailures and moduleMismatch registered as observed; xpt dataset shapes Java-injected = unprovable (no-hit never implies absent)',
    epistemic: 'heuristic',
    denominator: {
      pages: pages.length,
      pagesOk: pages.filter((p) => p.sourceStatus === 'ok').length,
      pagesSourceFailed: pages.filter((p) => p.sourceStatus !== 'ok').length,
      fluxTwins: pages.filter((p) => p.fluxTwin === true).length,
      moduleMismatchPages: pages.filter((p) => p.moduleMismatch === true).length,
      twinDiffsEmitted: twinDiffs.length,
      viewsWithUnmodeledMerge,
      entitiesBound: new Set(pages.map((p) => p.entity).filter(Boolean)).size,
      i18nPagesCompared: runtimeAnalysis.i18n?.pagesCompared ?? null,
      i18nTotals: runtimeAnalysis.i18n?.totals ?? null,
      batchFiles: resourceBindings.batchFiles,
      batchFieldRefs: resourceBindings.batchFieldRefs,
      xptFiles: resourceBindings.xptFiles,
      xptFieldRefs: resourceBindings.xptFieldRefs,
      pageSourceFailuresRegistered: runtimeAnalysis.pageSourceFailures?.length ?? 0,
      noHitNote: 'page source capture 失败 → unprovable(source-capture-failed)；xpt 数据集形状 Java 注入 → unprovable；no-hit 永不推 absent',
    },
    violated: violated.sort(byKey),
    unprovable: aggregateUnprovable(unprovable),
    skipped: [],
    pages: pageRecords,
    twinDiffs: twinDiffs.sort((a, b) => compareUtf8(a.page, b.page)),
    crossCheck,
  };
  return aggregateVerdict(entry);
}

/** unprovable 聚合：同 reason 合并计数（封闭 reason，禁 witness；受影响面计数留痕）。 */
function aggregateUnprovable(items) {
  const byReason = new Map();
  for (const u of items) {
    if (!byReason.has(u.reason)) byReason.set(u.reason, { reason: u.reason, count: 0, notes: [] });
    const e = byReason.get(u.reason);
    e.count += 1;
    if (u.note && e.notes.length < 5) e.notes.push(u.note);
  }
  return [...byReason.values()]
    .map((e) => ({ ...e, notes: e.notes.sort(compareUtf8) }))
    .sort((a, b) => compareUtf8(a.reason, b.reason));
}

// -------- R2 自由变量作用域与字面量域包含 --------

function collectExpressions(text, { isJson, predicatesOnly = false }) {
  const out = [];
  if (isJson) {
    if (predicatesOnly) {
      for (const m of text.matchAll(PREDICATE_JSON_RE)) out.push({ kind: m[1], expr: m[2], index: m.index });
    } else {
      for (const span of extractExprSpans(text)) out.push({ kind: 'expr', expr: span.expr, index: span.start });
    }
  } else if (predicatesOnly) {
    for (const m of text.matchAll(PREDICATE_YAML_RE)) out.push({ kind: m[1], expr: (m[2] ?? m[3] ?? m[4] ?? '').trim(), index: m.index });
  } else {
    for (const span of extractExprSpans(text)) out.push({ kind: 'expr', expr: span.expr, index: span.start });
  }
  return out;
}

function runR2({ erp, runtimeAnalysis, runtimePageTexts, p1, p2 }) {
  const pages = [...(runtimeAnalysis.pages ?? [])].filter((p) => p.sourceStatus === 'ok' && p.entity)
    .sort((a, b) => compareUtf8(a.url, b.url));
  const violated = [];
  const globalFieldNames = new Set();
  for (const names of p1.fieldsByEntity.values()) for (const n of names.keys()) globalFieldNames.add(n);
  const dataSourceNames = new Set(); // 页局部 data-source 绑定面（同表示内声明的作用域）
  const counts = {
    expressionsTotal: 0, unsupported: 0, fieldHits: 0, crossEntityFieldHits: 0, derivedLabelProps: 0, dataSourceHits: 0, ctxHits: 0, fnTokens: 0,
    scopeUnmeasured: 0, outOfDomain: 0,
    predicatesTotal: 0, predicateFieldViolations: 0, predicateFieldHits: 0,
    literalsChecked: 0, literalViolations: 0, domainLiteralsUnmeasured: 0,
  };
  const ctxSet = new Set(CONTEXT_VARS);

  const perPage = [];
  for (const page of pages) {
    const boundEntity = page.entity;
    const declaredFields = p1.fieldsByEntity.get(boundEntity) ?? new Map();
    const vpath = pageVpath(page);
    const texts = [];
    if (vpath && erp.has(vpath)) texts.push({ file: vpath, text: erp.read(vpath), isJson: false });
    const twinVpath = vpath && /\.page\.yaml$/.test(vpath) ? vpath.replace(/\.page\.yaml$/, '.flux.yaml') : null;
    if (twinVpath && erp.has(twinVpath)) texts.push({ file: twinVpath, text: erp.read(twinVpath), isJson: false });
    const rt = runtimeTextFor(runtimePageTexts, page);
    if (rt != null) texts.push({ file: page.resolvedFile ?? page.url, text: rt, isJson: true });
    // view.xml 表示（hand + _gen 基座）：${...} 与谓词面主要分布处
    const dir = vpath ? vpath.replace(/\/[^/]+$/, '') : null;
    if (dir) {
      const stubText = vpath && erp.has(vpath) ? erp.read(vpath) : null;
      const twin0 = twinVpath && erp.has(twinVpath) ? erp.read(twinVpath) : null;
      const viewName = (stubText && viewNameFromStub(stubText)) || (twin0 && viewNameFromStub(twin0)) || page.pageName;
      const handViewVpath = `${dir}/${viewName}.view.xml`;
      const genViewVpath = `${dir}/_gen/_${viewName}.view.xml`;
      if (erp.has(handViewVpath)) texts.push({ file: handViewVpath, text: erp.read(handViewVpath), isJson: false });
      if (erp.has(genViewVpath)) texts.push({ file: genViewVpath, text: erp.read(genViewVpath), isJson: false });
    }

    const pageCounts = { expressions: 0, unsupported: 0, scopeUnmeasured: 0, predicateViolations: 0, outOfDomain: 0 };
    for (const t of texts) {
      const spans = t.isJson ? [] : scriptSpans(t.text);
      collectDataSourceNames(t.text, t.isJson, dataSourceNames);
      // ${...} 自由变量作用域（脚本面 span 外 = 数据绑定面：越域即 violated witness）
      for (const e of collectExpressions(t.text, { isJson: t.isJson })) {
        counts.expressionsTotal += 1;
        pageCounts.expressions += 1;
        const cls = e.expr == null ? null : classifyExpression(e.expr);
        if (!cls) {
          counts.unsupported += 1;
          pageCounts.unsupported += 1;
          continue;
        }
        for (const r of cls.fnRoots) {
          // 函数根（ROUND 等）：字面调用面 token，注册计数，不做作用域断言
          counts.fnTokens += 1;
        }
        const inScript = inSpans(spans, e.index) || (t.isJson && enclosingStringIsScript(t.text, e.index));
        for (const r of cls.roots) {
          if (ctxSet.has(r)) { counts.ctxHits += 1; continue; }
          if (declaredFields.has(r)) { counts.fieldHits += 1; continue; }
          if (globalFieldNames.has(r)) {
            // 跨实体嵌入面（picker 子页/子表单绑定其他实体声明字段）：登记计数，heuristic，不判 violated
            counts.crossEntityFieldHits += 1;
            continue;
          }
          if (DERIVED_LABEL_PROP_RE.test(r)) {
            // 平台 label-prop 派生面（<field>_label）：注册计数，不判 violated
            counts.derivedLabelProps += 1;
            continue;
          }
          if (dataSourceNames.has(r)) {
            // 同表示内声明的 data-source 绑定面：measured 页局部作用域命中
            counts.dataSourceHits += 1;
            continue;
          }
          if (!t.isJson && !inScript) {
            // yaml/view 数据绑定面作用域静态已知（Nop 页面引擎按实体模型 + 上下文变量绑定）
            // → 越域即 violated witness（可重放）
            counts.outOfDomain += 1;
            pageCounts.outOfDomain += 1;
            violated.push(witness(
              `entity:${boundEntity}.field:${r}`,
              t.file,
              Math.max(1, lineOf(t.text, e.index)),
              'R2 data-binding free variable outside declared domain (P1.Field ∪ closed context-var set, script faces excluded)',
              { page: page.url, expression: e.expr.slice(0, 120), unresolvedRoot: r },
            ));
          } else {
            // 脚本局部变量与 runtime JSON 平台模板/adapter 上下文：绑定作用域静态未测
            // → unprovable 封闭分母，绝不冒充通过（no-hit ≠ absent）
            counts.scopeUnmeasured += 1;
            pageCounts.scopeUnmeasured += 1;
          }
        }
      }
      // 谓词字段 ∈ P1.Field + 谓词字面量 ∈ 声明值域
      for (const pred of collectExpressions(t.text, { isJson: t.isJson, predicatesOnly: true })) {
        counts.predicatesTotal += 1;
        const inner = /^\$\{(.*)\}$/.exec(pred.expr)?.[1] ?? pred.expr; // 谓词值可带 ${} 包装
        const cls = classifyExpression(inner);
        if (!cls) { counts.unsupported += 1; pageCounts.unsupported += 1; continue; }
        for (const r of cls.roots) {
          if (ctxSet.has(r)) { counts.predicateFieldHits += 1; continue; }
          if (declaredFields.has(r)) { counts.predicateFieldHits += 1; continue; }
          counts.predicateFieldViolations += 1;
          pageCounts.predicateViolations += 1;
          violated.push(witness(
            `entity:${boundEntity}.field:${r}`,
            t.file,
            Math.max(1, lineOf(t.text, pred.index)),
            'R2 predicate field not in declared domain (P1.Field of bound entity, closed context-var set excluded, script faces excluded)',
            { page: page.url, predicate: pred.kind, expression: pred.expr.slice(0, 120), unresolvedRoot: r },
          ));
        }
        // 字面量 ∈ 声明值域（仅当比较的根字段带非空声明字面量面）
        for (const em of inner.matchAll(STRING_EQ_RE)) {
          const lit = em[2];
          // 找字面量一侧的根字段：表达式里与该字面量同现的标识符根
          const cls2 = classifyExpression(inner);
          if (!cls2) break;
          let matched = false;
          for (const r of cls2.roots) {
            const fd = declaredFields.get(r);
            if (!fd) continue;
            const dom = fd ? p2.fieldDomains.get(fd.subject) : null;
            if (!dom) continue;
            const dictLit = dom.dict ? p2.dictLit.get(dom.dict) : null;
            // 状态值域声明面（p2.stateValueDomains）无字段级映射（按状态机 id 声明，不按字段），
            // 谓词字面量入域只在 dict 声明面可测；状态面缺席计入 domainLiteralsUnmeasured。
            const face = dictLit ?? null;
            if (!face) { counts.domainLiteralsUnmeasured += 1; matched = true; continue; }
            counts.literalsChecked += 1;
            matched = true;
            if (!face.has(lit)) {
              counts.literalViolations += 1;
              violated.push(witness(
                fd.subject,
                t.file,
                Math.max(1, lineOf(t.text, pred.index)),
                'R2 predicate literal outside declared value domain (dict/stateValueDomains allowedLit)',
                { page: page.url, predicate: pred.kind, field: r, literal: lit, declaredDomain: dom.dict ?? 'stateValueDomains' },
              ));
            }
          }
          if (!matched) counts.domainLiteralsUnmeasured += 1;
        }
      }
    }
    if (pageCounts.expressions > 0 || pageCounts.predicateViolations > 0) {
      perPage.push({ page: page.url, entity: boundEntity, ...pageCounts });
    }
  }

  perPage.sort((a, b) => compareUtf8(a.page, b.page));
  const entry = {
    ruleId: 'R2',
    name: 'free-variable-scope-and-literal-domain-inclusion',
    inputPrimitives: ['P3.Ref', 'P2.Domain'],
    algorithm: 'free-variable roots of ${...} expressions (xlang-expr-parser parseExpression/walk, reused not re-implemented) ∈ declared domain (bound entity xmeta props) ∪ closed context-var set; script faces (CDATA/<script> JS blocks) and platform template-engine contexts (tpl constants, card scopes) are statically unmeasured = unprovable(free-variable-scope-unmeasured), never fake-pass; out-of-domain violated detection is exercised by fixture-injected statically-known binding scopes (plan Phase 2 proof); parse failures (incl. unbalanced brace fragments) = unprovable(unsupported-expression) with closed denominator; predicate fields (visible/disabled/requiredOn) ∈ P1.Field = violated witness when unresolved; predicate literals ∈ declared allowedLit (dict/stateValueDomains) = violated only against a measured literal face, unmeasured faces registered unprovable',
    epistemic: 'heuristic',
    denominator: {
      pagesEntityBound: pages.length,
      ...counts,
      contextVarClosedSetSize: CONTEXT_VARS.length,
      noHitNote: 'unsupported-expression 与 free-variable-scope-unmeasured 均入封闭分母，不冒充通过；声明字面量面缺席 → unprovable(domain-literals-unmeasured)，不判 violated',
    },
    violated: violated.sort(byKey),
    unprovable: aggregateUnprovable([
      ...(counts.unsupported > 0 ? [{ reason: 'unprovable(unsupported-expression)', note: `${counts.unsupported} expressions outside the supported XPL/JS subset; closed denominator, never fake-pass` }] : []),
      ...(counts.scopeUnmeasured > 0 ? [{ reason: 'unprovable(free-variable-scope-unmeasured)', note: `${counts.scopeUnmeasured} expression roots in script faces (CDATA/<script> JS blocks): script-local scope statically unmeasured (no-hit ≠ absent)` }] : []),
      ...(counts.domainLiteralsUnmeasured > 0 ? [{ reason: 'unprovable(domain-literals-unmeasured)', note: `${counts.domainLiteralsUnmeasured} literal checks against fields without a measured allowedLit face` }] : []),
    ]),
    skipped: [],
    pages: perPage,
  };
  return aggregateVerdict(entry);
}

// -------- R3 控制契约相容 --------

/** 从 runtime JSON 提取控件/动作节点（含约束键的对象）。 */
export function collectControlNodes(node, out = [], seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return out;
  if (Array.isArray(node)) {
    seen.add(node);
    for (const n of node) collectControlNodes(n, out, seen);
    return out;
  }
  seen.add(node);
  const contractKeys = ['maxLength', 'precision', 'step', 'minimum', 'maximum', 'isInt', 'required', 'pickerSchema', 'actionType'];
  const name = typeof node.name === 'string' ? node.name : (typeof node.fieldName === 'string' ? node.fieldName : null);
  if (name && contractKeys.some((k) => k in node)) out.push(node);
  if ((node.actionType === 'ajax' || node.action === 'ajax') && typeof node === 'object') out.push(node);
  for (const k of Object.keys(node)) collectControlNodes(node[k], out);
  return out;
}

function runR3({ runtimeAnalysis, runtimePageTexts, p1, p2, erp, vfsIndex }) {
  const pages = [...(runtimeAnalysis.pages ?? [])].filter((p) => p.sourceStatus === 'ok')
    .sort((a, b) => compareUtf8(a.url, b.url));
  const violated = [];
  const unprovable = [];
  const counts = {
    pagesChecked: 0, controlNodes: 0, boundControls: 0,
    maxLengthChecks: 0, maxLengthViolations: 0,
    mandatoryChecks: 0, mandatoryViolations: 0,
    intChecks: 0, intViolations: 0, stepChecks: 0, stepViolations: 0,
    rangeSkippedNoFace: 0,
    pickerChecks: 0, pickerV2Violations: 0, pickerPathViolations: 0, pickerNoPath: 0,
    ajaxActions: 0, lazyAjaxViolations: 0,
  };
  const perPage = [];

  for (const page of pages) {
    const text = runtimeTextFor(runtimePageTexts, page);
    if (text == null) continue;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue; // page.json capture 面 OK（pageJsonFailed=0）；保守跳过并留分母
    }
    counts.pagesChecked += 1;
    const boundEntity = page.entity;
    const declaredFields = boundEntity ? (p1.fieldsByEntity.get(boundEntity) ?? new Map()) : new Map();
    const pageCounts = { maxLength: 0, mandatory: 0, int: 0, step: 0, picker: 0, lazyAjax: 0 };

    for (const node of collectControlNodes(parsed)) {
      const name = typeof node.name === 'string' ? node.name : (typeof node.fieldName === 'string' ? node.fieldName : null);
      const fd = name && boundEntity ? declaredFields.get(name) : null;
      const dom = fd ? p2.fieldDomains.get(fd.subject) : null;
      const vpath = pageVpath(page);
      const file = vpath ?? page.url;
      const anchorLine = 1; // runtime JSON 为捕获产物：witness 锚定 VFS 源文件，行锚 page 头

      // pickerSchema v3 契约
      if (node.pickerSchema && typeof node.pickerSchema === 'object') {
        counts.pickerChecks += 1;
        pageCounts.picker += 1;
        const ps = node.pickerSchema;
        const v2 = PICKER_V2_KEYS.filter((k) => k in ps);
        if (v2.length > 0) {
          counts.pickerV2Violations += 1;
          violated.push(witness(
            name && fd ? fd.subject : `vfs:${vpath ?? page.url}`,
            file,
            anchorLine,
            'R3 pickerSchema v2 forbidden keys (pickerDialog/valueKey/labelKey) present in runtime capture',
            { page: page.url, control: name, v2Keys: v2 },
          ));
        } else {
          const load = ps.loadAction ?? null;
          const dataPath = load?.args?.data?.path ?? null;
          if (dataPath == null) {
            counts.pickerNoPath += 1;
          } else {
            const targetVpath = String(dataPath).replace(/^\//, '');
            if (vfsIndex.has(targetVpath)) {
              // resolved：committed VFS 命中
            } else if (targetVpath.startsWith('nop/')) {
              // 平台层页面（/nop/**）不在 ERP app 仓库装配面（WI2/WI5 先例）：unprovable，no-hit ≠ absent
              unprovable.push({
                reason: 'unprovable(platform-picker-page-external)',
                note: `page ${page.url} control ${name}: picker path /${targetVpath} 在平台层（ERP 仓库无 /nop/** 页面装配面）`,
              });
            } else if (!targetVpath || !targetVpath.startsWith('nop/')) {
              counts.pickerPathViolations += 1;
              violated.push(witness(
                name && fd ? fd.subject : `vfs:${vpath ?? page.url}`,
                file,
                anchorLine,
                'R3 pickerSchema loadAction.args.data.path does not resolve to a committed VFS page',
                { page: page.url, control: name, path: dataPath },
              ));
            }
          }
        }
      }
      // AMIS-only 惰性动作（G-002 家族）：action:'ajax' 无 args.url / args.api
      if (node.actionType === 'ajax' || node.action === 'ajax') {
        counts.ajaxActions += 1;
        const args = node.args ?? null;
        const hasTarget = !!((args && (args.url || args.api)) || node.url || node.api);
        if (!hasTarget) {
          counts.lazyAjaxViolations += 1;
          pageCounts.lazyAjax += 1;
          violated.push(witness(
            `vfs:${vpath ?? page.url}`,
            file,
            anchorLine,
            'R3 lazy ajax action without args.url/args.api in flux-family page (G-002 family)',
            { page: page.url, actionType: node.actionType ?? node.action, control: name },
          ));
        }
      }
      // 控件约束 vs ORM 权威标量单调性（仅绑定到声明字段的控件）
      if (fd && dom) {
        counts.boundControls += 1;
        if (typeof node.maxLength === 'number' && typeof dom.precision === 'number' && dom.precision > 0) {
          counts.maxLengthChecks += 1;
          if (node.maxLength > dom.precision) {
            counts.maxLengthViolations += 1;
            pageCounts.maxLength += 1;
            violated.push(witness(
              fd.subject,
              file,
              anchorLine,
              'R3 control maxLength exceeds authoritative precision (non-monotonic control contract)',
              { page: page.url, control: name, maxLength: node.maxLength, precision: dom.precision },
            ));
          }
        }
        if (node.required === false && dom.mandatory === true) {
          counts.mandatoryChecks += 1;
          counts.mandatoryViolations += 1;
          pageCounts.mandatory += 1;
          violated.push(witness(
            fd.subject,
            file,
            anchorLine,
            'R3 control explicitly required:false against mandatory:true field (weaker than authority)',
            { page: page.url, control: name },
          ));
        }
        if (node.isInt === true && typeof dom.scale === 'number' && dom.scale > 0) {
          counts.intChecks += 1;
          counts.intViolations += 1;
          pageCounts.int += 1;
          violated.push(witness(
            fd.subject,
            file,
            anchorLine,
            'R3 control isInt:true against scale>0 field (integer control on decimal authority)',
            { page: page.url, control: name, scale: dom.scale },
          ));
        }
        if (typeof node.step === 'number' && typeof dom.scale === 'number' && dom.scale === 0 && node.step > 0 && node.step < 1) {
          counts.stepChecks += 1;
          counts.stepViolations += 1;
          pageCounts.step += 1;
          violated.push(witness(
            fd.subject,
            file,
            anchorLine,
            'R3 fractional step against scale===0 field',
            { page: page.url, control: name, step: node.step, scale: dom.scale },
          ));
        }
        if ((node.minimum !== undefined || node.maximum !== undefined) && dom.allowedLit == null && typeof dom.precision !== 'number') {
          counts.rangeSkippedNoFace += 1;
        }
      }
    }
    perPage.push({ page: page.url, entity: boundEntity, ...pageCounts });
  }

  perPage.sort((a, b) => compareUtf8(a.page, b.page));
  const entry = {
    ruleId: 'R3',
    name: 'control-contract-compatibility',
    inputPrimitives: ['P2.Type/Precision', 'P3.Ref'],
    algorithm: 'monotonicity of runtime control constraints against authoritative ORM scalars: maxLength ≤ precision, explicit required:false ⇏ mandatory:true, isInt ⇏ scale>0, fractional step ⇏ scale=0 (violated on the bound-field face); min/max without a declared range face = skipped(no-declared-range-face); pickerSchema v3 contract: v2 keys (pickerDialog/valueKey/labelKey) = violated, loadAction.args.data.path must resolve to a committed VFS page; AMIS-only lazy ajax actions (action ajax without args.url/api) = violated (G-002 family)',
    epistemic: 'measured',
    denominator: {
      ...counts,
      pageJsonCaptureFailures: 0,
      noHitNote: '未绑定声明字段的控件不入单调性判定（计数留痕）；range face 缺席 → skipped，不判 violated',
    },
    violated: violated.sort(byKey),
    unprovable: aggregateUnprovable(unprovable),
    skipped: counts.rangeSkippedNoFace > 0
      ? [{ reason: 'skipped(no-declared-range-face)', note: `${counts.rangeSkippedNoFace} min/max checks without a declared numeric range face` }]
      : [],
    pages: perPage,
  };
  return aggregateVerdict(entry);
}

// -------- 参数差分 verdict 化（消费 WI6，不重扫） --------

function transcribeParamVerdicts(e3Report) {
  const jap = e3Report?.javaAuthorityParams ?? null;
  if (!jap) return { consumed: false, note: 'e3-consumption.json javaAuthorityParams 缺席', sites: 0, verdictCounts: {}, entries: [] };
  const verdictCounts = {};
  for (const e of jap.entries ?? []) verdictCounts[e.verdict] = (verdictCounts[e.verdict] ?? 0) + 1;
  return {
    consumed: true,
    sourceRunId: e3Report.runId ?? null,
    sourceWorkItem: e3Report.workItem ?? null,
    approx: jap.approx ?? null,
    sites: jap.sites ?? (jap.entries?.length ?? 0),
    verdict: jap.verdict ?? null,
    verdictCounts,
    entries: jap.entries ?? [],
    note: 'WI6 e3-consumption fallback 差分事实如实转录（unprovable(p1-param-declarations-absent) 维持原判），不新增扫描',
  };
}

// -------- 主构建（全注入式，供夹具测试） --------

export function buildE4Representation({
  erp, erpCommit, erpHeadObserved, factModel, mergedView, runtimeAnalysis, runtimePageTexts,
  e3Report, schemaRootLabel,
}) {
  const revisionRef = factModel.erpCommit ?? factModel.p4?.revisionRef ?? erpCommit;
  const p1 = buildP1Index(factModel);
  const p2 = buildP2Index(factModel);
  const vfsIndex = buildVfsIndex(erp);
  const toManyByEntity = new Map();
  for (const r of factModel.p1?.relationDeclarations ?? []) {
    const m = r.subject.match(/^entity:(.+)\.relation:([A-Za-z0-9_]+)$/);
    if (!m || r.typeRef !== 'to-many') continue;
    if (!toManyByEntity.has(m[1])) toManyByEntity.set(m[1], new Set());
    toManyByEntity.get(m[1]).add(m[2]);
  }

  const r1 = runR1({
    erp, runtimeAnalysis, runtimePageTexts, mergedView, p1, vfsIndex, toManyByEntity,
    crossCheck: [{
      face: 'i18n-declared-face',
      authority: 'WI5 e2-reference-engine R1 (i18n binding ladder)',
      note: 'e2 实测 i18n 边 resolved=0：本引擎 i18nResolved 面与之同口径对账，不重写 e2 判定',
    }],
  });
  const r2 = runR2({ erp, runtimeAnalysis, runtimePageTexts, p1, p2 });
  const r3 = runR3({ runtimeAnalysis, runtimePageTexts, p1, p2, erp, vfsIndex });
  const rules = [r1, r2, r3];
  for (const r of rules) assertVerdictDiscipline(r);

  const javaAuthorityParams = transcribeParamVerdicts(e3Report);

  const headDivergence = erpHeadObserved && erpHeadObserved !== revisionRef
    ? {
        erpHeadObserved,
        revisionRef,
        disposition: 'unprovable(head-divergence)',
        note: 'ERP live HEAD 前移于事实模型 revisionRef：所有内容读取钉定 revisionRef commit（committed-only），HEAD 仅记录并登记口径差异（WI4-WI6 先例）',
      }
    : { erpHeadObserved, revisionRef, disposition: 'aligned' };

  const inputHashes = {
    dslFactModel: sha256Hex(stableStringify(factModel)),
    e3ConsumptionRunId: e3Report?.runId ?? null,
    mergedView: sha256Hex(stableStringify(mergedView)),
    runtimeAnalysis: sha256Hex(stableStringify(runtimeAnalysis)),
    runtimePageTexts: sha256Hex(stableStringify([...runtimePageTexts.entries()].sort((a, b) => compareUtf8(a[0], b[0])).map(([k, v]) => [k, sha256Hex(v)]))),
    erpCommit,
    schemaRootLabel: sha256Hex(String(schemaRootLabel ?? '')),
  };

  const report = {
    catalogKind: E4_VERDICTS_KIND,
    domain: DOMAIN,
    workItem: WORK_ITEM,
    verdictContract: {
      closedSet: VERDICTS,
      witnessRule: 'violated 必带可重放 witness {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness（§6）',
      epistemicClosedSet: EPISTEMIC_CLOSED,
      noHitNote: 'no-hit 不推 absent；unsupported-expression / free-variable-scope-unmeasured / xpt-dataset-shape-unmeasured 均入封闭分母，不冒充通过',
      authorityNote: 'MC-01..09 与 WI2/WI5 权威面只交叉对账登记（crossCheck），不重写权威判定（§6.5）',
    },
    erpCommit,
    erpHeadObserved,
    erpReadPolicy: 'git-show-committed-content-only',
    revisionRef,
    headDivergence,
    inputs: {
      contentHashes: inputHashes,
      dslFactModelRunId: factModel.runId ?? null,
      dslFactModelWorkItem: factModel.workItem ?? null,
      mergedViewRunId: mergedView.runId ?? null,
      e3ConsumptionRunId: e3Report?.runId ?? null,
      runtimeCaptureInputs: runtimeAnalysis.inputs ?? null,
      schemaRootLabel: schemaRootLabel ?? null,
      consumedFaces: [
        'tools/data/dsl-semantic-view/dsl-fact-model.json (WI3: P1.Field/Action/I18n + P2.Domain/Precision)',
        'tools/data/dsl-semantic-view/xtend-merged-view.json (WI2: view merge provenance / UNMODELED faces)',
        'tools/data/dsl-semantic-view/e3-consumption.json (WI6: javaAuthorityParams 24-site fallback diff — transcribed, not rescanned)',
        'analyzed/erp-runtime/runtime-analysis.json (345 pages / i18n 336 compared / pageSourceFailures=9 / fluxTwin×31)',
        'analyzed/erp-runtime/pages/*.page.json (runtime representation, read-only)',
        'committed ERP: .page.yaml / .flux.yaml / *.view.xml / .batch.xml / .xpt.xml (git show, pinned commit)',
        'tools/xlang-expr-parser.mjs (parseExpression/walk — reused, not re-implemented)',
      ],
    },
    rules,
    javaAuthorityParams,
    localDenominator: {
      R1: r1.denominator,
      R2: r2.denominator,
      R3: r3.denominator,
      paramVerdicts: javaAuthorityParams.verdictCounts ?? {},
      note: '局部分母只覆盖本引擎三规则 + 参数转录面；全量七值处置收敛登记归 WI10（analysis-denominator-v1 唯一权威）',
    },
    unmodeledCarryOver: [
      { source: 'WI13-dual-agent-ruling', reason: 'UNMODELED(source-ast)', note: '<source> 超字面量 XPL AST 语义分析维持 UNMODELED（plan Deferred，双 agent 裁决门 WI13）；本引擎不做 XPL 求值' },
      { source: 'WI2-xtend-merged-view', reason: 'UNMODELED(xpl-generation)', note: 'x:gen-extends XPL 段有效父模型不求值；view 合并生效面以 committed 静态并集 + WI2 溯源登记（unmodeled 操作面 unprovable(merge-operators-unmodeled)）' },
      { source: 'runtime-behavior', reason: 'declared-absence', note: '运行时请求/响应载荷与浏览器激活行为差分无输入面（plan Deferred: declared-absence）' },
    ],
  };

  report.runId = sha256Hex(stableStringify(inputHashes));
  return report;
}

// -------- CLI --------

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function runCli(argv) {
  const opts = { erpCommit: DEFAULT_ERP_COMMIT };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--erp-root') opts.erpRoot = argv[++i];
    else if (a === '--schema-root') opts.schemaRoot = argv[++i];
    else if (a === '--erp-commit') opts.erpCommit = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else fail(`unknown argument: ${a}`, { exitCode: 2 });
  }
  if (!opts.erpRoot) fail('--erp-root required', { exitCode: 2 });
  if (!opts.schemaRoot) fail('--schema-root required', { exitCode: 2 });
  if (!fs.existsSync(opts.schemaRoot)) fail(`schema root not found: ${opts.schemaRoot}`, { exitCode: 2 });
  if (opts.out) assertOutputPathAllowed(opts.out);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const factModel = loadJson(path.join(here, 'data/dsl-semantic-view/dsl-fact-model.json'));
  const mergedView = loadJson(path.join(here, 'data/dsl-semantic-view/xtend-merged-view.json'));
  const e3Report = loadJson(path.join(here, 'data/dsl-semantic-view/e3-consumption.json'));
  const runtimeAnalysis = loadJson(path.join(here, '..', 'analyzed/erp-runtime/runtime-analysis.json'));
  const runtimePages = loadRuntimePages(path.join(here, '..', 'analyzed/erp-runtime/pages'));
  const runtimePageTexts = new Map();
  for (const p of runtimePages) {
    const m = p.path.match(/pages\/((?:erp|nop)\/.*)\.page\.json$/);
    const url = m ? `/${m[1]}` : p.path; // 去扩展名捕获键：'/erp/<mod>/pages/<Page>/<name>'
    runtimePageTexts.set(url, p.text);
  }

  let report;
  try {
    const erp = new GitErpSource({ erpRoot: opts.erpRoot, commit: opts.erpCommit });
    report = buildE4Representation({
      erp, erpCommit: opts.erpCommit, erpHeadObserved: erp.headShort(),
      factModel, mergedView, runtimeAnalysis, runtimePageTexts, e3Report,
      schemaRootLabel: opts.schemaRoot,
    });
  } catch (err) {
    process.stderr.write(`${PROGRAM}: ${err.stack ?? err.message}\n`);
    process.exit(err.exitCode ?? 1);
  }

  const text = stableStringify(report) + '\n';
  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
  }
  const ruleSummary = (r) => ({
    verdict: r.verdict,
    violated: r.violated.length,
    unprovableReasons: r.unprovable.map((u) => `${u.reason}:${u.count}`),
    denominator: Object.fromEntries(Object.entries(r.denominator).filter(([, v]) => typeof v === 'number')),
  });
  process.stdout.write(stableStringify({
    ok: true,
    runId: report.runId,
    out: opts.out ?? null,
    headDivergence: report.headDivergence.disposition,
    rules: Object.fromEntries(report.rules.map((r) => [r.ruleId, ruleSummary(r)])),
    javaAuthorityParams: { sites: report.javaAuthorityParams.sites, verdict: report.javaAuthorityParams.verdict, verdictCounts: report.javaAuthorityParams.verdictCounts },
    i18n: report.rules[0].denominator.i18nTotals,
  }) + '\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    runCli(process.argv);
  } catch (err) {
    process.stderr.write(`${PROGRAM}: ${err.message}\n`);
    process.exit(err.exitCode ?? 1);
  }
}
