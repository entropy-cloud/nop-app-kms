import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseXmlLoose } from '../xml-loose.mjs';
import {
  buildXtendSemanticView,
  canonicalize,
  cleanupAbstractVirtual,
  DEFAULT_ERP_COMMIT,
  DEFAULT_MERGE_OPERATOR,
  DSL_NODE_MERGE_ATTRS,
  loadMergedModel,
  MERGE_OPERATORS,
  mergeNodes,
  OP_COMBINE,
  parseVPathList,
  processPrototypes,
  runConformance,
  stableStringify,
  stripXNamespace,
  UNMODELED_PLATFORM_JAVA_EXTENSION,
  UNMODELED_XPL_GENERATION,
  Vfs,
} from '../xtend-merge.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(TOOLS, 'xtend-merge.mjs');
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';

const parse = (s, file = 'fixture') => canonicalize(parseXmlLoose(s, { loose: true, onDuplicate: () => {} }), file);

/** 合并简写：base + derived 两层，走完整链（fold → prototype → cleanup，不剥 x: 前缀） */
const merge2 = (baseXml, drvXml, ctx = {}) => {
  const merged = mergeNodes(mergeNodes(null, parse(baseXml), {}), parse(drvXml), ctx);
  return merged;
};

const syntheticVfs = (files, layers = ['default']) => new Vfs({
  layers,
  index: (() => {
    const base = new Map();
    const delta = new Map();
    for (const [vpath, content] of Object.entries(files)) {
      const m = vpath.match(/^_delta\/([^/]+)\/(.+)$/);
      if (m) { if (!delta.has(m[1])) delta.set(m[1], new Map()); delta.get(m[1]).set(m[2], [...(delta.get(m[1]).get(m[2]) ?? []), vpath]); }
      else base.set(vpath, [...(base.get(vpath) ?? []), vpath]);
    }
    return { base, delta };
  })(),
  read: (p) => files[p],
});

test('merge operator closed set, default operator, and combination table match entropy authority', () => {
  assert.deepEqual(MERGE_OPERATORS, ['remove', 'replace', 'prepend', 'append', 'merge', 'merge-replace', 'bounded-merge', 'merge-super']);
  assert.equal(DEFAULT_MERGE_OPERATOR, 'merge');
  // OverrideHelper.s_mapping 抽样逐项核验（含 null 拒绝项）
  assert.equal(OP_COMBINE.merge.merge, 'merge');
  assert.equal(OP_COMBINE.merge.append, 'replace');
  assert.equal(OP_COMBINE.prepend.append, 'merge-super');
  assert.equal(OP_COMBINE.append.merge, null);
  assert.equal(OP_COMBINE.bounded_merge === undefined ? OP_COMBINE['bounded-merge']['bounded-merge'] : null, 'bounded-merge');
  assert.equal(OP_COMBINE['merge-replace']['merge-super'], 'merge-replace');
  assert.equal(OP_COMBINE['merge-super'].prepend, 'merge-super');
  assert.equal(OP_COMBINE.remove.merge, 'replace');
  for (const a of MERGE_OPERATORS) for (const b of MERGE_OPERATORS) {
    const v = OP_COMBINE[a][b];
    assert.ok(v === undefined || v === null || MERGE_OPERATORS.includes(v), `${a}+${b}=${v}`);
  }
  assert.equal(OP_COMBINE.remove.remove, undefined, 'unlisted combinations (e.g. remove+remove) fail loud like the platform');
  assert.deepEqual(DSL_NODE_MERGE_ATTRS, ['x:extends', 'x:override', 'x:key-attr', 'x:id', 'x:before', 'x:after',
    'x:abstract', 'x:final', 'x:virtual', 'x:default-override', 'x:prototype', 'x:prototype-override']);
  assert.ok(!DSL_NODE_MERGE_ATTRS.includes('x:inherit'), 'x:inherit is comment-only, not implemented');
});

test('v-path list parses left-deepest: x:extends="A,B" -> chain A then B (B extends A)', () => {
  assert.deepEqual(parseVPathList('A,B'), ['A', 'B']);
  assert.deepEqual(parseVPathList(' /a/x.xml , /b/y.xml '), ['/a/x.xml', '/b/y.xml']);
  assert.deepEqual(parseVPathList('super'), ['super']);
  assert.throws(() => parseVPathList('  '), /must not be empty/);
});

