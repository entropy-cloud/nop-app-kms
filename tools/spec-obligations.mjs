#!/usr/bin/env node
/**
 * spec-obligations.mjs — 需求层规约描述 schema（spec-input-v1）+ 判定引擎（spec-verdict-v1）。
 *
 * 权威：docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-1250-wi9-spec-schema-plan.md
 *       （Decisions D1-D6 为已裁定设计）；形态分析权威
 *       docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md §2/§4.4。
 * 判定器复用 tools/semantic-core/（只 import 不修改）：types.mjs assertClosedKeys（封闭键纪律）、
 * parser.mjs parseExpression（受限表达式 typed AST，禁函数调用）、verdict.mjs rat* BigInt 精确
 * 有理数 + 四值 verdict 契约形态。witness 重放按 spec-verdict-v1 结构自实现（D1②），
 * 不复用 semantic-core replayWitness（其绑定 semantic-verdict 结构）。
 *
 * ── 诚实边界（WI9 交付面，勿过度宣称）──
 * 1. spec-input-v1 是需求层「描述」schema：不可运行、供推理。本工具不实现任何 step 形态的
 *    运行时编排执行引擎——step 是描述，next 拓扑仅做校验层无环/悬空检查，不参与判定。
 * 2. judge 只对「给定事实输入」逐条求值：不做静态求解器、不做符号化/线性算术证明
 *    （分析 §4.2 R1 属平台面 M5，本计划不碰）。无反例即 SATISFIED 不等于数学证明。
 * 3. traceFacts.source 封闭集 = 'synthetic' | 'wi23-manifest'（WI10 扩展，D2）。
 *    'wi23-manifest' 的 steps 必须来自只读 reader tools/fsm-lib/runtime-trace-manifest.mjs
 *    的 stepTraces 输出（provenance 由 reader 的 manifest sha/entropy pin 校验承担，
 *    schema 层不重复验证）；本工具不新增任何 manifest 解析实现。
 * 4. 不可判定形态在 schema 校验层硬拒绝（封闭 E_* 错误码 + exit 2），不入库、不静默判
 *    UNPROVABLE；UNPROVABLE 仅保留给 gate 事实不可达支等运行期不可证形态（D4）。
 *    judgment gate 互引环（含自引）在校验层 E_GATE_CYCLE 拒绝（WI10 hardening，D4）——
 *    沿 E_STEP_CYCLE 对 step next 的 DFS/着色先例模式。
 *    校验层拒绝清单（照录分析 §3/§4.1(b) 路线）：循环累积、join/group/rowwise 双源对齐、
 *    函数调用（parser E_FORBIDDEN_TOKEN → E_UNSUPPORTED_EXPR）、非数值聚合
 *    （E_AGG_NON_PROJECTABLE）。AST 无 sum/aggregate/forall 节点——聚合以「聚合事实预投影」
 *    承载（D2）：invariant 声明 aggregates（名 → factsShape 中 bigint 字段，对输入事实数组
 *    确定性求和），表达式经 ref 引用聚合名。
 * 5. WI9 不碰 erp 仓库任何文件、不修改 quantity-obligations.mjs / semantic-core/** /
 *    fsm-lib/** 现有文件；mc09 派生器模式本计划不重跑。
 *
 * CLI: node tools/spec-obligations.mjs --input <spec-input-v1.json> --facts <facts.json>
 *   输出 spec-verdict-v1 封闭键报告（canonical JSON 到 stdout）。
 *   exit 2 = usage / schema 校验失败（封闭 E_* 码）/ facts 形状不符（E_FACT_SHAPE_MISMATCH）
 *   exit 0 = 判定完成（含 VIOLATED/UNPROVABLE——本工具是独立研究判定面，CLI exit 语义
 *            自成封闭，沿 quantity-obligations 头注释先例；不产出 production
 *            check-report-v1 / analyzed/ 面）
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { canonicalJson, compareUtf8, sha256 } from './semantic-core/lexer.mjs';
import { assertClosedKeys } from './semantic-core/types.mjs';
import { parseExpression } from './semantic-core/parser.mjs';
import { rat, ratAdd, ratCmp, ratDiv, ratFromLiteral, ratKey, ratMod, ratMul, ratSub } from './semantic-core/verdict.mjs';
import { STEP_KINDS as TRACE_STEP_KINDS } from './fsm-lib/runtime-differential.mjs';

export const SPEC_INPUT_SCHEMA = 'spec-input-v1';
export const SPEC_REPORT_SCHEMA = 'spec-verdict-v1';

export const INPUT_KEYS = Object.freeze(['schema', 'specs', 'factsShape', 'traceFacts']);
export const REQUIRED_INPUT_KEYS = Object.freeze(['schema', 'specs', 'factsShape']);
export const FACT_TYPES = Object.freeze(['bigint', 'string', 'boolean']);

export const SPEC_KINDS = Object.freeze(['step', 'judgment', 'invariant']);
export const STEP_KEYS = Object.freeze(['id', 'kind', 'requires', 'ensures', 'next', 'source']);
export const JUDGMENT_KEYS = Object.freeze(['id', 'kind', 'subject', 'invariant', 'gate', 'source']);
export const INVARIANT_KEYS = Object.freeze(['id', 'kind', 'subject', 'assert', 'aggregates', 'source']);
export const GATE_KEYS = Object.freeze(['on', 'then', 'else']);
export const SOURCE_KEYS = Object.freeze(['file', 'line']);

export const JUDGMENT_REF_PREFIX = 'judgment:';

export const TRACE_FACTS_KEYS = Object.freeze(['source', 'steps', 'aggregates']);
export const TRACE_SOURCE_VALUES = Object.freeze(['synthetic', 'wi23-manifest']);
export const TRACE_STEP_KEYS = Object.freeze(['state', 'event', 'expectedKind', 'transitionId', 'guardEvalResult']);
export const TRACE_NUMERIC_FIELDS = Object.freeze([
  'stepCount', 'transitionCount', 'ignoredCount', 'guardErrorCount',
  'stepErrorCount', 'guardPassCount', 'guardFailCount',
]);

export const SPEC_VERDICTS = Object.freeze(['SATISFIED', 'VIOLATED', 'UNPROVABLE']);
export const SPEC_REASONS = Object.freeze([
  'expression-true', 'counterexample-found', 'gate-unreachable-branch',
  'expression-error', 'unbound-fact', 'not-applicable',
]);
export const REPORT_KEYS = Object.freeze(['schema', 'runId', 'specs', 'summary']);
export const ROW_KEYS = Object.freeze(['id', 'kind', 'verdict', 'reason', 'witness']);
export const SUMMARY_KEYS = Object.freeze(['total', 'satisfied', 'violated', 'unprovable', 'witnessCount']);
export const WITNESS_KEYS = Object.freeze(['facts']);

export const SPEC_ERROR_CODES = Object.freeze([
  'E_SCHEMA', 'E_DUP_ID', 'E_UNSUPPORTED_EXPR', 'E_AGG_NON_PROJECTABLE',
  'E_GATE_UNDECIDABLE', 'E_GATE_CYCLE', 'E_STEP_CYCLE', 'E_STEP_DANGLING', 'E_SOURCEREF_INVALID',
  'E_REF_INVALID', 'E_FACT_SHAPE_MISMATCH', 'E_FACTS_INVALID', 'E_TRACE_INVALID',
]);

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export class SpecError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SpecError';
    this.code = code;
    this.exit = 2;
  }
}

/* ────────────────────────── Phase 1: schema + 校验器 ────────────────────────── */

