#!/usr/bin/env node
// ingest-code-export.mjs — 把 nop-code CLI 的 split 导出（manifest + *.ndjson）摄入为
// analyzed/erp-codegraph/ 数据面，并产出确定性的 indexes.json 摘要（行数/哈希/投影计数）。
//
// 来源契约：nop-code-service CodeIndexExporter（format=nop-code-export, formatVersion=1）。
// 导出命令（本机实测，H2 2.4 需直连 URL 绕开旧 AUTO_COMPACT 参数——已修复于 nop-code-cli）：
//   java -jar nop-code.jar --db "jdbc:h2:file:<work>/db" index --project <erp> --index-id nop-app-erp
//   java -jar nop-code.jar --db "jdbc:h2:file:<work>/db" --artifact-root <work>/artifacts \
//        export --index-id nop-app-erp --split
//
// 用法:
//   node tools/ingest-code-export.mjs --artifact-dir <exp-split-*> --out analyzed/erp-codegraph
//   node tools/ingest-code-export.mjs --artifact-dir <dir> --validate-only
//
// 退出码: 0=摄入完成；1=结构违规（manifest/hash/行数）；2=用法或 IO 错误。
// 确定性输出：键全排序、不落时钟时间戳（erp-orm / erp-knowledge 包先例）。

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PROGRAM = 'ingest-code-export.mjs';
const SCHEMA = 'nop-codegraph-indexes-v1';
const EXPECTED_FORMAT = 'nop-code-export';
const EXPECTED_FORMAT_VERSION = 1;

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--artifact-dir') opts.artifactDir = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--validate-only') opts.validateOnly = true;
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.artifactDir) fail('缺少 --artifact-dir <exp-split 目录>', 2);
  if (!opts.validateOnly && !opts.out) fail('缺少 --out <目录>（或 --validate-only）', 2);
  return opts;
}

function sortedJson(obj) {
  return JSON.stringify(obj, null, 2);
}

// 稳定的 JSON：对象键递归排序（导入数据面一律键序确定，两次摄入同字节）
function stable(obj) {
  if (Array.isArray(obj)) return obj.map(stable);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const k of Object.keys(obj).sort()) out[k] = stable(obj[k]);
    return out;
  }
  return obj;
}

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return 'manifest.json 缺失或非对象';
  if (manifest.format !== EXPECTED_FORMAT) return `format=${manifest.format} ≠ ${EXPECTED_FORMAT}`;
  if (manifest.formatVersion !== EXPECTED_FORMAT_VERSION) {
    return `formatVersion=${manifest.formatVersion} ≠ ${EXPECTED_FORMAT_VERSION}`;
  }
  const cols = manifest.collections;
  if (!cols || typeof cols !== 'object' || Object.keys(cols).length === 0) {
    return 'manifest.collections 缺失或为空';
  }
  for (const [name, info] of Object.entries(cols)) {
    if (!info || typeof info.file !== 'string' || !info.file.endsWith('.ndjson')) {
      return `collections.${name}.file 非法`;
    }
    if (!Number.isInteger(info.rows) || info.rows < 0) return `collections.${name}.rows 非整数`;
  }
  return null;
}

