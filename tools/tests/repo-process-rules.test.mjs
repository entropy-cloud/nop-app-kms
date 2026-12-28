// repo-process-rules.test.mjs — check-repo-process-rules 的判定面测试。
// fixture 为 tmp 内 git init 的迷你仓：违规样本（工作区脏面）与干净样本各一；
// 真实语料验收由 CLI 对 erp 仓库只读首跑（不进单测）。结构参照 biz-param-contract.test.mjs。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  extractCommands, gitDiffFace, runRepoProcessChecks, todayLogRelPaths,
} from '../check-repo-process-rules.mjs';
import { exitCode } from '../fsm-lib/report.mjs';

const TOOL = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'check-repo-process-rules.mjs');

function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} 失败: ${r.stderr}`);
  return r.stdout;
}

function commitAll(repo, msg) {
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', msg);
}

const PROJECT_CONTEXT = `# 项目上下文

## 验证命令

| 目的 | 命令 |
|------|------|
| 构建全项目 | \`mvn clean install -DskipTests\` |
`;

// 基线提交：project-context + 一个已跟踪的生成文件 + AGENTS.md（根白名单）
function seedBaseline(repo) {
  mkdirSync(path.join(repo, 'docs/context'), { recursive: true });
  mkdirSync(path.join(repo, 'module-purchase/model/_gen'), { recursive: true });
  for (const d of ['docs/plans', 'docs/logs', 'docs/input', 'docs/requirements']) {
    mkdirSync(path.join(repo, d), { recursive: true });
  }
  writeFileSync(path.join(repo, 'AGENTS.md'), '# AGENTS\n');
  writeFileSync(path.join(repo, 'docs/context/project-context.md'), PROJECT_CONTEXT);
  writeFileSync(path.join(repo, 'module-purchase/model/_gen/PurchaseOrm.java'), '// generated\n');
  writeFileSync(path.join(repo, 'docs/plans/2026-01-01-0000-1-baseline-plan.md'),
    '# baseline\n\n```bash\nmvn clean install -DskipTests\n```\n');
  writeFileSync(path.join(repo, 'docs/logs/00-log-writing-guide.md'), '# guide\n');
  commitAll(repo, 'baseline');
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'rpr-'));
  const repo = path.join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  seedBaseline(repo);
  return { dir, repo };
}

function runCli(repo, args = []) {
  return spawnSync(process.execPath, [TOOL, '--repo', repo, ...args], { encoding: 'utf8' });
}

function verdicts(report, prefix) {
  const model = report.models.find((m) => m.model.startsWith(prefix));
  assert.ok(model, `缺模型 ${prefix}`);
  return Object.fromEntries(model.checks.filter((c) => !c.id.includes('判定对象')).map((c) => [c.id, c.verdict]));
}

test('extractCommands 只取 fenced 块内非注释行', () => {
  const md = '前言\n```bash\n# 注释\nmvn clean install -DskipTests\n\nmake world\n```\n```text\n不进块\n```\n正文 mvn 也不算';
  assert.deepEqual(extractCommands(md), ['mvn clean install -DskipTests', 'make world']);
});

test('todayLogRelPaths 形态', () => {
  const t = todayLogRelPaths(new Date(2026, 11, 29));
  assert.equal(t.main, 'docs/logs/2026/12-29.md');
  assert.equal(t.slugRe.test('12-29.md'), true);
  assert.equal(t.slugRe.test('12-29-foo-roadmap.md'), true);
  assert.equal(t.slugRe.test('12-28.md'), false);
  assert.equal(t.slugRe.test('12-29-.md'), false);
});