function parseSpecExpression(text, label) {
  try {
    return parseExpression(text, label);
  } catch (e) {
    throw new SpecError('E_UNSUPPORTED_EXPR', `${label}: ${e.message}`);
  }
}

function validateSourceRef(source, label) {
  assertClosedKeys(source, SOURCE_KEYS, `${label}.source`, 'E_SCHEMA');
  // 双白名单前缀（WI10 D3）：kms 仓 requirements，或 sibling checkout erp 仓 requirements
  // （../nop-app-erp/docs/requirements/，沿 path.join(REPO_ROOT, file) 既有 join 语义解析）。
  const erpPrefix = '../nop-app-erp/docs/requirements/';
  if (typeof source.file !== 'string'
    || (!source.file.startsWith('docs/requirements/') && !source.file.startsWith(erpPrefix))) {
    throw new SpecError('E_SOURCEREF_INVALID', `${label}.source.file must be a path under docs/requirements/ or ${erpPrefix}`);
  }
  if (!Number.isInteger(source.line) || source.line <= 0) {
    throw new SpecError('E_SOURCEREF_INVALID', `${label}.source.line must be a positive integer`);
  }
  if (!existsSync(path.join(REPO_ROOT, source.file))) {
    throw new SpecError('E_SOURCEREF_INVALID', `${label}.source.file does not exist: ${source.file}`);
  }
}

function validateAggregates(aggregates, factsShape, label) {
  if (!isObj(aggregates)) throw new SpecError('E_SCHEMA', `${label}.aggregates must be an object`);
  for (const [name, field] of Object.entries(aggregates)) {
    if (!IDENT_RE.test(name)) throw new SpecError('E_SCHEMA', `${label}.aggregates: illegal aggregate name "${name}"`);
    if (typeof field !== 'string' || !(field in factsShape)) {
      throw new SpecError('E_AGG_NON_PROJECTABLE', `${label}.aggregates.${name}: field "${field}" not declared in factsShape`);
    }
    if (factsShape[field] !== 'bigint') {
      throw new SpecError('E_AGG_NON_PROJECTABLE', `${label}.aggregates.${name}: field "${field}" is ${factsShape[field]}, aggregates require bigint`);
    }
  }
}

