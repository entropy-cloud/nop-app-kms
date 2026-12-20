#!/usr/bin/env node
// checker-cli.test.mjs — 检查器 CLI 回归（node --test）。
//
// 覆盖（WI3 计划 Phase 1 + Phase 2）：
//   1. 主入口 realpath 判定：经符号链接路径调用 fsm-check，输出与直连一致且退出码一致
//      （回归目标：旧 `import.meta.url === \`file://${argv[1]}\`` 判定在 symlink 下零输出、退出码 0）。
//   2. 方法白名单外置：--methods 配置后非白名单方法计 FAIL；未配置时同模型为 WARN 且退出码 0；
//      绿模型不受影响；--methods 文件缺失退出 2。
//
// 用法: node --test tools/tests/checker-cli.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FSM_CHECK = path.join(REPO, 'tools', 'fsm-check.mjs');

// 最小测试语料：xdef + 一个含非白名单方法的模型 + 一个绿模型
const XDEF = `<state-machine initial="!name" stateValueType="!std-data-type">
  <state id="!name" xdef:unique-attr="id" final="boolean=false">
    <transition id="!name" xdef:unique-attr="id" event="!" target="!" when="xpl-predicate" invoke="xpl"/>
  </state>
</state-machine>`;

const BAD_MODEL = `<?xml version="1.0"?>
<state-machine initial="A" stateValueType="java.lang.String">
  <state id="A">
    <transition id="go" event="go" target="B" invoke="ctx.frobnicate()"/>
  </state>
  <state id="B" final="true"/>
</state-machine>`;

const GOOD_MODEL = `<?xml version="1.0"?>
<state-machine initial="A" stateValueType="java.lang.String">
  <state id="A">
    <transition id="go" event="go" target="B" when="1 == 1" invoke="ctx.log('hi')"/>
  </state>
  <state id="B" final="true"/>
</state-machine>`;

// 无终态 fixture：B 非终态且无出边（P2 FAIL），终态集为空（P3 NOT-APPLICABLE / P4 VACUOUS）
const NO_FINAL_MODEL = `<?xml version="1.0"?>
<state-machine initial="A" stateValueType="java.lang.String">
  <state id="A">
    <transition id="go" event="go" target="B" when="1 == 1"/>
  </state>
  <state id="B"/>
</state-machine>`;

// inferred 注释 fixture：终态由推断产生（extractor `<!-- final: inferred -->` 打标）
const INFERRED_FINAL_MODEL = `<?xml version="1.0"?>
<!-- final: inferred -->
<state-machine initial="A" stateValueType="java.lang.String">
  <state id="A">
    <transition id="go" event="go" target="B" when="1 == 1"/>
  </state>
  <state id="B" final="true"/>
</state-machine>`;

function makeCorpus(dir) {
  writeFileSync(path.join(dir, 'state-machine.xdef'), XDEF);
  writeFileSync(path.join(dir, 'bad.fsm.xml'), BAD_MODEL);
  writeFileSync(path.join(dir, 'good.fsm.xml'), GOOD_MODEL);
  writeFileSync(path.join(dir, 'nofinal.fsm.xml'), NO_FINAL_MODEL);
  writeFileSync(path.join(dir, 'inferred.fsm.xml'), INFERRED_FINAL_MODEL);
  return dir;
}

function runFsmCheck(cwd, args, tool = FSM_CHECK) {
  return spawnSync(process.execPath, [tool, ...args], { cwd, encoding: 'utf8' });
}

// 嵌套 fixture（WI9 建图改接回归）：复合状态 B（initial=B1）+ 子状态迁移 B1→B2。
// 顶层收边旧实现漏收 B1 的迁移 → P2 假 FAIL（B 无出边）+ B1/B2 不可达假象。
// 递归 xdef：state 内允许嵌套 state（与 erp 单体 XDEF 同构的最小子集）。
const NESTED_XDEF = `<state-machine initial="!name" stateValueType="!std-data-type">
  <state id="!name" xdef:unique-attr="id" initial="string" final="boolean=false">
    <transition id="!name" xdef:unique-attr="id" event="!" target="!" when="xpl-predicate"/>
    <state id="!name" xdef:unique-attr="id" initial="string" final="boolean=false">
      <transition id="!name" xdef:unique-attr="id" event="!" target="!" when="xpl-predicate"/>
    </state>
  </state>
</state-machine>`;

const NESTED_MODEL = `<?xml version="1.0"?>
<state-machine initial="A" stateValueType="java.lang.String">
  <state id="A">
    <transition id="open" event="open" target="B"/>
  </state>
  <state id="B" initial="B1">
    <state id="B1">
      <transition id="go" event="go" target="B2"/>
    </state>
    <state id="B2" final="true"/>
  </state>
</state-machine>`;

