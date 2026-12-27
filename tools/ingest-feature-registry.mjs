#!/usr/bin/env node
// ingest-feature-registry.mjs — M1-WI11 erp 登记表摄取通道（只读）：
//   (a) docs/requirements/features/*.features.yaml（feature-registry/v1，135 特性）
//   (b) docs/testing/test-cases.yaml（test-case-registry/v1，986 用例）
//   (c) module-*/…/src/main/resources/_vfs/**/*.xbiz 的 feat:featId 绑定（action→feature）
// → 规范化包 analyzed/erp-feature-registry/（与 erp-knowledge 以 featureId 字符串 join，
//   不物理合并 —— audit §Unified Graph「不物理合并」同方向裁定）。
//
// Plan: docs/plans/erp-change-impact/2026-12-27-0800-wi11-feature-registry-ingest-plan.md
// erp 侧格式权威：erp docs/architecture/registry-schema.md + erp tools/check-feature-registry.mjs。
//
// 退出码：0 完成（gap findings 是数据，watch-only）；1 schema 违规（包仍写出供诊断，
// manifest.status='violations'）；2 用法 / IO 错。
// 确定性输出：键全排序、无时钟时间戳（ingest-knowledge-export 先例）。
//
// xbiz 扫描口径：仅 module-*/**/src/main/resources/_vfs 源树（排除 target/、_dump/、_tmp/
// 等派生副本）。该口径下 erp 实测 21 文件 / 54 处，与提交 HEAD
// `git grep -n "feat:" HEAD -- "*.xbiz"` 一致；对全仓盲目 grep 会把派生树计入（214/82），
// 不采信。漂移裁定按 plan Deferred 条款以实测记录。
//
// 查询配方：
//   node tools/ingest-feature-registry.mjs --recipe action-features --id ErpSalOrder
//     （审批族 action → feat:featId → feature → 用例数，验收走 SAL-ORDER-002 / SAL-STATE-006）
//   node tools/ingest-feature-registry.mjs --get <id>          # feature 或 TC id
//   node tools/ingest-feature-registry.mjs --verify            # 只重读已写包做校验

import { existsSync } from 'node:fs';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { load as yamlLoad } from './vendor/js-yaml.mjs';

export const TOOL = { name: 'ingest-feature-registry', version: '1.0.0' };
export const FEATURE_SCHEMA = 'feature-registry/v1';
export const TC_SCHEMA = 'test-case-registry/v1';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const FEATURES_REL = path.join('docs', 'requirements', 'features');
const TC_REL = path.join('docs', 'testing', 'test-cases.yaml');
const PACKAGE_FILES = ['features.json', 'test-cases.json', 'bindings.json', 'indexes.json', 'gap-registry.json'];

const sha256hex = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
function byteCompare(a, b) { return Buffer.from(a, 'utf8').compare(Buffer.from(b, 'utf8')); }

/** 确定性序列化：全键排序 + 2 空格缩进（ingest-knowledge-export 同实现） */
export function stableStringify(value, indent = 0) {
  const pad = ' '.repeat(indent);
  const padIn = ' '.repeat(indent + 2);
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return `[\n${value.map((v) => padIn + stableStringify(v, indent + 2)).join(',\n')}\n${pad}]`;
  }
  const keys = Object.keys(value).sort(byteCompare);
  if (keys.length === 0) return '{}';
  return `{\n${keys.map((k) => `${JSON.stringify(k)}: ${stableStringify(value[k], indent + 2)}`).join(',\n')}\n${pad}}`;
}

class InputError extends Error {}

function parseArgs(argv) {
  const args = { input: DEFAULT_ERP_ROOT, output: null, recipe: null, id: null, get: null, verify: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input') args.input = argv[++i];
    else if (a === '--output') args.output = argv[++i];
    else if (a === '--recipe') args.recipe = argv[++i];
    else if (a === '--id') args.id = argv[++i];
    else if (a === '--get') args.get = argv[++i];
    else if (a === '--verify') args.verify = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new InputError(`unknown argument: ${a}`);
  }
  return args;
}

// ---------------- (a) features ----------------