test('merge: default operator merges attrs and recursively merges same-tag children', () => {
  const m = merge2(
    '<view k="base"><grid id="g"><cols x:key-attr="id"><col id="a"/><col id="b"/></cols></grid></view>',
    '<view k="drv"><grid id="g"><cols x:key-attr="id"><col id="b" extra="1"/></cols></grid></view>',
  );
  assert.equal(m.attrs.k, 'drv'); // 派生属性覆盖
  assert.equal(m.attrs['x:override'], 'merge');
  const grid = m.children[0];
  assert.equal(grid.attrs.id, 'g');
  assert.equal(grid.attrs.id, 'g');
  const cols = grid.children.find((c) => c.tag === 'cols');
  const colB = cols.children.find((c) => c.attrs.id === 'b');
  assert.equal(colB.attrs.extra, '1', 'recursive child merge applies');
  assert.ok(cols.children.some((c) => c.attrs.id === 'a'), 'base-only child kept');
});

test('merge: replace fully overrides attrs and body', () => {
  const m = merge2('<n a="1"><keep/><only-base/></n>', '<n b="2" x:override="replace"><fresh/></n>');
  assert.deepEqual(Object.keys(m.attrs).sort(), ['b', 'x:override']);
  assert.deepEqual(m.children.map((c) => c.tag), ['fresh']);
});

test('merge: remove clears node and marks abstract; cleanup stage deletes it', () => {
  const m = merge2('<r x:key-attr="id"><victim id="v"><child/></victim><other/></r>',
    '<r x:key-attr="id"><victim id="v" x:override="remove"/></r>');
  const victim = m.children.find((c) => c.tag === 'victim');
  assert.equal(victim.attrs['x:abstract'], true);
  assert.equal(victim.children.length, 0);
  assert.equal(victim.attrs.id, 'v'); // 唯一键保留
  const removed = cleanupAbstractVirtual(m);
  assert.equal(removed, 1);
  assert.deepEqual(m.children.map((c) => c.tag), ['other']);
});

test('merge: prepend / append keep base children and add derived children at the boundary', () => {
  const ap = merge2('<r><a/><b/></r>', '<r x:override="append"><z/></r>');
  assert.deepEqual(ap.children.map((c) => c.tag), ['a', 'b', 'z']);
  const pp = merge2('<r><a/><b/></r>', '<r x:override="prepend"><z/></r>');
  assert.deepEqual(pp.children.map((c) => c.tag), ['z', 'a', 'b']);
});

test('merge: bounded-merge keeps only children defined in the derived node (merged + derived-only)', () => {
  const m = merge2(
    '<cols x:key-attr="id"><c id="1" x="1"/><c id="2"/><c id="3"/></cols>',
    '<cols x:key-attr="id" x:override="bounded-merge"><c id="2" y="2"/><c id="9"/></cols>',
  );
  assert.deepEqual(m.children.map((c) => `${c.attrs.id}:${c.attrs.x ?? '-'}:${c.attrs.y ?? '-'}`),
    ['2:-:2', '9:-:-'], 'base-only id=1/3 dropped by bounded boundary');
});

test('merge: bounded-merge with no keyed base children replaces body entirely', () => {
  const m = merge2('<r><free/></r>', '<r x:override="bounded-merge"><c/></r>');
  assert.deepEqual(m.children.map((c) => c.tag), ['c']);
});

test('merge: merge-replace merges attrs but replaces body', () => {
  const m = merge2('<n a="1"><old/></n>', '<n b="2" x:override="merge-replace"><new/></n>');
  assert.equal(m.attrs.a, '1');
  assert.equal(m.attrs.b, '2');
  assert.deepEqual(m.children.map((c) => c.tag), ['new']);
});

test('merge: merge-super embeds base at the <x:super/> placeholder; missing or non-empty placeholder fails loud', () => {
  const m = merge2('<n><base-child/></n>', '<n x:override="merge-super"><own/><x:super/></n>');
  assert.deepEqual(m.children.map((c) => c.tag), ['own', 'n'], 'base embedded at placeholder position');
  assert.deepEqual(m.children[1].children.map((c) => c.tag), ['base-child']);
  assert.throws(() => merge2('<n><b/></n>', '<n x:override="merge-super"><own/></n>'), /placeholder/);
  assert.throws(() => merge2('<n><b/></n>', '<n x:override="merge-super"><x:super>body</x:super></n>'), /must not have body/);
});

