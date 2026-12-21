// counterexample-library.mjs — 反例库与 exact 声称审计（M4-WI13）。
//
// 权威：docs/design/knowledge-surface-epistemics.md
//   §2.1  proved 的四条准入，其中第 4 条是「反例可以被构造或回放」；approx 是 proved 内部
//         的诚实度轴，只有 proved ∧ exact 是门禁级。
//   §2.2  measured 的 state 封闭三值：unprovable 只是 state 值，不是第五类。
//   §3    类别变化只能由 owner doc 的显式修订完成；工具不得自行升级/降级。
//   §4.2  条目契约（fact/judgment 的封闭键与 observedAt 来自输入记录）。
// 领域判定语义：docs/design/fsm-proof-toolchain.md §6–§8（control 层五图性质对图精确）。
//
// 本模块做两件事：
//   1. 反例库：每个性质登记一个「恰好违反它」的模型；自检时机械证明目标 check 为
//      proved exact FAIL 且同一模型上没有其它 FAIL（反例指向该性质，而不是碰巧同时违反多条）。
//   2. 审计：对任意 v1 报告的 exact proved check 做「exact 声称 → 反例覆盖」核对。
//      未覆盖只产出非规范的 counterexample-missing 事实 + pending-review judgment；
//      只有登记在 UNPROVABLE_PROPERTIES 的性质才输出 state: unprovable 的完整事实。
//      审计不移动、不改写任何 check，也不改变任何已登记的类别。
//
// 零依赖（仅内置模块 + fsm-check 的 verifyModel + knowledge-report 信封）。

import { verifyModel } from './fsm-check.mjs';
import {
  buildKnowledgeReport,
  compareUtf8,
  makeFact,
  makeJudgment,
  validateKnowledgeReport,
} from './knowledge-report.mjs';

/** 不属于性质族的 check id（审计记入 ignored(non-property)，不产生 missing 或降级）。 */
export const NON_PROPERTY_KEYS = new Set(['load-failure']);

/**
 * 已裁决不可证的性质注册表 `{property: reason}`（owner doc 显式修订后才可登记）。
 * 本 WI 不登记任何性质：库未覆盖 ≠ 已裁决不可证。
 */
export const UNPROVABLE_PROPERTIES = {};

const ENTRY_KEYS = ['property', 'model', 'expect'];
const EXPECT_KEYS = ['checkId', 'verdict'];

// ---------------- 基础断言 ----------------