/** docs/requirements/features/*.features.yaml → { features, files, violations } */
export async function loadFeatures(inputRoot) {
  const dir = path.join(inputRoot, FEATURES_REL);
  if (!existsSync(dir)) throw new InputError(`features registry dir not found: ${dir}`);
  const entries = (await readdir(dir)).sort(byteCompare).filter((f) => f.endsWith('.features.yaml'));
  const features = [];
  const files = [];
  const violations = [];
  for (const f of entries) {
    const rel = `${FEATURES_REL.split(path.sep).join('/')}/${f}`;
    let doc;
    try {
      doc = yamlLoad(await readFile(path.join(dir, f), 'utf8'));
    } catch (e) {
      violations.push(`${rel}: bad YAML: ${e.message}`);
      continue;
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { violations.push(`${rel}: must be a mapping`); continue; }
    if (doc.schema !== FEATURE_SCHEMA) violations.push(`${rel}: schema must be ${FEATURE_SCHEMA}, got ${doc.schema}`);
    if (typeof doc.module !== 'string') violations.push(`${rel}: missing module field`);
    if (!Array.isArray(doc.features)) { violations.push(`${rel}: features must be a list`); continue; }
    let count = 0;
    const seen = new Set();
    for (const feat of doc.features) {
      count += 1;
      if (!feat || typeof feat !== 'object' || Array.isArray(feat) || typeof feat.id !== 'string' || !feat.id.trim()) {
        violations.push(`${rel}: feature entry must be a mapping with string id`);
        continue;
      }
      if (seen.has(feat.id)) violations.push(`${rel}: duplicate feature id ${feat.id}`);
      seen.add(feat.id);
      features.push({
        id: feat.id, module: doc.module, title: feat.title ?? null, status: feat.status ?? null,
        ownerDoc: feat['owner-doc'] ?? null, acceptance: feat.acceptance ?? null, source: rel,
      });
    }
    files.push({ file: rel, sha256: null, features: count });
  }
  features.sort((a, b) => byteCompare(a.id, b.id));
  return { features, files, violations };
}

// ---------------- (b) test cases ----------------

/** docs/testing/test-cases.yaml → { testCases, file, violations } */
export async function loadTestCases(inputRoot) {
  const rel = TC_REL.split(path.sep).join('/');
  const abs = path.join(inputRoot, TC_REL);
  if (!existsSync(abs)) throw new InputError(`test-case registry not found: ${abs}`);
  let doc;
  try {
    doc = yamlLoad(await readFile(abs, 'utf8'));
  } catch (e) {
    return { testCases: [], file: rel, violations: [`${rel}: bad YAML: ${e.message}`] };
  }
  const violations = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { testCases: [], file: rel, violations: [`${rel}: must be a mapping`] };
  if (doc.schema !== TC_SCHEMA) violations.push(`${rel}: schema must be ${TC_SCHEMA}, got ${doc.schema}`);
  if (!Array.isArray(doc.testCases)) return { testCases: [], file: rel, violations: [...violations, `${rel}: testCases must be a list`] };
  const testCases = [];
  const seen = new Set();
  for (const tc of doc.testCases) {
    if (!tc || typeof tc !== 'object' || Array.isArray(tc) || typeof tc.id !== 'string' || !tc.id.trim()) {
      violations.push(`${rel}: testCase entry must be a mapping with string id`);
      continue;
    }
    if (seen.has(tc.id)) violations.push(`${rel}: duplicate testCase id ${tc.id}`);
    seen.add(tc.id);
    testCases.push({
      id: tc.id,
      features: Array.isArray(tc.features) ? [...tc.features].sort(byteCompare) : [],
      type: tc.type ?? null, automation: tc.automation ?? null, owner: tc.owner ?? null,
      issue: Array.isArray(tc.issue) ? [...tc.issue].sort(byteCompare) : [],
      status: tc.status ?? null,
    });
  }
  testCases.sort((a, b) => byteCompare(a.id, b.id));
  return { testCases, file: rel, violations };
}

// ---------------- (c) xbiz feat:featId bindings ----------------

const FEAT_ID_RE = /feat:featId="([^"]+)"/g;
const MUTATION_RE = /<mutation\s[^>]*name="([^"]+)"/;

/** 递归收集 dir 下 *.xbiz（仅 source 布局；调用方保证 dir 本身在 src/main/resources/_vfs 内） */
async function collectXbiz(dir, out) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => byteCompare(a.name, b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await collectXbiz(p, out);
    else if (e.name.endsWith('.xbiz')) out.push(p);
  }
}

