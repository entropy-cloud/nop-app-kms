import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  assertOutputPathAllowed,
  buildStdDomainCatalog,
  classifyStdDomain,
  DOMAIN_CATEGORIES,
  enumerateAuthorityXdefs,
  loadAuthorityCatalog,
  loadXDefinition,
  PRE_MERGE_FAST_PATH_HINTS,
  STD_DOMAIN_REGISTRY,
  UNMODELED_PLATFORM_JAVA_EXTENSION,
  UNMODELED_UNKNOWN_STD_DOMAIN,
  XDEFINITION_ROOT_ATTRS,
  XDEF_NODE_META_ATTRS,
} from '../xdef-metamodel.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(TOOLS, 'xdef-metamodel.mjs');
const CATALOG = path.join(TOOLS, 'data', 'dsl-semantic-view', 'xdef-catalog.json');
const AUTHORITY = '/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema';

const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('xdef.xdef root 14 xdef:* attributes and XDefNode fragment key attributes', () => {
  const def = loadXDefinition(path.join(AUTHORITY, 'xdef.xdef'), AUTHORITY);
  assert.equal(XDEFINITION_ROOT_ATTRS.length, 14);
  assert.deepEqual(Object.keys(def.rootAttrs).sort(), [...XDEFINITION_ROOT_ATTRS].sort());
  assert.equal(def.rootAttrs['xdef:default-extends'], 'v-path');
  assert.equal(def.rootAttrs['xdef:transform'], 'v-path');
  assert.equal(def.rootAttrs['xdef:parser-class'], 'class-name');
  assert.equal(def.rootAttrs['xdef:allow-unknown-std-domain'], 'boolean');
  assert.ok(def.file.startsWith('xdef.xdef:'));

  const xdefNode = def.defines.XDefNode;
  assert.ok(xdefNode, 'XDefNode named fragment must load');
  for (const key of ['xdef:name', 'xdef:ref', 'xdef:value', 'xdef:body-type',
    'xdef:unique-attr', 'xdef:key-attr', 'xdef:order-attr', 'xdef:mandatory',
    'xdef:ref-resolved', 'xdef:allow-multiple', 'xdef:support-extends',
    'xdef:default-override', 'xdef:internal', 'xdef:deprecated', 'xdef:unknown-attr',
    'xdef:bean-class', 'xdef:bean-body-type', 'xdef:bean-tag-prop']) {
    assert.ok(XDEF_NODE_META_ATTRS.includes(key), `meta attr declared: ${key}`);
  }
  // XDefNode 片段的属性规格落在 metaAttrs（值是 std domain 声明串，可分类、不猜型）
  assert.equal(xdefNode.metaAttrs['xdef-meta:name'], 'XDefNode');
  assert.equal(xdefNode.metaAttrs['xdef-meta:value'], 'def-type');
  assert.equal(xdefNode.metaAttrs['xdef:allow-multiple'], 'boolean');
  assert.equal(xdefNode.metaAttrs['xdef:bean-class'], 'class-name');
  assert.equal(xdefNode.metaAttrs['xdef:bean-child-name'], 'var-name');
  assert.equal(xdefNode.metaAttrs['xdef:bean-body-type'], 'generic-type');
  assert.equal(classifyStdDomain(xdefNode.metaAttrs['xdef:allow-multiple']).category, 'primitive');
  assert.equal(classifyStdDomain(xdefNode.metaAttrs['xdef:bean-class']).category, 'custom');
  assert.equal(classifyStdDomain(xdefNode.metaAttrs['xdef:bean-child-name']).category, 'custom');
  assert.equal(classifyStdDomain(xdefNode.metaAttrs['xdef:bean-body-type']).category, 'custom');
  assert.ok(xdefNode.file.startsWith('xdef.xdef:'));
});

test('authority enumeration excludes _dump/_tmp/target and yields 117 xdefs', () => {
  const files = enumerateAuthorityXdefs(AUTHORITY);
  assert.equal(files.length, 117);
  assert.ok(files.every((f) => f.endsWith('.xdef')));
  assert.ok(files.every((f) => !/(?:^|\/)(?:_dump|_tmp|target)(?:\/|$)/.test(f)));
});

test('closed std domain registry categories, modeling and unknown domain refusal', () => {
  assert.deepEqual(DOMAIN_CATEGORIES, ['primitive', 'enum', 'xpl', 'struct', 'custom']);
  assert.equal(classifyStdDomain('!string').category, 'primitive');
  assert.equal(classifyStdDomain('~boolean=false').category, 'primitive');
  assert.equal(classifyStdDomain('enum:io.nop.xlang.xdef.XDefOverride=merge').category, 'enum');
  assert.equal(classifyStdDomain('xpl-predicate').category, 'xpl');
  assert.equal(classifyStdDomain('csv-set').category, 'struct');
  assert.equal(classifyStdDomain('var-name').category, 'custom');
  assert.equal(classifyStdDomain('!@attr:name').disposition, 'NOT-A-DOMAIN');

  const unknown = classifyStdDomain('totally-made-up-domain');
  assert.equal(unknown.disposition, UNMODELED_UNKNOWN_STD_DOMAIN);
  assert.equal(unknown.category, null);
  assert.equal(STD_DOMAIN_REGISTRY['xdef-attr'].category, 'custom');
  assert.equal(STD_DOMAIN_REGISTRY['xpl-fn'].category, 'xpl');
  assert.ok(Object.values(STD_DOMAIN_REGISTRY).every((v) => DOMAIN_CATEGORIES.includes(v.category)));

  const synthetic = buildStdDomainCatalog([{
    sourcePath: 'fixture.xdef',
    stdDomainUses: [
      { raw: '!string', token: 'string', category: 'primitive', disposition: 'MODELED' },
      { raw: 'weird-domain', token: 'weird-domain', category: null, disposition: UNMODELED_UNKNOWN_STD_DOMAIN },
    ],
  }]);
  assert.equal(synthetic.declaredInAuthority.string.count, 1);
  assert.equal(synthetic.unknownCount, 1);
  assert.deepEqual(synthetic.unknown['weird-domain'].occurrences[0].sourcePath, 'fixture.xdef');
});

