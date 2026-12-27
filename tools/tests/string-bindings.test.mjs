#!/usr/bin/env node
// string-bindings.test.mjs — M2-WI4 ingest-string-bindings 工具自测（node:test，零外部依赖）。
// 夹具覆盖：五模式字面量提取（<source> 存在性 / inject / thisObj.invoke / @mutation: / @query:）、
// gap 四类、view 引用三级解析、feature join（直接边 / file-expanded 展开 / unmatched）、
// --verify 防篡改、确定性输出、schema 违规 exit 1、entry-chain 贯通。
// Plan: docs/plans/erp-change-impact/2026-12-27-1000-wi4-string-bindings-plan.md

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'ingest-string-bindings.mjs');
import { parseXbizText, parseViewText, buildEdges, PLATFORM_CRUD_ACTIONS, AUDIT_CROSS_CHECK } from '../ingest-string-bindings.mjs';

function makeFixtures() {
  const root = mkdtempSync(path.join(tmpdir(), 'wi4-fixture-'));
  const erp = path.join(root, 'erp');
  const analyzed = path.join(root, 'analyzed');
  const vfs = (mod, ...rest) => path.join(erp, `module-${mod}`, `${mod}-service`, 'src', 'main', 'resources', '_vfs', ...rest);
  const web = (mod, ...rest) => path.join(erp, `module-${mod}`, `${mod}-web`, 'src', 'main', 'resources', '_vfs', ...rest);

  // xbiz：approve 带 <source> + inject + thisObj.invoke；deny 带 unresolved inject；根级 feat 绑定（join 用，不重扫）
  const demoXbiz = `<?xml version="1.0" encoding="UTF-8" ?>
<biz feat:featId="DEMO-001" x:extends="_ErpDemo.xbiz">
    <actions>
        <mutation name="approve">
            <source><c:script><![CDATA[
                const entity = thisObj.invoke("requireEntity", {id}, null, svcCtx);
                return inject('app.demo.service.processor.ErpDemoApproveProcessor').approve(id, svcCtx);
            ]]></c:script></source>
        </mutation>
        <mutation name="deny">
            <source><c:script><![CDATA[
                return inject('no.such.platform.Bean').deny(id, svcCtx);
            ]]></c:script></source>
        </mutation>
        <action name="probe">
            <source><c:script><![CDATA[
                thisObj.invoke("notDeclared", {});
            ]]></c:script></source>
        </action>
    </actions>
</biz>
`;
  // codegen 生成 biz 基座（codegen-crud 解析证据：DefaultBizGenExtends + forEntity="true" 字面量）
  const genXbiz = `<?xml version="1.0" encoding="UTF-8" ?>
<biz xmlns:xpl="xpl" xmlns:biz-gen="biz-gen">
    <x:gen-extends>
        <biz-gen:DefaultBizGenExtends xpl:lib="/nop/core/xlib/biz-gen.xlib" forEntity="true"
                                      entityName="app.demo.dao.entity.ErpDemo"/>
    </x:gen-extends>
    <actions/>
</biz>
`;
  mkdirSync(vfs('demo', 'erp', 'demo', 'model', 'ErpDemo'), { recursive: true });
  writeFileSync(vfs('demo', 'erp', 'demo', 'model', 'ErpDemo', 'ErpDemo.xbiz'), demoXbiz);
  writeFileSync(vfs('demo', 'erp', 'demo', 'model', 'ErpDemo', '_ErpDemo.xbiz'), genXbiz);

  // 手写 view：@mutation 命中 xbiz；@query 命中 codegen-crud；一条悬空引用
  const view = `<page>
    <api url="@mutation:ErpDemo__approve?id=1"/>
    <api url="@query:ErpDemo__findPage"/>
    <api url="@mutation:ErpDemo__nope"/>
</page>
`;
  mkdirSync(web('demo', 'erp', 'demo', 'pages', 'ErpDemo'), { recursive: true });
  writeFileSync(web('demo', 'erp', 'demo', 'pages', 'ErpDemo', 'ErpDemo.view.xml'), view);
  // _gen view 必须被排除
  mkdirSync(web('demo', 'erp', 'demo', 'pages', 'ErpDemo', '_gen'), { recursive: true });
  writeFileSync(web('demo', 'erp', 'demo', 'pages', 'ErpDemo', '_gen', '_ErpDemo.view.xml'), '<page><api url="@mutation:ErpDemo__approve"/></page>\n');

  // analyzed 输入面：actions / beans / feature bindings（join，不重扫）
  mkdirSync(path.join(analyzed, 'erp-assembly'), { recursive: true });
  mkdirSync(path.join(analyzed, 'erp-feature-registry'), { recursive: true });
  mkdirSync(path.join(analyzed, 'erp-codegraph'), { recursive: true });
  writeFileSync(path.join(analyzed, 'erp-assembly', 'actions.json'), JSON.stringify({
    actions: [
      { bizObj: 'ErpDemo', entity: 'ErpDemo', name: 'approve', kind: 'mutation', file: 'module-demo/demo-service/src/main/resources/_vfs/erp/demo/model/ErpDemo/ErpDemo.xbiz', line: 3 },
      { bizObj: 'ErpDemo', entity: 'ErpDemo', name: 'deny', kind: 'mutation', file: 'module-demo/demo-service/src/main/resources/_vfs/erp/demo/model/ErpDemo/ErpDemo.xbiz', line: 10 },
      { bizObj: 'ErpDemo', entity: 'ErpDemo', name: 'probe', kind: 'action', file: 'module-demo/demo-service/src/main/resources/_vfs/erp/demo/model/ErpDemo/ErpDemo.xbiz', line: 15 },
    ],
  }));
  writeFileSync(path.join(analyzed, 'erp-assembly', 'beans.json'), JSON.stringify({
    files: [{
      file: 'module-demo/demo-service/src/main/resources/_vfs/erp/demo/beans/app-service.beans.xml',
      beans: [{ id: 'app.demo.service.processor.ErpDemoApproveProcessor', class: 'app.demo.service.processor.ErpDemoApproveProcessor', line: 7 }],
    }],
  }));
  writeFileSync(path.join(analyzed, 'erp-feature-registry', 'bindings.json'), JSON.stringify({
    bindings: [
      { entity: 'ErpDemo', file: 'module-demo/demo-service/src/main/resources/_vfs/erp/demo/model/ErpDemo/ErpDemo.xbiz', line: 3, action: 'approve', featureIds: ['DEMO-001'] },
      { entity: 'ErpDemo', file: 'module-demo/demo-service/src/main/resources/_vfs/erp/demo/model/ErpDemo/ErpDemo.xbiz', line: 2, action: null, featureIds: ['DEMO-002'] },
      { entity: 'ErpOther', file: 'module-demo/demo-service/src/main/resources/_vfs/erp/demo/model/ErpOther/ErpOther.xbiz', line: 2, action: null, featureIds: ['DEMO-003'] },
    ],
  }));

  // codegraph 夹具：bean → class（继承 Base）→ approve → validateTransitionForApprove(覆写) → assertCanApprove
  const C = (i) => `c${String(i).padStart(4, '0')}`;
  const sym = (id, kind, name, q, decl, file, line) => JSON.stringify({
    symbolId: id, kind, name, qualifiedName: q, declaringSymbolId: decl, filePath: file, line,
    parentId: null, superClassName: null,
  });
  const symbols = [
    sym(C(1), 'CLASS', 'ErpDemoApproveProcessor', 'app.demo.service.processor.ErpDemoApproveProcessor', null, 'module-demo/demo-service/src/main/java/app/demo/service/processor/ErpDemoApproveProcessor.java', 5),
    sym(C(2), 'CLASS', 'AbstractApproveProcessor', 'app.demo.service.common.AbstractApproveProcessor', null, 'module-demo/demo-service/src/main/java/app/demo/service/common/AbstractApproveProcessor.java', 3),
    sym(C(3), 'METHOD', 'approve', 'app.demo.service.processor.ErpDemoApproveProcessor.approve', C(1), 'module-demo/demo-service/src/main/java/app/demo/service/processor/ErpDemoApproveProcessor.java', 10),
    sym(C(4), 'METHOD', 'validateTransitionForApprove', 'app.demo.service.processor.ErpDemoApproveProcessor.validateTransitionForApprove', C(1), 'module-demo/demo-service/src/main/java/app/demo/service/processor/ErpDemoApproveProcessor.java', 20),
    sym(C(5), 'METHOD', 'assertCanApprove', 'app.demo.service.statemachine.ErpDemoStateMachine.assertCanApprove', null, 'module-demo/demo-service/src/main/java/app/demo/service/statemachine/ErpDemoStateMachine.java', 30),
    sym(C(6), 'METHOD', 'unrelated', 'app.demo.service.common.AbstractApproveProcessor.unrelated', C(2), 'module-demo/demo-service/src/main/java/app/demo/service/common/AbstractApproveProcessor.java', 40),
  ];
  writeFileSync(path.join(analyzed, 'erp-codegraph', 'symbols.ndjson'), symbols.join('\n') + '\n');
  writeFileSync(path.join(analyzed, 'erp-codegraph', 'inheritances.ndjson'), JSON.stringify({
    id: 'i1', subTypeId: C(1), superTypeId: C(2), superTypeQualifiedName: 'app.demo.service.common.AbstractApproveProcessor', relationType: 'EXTENDS',
  }) + '\n');
  const calls = [
    { callerId: C(3), calleeId: C(4), line: 12 }, // approve → 覆写的 validateTransitionForApprove
    { callerId: C(4), calleeId: C(5), line: 22 }, // 覆写 → 守卫
  ].map((c) => JSON.stringify({ id: `k${c.callerId}${c.calleeId}`, callerId: c.callerId, calleeId: c.calleeId, fileId: 'f1', line: c.line, provenance: 'SYMBOL_SOLVER' }));
  writeFileSync(path.join(analyzed, 'erp-codegraph', 'calls.ndjson'), calls.join('\n') + '\n');
  writeFileSync(path.join(analyzed, 'erp-codegraph', 'annotationUsages.ndjson'), '');

  return { root, erp, analyzed };
}