/**
 * spec-input-v1 校验器。所有不可判定形态在此硬拒绝（封闭 E_* 码，SpecError exit 2），
 * 不静默放行。返回内部 validated 形状（非导出契约）：
 * { schema, factsShape, traceFacts, entries: [...] }（entries 含已解析 AST）。
 */
export function validateSpecInput(raw) {
  if (!isObj(raw)) throw new SpecError('E_SCHEMA', 'input must be an object');
  const extra = Object.keys(raw).filter((k) => !INPUT_KEYS.includes(k));
  if (extra.length) throw new SpecError('E_SCHEMA', `input closed-key violation: ${extra.sort(compareUtf8).join(', ')}`);
  for (const k of REQUIRED_INPUT_KEYS) {
    if (!(k in raw)) throw new SpecError('E_SCHEMA', `input missing required key "${k}"`);
  }
  if (raw.schema !== SPEC_INPUT_SCHEMA) {
    throw new SpecError('E_SCHEMA', `schema must be "${SPEC_INPUT_SCHEMA}", got "${String(raw.schema)}"`);
  }
  if (!isObj(raw.factsShape) || Object.keys(raw.factsShape).length === 0) {
    throw new SpecError('E_SCHEMA', 'factsShape must be a non-empty object');
  }
  for (const [field, ty] of Object.entries(raw.factsShape)) {
    if (!IDENT_RE.test(field)) throw new SpecError('E_SCHEMA', `factsShape: illegal field name "${field}"`);
    if (!FACT_TYPES.includes(ty)) throw new SpecError('E_SCHEMA', `factsShape.${field}: type "${String(ty)}" not in closed set {${FACT_TYPES.join(', ')}}`);
  }

  if (!Array.isArray(raw.specs) || raw.specs.length === 0) {
    throw new SpecError('E_SCHEMA', 'specs must be a non-empty array');
  }
  const byId = new Map();
  const judgmentIds = new Set();
  const stepIds = new Set();
  for (const spec of raw.specs) {
    if (!isObj(spec)) throw new SpecError('E_SCHEMA', 'specs entries must be objects');
    if (!SPEC_KINDS.includes(spec.kind)) throw new SpecError('E_SCHEMA', `specs[].kind "${String(spec.kind)}" not in closed set {${SPEC_KINDS.join(', ')}}`);
    if (typeof spec.id !== 'string' || !spec.id) throw new SpecError('E_SCHEMA', 'specs[].id must be a non-empty string');
    if (byId.has(spec.id)) throw new SpecError('E_DUP_ID', `duplicate spec id "${spec.id}"`);
    byId.set(spec.id, spec);
    if (spec.kind === 'judgment') judgmentIds.add(spec.id);
    if (spec.kind === 'step') stepIds.add(spec.id);
  }

  const entries = [];
  for (const spec of raw.specs) {
    const label = `specs[${spec.id}]`;
    validateSourceRef(spec.source, label);
    const entry = { id: spec.id, kind: spec.kind, source: { ...spec.source } };

    if (spec.kind === 'step') {
      assertClosedKeys(spec, STEP_KEYS, label, 'E_SCHEMA');
      entry.requires = parseClauseList(spec.requires, `${label}.requires`, judgmentIds);
      entry.ensures = parseClauseList(spec.ensures, `${label}.ensures`, judgmentIds);
      if (!Array.isArray(spec.next)) throw new SpecError('E_SCHEMA', `${label}.next must be an array`);
      for (const nid of spec.next) {
        if (typeof nid !== 'string' || !stepIds.has(nid)) {
          throw new SpecError('E_STEP_DANGLING', `${label}.next: step "${String(nid)}" does not exist`);
        }
      }
      entry.next = [...spec.next];
    } else if (spec.kind === 'judgment') {
      assertClosedKeys(spec, JUDGMENT_KEYS, label, 'E_SCHEMA');
      if (typeof spec.subject !== 'string' || !spec.subject) throw new SpecError('E_SCHEMA', `${label}.subject must be a non-empty string`);
      entry.subject = spec.subject;
      entry.invariant = parseSpecExpression(requireString(spec.invariant, `${label}.invariant`), `${label}.invariant`);
      if (spec.gate !== undefined) {
        assertClosedKeys(spec.gate, GATE_KEYS, `${label}.gate`, 'E_SCHEMA');
        entry.gate = {
          on: parseSpecExpression(requireString(spec.gate.on, `${label}.gate.on`), `${label}.gate.on`),
          then: validateBranch(spec.gate.then, `${label}.gate.then`, judgmentIds),
          else: validateBranch(spec.gate.else, `${label}.gate.else`, judgmentIds),
        };
      }
    } else {
      assertClosedKeys(spec, INVARIANT_KEYS, label, 'E_SCHEMA');
      if (typeof spec.subject !== 'string' || !spec.subject) throw new SpecError('E_SCHEMA', `${label}.subject must be a non-empty string`);
      entry.subject = spec.subject;
      entry.assert = parseSpecExpression(requireString(spec.assert, `${label}.assert`), `${label}.assert`);
      if (spec.aggregates !== undefined) validateAggregates(spec.aggregates, raw.factsShape, label);
      entry.aggregates = spec.aggregates === undefined ? {} : { ...spec.aggregates };
    }
    entries.push(entry);
  }

  // step next 拓扑无环（白/灰路径 DFS）。
  const color = new Map();
  const visit = (id) => {
    const c = color.get(id);
    if (c === 1) throw new SpecError('E_STEP_CYCLE', `step next-edges form a cycle at "${id}"`);
    if (c === 2) return;
    color.set(id, 1);
    const spec = byId.get(id);
    for (const nid of spec.next) visit(nid);
    color.set(id, 2);
  };
  for (const id of stepIds) visit(id);

  // judgment gate 互引环检测（WI10 hardening，D4）：gate.then/else 与 step
  // requires/ensures 的 judgment: 引用构成的有向图，白/灰 DFS（沿 E_STEP_CYCLE 先例），
  // 命中环（含单 judgment 自引）即 E_GATE_CYCLE 校验层拒绝。
  const gateEdges = new Map();
  for (const id of [...judgmentIds, ...stepIds]) {
    const spec = byId.get(id);
    const outs = [];
    if (spec.kind === 'judgment' && spec.gate) outs.push(...spec.gate.then, ...spec.gate.else);
    if (spec.kind === 'step') {
      for (const clause of [...spec.requires, ...spec.ensures]) {
        if (clause.judgment) outs.push(clause.judgment);
      }
    }
    gateEdges.set(id, outs);
  }
  const jcolor = new Map();
  const visitGate = (id) => {
    const c = jcolor.get(id);
    if (c === 1) throw new SpecError('E_GATE_CYCLE', `judgment gate reference graph forms a cycle at "${id}"`);
    if (c === 2) return;
    jcolor.set(id, 1);
    for (const nid of gateEdges.get(id)) visitGate(nid);
    jcolor.set(id, 2);
  };
  for (const id of [...judgmentIds, ...stepIds]) visitGate(id);

  let traceFacts = null;
  if (raw.traceFacts !== undefined) {
    traceFacts = validateTraceFacts(raw.traceFacts);
  }

  return { schema: SPEC_INPUT_SCHEMA, factsShape: { ...raw.factsShape }, traceFacts, entries };
}

