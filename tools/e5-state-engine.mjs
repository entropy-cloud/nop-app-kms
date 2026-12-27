#!/usr/bin/env node
/**
 * e5-state-engine.mjs — E5 状态轴四向一致与 FSM↔UI/Java 对账引擎（M4-WI8，只读，确定性）。
 *
 * 设计基准：docs/design/nop-dsl-semantic-analysis.md §5 E5 前两条 (输入原语, 泛型算法, 输出四值判定)
 * 与 §6 判定与证据契约；plan docs/plans/dsl-semantic-analysis/2026-12-28-0220-wi8-e5-state-plan.md。
 *
 * 三条规则（输入原语 → 泛型算法 → 四值 verdict）：
 *   R1 状态域四向一致 (P2.Domain × P6.State/Transition/Event)：对每个 (entity, stateProp)：
 *       dict 值域（p2.fieldDomains.dict → committed dict.yaml options；p2.stateValueDomains 提供
 *       stateValueType 面）/ FSM states 声明集 / xbiz 事件集（自 p6.transitions 事件通道 +
 *       committed transition event 字面派生——p6.events 为空数组，事件 SubjectId 在
 *       transition.eventSubject，评审 #review-r1-...-1-2a265668 非阻塞观察）/ UI visibleOn admits 集。
 *       违规方向：FSM state ∉ dict、UI admit ∉ dict、UI admit ∉ FSM states → violated witness；
 *       dict ⊇ FSM 超集方向登记 measured 差集（声明域是上界，不判 violated）。
 *       stateValueType 等值规则委托 fsm-lib convertStateValue；ignoreUnknownTransition=true 模型
 *       退出严格事件交付判定（登记 disposition，不静默跳过）。
 *   R2 迁移可达与来源态相容 (P6.Transition × StatePredicate)：UI admits ⊆ 该事件 transition 的
 *       source-state 集（经 fsm-lib step 事件交付探测；无迁移 = violated witness）；
 *       <when> 中 `entity.<field>` ∈ 绑定实体 P1.Field；step/matchSimplePattern/convertStateValue/
 *       normalizeModel 全部委托 tools/fsm-lib/semantics.mjs，不复制实现。
 *   R3 手写 vs 生成 FSM 对账 + Java 矩阵差分 (P6 × 同实体多声明)：同实体多状态机的
 *       stateProp/states/transitions 集差（sal-approval approveStatus vs 生成
 *       ErpSalOrderApprovalStateMachine docStatus = 预期 violated witness，实测复核不预判）；
 *       Java *StateMachine.java assertCan<X>/<X>TargetStatus/transitions() 字面常量 vs
 *       .fsm.xml <transition event> 矩阵差分（方法名→事件映射 heuristic 标注；常量经 committed
 *       constants 注册表解析；反射/动态构造 unprovable；常量不可解析 unprovable）。
 *
 * MC-06 交叉对账：analyzed/erp-model/consistency-report.json 当前口径 107/424/0 与本引擎 R1
 * 结果对账登记；roadmap 历史口径 237/101 与 Java 宽口径 244 双口径留痕，不洗数。
 *
 * 判定契约（§6）：四值封闭 verdict proved|violated|unprovable|skipped；violated 必带可重放 witness
 * {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness；epistemic 封闭
 * 四类 measured|heuristic|judged|proved；no-hit 不推 absent。
 *
 * ERP 读取：committed-only，钉定 --erp-commit（默认 c889aab2f），全部内容经 git show/ls-tree；
 * 记录 erpHeadObserved（只记录不采用），与 revisionRef 不同则登记 unprovable(head-divergence)
 * （WI4-WI7 先例）。analyzed/ 只读。输出仅 tools/data/dsl-semantic-view/ 或 _tmp/；
 * `--out` 含 `analyzed` 路径段拒绝（exit 2，零写入）。
 *
 * 确定性：键排序（stableStringify）、无时钟戳、runId = 输入内容哈希、同输入重跑逐字节一致。
 *
 * CLI:
 *   node tools/e5-state-engine.mjs --erp-root <dir> --schema-root <dir> --out <file>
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
import { parseXmlLoose } from './xml-loose.mjs';
import { convertStateValue, matchSimplePattern, normalizeModel, step } from './fsm-lib/semantics.mjs';

export const E5_VERDICTS_KIND = 'e5-state-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M4-WI8';
export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const EPISTEMIC_CLOSED = Object.freeze(['measured', 'heuristic', 'judged', 'proved']);

const PROGRAM = 'e5-state-engine';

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

const byKey = (a, b) => {
  const ka = `${a.subjectId}|${a.file}|${String(a.line).padStart(8)}|${a.model ?? ''}`;
  const kb = `${b.subjectId}|${b.file}|${String(b.line).padStart(8)}|${b.model ?? ''}`;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

const sortedUnique = (xs) => [...new Set(xs)].sort(compareUtf8);

// -------- verdict 纪律（e1-e4 范式） --------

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
    if (w.trace === undefined || w.trace === null || String(w.trace) === '') {
      throw new Error(`${entry.ruleId}: violated witness missing replayable trace`);
    }
  }
  for (const bucket of ['unprovable', 'skipped']) {
    for (const u of entry[bucket]) {
      if (!u.reason || typeof u.reason !== 'string') {
        throw new Error(`${entry.ruleId}: ${bucket} entry missing closed reason`);
      }
      for (const k of ['subjectId', 'file', 'line', 'trace']) {
        if (u[k] !== undefined) throw new Error(`${entry.ruleId}: ${bucket} entry must not carry ${k}`);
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

// -------- committed FSM 解析（→ fsm-lib normalizeModel data 形态；语义全部委托 fsm-lib） --------

const elements = (node, tag) => node.elements().filter((e) => e.tag === tag);

function convertStateNode(el) {
  const raw = {};
  if (el.attr('stateValue') != null) raw.stateValue = el.attr('stateValue');
  if (el.attr('final') === 'true') raw.final = true;
  if (el.attr('initial') != null) raw.initial = el.attr('initial');
  if (el.attr('onDone') != null) raw.onDone = el.attr('onDone');
  if (el.attr('onError') != null) raw.onError = el.attr('onError');
  const transitions = elements(el, 'transition');
  if (transitions.length) {
    const t = {};
    for (const tr of transitions) {
      const tid = tr.attr('id') ?? `t${tr.line}`;
      const entry = {};
      if (tr.attr('event') != null) entry.event = tr.attr('event');
      if (tr.attr('target') != null) entry.target = tr.attr('target');
      const when = elements(tr, 'when')[0];
      if (when) entry.when = when.texts().trim();
      t[tid] = entry;
    }
    raw.transition = t;
  }
  const subs = elements(el, 'state');
  if (subs.length) {
    const s = {};
    for (const sub of subs) s[String(sub.attr('id'))] = convertStateNode(sub);
    raw.state = s;
  }
  return raw;
}

/**
 * parseFsmCommitted(text) — committed .fsm.xml → 声明面。
 * 返回 { stateMachineId, stateProp, stateValueType, ignoreUnknownTransition, entityVarType,
 *        initial, states:[{id,line,stateValue,final}], transitions:[{id,from,event,target,when,line}],
 *        data (fsm-lib normalizeModel 输入), compositeStateIds, rootLine }
 */
