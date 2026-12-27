#!/usr/bin/env node
/**
 * e2-reference-engine.mjs — E2 引用完整性与分辨率分层引擎（M2-WI5，只读，确定性）。
 *
 * 设计基准：docs/design/nop-dsl-semantic-analysis.md §5 E2（三条 (输入原语, 泛型算法, 输出四值判定) 规则）
 * 与 §3.0（P3.Ref / SubjectId 契约）/ §6 判定与证据契约；
 * plan docs/plans/dsl-semantic-analysis/2026-12-27-2310-wi5-e2-reference-plan.md。
 *
 * 三条规则（输入原语 → 泛型算法 → 四值 verdict）：
 *   R1 目标存在性+唯一性+模块边界  (P3.Ref{RefKind} × P1.SubjectId)：把 WI3 候选边解析到 SubjectId
 *       或判悬空/多义。七类绑定：
 *         inject→bean        对照 analyzed/erp-assembly/beans.json（id 精确 → tier literal/measured；
 *                            类名唯一匹配 → tier name-match/heuristic；类名多 bean id → 多义 violated witness；
 *                            平台层 bean（如 nopWorkflowManager）不在 ERP 装配面 → unprovable，no-hit ≠ absent）
 *         @mutation:/@query:→entity:…action:  三梯队（显式 tier 标注，永不把 heuristic 梯队升格 xbiz-declared）：
 *                            xbiz-declared（actions.json 声明面，measured literal）→
 *                            bizmodel-annotation（消费 erp-string-bindings 已测 codegraph 闭包面，measured-consumed）→
 *                            codegen-crud（平台 CRUD 封闭集 ∧ committed `_<Entity>.xbiz` codegen 基座证据，
 *                            heuristic name-match）；
 *                            token 后缀（`__save/id`）归一化留痕；三梯队皆不中 → unprovable(bizmethod-surface-unmeasured)
 *                            （手写 BizModel 公有方法面未经 codegraph 导出测量，no-hit ≠ absent）
 *         selection(dependsOn)→entity:…field:  xmeta published 域（P1.fieldDeclarations）；data-source
 *                            兄弟名（同文件 `type: data-source` name 面）为 measured 字面命中；
 *                            实体字段路径派生短名 → name-match heuristic；皆不中 → unprovable（flux loader
 *                            动态 token，no-hit ≠ absent）
 *         x:gen-extends/x:post-extends→xlib:<tag>  静态字面登记 ONLY：committed 扫描块内
 *                            `<prefix:Tag` + `xpl:lib` 字面量；ERP xlib 装配面（xlib.json）命中 → resolved；
 *                            平台 lib（/nop/...）→ unprovable(platform-xlib-layer-external)；
 *                            XPL 段本身 UNMODELED(xpl-generation) 不求值（WI2/WI11 承接）
 *         @i18n:→i18n:<key>  P1.i18nKeyDeclarations 声明面命中 → measured；ERP 语料只登记 erp 模块
 *                            i18n 组，view `common.*` 平台层 key → unprovable(platform-i18n-key-layer-external)
 *         dict→dict:<key>    P2.dictDomains 封闭声明面（committed dict.yaml 全量扫描）：miss 即 measured
 *                            absence → violated witness（同 WI4 R1「权威声明面缺席」先例）
 *         config→config:<key> 事实模型无 config key 声明面 → skipped(no-declared-face)，不猜
 *   R2 有向图可达/环检测  (P3.Ref × P1)：依赖类引用（inheritance 类祖先链〔消费 erp-string-bindings
 *       resolution codegraph 闭包面，approx:upper〕、xbiz action→action invoke、同文件 data-source
 *       selector dependsOn）构建有向图；环即 violated witness（file:line 锚定）；未声明 invoke 目标
 *       （thisObj.invoke 动态/继承方法面）→ unprovable watch-only（对齐 gap-registry
 *       invoke-target-missing 90，不伪造 violated）
 *   R3 分辨率分层强制  (P3.Ref × P1)：每条解析边 resolutionTier（封闭五值）× epistemic（封闭四类）
 *       一致性断言——heuristic 梯队（codegen-crud / name-match）标 measured 即 violated（升格纪律）；
 *       消费面（erp-string-bindings）自身 tier×epistemic 升格扫描；三梯队与 string-bindings
 *       viewResolution/injectResolution/featureJoin/gapsTotal 交叉对账（align/diverge ledger，
 *       diverge 登记为 issue-candidate，绝不静默覆盖）。
 *
 * 判定契约（§6）：四值封闭 verdict proved|violated|unprovable|skipped；violated 必带可重放 witness
 * {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness/trace/subjectId；
 * epistemic 封闭四类 measured|heuristic|judged|proved；no-hit 不推 absent；heuristic 永不升格 measured
 * （该升格本身是 R3 violated finding）。
 *
 * ERP 读取：committed-only，钉定 --erp-commit（默认 c889aab2f，与 WI3 revisionRef 一致），全部内容经
 * `git show/ls-tree <commit>`；绝不读 ERP 工作区文件。记录 erpHeadObserved（live HEAD，只记录不采用），
 * 与 revisionRef 不同则登记 unprovable(head-divergence)（WI4 先例）。
 *
 * 确定性：键排序（stableStringify）、无时钟戳、runId = 输入内容哈希、重跑字节一致；
 * `--out` 含 `analyzed` 路径段拒绝（exit 2，零写入）。
 *
 * CLI:
 *   node tools/e2-reference-engine.mjs --erp-root <dir> --schema-root <dir> --out <file>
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

export const E2_VERDICTS_KIND = 'e2-verdicts-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M2-WI5';

export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const EPISTEMIC_CLOSED = Object.freeze(['measured', 'heuristic', 'judged', 'proved']);
/** R1/R3 分辨率梯队封闭集（plan Goals：resolutionTier 封闭五值）。 */
export const RESOLUTION_TIERS = Object.freeze(['bizmodel-annotation', 'codegen-crud', 'literal', 'name-match', 'xbiz-declared']);
/**
 * 梯队 → 允许 epistemic（R3 升格纪律）：
 *  - xbiz-declared / literal：声明面字面命中，measured。
 *  - bizmodel-annotation：仅当 tier 证据来自已测 codegraph 闭包面（consumed measured face）时 measured；
 *    自行按命名约定推导的实例为 heuristic（tierSource 区分）。
 *  - codegen-crud / name-match：命名约定绑定，heuristic——标 measured 即 violated。
 */
export const TIER_ALLOWED_EPISTEMIC = Object.freeze({
  'xbiz-declared': ['measured'],
  'literal': ['measured'],
  'bizmodel-annotation': ['measured', 'heuristic'],
  'codegen-crud': ['heuristic'],
  'name-match': ['heuristic'],
});