function requireString(v, label) {
  if (typeof v !== 'string' || !v) throw new SpecError('E_SCHEMA', `${label} must be a non-empty string`);
  return v;
}

// requires/ensures 判别式双形态（D3 逐字）：字符串以 `judgment:` 前缀开头 → judgment id
// 引用（引用必须存在，否则 E_REF_INVALID）；否则整串视为表达式（parseExpression，
// 禁函数调用，失败 E_UNSUPPORTED_EXPR）。
function parseClauseList(list, label, judgmentIds) {
  if (!Array.isArray(list)) throw new SpecError('E_SCHEMA', `${label} must be an array`);
  return list.map((clause, i) => {
    const cl = `${label}[${i}]`;
    if (typeof clause !== 'string' || !clause) throw new SpecError('E_SCHEMA', `${cl} must be a non-empty string`);
    if (clause.startsWith(JUDGMENT_REF_PREFIX)) {
      const ref = clause.slice(JUDGMENT_REF_PREFIX.length);
      if (!judgmentIds.has(ref)) throw new SpecError('E_REF_INVALID', `${cl}: judgment "${ref}" does not exist`);
      return { judgment: ref };
    }
    return { expr: parseSpecExpression(clause, cl) };
  });
}

function validateBranch(branch, label, judgmentIds) {
  if (!Array.isArray(branch) || branch.length === 0) {
    throw new SpecError('E_GATE_UNDECIDABLE', `${label}: gate branch must be a non-empty array of judgment references`);
  }
  return branch.map((ref, i) => {
    if (typeof ref !== 'string' || !judgmentIds.has(ref)) {
      throw new SpecError('E_REF_INVALID', `${label}[${i}]: judgment "${String(ref)}" does not exist`);
    }
    return ref;
  });
}

