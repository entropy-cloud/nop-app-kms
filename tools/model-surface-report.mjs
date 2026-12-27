#!/usr/bin/env node
// model-surface-report.mjs — M2-WI10 派生家族、影子实体、布局覆盖只读建模
// (audit E-10 / §1.3 M1–M4; plan docs/plans/erp-change-impact/2026-12-27-1220-wi10-derived-shadow-layout-plan.md)。
//
// 只读：绝不写 analyzed/ 或 erp；erp 仅经 git show / git grep / git ls-files / git rev-parse
// 与 existsSync 消费 committed HEAD。三份固定报告落 tools/data/，键排序、无时钟戳、重跑字节一致。
//
// 用法:
//   node tools/model-surface-report.mjs --family | --shadows | --layouts | --acceptance
// 退出码: 0=完成；1=影子无法归入 23 目标（fail-loud，无 unresolved 通过路径）；2=用法/IO。

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const PROGRAM = 'model-surface-report.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const KMS = path.resolve(HERE, '..');
const ERP = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';
const DATA = path.join(HERE, 'data');
const REPORTS = {
  family: path.join(DATA, 'derived-family-report.json'),
  shadows: path.join(DATA, 'shadow-entities-report.json'),
  layouts: path.join(DATA, 'layout-override-report.json'),
};
const EXCLUDED_SEGMENTS = ['_dump/', 'target/', '_tmp/', 'node_modules/', '.git/'];
const AUDIT_SYSTEM_NAMES = new Set(['id', 'nopFlowId', 'createTime', 'createdBy', 'updateTime', 'updatedBy']);
const AUDIT_SYSTEM_PREFIXES = ['approved', 'posted'];
const LAYOUT_DELTA_FILE = 'module-master-data/erp-md-web/src/main/resources/_vfs/erp/md/pages/ErpMdMaterialCategory/ErpMdMaterialCategory.view.xml';
const FIELD_TOKEN = /\b([A-Za-z_][A-Za-z0-9_]*)\[/g;

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function git(args) {
  const r = spawnSync('git', ['-C', ERP, ...args], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  if (r.status !== 0) fail(`git ${args.join(' ')} 失败: ${r.stderr.trim()}`, 2);
  return r.stdout;
}

function headFiles(pattern) {
  return git(['ls-files', ...(pattern ? [pattern] : [])])
    .split(/\r?\n/).filter(Boolean)
    .filter((f) => !EXCLUDED_SEGMENTS.some((s) => f.includes(s)));
}

function show(file) {
  return git(['show', `HEAD:${file}`]);
}

function readJson(rel) {
  return JSON.parse(readFileSync(path.join(KMS, rel), 'utf8'));
}

const utf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortDeep = (v) => Array.isArray(v) ? v.map(sortDeep)
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort(utf8).map((k) => [k, sortDeep(v[k])]))
    : v;

function writeReport(file, obj) {
  writeFileSync(file, JSON.stringify(sortDeep(obj), null, 2) + '\n', 'utf8');
}

function substitute(tpl, ctx, extra = {}) {
  const vars = { ...ctx, ...extra };
  return tpl.replace(/\{([A-Za-z0-9_]+)\}/g, (_, k) => (vars[k] === null || vars[k] === undefined ? '' : String(vars[k])));
}

function isAuditField(name) {
  return AUDIT_SYSTEM_NAMES.has(name) || AUDIT_SYSTEM_PREFIXES.some((p) => name.startsWith(p));
}

function fieldTokens(text) {
  const out = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (line.includes('=')) continue;
    for (const t of line.matchAll(FIELD_TOKEN)) out.add(t[1]);
  }
  return [...out].sort(utf8);
}

function layoutFields(xml) {
  const out = new Set();
  for (const m of xml.matchAll(/<layout[^>]*>([\s\S]*?)<\/layout>/g)) {
    for (const f of fieldTokens(m[1])) out.add(f);
  }
  return [...out].sort(utf8);
}