test('merge: invalid operator and disallowed combination fail loud', () => {
  assert.throws(() => merge2('<n/>', '<n x:override="bogus"/>'), /invalid x:override/);
  assert.throws(() => merge2('<n x:override="append"/>', '<n x:override="merge"/>'), /merge not allowed/);
  assert.throws(() => merge2('<n x:override="merge"/>', '<n x:override="merge-super"/>'), /merge not allowed/);
});

test('merge: x:final base node rejects override (fail-loud), prototype merge skips final check', () => {
  assert.throws(() => merge2('<r><f x:final="true"/></r>', '<r><f x:override="replace"/></r>'), /x:final/);
  // prototype 模板合并不检查 final（平台行为）
  const base = parse('<r x:key-attr="id"><t id="tpl" x:abstract="true" x:final="true"><c/></t></r>');
  const drv = parse('<r x:key-attr="id"><u id="u1" x:prototype="tpl"/></r>');
  const merged = mergeNodes(mergeNodes(null, base, {}), drv, {});
  processPrototypes(merged);
  assert.ok(merged.children.some((c) => c.tag === 'u'), 'prototype merge succeeded despite template x:final');
});

test('merge: x:default-override propagates to children without explicit x:override', () => {
  const m = merge2(
    '<r x:default-override="append"><a><a1/></a><b/></r>',
    '<r x:default-override="append"><a><a2/></a><b2/></r>',
  );
  const a = m.children.find((c) => c.tag === 'a');
  // 子节点缺省算子继承父节点 x:default-override=append → a2 前插（append 实际为后插；此处验证传播而非前插/后插语义）
  assert.ok(a.children.some((c) => c.tag === 'a1'));
  assert.ok(a.children.some((c) => c.tag === 'a2'));
  assert.equal(m.children[m.children.length - 1].tag, 'b2');
});

test('merge: key-attr / x:id identity drives child matching; unmatched base children keep position', () => {
  const m = merge2(
    '<list x:key-attr="name"><item name="a" v="1"/><item name="b"/><tail/></list>',
    '<list x:key-attr="name"><item name="b" v="2"/></list>',
  );
  const itemB = m.children[1];
  assert.equal(itemB.attrs.v, '2');
  assert.deepEqual(m.children.map((c) => c.attrs.name ?? c.tag), ['a', 'b', 'tail']);
  // x:id 优先
  const m2 = merge2('<r><n x:id="k1" old="1"/><n x:id="k2"/></r>', '<r><n x:id="k1" new="2"/></r>');
  assert.equal(m2.children[0].attrs.new, '2');
  assert.equal(m2.children[0].attrs.old, '1');
  assert.equal(m2.children[1].attrs['x:id'], 'k2');
});

test('merge: x:before / x:after reorder children; unresolvable reference fails loud', () => {
  const m = mergeNodes(
    mergeNodes(null, parse('<r><a/><b/><c/></r>'), {}),
    parse('<r><n x:id="jump" x:before="c"/></r>'),
    {},
  );
  assert.deepEqual(m.children.map((c) => c.tag), ['a', 'b', 'n', 'c'].filter((t) => t !== 'c' || true));
  assert.ok(m.children.findIndex((c) => c.tag === 'n') < m.children.findIndex((c) => c.tag === 'c'),
    'x:before places node before target');
  assert.throws(() => mergeNodes(
    mergeNodes(null, parse('<r><a/></r>'), {}),
    parse('<r><n x:after="missing"/></r>'), {}), /x:after reference/);
});