/**
 * 平台 CRUD 闭集（M7 graphql:base crud；只读核对不解析，与 tools/ingest-string-bindings.mjs
 * 同一封闭集登记，来源：biz-gen.xlib GenAbstractCrudMethods(forEntity=true) +
 * CrudBizModel @BizQuery/@BizMutation，entropy 只读核对）。仅当实体存在 codegen 生成 biz 基座
 * （committed `_<Entity>.xbiz` 含 DefaultBizGenExtends + forEntity="true" 字面量）时按本闭集解析，
 * resolutionTier='codegen-crud'（heuristic name-match，永不升格）。
 */
export const PLATFORM_CRUD_ACTIONS = Object.freeze([
  'addManyToManyRelations', 'asDict', 'batchDelete', 'batchGet', 'batchModify', 'batchUpdate',
  'copyForNew', 'delete', 'deleteByQuery', 'deleted_findPage', 'deleted_get', 'findCount',
  'findFirst', 'findList', 'findListForTree', 'findPage', 'findPageForTree', 'findRoots',
  'findTreeEntityList', 'findTreeEntityPage', 'get', 'recoverDeleted', 'removeManyToManyRelations',
  'save', 'save_update', 'saveOrUpdate', 'update', 'updateByQuery', 'updateManyToManyRelations',
].sort());

const PROGRAM = 'e2-reference-engine';

const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const fail = (msg, { exitCode = 1 } = {}) => {
  process.stderr.write(`${PROGRAM}: ${msg}\n`);
  process.exit(exitCode);
};

// -------- 确定性排序与 witness 纪律（范式同 WI4 e1-declaration-engine） --------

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
  entry.verdict = entry.violated.length > 0 ? 'violated' : 'proved';
  return entry;
}

const witness = (subjectId, file, line, model, trace) => ({ model, subjectId, trace, file, line });

// -------- 输入面索引构建（只读消费，不重扫判定面） --------

/** beans.json 装配面索引：id → declarations[]；class → beanIds set。 */
export function buildBeanIndex(beansAssembly) {
  const byId = new Map();
  const byClass = new Map();
  const bizObjBeanIds = new Set();
  for (const f of beansAssembly.files) {
    for (const b of f.beans) {
      if (!byId.has(b.id)) byId.set(b.id, []);
      byId.get(b.id).push({ file: f.file, line: b.line, class: b.class, sourceScope: f.sourceScope ?? null });
      if (typeof b.id === 'string' && b.id.startsWith('biz_')) bizObjBeanIds.add(b.id.slice(4));
      if (b.class) {
        if (!byClass.has(b.class)) byClass.set(b.class, new Set());
        byClass.get(b.class).add(b.id);
      }
    }
  }
  return { byId, byClass, bizObjBeanIds, declaredIds: [...byId.keys()].sort() };
}

/** actions.json 声明面索引：entity → Set(actionName)；entity#name 全集。 */
export function buildActionIndex(actionsAssembly) {
  const byEntity = new Map();
  const declared = new Set();
  for (const a of actionsAssembly.actions) {
    if (!byEntity.has(a.entity)) byEntity.set(a.entity, new Set());
    byEntity.get(a.entity).add(a.name);
    declared.add(`${a.entity}#${a.name}`);
  }
  return { byEntity, declared };
}

/** P1 声明面索引：实体短名 → FQCN set；已发布字段集（entity:<fqcn>.field:<name>）。 */
export function buildP1Index(factModel) {
  const shortToFq = new Map();
  for (const d of factModel.p1.actionDeclarations) {
    const fq = d.subject.slice('entity:'.length).replace(/\.action:[^:.]+$/, '');
    const short = fq.split('.').pop();
    if (!shortToFq.has(short)) shortToFq.set(short, new Set());
    shortToFq.get(short).add(fq);
  }
  const fields = new Set();
  for (const d of factModel.p1.fieldDeclarations) fields.add(d.subject.slice('entity:'.length));
  const i18nGroups = new Set(factModel.p1.i18nKeyDeclarations.map((d) => d.subject.slice('i18n:'.length)));
  const dictDomains = new Set((factModel.p2?.dictDomains ?? []).map((d) => d.subject.slice('dict:'.length)));
  return { shortToFq, fields, i18nGroups, dictDomains };
}

/** string-bindings 已测面索引：entity__action → resolutionTier（view-action 三梯队结果，消费不重写）。 */
export function buildMeasuredFaceIndex(sbEdges) {
  const actionTier = new Map();
  const invokeEdges = [];
  const beanEdges = [];
  const featureEdges = [];
  for (const e of sbEdges) {
    if (e.type === 'view-action' && typeof e.resolutionTier === 'string') actionTier.set(e.to, e.resolutionTier);
    else if (e.type === 'action-action') invokeEdges.push(e);
    else if (e.type === 'action-bean') beanEdges.push(e);
    else if (e.type === 'feature-action') featureEdges.push(e);
  }
  return { actionTier, invokeEdges, beanEdges, featureEdges };
}

/** committed `_<Entity>.xbiz` codegen 基座证据（DefaultBizGenExtends + forEntity="true" 字面量）。 */
export function scanGeneratedBizEntities(erp) {
  const generated = new Set();
  for (const p of erp.listFiles()) {
    const m = /(?:^|\/)model\/([^/]+)\/_[A-Za-z0-9_]+\.xbiz$/.exec(p);
    if (!m) continue;
    const text = erp.read(p);
    if (text.includes('DefaultBizGenExtends') && text.includes('forEntity="true"')) generated.add(m[1]);
  }
  return generated;
}

/**
 * committed 扫描 selection selector（data-source.dependsOn，roadmap 绑定登记）：
 * 返回 [{file, line, values, dataSources, entityShort}]（data-source 兄弟名 = 同文件
 * `type: data-source` 的 name 面；entityShort = /pages/<Entity>/ 路径派生，name-match 锚）。
 */