test('违规样本：各簇 FAIL 命中 + exit 1', async () => {
  const { dir, repo } = makeRepo();
  try {
    // GEN-01：手改生成文件（tracked 修改进 diff 面）
    writeFileSync(path.join(repo, 'module-purchase/model/_gen/PurchaseOrm.java'), '// 手改!\n');
    // HYG-01：根目录散落脚本
    writeFileSync(path.join(repo, 'deploy-quick.sh'), 'echo hi\n');
    // HYG-02：.log 落在 _tmp 外
    writeFileSync(path.join(repo, 'build-output.log'), 'noise\n');
    // PLAN-01 + VER-01：slack 词 + 不可验证 verify 命令（日期用今天 → 同时触 LOG-01 缺当日日志）
    const t = todayLogRelPaths();
    writeFileSync(path.join(repo, 'docs/plans/2099-01-01-0001-1-test-plan.md'),
      '---\nstatus: draft\n---\n\n## In Scope\n\n- build it (if time permits)\n\n## Verify\n\n```bash\nmvn clean install -DskipTests\nmake world\n```\n');
    // INP-01：input 缺头
    writeFileSync(path.join(repo, 'docs/input/source-pm-raw-dump.md'), '# raw notes\n');
    // REQ-01：需求缺骨架章节
    writeFileSync(path.join(repo, 'docs/requirements/2099-01-01-new-thing.md'),
      '# 需求\n\n## 背景\nsome context, 有非目标字样但无章节标题验收标准缺席\n');
    // DOC-01：docs 未知目录类别
    mkdirSync(path.join(repo, 'docs/wrong-place'), { recursive: true });
    writeFileSync(path.join(repo, 'docs/wrong-place/notes.md'), '# notes\n');
    // LOG-01 命名增量：日志放错路径
    mkdirSync(path.join(repo, 'docs/logs'), { recursive: true });
    writeFileSync(path.join(repo, 'docs/logs/stray-log.md'), '# stray\n');

    const face = gitDiffFace(repo);
    const { report } = runRepoProcessChecks(repo, face);
    assert.equal(report.domain, 'repo-process-rules');
    assert.equal(report.schema, 'check-report-v1');

    const gen = verdicts(report, 'GEN-01');
    assert.deepEqual(Object.values(gen).filter((v) => v === 'FAIL').length >= 1, true);
    assert.ok(Object.keys(gen).some((k) => k.includes('module-purchase/model/_gen/PurchaseOrm.java')));

    assert.ok(Object.values(verdicts(report, 'PLAN-01')).includes('FAIL'));
    const hyg1 = verdicts(report, 'HYG-01');
    assert.equal(hyg1['HYG-01 deploy-quick.sh'], 'FAIL');
    assert.ok(Object.values(verdicts(report, 'HYG-02')).includes('FAIL'));
    assert.ok(Object.values(verdicts(report, 'LOG-01')).includes('FAIL'));
    const ver = verdicts(report, 'VER-01');
    const verFails = Object.entries(ver).filter(([, v]) => v === 'FAIL');
    assert.equal(verFails.length, 1); // mvn 命中清单；make world 越界
    assert.ok(verFails[0][0].includes('make world'));
    assert.ok(Object.values(verdicts(report, 'DOC-01')).some((v) => v === 'FAIL'));
    assert.ok(Object.values(verdicts(report, 'INP-01')).includes('FAIL'));
    assert.ok(Object.values(verdicts(report, 'REQ-01')).includes('FAIL'));
    // MANUAL-01 人工面恒 NOT-APPLICABLE
    const manual = report.models.find((m) => m.model.startsWith('MANUAL-01'));
    assert.equal(manual.checks.every((c) => c.verdict === 'NOT-APPLICABLE'), true);

    assert.equal(report.summary.fail > 0, true);
    assert.equal(exitCode(report), 1);

    const cli = runCli(repo);
    assert.equal(cli.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('干净样本：全部 PASS + exit 0（CLI --json 可解析）', async () => {
  const { dir, repo } = makeRepo();
  try {
    const t = todayLogRelPaths();
    mkdirSync(path.join(repo, 'docs/logs', t.year), { recursive: true });
    // 根白名单文件的修改不算散落；新增当日日志 + 合规计划
    writeFileSync(path.join(repo, 'AGENTS.md'), '# AGENTS\n\nupdated\n');
    writeFileSync(path.join(repo, path.join('docs/logs', t.year, `${t.dayTag}.md`)), '# daily log\n');
    writeFileSync(path.join(repo, 'docs/plans/2099-01-01-0002-1-clean-plan.md'),
      '---\nstatus: draft\n---\n\n## 范围\n\n- do it\n\n## 非目标\n\n- not this\n\n## 验收标准\n\n- green\n\n## Verify\n\n```bash\nmvn clean install -DskipTests\n```\n');
    writeFileSync(path.join(repo, 'docs/requirements/2099-01-01-clean-req.md'),
      '# 需求\n\n## 范围\nx\n\n## 非目标\ny\n\n## 验收标准\nz\n');
    writeFileSync(path.join(repo, 'docs/input/source-pm-good.md'), 'status: new\nprocessed: pending\n\n# raw\n');
    // _tmp 下 .log 豁免
    mkdirSync(path.join(repo, '_tmp'), { recursive: true });
    writeFileSync(path.join(repo, '_tmp/run.log'), 'noise\n');

    const { report } = runRepoProcessChecks(repo, gitDiffFace(repo));
    assert.equal(report.summary.fail, 0);
    assert.equal(exitCode(report), 0);
    for (const prefix of ['GEN-01', 'PLAN-01', 'HYG-01', 'HYG-02', 'LOG-01', 'VER-01', 'DOC-01', 'INP-01', 'REQ-01']) {
      const m = report.models.find((mm) => mm.model.startsWith(prefix));
      assert.equal(m.checks.some((c) => c.verdict === 'FAIL'), false, `${prefix} 不应有 FAIL`);
    }

    const cli = runCli(repo, ['--json']);
    assert.equal(cli.status, 0);
    const parsed = JSON.parse(cli.stdout.split('\n').slice(1).join('\n'));
    assert.equal(parsed.schema, 'check-report-v1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('零判定对象（干净工作区）exit 1；git 不可用（非仓库）exit 2', async () => {
  const { dir, repo } = makeRepo();
  try {
    const clean = runCli(repo); // 基线已提交，无变更
    assert.equal(clean.status, 1);
    assert.ok(clean.stderr.includes('零判定对象'));

    const notRepo = path.join(dir, 'not-a-repo');
    mkdirSync(notRepo, { recursive: true });
    const bad = runCli(notRepo);
    assert.equal(bad.status, 2);
    assert.ok(bad.stderr.length > 0);

    const missing = runCli(path.join(dir, 'nope'));
    assert.equal(missing.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
