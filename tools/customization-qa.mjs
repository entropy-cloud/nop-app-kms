#!/usr/bin/env node
// customization-qa.mjs — 定制问答确定性取证助手（C4-WI11；M2-WI12 升级）。
//
// 权威：.agents/skills/nop-customization-qa/SKILL.md、references/report-template.md；
// 基准与 replay 语义：docs/architecture/analysis-benchmark.md。
// 只读：除 --self-test 的临时目录外不写仓库；不调用 LLM。
//
// 用法：
//   node tools/customization-qa.mjs --requirement "<text>" [--min-score <n>] [--json]
//   node tools/customization-qa.mjs --classify "<text>" [--json]
//   node tools/customization-qa.mjs --four-requirements [--json]
//   node tools/customization-qa.mjs --classify-benchmark <file.json> [--json]
//   node tools/customization-qa.mjs --benchmark <file.json> --question Qn [--json]
//   node tools/customization-qa.mjs --benchmark <file.json> --drill [--json]
//   node tools/customization-qa.mjs --self-test [--json]
//   内部 seam：--surfaces '{"<code>":["<path>",...]}'（仅供测试，不属于公共契约）
// 退出码：0 成功；1 有未满足断言/证据缺失；2 用法/IO 错误。

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runReplay } from './benchmark-verify.mjs';
import { validateBenchmark } from './benchmark-check.mjs';

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

// 证据面路径表（钉死）。--surfaces 提供时整表替换（内部 seam）。
export const SURFACE_PATHS = Object.freeze({
  K: ['analyzed/erp-customization-registry/registry.json'],
  C: [
    'analyzed/erp-config/config-keys.json',
    'analyzed/erp-config/dictionaries.json',
    'analyzed/erp-config/voucher-templates.json',
  ],
  S: [
    'analyzed/erp-assembly/beans.json',
    'analyzed/erp-assembly/xlib.json',
    'analyzed/erp-assembly/tasks.json',
    'analyzed/erp-assembly/actions.json',
    'analyzed/erp-assembly/indexes.json',
  ],
  M: ['analyzed/erp-model/indexes.json', 'analyzed/erp-model/consistency-report.json'],
  O: ['analyzed/erp-orm/indexes.json', 'analyzed/erp-orm/check-reports/state-machine-proofs.json'],
  F: ['analyzed/erp-orm/check-reports/state-machine-proofs.json'],
  X: ['analyzed/erp-model/consistency-report.json'],
});

// WI12 新增只读权威面：实体解析与第 4 节影响面接线。
export const RESOLUTION_PATHS = Object.freeze({
  model: 'analyzed/erp-model/indexes.json',
  orm: 'analyzed/erp-orm/indexes.json',
  actions: 'analyzed/erp-assembly/actions.json',
  config: 'analyzed/erp-config/config-keys.json',
  assemblyIndexes: 'analyzed/erp-assembly/indexes.json',
});

export const IMPACT_PATHS = Object.freeze({
  recallBenchmark: 'docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json',
  derivedFamily: 'tools/data/derived-family-report.json',
  shadowEntities: 'tools/data/shadow-entities-report.json',
  layoutOverride: 'tools/data/layout-override-report.json',
});

// §2.7 四组中文需求（审计原句，钉死用于 --four-requirements 自验收）。
export const FOUR_REQUIREMENTS = Object.freeze([
  {
    id: 'R1',
    text: '销售订单增加信用额度检查等级字段',
    entityPrefix: 'ErpSalOrder',
    modulePrefix: 'erp-sal',
  },
  {
    id: 'R2',
    text: '采购订单增加一个重新打开的状态迁移',
    entityPrefix: 'ErpPurOrder',
    modulePrefix: 'erp-pur',
  },
  {
    id: 'R3',
    text: '资产折旧凭证的科目取值规则改为按资产类别配置',
    entityPrefix: 'ErpAst',
    modulePrefix: 'erp-ast',
    prefixMatch: true,
  },
  {
    id: 'R4',
    text: '销售订单审批规则增加金额上限校验',
    entityPrefix: 'ErpSalOrder',
    modulePrefix: 'erp-sal',
  },
]);

// 中文领域词 → 真实实体短名前缀 + 真实 config 模块前缀（均需在 analyzed/ 中可证实）。
export const DOMAIN_LEXICON = Object.freeze([
  { word: '销售订单', entityPrefix: 'ErpSalOrder', modulePrefix: 'erp-sal', domain: 'sal' },
  { word: '销售合同', entityPrefix: 'ErpSalContract', modulePrefix: 'erp-sal', domain: 'sal' },
  { word: '销售发票', entityPrefix: 'ErpSalInvoice', modulePrefix: 'erp-sal', domain: 'sal' },
  { word: '销售发货', entityPrefix: 'ErpSalDelivery', modulePrefix: 'erp-sal', domain: 'sal' },
  { word: '采购订单', entityPrefix: 'ErpPurOrder', modulePrefix: 'erp-pur', domain: 'pur' },
  { word: '采购发票', entityPrefix: 'ErpPurInvoice', modulePrefix: 'erp-pur', domain: 'pur' },
  { word: '采购收货', entityPrefix: 'ErpPurReceive', modulePrefix: 'erp-pur', domain: 'pur' },
  { word: '采购退货', entityPrefix: 'ErpPurReturn', modulePrefix: 'erp-pur', domain: 'pur' },
  { word: '资产折旧', entityPrefix: 'ErpAstDepreciationSchedule', modulePrefix: 'erp-ast', domain: 'ast' },
  { word: '资产类别', entityPrefix: 'ErpAstAssetCategory', modulePrefix: 'erp-ast', domain: 'ast' },
  { word: '资产卡片', entityPrefix: 'ErpAstAsset', modulePrefix: 'erp-ast', domain: 'ast' },
  { word: '固定资产', entityPrefix: 'ErpAstAsset', modulePrefix: 'erp-ast', domain: 'ast' },
  { word: '凭证模板', entityPrefix: 'ErpFinVoucherTemplate', modulePrefix: 'erp-fin', domain: 'finance' },
  { word: '凭证', entityPrefix: 'ErpFinVoucher', modulePrefix: 'erp-fin', domain: 'finance' },
  { word: '科目', entityPrefix: 'ErpFinGlMappingRule', modulePrefix: 'erp-fin', domain: 'finance' },
  { word: '信用额度', entityPrefix: 'ErpSalOrder', modulePrefix: 'erp-sal', domain: 'sal' },
  { word: '信用检查', entityPrefix: 'ErpSalOrder', modulePrefix: 'erp-sal', domain: 'sal' },
  { word: '库存', entityPrefix: 'ErpInv', modulePrefix: 'erp-inv', domain: 'inventory' },
  { word: '负库存', entityPrefix: 'ErpInv', modulePrefix: 'erp-inv', domain: 'inventory' },
  { word: '生产订单', entityPrefix: 'ErpMfg', modulePrefix: 'erp-mfg', domain: 'manufacturing' },
  { word: '主数据', entityPrefix: 'ErpMd', modulePrefix: 'erp-md', domain: 'master-data' },
  // 「客户要求…」是需求叙述语气而非 CRM 实体指向，故不把裸「客户」登记为实体别名。
]);

