#!/usr/bin/env node
// fsm-check.mjs — 状态机 .fsm.xml 一键完备性证明（集成校验入口）。
//
// 流程（单一命令完成全部检查）：
//   1. xml-loose.mjs   宽松解析 + 规范化（容忍 AI 常见语法偏差）
//   2. xdsl-loader.mjs 按 state-machine.xdef 模型装配为 JS 对象（类型/唯一键/必填校验）
//   3. xlang-expr-parser.mjs 真实解析每个 when/invoke/on-entry/on-exit 表达式（非正则）
//   4. 语义检查（基于 AST）：
//      S1 守卫类型：when 顶层节点必须是布尔型（比较/逻辑运算），不允许裸算术/字符串
//      S2 标识符解析：所有引用 ∈ 声明 vars ∪ 内建作用域（ctx/this/entity）
//      S3 方法白名单：方法调用必须在白名单内
//      S4 赋值目标：assign 的 target 首段必须是声明 var
//      S5 状态字面量：`statusVar == 'X'` 形式的字符串字面量 ∈ 声明状态 id（打错状态名即报错）
//   5. 结构性质（control 层五图性质，对图精确；extended 层见 --extended 与设计权威 §6）：
//      P1 可达性 / P2 无死锁 / P3 终态封闭 / P4 无困局 / P5 确定性（守卫遮蔽）
//      P6 AST 完整解析（任何 when/invoke 解析失败即 FAIL）
//
// 用法: node fsm-check.mjs <xdef-file> <model.fsm.xml> [more.fsm.xml ...]
// 退出码: 0 全部通过；1 存在 FAIL；2 用法/IO 错误。
//
// 说明（公开声明口径，权威：docs/design/fsm-proof-toolchain.md §6）：control 层五图性质，对图精确；
// extended 层在变量均为有限域时与显式状态判定一致，其余 unprovable；不依赖外部证明工具；
// TLC/Lean 是可选的进阶验证通道（差分验证角色），不是本检查的依赖。

import { readFile, writeFile } from 'fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseExpression, parseProgram, walk } from './xlang-expr-parser.mjs';
import { exhaustiveGraphChecks } from './graph-proofs.mjs';
import { parseXmlLoose } from './xml-loose.mjs';
import { loadXdsl } from './xdsl-loader.mjs';
import { buildReport, renderReport } from './fsm-lib/report.mjs';
import { normalizeModel } from './fsm-lib/semantics.mjs';
import { checkInvariants } from './fsm-lib/invariants.mjs';
import { extendedChecks } from './fsm-lib/evaluator.mjs';
import { assertCovered, defineLedger } from './freedom-ledger.mjs';
import {
  buildKnowledgeReport, gateDecision, makeCheck, makeFact, mergeDerivedFacts, serializeReport,
} from './knowledge-report.mjs';

const BUILTIN_SCOPE_VARS = new Set(['ctx', 'this', 'entity', 'msg', 'err']);
const WHITELIST_METHODS = new Set([
  'log', 'send', 'notify', 'audit', 'recordError', 'isBlacklisted', 'fraudScore',
  'approveReopen', 'calcLimit', 'assignReviewer', 'start', 'startDelinquency', 'escalate',
  'resumeCycle', 'pauseCycle', 'holdAllTx', 'writeOff', 'dispatch', 'revoke', 'reportRecovery',
]);
const BOOL_OPS = new Set(['==', '!=', '===', '!==', '<', '>', '<=', '>=', '&&', '||']);
const ARITH_OPS = new Set(['+', '-', '*', '/', '%']);

// ---- meta.invariants 判定（声明合法性面；权威 fsm-proof-toolchain §6）----
// 每 model 每 code 有 instance 时恰好一条 aggregate check（id 固定），零 instance 完全省略
// （report.mjs 头注释的非空性纪律：不记 PASS/NA）。I1/I2 是 exact → gateDecision 阻塞；
// I3 是 under → 只 advisory（未知标识符可能是命名演进，交人工审计）。
const INVARIANT_CHECK_BY_CODE = {
  'invariant-shape': 'I1',
  'invariant-unknown-field': 'I1',
  'invariant-parse': 'I2',
  'invariant-unknown-ident': 'I3',
};
const INVARIANT_CHECK_LABEL = {
  I1: 'invariant shape',
  I2: 'invariant expression parse',
  I3: 'invariant identifier scope',
};
const INVARIANT_ASSUMPTIONS = [
  'invariant declaration follows the xdef xjson-map convention',
  'assert is the pinned assertion field',
];

