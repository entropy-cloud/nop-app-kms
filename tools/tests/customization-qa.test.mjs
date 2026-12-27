// customization-qa.test.mjs — 定制问答取证助手与技能文档的结构测试（C4-WI11）。
//
// 权威：.agents/skills/nop-customization-qa/SKILL.md、docs/architecture/analysis-benchmark.md。
// 全部用例使用临时 fixture 证据面（--surfaces 内部 seam），不依赖本机 analyzed/ 数据面。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECTION_TITLES, FOUR_REQUIREMENTS, PATTERN_IDS, buildQuestionReport } from '../customization-qa.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(REPO_ROOT, 'tools/customization-qa.mjs');
const SKILL = join(REPO_ROOT, '.agents/skills/nop-customization-qa/SKILL.md');
const TEMPLATE = join(REPO_ROOT, '.agents/skills/nop-customization-qa/references/report-template.md');
const CLASSIFICATION_BENCHMARK = join(REPO_ROOT, 'tools/data/change-pattern-classification-benchmark.json');

let dir;
let surfaces;
let goodBenchmark;
let badBenchmark;

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'customization-qa-test-'));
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
        recommendedPoint: { means: 'config', label: '负库存开关', detail: 'negative stock policy' },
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
  const beans = write('beans.json', { files: [{ file: 'x/_delta/a.beans.xml', beans: [{ id: 'biz_NegativeStock' }] }] });
  const actions = write('actions.json', { actions: [{ entity: 'ErpPurOrder', name: 'approve' }] });
  surfaces = JSON.stringify({ K: [registry], C: [config], S: [beans, actions] });
  const q1 = {
    id: 'Q1',
    question: '[需求归类] fixture 全命中问题（至少十个字符）',
    evidence: ['K', 'C'],
    answerForm: 'fixture',
    replay: 'node -e "console.log(\'alpha=1\')"',
    expect: ['alpha=1'],
  };
  const q2 = { ...q1, id: 'Q2', replay: 'node -e "console.log(\'beta=1\')"', expect: ['beta=2'] };
  const envelope = (questions) => ({ schema: 'analysis-benchmark-v1', project: 'fixture', questions });
  goodBenchmark = write('benchmark-good.json', envelope([q1]));
  badBenchmark = write('benchmark-bad.json', envelope([q1, q2]));
});

after(() => rmSync(dir, { recursive: true, force: true }));