/** 扫描 module-* 模块的 src/main/resources/_vfs 源树 → bindings[{file, entity, line, action, featureIds}] */
export async function scanXbizBindings(inputRoot) {
  const root = inputRoot;
  const entries = (await readdir(root, { withFileTypes: true })).sort((a, b) => byteCompare(a.name, b.name));
  const sourceDirs = [];
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith('module-')) continue;
    // module-<x>/<mod>/src/main/resources/_vfs（src 布局唯一事实；target/_dump/_tmp 派生树不扫）
    const modDir = path.join(root, e.name);
    for (const m of (await readdir(modDir, { withFileTypes: true })).sort((a, b) => byteCompare(a.name, b.name))) {
      if (!m.isDirectory()) continue;
      const vfs = path.join(modDir, m.name, 'src', 'main', 'resources', '_vfs');
      if (existsSync(vfs)) sourceDirs.push(vfs);
    }
  }
  const files = [];
  const bindings = [];
  for (const vfs of sourceDirs) {
    const xbizFiles = [];
    await collectXbiz(vfs, xbizFiles);
    for (const abs of xbizFiles) {
      const rel = path.relative(root, abs).split(path.sep).join('/');
      const text = await readFile(abs, 'utf8');
      const lines = text.split('\n');
      const entity = rel.includes(`${path.sep}model${path.sep}`)
        ? (rel.split(`${path.sep}model${path.sep}`)[1]?.split(path.sep)[0] ?? null)
        : null;
      let fileHits = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        FEAT_ID_RE.lastIndex = 0;
        const m = FEAT_ID_RE.exec(line);
        if (!m) continue;
        fileHits += 1;
        const mut = MUTATION_RE.exec(line);
        const featureIds = [...new Set(m[1].split(',').map((s) => s.trim()).filter(Boolean))].sort(byteCompare);
        bindings.push({
          file: rel, entity, line: i + 1,
          action: mut ? mut[1] : null, // null = xbiz 根级绑定（实体级，非单 action）
          featureIds,
        });
      }
      if (fileHits) files.push({ file: rel, bindings: fileHits });
    }
  }
  bindings.sort((a, b) => byteCompare(`${a.file}:${a.line}`, `${b.file}:${b.line}`));
  files.sort((a, b) => byteCompare(a.file, b.file));
  return { bindings, files };
}

// ---------------- gap findings（watch-only） ----------------