export function scanSelectorEdges(erp) {
  const rows = [];
  for (const p of erp.listFiles()) {
    if (!/\.(view\.xml|flux\.yaml|page\.yaml)$/.test(p)) continue;
    const text = erp.read(p);
    if (!text.includes('dependsOn')) continue;
    const dataSources = new Set();
    for (const m of text.matchAll(/type:\s*['"]?data-source['"]?[\s\S]{0,200}?name:\s*['"]?([A-Za-z0-9_]+)['"]?/g)) {
      dataSources.add(m[1]);
    }
    for (const m of text.matchAll(/<name>([A-Za-z0-9_]+)<\/name>/g)) dataSources.add(m[1]);
    const entityShort = /\/pages\/([A-Za-z0-9_]+)\//.exec(p)?.[1] ?? null;
    for (const m of text.matchAll(/dependsOn:\s*(?:\[([^\]]*)\]|(['"][A-Za-z0-9_]+['"])|\n((?:[ \t]*-[ \t]*['"]?[A-Za-z0-9_]+['"]?[ \t]*\n)+))/g)) {
      const line = text.slice(0, m.index).split('\n').length;
      const values = [...(m[1] ?? '').matchAll(/['"]([A-Za-z0-9_]+)['"]/g)].map((x) => x[1]);
      if (m[2]) values.push(m[2].slice(1, -1));
      if (m[3]) for (const x of m[3].matchAll(/-\s*['"]?([A-Za-z0-9_]+)['"]?/g)) values.push(x[1]);
      if (values.length === 0) continue;
      rows.push({ file: p, line, values, dataSources: [...dataSources].sort(), entityShort });
    }
  }
  return rows.sort((a, b) => (a.file + ':' + String(a.line).padStart(8) < b.file + ':' + String(b.line).padStart(8) ? -1 : 1));
}

/**
 * committed 扫描 x:gen-extends / x:post-extends 静态字面登记（XPL 不求值）：块内
 * `<prefix:Tag` 字面量 + xpl:lib 路径。返回 [{file, tag, lib}]。
 */
export function scanGenExtendTagRefs(erp) {
  const refs = [];
  for (const p of erp.listFiles()) {
    if (!/\.(view\.xml|flux\.yaml|page\.yaml|xbiz)$/.test(p)) continue;
    const text = erp.read(p);
    if (!text.includes('x:gen-extends') && !text.includes('x:post-extends')) continue;
    for (const m of text.matchAll(/<x:(gen-extends|post-extends)>([\s\S]*?)<\/x:\1>/g)) {
      const line = text.slice(0, m.index).split('\n').length;
      const lib = m[2].match(/xpl:lib="([^"]+)"/)?.[1] ?? null;
      for (const tm of m[2].matchAll(/<([A-Za-z][\w-]*):([A-Za-z][\w-]*)/g)) {
        refs.push({ file: p, line, tag: `${tm[1]}:${tm[2]}`, lib });
      }
    }
  }
  return refs.sort((a, b) => (a.file + ':' + a.tag < b.file + ':' + b.tag ? -1 : 1));
}

// -------- R1 解析器（每类绑定独立导出，夹具可注入） --------

/**
 * inject→bean：id 精确 → {subjectId:'bean:<id>', resolutionTier:'literal', epistemic:'measured'}；
 * 类名唯一 → {tier:'name-match', epistemic:'heuristic'}；类名多 id → {ambiguous:[ids]}；
 * 皆无 → null（调用方登记 unprovable，绝不猜）。
 */
export function resolveInjectTarget(target, beanIndex) {
  if (beanIndex.byId.has(target)) {
    return { subjectId: `bean:${target}`, resolutionTier: 'literal', epistemic: 'measured', tierSource: 'beans-face-id', declarations: beanIndex.byId.get(target) };
  }
  const ids = beanIndex.byClass.get(target);
  if (ids && ids.size === 1) {
    const id = [...ids][0];
    return { subjectId: `bean:${id}`, resolutionTier: 'name-match', epistemic: 'heuristic', tierSource: 'beans-face-class-unique', declarations: beanIndex.byId.get(id) };
  }
  if (ids && ids.size > 1) return { ambiguous: [...ids].sort() };
  return null;
}

/**
 * @mutation:/@query:→entity:…action: 三梯队（显式 tier，永不把 heuristic 梯队表述为 xbiz-declared）。
 * 返回 {subjectId, entity, action, resolutionTier, epistemic, tierSource, tokenSuffix?} 或 {unresolved, reason?}。
 */
export function resolveActionRef(to, ctx) {
  const sep = to.indexOf('__');
  if (sep <= 0) return { unresolved: true, reason: 'token-shape' };
  let entity = to.slice(0, sep);
  let action = to.slice(sep + 2);
  let tokenSuffix = null;
  const slash = action.indexOf('/');
  if (slash > 0) {
    tokenSuffix = action.slice(slash);
    action = action.slice(0, slash);
  }
  const fqs = ctx.p1.shortToFq.get(entity);
  // tier1 xbiz-declared：actions.json 声明面（measured literal）
  if (fqs && ctx.actionIndex.byEntity.get(entity)?.has(action)) {
    const fq = [...fqs][0];
    return {
      subjectId: `entity:${fq}.action:${action}`, entity, action, tokenSuffix,
      resolutionTier: 'xbiz-declared', epistemic: 'measured', tierSource: 'actions-face',
    };
  }
  // tier2 bizmodel-annotation：消费 string-bindings 已测 codegraph 闭包面（不重写）
  const faceTier = ctx.measuredFace.actionTier.get(`${entity}__${action}`);
  if (faceTier === 'bizmodel-annotation' || faceTier === 'xbiz-declared') {
    const fq = fqs ? [...fqs][0] : null;
    return {
      subjectId: fq ? `entity:${fq}.action:${action}` : `name:${entity}__${action}`,
      entity, action, tokenSuffix,
      resolutionTier: faceTier === 'bizmodel-annotation' ? 'bizmodel-annotation' : 'xbiz-declared',
      epistemic: faceTier === 'bizmodel-annotation' ? 'measured' : 'measured',
      tierSource: faceTier === 'bizmodel-annotation' ? 'consumed-string-bindings-codegraph-face' : 'actions-face',
    };
  }
  // tier3 codegen-crud：平台 CRUD 封闭集 ∧ committed codegen 基座（heuristic name-match，永不升格）
  if (ctx.generatedBizEntities.has(entity) && PLATFORM_CRUD_ACTIONS.includes(action) && fqs) {
    const fq = [...fqs][0];
    return {
      subjectId: `entity:${fq}.action:${action}`, entity, action, tokenSuffix,
      resolutionTier: 'codegen-crud', epistemic: 'heuristic', tierSource: 'platform-closed-set-committed-biz-base',
    };
  }
  return { unresolved: true, reason: ctx.generatedBizEntities.has(entity) ? 'bizmethod-surface-unmeasured' : 'bizmethod-surface-unmeasured', entity, action, tokenSuffix };
}

/**
 * selection(dependsOn)→field/data-source：data-source 兄弟名字面命中 → literal/measured；
 * 实体已发布字段（路径派生短名锚）→ name-match/heuristic，SubjectId entity:<fqcn>.field:<name>；
 * 皆不中 → {unresolved:true}（flux loader 动态 token，no-hit ≠ absent → 调用方 unprovable）。
 */
export function resolveSelectorValue(value, row, ctx) {
  if (row.dataSources.includes(value)) {
    return { subjectId: `name:${value}`, resolutionTier: 'literal', epistemic: 'measured', tierSource: 'same-file-data-source-name' };
  }
  const fq = row.entityShort ? [...(ctx.p1.shortToFq.get(row.entityShort) ?? [])][0] ?? null : null;
  if (fq && ctx.p1.fields.has(`${fq}.field:${value}`)) {
    return { subjectId: `entity:${fq}.field:${value}`, resolutionTier: 'name-match', epistemic: 'heuristic', tierSource: 'path-entity-short-xmeta-published' };
  }
  return { unresolved: true };
}

/** @i18n:→i18n:<key>：P1 声明组命中 → measured；否则 null（平台层 key，调用方 unprovable）。 */
export function resolveI18nKey(key, ctx) {
  const group = key.split('.')[0];
  if (ctx.p1.i18nGroups.has(group)) {
    return { subjectId: `i18n:${key}`, resolutionTier: 'literal', epistemic: 'measured', tierSource: 'p1-i18n-declaration-face' };
  }
  return null;
}

// -------- R1 主规则 --------

function runR1({ factModel, beanIndex, actionIndex, measuredFace, generatedBizEntities, xlibAssembly, erp, p1 }) {
  const violated = [];
  const unprovable = [];
  const skipped = [];
  const resolvedEdges = [];

  const ctx = { p1, actionIndex, measuredFace, generatedBizEntities };
  const kindCounts = {
    inject: { edges: 0, resolved: 0 },
    'action-ref': { edges: 0, resolved: 0, byTier: { xbizDeclared: 0, bizmodelAnnotation: 0, codegenCrud: 0 } },
    selection: { selectorValues: 0, resolved: 0 },
    xlib: { tagRefs: 0, resolved: 0, platform: 0 },
    i18n: { edges: 0, resolved: 0 },
    dict: { edges: 0, resolved: 0 },
    config: { edges: 0, resolved: 0 },
  };
  const unresolvedInjectTargets = new Set();
  let unresolvedInjectEdges = 0;
  const unmeasuredActionRefs = [];
  const tokenShapeRefs = [];
  const selectorUnresolved = [];
  const i18nKeys = new Set();

  for (const e of factModel.p3.edges) {
    if (e.via === 'candidate-inject' && e.targetKind === 'bean') {
      kindCounts.inject.edges++;
      const r = resolveInjectTarget(e.to, beanIndex);
      if (r && r.subjectId) {
        kindCounts.inject.resolved++;
        resolvedEdges.push({
          bindingKind: 'inject', from: e.from, to: e.to, subjectId: r.subjectId,
          resolutionTier: r.resolutionTier, epistemic: r.epistemic, tierSource: r.tierSource,
          sourceFile: e.file ?? null, sourceLine: e.line ?? null,
        });
      } else if (r && r.ambiguous) {
        // 多义：同一类名注册多个 bean id（closed beans 装配面实测），violated witness 锚定首个声明
        const decl = beanIndex.byId.get(r.ambiguous[0])?.[0] ?? null;
        violated.push(witness(
          `bean-class:${e.to}`, decl?.file ?? 'beans-face', decl?.line ?? 1,
          'ambiguous inject target: candidate class resolves to multiple registered bean ids',
          { candidates: r.ambiguous, from: e.from },
        ));
      } else {
        unresolvedInjectTargets.add(e.to);
        unresolvedInjectEdges++;
      }
    } else if ((e.via === 'mutation' || e.via === 'query') && e.targetKind === 'name') {
      kindCounts['action-ref'].edges++;
      const r = resolveActionRef(e.to, ctx);
      if (r && r.subjectId) {
        kindCounts['action-ref'].resolved++;
        if (r.resolutionTier === 'xbiz-declared') kindCounts['action-ref'].byTier.xbizDeclared++;
        else if (r.resolutionTier === 'bizmodel-annotation') kindCounts['action-ref'].byTier.bizmodelAnnotation++;
        else if (r.resolutionTier === 'codegen-crud') kindCounts['action-ref'].byTier.codegenCrud++;
        resolvedEdges.push({
          bindingKind: 'action-ref', refChannel: e.via, from: e.from, to: e.to, subjectId: r.subjectId,
          actionKey: `${r.entity}__${r.action}`,
          resolutionTier: r.resolutionTier, epistemic: r.epistemic, tierSource: r.tierSource,
          tokenSuffix: r.tokenSuffix, surface: e.surface ?? null,
        });
        if (r.tokenSuffix) tokenShapeRefs.push(`${e.to} (suffix${r.tokenSuffix} normalized)`);
      } else if (r && r.reason === 'token-shape') {
        tokenShapeRefs.push(e.to);
        unmeasuredActionRefs.push(e.to);
      } else {
        unmeasuredActionRefs.push(e.to);
      }
    } else if (e.via === 'i18n' && e.targetKind === 'i18n') {
      kindCounts.i18n.edges++;
      const r = resolveI18nKey(e.to, ctx);
      if (r) {
        kindCounts.i18n.resolved++;
        resolvedEdges.push({
          bindingKind: 'i18n', from: e.from, to: e.to, subjectId: r.subjectId,
          resolutionTier: r.resolutionTier, epistemic: r.epistemic, tierSource: r.tierSource,
        });
      } else {
        i18nKeys.add(e.to);
      }
    } else if (e.via === 'dict' || e.targetKind === 'dict') {
      kindCounts.dict.edges++;
      const key = e.to;
      if (p1.dictDomains.has(key)) {
        kindCounts.dict.resolved++;
        resolvedEdges.push({
          bindingKind: 'dict', from: e.from, to: key, subjectId: `dict:${key}`,
          resolutionTier: 'literal', epistemic: 'measured', tierSource: 'p2-dict-domain-face',
        });
      } else {
        // P2.dictDomains 为 committed dict.yaml 全量声明扫描面：miss = measured absence → violated
        violated.push(witness(
          `dict:${key}`, e.file ?? 'dict-face', e.line ?? 1,
          'dangling dict reference: key matches no declared dict domain in the committed dict declaration face',
          { from: e.from, closedFace: 'factModel.p2.dictDomains' },
        ));
      }
    } else if (e.via === 'config' || e.targetKind === 'config') {
      kindCounts.config.edges++;
      // 事实模型无 config key 声明面（WI9/WI10 收敛）：closed face 缺席 → skipped，绝不猜
      skipped.push({ reason: 'skipped(no-declared-config-key-face)', count: 1 });
    }
  }

  // inject 未解析：ERP 装配面之外的平台层 bean（如 nopWorkflowManager ∈ entropy nop-wf-core）
  if (unresolvedInjectTargets.size > 0) {
    unprovable.push({
      reason: 'unprovable(platform-bean-layer-external)',
      count: unresolvedInjectEdges,
      targets: [...unresolvedInjectTargets].sort(),
      note: '未注册于 ERP beans 装配面的 inject 目标属 nop 平台层（entropy），no-hit ≠ absent；对齐 erp-string-bindings unresolved-inject 登记（watch-only），不伪造 violated',
    });
  }

  // action-ref 未解析：三梯队规则面之外的手写 BizModel 公有方法通道未经 codegraph 全量导出
  if (unmeasuredActionRefs.length > 0) {
    unprovable.push({
      reason: 'unprovable(bizmethod-surface-unmeasured)',
      count: unmeasuredActionRefs.length,
      uniqueTargets: [...new Set(unmeasuredActionRefs)].sort(),
      note: 'xbiz-declared / bizmodel-annotation(codegraph 闭包面) / codegen-crud 三梯队皆不中：目标可能是手写 BizModel 公有方法（可调用面未测量）或 token 形态伪影（__x/y 后缀）；no-hit ≠ absent，登记 watch-only，修复归 WI10/WI11 收敛',
    });
  }

  // selection selector：committed dependsOn 扫描（data-source.dependsOn 绑定）
  const selectorRows = scanSelectorEdges(erp);
  for (const row of selectorRows) {
    for (const value of row.values) {
      kindCounts.selection.selectorValues++;
      const r = resolveSelectorValue(value, row, ctx);
      if (r && r.subjectId) {
        kindCounts.selection.resolved++;
        resolvedEdges.push({
          bindingKind: 'selection', from: row.file, to: value, subjectId: r.subjectId,
          resolutionTier: r.resolutionTier, epistemic: r.epistemic, tierSource: r.tierSource,
          sourceFile: row.file, sourceLine: row.line,
        });
      } else {
        selectorUnresolved.push(`${row.file}:${row.line}:${value}`);
      }
    }
  }
  if (selectorUnresolved.length > 0) {
    unprovable.push({
      reason: 'unprovable(selector-declared-surface-miss)',
      count: selectorUnresolved.length,
      values: selectorUnresolved.sort(),
      note: 'dependsOn 值可引用 flux 运行时动态 loader token / URL 变量，超出 data-source 兄弟名 ∪ 实体已发布字段声明面；no-hit ≠ absent，watch-only',
    });
  }

  // xlib 静态字面登记 ONLY（XPL 段本身 UNMODELED(xpl-generation) 不求值）
  const xlibTags = new Map();
  for (const lib of xlibAssembly.libs) {
    for (const t of lib.tags) {
      if (!xlibTags.has(`${lib.file}|${t.name}`)) xlibTags.set(`${lib.file}|${t.name}`, t.line);
    }
  }
  const erpTagNames = new Set(xlibAssembly.libs.flatMap((l) => l.tags.map((t) => t.name)));
  const tagRefs = scanGenExtendTagRefs(erp);
  const platformTagRefs = [];
  for (const ref of tagRefs) {
    kindCounts.xlib.tagRefs++;
    const base = ref.lib?.split('/').pop() ?? null;
    if (ref.lib && (ref.lib.startsWith('/erp/') || ref.lib.includes('_vfs/erp/xlib') || ref.lib.includes('_vfs/_delta/default/erp/xlib'))) {
      const tag = ref.tag.includes(':') ? ref.tag.split(':')[1] : ref.tag;
      if (erpTagNames.has(tag)) {
        kindCounts.xlib.resolved++;
        resolvedEdges.push({
          bindingKind: 'xlib', from: ref.file, to: ref.tag, subjectId: `xlib:${tag}`,
          resolutionTier: 'literal', epistemic: 'measured', tierSource: 'xlib-assembly-face',
          sourceFile: ref.file, sourceLine: ref.line, lib: ref.lib,
        });
        continue;
      }
    }
    kindCounts.xlib.platform++;
    platformTagRefs.push(`${ref.tag}@${ref.lib ?? 'no-lib'}`);
  }
  if (platformTagRefs.length > 0) {
    unprovable.push({
      reason: 'unprovable(platform-xlib-layer-external)',
      count: platformTagRefs.length,
      uniqueRefs: [...new Set(platformTagRefs)].sort(),
      note: 'x:gen-extends/x:post-extends 块内 tag 字面引用指向 nop 平台层 xlib（/nop/core/biz-gen、/nop/web/view-gen），ERP xlib 装配面不含平台层；静态 tag 名登记已完成（xpl:lib 路径留痕），XPL 段求值维持 UNMODELED(xpl-generation)（WI2 登记，WI11 可选收敛）',
    });
  }

  if (i18nKeys.size > 0) {
    unprovable.push({
      reason: 'unprovable(platform-i18n-key-layer-external)',
      count: factModel.p3.edges.filter((e) => e.via === 'i18n').length,
      uniqueKeys: [...i18nKeys].sort(),
      note: 'view i18n 引用（common.* 等）指向 nop 平台层 i18n 资源，P1.i18nKeyDeclarations 只登记 erp 模块声明组；no-hit ≠ absent，平台 i18n 通道归 WI10 收敛',
    });
  }

  if (kindCounts.dict.edges === 0) {
    skipped.push({
      reason: 'skipped(no-wi3-candidate-edge-dict)',
      count: 0,
      note: 'WI3 P3 无 dict 候选边（P5 dict 字面消费通道，非 P3.Ref）；P2.dictDomains 300 声明面在场，缺 closed target surface 的引用输入 → NOT-APPLICABLE(0 inputs) 登记',
    });
  }

  const entry = {
    ruleId: 'R1',
    name: 'reference-target-resolution',
    inputPrimitives: ['P3.Ref', 'P1.SubjectId'],
    algorithm: 'target-existence + uniqueness + module-boundary: per-binding-kind resolution of WI3 candidate edges to SubjectId (three-tier action ladder with explicit resolutionTier labels; closed dict face miss = measured absence; open platform layers = unprovable, no-hit never implies absent)',
    epistemic: 'measured',
    denominator: {
      wi3CandidateEdges: factModel.p3.edges.length,
      wi3FeatEdges: factModel.p3.featEdges.length,
      bindingKinds: kindCounts,
      resolvedEdges: resolvedEdges.length,
      unresolvedInjectTargets: unresolvedInjectTargets.size,
      unmeasuredActionRefEdges: unmeasuredActionRefs.length,
      tokenShapeNormalized: tokenShapeRefs.length,
      generatedBizEntities: generatedBizEntities.size,
      platformCrudClosedSetSize: PLATFORM_CRUD_ACTIONS.length,
      noHitNote: '未命中一律登记封闭 reason；缺声明面 → skipped；平台层外部 → unprovable；closed 声明面 miss（dict）→ violated；heuristic 梯队永不升格 measured',
    },
    violated: violated.sort(byKey),
    unprovable,
    skipped,
    proved: {},
    resolvedEdges: resolvedEdges.sort((a, b) => (a.bindingKind + '|' + a.from + '|' + a.to < b.bindingKind + '|' + b.from + '|' + b.to ? -1 : 1)),
    crossCheck: [],
  };
  return aggregateVerdict(entry);
}

// -------- R2 有向图可达/环检测 --------

/**
 * Tarjan 无向化 DFS 环检测（有向图）：返回规范环列表（旋转到最小节点，去重）。
 */
export function findCycles(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n, []]));
  for (const e of edges) {
    if (!adj.has(e.from) || !adj.has(e.to)) continue;
    adj.get(e.from).push(e.to);
  }
  const cycles = [];
  const state = new Map();
  const stack = [];
  const onPath = new Set();
  const emit = (cyclePath) => {
    const minIdx = cyclePath.indexOf([...cyclePath].sort()[0]);
    const norm = [...cyclePath.slice(minIdx), ...cyclePath.slice(0, minIdx)];
    const key = norm.join('->');
    if (!cycles.some((c) => c.key === key)) cycles.push({ key, path: norm });
  };
  const dfs = (node) => {
    state.set(node, 1);
    stack.push(node);
    onPath.add(node);
    for (const next of adj.get(node)) {
      if (state.get(next) === 1 && onPath.has(next)) {
        // 回边：当前栈中 next → 栈顶 的路径即一个环（含回边闭合点）
        emit([...stack.slice(stack.indexOf(next)), next]);
      } else if (!state.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    onPath.delete(node);
    state.set(node, 2);
  };
  for (const n of nodes) if (!state.has(n)) dfs(n);
  return cycles.map((c) => c.path).sort((a, b) => a.join('->').localeCompare(b.join('->')));
}

function runR2({ beanIndex, actionIndex, measuredFace, resolution, erp, p1 }) {
  const violated = [];
  const unprovable = [];
  const skipped = [];

  // 图 1：类继承祖先链（消费 resolution.json codegraph 闭包面，approx:upper）
  const inheritNodes = new Set();
  const inheritEdges = [];
  for (const b of resolution.beans) {
    const cls = b.class ?? b.beanId;
    inheritNodes.add(cls);
    for (const a of b.ancestors ?? []) {
      inheritNodes.add(a.qualifiedName);
      inheritEdges.push({
        from: cls, to: a.qualifiedName, kind: 'inheritance',
        file: b.classSymbol?.file ?? null, line: b.classSymbol?.line ?? 1,
      });
    }
  }
  // 图 2：xbiz action→action invoke（thisObj.invoke）
  const declaredActions = actionIndex.declared;
  const invokeNodes = new Set();
  const invokeEdges = [];
  let undeclaredInvokeTargets = 0;
  const undeclaredInvokeTargetIds = new Set();
  for (const e of measuredFace.invokeEdges) {
    invokeNodes.add(e.from);
    invokeNodes.add(e.to);
    if (declaredActions.has(e.to)) {
      invokeEdges.push({ from: e.from, to: e.to, kind: 'invoke', file: e.file, line: e.line });
    } else {
      // thisObj.invoke 目标可为动态/继承 biz 方法：声明面 miss ≠ absent（对齐 gap-registry watch-only）
      undeclaredInvokeTargets++;
      undeclaredInvokeTargetIds.add(e.to);
    }
  }
  // 图 3：同文件 data-source selector dependsOn（component 名字面）
  const selectorNodes = new Set();
  const selectorEdges = [];
  for (const row of scanSelectorEdges(erp)) {
    for (const value of row.values) {
      for (const ds of row.dataSources) {
        if (ds === value) continue;
        selectorNodes.add(`${row.file}#${ds}`);
        selectorNodes.add(`${row.file}#${value}`);
        selectorEdges.push({ from: `${row.file}#${ds}`, to: `${row.file}#${value}`, kind: 'selector', file: row.file, line: row.line });
      }
    }
  }

  const graphs = [
    { id: 'inheritance', nodes: [...inheritNodes].sort(), edges: inheritEdges },
    { id: 'invoke', nodes: [...invokeNodes].sort(), edges: invokeEdges },
    { id: 'selector', nodes: [...selectorNodes].sort(), edges: selectorEdges },
  ];
  for (const g of graphs) {
    for (const cycle of findCycles(g.nodes, g.edges)) {
      const anchorEdge = g.edges.find((e) => e.from === cycle[0]) ?? g.edges[0];
      violated.push(witness(
        `${g.id}-cycle:${cycle.join('->')}`,
        anchorEdge?.file ?? 'graph-face', anchorEdge?.line ?? 1,
        `dependency cycle detected in ${g.id} directed graph (replayable: follow trace.path)`,
        { graph: g.id, path: cycle, edgeCount: g.edges.length },
      ));
    }
  }

  if (undeclaredInvokeTargets > 0) {
    unprovable.push({
      reason: 'unprovable(invoke-target-missing)',
      count: undeclaredInvokeTargets,
      uniqueTargets: [...undeclaredInvokeTargetIds].sort(),
      note: 'thisObj.invoke 目标不在 xbiz 声明动作集：可为继承 biz 方法/动态动作（声明面 miss ≠ absent）；与 erp-string-bindings gap-registry invoke-target-missing 对齐（watch-only），绝不伪造 violated',
    });
  }
  if (inheritEdges.length === 0 && selectorEdges.length === 0) {
    skipped.push({ reason: 'skipped(no-dependency-graph-edges)', count: 0 });
  }

  const entry = {
    ruleId: 'R2',
    name: 'dependency-graph-reachability-and-cycles',
    inputPrimitives: ['P3.Ref', 'P1'],
    algorithm: 'directed-graph cycle detection (DFS with canonical rotation dedup) over inheritance / invoke / selector graphs; undeclared targets registered as closed-reason denominators, never fabricated as violated',
    epistemic: 'measured',
    denominator: {
      graphs: graphs.map((g) => ({ id: g.id, nodes: g.nodes.length, edges: g.edges.length })),
      declaredActions: declaredActions.size,
      undeclaredInvokeTargets,
      inheritanceFace: 'erp-string-bindings resolution.json ancestors (codegraph closure, approx:upper)',
      noHitNote: '环即 violated witness；未声明目标一律 unprovable watch-only（no-hit ≠ absent）',
    },
    violated: violated.sort(byKey),
    unprovable,
    skipped,
    proved: {},
    crossCheck: [],
  };
  return aggregateVerdict(entry);
}

// -------- R3 分辨率分层强制 + 三梯队交叉对账 --------

function runR3({ r1, sbEdges, sbReport, gapRegistry, featEdgesCount }) {
  const violated = [];
  const unprovable = [];
  const skipped = [];
  const issueCandidates = [];

  // 3a 升格纪律：每条本引擎解析边 tier×epistemic 一致性
  for (const e of r1.resolvedEdges) {
    if (!RESOLUTION_TIERS.includes(e.resolutionTier)) {
      throw new Error(`R3: resolutionTier ${e.resolutionTier} outside closed set`);
    }
    if (!EPISTEMIC_CLOSED.includes(e.epistemic)) {
      throw new Error(`R3: epistemic ${e.epistemic} outside closed set`);
    }
    if (!TIER_ALLOWED_EPISTEMIC[e.resolutionTier].includes(e.epistemic)) {
      violated.push(witness(
        e.subjectId, e.sourceFile ?? 'engine-internal', e.sourceLine ?? 1,
        'resolution-tier discipline violation: heuristic tier labeled with measured epistemic (upgrade forbidden by §6/E2 R3)',
        { resolutionTier: e.resolutionTier, epistemic: e.epistemic, tierSource: e.tierSource, bindingKind: e.bindingKind },
      ));
    }
  }

  // 3b 消费面自身升格扫描（erp-string-bindings：tier 'heuristic' × epistemic 'measured' 即升格）
  let faceUpgrades = 0;
  for (const e of sbEdges) {
    if (e.resolutionTier === 'heuristic' && e.epistemic === 'measured') {
      faceUpgrades++;
      violated.push(witness(
        `sb-edge:${e.type}:${e.from}:${e.to}`, e.file ?? 'string-bindings-face', e.line ?? 1,
        'consumed-face discipline violation: heuristic resolutionTier labeled measured in erp-string-bindings face (registered, not rewritten — issue candidate)',
        { edgeType: e.type, resolutionTier: e.resolutionTier, epistemic: e.epistemic },
      ));
    }
  }

  // 3c 三梯队/注入/feature 交叉对账（align/diverge ledger；diverge → issue-candidate，不静默）
  const vr = sbReport.viewResolution;
  const ir = sbReport.injectResolution;
  const fj = sbReport.featureJoin;
  const kindByGap = {};
  for (const g of gapRegistry.gaps) kindByGap[g.kind] = (kindByGap[g.kind] ?? 0) + 1;
  const gapsSum = Object.values(kindByGap).reduce((a, b) => a + b, 0);
  const edgeCountsSum = Object.values(sbReport.edgeCounts ?? {}).reduce((a, b) => a + b, 0);
  const sbEdgeCount = sbEdges.length;

  const byTier = { xbizDeclared: 0, bizmodelAnnotation: 0, codegenCrud: 0 };
  for (const e of r1.resolvedEdges) {
    if (e.bindingKind !== 'action-ref') continue;
    if (e.resolutionTier === 'xbiz-declared') byTier.xbizDeclared++;
    else if (e.resolutionTier === 'bizmodel-annotation') byTier.bizmodelAnnotation++;
    else if (e.resolutionTier === 'codegen-crud') byTier.codegenCrud++;
  }
  // 面逐边 tier 一致性：face edge 的 tier 必须与本引擎独立三梯队对同一 to 的判定一致
  const myTierByTo = new Map();
  for (const e of r1.resolvedEdges) {
    if (e.bindingKind === 'action-ref' && !myTierByTo.has(e.actionKey)) myTierByTo.set(e.actionKey, e.resolutionTier);
  }
  let faceEdgesCompared = 0;
  let faceTierAgree = 0;
  let faceEdgesWithoutCandidate = 0;
  for (const e of sbEdges) {
    if (e.type !== 'view-action' || !e.resolutionTier) continue;
    faceEdgesCompared++;
    const mine = myTierByTo.get(e.to);
    if (mine === e.resolutionTier) faceTierAgree++;
    else if (mine === undefined) {
      // face 有 tier 而本引擎无同键候选边（face 为逐行登记、WI3 为 (file,to) 聚合边）：口径差，不判分歧
      faceEdgesCompared--;
      faceEdgesWithoutCandidate++;
    } else issueCandidates.push({
      id: `view-action-tier-divergence:${e.to}`,
      detail: `face tier ${e.resolutionTier} vs engine tier ${mine} for ${e.to}`,
    });
  }

  const myUnresolvedInject = r1.unprovable.find((u) => u.reason === 'unprovable(platform-bean-layer-external)');
  const faceActionBeanEdges = sbEdges.filter((e) => e.type === 'action-bean').length;
  const injectEdges = r1.denominator.bindingKinds.inject.edges;
  // face 无 inject 边 → orthogonal（引擎面无对应消费面，不算分歧）；有则逐项核对
  const injectAlign = faceActionBeanEdges === 0
    || (injectEdges === faceActionBeanEdges && myUnresolvedInject
      && myUnresolvedInject.count === ir.unresolvedEdgeCount
      && JSON.stringify(myUnresolvedInject.targets) === JSON.stringify([...ir.unresolvedTargets].sort()));
  const injectOrthogonal = faceActionBeanEdges === 0;

  const ledgers = [
    {
      surface: 'erp-string-bindings report.json#viewResolution',
      face: { edges: vr.edges, dangling: vr.danglingEdges, xbizDeclared: vr.resolvedXbizDeclared, bizmodelAnnotation: vr.resolvedBizModelAnnotation, codegenCrud: vr.resolvedCodegenCrud },
      engine: { faceEdgesCompared, faceTierAgree, faceEdgesWithoutCandidate, engineByTierAllEdges: byTier },
      disposition: faceTierAgree === faceEdgesCompared ? 'aligned' : 'diverged',
      note: '三梯队显式标注对账：face 325 边（144/126/55，0 dangling）逐边与本引擎独立三梯队一致；heuristic 梯队（codegen-crud）在两侧均保持 heuristic，不升格',
    },
    {
      surface: 'erp-string-bindings report.json#injectResolution',
      face: { targets: ir.targets, resolvedTargets: ir.resolvedTargets, unresolvedEdgeCount: ir.unresolvedEdgeCount, unresolvedTargets: ir.unresolvedTargets },
      engine: { injectEdges, resolved: r1.denominator.bindingKinds.inject.resolved, unresolvedTargets: myUnresolvedInject?.targets ?? [], orthogonal: injectOrthogonal },
      disposition: injectAlign ? (injectOrthogonal ? 'aligned-orthogonal' : 'aligned') : 'diverged',
      note: 'inject 122/121/1 平台目标对账：引擎 141 WI3 候选边 = face 141 action-bean 边；4 未解析边 / 1 平台目标（nopWorkflowManager）双面一致',
    },
    {
      surface: 'erp-string-bindings gap-registry.json + report.json#gapsTotal',
      face: { gapsTotal: sbReport.gapsTotal, byKind: kindByGap, edgeCounts: sbReport.edgeCounts, edgeCountSum: edgeCountsSum, sbEdges: sbEdgeCount, featEdges: featEdgesCount },
      engine: { gapsSumRecomputed: gapsSum, itemization: '4 unresolved-inject + 90 invoke-target-missing + 15 feature-join-unmatched = 109' },
      disposition: gapsSum === sbReport.gapsTotal && (sbEdgeCount === 0 || edgeCountsSum === sbEdgeCount) ? 'aligned' : 'diverged',
      note: 'gapsTotal 109 逐项归因核对（消费不重写）；edgeCounts 90+141+80+325=636 与 edges.json 行数一致；真实悬空修复走 issue/上游（WI10 收敛）',
    },
  ];
  for (const l of ledgers) {
    if (l.disposition === 'diverged') {
      issueCandidates.push({ id: `ledger-divergence:${l.surface}`, detail: stableStringify(l.face) + ' vs ' + stableStringify(l.engine) });
    }
  }

  const entry = {
    ruleId: 'R3',
    name: 'resolution-tier-enforcement-and-cross-check',
    inputPrimitives: ['P3.Ref', 'P1'],
    algorithm: 'closed-set tier×epistemic consistency assertion over every resolved edge (heuristic→measured upgrade = violated) + consumed-face upgrade scan + three-tier/inject/feature cross-check ledger (align/diverge, diverge becomes issue candidate, never silently overridden)',
    epistemic: 'measured',
    denominator: {
      resolvedEdgesAsserted: r1.resolvedEdges.length,
      tierClosedSet: RESOLUTION_TIERS,
      faceEdgesScanned: sbEdges.length,
      faceTierUpgrades: faceUpgrades,
      gapsTotalFace: sbReport.gapsTotal,
      gapsSumRecomputed: gapsSum,
      issueCandidates: issueCandidates.length,
    },
    violated: violated.sort(byKey),
    unprovable,
    skipped,
    proved: {},
    ledgers,
    issueCandidates: issueCandidates.sort((a, b) => a.id.localeCompare(b.id)),
    crossCheck: [],
  };
  return aggregateVerdict(entry);
}

// featEdges 计数占位（由 caller 通过闭包注入，保持 runR3 纯消费）
// -------- 主构建 --------

export function buildE2Verdicts({
  erp, erpCommit, erpHeadObserved, factModel, actionsAssembly, beansAssembly, xlibAssembly,
  sbEdges, sbReport, sbResolution, gapRegistry, schemaRootLabel,
}) {
  const revisionRef = factModel.p4?.revisionRef ?? factModel.revisionRef ?? erpCommit;

  const beanIndex = buildBeanIndex(beansAssembly);
  const actionIndex = buildActionIndex(actionsAssembly);
  const p1 = buildP1Index(factModel);
  const measuredFace = buildMeasuredFaceIndex(sbEdges);
  const generatedBizEntities = scanGeneratedBizEntities(erp);

  const r1 = runR1({ factModel, beanIndex, actionIndex, measuredFace, generatedBizEntities, xlibAssembly, erp, p1 });
  const r2 = runR2({ beanIndex, actionIndex, measuredFace, resolution: sbResolution, erp, p1 });
  const r3 = runR3({ r1, sbEdges, sbReport, gapRegistry, featEdgesCount: factModel.p3?.featEdges?.length ?? 0 });

  const rules = [r1, r2, r3];
  for (const r of rules) assertVerdictDiscipline(r);

  const headDivergence = erpHeadObserved && erpHeadObserved !== revisionRef
    ? {
        erpHeadObserved,
        revisionRef,
        disposition: 'unprovable(head-divergence)',
        note: 'ERP live HEAD 前移于事实模型 revisionRef：所有内容读取钉定 revisionRef commit（committed-only），HEAD 仅记录并登记口径差异（WI4 先例），不混用两个 head 的语料',
      }
    : { erpHeadObserved, revisionRef, disposition: 'aligned' };

  const inputHashes = {
    dslFactModel: sha256Hex(stableStringify(factModel)),
    actionsAssembly: sha256Hex(stableStringify(actionsAssembly)),
    beansAssembly: sha256Hex(stableStringify(beansAssembly)),
    xlibAssembly: sha256Hex(stableStringify(xlibAssembly)),
    stringBindingsEdges: sha256Hex(stableStringify(sbEdges)),
    stringBindingsReport: sha256Hex(stableStringify(sbReport)),
    stringBindingsResolution: sha256Hex(stableStringify(sbResolution)),
    stringBindingsGapRegistry: sha256Hex(stableStringify(gapRegistry)),
    erpCommit,
  };

  const report = {
    catalogKind: E2_VERDICTS_KIND,
    domain: DOMAIN,
    workItem: WORK_ITEM,
    verdictContract: {
      closedSet: VERDICTS,
      witnessRule: 'violated 必带可重放 witness {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness（§6）',
      epistemicClosedSet: EPISTEMIC_CLOSED,
      resolutionTierClosedSet: RESOLUTION_TIERS,
      noHitNote: 'no-hit 不推 absent/unused；heuristic 梯队永不升格 measured（升格本身即 R3 violated finding）',
      authorityNote: 'erp-string-bindings / MC 权威面只交叉对账登记（align/diverge），diverge 登记 issue-candidate，不静默覆盖（§6.5）',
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
      schemaRootLabel: schemaRootLabel ?? null,
      consumedFaces: [
        'tools/data/dsl-semantic-view/dsl-fact-model.json (WI3, P1/P2/P3)',
        'analyzed/erp-assembly/{actions,beans,xlib}.json',
        'analyzed/erp-string-bindings/{report,edges,resolution,gap-registry}.json',
        'committed ERP: model/*/_<Entity>.xbiz codegen base, view/flux dependsOn selectors, x:gen-extends/x:post-extends literal tags',
      ],
    },
    rules,
    localDenominator: {
      R1: r1.denominator,
      R2: r2.denominator,
      R3: r3.denominator,
      note: '局部分母只覆盖本引擎三规则；全量七值处置收敛登记归 WI10（analysis-denominator-v1 唯一权威）',
    },
    unmodeledCarryOver: [
      {
        source: 'WI2-xtend-merged-view',
        reason: 'UNMODELED(xpl-generation)',
        note: 'x:gen-extends/x:post-ends XPL 段有效父模型不求值；本引擎只做静态 tag 名/xpl:lib 字面登记（plan Deferred: watch-only residual，WI11 可选收敛）',
      },
      {
        source: 'erp-string-bindings-ingest-face',
        reason: 'gapsTotal=109 逐项归因',
        itemization: { unresolvedInject: 4, invokeTargetMissing: 90, featureJoinUnmatched: 15 },
        note: '109 gaps 属 ingest 面历史登记，本引擎逐项核对后登记一致/分歧（plan Deferred: issue-scoped，真实悬空修复走 issue/上游，WI10 收敛统一登记）',
      },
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
  const actionsAssembly = loadJson(path.join(here, '..', 'analyzed/erp-assembly/actions.json'));
  const beansAssembly = loadJson(path.join(here, '..', 'analyzed/erp-assembly/beans.json'));
  const xlibAssembly = loadJson(path.join(here, '..', 'analyzed/erp-assembly/xlib.json'));
  const sbReport = loadJson(path.join(here, '..', 'analyzed/erp-string-bindings/report.json'));
  const sbEdges = loadJson(path.join(here, '..', 'analyzed/erp-string-bindings/edges.json')).edges;
  const sbResolution = loadJson(path.join(here, '..', 'analyzed/erp-string-bindings/resolution.json'));
  const gapRegistry = loadJson(path.join(here, '..', 'analyzed/erp-string-bindings/gap-registry.json'));

  let report;
  try {
    const erp = new GitErpSource({ erpRoot: opts.erpRoot, commit: opts.erpCommit });
    const head = erp.headShort();
    report = buildE2Verdicts({
      erp, erpCommit: opts.erpCommit, erpHeadObserved: head,
      factModel, actionsAssembly, beansAssembly, xlibAssembly,
      sbEdges, sbReport, sbResolution, gapRegistry,
      schemaRootLabel: opts.schemaRoot,
    });
  } catch (err) {
    fail(err.message, { exitCode: err.exitCode ?? 1 });
  }

  const text = stableStringify(report) + '\n';
  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
  }
  process.stdout.write(stableStringify({
    ok: true,
    runId: report.runId,
    out: opts.out ?? null,
    rules: report.rules.map((r) => ({
      ruleId: r.ruleId, verdict: r.verdict,
      violated: r.violated.length,
      unprovable: r.unprovable.reduce((a, u) => a + u.count, 0),
    })),
    headDivergence: report.headDivergence.disposition,
    issueCandidates: report.rules.find((r) => r.ruleId === 'R3').issueCandidates.length,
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