function replaceLayoutBlocks(xml) {
  return [...xml.matchAll(/<layout x:override="replace"[^>]*>([\s\S]*?)<\/layout>/g)]
    .map((m, i) => ({ blockIndex: i, fields: layoutFields(`<layout>${m[1]}</layout>`) }));
}

function loadOrmDeclarations() {
  const dir = path.join(KMS, 'analyzed', 'erp-orm');
  const skip = new Set(['indexes.json', 'manifest.json', 'completeness-report.json', 'dict-inventory.json', 'gap-registry.json']);
  const decls = [];
  for (const f of readdirSyncSafe(dir).filter((n) => n.endsWith('.json') && !skip.has(n)).sort(utf8)) {
    const j = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    for (const e of j.entities || []) decls.push({
      name: e.name, tableName: e.tableName, fields: (e.fields || []).map((x) => x.name).sort(utf8),
      file: e.source?.file || null,
    });
  }
  return decls;
}

function readdirSyncSafe(dir) {
  if (!existsSync(dir)) fail(`数据面缺席: ${dir}`, 2);
  return readdirSync(dir);
}

function authoritativeByFqcn(decls) {
  const groups = new Map();
  for (const d of decls) {
    if (!groups.has(d.name)) groups.set(d.name, []);
    groups.get(d.name).push(d);
  }
  const authoritative = new Map();
  const multi = new Map();
  for (const [name, list] of groups) {
    const sorted = list.slice().sort((a, b) =>
      b.fields.length - a.fields.length || utf8(a.file || '', b.file || ''));
    authoritative.set(name, sorted[0]);
    if (list.length > 1) multi.set(name, sorted);
  }
  return { authoritative, multi, groups };
}