export function parseFsmCommitted(text) {
  const root = parseXmlLoose(text);
  if (root.tag !== 'state-machine') throw new Error(`expected state-machine root, got ${root.tag}`);
  const entityVar = elements(root, 'var').find((v) => v.attr('name') === 'entity');
  const states = [];
  const transitions = [];
  const compositeStateIds = [];
  const walk = (el, parentFull) => {
    const id = String(el.attr('id'));
    const full = parentFull == null ? id : `${parentFull}/${id}`;
    const subs = elements(el, 'state');
    if (subs.length) compositeStateIds.push(full);
    states.push({
      id, full, line: el.line,
      stateValue: el.attr('stateValue') != null ? el.attr('stateValue') : id,
      final: el.attr('final') === 'true',
    });
    for (const tr of elements(el, 'transition')) {
      const when = elements(tr, 'when')[0];
      transitions.push({
        id: tr.attr('id') ?? `t${tr.line}`,
        from: id, fromFull: full,
        event: tr.attr('event') ?? null,
        target: tr.attr('target') ?? null,
        when: when ? when.texts().trim() : null,
        line: tr.line,
      });
    }
    for (const sub of subs) walk(sub, full);
  };
  for (const st of elements(root, 'state')) walk(st, null);
  const data = { state: {} };
  if (root.attr('stateValueType') != null) data.stateValueType = root.attr('stateValueType');
  if (root.attr('ignoreUnknownTransition') != null) data.ignoreUnknownTransition = root.attr('ignoreUnknownTransition') === 'true';
  for (const st of elements(root, 'state')) data.state[String(st.attr('id'))] = convertStateNode(st);
  return {
    stateMachineId: null, // 由调用方按文件名补
    stateProp: root.attr('stateProp') ?? null,
    stateValueType: root.attr('stateValueType') ?? null,
    ignoreUnknownTransition: root.attr('ignoreUnknownTransition') === 'true',
    entityVarType: entityVar?.attr('type') ?? null,
    entityVarMandatory: entityVar?.attr('mandatory') === 'true',
    initial: root.attr('initial') ?? null,
    states, transitions, compositeStateIds, data,
    rootLine: root.line ?? 1,
  };
}

// -------- UI visibleOn 谓词（字面层解析；复杂表达式 unprovable(unsupported-expression)） --------

const CLAUSE_RE = /^([A-Za-z0-9_.]+)\s*(===|==|!==|!=)\s*'([^']*)'$/;

/**
 * parseVisibleOnPredicate(exprText) — `${...}` 字面层谓词解析。
 * 仅支持顶层 `||` 连接的同字段字面量等值子句；== / === → admits，!= / !== → excludes；
 * 其他形态（&&、函数、非字面量比较、多字段）→ { kind:'unsupported' }。
 */
export function parseVisibleOnPredicate(exprText) {
  const inner = String(exprText).trim().replace(/^\$\{/, '').replace(/\}$/, '').trim();
  const clauses = inner.split('||').map((c) => c.trim()).filter(Boolean);
  const admits = [];
  const excludes = [];
  let field = null;
  for (const c of clauses) {
    const m = c.match(CLAUSE_RE);
    if (!m) return { kind: 'unsupported', expr: inner };
    const f = m[1];
    if (field == null) field = f;
    else if (field !== f) return { kind: 'unsupported', expr: inner };
    if (m[2] === '==' || m[2] === '===') admits.push(m[3]);
    else excludes.push(m[3]);
  }
  if (field == null) return { kind: 'unsupported', expr: inner };
  return { kind: 'literal', field, admits: sortedUnique(admits), excludes: sortedUnique(excludes) };
}

const MUTATION_RE = /@mutation:([A-Za-z0-9_]+)__([A-Za-z0-9_]+)/;
const PAGE_ENTITY_RE = /_vfs\/erp\/[a-z0-9-]+\/pages\/([A-Za-z0-9_]+)\/\1\.view\.xml$/;

function walkUiElements(node, visit) {
  visit(node);
  for (const c of node.elements()) walkUiElements(c, visit);
}

/**
 * collectUiActions(viewText, filePath) — committed view.xml UI 按钮面。
 * 返回 { actions:[{event, eventEntity, field, admits, excludes, line, supported}],
 *        unsupported:[{expr,line}] }。visibleOn 支持子元素 <visibleOn> 与同名属性两种形态。
 */
export function collectUiActions(viewText, filePath) {
  const root = parseXmlLoose(viewText);
  const actions = [];
  const unsupported = [];
  walkUiElements(root, (el) => {
    const visEl = elements(el, 'visibleOn')[0];
    const visAttr = el.attr('visibleOn');
    if (!visEl && visAttr == null) return;
    const expr = visEl ? visEl.texts().trim() : String(visAttr);
    const line = visEl ? visEl.line : el.line;
    const parsed = parseVisibleOnPredicate(expr);
    if (parsed.kind !== 'literal') {
      unsupported.push({ expr: String(expr), line: line ?? 1 });
      return;
    }
    let event = null;
    let eventEntity = null;
    const findApi = (n) => {
      for (const c of n.elements()) {
        if (c.tag === 'api') {
          const url = c.attr('url') ?? '';
          const m = url.match(MUTATION_RE);
          if (m) return m;
        }
        const r = findApi(c);
        if (r) return r;
      }
      return null;
    };
    const m = findApi(el);
    if (m) { eventEntity = m[1]; event = m[2]; }
    actions.push({
      event, eventEntity,
      field: parsed.field, admits: parsed.admits, excludes: parsed.excludes,
      line: line ?? 1, supported: true,
    });
  });
  void filePath;
  return { actions, unsupported };
}

// -------- Java *StateMachine 字面矩阵（方法名匹配 heuristic；反射 unprovable） --------

const ASSERT_CAN_RE = /public\s+(?:void|[A-Za-z<>\[\].]+)\s+assertCan([A-Za-z0-9_]+)\s*\(/g;
const TARGET_STATUS_RE = /public\s+[A-Za-z<>\[\].]+\s+([A-Za-z0-9_]+)TargetStatus\s*\(\s*\)/g;
const CONST_REF_RE = /\b([A-Za-z0-9_]+)\.([A-Z][A-Z0-9_]+)\b/g;
const STRING_LIT_RE = /"([^"]*)"/g;
const REFLECTION_RE = /Reflection|getMethod\(|Class\.forName|\.invoke\(/;

function methodBody(text, startIdx) {
  let depth = 0;
  let i = text.indexOf('{', startIdx);
  if (i < 0) return null;
  const begin = i;
  for (; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(begin, i + 1);
    }
  }
  return null;
}

/**
 * parseJavaStateMachine(text) — 字面层 Java 状态机解析（heuristic 方法名匹配面）。
 * 返回 { className, assertCan:[{event,line,body,constRefs}], targetStatus:[{event,line,constRefs}],
 *        transitionsConstRefs, allConstRefs, reflection:boolean }
 */
export function parseJavaStateMachine(text) {
  const className = (text.match(/public\s+class\s+([A-Za-z0-9_]+)/) ?? [])[1] ?? null;
  const collectConstRefs = (body) => {
    const refs = [];
    for (const m of body.matchAll(CONST_REF_RE)) refs.push(`${m[1]}.${m[2]}`);
    return sortedUnique(refs);
  };
  const assertCan = [];
  for (const m of text.matchAll(ASSERT_CAN_RE)) {
    const body = methodBody(text, m.index) ?? '';
    assertCan.push({ event: m[1], line: lineOf(text, m.index), body, constRefs: collectConstRefs(body) });
  }
  const targetStatus = [];
  for (const m of text.matchAll(TARGET_STATUS_RE)) {
    const start = m.index + m[0].length;
    const body = methodBody(text, start) ?? '';
    targetStatus.push({ event: m[1], line: lineOf(text, m.index), body, constRefs: collectConstRefs(body) });
  }
  let transitionsConstRefs = [];
  const tm = text.match(/transitions\s*\(\s*\)/);
  if (tm) {
    const body = methodBody(text, tm.index) ?? '';
    transitionsConstRefs = collectConstRefs(body);
  }
  const allConstRefs = sortedUnique([...collectConstRefs(text)]);
  return {
    className,
    assertCan,
    targetStatus,
    transitionsConstRefs,
    allConstRefs,
    reflection: REFLECTION_RE.test(text),
  };
}

/** buildConstantsRegistry({path: text}) — committed constants 注册表：IDENT = "LIT"。 */
export function buildConstantsRegistry(filesMap) {
  const registry = new Map();
  for (const p of Object.keys(filesMap).sort(compareUtf8)) {
    const text = filesMap[p];
    for (const m of text.matchAll(/\b([A-Z][A-Z0-9_]*)\s*=\s*"([^"]*)"/g)) {
      const key = m[1];
      if (!registry.has(key)) registry.set(key, m[2]);
    }
  }
  return registry;
}

