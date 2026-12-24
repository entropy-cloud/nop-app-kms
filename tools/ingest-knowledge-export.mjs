#!/usr/bin/env node
// ingest-knowledge-export.mjs — WI19 KMS 摄取通道：erp 仓 docs/generated/knowledge-export/
// （knowledge-export/v1 信封，六族 JSON + manifest）→ 规范化知识包 analyzed/erp-knowledge/。
//
// Plan: erp docs/plans/knowledge-evidence-traceability/2026-12-22-1210-1-wi19-kms-ingestion-acceptance.md
// Schema authority: erp docs/architecture/knowledge-export-envelope.md（信封字段唯一表述）
//
// 校验面（与 erp tools/export-knowledge.mjs --check 同口径，消费侧独立重算）：
//   (1) manifest.files[].sha256 ↔ 实际文件字节
//   (2) manifest.families count ↔ 实际对象数；FAMILY ↔ 文件映射
//   (3) 每对象 schemaVersion == knowledge-export/v1；sourceCommit 一致；family 合法
//   (4) contentHash 重算：canonicalJson（键 UTF-8 字节序升序、无空白、sha256 hex64），
//       与 KMS epistemics §4.3 同口径（见 erp docs/design/knowledge-surface-epistemics.md）
//   (5) anchors 可解析性：registry/path/ownerDoc/manifest/spec/sourceFile → erp 仓内存在文件
//       （#fragment 截断）；featureId → 导出 FEAT 全集；entity → analyzed/erp-orm 全集（需先摄取）
//   (6) typedLinks 可解析性：type ∈ 封闭八型词表；target ∈ 导出对象 id 全集
//   未解析锚点 → analyzed/erp-knowledge/gap-registry.json（发现≠缺陷，watch-only）
//
// 查询配方（直接索引遍历，不依赖 knowledge-query FTS5 服务化）：
//   node tools/ingest-knowledge-export.mjs --recipe feature-coverage --id FIN-VOUCHER-001
//   node tools/ingest-knowledge-export.mjs --recipe issue-regression --id ISSUE-PUR-0001
//   node tools/ingest-knowledge-export.mjs --recipe run-evidence --id RUN-20261222T035614Z-flux
//   node tools/ingest-knowledge-export.mjs --get <id>
//
// 退出码：0 完成（gap findings 是数据）；1 结构违规（hash/链接/schema）；2 用法 / IO 错。
// 确定性输出：键全排序，不落时钟时间戳（erp-orm / erp-annotations 包先例）。

import { existsSync, readFileSync } from 'node:fs';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const TOOL = { name: 'ingest-knowledge-export', version: '1.0.0' };
export const SCHEMA_VERSION = 'knowledge-export/v1';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const DEFAULT_ORM_DIR = path.join(REPO_ROOT, 'analyzed', 'erp-orm');
const EXPORT_REL = 'docs/generated/knowledge-export';

const FAMILIES = ['DOC', 'FEAT', 'ISSUE', 'RUN', 'ANN', 'TC'];
const FAMILY_FILES = {
  DOC: 'docs.json', FEAT: 'features.json', ISSUE: 'issues.json',
  RUN: 'runs.json', ANN: 'annotations.json', TC: 'test-cases.json',
};
const LINK_VOCABULARY = new Set([
  'covers', 'covered-by', 'tracks', 'tracked-by',
  'evidenced-by', 'evidence-for', 'annotates', 'documented-in',
]);
// anchors 中指向 erp 仓内文件路径的键（#fragment 截断后校验存在性）
const FILE_ANCHOR_KEYS = ['registry', 'path', 'ownerDoc', 'manifest', 'spec', 'sourceFile'];

const ENVELOPE_KEYS = new Set(['id', 'family', 'schemaVersion', 'sourceCommit', 'provenance', 'anchors', 'typedLinks', 'payload', 'contentHash']);

class InputError extends Error {}
const sha256hex = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');

function byteCompare(a, b) {
  return Buffer.from(a, 'utf8').compare(Buffer.from(b, 'utf8'));
}