/** 悬空 featId / 无 TC 特性 / 无特性 TC —— 发现≠缺陷，登记不判死 */
export function computeGaps(features, testCases, bindings) {
  const featureIds = new Set(features.map((f) => f.id));
  const tcFeatureIds = new Set(testCases.flatMap((t) => t.features));
  const gaps = [];
  const seen = new Set();
  const add = (g) => {
    const key = `${g.kind}|${g.id ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    gaps.push(g);
  };
  for (const b of bindings) {
    for (const fid of b.featureIds) {
      if (!featureIds.has(fid)) {
        add({ kind: 'dangling-featId', id: fid, detail: `${b.file}:${b.line}: featId ${fid} not in features registry` });
      }
    }
  }
  for (const f of features) {
    if (!tcFeatureIds.has(f.id)) add({ kind: 'feature-without-testcase', id: f.id, detail: `${f.source}: no test case references ${f.id}` });
  }
  for (const t of testCases) {
    for (const fid of t.features) {
      if (!featureIds.has(fid)) add({ kind: 'tc-dangling-feature', id: `${t.id}|${fid}`, detail: `${t.id} references ${fid} not in features registry` });
    }
    if (t.features.length === 0) add({ kind: 'testcase-without-feature', id: t.id, detail: `${t.id} has empty features[]` });
  }
  gaps.sort((a, b) => byteCompare(a.kind, b.kind) || byteCompare(a.id, b.id));
  return gaps;
}

// ---------------- ingest 主入口 ----------------

/**
 * 返回 { features, testCases, bindings, files, gaps, violations }（内存形态，未落盘）。
 * violations 非空 ⇒ CLI exit 1（包仍写出，manifest.status='violations'）。
 */
export async function ingestFeatureRegistry({ inputRoot } = {}) {
  if (!inputRoot) throw new InputError('inputRoot required');
  if (!existsSync(inputRoot)) throw new InputError(`input root not found: ${inputRoot}`);
  const [feat, tc, xbiz] = await Promise.all([
    loadFeatures(inputRoot),
    loadTestCases(inputRoot),
    scanXbizBindings(inputRoot),
  ]);
  const violations = [...feat.violations, ...tc.violations];
  const gaps = computeGaps(feat.features, tc.testCases, xbiz.bindings);
  return {
    features: feat.features, testCases: tc.testCases, bindings: xbiz.bindings,
    files: { features: feat.files, xbiz: xbiz.files, testCases: tc.file },
    gaps, violations,
  };
}

export function buildIndexes({ features, testCases, bindings }) {
  const featureIdToTestCases = {};
  const featureIdToStatus = {};
  for (const t of testCases) {
    for (const fid of t.features) (featureIdToTestCases[fid] ??= []).push(t.id);
  }
  for (const f of features) featureIdToStatus[f.id] = f.status;
  const entityToFeatureIds = {};
  const actionFeatures = {};
  for (const b of bindings) {
    if (!b.entity) continue;
    (entityToFeatureIds[b.entity] ??= []);
    for (const fid of b.featureIds) if (!entityToFeatureIds[b.entity].includes(fid)) entityToFeatureIds[b.entity].push(fid);
    if (b.action) {
      (actionFeatures[b.entity] ??= {});
      for (const fid of b.featureIds) (actionFeatures[b.entity][b.action] ??= []).includes(fid) || actionFeatures[b.entity][b.action].push(fid);
    }
  }
  for (const e of Object.keys(entityToFeatureIds)) {
    entityToFeatureIds[e].sort(byteCompare);
    for (const a of Object.keys(actionFeatures[e] ?? {})) actionFeatures[e][a].sort(byteCompare);
  }
  const testcaseCount = Object.fromEntries(Object.entries(featureIdToTestCases).map(([k, v]) => [k, v.length]));
  return {
    featureIdToTestCases: Object.fromEntries(Object.entries(featureIdToTestCases).map(([k, v]) => [k, [...new Set(v)].sort(byteCompare)])),
    featureIdToTestcaseCount: testcaseCount,
    featureIdToStatus,
    entityToFeatureIds,
    actionFeatures,
  };
}

/** 审批族验收配方：entity → action → feat:featId → feature → TC 数（TC id 全集随附） */
export function queryActionFeatures(data, indexes, entityId) {
  const actions = indexes.actionFeatures[entityId];
  const root = (indexes.entityToFeatureIds[entityId] ?? []).filter((fid) => !Object.values(actions ?? {}).some((a) => a.includes(fid)));
  if (!actions && root.length === 0) return null;
  return {
    recipe: 'action-features',
    query: entityId,
    entity: entityId,
    actions: Object.keys(actions ?? {}).sort(byteCompare).map((a) => ({
      action: a,
      featureIds: actions[a],
      features: actions[a].map((fid) => ({
        id: fid,
        status: indexes.featureIdToStatus[fid] ?? null,
        testcaseCount: indexes.featureIdToTestcaseCount[fid] ?? 0,
        testCases: indexes.featureIdToTestCases[fid] ?? [],
      })),
    })),
    entityLevelFeatureIds: root.sort(byteCompare).map((fid) => ({
      id: fid,
      status: indexes.featureIdToStatus[fid] ?? null,
      testcaseCount: indexes.featureIdToTestcaseCount[fid] ?? 0,
      testCases: indexes.featureIdToTestCases[fid] ?? [],
    })),
  };
}

// ---------------- package 渲染 + verify ----------------

export function renderPackage(data) {
  const indexes = buildIndexes(data);
  const counts = {
    features: data.features.length,
    testCases: data.testCases.length,
    bindings: data.bindings.length,
    xbizFiles: data.files.xbiz.length,
    featuresFiles: data.files.features.length,
    gaps: data.gaps.length,
  };
  const out = {};
  out['features.json'] = { schemaVersion: FEATURE_SCHEMA, features: data.features };
  out['test-cases.json'] = { schemaVersion: TC_SCHEMA, testCases: data.testCases };
  out['bindings.json'] = { bindings: data.bindings, xbizFiles: data.files.xbiz };
  out['indexes.json'] = indexes;
  out['gap-registry.json'] = {
    tool: { name: TOOL.name, version: TOOL.version },
    generatedFrom: 'analyzed/erp-feature-registry',
    gaps: data.gaps,
    note: 'watch-only：dangling featId / 无 TC 特性 / 无特性 TC 如实登记（发现≠缺陷）。',
  };
  const manifest = {
    tool: { name: TOOL.name, version: TOOL.version },
    schemaVersion: FEATURE_SCHEMA,
    inputRoot: data.inputRoot,
    sources: {
      featuresFiles: data.files.features.map((f) => f.file),
      testCasesFile: data.files.testCases,
      xbizFiles: data.files.xbiz.map((f) => f.file),
    },
    counts,
    status: data.violations.length ? 'violations' : 'ok',
    violations: data.violations,
    files: [],
    _generatedArtifact: 'analyzed/erp-feature-registry/manifest.json',
  };
  out['manifest.json'] = manifest;
  return out;
}

/** --verify：只重读已写包（不触 erp checkout），hash + 计数面校验 */
export async function verifyPackage(dir) {
  const violations = [];
  const manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  for (const f of [...PACKAGE_FILES, 'manifest.json']) {
    if (!existsSync(path.join(dir, f))) violations.push(`missing file: ${f}`);
  }
  for (const entry of manifest.files ?? []) {
    const actual = sha256hex(await readFile(path.join(dir, entry.file), 'utf8'));
    if (actual !== entry.sha256) violations.push(`manifest hash mismatch: ${entry.file}`);
  }
  const feats = JSON.parse(await readFile(path.join(dir, 'features.json'), 'utf8'));
  const tcs = JSON.parse(await readFile(path.join(dir, 'test-cases.json'), 'utf8'));
  const bnd = JSON.parse(await readFile(path.join(dir, 'bindings.json'), 'utf8'));
  if (feats.features.length !== manifest.counts.features) violations.push('counts.features mismatch');
  if (tcs.testCases.length !== manifest.counts.testCases) violations.push('counts.testCases mismatch');
  if (bnd.bindings.length !== manifest.counts.bindings) violations.push('counts.bindings mismatch');
  if (feats.schemaVersion !== FEATURE_SCHEMA || tcs.schemaVersion !== TC_SCHEMA) violations.push('schemaVersion mismatch');
  return { violations, manifest };
}

// ---------------- cli ----------------

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`usage error: ${e.message}\n  node tools/ingest-feature-registry.mjs [--input <erp-root>] [--output <dir>] [--recipe action-features --id <Entity>] [--get <id>] [--verify]`);
    return 2;
  }
  if (args.help) {
    console.log('ingest-feature-registry.mjs — M1-WI11 erp feature/test registry → analyzed/erp-feature-registry/');
    return 0;
  }
  const outputDir = args.output ?? path.join(REPO_ROOT, 'analyzed', 'erp-feature-registry');

  if (args.verify) {
    try {
      const r = await verifyPackage(outputDir);
      if (r.violations.length) { console.error(JSON.stringify(r.violations, null, 1)); return 1; }
      console.log(stableStringify({ verify: 'ok', counts: r.manifest.counts }));
      return 0;
    } catch (e) {
      console.error(e.message);
      return 2;
    }
  }

  if (args.get) {
    const data = { ...(await ingestFeatureRegistry({ inputRoot: args.input })), inputRoot: args.input };
    const indexes = buildIndexes(data);
    const feat = data.features.find((f) => f.id === args.get);
    if (feat) { console.log(stableStringify(feat)); return 0; }
    const tc = data.testCases.find((t) => t.id === args.get);
    if (tc) { console.log(stableStringify(tc)); return 0; }
    console.error(`id not found: ${args.get}`);
    return 2;
  }

  if (args.recipe) {
    if (!args.id) { console.error('--recipe requires --id'); return 2; }
    if (args.recipe !== 'action-features') { console.error(`unknown recipe: ${args.recipe} (action-features)`); return 2; }
    const data = { ...(await ingestFeatureRegistry({ inputRoot: args.input })), inputRoot: args.input };
    const result = queryActionFeatures(data, buildIndexes(data), args.id);
    if (!result) { console.error(`entity has no feat bindings: ${args.id}`); return 2; }
    console.log(stableStringify(result));
    return 0;
  }

  const data = { ...(await ingestFeatureRegistry({ inputRoot: args.input })), inputRoot: args.input };
  const pkg = renderPackage(data);
  await mkdir(outputDir, { recursive: true });
  const writeStable = async (name, value) => writeFile(path.join(outputDir, name), stableStringify(value) + '\n', 'utf8');
  for (const f of PACKAGE_FILES) await writeStable(f, pkg[f]);
  const manifest = { ...pkg['manifest.json'] };
  manifest.files = [];
  for (const f of PACKAGE_FILES) {
    manifest.files.push({ file: f, sha256: sha256hex(await readFile(path.join(outputDir, f), 'utf8')) });
  }
  await writeStable('manifest.json', manifest);
  const statuses = {
    violations: data.violations.length,
    gaps: data.gaps.length,
    features: data.features.length,
    testCases: data.testCases.length,
    bindings: data.bindings.length,
  };
  console.log(stableStringify(statuses));
  return data.violations.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error(e?.name === 'InputError' || e instanceof InputError ? e.message : e);
    process.exit(2);
  });
}
