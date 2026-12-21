// corpus-inventory.test.mjs — WI11 真实语料清单机械化 guard（plan 2026-12-20-wi11-corpus-inventory-plan）。
//
// 机制：对 6 个真实模型（erp 4 手写 + entropy _tmp 试点 2）重跑 `fsm-check`（默认与 --extended
// 各一次，均带 erp 白名单 --methods），逐行输出与 fixture（tools/tests/fixtures/corpus-inventory.json，
// 由 Phase 1 实跑清单物化）逐行比对：漂移即红。同时固化：
//   - 白名单文件 sha256（防改文件内容绕过清单口径）；
//   - 每模型 control/extended 退出码；
//   - 空检查（NOT-APPLICABLE / VACUOUS-BY-CONSTRUCTION）计数。
// xdef 经 failset-equality 同款 XDEF_TEXT 物化机制（erp 单体正则提取 → mktemp；不用 erp `_dump` 副本）。
//
// 环境: ERP_DIR（默认 /Volumes/data2/app/nop-app-erp）、ENTROPY_TMP_DIR（默认
//       /Volumes/data2/app/nop-entropy/_tmp/creditcard-statemachine）；仓缺席时 skip 并输出
//       skip 记号（同 WI7/claim-hygiene 先例）。
// 用法: node --test tools/tests/corpus-inventory.test.mjs   （在 kms 仓库根运行）

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KMS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ERP_ROOT = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const ENTROPY_TMP = process.env.ENTROPY_TMP_DIR ?? '/Volumes/data2/app/nop-entropy/_tmp/creditcard-statemachine';
const WHITELIST = path.join(ERP_ROOT, 'tools', 'state-machine-methods.whitelist');
const FIXTURE_PATH = path.join(KMS_ROOT, 'tools', 'tests', 'fixtures', 'corpus-inventory.json');
const FSM_CHECK = path.join(KMS_ROOT, 'tools', 'fsm-check.mjs');

// 手写 4（erp 仓 state-machines/）与试点 2（entropy 仓 _tmp）
const ERP_MODELS = ['ct-contract', 'fin-voucher', 'inv-move', 'sal-approval'];
const PILOT_MODELS = ['approval-axis.fsm.xml', 'creditcard-lifecycle.validated.fsm.xml'];

// 与 failset-equality.mjs 同款：XDEF_TEXT 物化（erp 单体正则提取 JSON → 临时文件）
function materializeXdef(tmpDir) {
  const monolithPath = path.join(ERP_ROOT, 'tools', 'check-state-machine-proofs.mjs');
  const src = readFileSync(monolithPath, 'utf8');
  const m = src.match(/^(?:export )?const XDEF_TEXT = (".*");$/m);
  assert.ok(m, `无法从 erp 单体提取 XDEF_TEXT（${monolithPath}）`);
  const p = path.join(tmpDir, 'state-machine.xdef');
  writeFileSync(p, JSON.parse(m[1]));
  return p;
}

function fsmLines(xdef, modelFile, { extended }) {
  const args = [FSM_CHECK, '--methods', WHITELIST, ...(extended ? ['--extended'] : []), xdef, modelFile];
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: KMS_ROOT });
  assert.ok(r.error == null, `fsm-check 执行失败: ${r.error?.message}`);
  const lines = r.stdout.split(/\r?\n/).filter(
    (l) => l.trim() && !l.startsWith('== ') && !l.startsWith('总计失败项') && !l.startsWith('门禁阻塞项'),
  );
  return { lines, exit: r.status };
}

function emptyCounts(lines) {
  let notApplicable = 0;
  let vacuous = 0;
  for (const l of lines) {
    if (l.startsWith('NOT-APPLICABLE(')) notApplicable++;
    else if (l.startsWith('VACUOUS-BY-CONSTRUCTION(')) vacuous++;
  }
  return { notApplicable, vacuous };
}

test('corpus inventory: 白名单 sha256 固化（防改文件内容绕过清单口径）', (t) => {
  if (!existsSync(WHITELIST)) {
    t.skip(`erp 白名单缺席（${WHITELIST} 不存在）——skip: corpus-whitelist-skipped`);
    return;
  }
  const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  const sha = createHash('sha256').update(readFileSync(WHITELIST)).digest('hex');
  assert.equal(sha, fixture.whitelistSha256,
    `白名单文件 sha256 与 fixture 不符：实测 ${sha}，固化 ${fixture.whitelistSha256}——白名单内容变更需重产清单`);
});

for (const name of ERP_MODELS) {
  test(`corpus inventory: erp 手写 ${name}（control + extended 逐行比对）`, (t) => {
    const file = path.join(ERP_ROOT, 'state-machines', `${name}.fsm.xml`);
    if (!existsSync(file)) {
      t.skip(`模型缺席（${file} 不存在）——skip: corpus-model-${name}-skipped`);
      return;
    }
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
    const expected = fixture.models[name];
    assert.ok(expected, `fixture 缺模型 ${name}——清单漂移：模型面变更需重产清单`);
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'wi11-corpus-'));
    try {
      const xdef = materializeXdef(tmpDir);
      for (const [kind, opts] of [['control', { extended: false }], ['extended', { extended: true }]]) {
        const { lines, exit } = fsmLines(xdef, file, opts);
        assert.deepEqual(lines, expected[kind], `${name} ${kind} 输出与 fixture 漂移`);
        assert.equal(exit, expected[`${kind}Exit`], `${name} ${kind} 退出码漂移（实得 ${exit}）`);
        const counts = emptyCounts(lines);
        assert.deepEqual(
          [counts.notApplicable, counts.vacuous],
          expected[`${kind}Empty`],
          `${name} ${kind} 空检查计数漂移`,
        );
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}

for (const name of PILOT_MODELS) {
  test(`corpus inventory: 试点 ${name}（control + extended 逐行比对）`, (t) => {
    const file = path.join(ENTROPY_TMP, name);
    if (!existsSync(file)) {
      t.skip(`试点模型缺席（${file} 不存在）——skip: corpus-pilot-${name}-skipped`);
      return;
    }
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
    const expected = fixture.models[name.replace(/\.fsm\.xml$/, '')];
    assert.ok(expected, `fixture 缺试点模型 ${name}——清单漂移：模型面变更需重产清单`);
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'wi11-corpus-'));
    try {
      const xdef = materializeXdef(tmpDir);
      for (const [kind, opts] of [['control', { extended: false }], ['extended', { extended: true }]]) {
        const { lines, exit } = fsmLines(xdef, file, opts);
        assert.deepEqual(lines, expected[kind], `${name} ${kind} 输出与 fixture 漂移`);
        assert.equal(exit, expected[`${kind}Exit`], `${name} ${kind} 退出码漂移（实得 ${exit}）`);
        const counts = emptyCounts(lines);
        assert.deepEqual(
          [counts.notApplicable, counts.vacuous],
          expected[`${kind}Empty`],
          `${name} ${kind} 空检查计数漂移`,
        );
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}