// traceFacts 侧信道（D5/WI10 D2）：source 封闭集 'synthetic' | 'wi23-manifest'；steps 条目形状与
// runtime-trace-v1 的 steps 一致（键封闭、expectedKind ∈ fsm-lib STEP_KINDS 六类、
// guardEvalResult 必须布尔、transitionId/guardEvalResult 可缺省）。
function validateTraceFacts(tf) {
  assertClosedKeys(tf, TRACE_FACTS_KEYS, 'traceFacts', 'E_SCHEMA');
  if (!TRACE_SOURCE_VALUES.includes(tf.source)) {
    throw new SpecError('E_TRACE_INVALID', `traceFacts.source "${String(tf.source)}" not in closed set {${TRACE_SOURCE_VALUES.join(', ')}}`);
  }
  if (!Array.isArray(tf.steps)) throw new SpecError('E_TRACE_INVALID', 'traceFacts.steps must be an array');
  validateTraceSteps(tf.steps);
  let aggregates = {};
  if (tf.aggregates !== undefined) {
    if (!isObj(tf.aggregates)) throw new SpecError('E_TRACE_INVALID', 'traceFacts.aggregates must be an object');
    for (const [name, field] of Object.entries(tf.aggregates)) {
      if (!IDENT_RE.test(name)) throw new SpecError('E_TRACE_INVALID', `traceFacts.aggregates: illegal name "${name}"`);
      if (!TRACE_NUMERIC_FIELDS.includes(field)) {
        throw new SpecError('E_AGG_NON_PROJECTABLE', `traceFacts.aggregates.${name}: projected field "${field}" is not a numeric projection`);
      }
    }
    aggregates = { ...tf.aggregates };
  }
  return { source: tf.source, steps: tf.steps, aggregates };
}

/** projectTraceFacts 输入形状校验（封闭键 + 六类 expectedKind + 布尔 guardEvalResult）。 */
function validateTraceSteps(steps) {
  if (!Array.isArray(steps)) throw new SpecError('E_TRACE_INVALID', 'trace steps must be an array');
  steps.forEach((step, i) => {
    const label = `traceFacts.steps[${i}]`;
    if (!isObj(step)) throw new SpecError('E_TRACE_INVALID', `${label} must be an object`);
    // 封闭键手工断言（E_TRACE_INVALID 不在 semantic-core 全局码表内，不走 assertClosedKeys）。
    const extra = Object.keys(step).filter((k) => !TRACE_STEP_KEYS.includes(k));
    if (extra.length) throw new SpecError('E_TRACE_INVALID', `${label} closed-key violation: ${extra.sort(compareUtf8).join(', ')}`);
    for (const k of ['state', 'event', 'expectedKind']) {
      if (typeof step[k] !== 'string' || !step[k]) throw new SpecError('E_TRACE_INVALID', `${label}.${k} must be a non-empty string`);
    }
    if (!TRACE_STEP_KINDS.includes(step.expectedKind)) {
      throw new SpecError('E_TRACE_INVALID', `${label}.expectedKind "${step.expectedKind}" not in closed set {${TRACE_STEP_KINDS.join(', ')}}`);
    }
    if (step.guardEvalResult !== undefined && typeof step.guardEvalResult !== 'boolean') {
      throw new SpecError('E_TRACE_INVALID', `${label}.guardEvalResult must be a boolean`);
    }
  });
}

/* ─────────────────────── Phase 3: trace 接口预留（D5） ─────────────────────── */

/**
 * projectTraceFacts(steps) — runtime-trace-v1 steps 数组 → 事实环境（纯函数）。
 * 投影：状态谓词字段（lastState/lastEvent/hasGuardFailure）+ 步计数聚合（步数、
 * 各 expectedKind 分类计数、guard 通过/失败计数）。
 * WI10 对接点（D5 逐字）：真实 wi23-trace-manifest-v1 由只读 reader
 * tools/fsm-lib/runtime-trace-manifest.mjs 取 stepTraces 后调本函数投影，
 * 本工具不新增任何 manifest 解析实现；WI9 仅接 synthetic 封闭集。
 */
export function projectTraceFacts(steps) {
  validateTraceSteps(steps);
  const counts = {
    stepCount: 0, transitionCount: 0, ignoredCount: 0, guardErrorCount: 0,
    stepErrorCount: 0, guardPassCount: 0, guardFailCount: 0,
  };
  let lastState = '';
  let lastEvent = '';
  let hasGuardFailure = false;
  for (const step of steps) {
    counts.stepCount += 1;
    if (step.expectedKind === 'transition') counts.transitionCount += 1;
    else if (step.expectedKind === 'ignored') counts.ignoredCount += 1;
    else if (step.expectedKind === 'guard-error') counts.guardErrorCount += 1;
    else counts.stepErrorCount += 1;
    if (step.guardEvalResult === true) counts.guardPassCount += 1;
    if (step.guardEvalResult === false) { counts.guardFailCount += 1; hasGuardFailure = true; }
    lastState = step.state;
    lastEvent = step.event;
  }
  return { ...counts, lastState, lastEvent, hasGuardFailure };
}

/* ────────────────────────── Phase 2: spec-verdict-v1 judge ────────────────────────── */