// ---- knowledge-report-v1 投影登记（权威：knowledge-surface-epistemics §4、§6；审计 F1）----
const S_CHECK_ID = 'S 表达式解析+语义（AST 级）';
// NA/VACUOUS 且 reason 属此集（或 nondomain:*）= measured(state:unprovable)，进 facts 而非 checks。
// 新增 reason 必须先改 owner doc §6，再改这里；工具不得自行改类（§3/§5）。
const UNPROVABLE_REASONS = [
  'no-transitions',
  'no-final-state',
  'no-shadow-candidates',
  'guard-completeness-swallowed',
  'domain-too-large',
];
const isUnprovableReason = (reason) =>
  typeof reason === 'string' && (UNPROVABLE_REASONS.includes(reason) || reason.startsWith('nondomain:'));

function isBoolTyped(node) {
  if (node.type === 'binary') return BOOL_OPS.has(node.op);
  if (node.type === 'unary') return node.op === '!';
  if (node.type === 'call') return true; // 白名单方法假定返回布尔（守卫习惯）；白名单本身由 S3 管
  if (node.type === 'ident' || node.type === 'member') return true; // 布尔型字段/变量
  return false; // 裸算术/字符串/数字不是合法守卫
}

function checkExpressionSemantics(node, where, scopeVars, stateIds, findings, warns, whitelist) {
  walk(node, (n) => {
    if (n.type === 'ident' && !scopeVars.has(n.name)) {
      findings.push(`${where}: 未声明标识符 "${n.name}"`);
    }
    if (n.type === 'call') {
      const base = n.callee;
      if (base.type === 'member' || n.method) {
        // obj.method(...) 形式：宿主须是声明 var，方法名白名单
        const hostName = base.type === 'member' && base.object.type === 'ident'
          ? base.object.name
          : base.type === 'ident' ? base.name : null;
        const methodName = n.method ?? (base.type === 'member' ? base.prop : base.name);
        if (hostName !== null && !scopeVars.has(hostName) && !BUILTIN_SCOPE_VARS.has(hostName)) {
          findings.push(`${where}: 方法调用的宿主 "${hostName}" 未声明`);
        }
        if (methodName && !WHITELIST_METHODS.has(methodName)) {
          const msg = `${where}: 非白名单方法 .${methodName}()`;
          (whitelist && !whitelist.has(methodName) ? findings : warns).push(msg);
        }
      } else if (base.type === 'ident' && !WHITELIST_METHODS.has(base.name)) {
        const msg = `${where}: 非白名单全局函数 ${base.name}()`;
        (whitelist && !whitelist.has(base.name) ? findings : warns).push(msg);
      }
    }
    if (n.type === 'assign') {
      const root = n.target.split('.')[0];
      if (!scopeVars.has(root)) findings.push(`${where}: 赋值目标 "${root}" 未声明`);
    }
    if (n.type === 'binary' && (n.op === '==' || n.op === '===') && stateIds.size) {
      // statusVar == 'SOME_STATE' 字面量必须命中已声明状态 id（拦截打错状态名）
      const strLit = n.left.type === 'str' ? n.left : n.right.type === 'str' ? n.right : null;
      if (strLit && !stateIds.has(strLit.value)) {
        findings.push(`${where}: 字符串字面量 "${strLit.value}" 不是已声明状态 id`);
      }
    }
  });
}