// 动作词 → 真实 actions.json#actions[].name（必须存在于实际动作面才被采纳）。
export const ACTION_LEXICON = Object.freeze([
  { word: '审批', action: 'approve' },
  { word: '批准', action: 'approve' },
  { word: '驳回', action: 'reject' },
  { word: '拒绝', action: 'reject' },
  { word: '撤回审批', action: 'withdrawApproval' },
  { word: '反审批', action: 'reverseApprove' },
  { word: '提交审批', action: 'submitForApproval' },
  { word: '取消', action: 'cancel' },
  { word: '提交', action: 'submit' },
  { word: '重新打开', action: 'reopen' },
  { word: '重开', action: 'reopen' },
]);

// 五类 change-pattern-v1 的中文语义信号（epistemic: heuristic，仅启发式候选）。
export const CLASSIFICATION_SIGNALS = Object.freeze({
  'add-persisted-field': ['字段', '新增列', '加列', '持久化', '入库', '扩展字段', '信用额度检查等级'],
  'add-state-transition-policy': ['状态迁移', '重新打开', '状态流转', '审批规则', '金额上限', '守卫', '终态', '转态'],
  'add-action-processor': ['新增动作', '新动作', '端点', '接口', 'processor', '按钮', '操作'],
  'override-delta-bean': ['delta', '覆写', '覆盖', '差量', '保留层', '状态机覆写'],
  'add-config-key-switch': ['开关', '配置项', '配置键', '参数', '按配置', '阈值', '取值规则'],
});

export const PATTERN_IDS = Object.freeze(Object.keys(CLASSIFICATION_SIGNALS));

/**
 * --classify：需求文本 → 五类 change-pattern-v1 候选（E-13 a）。
 * 仅输出 heuristic 预测与理由；绝不自评 measured 准确率。
 */
export function classifyRequirement(text, { surfaces = SURFACE_PATHS } = {}) {
  const s = String(text ?? '');
  const lower = s.toLowerCase();
  const resolution = resolveRequirement(s, { surfaces });
  const candidates = PATTERN_IDS.map((id) => {
    const hits = CLASSIFICATION_SIGNALS[id].filter((sig) =>
      /^[a-z0-9-]+$/.test(sig) ? lower.includes(sig) : s.includes(sig));
    return { id, score: hits.length, hits };
  });
  const best = candidates.slice().sort((a, b) => b.score - a.score || compareIds(a.id, b.id))[0];
  const chosen = best && best.score > 0 ? best : null;
  const reason = chosen
    ? `heuristic signals: ${chosen.hits.join('|')}; entity=${resolution.entities.join(',') || 'unresolved'}`
    : 'no pattern signal in requirement text';
  return {
    requirement: s,
    pattern: chosen ? chosen.id : 'unresolved',
    epistemic: 'heuristic',
    score: chosen ? chosen.score : 0,
    reason,
    entityResolution: resolution.status,
    entities: resolution.entities,
    candidates: candidates.map(({ id, score, hits }) => ({ id, score, hits })),
  };
}

/** 渲染 --classify 文本输出（钉死格式）。 */
export function renderClassification(result) {
  return [
    `pattern=${result.pattern} epistemic=${result.epistemic} score=${result.score} reason=${result.reason}`,
    `entity-resolution=${result.entityResolution}`,
  ].join('\n');
}

/** --four-requirements：审计 §2.7 四需求自验收（C/S 面非空且与实体一致）。 */
export function fourRequirements({ surfaces = SURFACE_PATHS } = {}) {
  return FOUR_REQUIREMENTS.map((r) => {
    const result = matchRequirement(r.text, { surfaces });
    const c = result.surfaces.C;
    const s = result.surfaces.S;
    const cConsistent = c.length > 0 && c.every((x) => x.key.startsWith(`${r.modulePrefix}.`));
    const sConsistent = s.length > 0 && s.every((x) => x.bean.includes(r.entityPrefix));
    const entityConsistent = result.resolution.status === 'resolved' && result.resolution.entities.some(
      (e) => r.prefixMatch ? e.startsWith(r.entityPrefix) : e === r.entityPrefix,
    );
    const ok = c.length > 0 && s.length > 0 && cConsistent && sConsistent && entityConsistent;
    return {
      id: r.id,
      text: r.text,
      ok,
      entity: result.resolution.entities,
      configPrefix: result.resolution.configPrefixes,
      C: c.map((x) => x.key),
      S: s.map((x) => x.bean),
      reasons: [
        ...(c.length === 0 ? ['C-empty'] : []),
        ...(s.length === 0 ? ['S-empty'] : []),
        ...(!cConsistent ? ['C-entity-mismatch'] : []),
        ...(!sConsistent ? ['S-entity-mismatch'] : []),
        ...(!entityConsistent ? ['entity-mismatch'] : []),
      ],
    };
  });
}

/** --classify-benchmark：机械回放预测 vs 标签，只输出 agreement，不写 measured。 */
export function classifyBenchmark(data, { surfaces = SURFACE_PATHS } = {}) {
  const questions = Array.isArray(data?.items) ? data.items : (Array.isArray(data?.questions) ? data.questions : []);
  const rows = questions.map((q) => {
    const predicted = classifyRequirement(q.requirement ?? q.question ?? '', { surfaces }).pattern;
    const labeled = q.label;
    return {
      id: q.id,
      predicted,
      labeled,
      humanScore: q.humanScore ?? 'pending',
      agreement: predicted === labeled,
    };
  });
  return {
    schemaVersion: 'change-pattern-classification-replay-v1',
    epistemic: 'agreement (mechanical replay only; AI classification accuracy unmeasured until human scoring)',
    total: rows.length,
    predicted: rows.filter((r) => r.predicted !== 'unresolved').length,
    labeled: rows.filter((r) => Boolean(r.labeled)).length,
    agreement: rows.filter((r) => r.agreement).length,
    humanScorePending: rows.filter((r) => r.humanScore === 'pending').length,
    rows,
  };
}