const toRatLiteral = (v) => {
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new SpecError('E_FACT_SHAPE_MISMATCH', `bigint fact must be a safe integer or numeric string, got ${v}`);
    return { str: String(v), ratV: rat(BigInt(v)) };
  }
  if (typeof v === 'string' && /^-?[0-9]+$/.test(v)) return { str: v, ratV: rat(BigInt(v)) };
  if (typeof v === 'string' && /^-?[0-9]+\.[0-9]+$/.test(v)) return { str: v, ratV: ratFromLiteral('decimal', v) };
  throw new SpecError('E_FACT_SHAPE_MISMATCH', `bigint fact must be an integer or decimal string, got ${JSON.stringify(v)}`);
};

// facts 输入期形状检查（D2 第二拒绝边界）：factsShape 声明的字段必须存在且类型匹配；
// bigint 字段可给标量或标量数组（后者供 aggregates 求和投影）。
function buildEnv(validated, facts) {
  if (!isObj(facts)) throw new SpecError('E_FACTS_INVALID', 'facts must be an object');
  const env = new Map();
  const arrays = new Map();
  for (const [field, ty] of Object.entries(validated.factsShape)) {
    if (!(field in facts)) throw new SpecError('E_FACT_SHAPE_MISMATCH', `facts missing field "${field}" declared in factsShape`);
    const v = facts[field];
    if (ty === 'bigint') {
      if (Array.isArray(v)) {
        if (v.length === 0) throw new SpecError('E_FACT_SHAPE_MISMATCH', `facts.${field}: aggregate array must be non-empty`);
        let sum = rat(0n);
        const items = v.map((item) => {
          const lit = toRatLiteral(item);
          sum = ratAdd(sum, lit.ratV);
          return lit.str;
        });
        arrays.set(field, { sum, items });
      } else {
        const lit = toRatLiteral(v);
        env.set(field, { k: 'num', r: lit.ratV });
      }
    } else if (ty === 'string') {
      if (typeof v !== 'string') throw new SpecError('E_FACT_SHAPE_MISMATCH', `facts.${field} must be a string`);
      env.set(field, { k: 'str', s: v });
    } else {
      if (typeof v !== 'boolean') throw new SpecError('E_FACT_SHAPE_MISMATCH', `facts.${field} must be a boolean`);
      env.set(field, { k: 'bool', b: v });
    }
  }
  const extra = Object.keys(facts).filter((k) => !(k in validated.factsShape));
  if (extra.length) throw new SpecError('E_FACT_SHAPE_MISMATCH', `facts has fields not declared in factsShape: ${extra.sort(compareUtf8).join(', ')}`);

  const aggs = new Map();
  for (const entry of validated.entries) {
    if (entry.kind !== 'invariant') continue;
    for (const [name, field] of Object.entries(entry.aggregates)) {
      if (!arrays.has(field)) throw new SpecError('E_FACT_SHAPE_MISMATCH', `aggregates.${name}: facts.${field} must be an array for sum projection`);
      aggs.set(name, { k: 'num', r: arrays.get(field).sum });
    }
  }
  if (validated.traceFacts) {
    const proj = projectTraceFacts(validated.traceFacts.steps);
    for (const [name, field] of Object.entries(validated.traceFacts.aggregates)) {
      if (!(field in proj)) throw new SpecError('E_AGG_NON_PROJECTABLE', `traceFacts.aggregates.${name}: projection field "${field}" missing`);
      aggs.set(name, { k: 'num', r: rat(BigInt(proj[field])) });
    }
    for (const [field, value] of Object.entries(proj)) {
      if (typeof value === 'number') env.set(field, { k: 'num', r: rat(BigInt(value)) });
      else if (typeof value === 'boolean') env.set(field, { k: 'bool', b: value });
      else env.set(field, { k: 'str', s: value });
    }
  }
  // trace 投影字段可同时作为标量 ref 使用（步计数等数值字段）。
  for (const [name, v] of aggs) if (!env.has(name)) env.set(name, v);
  return { env, aggs, arrays };
}