export function verifyModel(data, modelName, opts = {}) {
  const findings = [];
  const warns = [];
  // methodWhitelist 未配置（缺省）= 未配置模式：非白名单方法降为 WARN
  const whitelist = opts.methodWhitelist
    ? (opts.methodWhitelist instanceof Set ? opts.methodWhitelist : new Set(opts.methodWhitelist))
    : null;
  const structural = { checks: [], failed: 0, passed: 0 };
  // 判定面（check-report-v1）：四态显式判定，structural 由其派生（兼容旧 {checks,failed,passed}）
  const reportChecks = [];
  const pushCheck = (c) => {
    reportChecks.push(c);
    const ok = c.verdict === 'PASS' || c.verdict === 'NOT-APPLICABLE' || c.verdict === 'VACUOUS-BY-CONSTRUCTION';
    structural.checks.push({
      name: c.id,
      ok,
      detail: c.witness ?? c.reason ?? c.message ?? '',
      model: modelName,
    });
    ok ? structural.passed++ : structural.failed++;
  };

  const states = data.state ?? {};
  const stateIds = new Set(Object.keys(states));
  const scopeVars = new Set(['ctx', 'this', 'entity', 'msg', 'err']);
  const rawVars = data.var ?? data.vars ?? {};
  if (Array.isArray(rawVars)) rawVars.forEach((v) => scopeVars.add(v.name));
  else for (const [name, v] of Object.entries(rawVars)) scopeVars.add(v?.name ?? name);

  // C0 / C0b / P 组统一由 graph-proofs 显式四态判定产出（见下方 exhaustiveGraphChecks）
  const c0sId = 'C0s stateValueType 已声明';
  reportChecks.push({
    id: c0sId,
    verdict: data.stateValueType ? 'PASS' : 'FAIL',
    approx: 'exact',
    polarity: 'safety',
    message: data.stateValueType ?? '',
    assumptions: ['stateValueType 由调用方 xdef 声明钉死'],
  });

  // ---- 表达式解析 + 语义检查（S 组）----
  const exprFields = [];
  for (const [sid, st] of Object.entries(states)) {
    for (const t of Object.values(st.transition ?? {})) {
      if (t.when !== undefined) exprFields.push({ where: `${sid}#${t.id}.when`, expr: t.when, kind: 'predicate' });
      if (t.invoke !== undefined) exprFields.push({ where: `${sid}#${t.id}.invoke`, expr: t.invoke, kind: 'action' });
    }
    for (const f of ['entry', 'exit', 'onEntry', 'onExit']) {
      if (st[f] !== undefined) exprFields.push({ where: `${sid}.${f}`, expr: st[f], kind: 'action' });
    }
  }
  for (const { where, expr, kind } of exprFields) {
    try {
      const ast = kind === 'predicate' ? parseExpression(String(expr)) : parseProgram(String(expr));
      checkExpressionSemantics(ast, where, scopeVars, stateIds, findings, warns, whitelist);
      if (kind === 'predicate' && !isBoolTyped(ast)) {
        findings.push(`${where}: 守卫必须是布尔型表达式（比较/逻辑运算），得到 ${ast.type}`);
      }
    } catch (e) {
      findings.push(`${where}: 表达式解析失败 — ${e.message}`);
    }
  }
  // S 组：无表达式 → NOT-APPLICABLE(no-expressions)，不记 PASS
  if (!exprFields.length) {
    reportChecks.push({
      id: 'S 表达式解析+语义（AST 级）',
      verdict: 'NOT-APPLICABLE',
      reason: 'no-expressions',
      polarity: 'safety',
      message: '',
    });
  } else {
    reportChecks.push({
      id: 'S 表达式解析+语义（AST 级）',
      verdict: findings.length === 0 ? 'PASS' : 'FAIL',
      approx: 'exact',
      polarity: 'safety',
      message: findings.slice(0, 6).join('; '),
      assumptions: ['表达式经 xlang-expr-parser 真实 AST 解析（受限子集）', '方法白名单由调用方配置钉死'],
    });
  }

  // ---- 建图改接 normalizeModel（WI9）：P1–P5 输入经 §4 归一化，嵌套复合迁移不遗漏 ----
  const model = normalizeModel(data);
  // ---- meta.invariants 检查（I1–I3）：声明合法性 + AST 解析 + 标识符作用域 ----
  const invariants = checkInvariants(model, {
    parseExpression,
    builtinScope: BUILTIN_SCOPE_VARS, // 本地 const，非 import
    varNames: data.var,
  });
  for (const [code, checkId] of Object.entries(INVARIANT_CHECK_BY_CODE)) {
    const instances = invariants.findings.filter((f) => f.code === code);
    if (!instances.length) continue; // 零 instance：省略该 check，不记 PASS/NA
    const summary = instances.map((f) => `${f.scope}#${f.id ?? '-'}: ${f.message}`).join('; ');
    // legacy 行保留 assumptions 字段：buildReport 把它折进文本，toKnowledgeReport 把它
    // 传给 knowledge-report 的 makeCheck（exact 判定必须列出封闭世界假设）。
    pushCheck({
      id: checkId,
      verdict: 'FAIL',
      approx: checkId === 'I3' ? 'under' : 'exact',
      polarity: 'safety',
      message: `${INVARIANT_CHECK_LABEL[checkId]}: ${instances.length} instance(s) — ${summary}`,
      ...(checkId === 'I3' ? {} : { assumptions: [...INVARIANT_ASSUMPTIONS] }),
    });
  }
  const graph = buildControlGraph(model, data.initial);
  // ---- 结构性质（P 组，穷举）——委托通用 graph-proofs 显式四态判定 ----
  const declaredOnlyStates = new Set(Object.entries(states).filter(([, st]) => st?.declaredOnly === true).map(([sid]) => sid));
  const graphJudgments = exhaustiveGraphChecks({
    id: modelName,
    states: graph.states,
    initial: graph.initial,
    finals: graph.finals,
    edges: graph.edges,
    hasGuard: (e) => e.when !== undefined,
    declaredOnly: declaredOnlyStates,
  });
  // ---- extended 判定（--extended 旗标启用；§6 收窄版：显式 boolean 域 only）----
  if (opts.extended) {
    const ext = extendedChecks(model, data);
    for (const c of ext.checks) pushCheck(c);
    warns.push(...ext.warns);
  }
  // 模型带 `<!-- final: inferred -->` 注释（extractor 对推断 final 打标）时：
  // P2/P3/P4 的 PASS 改标 VACUOUS-BY-CONSTRUCTION(inferred-final)（approx=under）。
  // 真实 FAIL 保持 FAIL——基线判定是真实结构结论，不因四态化消失（WI4 计划钉死）。
  const converted = graphJudgments.map((j) => {
    if (opts.inferredFinal && ['P2 无死锁', 'P3 终态封闭', 'P4 无困局（可终结）'].includes(j.id)
        && j.verdict === 'PASS') {
      return {
        ...j,
        verdict: 'VACUOUS-BY-CONSTRUCTION',
        reason: 'inferred-final',
        approx: 'under',
        message: 'PASS 依赖推断 final（无出边），降为 under 近似；推断依赖已标注',
      };
    }
    return j;
  });
  for (const j of converted) {
    pushCheck(j);
  }
  return {
    findings,
    warns,
    structural,
    checks: reportChecks,
    invariantStats: { declared: invariants.declared, perScope: invariants.perScope },
    stats: { states: stateIds.size, transitions: graph.edges.length },
  };
}

