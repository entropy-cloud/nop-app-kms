// tests/config-corpus.test.ts — config package (packageKind 'config') chunk projection:
// one chunk per config key / dictionary / voucher template entity, deterministic output,
// required-JSON failure semantics, and indexMain integration (indexed + stale cleanup).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configPackageChunks, CONFIG_PACKAGE_KIND, moduleOfPath } from '../src/config-corpus.ts';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';

const HEAD = 'app.erp.fin.dao.entity.ErpFinVoucherTemplate';
const LINE = 'app.erp.fin.dao.entity.ErpFinVoucherTemplateLine';
const CT_CONFIGS = 'module-contract/erp-ct-service/src/main/java/app/erp/ct/service/ErpCtConfigs.java';
const CT_BIZ = 'module-contract/erp-ct-service/src/main/java/app/erp/ct/service/entity/ErpCtContractBizModel.java';
const INV_ORM = 'module-inventory/model/app-erp-inventory.orm.xml';
const FIN_ORM = 'module-finance/model/app-erp-finance.orm.xml';

type PackageOpts = { omit?: string; corrupt?: string };

function makePackage(dir: string, opts: PackageOpts = {}) {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: unknown) => {
    if (opts.omit === name) return;
    const body = opts.corrupt === name ? '{ not json' : JSON.stringify(value, null, 2) + '\n';
    writeFileSync(path.join(dir, name), body);
  };
  write('manifest.json', {
    pipeline: 'model-package-v1',
    packageKind: 'config',
    tool: { name: 'ingest-config', version: '1.0.0' },
  });
  write('config-keys.json', {
    keys: [
      {
        key: 'erp-ct.approval-enabled',
        defaultValue: 'false',
        declarations: [
          {
            file: CT_CONFIGS, line: 20, fieldName: 'CFG_APPROVAL_ENABLED', holderClass: 'ErpCtConfigs',
            kind: 'constant', comment: '/** 审批开关。 */', commentStyle: 'javadoc', sourceScope: 'main',
          },
        ],
        consumers: [
          { file: CT_BIZ, line: 147, symbol: 'submit', via: 'constant', sourceScope: 'main' },
        ],
        applicationDefaults: [],
      },
      { key: 'erp-inv.allow-negative-stock', declarations: [], consumers: [], applicationDefaults: [] },
    ],
    candidates: [],
  });
  write('dictionaries.json', {
    dictionaries: [
      {
        name: 'erp-inv/ownership-type', label: '所有权类型', locale: 'zh-CN', valueType: 'string',
        description: 'ownership kinds', options: [{ value: 'OWNED', label: '自有', description: 'own stock' }],
        module: 'inventory', source: { file: 'module-inventory/erp-inv-meta/src/main/resources/_vfs/dict/erp-inv/ownership-type.dict.yaml', sha256: 'a'.repeat(64) },
        ormRefs: [{ file: INV_ORM, entity: 'app.erp.inv.dao.entity.ErpInvOwnershipTransfer', prop: 'ownershipType' }],
      },
    ],
  });
  write('voucher-templates.json', {
    balanceInputs: ['dcDirection', 'amountExpression', 'subjectCode'],
    templates: [
      {
        entity: HEAD, role: 'head', displayName: '凭证模板', file: FIN_ORM, line: 587,
        fields: [{ name: 'code', displayName: '模板编码', stdDataType: 'string', mandatory: true, file: FIN_ORM, line: 590 }],
        relations: [{ kind: 'to-many', name: 'lines', ref: LINE, tagSet: 'pub' }],
      },
      {
        entity: LINE, role: 'line', displayName: '凭证模板行', file: FIN_ORM, line: 623,
        balanceInputs: ['dcDirection', 'amountExpression', 'subjectCode'],
        fields: [{ name: 'dcDirection', displayName: '借贷方向', stdDataType: 'string', dict: 'erp-fin/dc-direction', file: FIN_ORM, line: 628 }],
        relations: [{ kind: 'to-one', name: 'template', ref: HEAD, tagSet: 'pub' }],
      },
    ],
  });
  write('indexes.json', {
    keyToFile: { 'erp-ct.approval-enabled': [CT_BIZ, CT_CONFIGS] },
    dictToOrmRefs: { 'erp-inv/ownership-type': [{ file: INV_ORM, entity: 'app.erp.inv.dao.entity.ErpInvOwnershipTransfer', prop: 'ownershipType' }] },
    entityToFields: { [HEAD]: ['code'], [LINE]: ['dcDirection'] },
    consumerToKeys: { [CT_BIZ]: ['erp-ct.approval-enabled'] },
  });
}