test('platform-java-extension and pre-merge fast-path hints are registered without merge logic', () => {
  const catalog = loadAuthorityCatalog(AUTHORITY);
  const keys = new Set(catalog.unmodeled.map((u) => u.key));
  for (const k of ['xdef:transform', 'xdef:transformer-class', 'xdef:parser-class', 'x:post-parse', 'x:config']) {
    assert.ok(keys.has(k), `unmodeled key: ${k}`);
  }
  assert.ok(catalog.unmodeled.every((u) => u.reason === UNMODELED_PLATFORM_JAVA_EXTENSION));
  assert.deepEqual(PRE_MERGE_FAST_PATH_HINTS, ['x:validated', 'x:dump']);
  assert.equal(catalog.preMergeFastPathHints.policy, 'registered-only-no-merge-logic');
  assert.deepEqual(catalog.preMergeFastPathHints.occurrences.map((h) => h.key).sort(), ['x:dump', 'x:validated']);
});

test('authority catalog loads 117/117, deterministic key-sorted runId, no timestamps', () => {
  const first = loadAuthorityCatalog(AUTHORITY);
  const second = loadAuthorityCatalog(AUTHORITY);
  assert.equal(first.loadedCount, 117);
  assert.equal(first.parseErrorCount, 0);
  assert.equal(first.fileCount, 117);
  assert.equal(first.runId, second.runId);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.ok(Object.keys(first.stdDomains.declaredInAuthority).length >= 50);
  assert.ok(first.definitions.reduce((a, d) => a + d.stdDomainUses.length, 0) > 1000);
  assert.ok(!JSON.stringify(first).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/));
  // 序列化形态（非内存对象）必须是键排序确定性 JSON
  const serialize = (v) => JSON.stringify(v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, JSON.parse(serialize(v[k]))]))
    : v);
  assert.equal(serialize(first), JSON.stringify(JSON.parse(serialize(first))));
});

test('--out refuses any path containing analyzed segment with exit 2 and no writes', () => {
  const analyzedDir = path.join(TOOLS, '..', 'analyzed');
  assert.throws(() => assertOutputPathAllowed(path.join(analyzedDir, 'catalog.json')), /refused/);
  assert.throws(() => assertOutputPathAllowed('analyzed/catalog.json'), /refused/);
  assert.throws(() => assertOutputPathAllowed('a/analyzed/b.json'), /refused/);
  assert.doesNotThrow(() => assertOutputPathAllowed('tools/data/dsl-semantic-view/xdef-catalog.json'));

  const target = path.join(analyzedDir, 'wi1-should-not-exist.json');
  const existed = fs.existsSync(target);
  const res = runCli(['--out', target]);
  assert.equal(res.status, 2);
  assert.equal(fs.existsSync(target), existed);
});

test('CLI --out deterministic byte-identical and --std-domains closed summary', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xdef-wi1-'));
  try {
    const out1 = path.join(dir, 'catalog1.json');
    const out2 = path.join(dir, 'catalog2.json');
    const r1 = runCli(['--out', out1]);
    const r2 = runCli(['--out', out2]);
    assert.equal(r1.status, 0);
    assert.equal(r2.status, 0);
    assert.equal(fs.readFileSync(out1, 'utf8'), fs.readFileSync(out2, 'utf8'));
    const summary = JSON.parse(r1.stdout);
    assert.equal(summary.loadedCount, 117);
    assert.equal(summary.parseErrorCount, 0);

    const rs = runCli(['--std-domains']);
    assert.equal(rs.status, 0);
    const s = JSON.parse(rs.stdout);
    assert.deepEqual(s.categories, DOMAIN_CATEGORIES);
    assert.equal(s.fileCount, 117);
    assert.equal(s.parseErrorCount, 0);
    assert.ok(s.declaredInAuthorityCount > 0);
    assert.equal(s.runId, summary.runId);
    assert.ok(Object.values(s.unknown).every((u) => u.disposition === UNMODELED_UNKNOWN_STD_DOMAIN));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('committed xdef-catalog.json matches live authority output byte-for-byte', () => {
  assert.ok(fs.existsSync(CATALOG));
  const live = loadAuthorityCatalog(AUTHORITY);
  const committed = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  assert.equal(committed.runId, live.runId);
  assert.equal(committed.loadedCount, 117);
  assert.equal(committed.parseErrorCount, 0);
  const canonical = (v) => Array.isArray(v) ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]))
      : v;
  assert.equal(JSON.stringify(canonical(committed)), JSON.stringify(canonical(live)));
});