/** canonical serialization：键按 UTF-8 字节序升序、无空白（KMS epistemics §4.3 / erp exporter 同口径） */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort(byteCompare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function contentHashOf(obj) {
  const { contentHash: _omit, ...rest } = obj;
  return sha256hex(canonicalJson(rest));
}

/** 确定性序列化：全键排序 + 2 空格缩进（对 canonical JSON 字节面无影响，仅人读） */
function stableStringify(value, indent = 0) {
  const pad = ' '.repeat(indent);
  const padIn = ' '.repeat(indent + 2);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((v) => padIn + stableStringify(v, indent + 2)).join(',\n')}\n${pad}]`;
  }
  const keys = Object.keys(value).sort(byteCompare);
  if (keys.length === 0) return '{}';
  return `{\n${keys.map((k) => `${padIn}${JSON.stringify(k)}: ${stableStringify(value[k], indent + 2)}`).join(',\n')}\n${pad}}`;
}

function parseArgs(argv) {
  const args = { input: DEFAULT_ERP_ROOT, output: null, orm: DEFAULT_ORM_DIR, recipe: null, id: null, get: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input') args.input = argv[++i];
    else if (a === '--output') args.output = argv[++i];
    else if (a === '--orm') args.orm = argv[++i];
    else if (a === '--recipe') args.recipe = argv[++i];
    else if (a === '--id') args.id = argv[++i];
    else if (a === '--get') args.get = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new InputError(`unknown argument: ${a}`);
  }
  return args;
}

// ---------------- load + validate ----------------

export async function loadExport(inputRoot) {
  const dir = path.join(inputRoot, EXPORT_REL);
  if (!existsSync(path.join(dir, 'manifest.json'))) {
    throw new InputError(`knowledge-export manifest not found: ${path.join(dir, 'manifest.json')}`);
  }
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  if (manifest.schemaVersion !== SCHEMA_VERSION) {
    throw new InputError(`manifest.schemaVersion must be ${SCHEMA_VERSION}, got ${manifest.schemaVersion}`);
  }
  const violations = [];
  const families = {};
  for (const entry of manifest.files ?? []) {
    const bytes = await readFile(path.join(dir, entry.file));
    const actual = sha256hex(bytes.toString('utf8'));
    if (actual !== entry.sha256) {
      violations.push({ check: 'manifest-file-hash', detail: `${entry.file}: manifest sha256 != actual (${entry.sha256.slice(0, 12)}… != ${actual.slice(0, 12)}…)` });
    }
  }
  const idSet = new Set();
  for (const family of FAMILIES) {
    const spec = manifest.families?.[family];
    if (!spec || spec.file !== FAMILY_FILES[family]) {
      violations.push({ check: 'manifest-family-map', detail: `families.${family}: missing or file != ${FAMILY_FILES[family]}` });
      continue;
    }
    const doc = JSON.parse(await readFile(path.join(dir, FAMILY_FILES[family]), 'utf8'));
    if (doc.schemaVersion !== SCHEMA_VERSION || !Array.isArray(doc.objects)) {
      violations.push({ check: 'family-envelope', detail: `${FAMILY_FILES[family]}: schemaVersion/objects 形状越界` });
      continue;
    }
    if (doc.objects.length !== spec.count) {
      violations.push({ check: 'family-count', detail: `${FAMILY_FILES[family]}: count ${spec.count} != actual ${doc.objects.length}` });
    }
    for (const obj of doc.objects) {
      if (obj.schemaVersion !== SCHEMA_VERSION) violations.push({ check: 'object-schemaVersion', detail: `${family}/${obj.id}: ${obj.schemaVersion}` });
      if (obj.sourceCommit !== manifest.sourceCommit) violations.push({ check: 'object-sourceCommit', detail: `${family}/${obj.id}` });
      if (obj.family !== family) violations.push({ check: 'object-family', detail: `${obj.id}: ${obj.family} != ${family}` });
      if (obj.contentHash !== contentHashOf(obj)) {
        violations.push({ check: 'content-hash', detail: `${family}/${obj.id}: 重算不一致` });
      }
      for (const k of Object.keys(obj)) {
        if (!ENVELOPE_KEYS.has(k)) violations.push({ check: 'envelope-keys', detail: `${family}/${obj.id}: extra key ${k}` });
      }
      if (idSet.has(obj.id)) violations.push({ check: 'id-dup', detail: obj.id });
      idSet.add(obj.id);
    }
    families[family] = doc.objects;
  }
  if ((manifest.total ?? -1) !== Object.values(families).reduce((n, a) => n + a.length, 0)) {
    violations.push({ check: 'manifest-total', detail: `${manifest.total}` });
  }
  return { manifest, families, idSet, violations, dir };
}

function anchorPath(inputRoot, value) {
  const file = value.split('#')[0];
  return file && existsSync(path.join(inputRoot, file)) ? null : file;
}

/** anchors + typedLinks 可解析性；返回 gap 条目（watch-only，不算违规） */
export function resolveAnchors(inputRoot, families, idSet, ormDir) {
  const gaps = [];
  const entities = loadEntityIds(ormDir);
  const gapSeen = new Set();
  const addGap = (g) => {
    const key = `${g.objectId}|${g.anchor}|${g.kind}`;
    if (!gapSeen.has(key)) { gapSeen.add(key); gaps.push(g); }
  };
  for (const family of FAMILIES) {
    for (const obj of families[family] ?? []) {
      for (const [key, value] of Object.entries(obj.anchors ?? {})) {
        if (typeof value !== 'string' || !value) continue;
        if (FILE_ANCHOR_KEYS.includes(key)) {
          const missing = anchorPath(inputRoot, value);
          if (missing) addGap({ id: `GAPK-anchor-${sha256hex(`${obj.id}|${key}|${missing}`).slice(0, 8)}`, dimension: 'anchor-resolution', kind: 'missing-file', objectId: obj.id, anchor: key, detail: `${missing} not found in erp worktree` });
        } else if (key === 'featureId' && value) {
          if (!(families.FEAT ?? []).some((f) => f.id === value)) {
            addGap({ id: `GAPK-anchor-${sha256hex(`${obj.id}|${key}|${value}`).slice(0, 8)}`, dimension: 'anchor-resolution', kind: 'dangling-featureId', objectId: obj.id, anchor: key, detail: `featureId ${value} not in FEAT export` });
          }
        } else if (key === 'entity' && value) {
          if (entities && !entities.has(value)) {
            addGap({ id: `GAPK-anchor-${sha256hex(`${obj.id}|${key}|${value}`).slice(0, 8)}`, dimension: 'anchor-resolution', kind: 'dangling-entity', objectId: obj.id, anchor: key, detail: `entity ${value} not in analyzed/erp-orm` });
          }
        }
        // foundBy / stateId / sourceAnchor：自由文本或 fsm 侧锚点，本通道无本地解析面 → 不产 gap（如实不校验）
      }
      for (const link of obj.typedLinks ?? []) {
        if (!LINK_VOCABULARY.has(link.type)) {
          addGap({ id: `GAPK-link-${sha256hex(`${obj.id}|${link.type}|${link.target}`).slice(0, 8)}`, dimension: 'link-resolution', kind: 'unknown-type', objectId: obj.id, anchor: `typedLinks:${link.type}`, detail: `type outside closed vocabulary` });
        }
        if (!idSet.has(link.target)) {
          addGap({ id: `GAPK-link-${sha256hex(`${obj.id}|${link.type}|${link.target}`).slice(0, 8)}`, dimension: 'link-resolution', kind: 'dangling-target', objectId: obj.id, anchor: `typedLinks:${link.type}`, detail: `target ${link.target} not in export` });
        }
      }
    }
  }
  return gaps;
}

function loadEntityIds(ormDir) {
  const idxPath = path.join(ormDir, 'indexes.json');
  if (!existsSync(idxPath)) return null; // erp-orm 未摄取：entity 锚点跳过校验，manifest 如实记录
  try {
    const idx = JSON.parse(readFileSync(idxPath, 'utf8'));
    const all = new Set(Object.keys(idx.entityToModule ?? {}));
    const shortNames = new Set([...all].map((id) => id.split('.').pop()));
    return new Set([...all, ...shortNames]);
  } catch {
    return null;
  }
}

// ---------------- normalize + query ----------------

export function buildPackage(inputRoot, { manifest, families, idSet }, ormDir) {
  const objects = FAMILIES.flatMap((f) => families[f] ?? []).sort((a, b) => byteCompare(a.id, b.id));
  const gaps = resolveAnchors(inputRoot, families, idSet, ormDir);
  const byId = {};
  const familyToIds = {};
  const linksBySource = {};
  const linksByTypeTarget = {};
  for (const family of FAMILIES) familyToIds[family] = (families[family] ?? []).map((o) => o.id).sort(byteCompare);
  for (const obj of objects) {
    byId[obj.id] = {
      id: obj.id, family: obj.family, sourceCommit: obj.sourceCommit,
      provenance: obj.provenance, anchors: obj.anchors, typedLinks: obj.typedLinks,
      payload: obj.payload, contentHash: obj.contentHash,
    };
    linksBySource[obj.id] = obj.typedLinks ?? [];
    for (const link of obj.typedLinks ?? []) {
      (linksByTypeTarget[link.type] ??= {})[link.target] ??= [];
      linksByTypeTarget[link.type][link.target].push(obj.id);
    }
  }
  for (const t of Object.keys(linksByTypeTarget)) for (const k of Object.keys(linksByTypeTarget[t])) linksByTypeTarget[t][k].sort(byteCompare);
  const indexes = {
    idToRecord: byId,
    familyToIds,
    linksBySource,
    linksByTypeTarget,
    counts: Object.fromEntries(FAMILIES.map((f) => [f, (families[f] ?? []).length])),
  };
  const pkg = {
    tool: { name: TOOL.name, version: TOOL.version },
    schemaVersion: SCHEMA_VERSION,
    sourceCommit: manifest.sourceCommit,
    generator: manifest.generator,
    counts: indexes.counts,
    total: objects.length,
    objectCount: objects.length,
    gaps,
    _generatedArtifact: 'analyzed/erp-knowledge/manifest.json',
  };
  pkg.indexes = indexes;
  return { objects, indexes, pkg };
}

export function queryFeatureCoverage(pkg, featureId) {
  const rec = pkg.indexes.idToRecord[featureId];
  if (!rec || rec.family !== 'FEAT') return null;
  const tcs = rec.typedLinks.filter((l) => l.type === 'covers').map((l) => l.target)
    .concat((pkg.indexes.linksByTypeTarget['covered-by']?.[featureId] ?? []));
  const uniqueTcs = [...new Set(tcs)].sort(byteCompare);
  const issues = uniqueTcs.flatMap((tc) => pkg.indexes.idToRecord[tc].typedLinks.filter((l) => l.type === 'tracks').map((l) => l.target));
  const runs = uniqueTcs.flatMap((tc) => pkg.indexes.idToRecord[tc].typedLinks.filter((l) => l.type === 'evidenced-by').map((l) => l.target));
  return {
    recipe: 'feature-coverage', query: featureId,
    feature: { id: rec.id, title: rec.payload.title, status: rec.payload.status, anchors: rec.anchors },
    testCases: uniqueTcs, issues: [...new Set(issues)].sort(byteCompare), evidenceRuns: [...new Set(runs)].sort(byteCompare),
  };
}

export function queryIssueRegression(pkg, issueId) {
  const rec = pkg.indexes.idToRecord[issueId];
  if (!rec || rec.family !== 'ISSUE') return null;
  const tcs = rec.typedLinks.filter((l) => l.type === 'tracked-by').map((l) => l.target)
    .concat((pkg.indexes.linksByTypeTarget['tracks']?.[issueId] ?? []));
  const uniqueTcs = [...new Set(tcs)].sort(byteCompare);
  const runs = uniqueTcs.map((tc) => ({
    testCase: tc,
    runs: pkg.indexes.idToRecord[tc].typedLinks.filter((l) => l.type === 'evidenced-by').map((l) => l.target),
  }));
  return { recipe: 'issue-regression', query: issueId, issue: { id: rec.id, kind: rec.payload.kind, status: rec.payload.status, severity: rec.payload.severity, affectedFeatures: rec.payload.affectedFeatures }, testCases: uniqueTcs, evidence: runs };
}

export function queryRunEvidence(pkg, runId) {
  const rec = pkg.indexes.idToRecord[runId];
  if (!rec || rec.family !== 'RUN') return null;
  const evidenceTcs = rec.typedLinks.filter((l) => l.type === 'evidence-for').map((l) => l.target)
    .concat((pkg.indexes.linksByTypeTarget['evidenced-by']?.[runId] ?? []));
  const tcs = [...new Set(evidenceTcs)].sort(byteCompare);
  return {
    recipe: 'run-evidence', query: runId,
    run: {
      id: rec.id, status: rec.payload.status, commit: rec.payload.commit, startedAt: rec.payload.startedAt,
      summary: rec.payload.summary,
      anchors: rec.anchors,
      pointers: {
        report: rec.payload.reportPath ?? rec.anchors.manifest ?? null,
        registry: rec.anchors.registry ?? null,
      },
    },
    evidencedTestCases: tcs,
  };
}

// ---------------- cli ----------------

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`usage error: ${e.message}\n  node tools/ingest-knowledge-export.mjs [--input <erp-root>] [--output <dir>] [--recipe <name> --id <id>] [--get <id>]`);
    return 2;
  }
  if (args.help) {
    console.log('ingest-knowledge-export.mjs — WI19 ERP knowledge-export/v1 → analyzed/erp-knowledge/');
    return 0;
  }
  if (args.get) {
    const loaded = await loadExport(args.input);
    if (loaded.violations.length) { console.error(JSON.stringify(loaded.violations, null, 1)); return 1; }
    const built = buildPackage(args.input, loaded, args.orm);
    const rec = built.pkg.indexes.idToRecord[args.get];
    if (!rec) { console.error(`id not found: ${args.get}`); return 2; }
    console.log(stableStringify(rec));
    return 0;
  }
  if (args.recipe) {
    if (!args.id) { console.error('--recipe requires --id'); return 2; }
    const loaded = await loadExport(args.input);
    if (loaded.violations.length) { console.error(JSON.stringify(loaded.violations, null, 1)); return 1; }
    const pkg = buildPackage(args.input, loaded, args.orm).pkg;
    const fn = { 'feature-coverage': queryFeatureCoverage, 'issue-regression': queryIssueRegression, 'run-evidence': queryRunEvidence }[args.recipe];
    if (!fn) { console.error(`unknown recipe: ${args.recipe} (feature-coverage | issue-regression | run-evidence)`); return 2; }
    const result = fn(pkg, args.id);
    if (!result) { console.error(`query returned no object: ${args.id}`); return 2; }
    console.log(stableStringify(result));
    return 0;
  }
  const outputDir = args.output ?? path.join(REPO_ROOT, 'analyzed', 'erp-knowledge');
  const loaded = await loadExport(args.input);
  const built = buildPackage(args.input, loaded, args.orm);
  const pkg = built.pkg;
  await mkdir(outputDir, { recursive: true });
  const writeStable = async (name, value) => writeFile(path.join(outputDir, name), stableStringify(value) + '\n', 'utf8');
  await writeStable('knowledge.json', { schemaVersion: SCHEMA_VERSION, sourceCommit: loaded.manifest.sourceCommit, objects: built.objects });
  await writeStable('indexes.json', built.indexes);
  await writeStable('gap-registry.json', {
    tool: { name: TOOL.name, version: TOOL.version },
    generatedFrom: 'analyzed/erp-knowledge',
    gaps: pkg.gaps,
    note: 'watch-only：未解析锚点/越界链接如实登记（发现≠缺陷）；id 为内容哈希寻址，确定性可复算。',
  });
  const manifest = { ...pkg, indexes: undefined };
  delete manifest.indexes;
  manifest.files = [];
  for (const f of ['knowledge.json', 'indexes.json', 'gap-registry.json']) {
    manifest.files.push({ file: f, sha256: sha256hex(await readFile(path.join(outputDir, f), 'utf8')) });
  }
  await writeStable('manifest.json', manifest);
  const statuses = {
    violations: loaded.violations.length,
    gaps: pkg.gaps.length,
    total: pkg.total,
  };
  console.log(stableStringify(statuses));
  return loaded.violations.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error(e?.name === 'InputError' || e instanceof InputError ? e.message : e);
    process.exit(2);
  });
}