export const SECTION_DEFS = Object.freeze([
  { title: '1. 定制面归类', todo: '这条需求落在哪个定制面？registry 推荐手段与备选是什么？' },
  { title: '2. 定制点定位', todo: '定制点的声明/装配/工件入口在哪里（config key、bean、BizModel、delta 文件）？' },
  { title: '3. 定制步骤', todo: '按推荐手段执行时先改哪层、要补哪些工件、引用哪份 guide 章节？' },
  { title: '4. 影响面', todo: '升级后该定制是否保留、哪层会被刷新、impact level 与依据是什么？' },
  { title: '5. 完备性证明引用', todo: '相关完备性证明能引用哪份报告、覆盖多少、失败多少、结论边界是什么？' },
]);

export const SECTION_TITLES = Object.freeze(SECTION_DEFS.map((s) => s.title));

export const STOPWORDS = Object.freeze(new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'is', 'are']));

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const isCjk = (ch) => CJK_RE.test(ch);

/**
 * 钉死的 tokenizer：小写 ASCII 字母数字串；CJK 连续段长度 1 保留单字，否则切相邻 bigram；
 * 英文停用词过滤，CJK bigram 不过滤。返回出现顺序（含重复）。
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const s = String(text ?? '');
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/[A-Za-z0-9]/.test(ch)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9]/.test(s[j])) j++;
      const tok = s.slice(i, j).toLowerCase();
      if (!STOPWORDS.has(tok)) tokens.push(tok);
      i = j;
    } else if (isCjk(ch)) {
      let j = i;
      while (j < s.length && isCjk(s[j])) j++;
      const run = s.slice(i, j);
      if (run.length === 1) tokens.push(run);
      else for (let k = 0; k + 1 < run.length; k++) tokens.push(run.slice(k, k + 2));
      i = j;
    } else {
      i++;
    }
  }
  return tokens;
}

/** 去重并保持首次出现顺序。 */
export function distinctTokens(text) {
  return [...new Set(tokenize(text))];
}

/** @param {string} p */
export function pathExists(p) {
  return existsSync(resolve(REPO_ROOT, p));
}

/** 声明路径中缺失的部分（去重、保持顺序）。 */
export function missingPaths(surfaces) {
  const seen = new Set();
  const out = [];
  for (const paths of Object.values(surfaces)) {
    for (const p of paths) {
      if (!seen.has(p) && !pathExists(p)) {
        seen.add(p);
        out.push(p);
      }
    }
  }
  return out;
}

function readJson(p) {
  const abs = resolve(REPO_ROOT, p);
  if (!existsSync(abs)) return { path: p, exists: false, data: null };
  try {
    return { path: p, exists: true, data: JSON.parse(readFileSync(abs, 'utf8')) };
  } catch (e) {
    const err = new Error(`无法解析 ${p}: ${e.message}`);
    err.code = 'IO';
    throw err;
  }
}

function readJsonArray(surfaces, code, pick) {
  const out = [];
  for (const p of surfaces[code] ?? []) {
    const r = readJson(p);
    if (!r.exists) continue;
    for (const item of pick(r.data) ?? []) out.push(item);
  }
  return out;
}

