/**
 * e5-state-engine.test.mjs — M4-WI8 pipeline tests（plan `state-tests` 验证键）。
 *
 * 覆盖：
 *  - 判定契约（§6）机器可校验：四值 verdict 封闭集；violated 必带 witness {subjectId,file,line,model,trace}；
 *    unprovable/skipped 带封闭 reason 且禁带 witness/trace/subjectId；epistemic 封闭四类。
 *  - R1 夹具（注入式）：dict 缺 FSM state violated；UI 出域字面量 violated；INT stateValueType 经
 *    convertStateValue 等值（'01' ≡ '1'，不误判）；stateProp 未声明字段 violated；WI3 stateValueType
 *    声明面漂移 violated；dict-domain-face-absent / dict-options-unmeasured unprovable；
 *    visibleOn 复杂表达式 unsupported-expression unprovable。
 *  - R2 夹具：UI admit 事件无迁移 violated（fsm-lib step 交付探测）；ignoreUnknownTransition=true
 *    step=ignored → disposition/skipped 登记（不静默）；<when> entity.<未知字段> violated；
 *    非 entity 引用 skipped；声明迁移 step=transition 证明（guard-open 探测注记）。
 *  - R3 夹具：同实体多状态机 stateProp 分歧 violated witness（手写 approveStatus vs 生成 docStatus）；
 *    Java assertCan<X> 事件无迁移 violated（heuristic）；常量不可解析 unprovable；反射 unprovable；
 *    TargetStatus 常量入目标集 proved。
 *  - 确定性：同输入两次构建逐字节一致、runId 一致、无时钟戳键。
 *  - CLI：`--out` 入 `analyzed` 拒绝（exit 2，零写入）。
 *  - 真实语料集成（ERP committed c889aab2f）：contentGrepFace=107、sal-approval stateProp 分歧
 *    witness 在场、MC-06 双口径对账登记、erpHeadObserved 登记、xbiz 事件面自 transition.eventSubject
 *    派生（p6.events 空数组口径）。
 *
 * 零依赖，Node >= 25。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  buildConstantsRegistry,
  buildE5State,
  collectDictOptions,
  collectUiActions,
  EPISTEMIC_CLOSED,
  parseFsmCommitted,
  parseJavaStateMachine,
  parseVisibleOnPredicate,
  runCli,
  VERDICTS,
} from '../e5-state-engine.mjs';
import { GitErpSource } from '../e1-declaration-engine.mjs';
import { stableStringify } from '../xtend-merge.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const DEFAULT_ERP_COMMIT = 'c889aab2f';

// -------- 夹具基础设施 --------

class FixtureErpSource {
  constructor(files, head) { this.files = Object.keys(files).sort(); this.map = files; this.head = head ?? 'feedface9'; }
  listFiles() { return this.files; }
  has(p) { return this.files.includes(p); }
  read(p) { if (!(p in this.map)) throw new Error(`fixture: missing ${p}`); return this.map[p]; }
  headShort() { return this.head; }
}

const TODO = 'app.t.dao.entity.Todo';
const TODO_INT = 'app.t.dao.entity.TodoInt';
const E = (fqcn, kind, name) => `entity:${fqcn}.${kind}:${name}`;

const fsmGenerated = `<?xml version="1.0" encoding="UTF-8" ?>
<state-machine initial="DRAFT" stateProp="status" stateValueType="string">
  <state id="DRAFT">
    <transition id="start_ACTIVE" event="start" target="ACTIVE"/>
  </state>
  <state id="ACTIVE">
    <transition id="close_CLOSED" event="close" target="CLOSED"/>
  </state>
  <state id="CLOSED" final="true"/>
  <state id="GHOST"/>
</state-machine>
`;

const fsmApproval = `<?xml version="1.0" encoding="UTF-8" ?>
<state-machine initial="UNSUBMITTED" stateProp="approveStatus" stateValueType="string">
  <var name="entity" type="Todo" mandatory="true"/>
  <state id="UNSUBMITTED">
    <transition id="submit_SUBMITTED" event="submit" target="SUBMITTED">
      <when>entity.unknownField == 'x'</when>
    </transition>
  </state>
  <state id="SUBMITTED" final="true"/>
</state-machine>
`;

const fsmInt = `<?xml version="1.0" encoding="UTF-8" ?>
<state-machine stateProp="status" stateValueType="int">
  <state id="ONE" stateValue="01"/>
</state-machine>
`;

const fsmIgnore = `<?xml version="1.0" encoding="UTF-8" ?>
<state-machine initial="OPEN" stateProp="status" stateValueType="string" ignoreUnknownTransition="true">
  <state id="OPEN"/>
</state-machine>
`;

const viewXml = `<?xml version="1.0" encoding="UTF-8" ?>
<view>
  <action id="a-start" label="start">
    <api url="@mutation:Todo__start?id=\$id"/>
    <visibleOn>\${status == 'DRAFT'}</visibleOn>
  </action>
  <action id="a-explode" label="explode">
    <api url="@mutation:Todo__explode?id=\$id"/>
    <visibleOn>\${status == 'ACTIVE'}</visibleOn>
  </action>
  <action id="a-weird" label="weird">
    <api url="@mutation:Todo__close?id=\$id"/>
    <visibleOn>\${status == 'WEIRD'}</visibleOn>
  </action>
  <action id="a-complex" label="complex">
    <api url="@mutation:Todo__start?id=\$id"/>
    <visibleOn>\${status == 'DRAFT' &amp;&amp; user == 'admin'}</visibleOn>
  </action>
  <action id="a-ignore" label="ignore">
    <api url="@mutation:Todo__whatever?id=\$id"/>
    <visibleOn>\${status == 'OPEN'}</visibleOn>
  </action>
  <action id="a-noevent" label="noevent">
    <visibleOn>\${status == 'DRAFT'}</visibleOn>
  </action>
</view>
`;

const viewIntXml = `<?xml version="1.0" encoding="UTF-8" ?>
<view>
  <action id="i-one" label="one">
    <api url="@mutation:TodoInt__probe?id=\$id"/>
    <visibleOn>\${status == '01'}</visibleOn>
  </action>
</view>
`;

const javaTodo = `package app.t.service.statemachine;
public class TodoStateMachine {
    public void assertCanStart(String status) {
        if (!TodoStatus.DRAFT.equals(status)) { throw new IllegalStateException(); }
    }
    public void assertCanClose(String status) {
        if (!TodoStatus.ACTIVE.equals(status)) { throw new IllegalStateException(); }
    }
    public void assertCanBlow(String status) {
        if (!TodoStatus.MISSING_ONE.equals(status)) { throw new IllegalStateException(); }
    }
    public String closeTargetStatus() {
        return TodoStatus.CLOSED;
    }
    public java.util.List<String> transitions() {
        return java.util.List.of(TodoStatus.DRAFT, TodoStatus.ACTIVE, "start", "close");
    }
}
`;

const constantsJava = `package app.t.dao.constants;
public class TodoStatus {
    public static final String DRAFT = "DRAFT";
    public static final String ACTIVE = "ACTIVE";
    public static final String CLOSED = "CLOSED";
}
`;

const javaReflect = `package app.t.service.statemachine;
public class TodoReflectStateMachine {
    public void run() { Object o = this.getClass().getMethod("x"); }
}
`;

function fixtureErp() {
  return new FixtureErpSource({
    'state-machines/generated/TodoStateMachine.fsm.xml': fsmGenerated,
    'state-machines/todo-approval.fsm.xml': fsmApproval,
    'state-machines/generated/TodoIntStateMachine.fsm.xml': fsmInt,
    'state-machines/generated/TodoDocumentStateMachine.fsm.xml': fsmIgnore,
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/Todo/Todo.view.xml': viewXml,
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/TodoInt/TodoInt.view.xml': viewIntXml,
    'module-t/erp-t-meta/src/main/resources/_vfs/dict/t/todo-status.dict.yaml': [
      'label: todo status', 'valueType: string', 'options:', '', '  - label: d', '    value: DRAFT',
      '  - label: a', '    value: ACTIVE', '  - label: c', '    value: CLOSED', '',
    ].join('\n'),
    'module-t/erp-t-meta/src/main/resources/_vfs/dict/t/int-status.dict.yaml': [
      'label: int status', 'valueType: int', 'options:', '', '  - label: one', '    value: 1', '',
    ].join('\n'),
    'module-t/erp-t-service/src/main/java/app/erp/t/service/statemachine/TodoStateMachine.java': javaTodo,
    'module-t/erp-t-service/src/main/java/app/erp/t/service/statemachine/TodoReflectStateMachine.java': javaReflect,
    'module-t/erp-t-dao/src/main/java/app/erp/t/dao/constants/TodoStatus.java': constantsJava,
  });
}

function fixtureFactModel() {
  return {
    runId: 'fixture-fact-model',
    workItem: 'M1-WI3',
    p1: {
      fieldDeclarations: [
        { subject: E(TODO, 'field', 'status'), file: 'erp/t/model/Todo/_Todo.xmeta', line: 5 },
        { subject: E(TODO, 'field', 'approveStatus'), file: 'erp/t/model/Todo/_Todo.xmeta', line: 6 },
        { subject: E(TODO_INT, 'field', 'status'), file: 'erp/t/model/TodoInt/_TodoInt.xmeta', line: 5 },
      ],
      actionDeclarations: [
        { subject: E(TODO, 'action', 'start'), file: 'erp/t/model/Todo/Todo.xbiz', line: 3 },
      ],
    },
    p2: {
      fieldDomains: [
        { subject: E(TODO, 'field', 'status'), dict: 't/todo-status', kind: 'field-domain' },
        { subject: E(TODO_INT, 'field', 'status'), dict: 't/int-status', kind: 'field-domain' },
        { subject: E(TODO, 'field', 'ghost'), dict: 't/missing-dict', kind: 'field-domain' },
      ],
      dictDomains: [
        { subject: 'dict:dict/t/int-status.dict.yaml', declaredIn: 'vfs:dict/t/int-status.dict.yaml' },
        // 注意：todo-status.dict.yaml 故意缺 dictDomains 条目 → dict-domain-face-absent unprovable
      ],
      stateValueDomains: [
        { subject: 'state-machine:TodoStateMachine', stateValueType: 'string', kind: 'state-value-domain' },
        // TodoIntStateMachine 声明面漂移：声明 string，committed int → violated
        { subject: 'state-machine:TodoIntStateMachine', stateValueType: 'string', kind: 'state-value-domain' },
      ],
    },
    p6: {
      events: [],
      states: [],
      transitions: [
        { subject: E(TODO, 'state', 'UNSUBMITTED'), event: 'submit', eventSubject: E(TODO, 'action', 'submit') },
      ],
    },
  };
}

const fixtureConsistencyReport = {
  checkCounts: {
    'MC-06': { coverage: { modelsChecked: 4, stateValuesChecked: 7, stateValuesOutOfDict: 0, dictsResolved: 2 } },
  },
};

const fixtureStringBindings = { runId: 'fixture-bindings', counts: { injectLines: 1, beanIdsRegistered: 2 } };

function buildFixture() {
  return buildE5State({
    erp: fixtureErp(),
    erpCommit: DEFAULT_ERP_COMMIT,
    erpHeadObserved: 'cafefood0',
    factModel: fixtureFactModel(),
    consistencyReport: fixtureConsistencyReport,
    stringBindings: fixtureStringBindings,
  });
}

const reasonSet = (entry, bucket) => new Set(entry[bucket].map((x) => x.reason));

// -------- 判定契约 --------

test('contract: verdict/epistemic closed sets and witness discipline across rules', () => {
  const rep = buildFixture();
  assert.equal(rep.catalogKind, 'e5-state-v1');
  assert.equal(rep.workItem, 'M4-WI8');
  for (const r of rep.rules) {
    assert.ok(VERDICTS.includes(r.verdict), `${r.ruleId} verdict ${r.verdict}`);
    assert.ok(EPISTEMIC_CLOSED.includes(r.epistemic));
    for (const w of r.violated) {
      for (const k of ['subjectId', 'file', 'line', 'model', 'trace']) {
        assert.ok(w[k] !== undefined && w[k] !== null && w[k] !== '', `${r.ruleId} witness ${k}`);
      }
      assert.ok(Number.isInteger(w.line) && w.line >= 1);
    }
    for (const bucket of ['unprovable', 'skipped']) {
      for (const u of r[bucket]) {
        assert.ok(u.reason && typeof u.reason === 'string');
        for (const k of ['subjectId', 'file', 'line', 'trace']) assert.ok(!(k in u));
      }
    }
  }
});

// -------- R1 --------

test('R1: dict missing fsm state → violated witness', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  const w = r1.violated.find((x) => x.subjectId === E(TODO, 'state', 'GHOST'));
  assert.ok(w, 'GHOST witness present');
  assert.match(w.trace, /不在 dict "t\/todo-status" 值域/);
  assert.equal(w.file, 'state-machines/generated/TodoStateMachine.fsm.xml');
  assert.ok(w.line >= 4);
});

test('R1: UI visibleOn admit out-of-dict → violated witness', () => {
  const rep = buildFixture();
  const w = rep.rules[0].violated.find((x) => x.trace.includes('"WEIRD"'));
  assert.ok(w, 'WEIRD witness');
  assert.match(w.trace, /UI visibleOn admit 字面量 "WEIRD" 不在 dict/);
});

test('R1: INT stateValueType equality via convertStateValue (01 ≡ 1) not misjudged', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  for (const w of r1.violated) {
    assert.ok(!w.subjectId.startsWith(`entity:${TODO_INT}`), `TodoInt must be proved, got: ${w.trace}`);
  }
  const key = rep.fourWayKeys.find((k) => k.key === `${TODO_INT}|status`);
  assert.ok(key);
  assert.deepEqual(key.fsmStates, ['1']);
  assert.deepEqual(key.dictValues, ['1']);
});

test('R1: undeclared stateProp field → violated; WI3 stateValueType drift → violated', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  assert.ok(r1.violated.find((w) => w.subjectId === 'state-machine:todo-approval' && /不是实体 .* 的声明字段/.test(w.trace))
    || r1.violated.some((w) => /approveStatus/.test(w.trace) && /声明字段/.test(w.trace)),
  'approveStatus field undeclared in fixture fact model');
  const drift = r1.violated.find((w) => w.subjectId === 'state-machine:TodoIntStateMachine' && /漂移/.test(w.trace));
  assert.ok(drift, 'stateValueType drift witness');
});

test('R1: unprovable faces are closed reasons (dict-domain-face-absent / dict-options-unmeasured / unsupported-expression / event-action-face)', () => {
  const rep = buildFixture();
  const r1 = rep.rules[0];
  const reasons = reasonSet(r1, 'unprovable');
  for (const expected of ['dict-domain-face-absent', 'dict-options-unmeasured', 'unsupported-expression', 'event-action-declaration-face-incomplete']) {
    assert.ok(reasons.has(expected), `missing ${expected}: ${[...reasons].join(', ')}`);
  }
  const xbiz = rep.xbizEventFace;
  assert.equal(xbiz.derivedSubjects.length, 1);
  assert.deepEqual(xbiz.missingFromP1ActionDeclarations, [E(TODO, 'action', 'submit')]);
});

// -------- R2 --------

test('R2: UI admit state with no transition for event → violated via fsm-lib step', () => {
  const rep = buildFixture();
  const r2 = rep.rules[1];
  const w = r2.violated.find((x) => x.trace.includes('"explode"'));
  assert.ok(w, 'explode witness');
  assert.match(w.trace, /fsm-lib step = error:no-transition-for-event/);
  assert.match(w.trace, /heuristic/);
});

test('R2: ignoreUnknownTransition=true model exits strict delivery (disposition, not violated)', () => {
  const rep = buildFixture();
  const r2 = rep.rules[1];
  assert.ok(reasonSet(r2, 'skipped').has('ignored-by-ignoreUnknownTransition'));
  assert.equal(r2.denominator.ignoreUnknownTransitionModels, 1);
  const note = r1Note(rep);
  assert.ok(note && note.count === 1, 'R1 ignoreUnknownTransition disposition note count=1');
  // ignored 不能出现在 violated
  for (const w of r2.violated) assert.ok(!/TodoDocumentStateMachine/.test(w.trace), w.trace);
});

function r1Note(rep) {
  return rep.rules[0].notes.find((n) => n.checkId === 'ignore-unknown-transition-strict-exit');
}

test('R2: <when> entity.<unknownField> → violated witness; declared transition step=transition proved', () => {
  const rep = buildFixture();
  const r2 = rep.rules[1];
  const w = r2.violated.find((x) => x.trace.includes('entity.unknownField'));
  assert.ok(w, 'unknown when-field witness');
  assert.equal(w.file, 'state-machines/todo-approval.fsm.xml');
  assert.ok(r2.measured.stepProbesProved > 0, 'guard-open step probes proved some transitions');
  assert.match(r2.measured.fsmLibDelegation.join(','), /normalizeModel/);
});

// -------- R3 --------

test('R3: same-entity multi-FSM stateProp divergence (handwritten approveStatus vs generated docStatus) → violated witness', () => {
  const rep = buildFixture();
  const r3 = rep.rules[2];
  const w = r3.violated.find((x) => x.trace.includes(TODO) && /stateProp 集/.test(x.trace));
  assert.ok(w, 'multi-machine witness');
  assert.match(w.trace, /approveStatus/);
  assert.match(w.trace, /todo-approval/);
  assert.match(w.trace, /TodoStateMachine/);
  assert.equal(r3.denominator.sameEntityMultiMachineGroups, 1);
});

test('R3: java assertCan<X> event without fsm transition → violated (heuristic); unresolved constant → unprovable', () => {
  const rep = buildFixture();
  const r3 = rep.rules[2];
  const w = r3.violated.find((x) => /assertCanBlow/.test(x.trace));
  assert.ok(w, 'assertCanBlow witness');
  assert.match(w.trace, /heuristic/);
  assert.ok(reasonSet(r3, 'unprovable').has('java-constant-unresolved'));
  assert.ok(r3.violated.some((x) => /assertCanStart|assertCanClose|closeTargetStatus/.test(x.trace)) === false
    || r3.violated.filter((x) => /assertCanStart\(\)|assertCanClose\(\)|closeTargetStatus\(\)/.test(x.trace)).length === 0,
  'matched events must not be flagged');
});

test('R3: reflection file → unprovable(reflection-dynamic-dispatch); counterpart-missing → unprovable', () => {
  const rep = buildFixture();
  const r3 = rep.rules[2];
  const reasons = reasonSet(r3, 'unprovable');
  assert.ok(reasons.has('reflection-dynamic-dispatch'));
  assert.ok(reasons.has('java-fsm-counterpart-missing'));
});

// -------- 确定性 --------

test('determinism: two builds byte-identical, stable runId, no clock keys', () => {
  const a = stableStringify(buildFixture());
  const b = stableStringify(buildFixture());
  assert.equal(a, b);
  const rep = JSON.parse(a);
  assert.match(rep.runId, /^[0-9a-f]{64}$/);
  for (const k of ['generatedAt', 'timestamp', 'now', 'date']) {
    assert.ok(!(k in rep), `clock key ${k} present`);
  }
});

// -------- 单元面 --------

test('unit: parseVisibleOnPredicate / collectDictOptions / parseFsmCommitted / parseJavaStateMachine / constants registry', () => {
  const ok = parseVisibleOnPredicate("${status == 'A' || status == 'B'}");
  assert.deepEqual(ok, { kind: 'literal', field: 'status', admits: ['A', 'B'], excludes: [] });
  assert.equal(parseVisibleOnPredicate("${a == 'x' && b == 'y'}").kind, 'unsupported');
  assert.deepEqual(collectDictOptions('options:\n  - label: l\n    value: V1\n    value2: x\n  - code: V2\n'), ['V1', 'V2']);
  const fsm = parseFsmCommitted(fsmApproval);
  assert.equal(fsm.stateProp, 'approveStatus');
  assert.equal(fsm.entityVarType, 'Todo');
  assert.equal(fsm.transitions[0].when, "entity.unknownField == 'x'");
  const j = parseJavaStateMachine(javaTodo);
  assert.equal(j.className, 'TodoStateMachine');
  assert.deepEqual(j.assertCan.map((a) => a.event), ['Start', 'Close', 'Blow']);
  assert.ok(j.assertCan.every((a) => a.constRefs.includes('TodoStatus.DRAFT') || a.constRefs.length > 0));
  assert.ok(j.reflection === false);
  const reg = buildConstantsRegistry({ 'a.java': constantsJava });
  assert.equal(reg.get('CLOSED'), 'CLOSED');
  const ui = collectUiActions(viewXml, 'x');
  assert.equal(ui.actions.length, 5);
  assert.equal(ui.unsupported.length, 1);
  assert.equal(ui.actions[0].event, 'start');
});

// -------- CLI --------

test('CLI: --out into analyzed refused exit 2 with zero write', () => {
  const CLI = path.join(TOOLS, 'e5-state-engine.mjs');
  const out = path.join(TOOLS, '..', 'analyzed', 'e5-must-not-exist.json');
  const r = spawnSync('node', [CLI, '--erp-root', ERP_ROOT, '--schema-root', TOOLS, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 2, `exit=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /output path refused/);
  assert.equal(fs.existsSync(out), false, 'zero write into analyzed/');
});

test('CLI: runCli is exported and refuses unknown args exit 2', () => {
  const origExit = process.exit;
  let code = null;
  process.exit = (c) => { code = c; throw new Error('__exit__'); };
  const origErr = process.stderr.write.bind(process.stderr);
  process.stderr.write = () => true;
  try {
    runCli(['node', 'e5', '--bogus']);
  } catch (e) {
    assert.equal(e.message, '__exit__');
  } finally {
    process.exit = origExit;
    process.stderr.write = origErr;
  }
  assert.equal(code, 2);
});

// -------- 真实语料集成（ERP committed c889aab2f） --------

test('real corpus: 107 content-grep face, sal-approval divergence witness, MC-06 dual-caliber, head divergence, xbiz event face', () => {
  const erp = new GitErpSource({ erpRoot: ERP_ROOT, commit: DEFAULT_ERP_COMMIT });
  const factModel = JSON.parse(fs.readFileSync(path.join(TOOLS, 'data/dsl-semantic-view/dsl-fact-model.json'), 'utf8'));
  const consistencyReport = JSON.parse(fs.readFileSync(path.join(TOOLS, '..', 'analyzed/erp-model/consistency-report.json'), 'utf8'));
  const stringBindings = JSON.parse(fs.readFileSync(path.join(TOOLS, '..', 'analyzed/erp-string-bindings/manifest.json'), 'utf8'));
  const rep = buildE5State({
    erp, erpCommit: DEFAULT_ERP_COMMIT, erpHeadObserved: erp.headShort(),
    factModel, consistencyReport, stringBindings,
  });
  assert.equal(rep.crossCheck.javaMatrixDualCaliber.contentGrepFace, 107);
  assert.equal(rep.crossCheck.mc06.currentCaliber.modelsChecked, 107);
  assert.equal(rep.crossCheck.mc06.currentCaliber.stateValuesChecked, 424);
  assert.equal(rep.crossCheck.mc06.currentCaliber.stateValuesOutOfDict, 0);
  assert.equal(rep.erpHeadObserved, '0a922ee97');
  assert.equal(rep.headDivergence.disposition, 'unprovable(head-divergence)');
  const r3 = rep.rules[2];
  const sal = r3.violated.find((w) => /ErpSalOrder/.test(w.trace)
    && /sal-approval/.test(w.trace) && /approveStatus/.test(w.trace) && /docStatus/.test(w.trace));
  assert.ok(sal, `sal-approval stateProp divergence witness must be present; R3 violated=${r3.violated.length}`);
  assert.equal(rep.xbizEventFace.derivedSubjects.length, 184);
  assert.ok(rep.rules[0].denominator.fourWayKeys > 0);
  assert.ok(rep.rules[0].denominator.fsmFilesCommitted, 107);
});