/**
 * projectSFact(sCheck, findings, model) — S 语义聚合 → measured fact。
 * PASS/FAIL → state:present, value={verdict,count,findings[]}；
 * no-expressions → state:absent, value:null, reason（不可判定不伪装成测量）。
 * 其它 S 判定未登记：抛错，先改 owner doc §6。
 */
function projectSFact(sCheck, findings, model) {
  const common = {
    kind: 'semantics-findings',
    subject: model,
    provenance: 'fsm-check:S',
    derivedFrom: [],
    scope: 'AST subset + method whitelist',
  };
  if (sCheck.verdict === 'PASS' || sCheck.verdict === 'FAIL') {
    return makeFact({
      ...common,
      value: { verdict: sCheck.verdict, count: findings.length, findings },
      state: 'present',
    });
  }
  if (sCheck.verdict === 'NOT-APPLICABLE' && sCheck.reason === 'no-expressions') {
    return makeFact({ ...common, value: null, state: 'absent', reason: 'no-expressions' });
  }
  throw new Error(`toKnowledgeReport: 未登记的 S 判定 ${sCheck.verdict}(${sCheck.reason ?? ''})`);
}

/**
 * toKnowledgeReport({ domain, models }) — 把 fsm-check 的原始判定对象逐条投影为
 * knowledge-report-v1（信封权威：knowledge-surface-epistemics §4；类别登记：owner doc §6 + 审计 F1）。
 *
 * models: [{ model, checks, warns, stats, findings?, loadFailure? }]
 * - checks 是 verifyModel 返回的原始判定对象（未过 buildReport/normalizeCheck，assumptions 仍是字段）
 * - findings 是 S 组原始 finding 文本（S fact 的 value.findings；缺省 []）
 * - loadFailure 是装载错误文本（装载失败时无 checks/stats）
 *
 * 按登记类别投影，不按通道好看：NA/VACUOUS 的 unprovable 分型 → facts(state:unprovable)；
 * inferred-final 与 load-failure → checks(proved)；S 聚合、stats、warns → facts(measured)。
 * 未登记的 NA/VACUOUS reason 抛错（先改 owner doc §6，工具不得改类）。
 * scope 登记：全部 checks 与 unprovable-check facts 必须带 scope（§4.4 第 13 条谓词）。
 */
