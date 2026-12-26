// tools/tests/customization-registry.test.mjs — customization-registry 工具测试：
// fixture-only（真实 erp checkout 断言留给计划的 registry-erp 键）：CLI 退出码、
// --self-test、确定性字节、四项钉死表格行数、--verify 契约与错误注入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  SOURCE_DOCS,
  TABLE_EXPECTATIONS,
  resolveEvidencePaths,
  REGISTRY_FILE,
  REPORT_FILE,
} from '../customization-registry.mjs';
import { validateKnowledgeReport } from '../knowledge-report.mjs';

const CLI = fileURLToPath(new URL('../customization-registry.mjs', import.meta.url));
const CAP = 'docs/architecture/customization-capabilities.md';
const DEV_GUIDE = 'guide/dev-guide';
const DECISION_MATRIX = 'guide/dev-guide/decision-matrix.md';
const RECIPES = 'guide/impl-guide/recipes.md';
const IMPL_README = 'guide/impl-guide/README.md';
const DEV_README = 'guide/dev-guide/README.md';
const VERIFICATION = 'guide/dev-guide/verification-checklist.md';

const runCli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const runCliEnv = (env, ...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

/** A full 20-source fixture: every pinned table keeps its pinned row count. */
function makeFixtureRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'customization-registry-test-'));
  const put = (rel, lines) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `${lines.join('\n')}\n`, 'utf8');
  };
  const capabilityNames = [
    '配置驱动（字典/参数/编码规则）',
    '扩展字段（EAV）',
    'nop-dyn 动态实体',
    'Delta 定制（含 task.xml）',
    'task.xml 编排',
    '非下划线扩展层',
    '模块化组装',
    'BizModel/Processor 手写',
  ];
  put(CAP, [
    '# 定制开发能力（Customization Capabilities）',
    '',
    '## 定制能力总览',
    '',
    '| 能力 | 改动成本 | 灵活度 | 适用场景 | 实际启用 | 平台文档 |',
    '|---|---|---|---|---|---|',
    ...capabilityNames.map((name, i) => `| ${name} | 低 | 中 | 场景${i} | ✅ 已启用${i} | \`../nop-entropy/docs-for-ai/doc${i}.md\` |`),
    '',
    '## 定制场景决策矩阵',
    '',
    '| 定制需求 | 首选能力 | 备选 |',
    '|---|---|---|',
    ...Array.from({ length: 11 }, (_, i) => `| 矩阵需求${i} | A 改源模型 | B Delta view |`),
    '',
    '## 升级路径保护',
    '',
    ...Array.from({ length: 5 }, (_, i) => `${i + 1}. **升级项${i}**：机制说明，升级后自动合并，定制保留。`),
  ]);
  put(DECISION_MATRIX, [
    '# 定制需求 → 定制点决策矩阵（decision-matrix）',
    '',
    '| 定制需求 | 首选手段 | 备选 | 关键约束 |',
    '|---|---|---|---|',
    ...Array.from({ length: 15 }, (_, i) => `| 决策需求${i} | A 改 ORM/xmeta 源模型 | B Delta ORM 加列 | 约束${i} |`),
  ]);
  put(RECIPES, [
    '# 实施需求 → 配置映射速查（recipes）',
    '',
    '| 客户需求 | 配置做法 | 详情 |',
    '|---|---|---|',
    ...Array.from({ length: 10 }, (_, i) => `| 实施需求${i} | \`erp-x.${i}\` 开关 | \`feature-flags.md\` |`),
  ]);
  put(IMPL_README, [
    '# ERP 实施定制指南（erp-impl-guide）',
    '',
    '## 六类配置面一览',
    '',
    '| 配置面 | 载体 | 改动方式 | 升级影响 |',
    '|---|---|---|---|',
    ...Array.from({ length: 6 }, (_, i) => `| 配置面${i} | 载体${i} | 改动方式${i} | 无 |`),
  ]);
  put(DEV_README, [
    '# ERP 开发定制指南（erp-dev-guide）',
    '',
    '## 决策链与硬规则',
    '',
    '1. **先判断能否改模型** → [model-first.md](model-first.md)。',
    '2. **不能只靠模型时，判断能否用 Delta** → [delta-customization.md](delta-customization.md)。',
    '3. **都不足时才写保留层代码** → [reserved-layer.md](reserved-layer.md) / [processor-extension.md](processor-extension.md)。',
    '',
    '**硬规则**：禁止手工修改任何生成物（`_gen/`、`_*.xbiz`）。',
    '',
    '**两层边界**：改自己的生成保留层用非下划线文件；定制基线产品用 Delta。',
  ]);
  put(VERIFICATION, [
    '# 验证与升级保护清单（verification-checklist）',
    '',
    '## 交付前清单',
    '',
    ...Array.from({ length: 8 }, (_, i) => `${i + 1}. **清单项${i}**：证据留档，路径 \`docs/evidence${i}.md\`。`),
    '',
    '## 反模式（出现即打回）',
    '',
    ...Array.from({ length: 5 }, (_, i) => `- 反模式${i}：直接改生成物。`),
  ]);
  // Every means/config surface doc: H1 only is a legal document (one file-level entry).
  for (const rel of SOURCE_DOCS) {
    if (fs.existsSync(path.join(root, rel))) continue;
    put(rel, [`# ${path.posix.basename(rel)}`, '', '正文。']);
  }
  return root;
}