function assertPlainObject(value, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where}: 必须是对象`);
  }
}

function assertNonEmptyString(value, where) {
  if (typeof value !== 'string' || !value) throw new Error(`${where}: 必须是非空字符串`);
}

function assertClosedKeys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new Error(`${where}: 封闭键越界 "${k}"`);
  }
}

// ---------------- 性质键 ----------------

/**
 * propertyKey(checkId) — 性质键 = check id 的首个空白前 token（`P1`、`C0b`、`E1`、
 * `load-failure` …）。check id 的语义前缀由产出工具登记（fsm-proof-toolchain §8）；
 * 无 token（空串/纯空白/非字符串）抛错。
 */
export function propertyKey(checkId) {
  if (typeof checkId !== 'string') throw new Error(`propertyKey: checkId 必须是字符串（得到 ${typeof checkId}）`);
  const trimmed = checkId.trim();
  if (!trimmed) throw new Error('propertyKey: checkId 为空，取不到性质键');
  return trimmed.split(/\s+/)[0];
}

// ---------------- 反例条目 ----------------

/**
 * defineCounterexample({property, model, expect}) — 校验并冻结一条反例登记。
 *
 * - property：非空字符串，性质键（`propertyKey(expect.checkId)` 必须等于它）。
 * - model：verifyModel 可接受的纯对象（不经 XML/xdef）。
 * - expect：`{checkId, verdict}`，verdict 只允许 `'FAIL'`（反例即目标 check 的失败模型）。
 *
 * 条目键封闭（property/model/expect；expect 内 checkId/verdict）。返回同形状的新对象，
 * 不修改入参。
 */
export function defineCounterexample(input = {}) {
  const where = 'defineCounterexample';
  assertPlainObject(input, where);
  assertClosedKeys(input, ENTRY_KEYS, where);
  const { property, model, expect } = input;
  assertNonEmptyString(property, `${where}.property`);
  assertPlainObject(model, `${where}.model`);
  assertPlainObject(expect, `${where}.expect`);
  assertClosedKeys(expect, EXPECT_KEYS, `${where}.expect`);
  assertNonEmptyString(expect.checkId, `${where}.expect.checkId`);
  if (expect.verdict !== 'FAIL') {
    throw new Error(`${where}.expect.verdict: 只允许 "FAIL"（得到 ${JSON.stringify(expect.verdict)}）`);
  }
  const key = propertyKey(expect.checkId);
  if (key !== property) {
    throw new Error(`${where}: property "${property}" 与 expect.checkId 的性质键 "${key}" 不符`);
  }
  return { property, model, expect: { checkId: expect.checkId, verdict: expect.verdict } };
}

/**
 * verifyCounterexample(entry) — 机械证明条目是目标性质的「恰好违反」模型。
 *
 * 跑 `verifyModel(entry.model, '<counterexample>')`，断言：
 * - 目标 check 存在（id 精确等于 expect.checkId）；
 * - `verdict === 'FAIL'`；
 * - `approx === 'exact'` 且 `epistemic !== 'measured'`（proved exact）。
 *   不是 exact 的 FAIL（over/under 的 candidate-counterexample）不构成反例，直接抛错。
 *
 * 返回 `{target, targetVerdict, targetApprox, otherFailures}`：target 是目标 check 的 id，
 * otherFailures 是同一模型上除目标外 FAIL 的 check id 列表（「恰好违反」要求它为空）。
 */
export function verifyCounterexample(entry) {
  const e = defineCounterexample(entry);
  const result = verifyModel(e.model, '<counterexample>');
  const target = result.checks.find((c) => c.id === e.expect.checkId);
  if (!target) {
    const produced = result.checks.map((c) => c.id).join(' | ');
    throw new Error(
      `verifyCounterexample(${e.property}): 目标 check "${e.expect.checkId}" 不存在（模型产出: ${produced}）`,
    );
  }
  if (target.verdict !== 'FAIL') {
    throw new Error(`verifyCounterexample(${e.property}): 目标 check "${target.id}" 的 verdict 是 ${target.verdict}，不是 FAIL`);
  }
  if (target.approx !== 'exact') {
    throw new Error(
      `verifyCounterexample(${e.property}): 目标 check "${target.id}" 的 approx 是 ${target.approx ?? '(缺省)'}；`
      + '不是 exact 的 FAIL（candidate-counterexample）不构成反例',
    );
  }
  if (target.epistemic === 'measured') {
    throw new Error(`verifyCounterexample(${e.property}): 目标 check "${target.id}" 的 epistemic 是 measured，不是 proved`);
  }
  const otherFailures = result.checks
    .filter((c) => c.id !== target.id && c.verdict === 'FAIL')
    .map((c) => c.id);
  return { target: target.id, targetVerdict: target.verdict, targetApprox: target.approx, otherFailures };
}

/**
 * verifyLibrary(library) — 逐条自检反例库。
 *
 * 每条都必须：格式合法、property 唯一（一性质一条）、目标 FAIL 且 proved exact、
 * 没有其它 FAIL（「恰好违反」）。任一条不满足即抛错并列出全部失败条目。
 * 返回 `{entries, properties}`：条目数与升序性质键列表。
 */
export function verifyLibrary(library) {
  if (!Array.isArray(library)) throw new Error('verifyLibrary: library 必须是数组');
  const problems = [];
  const seen = new Map();
  const properties = new Set();
  for (const [i, raw] of library.entries()) {
    let entry;
    try {
      entry = defineCounterexample(raw);
    } catch (error) {
      problems.push(`[${i}] ${error.message}`);
      continue;
    }
    if (seen.has(entry.property)) {
      problems.push(`[${i}] 重复 property "${entry.property}"（已由条目 ${seen.get(entry.property)} 登记）`);
    } else {
      seen.set(entry.property, i);
    }
    let result;
    try {
      result = verifyCounterexample(entry);
    } catch (error) {
      problems.push(`[${i}] ${entry.property}: ${error.message}`);
      continue;
    }
    if (result.otherFailures.length) {
      problems.push(`[${i}] ${entry.property}: 不是恰好违反（另有 FAIL: ${result.otherFailures.join(' | ')}）`);
    }
    properties.add(entry.property);
  }
  if (problems.length) {
    throw new Error(`verifyLibrary: ${problems.length} 条条目未通过自检:\n  ${problems.join('\n  ')}`);
  }
  return { entries: library.length, properties: [...properties].sort(compareUtf8) };
}

/**
 * 本 WI 登记的全部反例条目（Phase 2 覆盖 control 层 C0/C0b/C0s/P0–P5）。
 *
 * 每条模型只违反其目标性质：其余 check 必须 PASS，或落在非 FAIL 的 NA/VACUOUS
 * （如无终态时的 P3/P4、无同事件多边时的 P5）。「恰好违反」由 verifyLibrary 机械复核。
 * 全部模型都不带守卫边：P1 的 exact 口径要求图无守卫（带守卫即 approx=over）。
 */
export const LIBRARY = [
  // initial 指向未声明状态：Z 不在 states 里；无迁移 → P0/P1/P5 为 NA，全部状态终态 → P2/P3/P4 PASS。
  defineCounterexample({
    property: 'C0',
    model: {
      stateValueType: 'string',
      initial: 'Z',
      state: { A: { final: true }, B: { final: true } },
    },
    expect: { checkId: 'C0 initial 指向已声明状态', verdict: 'FAIL' },
  }),
  // 迁移 target 指向未声明状态：唯一状态 A 有出边（P2 PASS），target Z 不入图（P1 只从 A 出发，无不可达态）。
  defineCounterexample({
    property: 'C0b',
    model: {
      stateValueType: 'string',
      initial: 'A',
      state: { A: { transition: { t1: { id: 't1', event: 'go', target: 'Z' } } } },
    },
    expect: { checkId: 'C0b 迁移目标指向已声明状态', verdict: 'FAIL' },
  }),
  // 缺 stateValueType：其余结构是正常可终结模型（C0/C0b/P0–P4 PASS，P5 NA）。
  defineCounterexample({
    property: 'C0s',
    model: {
      initial: 'A',
      state: {
        A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
        B: { final: true },
      },
    },
    expect: { checkId: 'C0s stateValueType 已声明', verdict: 'FAIL' },
  }),
  // 两个 transition 声明同一 id t1（对象键 t1/t2 不同，id 字段相同）→ P0 FAIL。
  // 事件不同 → P5 无同 (state,event) 多边组（NA）；目标 B 可达且终态 → P1/P2/P3/P4 PASS。
  defineCounterexample({
    property: 'P0',
    model: {
      stateValueType: 'string',
      initial: 'A',
      state: {
        A: {
          transition: {
            t1: { id: 't1', event: 'e1', target: 'B' },
            t2: { id: 't1', event: 'e2', target: 'B' },
          },
        },
        B: { final: true },
      },
    },
    expect: { checkId: 'P0 迁移 id 全局唯一', verdict: 'FAIL' },
  }),
  // C 不可达且为终态：P1 FAIL（无守卫边 → exact）；C 终态无出边 → P2/P3/P4 PASS。
  defineCounterexample({
    property: 'P1',
    model: {
      stateValueType: 'string',
      initial: 'A',
      state: {
        A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
        B: { final: true },
        C: { final: true },
      },
    },
    expect: { checkId: 'P1 可达性', verdict: 'FAIL' },
  }),
  // B 非终态且无出边 → P2 FAIL；B 可达（P1 PASS）；无终态 → P3 NA、P4 VACUOUS（都不是 FAIL）。
  defineCounterexample({
    property: 'P2',
    model: {
      stateValueType: 'string',
      initial: 'A',
      state: {
        A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
        B: {},
      },
    },
    expect: { checkId: 'P2 无死锁', verdict: 'FAIL' },
  }),
  // 终态 B 仍有出边 → P3 FAIL；B 可达、有出边（P2 PASS）、出边回 B（P4 PASS）。
  defineCounterexample({
    property: 'P3',
    model: {
      stateValueType: 'string',
      initial: 'A',
      state: {
        A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
        B: { final: true, transition: { t2: { id: 't2', event: 'back', target: 'B' } } },
      },
    },
    expect: { checkId: 'P3 终态封闭', verdict: 'FAIL' },
  }),
  // B 在自环里、无法到达终态 C → P4 FAIL；B 可达（A→B），C 也可达（A→C）→ P1 PASS；
  // B 有出边 → P2 PASS；C 终态无出边 → P3 PASS。
  defineCounterexample({
    property: 'P4',
    model: {
      stateValueType: 'string',
      initial: 'A',
      state: {
        A: {
          transition: {
            t1: { id: 't1', event: 'toB', target: 'B' },
            t2: { id: 't2', event: 'toC', target: 'C' },
          },
        },
        B: { transition: { t3: { id: 't3', event: 'loop', target: 'B' } } },
        C: { final: true },
      },
    },
    expect: { checkId: 'P4 无困局（可终结）', verdict: 'FAIL' },
  }),
  // 同一 (A, go) 组两条迁移、其中一条带守卫 → 无守卫边遮蔽守卫边 → P5 FAIL。
  // （两条都无守卫是多目标动作，属 NOT-APPLICABLE(multi-target-no-guards)，不是遮蔽。）
  // 两条目标都可达且为终态 → P1–P4 PASS；id t1/t2 唯一 → P0 PASS。
  defineCounterexample({
    property: 'P5',
    model: {
      stateValueType: 'string',
      initial: 'A',
      state: {
        A: {
          transition: {
            t1: { id: 't1', event: 'go', target: 'B' },
            t2: { id: 't2', event: 'go', target: 'C', when: 'ctx.flag' },
          },
        },
        B: { final: true },
        C: { final: true },
      },
    },
    expect: { checkId: 'P5 确定性（守卫遮蔽）', verdict: 'FAIL' },
  }),
];

// ---------------- 审计 ----------------

/** judgment rationale 里的 owner-doc 指针（规则仍只在 §2.1/§3）。 */
const OWNER_DOC_POINTER = 'docs/design/knowledge-surface-epistemics.md §2.1/§3';
const AUDIT_PROVENANCE = 'counterexample-audit';

function compareEntry(a, b) {
  return compareUtf8(a.subject, b.subject) || compareUtf8(a.checkId, b.checkId);
}

/**
 * auditReport(report, options?) — 对 v1 报告的 exact 声称做「反例覆盖」审计（非规范）。
 *
 * options：`{library = LIBRARY, unprovableProperties = UNPROVABLE_PROPERTIES, observedAt}`。
 * observedAt 来自输入记录（不是时钟），只在产生 missing judgment 时必填。
 *
 * 对每条 `approx === 'exact'` 的 proved check：`property = propertyKey(id)`。
 * - `NON_PROPERTY_KEYS`（如 `load-failure`）→ `ignored`(reason `non-property`)，不产生 missing 或降级。
 * - 库中有同 property 的条目 → `covered: {subject, checkId, property}`。
 * - 否则 → `missing: {subject, checkId, property}`，并追加 measured fact
 *   `kind: 'counterexample-missing'`、`value: {checkId, property, adjudication: 'pending-review'}`、
 *   `state: 'present'`（这是「未覆盖」的事实，不是已裁决的 unprovable），以及 judged
 *   pending-review judgment（question `Should property "<property>" get a counterexample or be downgraded?`、
 *   actor `ai:counterexample-auditor`、rationale 以 `audit (non-normative):` 开头并含 owner-doc 指针、
 *   inputs = 该 fact id、observedAt）。
 *   若该 property 登记在 `unprovableProperties`（`{property: reason}`，可注入），另追加完整
 *   measured fact：`kind: 'counterexample-unprovable'`、`value: {checkId, property, reason}`、
 *   `state: 'unprovable'`、`reason`、`provenance: 'counterexample-audit'`、
 *   `derivedFrom: ['check:<subject>#<checkId>']`；`adjudicated` 元素为
 *   `{subject, checkId, property, reason, factId}`（adjudicated 是 missing 的子集：登记不撤销待审事实）。
 * - 非 exact check（含 approx 缺省与 over/under）→ `ignored`(reason `non-exact`)，不改动。
 *
 * 被审 check 全部保留在 checks 通道（审计不移动条目：是否改类是 owner doc 的动作，§3）。
 * 输入报告既有的 facts/signals/judgments 被保留并追加，`domain` 沿用输入报告；
 * 输出经 buildKnowledgeReport 重新排序并派生 summary。
 *
 * 返回 `{covered, missing, ignored, adjudicated, counts: {covered, missing, ignored, adjudicated},
 * properties: [升序性质键], report}`。properties 只含 exact 的性质族 check 的键。
 */
export function auditReport(report, options = {}) {
  const where = 'auditReport';
  assertPlainObject(report, `${where}(report)`);
  assertPlainObject(options, `${where}(options)`);
  const {
    library = LIBRARY,
    unprovableProperties = UNPROVABLE_PROPERTIES,
    observedAt,
  } = options;
  validateKnowledgeReport(report);
  if (!Array.isArray(library)) throw new Error(`${where}: library 必须是数组`);
  assertPlainObject(unprovableProperties, `${where}: unprovableProperties 必须是对象`);

  const libraryProperties = new Set();
  for (const [i, raw] of library.entries()) {
    const entry = defineCounterexample(raw);
    if (libraryProperties.has(entry.property)) {
      throw new Error(`${where}: library 重复 property "${entry.property}"（条目 ${i}）`);
    }
    libraryProperties.add(entry.property);
  }
  for (const [property, reason] of Object.entries(unprovableProperties)) {
    assertNonEmptyString(property, `${where}.unprovableProperties 键`);
    assertNonEmptyString(reason, `${where}.unprovableProperties["${property}"]`);
  }

  const covered = [];
  const missing = [];
  const ignored = [];
  const adjudicated = [];
  const propertyKeys = new Set();
  const newFacts = [];
  const newJudgments = [];

  for (const check of report.checks) {
    const subject = check.subject;
    const checkId = check.id;
    if (check.approx !== 'exact') {
      ignored.push({ subject, checkId, reason: 'non-exact' });
      continue;
    }
    const property = propertyKey(checkId);
    if (NON_PROPERTY_KEYS.has(property)) {
      ignored.push({ subject, checkId, reason: 'non-property' });
      continue;
    }
    propertyKeys.add(property);
    if (libraryProperties.has(property)) {
      covered.push({ subject, checkId, property });
      continue;
    }

    missing.push({ subject, checkId, property });
    const missingFact = makeFact({
      kind: 'counterexample-missing',
      subject,
      value: { checkId, property, adjudication: 'pending-review' },
      provenance: AUDIT_PROVENANCE,
      derivedFrom: [`check:${subject}#${checkId}`],
      state: 'present',
    });
    newFacts.push(missingFact);
    if (typeof observedAt !== 'string' || !observedAt) {
      throw new Error(
        `${where}: 产生 missing judgment 时必须提供 observedAt（来自输入记录，不来自时钟）`,
      );
    }
    newJudgments.push(makeJudgment({
      question: `Should property "${property}" get a counterexample or be downgraded?`,
      verdict: 'pending-review',
      actor: 'ai:counterexample-auditor',
      rationale: `audit (non-normative): exact proved check "${checkId}" has no registered counterexample; `
        + `owner doc pointer: ${OWNER_DOC_POINTER}; `
        + 'no category change is claimed (owner doc §3 owns revisions).',
      inputs: [missingFact.id],
      observedAt,
    }));

    const hasReason = Object.prototype.hasOwnProperty.call(unprovableProperties, property);
    const reason = hasReason ? unprovableProperties[property] : undefined;
    if (hasReason) {
      const fact = makeFact({
        kind: 'counterexample-unprovable',
        subject,
        value: { checkId, property, reason },
        provenance: AUDIT_PROVENANCE,
        derivedFrom: [`check:${subject}#${checkId}`],
        state: 'unprovable',
        reason,
      });
      newFacts.push(fact);
      adjudicated.push({ subject, checkId, property, reason, factId: fact.id });
    }
  }

  covered.sort(compareEntry);
  missing.sort(compareEntry);
  ignored.sort((a, b) => compareEntry(a, b) || compareUtf8(a.reason, b.reason));
  adjudicated.sort(compareEntry);

  const reportOut = buildKnowledgeReport({
    domain: report.domain,
    checks: report.checks,
    facts: [...report.facts, ...newFacts],
    signals: report.signals,
    judgments: [...report.judgments, ...newJudgments],
  });

  return {
    covered,
    missing,
    ignored,
    adjudicated,
    counts: {
      covered: covered.length,
      missing: missing.length,
      ignored: ignored.length,
      adjudicated: adjudicated.length,
    },
    properties: [...propertyKeys].sort(compareUtf8),
    report: reportOut,
  };
}