function run(args, cwd) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { cwd, encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('五模式字面量提取：source 存在性 / inject / thisObj.invoke / @mutation: / @query:', () => {
  const rec = parseXbizText('model/ErpDemo/ErpDemo.xbiz', readFileSyncHelper());
  assert.equal(rec.entity, 'ErpDemo');
  const approve = rec.actions.find((a) => a.name === 'approve');
  assert.equal(approve.hasSource, true);
  assert.deepEqual(approve.injects.map((i) => i.target), ['app.demo.service.processor.ErpDemoApproveProcessor']);
  assert.deepEqual(approve.invokes.map((i) => i.action), ['requireEntity']);
  const deny = rec.actions.find((a) => a.name === 'deny');
  assert.deepEqual(deny.injects.map((i) => i.target), ['no.such.platform.Bean']);
  const probe = rec.actions.find((a) => a.name === 'probe');
  assert.deepEqual(probe.invokes.map((i) => i.action), ['notDeclared']);

  const refs = parseViewText('p/ErpDemo.view.xml', '<a/><b url="@query:ErpDemo__findPage"/><c url="@mutation:ErpDemo__save"/>');
  assert.equal(refs.length, 2);
  assert.deepEqual(refs.map((r) => r.kind).sort(), ['mutation', 'query']);
  assert.deepEqual(parseViewText('p/_gen/_E.view.xml', '@mutation:ErpDemo__save'), []); // _gen 排除
});

function readFileSyncHelper() {
  return [
    '<biz>',
    '  <mutation name="approve">',
    '    <source>',
    "inject('app.demo.service.processor.ErpDemoApproveProcessor')",
    'thisObj.invoke("requireEntity")',
    '    </source>',
    '  </mutation>',
    '  <mutation name="deny">',
    '    <source>',
    "inject('no.such.platform.Bean')",
    '    </source>',
    '  </mutation>',
    '  <action name="probe">',
    '    <source>',
    'thisObj.invoke("notDeclared")',
    '    </source>',
    '  </action>',
    '</biz>',
  ].join('\n');
}

test('gap 四类齐全 + 边 schema + feature join 三形态', async () => {
  const fx = makeFixtures();
  try {
    const out = path.join(fx.root, 'pkg');
    const r = run(['--input', fx.erp, '--analyzed', fx.analyzed, '--output', out], fx.root);
    assert.equal(r.code, 0, r.stderr);
    const edges = JSON.parse(readFileSync(path.join(out, 'edges.json'), 'utf8'));
    const gaps = JSON.parse(readFileSync(path.join(out, 'gap-registry.json'), 'utf8'));
    const report = JSON.parse(readFileSync(path.join(out, 'report.json'), 'utf8'));

    // 边 schema：provenance 恒 string-binding，epistemic measured
    for (const e of edges.edges) {
      assert.equal(e.provenance, 'string-binding');
      assert.ok(['action-bean', 'action-action', 'view-action', 'feature-action'].includes(e.type));
      assert.equal(typeof e.via, 'string');
    }
    const types = new Set(edges.edges.map((e) => e.type));
    for (const t of ['action-bean', 'action-action', 'view-action', 'feature-action']) assert.ok(types.has(t), `missing ${t}`);

    // gap 四类
    const kinds = new Set(gaps.gaps.map((g) => g.kind));
    for (const k of ['unresolved-inject', 'dangling-view-ref', 'invoke-target-missing', 'feature-join-unmatched']) {
      assert.ok(kinds.has(k), `missing gap kind ${k}`);
    }

    // feature join：直接边 feat-attr；null 绑定同文件展开 feat-attr-file-expanded；不中的登记 unmatched
    const feat = edges.edges.filter((e) => e.type === 'feature-action');
    assert.ok(feat.some((e) => e.via === 'feat-attr' && e.from === 'DEMO-001' && e.to === 'ErpDemo#approve'));
    assert.ok(feat.some((e) => e.via === 'feat-attr-file-expanded' && e.from === 'DEMO-002' && e.to === 'ErpDemo#approve'));
    assert.equal(feat.filter((e) => e.from === 'DEMO-003').length, 0);
    assert.equal(report.featureJoin.joinGaps, 1);

    // view 三级解析：xbiz-declared / codegen-crud；_gen 排除（只 3 条手写引用）；悬空 1 条
    const views = edges.edges.filter((e) => e.type === 'view-action');
    assert.equal(views.length, 3);
    assert.ok(views.some((e) => e.to === 'ErpDemo__approve' && e.resolutionTier === 'xbiz-declared'));
    assert.ok(views.some((e) => e.to === 'ErpDemo__findPage' && e.resolutionTier === 'codegen-crud'));
    assert.ok(views.some((e) => e.to === 'ErpDemo__nope' && e.unresolved));
    // 平台 CRUD 闭集为闭合常量
    assert.ok(PLATFORM_CRUD_ACTIONS.has('findPage') && PLATFORM_CRUD_ACTIONS.has('save'));

    // inject 解析：1 目标解析 + 1 unresolved（app bean 索引外）
    assert.equal(report.injectResolution.resolvedTargets, 1);
    assert.deepEqual(report.injectResolution.unresolvedTargets, ['no.such.platform.Bean']);
    // 审计交叉核对常量在位
    assert.equal(report.auditCrossCheck.xbizInjectLines, AUDIT_CROSS_CHECK.xbizInjectLines);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('entry-chain 配方贯通至守卫方法', () => {
  const fx = makeFixtures();
  try {
    const out = path.join(fx.root, 'pkg');
    const r = run(['--input', fx.erp, '--analyzed', fx.analyzed, '--output', out, '--recipe', 'entry-chain', '--id', 'ErpDemo'], fx.root);
    assert.equal(r.code, 0, r.stderr);
    const chain = JSON.parse(r.stdout);
    const approve = chain.chains.find((c) => c.action === 'approve');
    assert.equal(approve.complete, true);
    assert.equal(approve.guard.name, 'assertCanApprove');
    assert.ok(approve.inject.target === 'app.demo.service.processor.ErpDemoApproveProcessor');
    assert.ok(approve.viewRefs.some((v) => v.url === '@mutation:ErpDemo__approve'));
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('确定性输出：双次落盘字节一致；--verify 防篡改；schema 违规 exit 1', () => {
  const fx = makeFixtures();
  try {
    const out1 = path.join(fx.root, 'p1');
    const out2 = path.join(fx.root, 'p2');
    assert.equal(run(['--input', fx.erp, '--analyzed', fx.analyzed, '--output', out1], fx.root).code, 0);
    assert.equal(run(['--input', fx.erp, '--analyzed', fx.analyzed, '--output', out2], fx.root).code, 0);
    for (const f of ['edges.json', 'resolution.json', 'report.json', 'gap-registry.json', 'manifest.json']) {
      assert.deepEqual(readFileSync(path.join(out1, f)), readFileSync(path.join(out2, f)), f);
    }
    // 无时钟戳：manifest 不含时间字段
    const manifest = readFileSync(path.join(out1, 'manifest.json'), 'utf8');
    assert.ok(!/generatedAt|capturedAt|"time"/.test(manifest));

    // --verify ok
    assert.equal(run(['--output', out1, '--verify'], fx.root).code, 0);
    // 篡改一个字节 → hash mismatch → exit 1
    const edgesPath = path.join(out1, 'edges.json');
    writeFileSync(edgesPath, readFileSync(edgesPath, 'utf8').replace('"measured"', '"tampered"').length ? readFileSync(edgesPath, 'utf8').replace('ErpDemo__nope', 'ErpDemo__hacked') : '');
    assert.equal(run(['--output', out1, '--verify'], fx.root).code, 1);
    // schema 违规（provenance 非 string-binding）→ exit 1
    const e2 = JSON.parse(readFileSync(path.join(out2, 'edges.json'), 'utf8'));
    e2.edges[0].provenance = 'heuristic-fill';
    writeFileSync(path.join(out2, 'edges.json'), JSON.stringify(e2));
    assert.equal(run(['--output', out2, '--verify'], fx.root).code, 1);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('--check-dangling：悬空 > 0 exit 1', () => {
  const fx = makeFixtures();
  try {
    const out = path.join(fx.root, 'pkg');
    const r = run(['--input', fx.erp, '--analyzed', fx.analyzed, '--output', out, '--check-dangling'], fx.root);
    assert.equal(r.code, 1);
    assert.ok(r.stdout.includes('"checkDangling": "fail"'));
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