export function toKnowledgeReport({ domain, models } = {}) {
  if (typeof domain !== 'string' || !domain) throw new Error('toKnowledgeReport: domain 必填');
  if (!Array.isArray(models)) throw new Error('toKnowledgeReport: models 必须为数组');
  const checks = [];
  const facts = [];
  for (const m of models) {
    const model = m?.model;
    if (typeof model !== 'string' || !model) throw new Error('toKnowledgeReport: model 必填');
    if (m.loadFailure !== undefined) {
      // 装载失败 = 审计 F1.10 登记的 proved 判定（每模型一条 FAIL check）
      checks.push(makeCheck({
        id: 'load-failure',
        subject: model,
        verdict: 'FAIL',
        message: String(m.loadFailure) || 'load failure',
        approx: 'exact',
        assumptions: ['文件内容即证据；xdef 与解析器版本固定'],
        polarity: 'safety',
        scope: 'load',
      }));
      continue;
    }
    if (!m.stats) throw new Error(`toKnowledgeReport(${model}): stats 必填`);
    const raw = Array.isArray(m.checks) ? m.checks : [];
    const extended = raw.some((c) => /^E\d/.test(c.id));
    const sCheck = raw.find((c) => c.id === S_CHECK_ID);
    for (const c of raw) {
      if (c.id === S_CHECK_ID) continue; // S 聚合单独投影为 fact
      const scope = /^E\d/.test(c.id) ? 'extended' : 'control';
      const vacuousLike = c.verdict === 'NOT-APPLICABLE' || c.verdict === 'VACUOUS-BY-CONSTRUCTION';
      if (vacuousLike && c.reason === 'inferred-final') {
        // 推断 final 依赖的 PASS 改标 VACUOUS(approx=under)：仍登记 proved
        checks.push(makeCheck({
          id: c.id,
          subject: model,
          verdict: c.verdict,
          message: c.message || `${c.id}: ${c.verdict}`,
          reason: c.reason,
          approx: c.approx,
          polarity: c.polarity,
          scope,
          assumptions: c.assumptions,
        }));
      } else if (vacuousLike && isUnprovableReason(c.reason)) {
        // unprovable 分型：measured + state:unprovable，迁出阻塞面但保留可见性
        facts.push(makeFact({
          kind: 'unprovable-check',
          subject: model,
          value: { checkId: c.id, verdict: c.verdict, reason: c.reason },
          provenance: `fsm-check:${c.id}`,
          derivedFrom: [],
          state: 'unprovable',
          scope,
          reason: c.reason,
        }));
      } else if (vacuousLike) {
        throw new Error(`toKnowledgeReport(${model}): 未登记的 NA/VACUOUS reason "${c.reason}"（${c.id}）；先改 owner doc §6`);
      } else if (c.id === 'P3 终态封闭' && c.verdict === 'FAIL') {
        // D-02（docs/analysis/2026-12-22-0700-erp-convergence-decision-registry.md）：
        // final 状态带出边是 measured 观察（运行时只在 onDone 用 isFinal），不阻塞。
        facts.push(makeFact({
          kind: 'final-out-edge',
          subject: model,
          value: { checkId: c.id, leaking: c.message ?? '' },
          provenance: 'fsm-check:P3',
          derivedFrom: [],
          state: 'present',
          scope,
        }));
      } else {
        checks.push(makeCheck({
          id: c.id,
          subject: model,
          verdict: c.verdict,
          message: c.message || `${c.id}: ${c.verdict}`,
          reason: c.reason,
          approx: c.approx,
          polarity: c.polarity,
          witness: c.witness,
          scope,
          assumptions: c.assumptions,
        }));
      }
    }
    if (sCheck) facts.push(projectSFact(sCheck, m.findings ?? [], model));
    facts.push(makeFact({
      kind: 'model-stats',
      subject: model,
      value: { states: m.stats.states, transitions: m.stats.transitions },
      provenance: 'fsm-check',
      derivedFrom: [],
      state: 'present',
      scope: 'control',
    }));
    // meta.invariants 声明统计：零声明也记录 declared=0（不可判定不伪装成通过）
    if (m.invariantStats) {
      facts.push(makeFact({
        kind: 'invariant-declarations',
        subject: model,
        value: { declared: m.invariantStats.declared, perScope: m.invariantStats.perScope },
        provenance: 'fsm-check:invariants',
        derivedFrom: [],
        state: 'present',
      }));
    }
    const warns = Array.isArray(m.warns) ? m.warns : [];
    facts.push(makeFact({
      kind: 'warnings',
      subject: model,
      value: { count: warns.length, messages: warns },
      provenance: 'fsm-check',
      derivedFrom: [],
      state: 'present',
      scope: extended ? 'control+extended' : 'control',
    }));
  }
  return buildKnowledgeReport(
    { domain, checks, facts, signals: [], judgments: [] },
    { scopeRequired: (entry, channel) => channel === 'checks' || entry.kind === 'unprovable-check' },
  );
}