// -------- dict options（committed dict.yaml 字面量扫描；MC-06 为权威，本面仅 R1 消费） --------

export function collectDictOptions(text) {
  // dict.yaml options 字面扫描面：换行缩进 `value: LIT` 与行内 `- code: LIT` 两种缩进形态
  return sortedUnique([
    ...text.matchAll(/^[\t ]+(?:value|code):\s*("?)([^"\s#]+)\1\s*$/gm),
    ...text.matchAll(/^[\t ]+-\s+(?:value|code):\s*("?)([^"\s#]+)\1\s*$/gm),
  ].map((m) => m[2]));
}

// -------- 主构建 --------

function newRule(ruleId, title, epistemic) {
  return {
    ruleId, title, epistemic,
    verdict: null,
    violated: [],
    unprovable: [],
    skipped: [],
    denominator: {},
    measured: {},
    notes: [],
  };
}

function addUnprovable(entry, reason, note) {
  const hit = entry.unprovable.find((u) => u.reason === reason);
  if (hit) { hit.count++; if (note && !hit.notes.includes(note)) hit.notes.push(note); }
  else entry.unprovable.push({ reason, count: 1, notes: note ? [note] : [] });
}

function addSkipped(entry, reason, note) {
  const hit = entry.skipped.find((s) => s.reason === reason);
  if (hit) { hit.count++; if (note && !hit.notes.includes(note)) hit.notes.push(note); }
  else entry.skipped.push({ reason, count: 1, notes: note ? [note] : [] });
}

const shortName = (fqcn) => (fqcn ? (fqcn.split('.').pop() ?? fqcn) : null);

/** 状态字面量等值：双方都经 convertStateValue（fsm-lib 权威）后按 String 相等。 */
function stateLitEqual(a, b, stateValueType) {
  const ca = convertStateValue(a, stateValueType);
  const cb = convertStateValue(b, stateValueType);
  if (ca && typeof ca === 'object' && ca.__error) return false;
  if (cb && typeof cb === 'object' && cb.__error) return false;
  return String(ca) === String(cb);
}

/**
 * buildE5State({ erp, erpCommit, erpHeadObserved, factModel, consistencyReport, stringBindings })
 * — 纯构建（无 IO 之外副作用），确定性。
 */
export function buildE5State({ erp, erpCommit, erpHeadObserved, factModel, consistencyReport, stringBindings }) {
  const revisionRef = erpCommit ?? DEFAULT_ERP_COMMIT;

  // ---- committed 文件面 ----
  const allFiles = erp.listFiles();
  const fsmPaths = allFiles.filter((p) => /state-machines\/.*\.fsm\.xml$/.test(p)).sort(compareUtf8);
  const viewPaths = allFiles.filter((p) => p.endsWith('.view.xml') && p.includes('/_vfs/')).sort(compareUtf8);
  const javaMachinePaths = allFiles.filter((p) => /StateMachine\.java$/.test(p)).sort(compareUtf8);
  const constantsPaths = allFiles.filter((p) => p.endsWith('.java') && /\/constants\//.test(p)).sort(compareUtf8);

  const committedHashes = {};
  const read = (p) => {
    const text = erp.read(p);
    committedHashes[p] = sha256Hex(text);
    return text;
  };
  for (const p of [...fsmPaths, ...constantsPaths]) read(p);
  for (const p of javaMachinePaths) read(p);
  for (const p of viewPaths) read(p);

  // ---- vpath（去 _vfs 前缀）→ committed 全路径 ----
  const vpathToFull = new Map();
  for (const p of allFiles) {
    const i = p.indexOf('/_vfs/');
    if (i >= 0) vpathToFull.set(p.slice(i + 6), p);
  }

  // ---- 事实模型索引 ----
  const fieldDomainsBySubject = new Map((factModel.p2?.fieldDomains ?? []).map((d) => [d.subject, d]));
  const fqcnSet = new Set();
  for (const d of factModel.p2?.fieldDomains ?? []) {
    const m = String(d.subject ?? '').match(/^entity:([^]+?)\.field:/);
    if (m) fqcnSet.add(m[1]);
  }
  const fieldSubjects = new Set((factModel.p1?.fieldDeclarations ?? []).map((f) => f.subject));
  const actionSubjects = new Set((factModel.p1?.actionDeclarations ?? []).map((a) => a.subject));
  const dictDomainDeclaredIn = new Set((factModel.p2?.dictDomains ?? []).map((d) => d.declaredIn));
  const stateValueDomains = factModel.p2?.stateValueDomains ?? [];

  // dict options：仅解析字段 dict 绑定涉及的 dict vpath（dict/<name>.dict.yaml）
  const neededDictNames = sortedUnique(
    (factModel.p2?.fieldDomains ?? []).map((d) => d.dict).filter(Boolean),
  );
  const dictOptions = new Map(); // dict name → { options, file }
  const dictVpathMisses = [];
  for (const name of neededDictNames) {
    const vpath = `dict/${name}.dict.yaml`;
    const full = vpathToFull.get(vpath);
    if (!full) { dictVpathMisses.push(name); continue; }
    dictOptions.set(name, { options: collectDictOptions(erp.read(full)), file: vpath });
    committedHashes[full] = sha256Hex(erp.read(full));
  }

  // ---- committed FSM 解析 ----
  const machines = [];
  for (const p of fsmPaths) {
    const text = erp.read(p);
    const parsed = parseFsmCommitted(text);
    parsed.stateMachineId = p.replace(/.*\//, '').replace(/\.fsm\.xml$/, '');
    parsed.file = p;
    parsed.generated = /generated\//.test(p);
    parsed.text = text;
    // 实体归属候选梯（MC-06 候选族同源口径）：entity var 短名 → 机器名剥 StateMachine
    // → 再剥 Approval / Document / ApprovalDocument 后缀（审批/文档轴与基础实体同实体多机）
    const candidates = [];
    if (parsed.entityVarType && !parsed.entityVarType.includes('.')) {
      candidates.push({ short: parsed.entityVarType, derivation: 'fsm-var-entity' });
    }
    if (parsed.stateMachineId.endsWith('StateMachine')) {
      const base = parsed.stateMachineId.slice(0, -'StateMachine'.length);
      for (const [suffix, derivation] of [['', 'generated-name-strip'], ['Approval', 'strip-approval'], ['Document', 'strip-document'], ['ApprovalDocument', 'strip-approval-document']]) {
        const short = suffix ? (base.endsWith(suffix) ? base.slice(0, -suffix.length) : null) : base;
        if (short) candidates.push({ short, derivation });
      }
    }
    let fqcn = null;
    let derivation = 'unresolved';
    for (const c of candidates) {
      const hits = [...fqcnSet].filter((f) => f.endsWith(`.${c.short}`));
      if (hits.length === 1) { fqcn = hits[0]; derivation = c.derivation; break; }
    }
    parsed.entityFqcn = fqcn;
    parsed.entityFqcnDerivation = fqcn ? derivation : 'unresolved';
    let model = null;
    let modelFindings = [];
    try {
      model = normalizeModel(parsed.data);
      modelFindings = model.findings;
    } catch (e) {
      modelFindings = [{ code: 'normalize-error', where: '/', message: String(e.message ?? e) }];
    }
    parsed.model = model;
    parsed.modelFindings = modelFindings;
    machines.push(parsed);
  }

  // ---- UI 面 ----
  const uiByFile = new Map();
  const uiUnsupported = [];
  for (const p of viewPaths) {
    const { actions, unsupported } = collectUiActions(erp.read(p), p);
    if (actions.length || unsupported.length) uiByFile.set(p, { actions, unsupported });
    for (const u of unsupported) uiUnsupported.push({ file: p, ...u });
  }
  const pageEntityOf = (p) => {
    const m = p.match(PAGE_ENTITY_RE);
    return m ? m[1] : null;
  };

  // UI admits 按 (pageEntityShort, field) 聚合
  const uiAdmits = new Map(); // `${entityShort}|${field}` → [{literals,file,line,event}]
  for (const [p, { actions }] of uiByFile) {
    const entityShort = pageEntityOf(p);
    for (const a of actions) {
      const key = `${entityShort ?? '?'}|${a.field}`;
      if (!uiAdmits.has(key)) uiAdmits.set(key, []);
      uiAdmits.get(key).push({ literals: a.admits, file: p, line: a.line, event: a.event, eventEntity: a.eventEntity });
    }
  }

  // ---- Java constants 解析：constants/ 目录注册表 + 按类名 committed 精确查文件（惰性，只读命中文件） ----
  const constantsMap = {};
  for (const p of constantsPaths) constantsMap[p] = erp.read(p);
  const constRegistry = buildConstantsRegistry(constantsMap);
  const classConstCache = new Map(); // ClassName → registry hit map | null
  const classConsts = (cls) => {
    if (classConstCache.has(cls)) return classConstCache.get(cls);
    const hits = allFiles.filter((p2) => p2.endsWith(`/${cls}.java`)).sort(compareUtf8);
    let out = null;
    if (hits.length > 0) {
      out = {};
      for (const p2 of hits.slice(0, 4)) {
        const text2 = erp.read(p2);
        committedHashes[p2] = sha256Hex(text2);
        for (const mm of text2.matchAll(/\b([A-Z][A-Z0-9_]*)\s*=\s*"([^"]*)"/g)) {
          if (!(mm[1] in out)) out[mm[1]] = mm[2];
        }
      }
    }
    classConstCache.set(cls, out);
    return out;
  };
  const resolveConst = (ref) => {
    const m = ref.match(/([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
    if (!m) return { literal: null, resolved: false };
    if (constRegistry.has(m[2])) return { literal: constRegistry.get(m[2]), resolved: true };
    const cls = classConsts(m[1]);
    if (cls && m[2] in cls) return { literal: cls[m[2]], resolved: true };
    return { literal: null, resolved: false };
  };

  // step 探测统一 guard-open：`<when>` XPL 求值不在本 WI 面（Non-Goals），交付探测按守卫放行假设；
// 带 when 迁移的静态判定面 = 声明存在性 + step 结构语义（fsm-lib 委托），守卫真值不判。
const STEP_PROBE_OPTS = Object.freeze({ guardEval: () => true });

const r1 = newRule('R1-state-domain-four-way', 'P2.Domain × P6.State/Transition/Event × UI admits 四向值域一致', 'measured');
  const r2 = newRule('R2-transition-reachability', 'P6.Transition × StatePredicate 迁移可达与来源态相容（step 委托 fsm-lib）', 'measured');
  const r3 = newRule('R3-fsm-reconciliation-java-matrix', '同实体多 FSM 声明差分 + Java assertCan/TargetStatus/transitions 字面矩阵差分', 'heuristic');
  const rules = [r1, r2, r3];

  // =================================================================
  // R1 — 四向值域一致（dict / FSM states / xbiz 事件 / UI admits）
  // =================================================================

  const machineByKey = new Map(); // `${fqcn}|${stateProp}` → machine[]
  const r1Keys = [];
  let stateValuesChecked = 0;
  let stateValuesOutOfDict = 0;

  const xbizEventSubjects = sortedUnique(
    (factModel.p6?.transitions ?? []).map((t) => t.eventSubject).filter(Boolean),
  );
  const xbizEventMissing = xbizEventSubjects.filter((s) => !actionSubjects.has(s));

  for (const m of machines) {
    if (!m.entityFqcn) {
      addUnprovable(r1, 'fsm-entity-unresolved', `${m.stateMachineId}: entity var 不可解析 (${m.entityVarType ?? 'none'}); no-hit 不推 absent`);
      continue;
    }
    const key = `${m.entityFqcn}|${m.stateProp ?? '?'}`;
    if (!machineByKey.has(key)) machineByKey.set(key, []);
    machineByKey.get(key).push(m);

    const dictValues = [];
    let dictFace = 'missing';
    const fieldDomain = fieldDomainsBySubject.get(`entity:${m.entityFqcn}.field:${m.stateProp}`);
    if (!fieldDomain) {
      r1.violated.push(witness(
        `state-machine:${m.stateMachineId}`, m.file, m.rootLine, 'R1',
        `stateProp "${m.stateProp}" 不是实体 ${m.entityFqcn} 的声明字段（p2.fieldDomains 无 entity:${m.entityFqcn}.field:${m.stateProp}）`,
      ));
    } else if (!fieldDomain.dict) {
      addUnprovable(r1, 'state-field-no-dict-face', `${m.entityFqcn}.${m.stateProp} 无 ext:dict 绑定；dict 面缺席不入域判定（MC-06 fsm-missing-dict 同族口径）`);
    } else {
      const d = dictOptions.get(fieldDomain.dict);
      if (!d) {
        addUnprovable(r1, 'dict-options-unmeasured', `dict "${fieldDomain.dict}" committed 文件缺席`);
      } else {
        dictFace = 'measured';
        dictValues.push(...d.options);
        if (!dictDomainDeclaredIn.has(`vfs:${d.file}`)) {
          addUnprovable(r1, 'dict-domain-face-absent', `dict "${fieldDomain.dict}" 已解析但 p2.dictDomains 无声明条目（vfs:${d.file}）；no-hit 不推 absent`);
        }
      }
    }

    // WI3 声明面交叉：p2.stateValueDomains stateValueType vs committed 根属性漂移
    const svd = stateValueDomains.find((d) => d.subject === `state-machine:${m.stateMachineId}`);
    if (svd && (svd.stateValueType ?? null) !== (m.stateValueType ?? null)) {
      r1.violated.push(witness(
        `state-machine:${m.stateMachineId}`, m.file, m.rootLine, 'R1',
        `committed stateValueType=${m.stateValueType ?? '(absent)'} 与 WI3 p2.stateValueDomains 声明面 ${svd.stateValueType ?? '(absent)'} 漂移（${m.file}:${m.rootLine}）`,
      ));
    }

    // FSM state values（convertStateValue 权威转换）
    const fsmVals = [];
    for (const st of m.states) {
      const converted = convertStateValue(st.stateValue, m.stateValueType);
      if (converted && typeof converted === 'object' && converted.__error) {
        r1.violated.push(witness(
          `entity:${m.entityFqcn}.state:${st.id}`, m.file, st.line, 'R1',
          `stateValue "${st.stateValue}" 经 stateValueType=${m.stateValueType ?? 'STRING'} 转换失败: ${converted.__error}`,
        ));
        continue;
      }
      fsmVals.push(String(converted));
      stateValuesChecked++;
      if (dictFace === 'measured' && !dictValues.some((v) => stateLitEqual(v, st.stateValue, m.stateValueType))) {
        stateValuesOutOfDict++;
        r1.violated.push(witness(
          `entity:${m.entityFqcn}.state:${st.id}`, m.file, st.line, 'R1',
          `FSM state "${st.id}"(value=${String(converted)}) 不在 dict "${fieldDomain.dict}" 值域 [${dictValues.join(', ')}] 内`,
        ));
      }
    }

    // UI admits ⊆ dict 且 ⊆ FSM states
    const uiKey = `${shortName(m.entityFqcn)}|${m.stateProp}`;
    const admitsList = uiAdmits.get(uiKey) ?? [];
    const uiAdmitted = [];
    for (const a of admitsList) {
      for (const lit of a.literals) {
        uiAdmitted.push(lit);
        if (dictFace === 'measured' && !dictValues.some((v) => stateLitEqual(v, lit, m.stateValueType))) {
          r1.violated.push(witness(
            `entity:${m.entityFqcn}.field:${m.stateProp}`, a.file, a.line, 'R1',
            `UI visibleOn admit 字面量 "${lit}" 不在 dict "${fieldDomain.dict}" 值域 [${dictValues.join(', ')}] 内（${a.file}:${a.line} 可重放）`,
          ));
        } else if (!fsmVals.some((v) => stateLitEqual(v, lit, m.stateValueType))) {
          r1.violated.push(witness(
            `entity:${m.entityFqcn}.field:${m.stateProp}`, a.file, a.line, 'R1',
            `UI visibleOn admit "${lit}" 是 FSM ${m.stateMachineId} 未声明的状态值（声明集 [${fsmVals.join(', ')}]）`,
          ));
        }
      }
    }

    r1Keys.push({
      key,
      stateMachine: `state-machine:${m.stateMachineId}`,
      stateProp: m.stateProp,
      stateValueType: m.stateValueType ?? 'STRING',
      dictFace,
      dictValues: sortedUnique(dictValues),
      fsmStates: sortedUnique(fsmVals),
      uiAdmits: sortedUnique(uiAdmitted),
      dictSupersetDiff: sortedUnique(dictValues.filter((v) => !fsmVals.some((f) => stateLitEqual(f, v, m.stateValueType)))),
    });
  }

  r1.denominator = {
    fsmFilesCommitted: fsmPaths.length,
    machinesWithResolvedEntity: machineByKey.size > 0 ? [...machineByKey.values()].flat().length : 0,
    fourWayKeys: r1Keys.length,
    stateValuesChecked,
    uiActionsLiteral: [...uiAdmits.values()].flat().length,
    viewFilesScanned: viewPaths.length,
    dictNamesNeeded: neededDictNames.length,
    xbizEventSubjectsDerived: xbizEventSubjects.length,
  };
  r1.measured = {
    stateValuesOutOfDict,
    keysFourWayProved: r1Keys.filter((k) => k.dictFace === 'measured'
      && k.fsmStates.every((f) => k.dictValues.some((d) => stateLitEqual(d, f, k.stateValueType)))
      && k.uiAdmits.every((u) => k.fsmStates.some((f) => stateLitEqual(f, u, k.stateValueType)))).length,
    xbizEventSubjectsMissingFromP1Actions: xbizEventMissing.length,
    dictVpathMisses: dictVpathMisses.slice(),
  };
  if (xbizEventMissing.length > 0) {
    addUnprovable(r1, 'event-action-declaration-face-incomplete',
      `${xbizEventMissing.length}/${xbizEventSubjects.length} 个 transition.eventSubject 未命中 p1.actionDeclarations；no-hit 不推 absent（xbiz 声明面覆盖不全），不判 violated`);
  }
  if (dictVpathMisses.length > 0) {
    addUnprovable(r1, 'dict-options-unmeasured', `dict vpath 缺失: ${dictVpathMisses.join(', ')}`);
  }
  if (uiUnsupported.length > 0) {
    addUnprovable(r1, 'unsupported-expression',
      `${uiUnsupported.length} 个 visibleOn 谓词含复杂布尔/非字面量形态，超出字面层解析面（封闭分母登记）`);
  }
  // ignoreUnknownTransition disposition（严格事件交付判定的豁免面，P8 登记）
  const ignoreModels = machines.filter((m) => m.ignoreUnknownTransition);
  r1.notes.push({
    checkId: 'ignore-unknown-transition-strict-exit',
    disposition: ignoreModels.length > 0 ? 'exempt-technical' : 'modeled',
    count: ignoreModels.length,
    note: `ignoreUnknownTransition=true 模型退出严格事件交付判定（R2 按 disposition 处理，不静默跳过）；committed 实测 ${ignoreModels.length} 台`,
  });

  // =================================================================
  // R2 — 迁移可达与来源态相容（step 委托 fsm-lib/semantics.mjs）
  // =================================================================

  let stepProbes = 0;
  let stepProved = 0;
  let strictModels = 0;

  for (const m of machines) {
    if (!m.model) continue;
    if (m.modelFindings.length > 0) {
      for (const f of m.modelFindings) {
        if (f.code === 'composite-transition-invisible') {
          addUnprovable(r2, 'composite-state', `复合状态语义面 ${m.stateMachineId}:${f.where}（plan Deferred declared-absence；语料面实测出现即登记）`);
        } else {
          const st = m.states.find((s) => s.full === f.where || s.id === f.where);
          r2.violated.push(witness(
            `state-machine:${m.stateMachineId}`, m.file, st?.line ?? m.rootLine, 'R2',
            `fsm-lib normalizeModel finding ${f.code} @ ${f.where}: ${f.message}`,
          ));
        }
      }
    }
    const strict = !m.ignoreUnknownTransition;
    if (strict) strictModels++;
    const dispNote = m.ignoreUnknownTransition
      ? 'ignoreUnknownTransition=true → 事件未命中按 ignored 处置（disposition 登记，非违规）'
      : null;
    // 机器自声明迁移的 step 交付探测（step 语义 100% 委托 fsm-lib）
    for (const tr of m.transitions) {
      if (tr.event == null) continue;
      const srcState = m.states.find((s) => s.id === tr.from);
      if (!srcState) continue;
      stepProbes++;
      const res = step(m.model, srcState.stateValue, tr.event, STEP_PROBE_OPTS);
      if (res.kind === 'transition') stepProved++;
      else if (res.kind === 'ignored') {
        addSkipped(r2, 'ignored-by-ignoreUnknownTransition', `${m.stateMachineId}:${tr.id} step=ignored（${dispNote}）`);
      } else {
        r2.violated.push(witness(
          `state-machine:${m.stateMachineId}`, m.file, tr.line, 'R2',
          `fsm-lib step(${srcState.stateValue}, ${tr.event}) = ${res.kind}（${m.file}:${tr.line} 迁移不可交付）`,
        ));
      }
    }
    // <when> entity.<field> ∈ P1.Field
    if (m.entityFqcn) {
      for (const tr of m.transitions) {
        if (!tr.when) continue;
        for (const fm of tr.when.matchAll(/\bentity\.([A-Za-z0-9_]+)/g)) {
          const fld = fm[1];
          if (!fieldSubjects.has(`entity:${m.entityFqcn}.field:${fld}`)) {
            r2.violated.push(witness(
              `entity:${m.entityFqcn}.field:${fld}`, m.file, tr.line, 'R2',
              `<when> 引用 entity.${fld} 不在实体 ${m.entityFqcn} 的 P1.Field 声明集（${m.file}:${tr.line}）`,
            ));
          }
        }
        const nonEntityRefs = [...tr.when.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\.[A-Za-z0-9_]+/g)]
          .map((x) => x[1]).filter((v) => v !== 'entity');
        if (nonEntityRefs.length > 0) {
          addSkipped(r2, 'when-non-entity-reference', `${m.stateMachineId}:${tr.id} 非实体 var 引用 (${sortedUnique(nonEntityRefs).join(', ')})；XPL 求值不在本 WI 面（Non-Goals）`);
        }
      }
    }
    // UI 事件交付：admitted state 上事件必须有迁移（step 探测；无迁移 = violated）
    if (!m.entityFqcn || m.stateProp == null) continue;
    const uiKey = `${shortName(m.entityFqcn)}|${m.stateProp}`;
    for (const a of uiAdmits.get(uiKey) ?? []) {
      if (!a.event) { addSkipped(r2, 'ui-action-no-mutation-event', `${a.file}:${a.line} 无 @mutation 事件面`); continue; }
      const eventEntityShort = a.eventEntity ? shortName(a.eventEntity) : null;
      if (eventEntityShort && eventEntityShort !== shortName(m.entityFqcn)) continue; // 他实体 mutation，不归本机
      for (const lit of a.literals) {
        stepProbes++;
        const res = step(m.model, lit, a.event, STEP_PROBE_OPTS);
        if (res.kind === 'transition') stepProved++;
        else if (res.kind === 'ignored') {
          addSkipped(r2, 'ignored-by-ignoreUnknownTransition', `UI ${a.file}:${a.line} ${lit}+${a.event} step=ignored（${dispNote}）`);
        } else if (res.kind === 'error:unknown-state-value') {
          // 已由 R1「UI admit ∉ FSM states」判定；此处登记 R2 探测分母，不重复 witness
          addSkipped(r2, 'ui-admit-state-undeclared-in-fsm', `UI ${a.file}:${a.line} admit "${lit}" 非 FSM 声明态（R1 violated 同源）`);
        } else {
          r2.violated.push(witness(
            `entity:${m.entityFqcn}.action:${a.event}`, a.file, a.line, 'R2',
            `mutation 事件 "${a.event}" 在 admitted state "${lit}" 无迁移（fsm-lib step = ${res.kind}；mutation→fsm 事件字面名面为 heuristic 映射；${a.file}:${a.line} 可重放）`,
          ));
        }
      }
    }
  }

  r2.denominator = {
    strictEventDeliveryModels: strictModels,
    ignoreUnknownTransitionModels: ignoreModels.length,
    stepProbes,
    whenPredicates: machines.reduce((n, m) => n + m.transitions.filter((t) => t.when).length, 0),
    compositeStates: machines.reduce((n, m) => n + m.compositeStateIds.length, 0),
  };
  r2.measured = { stepProbesProved: stepProved, fsmLibDelegation: ['normalizeModel', 'step', 'matchSimplePattern', 'convertStateValue'],
    uiMutationEventMapping: 'heuristic（@mutation:<Entity>__<action> 字面名 ↔ fsm <transition event>；命名约定面，不含 Java dispatch 事实——源级通道归 WI13）' };
  if (r2.denominator.compositeStates > 0) {
    addUnprovable(r2, 'composite-state', `${r2.denominator.compositeStates} 个复合状态；step 展开语义按 fsm-lib normalizeModel/step 处理，静态对账面仅登记`);
  }

  // =================================================================
  // R3 — 同实体多 FSM 差分 + Java 矩阵差分
  // =================================================================

  // 同实体多状态机声明
  const byEntity = new Map();
  for (const m of machines) {
    if (!m.entityFqcn) continue;
    if (!byEntity.has(m.entityFqcn)) byEntity.set(m.entityFqcn, []);
    byEntity.get(m.entityFqcn).push(m);
  }
  for (const [fqcn, ms] of [...byEntity].sort(compareUtf8)) {
    if (ms.length < 2) continue;
    const sorted = [...ms].sort((a, b) => compareUtf8(a.file, b.file));
    const propDiff = sortedUnique(ms.map((x) => x.stateProp ?? '?'));
    const stateDiff = [];
    const eventDiff = [];
    for (const a of sorted) {
      for (const b of sorted) {
        if (a === b) continue;
        for (const s of a.states) if (!b.states.some((x) => x.id === s.id)) stateDiff.push(`${a.stateMachineId}:${s.id}`);
        for (const e of sortedUnique(a.transitions.map((t) => t.event).filter(Boolean))) {
          if (!b.transitions.some((t) => t.event != null && (matchSimplePattern(e, t.event) || matchSimplePattern(t.event, e)))) {
            eventDiff.push(`${a.stateMachineId}:${e}`);
          }
        }
      }
    }
    const a0 = sorted[0];
    const b0 = sorted[1];
    r3.violated.push(witness(
      `state-machine:${a0.stateMachineId}`, a0.file, a0.rootLine, 'R3',
      `实体 ${fqcn} 存在 ${ms.length} 个状态机声明：stateProp 集 [${propDiff.join(', ')}]`
        + `（${a0.stateMachineId}=${a0.stateProp} @ ${a0.file}:${a0.rootLine} vs ${b0.stateMachineId}=${b0.stateProp} @ ${b0.file}:${b0.rootLine}）`
        + `；states 集差 [${stateDiff.join(', ') || '∅'}]；事件单侧集 [${eventDiff.join(', ') || '∅'}]`,
    ));
  }

  // Java 矩阵差分
  const fsmByClassName = new Map();
  for (const m of machines) fsmByClassName.set(m.stateMachineId, m);
  let javaFilesWithMatrix = 0;
  let javaFilesNoCounterpart = 0;
  const javaDualScope = { engineMeasuredMachineJavaFiles: 0, engineFilesWithMatrixFace: 0, contentGrepFace: 0, roadmapWideGrep: 244 };

  for (const p of javaMachinePaths) {
    javaDualScope.engineMeasuredMachineJavaFiles++;
    const text = erp.read(p);
    const j = parseJavaStateMachine(text);
    const cls = j.className ?? p.replace(/.*\//, '').replace(/\.java$/, '');
    if (/assertCan|transitions\(\)/.test(text)) javaDualScope.contentGrepFace = (javaDualScope.contentGrepFace ?? 0) + 1;
    const m = fsmByClassName.get(cls);
    if (j.assertCan.length > 0 || j.transitionsConstRefs.length > 0 || j.targetStatus.length > 0) javaFilesWithMatrix++;
    if (j.reflection) addUnprovable(r3, 'reflection-dynamic-dispatch', `${cls}: 反射/动态构造，静态矩阵不可判定`);
    if (!m) {
      javaFilesNoCounterpart++;
      addUnprovable(r3, 'java-fsm-counterpart-missing', `${cls}: 无同名 committed .fsm.xml（state-machines/**/${cls}.fsm.xml 缺席）`);
      for (const a of j.assertCan) {
        for (const ref of a.constRefs) {
          if (!resolveConst(ref).resolved) addUnprovable(r3, 'java-constant-unresolved', `${cls}: 常量 ${ref} 不在 committed constants 注册表`);
        }
      }
      continue;
    }
    const fsmEvents = sortedUnique(m.transitions.map((t) => t.event).filter(Boolean));
    const fsmStates = sortedUnique(m.states.map((s) => s.id));
    // assertCan<X> 方法名 → 事件名约定：首字母小写（heuristic 命名约定；大小写不敏感兜底匹配）
    const eventOf = (name) => (name.length > 0 ? name[0].toLowerCase() + name.slice(1) : name);
    const eventMatches = (name, events) => {
      const decap = eventOf(name);
      return events.some((e) => matchSimplePattern(decap, e) || matchSimplePattern(e, decap)
        || e.toLowerCase() === name.toLowerCase());
    };

    // assertCan<X> → 事件矩阵（方法名匹配 heuristic）
    for (const a of j.assertCan) {
      const matched = eventMatches(a.event, fsmEvents);
      if (!matched) {
        r3.violated.push(witness(
          `bean:${cls}`, p, a.line, 'R3',
          `assertCan${a.event}() 方法名事件 "${eventOf(a.event)}"（heuristic 方法名映射，首字母小写约定）在 ${m.stateMachineId}.fsm.xml <transition event> 集 [${fsmEvents.join(', ')}] 无对应迁移（${p}:${a.line}）`,
        ));
      }
      // 来源态字面常量 vs FSM source-states
      const allowed = [];
      for (const ref of a.constRefs) {
        const r = resolveConst(ref);
        if (!r.resolved) { addUnprovable(r3, 'java-constant-unresolved', `${cls}: 常量 ${ref} 不在 committed constants 注册表`); continue; }
        allowed.push(r.literal);
      }
      if (matched && allowed.length > 0) {
        const sources = sortedUnique(m.transitions.filter((t) => t.event != null && eventMatches(a.event, [t.event])).map((t) => t.from));
        for (const lit of sortedUnique(allowed)) {
          if (!sources.includes(lit) && !fsmStates.includes(lit)) {
            r3.violated.push(witness(
              `bean:${cls}`, p, a.line, 'R3',
              `assertCan${a.event}() 允许来源态字面量 "${lit}"（常量层解析）既非 ${m.stateMachineId}.fsm.xml 事件来源态 [${sources.join(', ')}] 也非声明态 [${fsmStates.join(', ')}]（heuristic）`,
            ));
          }
        }
      }
    }
    // <X>TargetStatus() → 目标态字面量
    for (const t of j.targetStatus) {
      const resolved = [];
      for (const ref of t.constRefs) {
        const r = resolveConst(ref);
        if (!r.resolved) { addUnprovable(r3, 'java-constant-unresolved', `${cls}: 常量 ${ref} 不在 committed constants 注册表`); continue; }
        resolved.push(r.literal);
      }
      const matchedTrans = m.transitions.filter((tr) => tr.event != null && eventMatches(t.event, [tr.event]));
      if (matchedTrans.length === 0) {
        r3.violated.push(witness(
          `bean:${cls}`, p, t.line, 'R3',
          `${eventOf(t.event)}TargetStatus() 事件 "${eventOf(t.event)}"（heuristic 方法名映射，首字母小写约定）在 ${m.stateMachineId}.fsm.xml 无迁移（${p}:${t.line}）`,
        ));
        continue;
      }
      const targets = sortedUnique(matchedTrans.map((tr) => tr.target).filter(Boolean));
      for (const lit of sortedUnique(resolved)) {
        if (!targets.includes(lit)) {
          r3.violated.push(witness(
            `bean:${cls}`, p, t.line, 'R3',
            `${t.event}TargetStatus() = "${lit}"（常量层解析）不在 ${m.stateMachineId}.fsm.xml 事件 "${t.event}" 目标态集 [${targets.join(', ')}]（heuristic）`,
          ));
        }
      }
    }
    // transitions() 元数据常量
    for (const ref of j.transitionsConstRefs) {
      const r = resolveConst(ref);
      if (!r.resolved) { addUnprovable(r3, 'java-constant-unresolved', `${cls}: 常量 ${ref} 不在 committed constants 注册表`); continue; }
      if (!fsmStates.includes(r.literal) && !fsmEvents.includes(r.literal)) {
        r3.violated.push(witness(
          `bean:${cls}`, p, 1, 'R3',
          `transitions() 元数据常量 "${ref}"="${r.literal}" 不在 ${m.stateMachineId}.fsm.xml 声明态/事件集（heuristic 字面层）`,
        ));
      }
    }
  }
  javaDualScope.engineFilesWithMatrixFace = javaFilesWithMatrix;

  r3.denominator = {
    sameEntityMultiMachineGroups: [...byEntity.values()].filter((ms) => ms.length >= 2).length,
    javaMachineFiles: javaDualScope.engineMeasuredMachineJavaFiles,
    javaFilesWithMatrixFace: javaFilesWithMatrix,
    javaFilesWithoutCounterpart: javaFilesNoCounterpart,
    fsmFilesCommitted: fsmPaths.length,
  };
  r3.measured = {
    javaDualScope,
    methodMatching: 'heuristic（assertCan<X>/<X>TargetStatus 方法名→事件映射为命名约定）',
    javaFilesWithoutMatrixFace: javaDualScope.engineMeasuredMachineJavaFiles - javaFilesWithMatrix,
  };

  // ---- 收敛 verdict 与纪律 ----
  for (const e of rules) {
    e.violated.sort(byKey);
    e.unprovable.sort((a, b) => compareUtf8(a.reason, b.reason));
    e.skipped.sort((a, b) => compareUtf8(a.reason, b.reason));
    aggregateVerdict(e);
    assertVerdictDiscipline(e);
  }
  for (const e of rules) {
    e.unprovable = e.unprovable.map((u) => ({ reason: u.reason, count: u.count, notes: [...u.notes].sort(compareUtf8) }));
    e.skipped = e.skipped.map((s) => ({ reason: s.reason, count: s.count, notes: [...s.notes].sort(compareUtf8) }));
  }

  // ---- MC-06 交叉对账（双口径留痕） ----
  const mc06 = consistencyReport?.checks?.MC_06 ?? consistencyReport?.checks?.['MC-06']
    ?? consistencyReport?.checkCounts?.MC_06 ?? consistencyReport?.checkCounts?.['MC-06'] ?? null;
  const mc06Coverage = mc06?.coverage ?? null;
  const crossCheck = {
    mc06: {
      source: 'analyzed/erp-model/consistency-report.json',
      currentCaliber: mc06Coverage
        ? {
          modelsChecked: mc06Coverage.modelsChecked ?? null,
          stateValuesChecked: mc06Coverage.stateValuesChecked ?? null,
          stateValuesOutOfDict: mc06Coverage.stateValuesOutOfDict ?? null,
          dictsResolved: mc06Coverage.dictsResolved ?? null,
        }
        : null,
      historicalRoadmapCaliber: { modelsChecked: 237, stateValuesOutOfDict: 101, note: 'roadmap 历史口径，双口径留痕不洗数' },
      engineR1: { fourWayKeys: r1Keys.length, stateValuesChecked, stateValuesOutOfDict },
      alignment: mc06Coverage
        ? (mc06Coverage.stateValuesOutOfDict === 0 && stateValuesOutOfDict === 0
          ? 'aligned-on-zero-out-of-dict（分母口径差异登记：MC-06 424 为 orm-fsm 直配口径；引擎 R1 stateValuesChecked 含 UI/四向扩展面）'
          : 'divergent（差分分歧登记为 issue，不覆盖 MC-06 权威结果 — §6.5）')
        : null,
      authorityNote: 'MC-06 为 dict↔FSM 判定权威，本引擎只对账登记，不重写其判定',
    },
    javaMatrixDualCaliber: { ...javaDualScope, note: 'engineMeasuredMachineJavaFiles = committed *StateMachine.java 文件名面；contentGrepFace = 文件内 assertCan|transitions() 字面命中（应与 WI 基线 107 对齐）；roadmapWideGrep 244 = 全仓宽 grep 含非 statemachine 目录命中' },
  };

  // ---- head divergence（只记录不采用） ----
  const headDivergence = erpHeadObserved && erpHeadObserved !== revisionRef
    ? {
      erpHeadObserved, revisionRef,
      disposition: 'unprovable(head-divergence)',
      note: 'committed-only 读取钉定 revisionRef；HEAD 观测值仅留痕',
    }
    : { erpHeadObserved, revisionRef, disposition: 'aligned' };

  const inputHashes = {
    committedErpFiles: sha256Hex(stableStringify(
      Object.keys(committedHashes).sort(compareUtf8).map((k) => [k, committedHashes[k]]),
    )),
    consistencyReportMc06Coverage: sha256Hex(stableStringify(mc06Coverage)),
    dslFactModel: sha256Hex(stableStringify(factModel)),
    stringBindingsCounts: sha256Hex(stableStringify(stringBindings?.counts ?? null)),
  };

  const report = {
    catalogKind: E5_VERDICTS_KIND,
    domain: DOMAIN,
    workItem: WORK_ITEM,
    verdictContract: {
      closedSet: VERDICTS,
      witnessRule: 'violated 必带可重放 witness {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness（§6）',
      epistemicClosedSet: EPISTEMIC_CLOSED,
      noHitNote: 'no-hit 不推 absent；event-action-declaration-face-incomplete / unsupported-expression / composite-state / reflection-dynamic-dispatch 均入封闭分母',
      authorityNote: 'MC-01..09（MC-06）与 tools/fsm-lib/semantics.mjs 为既定权威；本引擎只对账登记，step 语义 100% 委托不复制（§6.5）',
    },
    erpCommit: revisionRef,
    erpHeadObserved,
    erpReadPolicy: 'git-show-committed-content-only',
    revisionRef,
    headDivergence,
    inputs: {
      contentHashes: inputHashes,
      dslFactModelRunId: factModel.runId ?? null,
      dslFactModelWorkItem: factModel.workItem ?? null,
      erpStringBindingsRunId: stringBindings?.runId ?? null,
      consumedFaces: [
        'tools/data/dsl-semantic-view/dsl-fact-model.json (WI3: P1.Field/Action + P2.fieldDomains.dict/stateValueDomains + P6.transitions.eventSubject)',
        'analyzed/erp-model/consistency-report.json (MC-06 crossCheck，只对账)',
        'analyzed/erp-string-bindings/ (inject→FSM bean 面：counts 转录)',
        'committed ERP: state-machines/**/*.fsm.xml + *.view.xml + *StateMachine.java + constants/*.java + dict/*.dict.yaml (git show, pinned commit)',
        'tools/fsm-lib/semantics.mjs (matchSimplePattern/convertStateValue/normalizeModel/step — 委托，不复制)',
      ],
    },
    rules,
    fourWayKeys: r1Keys.sort((a, b) => compareUtf8(a.key, b.key)),
    xbizEventFace: {
      note: 'p6.events 为空数组：xbiz 事件集自 p6.transitions.eventSubject 通道派生（评审 #review-r1-2026-12-28-0220-wi8-e5-state-plan-1-2a265668 非阻塞观察）',
      derivedSubjects: xbizEventSubjects,
      missingFromP1ActionDeclarations: xbizEventMissing,
    },
    crossCheck,
    localDenominator: {
      R1: r1.denominator,
      R2: r2.denominator,
      R3: r3.denominator,
      note: '局部分母只覆盖本引擎三规则；全量七值处置收敛登记归 WI10（analysis-denominator-v1 唯一权威）',
    },
    unmodeledCarryOver: [
      { source: 'plan-Deferred', reason: 'declared-absence', note: '复合状态静态对账面：语料实测出现即 unprovable(composite-state) 登记；step 展开仍委托 fsm-lib' },
      { source: 'plan-Deferred', reason: 'declared-boundary', note: 'Java 方法名→事件映射为 heuristic 命名约定；反射/动态构造 unprovable；源级类型通道归 WI13' },
      { source: 'WI3', reason: 'declared-absence', note: 'p6.events 空数组：事件 SubjectId 经 transition.eventSubject 通道承载，本引擎按该通道派生' },
    ],
  };

  report.runId = sha256Hex(stableStringify(inputHashes));
  return report;
}

// -------- CLI --------

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function runCli(argv) {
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
  const consistencyReport = loadJson(path.join(here, '..', 'analyzed/erp-model/consistency-report.json'));
  const stringBindings = loadJson(path.join(here, '..', 'analyzed/erp-string-bindings/manifest.json'));

  let report;
  try {
    const erp = new GitErpSource({ erpRoot: opts.erpRoot, commit: opts.erpCommit });
    report = buildE5State({
      erp, erpCommit: opts.erpCommit, erpHeadObserved: erp.headShort(),
      factModel, consistencyReport, stringBindings,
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
    skippedReasons: r.skipped.map((s) => `${s.reason}:${s.count}`),
    denominator: Object.fromEntries(Object.entries(r.denominator).filter(([, v]) => typeof v === 'number')),
  });
  process.stdout.write(stableStringify({
    ok: true,
    runId: report.runId,
    out: opts.out ?? null,
    headDivergence: report.headDivergence.disposition,
    rules: Object.fromEntries(report.rules.map((r) => [r.ruleId, ruleSummary(r)])),
    mc06: report.crossCheck.mc06.currentCaliber,
    javaDualScope: report.crossCheck.javaMatrixDualCaliber,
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