function compareIds(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function scoreFields(fields, tokens) {
  const hay = fields.filter((f) => typeof f === 'string').map((f) => f.toLowerCase());
  let score = 0;
  for (const t of tokens) if (hay.some((h) => h.includes(t))) score++;
  return score;
}

function rank(candidates, tokens, minScore, limit = 5) {
  const byId = new Map();
  for (const c of candidates) {
    const score = scoreFields(c.fields, tokens);
    if (score < minScore) continue;
    const prev = byId.get(c.id);
    if (!prev || score > prev.score) byId.set(c.id, { ...c, score });
  }
  return [...byId.values()]
    .sort((a, b) => b.score - a.score || compareIds(a.id, b.id))
    .slice(0, limit);
}

/** 从 surfaces 读取 JSON（--surfaces 自定义 seam 不回退到真实 analyzed/ 路径）。 */
function loadTruth(surfaces, key, fallbackPath, predicate = (d) => Boolean(d) && typeof d === 'object', allowFallback = true) {
  const ownsKey = Array.isArray(surfaces[key]) && surfaces[key].length;
  const paths = ownsKey ? surfaces[key] : (allowFallback ? [fallbackPath] : []);
  for (const p of paths) {
    const r = readJson(p);
    if (r.exists && predicate(r.data)) return r.data;
  }
  return null;
}

/**
 * 实体/动作/领域解析层（E-13 b）。
 * 所有候选必须落在真实 analyzed/ 权威面（bizObjToEntity / entityToModule /
 * actions.json / config-keys.json）；解析不到输出 unresolved + 追问，不编造实体。
 */
export function resolveRequirement(text, { surfaces = SURFACE_PATHS } = {}) {
  const s = String(text ?? '');
  const lower = s.toLowerCase();
  const custom = surfaces !== SURFACE_PATHS;
  const model = loadTruth(surfaces, 'M', RESOLUTION_PATHS.model, (d) => d && d.bizObjToEntity, !custom);
  const orm = loadTruth(surfaces, 'O', RESOLUTION_PATHS.orm, (d) => d && d.entityToModule, !custom);
  const assembly = loadTruth(surfaces, 'S', RESOLUTION_PATHS.actions, (d) => d && Array.isArray(d.actions), !custom);
  const config = loadTruth(surfaces, 'C', RESOLUTION_PATHS.config, (d) => d && Array.isArray(d.keys), !custom);

  const bizObjToEntity = model?.bizObjToEntity ?? {};
  const modelModule = model?.entityToModule ?? {};
  const ormModule = orm?.entityToModule ?? {};
  const actionRows = Array.isArray(assembly?.actions) ? assembly.actions : [];
  const configKeys = Array.isArray(config?.keys) ? config.keys : [];

  if (!model || !orm || !assembly || !config) {
    return {
      text: s,
      status: 'unresolved',
      prompt: '针对哪个实体？（实体权威面不可用，禁止猜测 C/S 面）',
      entities: [], entityFcns: [], modules: [], domains: [], configPrefixes: [],
      actions: [], actionEntities: [], hints: [],
      sources: [RESOLUTION_PATHS.model, RESOLUTION_PATHS.orm, RESOLUTION_PATHS.actions, RESOLUTION_PATHS.config],
    };
  }

  const entities = [];
  const entityFcns = [];
  const modules = new Set();
  const domains = new Set();
  const configPrefixes = new Set();
  const hints = [];

  const addEntity = (short, evidence) => {
    const fqcn = bizObjToEntity[short];
    if (!fqcn) return false;
    if (!entities.includes(short)) entities.push(short);
    if (!entityFcns.includes(fqcn)) entityFcns.push(fqcn);
    const mod = ormModule[fqcn] || modelModule[fqcn];
    if (mod) {
      modules.add(mod);
      if (/^[a-z-]+$/.test(mod)) configPrefixes.add(`erp-${mod}`);
    }
    const dom = fqcn.match(/^app\.erp\.([^.]+)\.dao\.entity\./)?.[1];
    if (dom) domains.add(dom);
    hints.push({ entity: short, fqcn, evidence });
    return true;
  };

  // 1. 显式实体短名：必须与 bizObjToEntity 真实键一致。
  for (const m of s.matchAll(/\b(Erp[A-Z][A-Za-z0-9]*)\b/g)) addEntity(m[1], 'explicit-entity-name');

  // 2. 中文领域词 → 实体短名前缀（只取真实存在的实体）。
  for (const entry of DOMAIN_LEXICON) {
    if (!s.includes(entry.word)) continue;
    if (entry.modulePrefix && configKeys.some((k) => String(k.key).startsWith(entry.modulePrefix))) {
      configPrefixes.add(entry.modulePrefix);
    }
    if (entry.domain) domains.add(entry.domain);
    // 优先精确短名（如 ErpSalOrder），否则取该前缀下的全部真实实体。
    if (bizObjToEntity[entry.entityPrefix]) addEntity(entry.entityPrefix, `domain-word:${entry.word}`);
    else {
      for (const short of Object.keys(bizObjToEntity).sort()) {
        if (short.startsWith(entry.entityPrefix)) addEntity(short, `domain-word:${entry.word}`);
      }
    }
  }

  // 3. 动作词：必须在 actions.json 的实际动作名集合中出现才采纳。
  const realActionNames = new Set(actionRows.map((a) => String(a.name ?? '').toLowerCase()));
  const actions = [];
  for (const entry of ACTION_LEXICON) {
    if (s.includes(entry.word) && realActionNames.has(entry.action)) {
      if (!actions.includes(entry.action)) actions.push(entry.action);
    }
  }
  for (const tok of distinctTokens(s)) {
    if (realActionNames.has(tok) && !actions.includes(tok)) actions.push(tok);
  }

  // 4. 由解析出的实体 ∩ actions.json 取动作所属实体（若需求未点名实体但点名动作，
  //    不据此编造实体；只有领域词或显式实体名才能确定实体）。
  const actionEntities = [...new Set(
    actionRows
      .filter((a) => entities.includes(a.entity) && actions.includes(String(a.name ?? '').toLowerCase()))
      .map((a) => a.entity),
  )].sort();

  // 5. config 前缀只有真实存在于 config-keys.json 才保留。
  const realPrefixes = new Set(configKeys.map((k) => String(k.key).split('.')[0]));
  for (const p of [...configPrefixes]) if (!realPrefixes.has(p)) configPrefixes.delete(p);

  // 模态前缀补充：中文里说「资产折旧凭证的科目」时 domain 词已覆盖 erp-ast/erp-fin。
  const resolved = entities.length > 0;
  return {
    text: s,
    status: resolved ? 'resolved' : 'unresolved',
    prompt: resolved ? null : '针对哪个实体？（未从权威面解析到实体，禁止猜测 C/S 面）',
    entities: entities.sort(),
    entityFcns: entityFcns.sort(),
    modules: [...modules].sort(),
    domains: [...domains].sort(),
    configPrefixes: [...configPrefixes].sort(),
    actions: actions.sort(),
    actionEntities,
    hints,
    sources: [RESOLUTION_PATHS.model, RESOLUTION_PATHS.orm, RESOLUTION_PATHS.actions, RESOLUTION_PATHS.config],
  };
}

/** 在解析出的实体/模块/动作上下文中给 C/S 候选打分（仅真实 id，不造词）。 */
function contextualCandidates(resolution, requirement, { surfaces = SURFACE_PATHS, minScore = 1 } = {}) {
  const tokens = distinctTokens(requirement);
  const entityShorts = resolution.entities;
  const prefixes = resolution.configPrefixes;
  const actions = resolution.actions;
  const cKeys = readJsonArray(surfaces, 'C', (d) => (Array.isArray(d?.keys) ? d.keys : []));
  const beanIds = readJsonArray(surfaces, 'S', (d) =>
    Array.isArray(d?.files) ? d.files.flatMap((f) => (Array.isArray(f?.beans) ? f.beans.map((b) => b.id) : [])) : [],
  );
  const actionRows = readJsonArray(surfaces, 'S', (d) => (Array.isArray(d?.actions) ? d.actions : []));

  const c = [];
  for (const k of cKeys) {
    const key = String(k.key ?? '');
    const mod = key.split('.')[0];
    let score = 0;
    if (prefixes.includes(mod)) score += 2;
    // 实体短名中的领域词与键名后缀相交（如 erp-sal.credit-check-level ∩ 信用检查等级）。
    const keyTail = key.slice(mod.length + 1);
    for (const t of tokens) if (t.length >= 2 && keyTail.includes(t)) score += 1;
    if (score >= Math.max(minScore, 2)) c.push({ id: key, score, via: prefixes.includes(mod) ? 'entity-module-prefix' : 'entity-token' });
  }
  c.sort((a, b) => b.score - a.score || compareIds(a.id, b.id));

  const s = [];
  const actionEntities = new Set(actionRows.filter((a) => entityShorts.includes(a.entity)).map((a) => a.entity));
  for (const id of beanIds) {
    let score = 0;
    for (const e of entityShorts) if (id.includes(e)) score += 3;
    for (const a of actions) if (id.toLowerCase().includes(a)) score += 1;
    if (score >= minScore) s.push({ id, score, via: 'entity-bean-id' });
  }
  for (const a of actionRows) {
    if (!actionEntities.has(a.entity) || !actions.includes(String(a.name ?? '').toLowerCase())) continue;
    const id = `${a.entity}.${a.name}`;
    const score = 3 + (entityShorts.includes(a.entity) ? 1 : 0);
    if (score >= minScore) s.push({ id, score, via: 'entity-action' });
  }
  s.sort((a, b) => b.score - a.score || compareIds(a.id, b.id));
  return { C: c.slice(0, 5), S: s.slice(0, 5) };
}

/**
 * --requirement 模式：K/C/S 三面各自过滤 minScore 后取前 N=5。
 * @param {string} requirement
 * @param {{surfaces?:Record<string,string[]>, minScore?:number}} [options]
 */
export function matchRequirement(requirement, { surfaces = SURFACE_PATHS, minScore = 1 } = {}) {
  const tokens = distinctTokens(requirement);
  const kCandidates = readJsonArray(surfaces, 'K', (d) => (Array.isArray(d?.entries) ? d.entries : [])).map((e) => ({
    id: e.id,
    means: e.recommendedPoint?.means ?? '',
    epistemic: e.epistemic ?? '',
    source: e.source?.file ?? 'absent',
    fields: [e.requirementCategory, e.recommendedPoint?.label, e.recommendedPoint?.detail, e.recommendedPoint?.means],
  }));
  const cCandidates = readJsonArray(surfaces, 'C', (d) => (Array.isArray(d?.keys) ? d.keys : [])).map((k) => ({
    id: k.key,
    fields: [k.key],
  }));
  const beanIds = readJsonArray(surfaces, 'S', (d) =>
    Array.isArray(d?.files) ? d.files.flatMap((f) => (Array.isArray(f?.beans) ? f.beans.map((b) => b.id) : [])) : [],
  );
  const actionEntities = readJsonArray(surfaces, 'S', (d) => (Array.isArray(d?.actions) ? d.actions : []))
    .filter((a) => typeof a?.entity === 'string' && a.entity)
    .map((a) => a.entity);
  const sCandidates = [...beanIds, ...actionEntities].map((id) => ({ id, fields: [id] }));
  const k = rank(kCandidates, tokens, minScore);
  const resolution = resolveRequirement(requirement, { surfaces });
  const contextual = resolution.status === 'resolved'
    ? contextualCandidates(resolution, requirement, { surfaces, minScore })
    : { C: [], S: [] };
  // 实体已解析时优先采纳实体一致的 C/S 命中；其余 ASCII 子串候选仅在实体一致时追加。
  const asciiC = rank(cCandidates, tokens, minScore).filter((x) =>
    resolution.configPrefixes.includes(String(x.id).split('.')[0]));
  const asciiS = rank(sCandidates, tokens, minScore).filter((x) =>
    resolution.entities.some((e) => String(x.id).includes(e)));
  const merge = (primary, fallback) => {
    const byId = new Map();
    for (const x of [...primary, ...fallback]) {
      const prev = byId.get(x.id);
      if (!prev || x.score > prev.score) byId.set(x.id, x);
    }
    return [...byId.values()].sort((a, b) => b.score - a.score || compareIds(a.id, b.id)).slice(0, 5);
  };
  const c = resolution.status === 'resolved' ? merge(contextual.C, asciiC) : rank(cCandidates, tokens, minScore);
  const s = resolution.status === 'resolved' ? merge(contextual.S, asciiS) : rank(sCandidates, tokens, minScore);
  return {
    requirement,
    tokens,
    resolution,
    surfaces: {
      K: k.map(({ id, means, epistemic, score, source }) => ({ id, means, epistemic, score, source })),
      C: c.map(({ id, score, via }) => (via ? { key: id, score, via } : { key: id, score })),
      S: s.map(({ id, score, via }) => (via ? { bean: id, score, via } : { bean: id, score })),
    },
    missing: missingPaths(surfaces),
  };
}

/** 渲染 --requirement 文本输出（钉死格式）。 */
export function renderRequirement(result) {
  const lines = [];
  const r = result.resolution;
  if (r) {
    lines.push(`entity-resolution=${r.status}`);
    if (r.status === 'resolved') {
      lines.push(`entity=${r.entities.join(',')} module=${r.modules.join(',')} config-prefix=${r.configPrefixes.join(',')}`);
      lines.push(`action=${r.actions.join(',') || 'none'}`);
    } else {
      lines.push(r.prompt);
    }
  }
  for (const k of result.surfaces.K) lines.push(`K ${k.id} means=${k.means} epistemic=${k.epistemic} score=${k.score} source=${k.source}`);
  for (const c of result.surfaces.C) lines.push(`C key=${c.key} score=${c.score}`);
  for (const s of result.surfaces.S) lines.push(`S bean=${s.bean} score=${s.score}`);
  if (!result.surfaces.K.length && !result.surfaces.C.length && !result.surfaces.S.length) lines.push('no-candidates');
  return lines.join('\n');
}

function evidenceForSection(question, surfaces, index) {
  const codes = Array.isArray(question.evidence) && question.evidence.length ? question.evidence : ['(none)'];
  const code = codes[index % codes.length];
  const paths = surfaces[code] ?? [];
  if (!paths.length) return [{ code, path: '(not declared)', exists: false }];
  return paths.map((path) => ({ code, path, exists: pathExists(path) }));
}

let cachedWi8Summary = null;

/** WI8 残差指针：只读回放一次 change-recall-benchmark，缓存于进程内。 */
function wi8ResidualSummary() {
  if (cachedWi8Summary) return cachedWi8Summary;
  const cmd = [
    join(REPO_ROOT, 'tools/change-recall-benchmark.mjs'),
    '--matrix', 'tools/data/change-recall-calibration.json',
    '--patterns', 'tools/data/change-patterns',
    '--predictor', 'tools/change-plan.mjs',
    '--erp', process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp',
    '--format', 'json',
  ];
  const r = spawnSync(process.execPath, cmd, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const stdout = typeof r?.stdout === 'string' ? r.stdout : '';
  let data = null;
  try { data = JSON.parse(stdout); } catch { data = null; }
  if (!data?.aggregate) {
    cachedWi8Summary = { state: 'absent', reason: 'WI8 change-recall-benchmark 未返回可解析聚合结果' };
    return cachedWi8Summary;
  }
  const byPattern = {};
  let totalResidual = 0;
  for (const [qid, agg] of Object.entries(data.aggregate)) {
    byPattern[qid] = agg.residual;
    totalResidual += agg.residual;
  }
  cachedWi8Summary = {
    state: 'present',
    totalResidual,
    byPattern,
    matrix: 'tools/data/change-recall-calibration.json',
    runner: 'tools/change-recall-benchmark.mjs',
    benchmark: 'docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json',
  };
  return cachedWi8Summary;
}

/** WI6 F 集合：以真实模式+实体调用 change-plan.mjs，逐项带 via/direction/epistemic。 */
function wi6FSet(pattern, entity) {
  if (!PATTERN_IDS.includes(pattern) || !entity) {
    return { state: 'absent', reason: `entity 或 pattern 未解析（pattern=${pattern}, entity=${entity || 'none'}），不编造 F 集合` };
  }
  const cmd = [
    join(REPO_ROOT, 'tools/change-plan.mjs'),
    '--pattern', pattern, '--entity', entity, '--format', 'json',
  ];
  const r = spawnSync(process.execPath, cmd, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const stdout = typeof r?.stdout === 'string' ? r.stdout : '';
  let data = null;
  try { data = JSON.parse(stdout); } catch { data = null; }
  if (!Array.isArray(data?.F) || data.F.length === 0) {
    return { state: 'absent', reason: `change-plan.mjs --pattern ${pattern} --entity ${entity} 无 F 输出`, pattern, entity };
  }
  const seen = new Set();
  const edges = [];
  for (const f of data.F) {
    const e = {
      via: f.via ?? '(none)',
      direction: f.direction ?? '(none)',
      epistemic: f.epistemic ?? '(none)',
      provenance: f.provenance ?? '(none)',
      status: f.status ?? '(none)',
    };
    const key = JSON.stringify(e);
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(e);
  }
  edges.sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  return { state: 'present', pattern, entity, count: data.F.length, edges, tool: 'tools/change-plan.mjs' };
}

/** 第 4 节影响面：WI6 F + WI8 残差 + S.beanToDependents，缺数据诚实 absent。 */
export function buildImpactSection(question, { surfaces = SURFACE_PATHS } = {}) {
  const resolution = resolveRequirement(question.question, { surfaces });
  const classification = classifyRequirement(question.question, { surfaces });
  const pattern = PATTERN_IDS.includes(classification.pattern)
    ? classification.pattern
    : (classification.candidates.find((c) => c.score > 0)?.id ?? 'unresolved');
  const explicitEntity = question.question.match(/\b(Erp[A-Z][A-Za-z0-9]*)\b/)?.[1] ?? null;
  const entity = explicitEntity && resolution.entities.includes(explicitEntity)
    ? explicitEntity
    : (resolution.entities.find((e) => e === explicitEntity) ?? resolution.entities[0] ?? null);
  const f = wi6FSet(pattern, entity);
  const wi8 = wi8ResidualSummary();
  const assemblyIndexes = loadTruth(surfaces, 'S', RESOLUTION_PATHS.assemblyIndexes, (d) => d && d.beanToDependents, surfaces === SURFACE_PATHS);
  const deps = assemblyIndexes?.beanToDependents ?? null;
  const depCount = deps ? Object.keys(deps).length : 0;
  const depEdges = deps ? Object.values(deps).reduce((n, xs) => n + (Array.isArray(xs) ? xs.length : 0), 0) : 0;
  const lines = [];
  lines.push(`- WI6 change-plan F: ${f.state === 'present'
    ? `pattern=${f.pattern} entity=${f.entity} F-count=${f.count} epistemic=heuristic`
    : `measured (state: absent, reason: ${f.reason})`}`);
  for (const e of (f.edges ?? [])) {
    lines.push(`  - via=${e.via} direction=${e.direction} epistemic=${e.epistemic} provenance=${e.provenance} status=${e.status}`);
  }
  lines.push(`- WI8 residual pointer: ${wi8.state === 'present'
    ? `measured (state: present, residual=${wi8.totalResidual}, runner=${wi8.runner}, matrix=${wi8.matrix}, benchmark=${wi8.benchmark}; dRecall 与 handEditRecall 分开计分，残差须人/AI 读代码)`
    : `measured (state: absent, reason: ${wi8.reason})`}`);
  lines.push(`- S.beanToDependents cross-check: ${deps
    ? `measured (state: present, keys=${depCount}, edges=${depEdges}, epistemic=measured; source=analyzed/erp-assembly/indexes.json#beanToDependents)`
    : 'measured (state: absent, reason: analyzed/erp-assembly/indexes.json#beanToDependents 不可用)'}`);
  lines.push('- Epistemic: heuristic (WI6 F/pattern 规则推断) + measured (WI8 残差计数与 S.beanToDependents 实测)');
  return { f, wi8, depCount, depEdges, text: lines.join('\n') };
}

/**
 * --question 模式：复用 runReplay 执行该题 replay，产出五节报告骨架与机械事实。
 * replay 非 0 或 expect token 缺失时仍输出报告，exit=1。
 * @param {object} question
 * @param {{cwd?:string, run?:Function, surfaces?:Record<string,string[]>}} [options]
 */
export function buildQuestionReport(question, { cwd = REPO_ROOT, run = runReplay, surfaces = SURFACE_PATHS } = {}) {
  const replay = run(question.replay, { cwd });
  const stdout = typeof replay.stdout === 'string' ? replay.stdout : '';
  const stderr = typeof replay.stderr === 'string' ? replay.stderr : '';
  const expect = question.expect.map((token) => ({ token, found: stdout.includes(token) }));
  const replayExit = replay.status;
  const ok = replayExit === 0 && expect.every((e) => e.found);
  const sections = SECTION_DEFS.map((def, i) => ({
    title: def.title,
    todo: def.todo,
    evidence: evidenceForSection(question, surfaces, i),
  }));
  const impact = buildImpactSection(question, { surfaces, cwd, run });
  const missing = missingPaths(surfaces);
  const lines = [];
  lines.push(`# 定制问答报告骨架 ${question.id}`, '');
  lines.push(`> ${question.question}`, '');
  for (const s of sections) {
    lines.push(`## ${s.title}`, '');
    for (const e of s.evidence) lines.push(`Evidence (${e.code}): ${e.path} ${e.exists ? 'exists' : 'missing'}`);
    if (s.title === '4. 影响面') {
      lines.push(impact.text, '');
    } else {
      lines.push(`TODO(AI): ${s.todo}`, '');
    }
  }
  lines.push('## Evidence', '');
  for (const e of expect) lines.push(`- ${e.token}: ${e.found ? 'found' : 'missing'}`);
  lines.push('', '## Tool output', '');
  lines.push(`exit: ${replayExit === null ? 'null (error/timeout)' : replayExit}`);
  lines.push('', '```text', stdout.replace(/\n$/, ''), '```');
  if (stderr) lines.push('', 'stderr:', '', '```text', stderr.replace(/\n$/, ''), '```');
  lines.push('', '## Epistemics', '');
  lines.push('- measured: tool output + declared index rows');
  lines.push('- heuristic: name-based candidates');
  for (const s of sections) {
    if (!s.evidence.some((e) => e.exists)) lines.push(`- measured (state: absent, reason: ${s.title} 无可用证据面)`);
  }
  return {
    id: question.id,
    question: question.question,
    ok,
    exit: ok ? 0 : 1,
    replayExit,
    expect,
    missing,
    sections,
    impact,
    report: lines.join('\n') + '\n',
  };
}

/**
 * --drill：对 benchmark 全部题目跑 --question 并逐题断言。
 * @param {object} benchmark
 * @param {{cwd?:string, run?:Function, surfaces?:Record<string,string[]>}} [options]
 */
export function runDrill(benchmark, { cwd = REPO_ROOT, run = runReplay, surfaces = SURFACE_PATHS } = {}) {
  const results = benchmark.questions.map((q) => {
    const r = buildQuestionReport(q, { cwd, run, surfaces });
    const reasons = [];
    if (r.replayExit !== 0) reasons.push(`replay-exit:${r.replayExit}`);
    for (const e of r.expect) if (!e.found) reasons.push(`missing:${e.token}`);
    if (r.sections.length !== SECTION_DEFS.length) reasons.push(`sections:${r.sections.length}`);
    for (const s of r.sections) {
      if (!s.evidence.length) reasons.push(`section-no-evidence:${s.title}`);
      else if (!s.evidence.some((e) => e.exists)) reasons.push(`section-evidence-missing:${s.title}`);
    }
    if (r.missing.length) reasons.push(`surface-missing:${r.missing.join(',')}`);
    return { id: q.id, ok: reasons.length === 0, reasons };
  });
  return { ok: results.every((r) => r.ok), results };
}

/**
 * --self-test：内嵌 fixture benchmark（全命中 + 缺 token）与临时证据面，断言报告结构、
 * drill 的失败检测与退出码。临时证据面经同一 surfaces seam（等价于 --surfaces）。
 * @param {{surfaces?:Record<string,string[]>}} [options]
 */
export function selfTest({ surfaces = null } = {}) {
  const assertions = [];
  const check = (name, cond, detail = '') => assertions.push({ name, ok: Boolean(cond), detail });
  const dir = mkdtempSync(join(tmpdir(), 'customization-qa-'));
  try {
    const write = (name, data) => {
      const p = join(dir, name);
      writeFileSync(p, JSON.stringify(data));
      return p;
    };
    const registry = write('registry.json', {
      entries: [
        {
          id: 'k-neg',
          requirementCategory: '允许/禁止负库存',
          recommendedPoint: { means: 'config', label: '负库存开关', detail: '库存配置' },
          alternatives: [{ means: 'model-first' }],
          upgradeImpact: { level: 'low', basis: 'measured' },
          epistemic: 'measured',
          source: { file: 'docs/age-guides/erp-impl-guide/recipes.md' },
        },
        {
          id: 'k-po',
          requirementCategory: '采购订单多级审批',
          recommendedPoint: { means: 'processor', label: '流程扩展', detail: '审批链' },
          alternatives: [{ means: 'delta' }],
          upgradeImpact: { level: 'medium', basis: 'inferred' },
          epistemic: 'heuristic',
          source: { file: 'docs/age-guides/erp-dev-guide/processor-extension.md' },
        },
      ],
    });
    const config = write('config-keys.json', { keys: [{ key: 'erp-inv.allow-negative-stock' }, { key: 'erp-pur.approval-levels' }] });
    const beans = write('beans.json', { files: [{ file: 'x/_delta/a.beans.xml', beans: [{ id: 'biz_Demo' }] }] });
    const actions = write('actions.json', { actions: [{ entity: 'ErpPurOrder', name: 'approve' }] });
    const fixtureSurfaces = surfaces ?? { K: [registry], C: [config], S: [beans, actions] };

    check('CJK bigram tokenizer', JSON.stringify(tokenize('采购订单')) === JSON.stringify(['采购', '购订', '订单']), JSON.stringify(tokenize('采购订单')));
    check('single CJK char kept', JSON.stringify(tokenize('单')) === JSON.stringify(['单']));
    check('English stopwords filtered', !tokenize('the stock of a order').includes('the'));

    const neg = matchRequirement('negative stock', { surfaces: fixtureSurfaces });
    check('negative stock hits C key', neg.surfaces.C.some((c) => c.key === 'erp-inv.allow-negative-stock'));
    check('negative stock scores both tokens', neg.surfaces.C[0]?.score === 2);
    const cjk = matchRequirement('负库存', { surfaces: fixtureSurfaces });
    check('CJK requirement hits K', cjk.surfaces.K.length > 0);
    check('CJK requirement has no C', cjk.surfaces.C.length === 0);
    const po = matchRequirement('客户要求采购订单新增两级审批', { surfaces: fixtureSurfaces });
    check('purchase-order bigram hits K', po.surfaces.K.length > 0);
    const none = matchRequirement('zzzz', { surfaces: fixtureSurfaces });
    check('no-candidates', none.surfaces.K.length + none.surfaces.C.length + none.surfaces.S.length === 0);

    const q1 = {
      id: 'Q1',
      question: '[需求归类] fixture 全命中问题（至少十个字符）',
      evidence: ['K', 'C'],
      answerForm: 'fixture',
      replay: 'node -e "console.log(\'alpha=1\')"',
      expect: ['alpha=1'],
    };
    const q2 = { ...q1, id: 'Q2', replay: 'node -e "console.log(\'beta=1\')"', expect: ['beta=2'] };
    const r1 = buildQuestionReport(q1, { surfaces: fixtureSurfaces });
    check('report exit 0', r1.exit === 0);
    for (const title of SECTION_TITLES) check(`section ${title}`, r1.report.includes(`## ${title}`));
    check('report Evidence summary', r1.report.includes('## Evidence') && r1.report.includes('- alpha=1: found'));
    check('report Tool output', r1.report.includes('## Tool output'));
    check('report Epistemics', r1.report.includes('## Epistemics'));
    check('every section has existing evidence', r1.sections.every((s) => s.evidence.some((e) => e.exists)));
    const r2 = buildQuestionReport(q2, { surfaces: fixtureSurfaces });
    check('missing token exits 1 with report', r2.exit === 1 && r2.expect.some((e) => !e.found) && r2.report.includes('beta=2: missing'));

    const good = runDrill({ questions: [q1] }, { surfaces: fixtureSurfaces });
    check('drill pass', good.ok === true);
    const bad = runDrill({ questions: [q1, q2] }, { surfaces: fixtureSurfaces });
    check('drill detects missing token', bad.ok === false && bad.results.find((r) => r.id === 'Q2').ok === false);
    const missingSurface = runDrill({ questions: [q1] }, { surfaces: { K: [join(dir, 'nope.json')], C: [config] } });
    check('drill detects missing surface', missingSurface.ok === false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { ok: assertions.every((a) => a.ok), assertions };
}

/** 解析 --surfaces seam；提供时整表替换内置常量表。 */
export function normalizeSurfaces(raw) {
  if (raw == null) return SURFACE_PATHS;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`--surfaces 不是合法 JSON: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('--surfaces 必须是 {"<code>":["<path>", ...]}');
  const out = {};
  for (const [code, paths] of Object.entries(parsed)) {
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p)) throw new Error(`--surfaces["${code}"] 必须是非空字符串数组`);
    out[code] = paths;
  }
  return out;
}

function usage() {
  return [
    '用法: node tools/customization-qa.mjs [--requirement "<text>" [--min-score <n>]]',
    '       [--classify "<text>"] [--four-requirements] [--classify-benchmark <file.json>]',
    '       [--benchmark <file.json> --question Qn | --drill] [--json] [--self-test] [--surfaces <json>]',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    requirement: null, classify: null, fourRequirements: false, classifyBenchmark: null,
    benchmark: null, question: null, drill: false, json: false, selfTest: false, surfaces: null, minScore: 1,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      return v === undefined || v.startsWith('--') ? null : v;
    };
    switch (arg) {
      case '--requirement':
        opts.requirement = value();
        if (opts.requirement === null) return { error: '--requirement 需要一个文本值' };
        break;
      case '--classify':
        opts.classify = value();
        if (opts.classify === null) return { error: '--classify 需要一个文本值' };
        break;
      case '--four-requirements':
        opts.fourRequirements = true;
        break;
      case '--classify-benchmark':
        opts.classifyBenchmark = value();
        if (opts.classifyBenchmark === null) return { error: '--classify-benchmark 需要一个文件路径' };
        break;
      case '--benchmark':
        opts.benchmark = value();
        if (opts.benchmark === null) return { error: '--benchmark 需要一个文件路径' };
        break;
      case '--question':
        opts.question = value();
        if (opts.question === null) return { error: '--question 需要一个题 id（如 Q4）' };
        break;
      case '--min-score': {
        const v = value();
        const n = Number(v);
        if (v === null || !Number.isInteger(n) || n < 1) return { error: '--min-score 需要 >=1 的整数' };
        opts.minScore = n;
        break;
      }
      case '--surfaces':
        opts.surfaces = value();
        if (opts.surfaces === null) return { error: '--surfaces 需要一个 JSON 值' };
        break;
      case '--drill':
        opts.drill = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--self-test':
        opts.selfTest = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        return { error: `未知参数 ${arg}` };
    }
  }
  if (opts.help) return opts;
  const modes = [
    opts.requirement !== null,
    opts.classify !== null,
    opts.fourRequirements,
    opts.classifyBenchmark !== null,
    opts.benchmark !== null || opts.question !== null || opts.drill,
    opts.selfTest,
  ];
  if (modes.filter(Boolean).length !== 1) return { error: '必须且只能选择一种模式：--requirement、--classify、--four-requirements、--classify-benchmark、--benchmark + (--question|--drill)、--self-test' };
  if (opts.benchmark !== null && !opts.question && !opts.drill) return { error: '--benchmark 需要配合 --question 或 --drill' };
  if ((opts.question || opts.drill) && opts.benchmark === null) return { error: '--question 或 --drill 需要 --benchmark' };
  if (opts.question && opts.drill) return { error: '--question 与 --drill 不能同时使用' };
  if (opts.minScore !== 1 && opts.requirement === null) return { error: '--min-score 只用于 --requirement' };
  return opts;
}

function loadBenchmark(file) {
  let data;
  try {
    data = JSON.parse(readFileSync(resolve(REPO_ROOT, file), 'utf8'));
  } catch (e) {
    throw new Error(`无法读取 benchmark ${file}: ${e.message}`);
  }
  const errors = validateBenchmark(data);
  if (errors.length) throw new Error(`benchmark 不合法 ${file}:\n  - ${errors.join('\n  - ')}`);
  return data;
}

export function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(`[customization-qa] ${opts.error}`);
    console.error(usage());
    return 2;
  }
  if (opts.help) {
    console.log(usage());
    return 0;
  }
  let surfaces;
  try {
    surfaces = normalizeSurfaces(opts.surfaces);
  } catch (e) {
    console.error(`[customization-qa] ${e.message}`);
    return 2;
  }
  try {
    if (opts.requirement !== null) {
      const result = matchRequirement(opts.requirement, { surfaces, minScore: opts.minScore });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else console.log(renderRequirement(result));
      return result.missing.length ? 1 : 0;
    }
    if (opts.classify !== null) {
      const result = classifyRequirement(opts.classify, { surfaces });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else console.log(renderClassification(result));
      return 0;
    }
    if (opts.fourRequirements) {
      const rows = fourRequirements({ surfaces });
      const ok = rows.every((r) => r.ok);
      if (opts.json) console.log(JSON.stringify({ ok, passed: rows.filter((r) => r.ok).length, total: rows.length, rows }, null, 2));
      else {
        for (const r of rows) console.log(r.ok ? `${r.id} ok entity=${r.entity.join(',')} C=${r.C.length} S=${r.S.length}` : `${r.id} FAIL: ${r.reasons.join('; ')}`);
        console.log(`four-requirements: ${rows.filter((r) => r.ok).length}/${rows.length} ok`);
      }
      return ok ? 0 : 1;
    }
    if (opts.classifyBenchmark !== null) {
      let data;
      try { data = JSON.parse(readFileSync(resolve(REPO_ROOT, opts.classifyBenchmark), 'utf8')); }
      catch (e) { throw new Error(`无法读取分类基准 ${opts.classifyBenchmark}: ${e.message}`); }
      const result = classifyBenchmark(data, { surfaces });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else {
        for (const r of result.rows) console.log(`${r.id} predicted=${r.predicted} labeled=${r.labeled} agreement=${r.agreement} humanScore=${r.humanScore}`);
        console.log(`agreement: ${result.agreement}/${result.total} predicted=${result.predicted} labeled=${result.labeled} humanScorePending=${result.humanScorePending} epistemic=mechanical-replay-only`);
      }
      return 0;
    }
    if (opts.selfTest) {
      const result = selfTest({ surfaces: opts.surfaces === null ? null : surfaces });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.ok) {
        console.log(`self-test: OK (${result.assertions.length} assertions)`);
      } else {
        console.error('self-test: FAIL');
        for (const a of result.assertions.filter((x) => !x.ok)) console.error(`  - ${a.name}${a.detail ? `: ${a.detail}` : ''}`);
      }
      return result.ok ? 0 : 1;
    }
    const benchmark = loadBenchmark(opts.benchmark);
    if (opts.question) {
      const question = benchmark.questions.find((q) => q.id === opts.question);
      if (!question) {
        console.error(`[customization-qa] benchmark 中不存在题 ${opts.question}`);
        return 2;
      }
      const report = buildQuestionReport(question, { surfaces });
      if (opts.json) {
        console.log(JSON.stringify({ id: report.id, ok: report.ok, exit: report.exit, replayExit: report.replayExit, expect: report.expect, missing: report.missing, sections: report.sections, impact: report.impact, report: report.report }, null, 2));
      } else {
        console.log(report.report.replace(/\n$/, ''));
      }
      return report.exit;
    }
    const drill = runDrill(benchmark, { surfaces });
    if (opts.json) {
      console.log(JSON.stringify({ ok: drill.ok, passed: drill.results.filter((r) => r.ok).length, total: drill.results.length, results: drill.results }, null, 2));
    } else {
      for (const r of drill.results) console.log(r.ok ? `${r.id} ok` : `${r.id} FAIL: ${r.reasons.join('; ')}`);
      console.log(`drill: ${drill.results.filter((r) => r.ok).length}/${drill.results.length} ok`);
    }
    return drill.ok ? 0 : 1;
  } catch (e) {
    console.error(`[customization-qa] ${e.message}`);
    return 2;
  }
}

if (process.argv[1] && process.argv[1].endsWith('customization-qa.mjs')) process.exit(main(process.argv.slice(2)));