/**
 * buildControlGraph(model, rootInitial) — normalizeModel 产物 → graph-proofs 输入图。
 * - 状态集 = 非"带 initial 的复合状态"的 fullStateId（该类复合状态运行时沿 initial
 *   下降、不驻留，§4 事实 7；其上声明的事件迁移运行时不可见，不入图）。
 * - 边 = normalizeModel kind='sibling' 的事件驱动边；onDone/onError 是完成/异常通道、
 *   dead 是复合迁移不可见（§4 事实 3，已由 normalizeModel findings 登记），均不入 control 图。
 * - target 在发起方父容器内解析（§4 事实 4），命中复合状态沿 initial 下降到驻留态。
 * - 解析失败的 target 原样保留（C0b 判 FAIL，与既有口径一致）。
 */
function buildControlGraph(model, rootInitial) {
  const resting = (s) => !(s.isComposite && s.initial != null);
  const resolveIn = (containerKey, id) => model.states.find(
    (s) => s.parentFullStateId === containerKey && s.id === String(id),
  ) ?? null;
  const descend = (s, depth = 0) => {
    if (depth > 64 || !s.isComposite || s.initial == null) return s;
    const sub = resolveIn(s.fullStateId, s.initial);
    return sub ? descend(sub, depth + 1) : s;
  };
  const states = new Set(model.states.filter(resting).map((s) => s.fullStateId));
  const rootEntry = resolveIn(null, rootInitial);
  const initial = rootEntry ? descend(rootEntry).fullStateId : String(rootInitial ?? '');
  const finals = new Set(model.states.filter((s) => s.isLeaf && s.final).map((s) => s.fullStateId));
  const edges = [];
  for (const e of model.edges) {
    if (e.kind !== 'sibling') continue;
    const fromState = model.byId.get(e.from);
    if (!fromState || !resting(fromState)) continue;
    let target = e.target;
    if (target != null) {
      const t0 = resolveIn(e.container, target);
      if (t0) target = descend(t0).fullStateId;
    }
    edges.push({ from: e.from, id: e.id, event: e.event, target, when: e.when });
  }
  return { states, initial, finals, edges };
}

// 自由度账本（owner doc §7）：模块相对路径解析，与 cwd 无关；只在 --report 路径加载。
const FREEDOM_LEDGER_URL = new URL('./freedom-ledgers/fsm-check.json', import.meta.url);

