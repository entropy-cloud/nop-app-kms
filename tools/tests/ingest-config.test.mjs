// tools/tests/ingest-config.test.mjs — ingest-config 工具测试：
// fixture-only（真实 checkout 断言留给计划的 ingest-erp 键）：CLI 退出码、--self-test、
// 确定性字节、各来源计数、严重级分类与 --verify 的包内引用完整性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ingestConfig, renderPackage, writePackage, verifyPackage, makeFixtureRoot,
  BALANCE_INPUTS, VOUCHER_HEAD,
} from '../ingest-config.mjs';

const CLI = fileURLToPath(new URL('../ingest-config.mjs', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-config-test-'));
const runCli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function fixture() {
  const root = tmp();
  makeFixtureRoot(root);
  return root;
}

void test('CLI --self-test exits 0 and reports embedded fault-injection assertions', () => {
  const r = runCli('--self-test');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /assertions pass, exit 0/);
  assert.match(r.stdout, /candidate/);
});

void test('CLI writes the fixed five-file package on the fixture and exits 0', () => {
  const root = fixture();
  const out = path.join(root, '_out');
  try {
    const r = runCli('--input', root, '--output', out);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      fs.readdirSync(out).sort(),
      ['config-keys.json', 'dictionaries.json', 'indexes.json', 'manifest.json', 'voucher-templates.json'],
    );
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
    assert.equal(manifest.pipeline, 'model-package-v1');
    assert.equal(manifest.packageKind, 'config');
    assert.equal(manifest.tool.name, 'ingest-config');
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.files.length, 4);
    assert.ok(manifest.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes > 0));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('per-source counts and classification on the fixture', () => {
  const root = fixture();
  try {
    const r = ingestConfig({ inputRoot: root, generatedAt: 'T' });
    assert.deepEqual(r.totals, {
      keys: 10,
      constants: 7,
      configReads: 6,
      yamlKeys: 1,
      yamlTestOverrides: 2,
      candidates: 1,
      dictionaries: 2,
      ormDictRefs: 2,
      templateEntities: 2,
      templateFields: 8,
    });
    const byKey = new Map(r.keys.map((k) => [k.key, k]));
    // dot-form grammar: CONFIG_/CFG_ constants and config-read literals are keys; erp.err.* is not
    assert.equal(byKey.get('erp.audit.enabled').defaultValue, 'true');
    assert.ok(byKey.has('erp.t.read-only'));
    assert.ok(!byKey.has('erp.err.not-found'));
    assert.deepEqual(r.errorCodes, { count: 1 });
    assert.ok(!r.candidates.some((c) => c.value.startsWith('erp.err.')));
    // constant + default via both naming conventions
    assert.equal(byKey.get('erp-t.demo-enabled').defaultValue, '7');
    assert.equal(byKey.get('erp-t.approval-enabled').defaultValue, 'false');
    // shape-only literal is a candidate, never a key
    assert.ok(!byKey.has('erp-t.log-only'));
    assert.deepEqual(r.candidates, [{ value: 'erp-t.log-only', file: 'module-t/erp-t-service/src/main/java/app/erp/t/service/ErpTConfigUser.java', line: 9 }]);
    // test-source tagging
    assert.equal(byKey.get('erp-t.test-only').declarations[0].sourceScope, 'test');
    assert.equal(byKey.get('erp-t.demo-enabled').declarations[0].sourceScope, 'main');
    // yaml split: main application.yaml -> applicationDefaults, src/test/ -> testOverrides only
    assert.equal(byKey.get('erp-t.deploy-key').applicationDefaults.length, 1);
    assert.deepEqual(byKey.get('erp-t.deploy-key').testOverrides, [
      { file: 'module-t/erp-t-service/src/test/resources/application.yaml', path: 'erp-t.deploy-key', value: 'test-value' },
    ]);
    assert.ok(!byKey.has('erp-t.test-only-override'));
    // consumer context: additive method + heuristic role
    const jobConsumer = byKey.get('erp-t.job-window').consumers[0];
    assert.equal(jobConsumer.role, 'Job');
    assert.equal(jobConsumer.method, 'execute');
    assert.equal(jobConsumer.roleBasis, 'heuristic');
    assert.equal(byKey.get('erp-t.max-retry').consumers.find((c) => c.method === 'getRetryLimit')?.role, 'accessor');
    assert.equal(byKey.get('erp-t.approval-enabled').consumers[0].role, 'other');
    assert.ok(r.keys.every((k) => Array.isArray(k.testOverrides)));
    // dictionary options preserved; ORM mutual back-link
    const kind = r.dictionaries.find((d) => d.name === 'erp-t/kind');
    assert.deepEqual(kind.options, [{ value: 'A', label: '甲', description: 'first' }]);
    assert.deepEqual(kind.ormRefs.map((x) => [x.entity, x.prop]), [[VOUCHER_HEAD, 'businessType']]);
    assert.deepEqual(r.indexes.dictToOrmRefs['erp-t/kind'], [{ file: 'module-finance/model/app-erp-finance.orm.xml', entity: VOUCHER_HEAD, prop: 'businessType' }]);
    // voucher template structure
    const line = r.templates.find((t) => t.role === 'line');
    assert.deepEqual(line.balanceInputs, BALANCE_INPUTS);
    assert.ok(r.templates.every((t) => t.fields.every((f) => typeof f.line === 'number' && f.file.endsWith('.orm.xml'))));
    // severity classes: error-free real-shaped data, problems are diagnostics
    assert.equal(r.errors.length, 0);
    const codes = new Set(r.diagnostics.map((d) => d.code));
    assert.ok(codes.has('test-yaml-override-without-key'));
    for (const code of ['ambiguous-default', 'unresolved-constant-ref', 'dict-bad-yaml', 'dict-missing-field', 'external-dict-ref', 'dict-without-orm-ref', 'orm-source-excluded']) {
      assert.ok(codes.has(code), `missing diagnostic ${code}: ${[...codes]}`);
    }
    assert.ok(r.diagnostics.every((d) => ['error', 'diagnostic', 'info'].includes(d.severity)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('deterministic bytes: two runs differ only in manifest.generatedAt', () => {
  const root = fixture();
  try {
    const a = renderPackage(ingestConfig({ inputRoot: root, generatedAt: 'T1' }));
    const b = renderPackage(ingestConfig({ inputRoot: root, generatedAt: 'T2' }));
    const strip = (text) => text.replace(/"generatedAt": "[^"]*"/, '"generatedAt": "X"');
    for (const name of Object.keys(a)) {
      if (name === 'manifest.json') assert.equal(strip(a[name]), strip(b[name]));
      else assert.equal(a[name], b[name], name);
    }
    // only one timestamp in the manifest
    assert.equal((a['manifest.json'].match(/"generatedAt"/g) ?? []).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('--verify: standalone verify of a complete package exits 0, an injected broken link exits 1', () => {
  const root = fixture();
  const out = path.join(root, '_out');
  try {
    assert.equal(runCli('--input', root, '--output', out).status, 0);
    const ok = runCli('--output', out, '--verify');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /\[verify\] ok/);
    // inject a package-internal dangling index reference, refresh the manifest hash
    const idxPath = path.join(out, 'indexes.json');
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    idx.entityToFields['app.erp.ghost.Entity'] = ['ghostField'];
    fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2) + '\n');
    const manPath = path.join(out, 'manifest.json');
    const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
    const raw = fs.readFileSync(idxPath);
    const entry = man.files.find((f) => f.path === 'indexes.json');
    entry.sha256 = createHash('sha256').update(raw).digest('hex');
    entry.bytes = raw.length;
    fs.writeFileSync(manPath, JSON.stringify(man, null, 2) + '\n');
    const bad = runCli('--output', out, '--verify');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /index-dangling-reference/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

void test('verifyPackage: a corrupt package JSON is an error, a missing package is a usage error', () => {
  const root = fixture();
  const out = path.join(root, '_out');
  try {
    writePackage(out, renderPackage(ingestConfig({ inputRoot: root, generatedAt: 'T' })));
    assert.equal(verifyPackage(out).ok, true);
    fs.writeFileSync(path.join(out, 'config-keys.json'), '{ not json');
    const v = verifyPackage(out);
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.code === 'file-hash-mismatch'));
    assert.throws(() => verifyPackage(path.join(root, 'absent')), /package not found/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