// 受限表达式求值：typed AST → tagged 值（num=精确有理数 / str / bool）。纯求值，无宿主调用。
function evalAst(node, env, aggs) {
  const lookup = (name) => {
    if (env.has(name)) return env.get(name);
    if (aggs.has(name)) return aggs.get(name);
    const e = new Error(`unbound fact "${name}"`);
    e.code = 'unbound-fact';
    throw e;
  };
  const num = (v) => {
    if (v.k !== 'num') { const e = new Error('expected numeric value'); e.code = 'expression-error'; throw e; }
    return v.r;
  };
  const bool = (v) => {
    if (v.k !== 'bool') { const e = new Error('expected boolean value'); e.code = 'expression-error'; throw e; }
    return v.b;
  };
  switch (node.kind) {
    case 'lit': {
      if (node.token === 'INT') return { k: 'num', r: rat(BigInt(node.value)) };
      if (node.token === 'DECIMAL') return { k: 'num', r: ratFromLiteral('decimal', node.value) };
      if (node.token === 'BOOL') return { k: 'bool', b: node.value };
      return { k: 'str', s: String(node.value) };
    }
    case 'ref': return lookup(node.name);
    case 'un': {
      const arg = evalAst(node.arg, env, aggs);
      if (node.op === '!') return { k: 'bool', b: !bool(arg) };
      return { k: 'num', r: rat(-num(arg).n, num(arg).d) };
    }
    case 'bin': {
      const op = node.op;
      if (op === '&&') return { k: 'bool', b: bool(evalAst(node.left, env, aggs)) && bool(evalAst(node.right, env, aggs)) };
      if (op === '||') return { k: 'bool', b: bool(evalAst(node.left, env, aggs)) || bool(evalAst(node.right, env, aggs)) };
      const l = evalAst(node.left, env, aggs);
      const r = evalAst(node.right, env, aggs);
      if (op === '+' || op === '-' || op === '*' || op === '/' || op === '%') {
        const a = num(l); const b = num(r);
        const res = op === '+' ? ratAdd(a, b) : op === '-' ? ratSub(a, b)
          : op === '*' ? ratMul(a, b) : op === '/' ? ratDiv(a, b) : ratMod(a, b);
        return { k: 'num', r: res };
      }
      if (op === '==' || op === '!=') {
        const eq = l.k === r.k && (l.k === 'num' ? ratCmp(l.r, r.r) === 0 : l.k === 'bool' ? l.b === r.b : l.s === r.s);
        return { k: 'bool', b: op === '==' ? eq : !eq };
      }
      // < <= > >=：数值走 ratCmp 精确比较；字符串走 UTF-8 字典序；跨类即运行期错误。
      let c;
      if (l.k === 'num' && r.k === 'num') c = ratCmp(l.r, r.r);
      else if (l.k === 'str' && r.k === 'str') c = compareUtf8(l.s, r.s);
      else { const e = new Error(`cannot order ${l.k} vs ${r.k}`); e.code = 'expression-error'; throw e; }
      const out = op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
      return { k: 'bool', b: out };
    }
    default: {
      const e = new Error(`unsupported AST node "${String(node?.kind)}"`);
      e.code = 'expression-error';
      throw e;
    }
  }
}

const tryBool = (ast, built) => {
  try {
    const v = evalAst(ast, built.env, built.aggs);
    if (v.k !== 'bool') return { err: 'expression-error' };
    return { value: v.b };
  } catch (e) {
    return { err: SPEC_REASONS.includes(e.code) ? e.code : 'expression-error' };
  }
};

// 单条判定：真 SATISFIED / 假 VIOLATED（witness=反例事实环境）/ 运行期不可证 UNPROVABLE。
function judgeExpression(ast, built) {
  const r = tryBool(ast, built);
  if (r.err) return { verdict: 'UNPROVABLE', reason: r.err, witness: null };
  if (r.value) return { verdict: 'SATISFIED', reason: 'expression-true', witness: null };
  return { verdict: 'VIOLATED', reason: 'counterexample-found', witness: { facts: witnessFacts(built) } };
}

// witness 事实环境：factsShape 标量字面量 + 聚合投影值（ratKey 精确有理数），
// 可独立重放（replaySpecWitness 对 witness 事实复算得同 verdict）。
function witnessFacts(built) {
  const facts = {};
  const raw = built.rawFacts;
  for (const field of Object.keys(raw)) {
    const v = raw[field];
    facts[field] = Array.isArray(v) ? [...v] : v;
  }
  for (const [name, v] of built.aggs) facts[name] = ratKey(v.r);
  return facts;
}

function combineVerdicts(results) {
  if (results.some((r) => r.verdict === 'VIOLATED')) {
    const violated = results.find((r) => r.verdict === 'VIOLATED');
    return { verdict: 'VIOLATED', reason: violated.reason, witness: violated.witness };
  }
  if (results.every((r) => r.verdict === 'SATISFIED')) {
    return { verdict: 'SATISFIED', reason: 'expression-true', witness: null };
  }
  return { verdict: 'UNPROVABLE', reason: results[0].reason, witness: null };
}

function judgeEntry(entry, built, entryById, seen = new Set()) {
  if (entry.kind === 'invariant') return judgeExpression(entry.assert, built);
  if (entry.kind === 'judgment') {
    if (entry.gate) {
      const g = tryBool(entry.gate.on, built);
      if (g.err || g.value === undefined) return { verdict: 'UNPROVABLE', reason: 'gate-unreachable-branch', witness: null };
      const branch = g.value ? entry.gate.then : entry.gate.else;
      const results = branch.map((ref) => judgeEntry(entryById.get(ref), built, entryById, new Set([...seen, entry.id])));
      return combineVerdicts(results);
    }
    return judgeExpression(entry.invariant, built);
  }
  // step：requires 全 SATISFIED ∧ ensures 全 SATISFIED（next 不参与判定，拓扑已在校验层保证）。
  const results = [...entry.requires, ...entry.ensures].map((clause) => (
    clause.judgment ? judgeEntry(entryById.get(clause.judgment), built, entryById, new Set([...seen, entry.id]))
      : judgeExpression(clause.expr, built)
  ));
  return combineVerdicts(results);
}