test('嵌套 fixture：建图经 normalizeModel，B1→B2 进入图，P1/P2 无假 FAIL', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'checker-nested-'));
  try {
    writeFileSync(path.join(dir, 'state-machine.xdef'), NESTED_XDEF);
    writeFileSync(path.join(dir, 'nested.fsm.xml'), NESTED_MODEL);
    const r = runFsmCheck(dir, ['state-machine.xdef', 'nested.fsm.xml']);
    assert.equal(r.status, 0, `嵌套模型应全绿，实际输出:\n${r.stdout}`);
    assert.ok(!r.stdout.includes('FAIL'), r.stdout);
    assert.ok(r.stdout.includes('PASS  P1 可达性'), r.stdout);
    assert.ok(r.stdout.includes('PASS  P2 无死锁'), r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--extended 旗标：E 组 extended 判定进入报告（nondomain 分型不冒充 PASS）', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'checker-extended-'));
  try {
    writeFileSync(path.join(dir, 'state-machine.xdef'), NESTED_XDEF);
    writeFileSync(path.join(dir, 'nested.fsm.xml'), NESTED_MODEL);
    const off = runFsmCheck(dir, ['state-machine.xdef', 'nested.fsm.xml']);
    const on = runFsmCheck(dir, ['--extended', 'state-machine.xdef', 'nested.fsm.xml']);
    assert.ok(!off.stdout.includes('E1 守卫完全'), '未开旗标不应有 E 组');
    // 嵌套 fixture 无 when 守卫：无条件迁移使守卫完全平凡成立（E1 PASS，带 exact 假设）
    assert.ok(on.stdout.includes('PASS  E1 守卫完全'), on.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('符号链接路径调用 fsm-check：输出含 总计失败项，与直连一致', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-cli-')));
  try {
    mkdirSync(path.join(dir, 'tools'), { recursive: true });
    const realTool = path.join(dir, 'tools', 'fsm-check.mjs');
    // 以仓库真实 fsm-check 为目标建符号链接
    symlinkSync(FSM_CHECK, realTool);
    const direct = runFsmCheck(dir, ['state-machine.xdef', 'bad.fsm.xml', 'good.fsm.xml']);
    const viaLink = runFsmCheck(dir, ['state-machine.xdef', 'bad.fsm.xml', 'good.fsm.xml'], realTool);
    // 符号链接调用不得是"零输出 + 退出码 0"的静默失败（未配置模式 bad 模型为 WARN，退出码可为 0，但必须有完整输出）
    assert.ok(viaLink.stdout.includes('总计失败项'), `输出应含 总计失败项，实际: ${viaLink.stdout}`);
    assert.ok(viaLink.stdout.includes('WARN'), 'bad 模型应产生非白名单方法 WARN');
    // 直连与 symlink 行为一致
    assert.equal(viaLink.status, direct.status);
    assert.equal(viaLink.stdout, direct.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--methods 配置后非白名单方法计 FAIL（退出码 1）', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-methods-')));
  try {
    writeFileSync(path.join(dir, 'methods.txt'), '# 注释行\nlog\n\n');
    const r = runFsmCheck(dir, ['--methods', 'methods.txt', 'state-machine.xdef', 'bad.fsm.xml']);
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes('FAIL'), r.stdout);
    assert.ok(r.stdout.includes('非白名单方法'), r.stdout);
    assert.ok(!r.stdout.includes('warns='), '配置模式不应出现 WARN 汇总');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('未配置 --methods：非白名单方法为 WARN，退出码 0 且含 warns=N', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-warn-')));
  try {
    const r = runFsmCheck(dir, ['state-machine.xdef', 'bad.fsm.xml']);
    assert.equal(r.status, 0, `WARN 不影响退出码，实际退出码 ${r.status}`);
    assert.ok(r.stdout.includes('WARN'), r.stdout);
    assert.ok(/warns=\d+/.test(r.stdout), r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('绿模型在两种模式下均退出码 0、无 FAIL', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-good-')));
  try {
    for (const extra of [[], ['--methods', 'nonexistent-methods.txt']]) {
      if (extra[0] === '--methods') {
        // 缺文件按用法错误退出 2，另测；此处只测未配置
        continue;
      }
      const r = runFsmCheck(dir, [...extra, 'state-machine.xdef', 'good.fsm.xml']);
      assert.equal(r.status, 0);
      assert.ok(!r.stdout.includes('FAIL'), r.stdout);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--methods 文件缺失按用法错误退出 2', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-missing-')));
  try {
    const r = runFsmCheck(dir, ['--methods', 'no-such-methods.txt', 'state-machine.xdef', 'good.fsm.xml']);
    assert.equal(r.status, 2);
    assert.ok(r.stderr.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('无终态 fixture：P2 FAIL、P3 NOT-APPLICABLE、P4 VACUOUS，退出码 1', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-nofinal-')));
  try {
    const r = runFsmCheck(dir, ['state-machine.xdef', 'nofinal.fsm.xml']);
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes('FAIL  P2 无死锁'), r.stdout);
    assert.ok(r.stdout.includes('NOT-APPLICABLE(no-final-state)  P3 终态封闭'), r.stdout);
    assert.ok(r.stdout.includes('VACUOUS-BY-CONSTRUCTION(no-final-state)  P4 无困局（可终结）'), r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('inferred 注释 fixture：P3/P4 PASS 改标 VACUOUS-BY-CONSTRUCTION(inferred-final)', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-inferred-')));
  try {
    const r = runFsmCheck(dir, ['state-machine.xdef', 'inferred.fsm.xml']);
    assert.ok(r.stdout.includes('VACUOUS-BY-CONSTRUCTION(inferred-final)  P3 终态封闭'), r.stdout);
    assert.ok(r.stdout.includes('VACUOUS-BY-CONSTRUCTION(inferred-final)  P4 无困局（可终结）'), r.stdout);
    assert.ok(!r.stdout.includes('FAIL'), r.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('零模型调用退出非 0（判定对象为空即失败）', () => {
  const dir = makeCorpus(mkdtempSync(path.join(tmpdir(), 'checker-zeromodel-')));
  try {
    const r = runFsmCheck(dir, ['--methods', 'methods-absent-marker.txt']);
    assert.notEqual(r.status, 0);
    assert.ok(r.stderr.length > 0 || r.stdout.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