function familyContext(fqcn, best, headSet, graph) {
  const entity = fqcn.split('.').pop();
  const domain = (fqcn.match(/^app\.erp\.([^.]+)\.dao\.entity\./) || [])[1] || null;
  const module = best.file ? best.file.split('/')[0] : null;
  let modulePrefix = null;
  for (const f of headSet) {
    const m = f.match(/^([^/]+)\/([^/]+)-dao\/src\/main\/java\/app\/erp\/[^/]+\/dao\/entity\/_gen\/_([A-Za-z0-9_]+)\.java$/);
    if (m && m[3] === entity && m[1] === module) { modulePrefix = m[2]; break; }
  }
  let vfsDir = null;
  if (graph && fqcn) {
    const rows = graph.prepare('select source_ref from artifact_nodes where type=? and id like ? order by id')
      .all('xmeta-prop', `xmeta-prop:${fqcn}.%`);
    const preferred = rows.find((r) => r.source_ref && (!module || r.source_ref.startsWith(`${module}/`))) || rows[0];
    const m = preferred?.source_ref?.match(/\/src\/main\/resources\/_vfs\/(erp\/[^/]+)\//);
    if (m) vfsDir = m[1];
  }
  return {
    entity, domain, module, modulePrefix, moduleName: module ? module.replace(/^module-/, '') : null, vfsDir,
  };
}

function buildFamily(head, headSet, decls, authoritative) {
  const pattern = readJson('tools/data/change-patterns/add-persisted-field.json');
  const rules = pattern.D.filter((r) => r.family.startsWith('codegen:orm+meta+crud-api+i18n+orm-web'));
  const graphPath = path.join(KMS, 'packages', 'kms-search', 'index-data', 'artifact-graph.sqlite');
  const graph = existsSync(graphPath) ? new DatabaseSync(graphPath, { readOnly: true }) : null;
  const byRule = {};
  const byPresentCount = {};
  const entities = [];
  for (const fqcn of [...authoritative.keys()].sort(utf8)) {
    const best = authoritative.get(fqcn);
    const ctx = familyContext(fqcn, best, headSet, graph);
    const artifacts = [];
    let present = 0;
    for (const r of rules) {
      const variants = r.languages ? r.languages.map((lang) => ({ lang }))
        : r.dialects ? r.dialects.map((dialect) => ({ dialect })) : [{}];
      for (const extra of variants) {
        const file = substitute(r.pathTemplate, ctx, extra);
        const ok = !file.includes('{') && headSet.has(file);
        if (ok) present++;
        artifacts.push({
          artifact: r.artifact, evidence: ok ? file : null,
          expected: file, present: ok, provenance: r.provenance, ruleId: r.id,
        });
        const slot = (byRule[r.id] ??= { present: 0, missing: 0 });
        slot[ok ? 'present' : 'missing']++;
      }
    }
    byPresentCount[present] = (byPresentCount[present] || 0) + 1;
    entities.push({
      entity: fqcn, context: ctx, ormSource: best.file,
      artifacts, complete: present === artifacts.length,
      present, expected: artifacts.length,
      provenance: 'platform-rule', epistemic: 'measured',
    });
  }
  if (graph) graph.close();
  const complete = entities.filter((e) => e.complete).length;
  const missing = entities.flatMap((e) => e.artifacts.filter((a) => !a.present)
    .map((a) => ({ entity: e.entity, artifact: a.artifact, ruleId: a.ruleId, expected: a.expected })));
  const perEntityCount = rules.reduce((n, r) => n + (r.count || 1), 0);
  const presentArtifacts = entities.reduce((n, e) => n + e.present, 0);
  return {
    schema: 'derived-family-report-v1',
    domain: 'erp-change-impact',
    erpHead: head,
    pattern: 'add-persisted-field',
    family: rules[0].family,
    codegenArtifactCount: perEntityCount,
    handSyncedSqlExcluded: pattern.D.filter((r) => r.family === 'hand-synced-sql').map((r) => r.id),
    summary: {
      entities: entities.length,
      complete,
      incomplete: entities.length - complete,
      checkedArtifacts: entities.length * perEntityCount,
      presentArtifacts,
      missingArtifacts: missing.length,
      byPresentCount,
      byRule,
    },
    provenance: 'platform-rule',
    epistemic: 'measured',
    missing,
    entities,
  };
}

function buildShadows(head, decls, authoritative, multi) {
  const lines = git(['grep', '-n', 'notGenCode="true"', 'HEAD', '--', '*/model/*.orm.xml'])
    .split(/\r?\n/).filter(Boolean);
  const tableNameToFqcn = new Map();
  for (const [fqcn, list] of multi) {
    for (const d of list) {
      if (tableNameToFqcn.has(d.tableName) && tableNameToFqcn.get(d.tableName) !== fqcn) {
        fail(`tableName ${d.tableName} 映射到多个目标实体`, 1);
      }
      tableNameToFqcn.set(d.tableName, fqcn);
    }
  }
  const byFileTable = new Map();
  for (const [name, list] of multi) {
    for (const d of list) if (d.file) byFileTable.set(`${d.file}@${d.tableName}`, { name, ...d });
  }
  const edges = [];
  for (const line of lines) {
    const m = line.match(/^HEAD:([^:]+):(\d+):(.*)$/);
    if (!m) fail(`无法解析 notGenCode 行: ${line}`, 1);
    const [, file, lineNo, text] = m;
    const tableName = (text.match(/\btableName="([^"]+)"/) || [])[1];
    const target = tableName ? tableNameToFqcn.get(tableName) : null;
    if (!tableName || !target || !multi.has(target)) {
      fail(`fail-loud: 无法按 tableName 归入 23 目标的影子声明 ${file}:${lineNo} (tableName=${tableName || 'null'})`, 1);
    }
    const shadow = byFileTable.get(`${file}@${tableName}`);
    if (!shadow || shadow.name !== target) {
      fail(`fail-loud: 影子声明 ${file}:${lineNo} (${tableName}) 不在 analyzed/erp-orm/ 23 个多声明组中`, 1);
    }
    const name = shadow.name;
    const primary = authoritative.get(target);
    if (!primary) fail(`fail-loud: 目标 ${target} 无权威主实体声明`, 1);
    const diff = primary.fields.filter((f) => !shadow.fields.includes(f)).sort(utf8);
    edges.push({
      edge: 'shadow-of',
      shadow: { entity: name, file, line: Number(lineNo), tableName, fields: shadow.fields, fieldCount: shadow.fields.length },
      target: { entity: target, file: primary.file, tableName: primary.tableName, fieldCount: primary.fields.length },
      missingFromShadow: diff,
      missingCount: diff.length,
      noPropagation: true,
      provenance: 'structural',
      epistemic: 'measured',
    });
  }
  edges.sort((a, b) =>
    utf8(a.shadow.file, b.shadow.file) || a.shadow.line - b.shadow.line);
  const targets = [...new Set(edges.map((e) => e.target.entity))].sort(utf8);
  return {
    schema: 'shadow-entities-report-v1',
    domain: 'erp-change-impact',
    erpHead: head,
    summary: {
      notGenCodeDeclarations: lines.length,
      shadowEdges: edges.length,
      targets: targets.length,
      unresolved: 0,
      multiDeclarationGroups: multi.size,
      provenance: 'structural',
      epistemic: 'measured',
    },
    targets,
    edges,
  };
}

function buildLayouts(head, headSet) {
  const layoutLines = git(['grep', '-n', '<layout x:override="replace"', 'HEAD', '--', '*.view.xml'])
    .split(/\r?\n/).filter(Boolean);
  const replaceLines = git(['grep', '-n', 'x:override="replace"', 'HEAD', '--', '*.view.xml'])
    .split(/\r?\n/).filter(Boolean);
  const parseLines = (rows) => {
    const map = new Map();
    for (const row of rows) {
      const m = row.match(/^HEAD:([^:]+):(\d+):(.*)$/);
      if (!m) continue;
      const [, file, line, text] = m;
      if (file.includes('/_gen/') || EXCLUDED_SEGMENTS.some((s) => file.includes(s))) continue;
      if (!map.has(file)) map.set(file, []);
      map.get(file).push({ line: Number(line), text: text.trim() });
    }
    return map;
  };
  const layoutMap = parseLines(layoutLines);
  const replaceMap = parseLines(replaceLines);
  const deltaFiles = [...replaceMap.keys()].filter((f) => !layoutMap.has(f)).sort(utf8);
  const files = [...layoutMap.keys()].sort(utf8);
  const findings = [];
  for (const file of files) {
    const xml = show(file);
    const gen = file.replace(/\/([^/]+)\.view\.xml$/, '/_gen/_$1.view.xml');
    const genPresent = headSet.has(gen);
    const genFields = genPresent ? layoutFields(show(gen)) : [];
    const blocks = replaceLayoutBlocks(xml);
    const handFields = [...new Set(blocks.flatMap((b) => b.fields))].sort(utf8);
    const missing = genFields.filter((f) => !handFields.includes(f)).sort(utf8);
    const nonAudit = missing.filter((f) => !isAuditField(f) && f !== 'delVersion').sort(utf8);
    findings.push({
      file, genView: genPresent ? gen : null,
      replaceLayoutLines: (layoutMap.get(file) || []).map((x) => x.line),
      handFields, genFields,
      missingProps: missing,
      missingCount: missing.length,
      nonAuditMissing: nonAudit,
      auditAllowlist: ['delVersion', ...AUDIT_SYSTEM_NAMES, ...AUDIT_SYSTEM_PREFIXES.map((p) => `${p}*`)],
      finding: missing.length ? 'missing-props-in-replaced-layout' : 'no-missing-props',
      provenance: 'structural', epistemic: 'measured',
    });
  }
  const deltaAttribution = deltaFiles.map((file) => {
    const lines = (replaceMap.get(file) || []).filter((x) => !x.text.startsWith('<layout'));
    return {
      file,
      replaceLines: lines.map((x) => x.line),
      elements: lines.map((x) => (x.text.match(/<([A-Za-z][A-Za-z0-9_-]*)/) || [])[1] || null),
      reason: 'x:override="replace" 出现在 <table> 而非 <layout>，属于 pages 表格替换口径，不计入 241 个表单布局替换',
    };
  });
  if (deltaFiles.length !== 1 || deltaFiles[0] !== LAYOUT_DELTA_FILE) {
    fail(`241/242 口径差 attribution 变化: ${deltaFiles.join(', ')}`, 1);
  }
  for (const d of deltaAttribution) {
    if (d.replaceLines.join(',') !== '71,87' || d.elements.some((e) => e !== 'table')) {
      fail(`241/242 差值归因不匹配已知 <table> 71,87: ${JSON.stringify(d)}`, 1);
    }
  }
  const withMissing = findings.filter((f) => f.missingCount > 0).length;
  const withNonAudit = findings.filter((f) => f.nonAuditMissing.length > 0).length;
  return {
    schema: 'layout-override-report-v1',
    domain: 'erp-change-impact',
    erpHead: head,
    summary: {
      layoutReplaceFiles: findings.length,
      anyReplaceFiles: replaceMap.size,
      delta241Vs242: replaceMap.size - findings.length,
      withMissingProps: withMissing,
      withNonAuditMissing: withNonAudit,
      deltaAttribution,
      provenance: 'structural', epistemic: 'measured',
    },
    findings,
  };
}

function main() {
  const args = process.argv.slice(2);
  const modes = args.filter((a) => a.startsWith('--'));
  const allowed = ['--family', '--shadows', '--layouts', '--acceptance'];
  if (modes.length !== 1 || !allowed.includes(modes[0])) fail(`用法: node tools/model-surface-report.mjs ${allowed.join(' | ')}`, 2);
  const mode = modes[0].slice(2);

  const head = git(['rev-parse', '--short=9', 'HEAD']).trim();
  if (!existsSync(ERP)) fail(`ERP 目录缺席: ${ERP}`, 2);

  const headSet = new Set(headFiles());
  const decls = loadOrmDeclarations();
  const { authoritative, multi } = authoritativeByFqcn(decls);

  if (mode === 'family') {
    const report = buildFamily(head, headSet, decls, authoritative);
    writeReport(REPORTS.family, report);
    console.log(`family: entities=${report.summary.entities} complete=${report.summary.complete} incomplete=${report.summary.incomplete} missing=${report.summary.missingArtifacts} -> ${path.relative(KMS, REPORTS.family)}`);
    return;
  }
  if (mode === 'shadows') {
    const report = buildShadows(head, decls, authoritative, multi);
    writeReport(REPORTS.shadows, report);
    console.log(`shadows: edges=${report.summary.shadowEdges} targets=${report.summary.targets} unresolved=${report.summary.unresolved} -> ${path.relative(KMS, REPORTS.shadows)}`);
    return;
  }
  if (mode === 'layouts') {
    const report = buildLayouts(head, headSet);
    writeReport(REPORTS.layouts, report);
    console.log(`layouts: replace=${report.summary.layoutReplaceFiles} anyReplace=${report.summary.anyReplaceFiles} withMissing=${report.summary.withMissingProps} withNonAudit=${report.summary.withNonAuditMissing} delta=${report.summary.delta241Vs242} -> ${path.relative(KMS, REPORTS.layouts)}`);
    return;
  }
  const family = buildFamily(head, headSet, decls, authoritative);
  const shadows = buildShadows(head, decls, authoritative, multi);
  const layouts = buildLayouts(head, headSet);
  writeReport(REPORTS.family, family);
  writeReport(REPORTS.shadows, shadows);
  writeReport(REPORTS.layouts, layouts);
  console.log(JSON.stringify(sortDeep({
    schema: 'derived-surface-acceptance-v1',
    erpHead: head,
    family: family.summary,
    shadows: shadows.summary,
    layouts: layouts.summary,
    reports: Object.fromEntries(Object.entries(REPORTS).map(([k, v]) => [k, path.relative(KMS, v)])),
  }), null, 2));
}

main();