test('--requirement "negative stock" 命中 C 面的 erp-inv.allow-negative-stock', () => {
  const r = runCli(['--requirement', 'negative stock', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^C key=erp-inv\.allow-negative-stock score=2$/m);
});

test('--requirement "负库存" 命中 K 候选且 C 为空', () => {
  const r = runCli(['--requirement', '负库存', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^K k-neg means=config /m);
  assert.doesNotMatch(r.stdout, /^C /m);
});

test('长中文需求按 CJK bigram 至少命中 1 个 K 候选', () => {
  const r = runCli(['--requirement', '客户要求采购订单新增两级审批', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^K k-po /m);
});

test('--min-score 2 只保留命中两个 token 的候选', () => {
  const r = runCli(['--requirement', 'negative stock', '--min-score', '2', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^C key=erp-inv\.allow-negative-stock score=2$/m);
  assert.doesNotMatch(r.stdout, /erp-pur\.approval-levels/);
});

test('no-candidates 不编造候选', () => {
  const r = runCli(['--requirement', 'zzzz', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^entity-resolution=unresolved$/m);
  assert.match(r.stdout, /针对哪个实体/);
  assert.match(r.stdout, /^no-candidates$/m);
  assert.doesNotMatch(r.stdout, /^C /m);
  assert.doesNotMatch(r.stdout, /^S /m);
});

test('--question 生成五节报告骨架与机械事实', () => {
  const r = runCli(['--benchmark', goodBenchmark, '--question', 'Q1', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  for (const title of SECTION_TITLES) assert.match(r.stdout, new RegExp(`^## ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.match(r.stdout, /^## Evidence$/m);
  assert.match(r.stdout, /^## Tool output$/m);
  assert.match(r.stdout, /^## Epistemics$/m);
  assert.match(r.stdout, /^- alpha=1: found$/m);
  assert.match(r.stdout, /Evidence \(K\): .* exists/m);
});

test('--question 在 replay token 缺失时仍输出报告但 exit 1', () => {
  const r = runCli(['--benchmark', badBenchmark, '--question', 'Q2', '--surfaces', surfaces]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^- beta=2: missing$/m);
  assert.match(r.stdout, /^## 1\. 定制面归类$/m);
});

test('--drill 全部通过时 exit 0', () => {
  const r = runCli(['--benchmark', goodBenchmark, '--drill', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Q1 ok$/m);
  assert.match(r.stdout, /^drill: 1\/1 ok$/m);
});

test('--drill 检测缺 token 的题并 exit 1', () => {
  const r = runCli(['--benchmark', badBenchmark, '--drill', '--surfaces', surfaces]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^Q2 FAIL: .*missing:beta=2/m);
  assert.match(r.stdout, /^drill: 1\/2 ok$/m);
});

test('--json 输出钉死的 requirement schema', () => {
  const r = runCli(['--requirement', 'negative stock', '--json', '--surfaces', surfaces]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['requirement', 'tokens', 'resolution', 'surfaces', 'missing']);
  assert.equal(out.requirement, 'negative stock');
  assert.deepEqual(out.tokens, ['negative', 'stock']);
  assert.equal(out.resolution.status, 'unresolved');
  assert.deepEqual(Object.keys(out.surfaces), ['K', 'C', 'S']);
  assert.deepEqual(Object.keys(out.surfaces.K[0]).sort(), ['epistemic', 'id', 'means', 'score', 'source']);
  assert.deepEqual(Object.keys(out.surfaces.C[0]).sort(), ['key', 'score']);
  assert.deepEqual(Object.keys(out.surfaces.S[0]).sort(), ['bean', 'score']);
  assert.ok(Array.isArray(out.missing));
  assert.deepEqual(out.missing, []);
});

test('WI12 Phase 1: --four-requirements §2.7 四需求 C/S 面非空且实体一致', () => {
  const r = runCli(['--four-requirements', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.total, FOUR_REQUIREMENTS.length);
  assert.equal(out.passed, 4);
  for (const row of out.rows) {
    assert.equal(row.ok, true, `${row.id}: ${row.reasons.join(';')}`);
    assert.ok(row.C.length > 0 && row.S.length > 0);
    assert.ok(row.entity.length > 0);
  }
  assert.ok(out.rows[0].entity.includes('ErpSalOrder'));
  assert.ok(out.rows[1].entity.includes('ErpPurOrder'));
  assert.ok(out.rows[2].entity.some((e) => e.startsWith('ErpAst')));
  assert.ok(out.rows[3].entity.includes('ErpSalOrder'));
});

test('WI12 Phase 1: 无实体需求输出 unresolved + 追问且不伪造 C/S 面', () => {
  const r = runCli(['--requirement', '随便一个没有实体指向的需求']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^entity-resolution=unresolved$/m);
  assert.match(r.stdout, /针对哪个实体/);
  assert.doesNotMatch(r.stdout, /^C /m);
  assert.doesNotMatch(r.stdout, /^S /m);
});

test('WI12 Phase 1: 解析出的实体/C 前缀均落在真实 analyzed/ 权威面', () => {
  const r = runCli(['--requirement', '销售订单增加信用额度检查等级字段', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const model = JSON.parse(readFileSync(join(REPO_ROOT, 'analyzed/erp-model/indexes.json'), 'utf8'));
  const orm = JSON.parse(readFileSync(join(REPO_ROOT, 'analyzed/erp-orm/indexes.json'), 'utf8'));
  const cfg = JSON.parse(readFileSync(join(REPO_ROOT, 'analyzed/erp-config/config-keys.json'), 'utf8'));
  assert.equal(out.resolution.status, 'resolved');
  assert.ok(out.resolution.entities.every((e) => e in model.bizObjToEntity));
  assert.ok(out.resolution.entityFcns.every((f) => f in orm.entityToModule));
  assert.ok(out.surfaces.C.every((c) => cfg.keys.some((k) => k.key === c.key)));
  assert.ok(out.surfaces.C.every((c) => c.key.startsWith('erp-sal.')));
  assert.ok(out.surfaces.S.every((s) => s.bean.includes('ErpSalOrder')));
});

test('WI12 Phase 2: --classify 输出五类 heuristic 候选与未解析保护', () => {
  const ok = runCli(['--classify', '采购订单增加一个重新打开的状态迁移']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^pattern=add-state-transition-policy epistemic=heuristic score=\d+ reason=/m);
  assert.match(ok.stdout, /^entity-resolution=resolved$/m);
  const none = runCli(['--classify', 'zzzz 无语义信号']);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /^pattern=unresolved epistemic=heuristic score=0 /m);
});

test('WI12 Phase 2: 30 题分类基准五类各 >=6、humanScore 全 pending、键确定性无时钟戳', () => {
  const raw = readFileSync(CLASSIFICATION_BENCHMARK, 'utf8');
  const data = JSON.parse(raw);
  assert.equal(data.items.length, 30);
  assert.deepEqual(data.patterns, [...PATTERN_IDS].sort());
  assert.ok(data.items.every((x) => x.humanScore === 'pending'));
  for (const p of PATTERN_IDS) assert.ok(data.items.filter((x) => x.label === p).length >= 6);
  assert.equal(raw, JSON.stringify(JSON.parse(raw), null, 2) + '\n');
  assert.doesNotMatch(raw, /\b2026-\d{2}-\d{2}T/);
  const r = runCli(['--classify-benchmark', CLASSIFICATION_BENCHMARK]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^agreement: \d+\/30 predicted=30 labeled=30 humanScorePending=30 epistemic=mechanical-replay-only$/m);
  assert.doesNotMatch(r.stdout, /\bmeasured\b/);
  assert.deepEqual(Object.keys(JSON.parse(runCli(['--classify-benchmark', CLASSIFICATION_BENCHMARK, '--json']).stdout)).sort(),
    ['agreement', 'epistemic', 'humanScorePending', 'labeled', 'predicted', 'rows', 'schemaVersion', 'total']);
});

test('WI12 Phase 3: 第 4 节引用 WI6 F + WI8 残差 + S.beanToDependents 且 14 题无 TODO(AI)', () => {
  const bench = readFileSync(join(REPO_ROOT, 'docs/analysis/2026-12-23-0121-customization-question-benchmark.json'), 'utf8');
  const questions = JSON.parse(bench).questions;
  for (const q of questions) {
    const out = buildQuestionReport(q);
    assert.equal(out.exit, 0, `${q.id}: replayExit=${out.replayExit}`);
    const s4 = out.report.split('## 4. 影响面')[1].split('## 5. 完备性证明引用')[0];
    assert.doesNotMatch(s4, /TODO\(AI\)/, `${q.id} section 4 still has TODO(AI)`);
    assert.match(s4, /WI6 change-plan F:/);
    assert.match(s4, /WI8 residual pointer:/);
    assert.match(s4, /S\.beanToDependents cross-check:/);
    assert.ok(/state: present|state: absent/.test(s4));
  }
});

test('坏参数 exit 2', () => {
  assert.equal(runCli(['--requirement']).status, 2);
  assert.equal(runCli(['--unknown']).status, 2);
  assert.equal(runCli(['--question', 'Q1']).status, 2);
  assert.equal(runCli(['--benchmark', goodBenchmark]).status, 2);
  assert.equal(runCli(['--requirement', 'x', '--surfaces', '[]']).status, 2);
  assert.equal(runCli(['--benchmark', join(dir, 'nope.json'), '--question', 'Q1']).status, 2);
});

test('SKILL.md 结构：六步、每步有命令、模板五节、总行数 <= 120', () => {
  const skill = readFileSync(SKILL, 'utf8');
  assert.ok(skill.split(/\r?\n/).length <= 120, 'SKILL.md 超过 120 行');
  const steps = skill.split(/^### Step /m).slice(1);
  assert.equal(steps.length, 6);
  steps.forEach((block, i) => {
    assert.match(block, /`[^`]*(node|sed) /, `Step ${i + 1} 缺少命令`);
  });
  const template = readFileSync(TEMPLATE, 'utf8');
  for (const title of SECTION_TITLES) assert.ok(template.includes(`## ${title}`), `模板缺少 ${title}`);
});