function extract(root, out) {
  const result = runCli('--input', root, '--output', out);
  assert.equal(result.status, 0, result.stderr);
  return {
    registry: JSON.parse(fs.readFileSync(path.join(out, REGISTRY_FILE), 'utf8')),
    report: JSON.parse(fs.readFileSync(path.join(out, REPORT_FILE), 'utf8')),
  };
}

void test('CLI --self-test exits 0 with embedded assertions', () => {
  const result = runCli('--self-test');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /assertions pass, exit 0/);
});

void test('fixture run: exit 0, 20 sources, four pinned table counts', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    const { registry, report } = extract(root, out);
    assert.equal(registry.schema, 'customization-registry-v1');
    assert.equal(registry.tool.name, 'customization-registry');
    assert.deepEqual(registry.sources, [...SOURCE_DOCS]);
    assert.deepEqual(Object.keys(registry.totals.bySource).sort(), [...SOURCE_DOCS].sort());
    for (const rel of SOURCE_DOCS) assert.ok(registry.totals.bySource[rel] > 0, `${rel} produced no entry`);
    assert.deepEqual(registry.totals.byTable, { ...TABLE_EXPECTATIONS });
    assert.equal(registry.totals.entries, registry.entries.length);
    assert.equal(registry.totals.measured + registry.totals.heuristic, registry.totals.entries);
    assert.equal(new Set(registry.entries.map((e) => e.id)).size, registry.entries.length);
    // Channel binding and the v1 contract hold for the written report.
    assert.equal(report.domain, 'customization-registry');
    assert.equal(report.checks.length, 0);
    assert.equal(report.judgments.length, 0);
    assert.ok(report.facts.every((f) => f.epistemic === 'measured'));
    assert.ok(report.signals.every((s) => s.epistemic === 'heuristic'));
    assert.doesNotThrow(() => validateKnowledgeReport(report));
    assert.equal(report.summary.facts, report.facts.length);
    assert.equal(report.summary.signals, report.signals.length);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('deterministic bytes: repeated runs are byte-identical', () => {
  const root = makeFixtureRoot();
  const outA = path.join(root, '_outA');
  const outB = path.join(root, '_outB');
  try {
    assert.equal(runCli('--input', root, '--output', outA).status, 0);
    assert.equal(runCli('--input', root, '--output', outB).status, 0);
    for (const name of [REGISTRY_FILE, REPORT_FILE]) {
      assert.equal(fs.readFileSync(path.join(outA, name), 'utf8'), fs.readFileSync(path.join(outB, name), 'utf8'), name);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('--verify: existing package passes, write-then-verify passes, tampering fails', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    assert.equal(runCli('--input', root, '--output', out).status, 0);
    const ok = runCli('--output', out, '--verify');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /\[verify\] ok/);
    const writeThenVerify = runCli('--input', root, '--output', path.join(root, '_out2'), '--verify');
    assert.equal(writeThenVerify.status, 0, writeThenVerify.stderr);
    // Tamper one entry id: --verify must refuse (the id no longer matches its identity).
    const registryPath = path.join(out, REGISTRY_FILE);
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    registry.entries[0].id = 'cp-000000000000';
    fs.writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
    const bad = runCli('--output', out, '--verify');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /registry-id-mismatch|registry-id-bijection/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('usage errors: --verify without --output, unknown argument, missing package', () => {
  const root = makeFixtureRoot();
  try {
    assert.equal(runCli('--verify').status, 2);
    assert.equal(runCli('--nope').status, 2);
    assert.equal(runCli('--output', path.join(root, 'absent'), '--verify').status, 2);
    assert.equal(runCli('--input').status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('ERP_DIR is the default input when --input is absent', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    const result = runCliEnv({ ERP_DIR: root }, '--output', out);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(fs.existsSync(path.join(out, REGISTRY_FILE)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a missing pinned source exits 1 and writes NOTHING (write gate)', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    fs.rmSync(path.join(root, `${DEV_GUIDE}/tenant-overlay.md`));
    const result = runCli('--input', root, '--output', out);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing required source/);
    assert.match(result.stderr, /NOTHING written/);
    // Zero write: the target directory must not even be created.
    assert.equal(fs.existsSync(out), false, 'output directory must stay untouched on error');
    // The same holds over an existing package: a rerun with a missing source must not touch it.
    const keepDir = path.join(root, '_keep');
    fs.mkdirSync(keepDir);
    fs.writeFileSync(path.join(keepDir, 'sentinel.txt'), 'keep', 'utf8');
    const again = runCli('--input', root, '--output', keepDir);
    assert.equal(again.status, 1);
    assert.deepEqual(fs.readdirSync(keepDir), ['sentinel.txt'], 'existing target directory untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('a malformed extra table row is a diagnostic, not a lost pinned row', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    fs.appendFileSync(path.join(root, DECISION_MATRIX), '| 坏行 | 只有两列 |\n');
    const result = runCli('--input', root, '--output', out);
    assert.equal(result.status, 0, result.stderr);
    const registry = JSON.parse(fs.readFileSync(path.join(out, REGISTRY_FILE), 'utf8'));
    assert.ok(registry.diagnostics.some((d) => d.file === DECISION_MATRIX && /table row has 2 cells/.test(d.reason)));
    assert.equal(registry.totals.byTable[DECISION_MATRIX], 15);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('sourceManifest: sha256 + bytes per source, drift is detectable on rerun', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    const { registry } = extract(root, out);
    assert.deepEqual(Object.keys(registry.sourceManifest).sort(), [...SOURCE_DOCS].sort());
    for (const rel of SOURCE_DOCS) {
      const item = registry.sourceManifest[rel];
      assert.match(item.sha256, /^[0-9a-f]{64}$/, rel);
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.equal(item.bytes, Buffer.byteLength(text, 'utf8'), rel);
      assert.equal(createHash('sha256').update(text, 'utf8').digest('hex'), item.sha256, rel);
    }
    // Changing one source file must change exactly that source's hash on rerun.
    fs.appendFileSync(path.join(root, DEV_README), '\n额外段落。\n');
    const out2 = path.join(root, '_out2');
    assert.equal(runCli('--input', root, '--output', out2).status, 0);
    const after = JSON.parse(fs.readFileSync(path.join(out2, REGISTRY_FILE), 'utf8'));
    assert.notEqual(after.sourceManifest[DEV_README].sha256, registry.sourceManifest[DEV_README].sha256);
    for (const rel of SOURCE_DOCS) {
      if (rel === DEV_README) continue;
      assert.equal(after.sourceManifest[rel].sha256, registry.sourceManifest[rel].sha256, rel);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('evidence resolution: file keeps kind, dir becomes unresolved-dir, missing becomes unresolved, external untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'customization-registry-ev-'));
  try {
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'real.md'), 'x', 'utf8');
    fs.mkdirSync(path.join(root, 'docs', 'adir'), { recursive: true });
    const entries = [
      { evidencePaths: [
        { path: 'docs/real.md', file: 'a.md', line: 1, kind: 'doc' },
        { path: 'docs/adir', file: 'a.md', line: 2, kind: 'doc' },
        { path: 'docs/gone.md', file: 'a.md', line: 3, kind: 'doc' },
        { path: 'https://example.com/x', file: 'a.md', line: 4, kind: 'external' },
      ] },
    ];
    resolveEvidencePaths(entries, root);
    assert.deepEqual(entries[0].evidencePaths.map((i) => i.kind), ['doc', 'unresolved-dir', 'unresolved', 'external']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('written package carries evidenceByResolution totals', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    const { registry } = extract(root, out);
    const t = registry.totals;
    const bucket = (name) => t.evidenceByResolution[name] ?? 0;
    assert.equal(bucket('file') + bucket('dir') + bucket('unresolved') + bucket('external'), t.evidencePaths);
    for (const entry of registry.entries) {
      for (const item of entry.evidencePaths) {
        assert.ok(['code', 'doc', 'external', 'unresolved', 'unresolved-dir'].includes(item.kind));
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('--sources manifest override: subset set runs exit 0 with the overridden source list', () => {
  const root = makeFixtureRoot();
  const out = path.join(root, '_out');
  try {
    const manifest = path.join(root, 'sources.json');
    fs.writeFileSync(manifest, JSON.stringify({ sources: [IMPL_README] }), 'utf8');
    const result = runCli('--input', root, '--output', out, '--sources', manifest);
    assert.equal(result.status, 0, result.stderr);
    const registry = JSON.parse(fs.readFileSync(path.join(out, REGISTRY_FILE), 'utf8'));
    assert.deepEqual(registry.sources, [IMPL_README]);
    assert.ok(registry.totals.entries > 0);
    assert.ok(registry.sourceManifest[IMPL_README].bytes > 0);
    assert.equal(runCli('--output', out, '--verify', '--sources', manifest).status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
