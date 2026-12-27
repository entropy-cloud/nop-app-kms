/**
 * dsl-fact-model.test.mjs — M1-WI3 pipeline tests（plan `bindings-tests` 验证键）。
 *
 * 覆盖：
 *  - SubjectId 12 封闭形态：makeSubjectId 生成 / validateSubjectId 校验，非法形态 fail-loud；
 *  - P8 七值处置封闭集与唯一权威 tools/analysis-denominator.mjs DISPOSITIONS 一致；
 *  - `--out` 入 `analyzed` 拒绝（exit 2，零写入）；
 *  - 真实 ERP（committed HEAD c889aab2f）集成：P1–P8 全组非空、roadmap 基数硬对账
 *    （368/1,652/1,208/220/107/300）、NOT-APPLICABLE(0 inputs) 五 DSL、口径分歧双口径留痕、
 *    P3 候选边全 heuristic、P5 Java 七通道显式缺席、P2–P8 无溯源键（P1 独占 file:line/origin/layer）。
 *
 * 零依赖，Node >= 25。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AUTH_ENFORCEMENT,
  buildFactModel,
  DISPOSITIONS,
  makeSubjectId,
  P3_REF_KINDS,
  P5_CHANNELS,
  REVISION_REF_DEFAULT,
  SUBJECT_ID_FORMS,
  validateSubjectId,
  ZERO_INPUT_DSLS,
} from '../dsl-fact-model.mjs';
import { DISPOSITIONS as AUTHORITY_DISPOSITIONS } from '../analysis-denominator.mjs';
import { DEFAULT_ERP_COMMIT } from '../xtend-merge.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(TOOLS, 'dsl-fact-model.mjs');
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const WI1 = path.join(TOOLS, 'data/dsl-semantic-view/xdef-catalog.json');
const WI2 = path.join(TOOLS, 'data/dsl-semantic-view/xtend-merged-view.json');
const INPUTS = { xdefCatalog: WI1, xtendView: WI2 };

// -------- SubjectId 契约（生成器 + 校验器，非法形态 fail-loud） --------

test('SubjectId closed forms list matches design §3.0 (12 forms)', () => {
  assert.deepEqual(SUBJECT_ID_FORMS, [
    'vfs', 'entity-field', 'entity-action', 'entity-state', 'entity-relation',
    'param', 'i18n', 'config', 'dict', 'bean', 'xlib', 'state-machine',
  ]);
});

test('makeSubjectId generates all 12 forms and they round-trip validateSubjectId', () => {
  const fqcn = 'app.erp.md.dao.entity.ErpMdMaterial';
  const cases = [
    ['vfs', ['erp/md/model/ErpMdMaterial/ErpMdMaterial.xbiz'], 'vfs:erp/md/model/ErpMdMaterial/ErpMdMaterial.xbiz'],
    ['entity-field', [fqcn, 'code'], `entity:${fqcn}.field:code`],
    ['entity-action', [fqcn, 'save'], `entity:${fqcn}.action:save`],
    ['entity-state', [fqcn, 'ACTIVE'], `entity:${fqcn}.state:ACTIVE`],
    ['entity-relation', [fqcn, 'skus'], `entity:${fqcn}.relation:skus`],
    ['param', [`${fqcn}.save`, 'id'], `param:${fqcn}.save.id`],
    ['i18n', ['erp.md.material.displayName'], 'i18n:erp.md.material.displayName'],
    ['config', ['erp-aps.solver.timeout'], 'config:erp-aps.solver.timeout'],
    ['dict', ['erp-md/material-type'], 'dict:erp-md/material-type'],
    ['bean', ['erpMdMaterialBiz'], 'bean:erpMdMaterialBiz'],
    ['xlib', ['erp:Report'], 'xlib:erp:Report'],
    ['state-machine', ['ct-contract'], 'state-machine:ct-contract'],
  ];
  for (const [form, parts, expected] of cases) {
    const made = makeSubjectId(form, ...parts);
    assert.equal(made, expected, `form ${form}`);
    assert.equal(validateSubjectId(made), form === 'entity-field' || form === 'entity-action'
      || form === 'entity-state' || form === 'entity-relation' ? form : form);
  }
});

test('validateSubjectId fails loud on illegal forms (no silent acceptance)', () => {
  const bad = [
    '', 'nonsense', 'unknown-form:x', 'vfs:', 'entity:ErpShort.field:code', // 短名非 FQCN
    'entity:app.ErpMdMaterial.wrongkind:x', 'param:no-action-id.id', 'dict:', 'bean:',
    'xlib:has space', 'state-machine:',
  ];
  for (const s of bad) {
    assert.throws(() => validateSubjectId(s), undefined, `expected fail-loud for ${JSON.stringify(s)}`);
  }
  // 裸字符串（文件作用域与实体作用域混用）禁止
  assert.throws(() => validateSubjectId('app.erp.md.dao.entity.ErpMdMaterial.code'));
});

test('P8 dispositions match the seven-value authority in analysis-denominator.mjs', () => {
  assert.deepEqual(DISPOSITIONS, AUTHORITY_DISPOSITIONS);
  assert.equal(DISPOSITIONS.length, 7);
});

test('zero-input DSL closed set matches design §4', () => {
  assert.deepEqual(ZERO_INPUT_DSLS, ['.task.xml', '.wf.xml', '.rule.xml', '.prompt.xml', '.sql-lib.xml']);
  assert.deepEqual(P3_REF_KINDS.includes('candidate-inject'), true);
  assert.ok(P5_CHANNELS.some((c) => c.includes('ABSENT')));
  assert.equal(REVISION_REF_DEFAULT, DEFAULT_ERP_COMMIT);
  assert.equal(AUTH_ENFORCEMENT, 'unprovable(auth-enforcement)');
});

// -------- 输出路径安全门禁 --------

test('--out into analyzed/ is refused with exit 2 and zero writes', () => {
  const target = path.join(TOOLS, '..', 'analyzed', 'dsl-fact-model-should-not-exist.json');
  const r = spawnSync('node', [CLI, '--erp-root', ERP_ROOT, '--out', target], { encoding: 'utf8' });
  assert.equal(r.status, 2, `expected exit 2, got ${r.status}: ${r.stderr}`);
  assert.equal(fs.existsSync(target), false, 'zero-write violated');
});

// -------- 真实语料集成（ERP HEAD c889aab2f） --------

test('fact model: P1–P8 non-empty, hard cross-check aligned, heuristic-only P3, provenance P1-only', () => {
  if (!fs.existsSync(ERP_ROOT) || !fs.existsSync(WI1) || !fs.existsSync(WI2)) {
    test.skip('ERP/WI1/WI2 inputs unavailable');
    return;
  }
  const model = buildFactModel({ erpRoot: ERP_ROOT, inputs: INPUTS });

  // runId 存在且为 sha256 hex（无时钟戳输入）
  assert.match(model.runId, /^[0-9a-f]{64}$/);
  assert.ok(!stableStringifyHasTimestamp(model), 'model must not contain wall-clock timestamps');

  // P1–P8 全组非空
  const groups = [model.p1, model.p2, model.p3, model.p4, model.p5, model.p6, model.p7, model.p8];
  for (const [i, g] of groups.entries()) {
    assert.ok(g && Object.keys(g).length > 0, `P${i + 1} group empty`);
  }
  assert.ok(model.p1.fieldDeclarations.length > 0);
  assert.ok(model.p1.relationDeclarations.length > 0);
  assert.ok(model.p1.actionDeclarations.length > 0);
  assert.ok(model.p2.fieldDomains.length > 0);
  assert.ok(model.p2.dictDomains.length > 0);
  assert.ok(model.p3.edges.length > 0);
  assert.ok(model.p4.overrides.length > 0);
  assert.ok(model.p5.useFacts.length > 0);
  assert.ok(model.p6.states.length > 0);
  assert.ok(model.p6.transitions.length > 0);
  assert.ok(model.p7.grants.length > 0);
  assert.ok(model.p7.exposures.length > 0);

  // roadmap Corpus Baseline 硬对账：不齐则 buildFactModel 本身已 exit 1；此处复核登记
  for (const c of model.p8.hardChecks) {
    assert.equal(c.measured, c.expected, `hard check ${c.key}`);
  }
  const hardKeys = model.p8.hardChecks.map((c) => c.key).join('|');
  assert.match(hardKeys, /368|entities/);

  // 口径分歧双口径留痕：gen-extends 2326（WI2）vs 1148（roadmap 窄口径）并列，不洗零
  assert.equal(model.p8.reconciliation.genExtendsDualScope.wi2MeasuredFiles, 2326);
  assert.equal(model.p8.reconciliation.genExtendsDualScope.roadmapNarrow, 1148);

  // NOT-APPLICABLE(0 inputs) 五个零输入 DSL
  assert.equal(model.p8.notApplicable.length, 5);
  for (const n of model.p8.notApplicable) {
    assert.equal(n.measuredInputs, 0);
    assert.equal(n.disposition, 'NOT-APPLICABLE(0 inputs)');
  }

  // P3 候选边全部 heuristic，不升格 measured
  for (const e of [...model.p3.edges, ...model.p3.featEdges]) {
    assert.equal(e.resolutionTier, 'heuristic');
    assert.equal(e.epistemic, 'heuristic');
    assert.ok(e.targetKind, 'P3 edge must carry targetKind');
  }

  // P5：Java 七通道显式缺席声明
  assert.equal(model.p5.javaAbsenceDeclaration.status, 'absent');

  // P7：声明面 enforcement 全部 unprovable(auth-enforcement)
  for (const g of [...model.p7.grants, ...model.p7.restricts, ...model.p7.exposures]) {
    assert.equal(g.enforcementEvidence, 'unprovable(auth-enforcement)');
  }

  // P8：七值处置行登记且封闭
  assert.ok(model.p8.dispositions.length >= 8);
  for (const d of model.p8.dispositions) {
    assert.ok(DISPOSITIONS.includes(d.disposition), `illegal disposition ${d.disposition}`);
    assert.ok(d.denominator !== undefined);
  }

  // UNMODELED 清单承接 WI1/WI2 残留
  assert.ok(model.p8.unmodeled.some((u) => u.source === 'WI1-xdef-catalog'));
  assert.ok(model.p8.unmodeled.some((u) => u.reason === 'UNMODELED(xpl-generation)'));

  // P1 独占溯源：P2–P8 事实不携带 origin/layer/file/line 溯源键
  const provenanceKeys = ['origin', 'layer', 'file', 'line'];
  const checkNoProvenance = (facts, label) => {
    for (const f of facts) {
      for (const k of provenanceKeys) {
        assert.equal(k in f, false, `${label} carries provenance key ${k} (P1-only per §3.0 rule 1)`);
      }
    }
  };
  checkNoProvenance(model.p2.fieldDomains, 'p2.fieldDomains');
  checkNoProvenance(model.p2.dictDomains, 'p2.dictDomains');
  checkNoProvenance(model.p2.stateValueDomains, 'p2.stateValueDomains');
  checkNoProvenance(model.p3.edges, 'p3.edges');
  checkNoProvenance(model.p3.featEdges, 'p3.featEdges');
  checkNoProvenance(model.p4.overrides, 'p4.overrides');
  checkNoProvenance(model.p4.shadows, 'p4.shadows');
  checkNoProvenance(model.p4.derives, 'p4.derives');
  checkNoProvenance(model.p5.useFacts, 'p5.useFacts');
  checkNoProvenance(model.p6.states, 'p6.states');
  checkNoProvenance(model.p6.transitions, 'p6.transitions');
  checkNoProvenance(model.p7.grants, 'p7.grants');
  checkNoProvenance(model.p7.exposures, 'p7.exposures');

  // P1 事实携带溯源键（独占所有权）
  for (const f of model.p1.fieldDeclarations) {
    assert.ok('file' in f && 'line' in f && 'origin' in f && 'layer' in f);
    break;
  }

  // 确定性：同输入重建两次 runId 一致（内容哈希，非时钟）
  const again = buildFactModel({ erpRoot: ERP_ROOT, inputs: INPUTS });
  assert.equal(again.runId, model.runId);
});

function stableStringifyHasTimestamp(model) {
  const s = JSON.stringify(model);
  // 只检测 ISO 时刻形态（无时钟戳的字面签名）；字段名（如 generatedAt）会与时钟字段名碰撞，不作依据
  return /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s);
}

import { stableStringify } from '../xtend-merge.mjs';
void os;