async function loadFreedomLedger() {
  const ledgerPath = fileURLToPath(FREEDOM_LEDGER_URL);
  let text;
  try {
    text = await readFile(FREEDOM_LEDGER_URL, 'utf8');
  } catch {
    throw new Error(`[fsm-check] 自由度账本缺失: ${ledgerPath}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`[fsm-check] 自由度账本解析失败: ${e.message}`);
  }
  try {
    return defineLedger(raw);
  } catch (e) {
    throw new Error(`[fsm-check] 自由度账本声明非法: ${e.message}`);
  }
}

// ---------------- CLI ----------------
// 主入口判定：argv[1] 经 realpath 后比较，符号链接/相对路径调用行为一致
const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  const args = process.argv.slice(2);
  if (args.length < 2 && !args.includes('--methods') && !args.includes('--extended')) {
    console.error('用法: node fsm-check.mjs [--methods <file>] [--extended] [--report <path>] <xdef-file> <model.fsm.xml> [...]');
    process.exit(2);
  }
  // --methods <file>：方法白名单外置（一行一个方法名，空行与 # 注释忽略）
  let methodWhitelist = null;
  let extended = false;
  let reportPath = null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--extended') {
      extended = true;
      continue;
    }
    if (args[i] === '--report') {
      const file = args[i + 1];
      if (!file) {
        console.error('用法错误: --report 需要一个文件参数');
        process.exit(2);
      }
      reportPath = file;
      i++;
      continue;
    }
    if (args[i] === '--methods') {
      const file = args[i + 1];
      if (!file) {
        console.error('用法错误: --methods 需要一个文件参数');
        process.exit(2);
      }
      let text;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        console.error(`用法错误: 无法读取方法白名单文件 ${file}`);
        process.exit(2);
      }
      methodWhitelist = new Set(
        text.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean),
      );
      i++;
    } else {
      rest.push(args[i]);
    }
  }
  if (rest.length < 2) {
    console.error('用法: node fsm-check.mjs [--methods <file>] [--extended] [--report <path>] <xdef-file> <model.fsm.xml> [...]');
    process.exit(2);
  }
  const xdef = await readFile(rest[0], 'utf8');
  const modelReports = [];
  const v1Models = [];
  let loadFailures = 0;
  let totalFailed = 0;
  for (const modelFile of rest.slice(1)) {
    const xml = await readFile(modelFile, 'utf8');
    let data;
    try {
      const r = loadXdsl(xdef, xml);
      if (r.report.errors.length) {
        console.error(`[${modelFile}] xdef 装载失败:`);
        for (const e of r.report.errors) console.error(`  ${e}`);
        loadFailures += r.report.errors.length;
        v1Models.push({ model: modelFile, loadFailure: r.report.errors.join('; ') });
        continue;
      }
      data = r.data;
    } catch (e) {
      console.error(`[${modelFile}] 解析失败: ${e.message}`);
      loadFailures++;
      v1Models.push({ model: modelFile, loadFailure: e.message });
      continue;
    }
    const inferredFinal = xml.includes('<!-- final: inferred -->');
    const { findings, warns, checks, stats, invariantStats } = verifyModel(data, modelFile, { methodWhitelist, inferredFinal, extended });
    const report = buildReport({ domain: 'fsm-check', models: [{ model: modelFile, checks }] });
    modelReports.push({ report, warns });
    v1Models.push({ model: modelFile, checks, warns, stats, findings, invariantStats });
    totalFailed += report.summary.fail;
  }
  // (1) legacy 文本先打印（不含门禁阻塞计数）：投影或账本失败时文本也不丢。
  for (const { report, warns } of modelReports) {
    console.log(renderReport(report, {
      totalLine: false,
      extraLines: (m) => {
        void m;
        const lines = warns.map((w) => `WARN  ${w}`);
        if (warns.length) lines.push(`warns=${warns.length}`);
        return lines;
      },
    }));
  }
  const zeroModels = modelReports.length === 0;
  if (zeroModels) console.error('\n[fsm-check] 被检模型数为 0 —— 判定对象为空，按失败退出');
  console.log(`\n总计失败项: ${totalFailed + loadFailures}`);

  // (2) 构建 v1 报告与门禁；--report 时先加载账本，并对最终报告（含 missing-approx）
  //     做覆盖完备性检查。退出码只由 gateDecision 决定（精确门）。
  // (3) 任何失败都到这里：文本已打印，诊断走 stderr，exit 2（不写文件）。
  let decision = null;
  let finalReport = null;
  try {
    const ledger = reportPath ? await loadFreedomLedger() : null;
    const knowledge = toKnowledgeReport({ domain: 'fsm-check', models: v1Models });
    decision = gateDecision(knowledge);
    finalReport = mergeDerivedFacts(knowledge, decision.missingApprox);
    if (ledger) {
      try {
        assertCovered(ledger, finalReport);
      } catch (e) {
        throw new Error(`[fsm-check] 自由度覆盖检查失败: ${e.message}`);
      }
    }
  } catch (e) {
    console.error(e.message.startsWith('[fsm-check]')
      ? e.message
      : `[fsm-check] knowledge-report 投影失败: ${e.message}`);
    process.exit(2);
  }

  // (4) 门禁阻塞计数
  console.log(`门禁阻塞项: ${decision.blocking.length}`);

  // (5) --report 成功才序列化写文件
  if (reportPath) {
    try {
      await writeFile(reportPath, serializeReport(finalReport), 'utf8');
    } catch (e) {
      console.error(`[fsm-check] 报告写出失败: ${e.message}`);
      process.exit(2);
    }
  }

  // (6) 按门禁退出
  process.exit(decision.accepted ? 0 : 1);
}