void test('configPackageChunks: one chunk per key/dictionary/template, ids in keywords, deterministic', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-config-'));
  const dir = path.join(root, 'erp-config');
  try {
    makePackage(dir);
    const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const chunks = await configPackageChunks(dir, manifest);
    assert.equal(CONFIG_PACKAGE_KIND, 'config');
    assert.deepEqual(chunks.map((c) => c.kind), ['config-key', 'config-key', 'dictionary', 'voucher-template', 'voucher-template']);
    assert.deepEqual(chunks.map((c) => c.ord), [0, 1, 2, 3, 4]);
    const ct = chunks[0];
    assert.equal(ct.title, 'config: erp-ct.approval-enabled');
    assert.ok(ct.keywords.includes('key=erp-ct.approval-enabled'));
    assert.ok(ct.keywords.includes('module=contract'), JSON.stringify(ct.keywords));
    assert.ok(ct.keywords.includes(`source=${CT_BIZ}`));
    assert.ok(ct.keywords.includes(`source=${CT_CONFIGS}`));
    // every distinct module/source is kept (never a single arbitrary pick)
    assert.deepEqual(ct.keywords.filter((k: string) => k.startsWith('module=')), ['module=contract']);
    assert.ok(ct.text.includes('default: false'));
    assert.ok(ct.text.includes('/** 审批开关。 */'));
    assert.ok(ct.text.includes(`${CT_BIZ}:147 submit`));
    const dict = chunks[2];
    assert.equal(dict.title, 'dict: erp-inv/ownership-type');
    assert.ok(dict.keywords.includes('dict=erp-inv/ownership-type'));
    assert.ok(dict.keywords.includes('orm-refs=1'));
    assert.ok(dict.text.includes('OWNED (自有): own stock'));
    const line = chunks[4];
    assert.equal(line.title, `voucher-template: ${LINE}`);
    assert.ok(line.keywords.includes(`entity=${LINE}`));
    assert.ok(line.text.includes('balanceInputs: dcDirection, amountExpression, subjectCode'));
    assert.ok(line.text.includes('to-one template'));
    // deterministic: a second projection is byte-equal
    assert.deepEqual(await configPackageChunks(dir, manifest), chunks);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('configPackageChunks: missing or corrupt required JSON throws (no half package)', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-config-'));
  try {
    const missing = path.join(root, 'missing');
    makePackage(missing, { omit: 'indexes.json' });
    await assert.rejects(configPackageChunks(missing, {}), /ENOENT|indexes\.json/);
    const corrupt = path.join(root, 'corrupt');
    makePackage(corrupt, { corrupt: 'dictionaries.json' });
    await assert.rejects(configPackageChunks(corrupt, {}), /JSON|Unexpected|dictionaries/);
    const noKeys = path.join(root, 'no-keys');
    makePackage(noKeys);
    writeFileSync(path.join(noKeys, 'config-keys.json'), JSON.stringify({ nope: true }));
    await assert.rejects(configPackageChunks(noKeys, {}), /config-keys\.json has no keys\[\]/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('indexMain: config package is indexed as docClass config and dropped when it vanishes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-config-index-'));
  try {
    const pkg = path.join(root, 'erp-config');
    makePackage(pkg);
    const cfg = path.join(root, 'config.yaml');
    writeFileSync(
      cfg,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, 'index-data')}`,
        'embedding:',
        '  adapter: none',
      ].join('\n'),
    );
    const dbPath = path.join(root, 'index-data', 'kb.sqlite');
    assert.equal(await indexMain(['--root', root, '--config', cfg, '--json']), 0);
    let store = openStore(dbPath);
    const doc = store.getDoc('erp-config');
    assert.ok(doc);
    assert.equal(doc.class, 'config');
    assert.equal(doc.chunk_count, 5);
    store.close();

    // package vanishes -> stale cleanup drops class='config'
    rmSync(pkg, { recursive: true, force: true });
    assert.equal(await indexMain(['--root', root, '--config', cfg, '--json']), 0);
    store = openStore(dbPath);
    assert.equal(store.getDoc('erp-config'), null);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('moduleOfPath: module-<id> segment wins, else first path segment', () => {
  assert.equal(moduleOfPath('module-contract/erp-ct-service/x.java'), 'contract');
  assert.equal(moduleOfPath('app-erp-all/src/x.java'), 'app-erp-all');
});