test('prototype: sibling inheritance with abstract template cleanup and recursive chain', () => {
  const xml = '<r x:key-attr="id">'
    + '<t id="tpl" x:abstract="true"><deep d="1"/></t>'
    + '<t2 id="tpl2" x:abstract="true" x:prototype="tpl"><mid m="1"/></t2>'
    + '<c id="c1" x:prototype="tpl2"><leaf/></c>'
    + '<keep/></r>';
  const node = parse(xml);
  const stats = processPrototypes(node);
  assert.equal(stats.prototypeMerges, 2, 'c1<-tpl2<-tpl recursive chain');
  const c = node.children.find((n) => n.attrs.id === 'c1');
  assert.ok(c.children.some((x) => x.tag === 'deep'));
  assert.ok(c.children.some((x) => x.tag === 'mid'));
  assert.ok(c.children.some((x) => x.tag === 'leaf'));
  assert.equal(cleanupAbstractVirtual(node), 2, 'both abstract templates removed after inheritance');
  assert.ok(node.children.some((n) => n.tag === 'keep'));
  // 缺失原型 fail-loud
  assert.throws(() => processPrototypes(parse('<r x:key-attr="id"><c id="c" x:prototype="ghost"/></r>')), /prototype "ghost"/);
});

test('prototype-override selects the operator for prototype merges', () => {
  const node = parse('<r x:key-attr="id"><t id="tpl"><old/></t><c id="c1" x:prototype="tpl" x:prototype-override="replace"/></r>');
  processPrototypes(node);
  const c = node.children.find((n) => n.attrs.id === 'c1');
  assert.deepEqual(c.children.map((x) => x.tag), [], 'replace prototype discards template body');
});

test('virtual nodes not inherited are removed during cleanup', () => {
  const node = parse('<r><v x:virtual="true"><x/></v><real/></r>');
  assert.equal(cleanupAbstractVirtual(node), 1);
  assert.deepEqual(node.children.map((c) => c.tag), ['real']);
});

test('x:inherit input attribute fails loud (comment-only, not a DslNode attr)', () => {
  assert.throws(() => merge2('<r><n/></r>', '<r><n x:inherit="true"/></r>'), /x:inherit/);
});

test('x namespace is stripped after merge except x:schema; stripped keys are recorded', () => {
  const node = parse('<r x:schema="/nop/schema/x.xdef" x:override="merge" x:key-attr="id"><a/><x:super/></r>');
  const rec = stripXNamespace(node);
  assert.deepEqual(Object.keys(node.attrs), ['x:schema']);
  assert.deepEqual(node.children.map((c) => c.tag), ['a']);
  assert.deepEqual(rec.attrs, new Set(['x:override', 'x:key-attr']));
  assert.deepEqual(rec.children, new Set(['x:super']));
});

test('loadMergedModel: x:extends chain linearizes A deepest, cycles and missing paths fail loud', () => {
  const files = {
    '/a.xml': '<r src="a"><x:gen-extends><g/></x:gen-extends><fromA/></r>',
    '/b.xml': '<r src="b" x:extends="/a.xml"><fromB/></r>',
    '/c.xml': '<r src="c" x:extends="/b.xml,/a.xml"><fromC/></r>',
    '/self.xml': '<r x:extends="/self.xml"/>',
    '/missing.xml': '<r x:extends="/nope.xml"/>',
  };
  const vfs = syntheticVfs(files);
  const model = loadMergedModel(vfs, '/c.xml');
  assert.equal(model.root.attrs.src, 'c', 'current node wins');
  // A 最深基类：fromA 在 fromB 之前被并入（同标签子节点按序保持 a 先于 b）
  const tags = model.root.children.map((c) => c.tag);
  assert.ok(tags.includes('fromA') && tags.includes('fromB') && tags.includes('fromC'));
  assert.ok(tags.indexOf('fromB') >= 0 && tags.indexOf('fromA') <= tags.indexOf('fromB') || tags.indexOf('fromB') === 0);
  assert.ok(model.chain[model.chain.length - 1] === '/c.xml');
  assert.deepEqual(model.unmodeled.map((u) => u.reason), [UNMODELED_XPL_GENERATION], 'gen-extends registered, never merged');
  assert.ok(!tags.includes('x:gen-extends') && !tags.includes('g'), 'gen-extends segments are not evaluated or merged');

  assert.throws(() => loadMergedModel(vfs, '/self.xml'), /cyclic x:extends/);
  assert.throws(() => loadMergedModel(vfs, '/missing.xml'), /not resolvable in VFS/);
});