/**
 * judgeSpec(validatedInput, facts) — 每条已入库规约对给定事实输入机械判定。
 * 返回 spec-verdict-v1 封闭键报告：确定性排序（rows 按 id UTF-8 序）、
 * runId = 内容哈希（canonicalJson，无时间戳，沿 mc09 模式）。
 */
export function judgeSpec(validated, facts) {
  const entryById = new Map(validated.entries.map((e) => [e.id, e]));
  const built = { ...buildEnv(validated, facts), rawFacts: facts };
  const rows = validated.entries
    .slice()
    .sort((a, b) => compareUtf8(a.id, b.id))
    .map((entry) => {
      const r = judgeEntry(entry, built, entryById);
      const row = { id: entry.id, kind: entry.kind, verdict: r.verdict, reason: r.reason, witness: r.witness };
      assertClosedKeys(row, ROW_KEYS, 'row', 'E_SCHEMA');
      return row;
    });
  const summary = {
    total: rows.length,
    satisfied: rows.filter((r) => r.verdict === 'SATISFIED').length,
    violated: rows.filter((r) => r.verdict === 'VIOLATED').length,
    unprovable: rows.filter((r) => r.verdict === 'UNPROVABLE').length,
    witnessCount: rows.filter((r) => r.witness !== null).length,
  };
  const payload = { schema: SPEC_REPORT_SCHEMA, specs: rows, summary };
  const report = { ...payload, runId: sha256(canonicalJson(payload)) };
  assertClosedKeys(report, REPORT_KEYS, 'report', 'E_SCHEMA');
  assertClosedKeys(summary, SUMMARY_KEYS, 'summary', 'E_SCHEMA');
  return report;
}

/**
 * witness 独立重放（spec-verdict-v1 结构自实现，D1②）：对 witness.facts 复算该条规约，
 * 必须得到与 row 一致的 verdict；witness=null 的行重放不适用（返回 null）。
 */
export function replaySpecWitness(validated, row) {
  if (row.verdict !== 'VIOLATED' || !row.witness) return null;
  const entry = validated.entries.find((e) => e.id === row.id);
  if (!entry) return null;
  const rebuilt = rebuildFromWitness(validated, row.witness.facts);
  const r = judgeEntry(entry, rebuilt, new Map(validated.entries.map((e) => [e.id, e])));
  return { verdict: r.verdict, match: r.verdict === row.verdict };
}

function rebuildFromWitness(validated, witnessFactsObj) {
  const facts = {};
  const aggs = new Map();
  for (const [k, v] of Object.entries(witnessFactsObj)) {
    if (validated.factsShape[k]) {
      if (Array.isArray(v)) {
        // 聚合字段：witness 落的是原始数组，重放时重投影求和。
        let sum = rat(0n);
        for (const item of v) sum = ratAdd(sum, toRatLiteral(item).ratV);
        aggs.set(k, { k: 'num', r: sum });
      } else {
        facts[k] = v;
      }
    } else {
      aggs.set(k, { k: 'num', r: (typeof v === 'string' && v.includes('/')) ? { n: BigInt(v.split('/')[0]), d: BigInt(v.split('/')[1]) } : rat(BigInt(v)) });
    }
  }
  const env = new Map();
  for (const [field, ty] of Object.entries(validated.factsShape)) {
    if (!(field in facts)) continue; // 数组聚合字段不进标量环境（已在 aggs 重投影）。
    const v = facts[field];
    if (ty === 'bigint') env.set(field, { k: 'num', r: toRatLiteral(v).ratV });
    else if (ty === 'string') env.set(field, { k: 'str', s: v });
    else env.set(field, { k: 'bool', b: v });
  }
  return { env, aggs, rawFacts: facts };
}

/* ─────────────────────────────────── CLI ─────────────────────────────────── */

async function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const input = arg('input');
  const factsPath = arg('facts');
  if (!input || !factsPath || argv.includes('--help')) {
    console.error('usage: node tools/spec-obligations.mjs --input <spec-input-v1.json> --facts <facts.json>');
    return 2;
  }
  const { readFile } = await import('node:fs/promises');
  const rawSpec = JSON.parse(await readFile(path.resolve(input), 'utf8'));
  const rawFacts = JSON.parse(await readFile(path.resolve(factsPath), 'utf8'));
  try {
    const validated = validateSpecInput(rawSpec);
    const report = judgeSpec(validated, rawFacts);
    process.stdout.write(`${canonicalJson(report)}\n`);
    return 0;
  } catch (e) {
    if (e instanceof SpecError) {
      console.error(`${e.code}: ${e.message}`);
      return e.exit;
    }
    throw e;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (e) => { console.error(e); process.exitCode = 1; },
  );
}