export function summarizeRowCounts(rows) {
  // 投影计数（确定性；口径注释在字段名里）
  const by = (arr, key) => {
    const m = {};
    for (const r of arr) {
      const v = r[key] ?? 'null';
      m[v] = (m[v] || 0) + 1;
    }
    return m;
  };
  const isJavaMain = (r) => typeof r.filePath === 'string' && r.filePath.includes('/src/main/java/');
  const javaMainSymbols = rows.symbols.filter(isJavaMain);
  const callRows = rows.calls || [];
  const symbolById = new Map(rows.symbols.map((s) => [s.id, s]));
  const javaMainCalls = callRows.filter((c) => {
    const caller = symbolById.get(c.callerId);
    return caller && isJavaMain(caller);
  });
  let crossClass = 0;
  for (const c of javaMainCalls) {
    const caller = symbolById.get(c.callerId);
    const callee = symbolById.get(c.calleeId);
    if (caller && callee && caller.declaringSymbolId !== callee.declaringSymbolId) crossClass++;
  }
  const mutationAnnotations = (rows.annotationUsages || []).filter((a) => a.annotationTypeId === 'BizMutation');
  const mutationMain = mutationAnnotations.filter((a) => {
    const m = symbolById.get(a.annotatedSymbolId);
    return m && isJavaMain(m);
  });
  return {
    symbolsByKind: by(rows.symbols, 'kind'),
    symbolsByLanguage: by(rows.symbols, 'language'),
    javaMainMethodByAccess: by(javaMainSymbols.filter((s) => s.kind === 'METHOD'), 'accessModifier'),
    callsTotal: callRows.length,
    callsJavaMain: javaMainCalls.length,
    callsJavaMainCrossClass: crossClass,
    callsByProvenance: by(callRows, 'provenance'),
    mutationsBizMain: mutationMain.length,
    inheritancesByRelation: by(rows.inheritances || [], 'relationType'),
  };
}

export function buildIndexes({ manifest, rows, artifactDirName, fileHashes }) {
  const summary = summarizeRowCounts(rows);
  return stable({
    schema: SCHEMA,
    indexId: manifest.indexId ?? null,
    sourceArtifact: artifactDirName,
    collections: Object.fromEntries(
      Object.entries(manifest.collections).map(([name, info]) => [
        name,
        {
          file: info.file,
          rows: rows[name]?.length ?? info.rows,
          manifestRows: info.rows,
          sha256: fileHashes[name],
        },
      ])),
    facts: summary,
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifestPath = path.join(opts.artifactDir, 'manifest.json');
  if (!existsSync(manifestPath)) fail(`manifest.json 不存在: ${manifestPath}`, 2);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    fail(`manifest.json 解析失败: ${e.message}`, 1);
  }
  const err = validateManifest(manifest);
  if (err) fail(`manifest 校验失败: ${err}`, 1);

  const rows = {};
  const fileHashes = {};
  for (const [name, info] of Object.entries(manifest.collections)) {
    const file = path.join(opts.artifactDir, info.file);
    if (!existsSync(file)) fail(`集合文件缺失: ${file}`, 1);
    let list;
    try {
      list = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    } catch (e) {
      fail(`${info.file} 行解析失败: ${e.message}`, 1);
    }
    if (list.length !== info.rows) {
      fail(`${info.file} 实际行数 ${list.length} ≠ manifest.rows ${info.rows}`, 1);
    }
    rows[name] = list;
    fileHashes[name] = createHash('sha256').update(readFileSync(file)).digest('hex');
  }

  const indexes = buildIndexes({
    manifest,
    rows,
    artifactDirName: path.basename(opts.artifactDir),
    fileHashes,
  });

  if (opts.validateOnly) {
    console.log(`${PROGRAM}: OK（${Object.keys(manifest.collections).length} 集合，共 ${
      Object.values(manifest.collections).reduce((s, c) => s + c.rows, 0)} 行）`);
    return;
  }

  mkdirSync(opts.out, { recursive: true });
  for (const [name, info] of Object.entries(manifest.collections)) {
    copyFileSync(path.join(opts.artifactDir, info.file), path.join(opts.out, info.file));
  }
  copyFileSync(manifestPath, path.join(opts.out, 'manifest.json'));
  writeFileSync(path.join(opts.out, 'indexes.json'), sortedJson(indexes) + '\n');

  const f = indexes.facts;
  console.log(`${PROGRAM}: OK → ${opts.out}`);
  console.log(`  symbols=${rows.symbols.length} calls=${f.callsTotal}（java-main ${f.callsJavaMain}，跨类 ${f.callsJavaMainCrossClass}）`);
  console.log(`  BizMutation(main)=${f.mutationsBizMain} inheritances=${rows.inheritances?.length ?? 0}`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith(PROGRAM)) {
  try {
    main();
  } catch (e) {
    fail(e?.message ?? String(e), 2);
  }
}