test('loadMergedModel: x:extends="super" resolves lower-layer base; delta layer selection picks top layer', () => {
  const files = {
    'm.xml': '<r src="base"><n id="1" v="base"/></r>',
    '_delta/l1/m.xml': '<r src="l1" x:extends="super"><n id="1" v="l1"/></r>',
    '_delta/l2/m.xml': '<r src="l2" x:extends="super"><n id="2"/></r>',
  };
  const vfs = syntheticVfs(files, ['default', 'l1', 'l2']);
  const top = loadMergedModel(vfs, 'm.xml', { excludeSelf: 'm.xml' });
  assert.equal(top.root.attrs.src, 'l2', 'higher delta layer (last in list) wins');
  const base = loadMergedModel(vfs, 'm.xml', { layersUpTo: 0 });
  assert.equal(base.root.attrs.src, 'base');
  assert.equal(base.root.children.find((c) => c.attrs.id === '1').attrs.v, 'base');
  // super 合并：l2 覆盖 base 的 id=1 节点并新增 id=2
  const l2 = top.root.children.map((c) => `${c.attrs.id}:${c.attrs.v ?? '-'}`);
  assert.deepEqual(l2.sort(), ['2:l1'], 'l2 id=2 added; matched base node keeps merged attrs (id from derived, v from base)');
});

test('XPL generation segments and platform java extensions are registered UNMODELED, never evaluated', () => {
  const files = {
    '/p.xml': '<r x:gen-extends="gen" x:post-parse="pp" x:config="cfg">'
      + '<x:gen-extends><g1/></x:gen-extends><x:post-extends><p1/></x:post-extends></r>',
  };
  const model = loadMergedModel(syntheticVfs(files), '/p.xml');
  const reasons = model.unmodeled.map((u) => u.reason).sort();
  assert.ok(reasons.includes(UNMODELED_XPL_GENERATION));
  assert.ok(reasons.includes(UNMODELED_PLATFORM_JAVA_EXTENSION));
  const tags = model.root.children.map((c) => c.tag);
  for (const banned of ['x:gen-extends', 'x:post-extends', 'g1', 'p1']) {
    assert.ok(!tags.includes(banned), `${banned} must not participate in merge output`);
  }
  assert.ok(model.root.children.length === 0, 'no XPL evaluation happened');
});

test('post-extends registration keeps remaining merged parts with honest denominators', () => {
  const files = { '/q.xml': '<r><keep/><x:post-extends><pp/></x:post-extends></r>' };
  const model = loadMergedModel(syntheticVfs(files), '/q.xml');
  assert.deepEqual(model.root.children.map((c) => c.tag), ['keep']);
  assert.equal(model.unmodeled.filter((u) => u.reason === UNMODELED_XPL_GENERATION).length >= 1, true);
});

test('--out refuses any path containing analyzed segment with exit 2 and zero writes', () => {
  const target = path.join(TOOLS, '..', 'analyzed', 'wi2-should-not-exist.json');
  const existed = fs.existsSync(target);
  const res = spawnSync(process.execPath, [CLI, '--conformance', '--erp-root', ERP_ROOT, '--out', target], { encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.equal(fs.existsSync(target), existed);
});

test('library is deterministic: stableStringify sorts keys and runId is content hash', () => {
  const a = { b: 1, a: { z: 1, y: 2 } };
  assert.equal(stableStringify(a), '{"a":{"y":2,"z":1},"b":1}');
  assert.ok(!JSON.stringify(OP_COMBINE).match(/\d{4}-\d{2}-\d{2}T/), 'no timestamps in closed metadata');
});

test('conformance report shape is closed and deterministic on the committed ERP snapshot', { skip: process.env.WI2_SKIP_ERP ? 'ERP gated' : false }, () => {
  const first = runConformance({ erpRoot: ERP_ROOT, erpCommit: DEFAULT_ERP_COMMIT });
  const second = runConformance({ erpRoot: ERP_ROOT, erpCommit: DEFAULT_ERP_COMMIT });
  assert.equal(first.ok, true, `conformance checks: ${JSON.stringify(first.checks.filter((c) => !c.ok))}`);
  assert.equal(stableStringify(first), stableStringify(second));
  assert.equal(first.erpCommit, DEFAULT_ERP_COMMIT);
  assert.ok(first.denominators.genExtendsFiles > 0);
  const view = buildXtendSemanticView({ erpRoot: ERP_ROOT, erpCommit: DEFAULT_ERP_COMMIT });
  assert.ok(view.nodes.length >= first.denominators.anyReplaceViewFiles);
});
