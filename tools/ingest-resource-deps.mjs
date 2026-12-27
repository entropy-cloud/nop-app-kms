#!/usr/bin/env node
// ingest-resource-deps.mjs — 单集合增量摄入 nop-code `resourceDependencies` 到
// analyzed/erp-codegraph/，逐字节保留其余 12 个集合文件及其 manifest/indexes 条目。
//
// 来源契约：nop-code CLI `export --split --collections resourceDependencies`
// （format=nop-code-export, formatVersion=1）。完整重建请仍使用 tools/ingest-code-export.mjs。
//
// 用法:
//   node tools/ingest-resource-deps.mjs --artifact-dir <exp-split 目录>
//         [--out analyzed/erp-codegraph] [--verify]
//
// --verify: 只校验已落盘包（manifest + indexes 与文件内容哈希/行数一致），不写任何文件。
// 退出码: 0=成功；1=结构违规（manifest/行数/sha256/其余集合漂移）；2=用法或 IO 错误。
// 确定性：仅替换目标集合字节、manifest 中该集合条目、indexes 中该集合条目；键序保持原文件。

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PROGRAM = 'ingest-resource-deps.mjs';
const COLLECTION = 'resourceDependencies';
const FILE = 'resourceDependencies.ndjson';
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
    else if (a === '--verify') opts.verify = true;
    else fail(`未知参数 ${a}`, 2);
  }
  if (opts.verify) {
    const target = opts.out || opts.artifactDir;
    if (!target) fail('--verify 需要 --out <已摄入目录> 或 --artifact-dir <目录>', 2);
    opts.verifyDir = target;
  } else {
    if (!opts.artifactDir) fail('缺少 --artifact-dir <exp-split 目录>', 2);
    if (!opts.out) fail('缺少 --out <目录>', 2);
  }
  return opts;
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function readNdjson(buf, label) {
  const lines = buf.toString('utf8').split('\n').filter((l) => l.trim());
  try {
    return lines.map((l) => JSON.parse(l));
  } catch (e) {
    throw new Error(`${label} 行解析失败: ${e.message}`);
  }
}

export function validateExportManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') return 'manifest.json 缺失或非对象';
  if (manifest.format !== EXPECTED_FORMAT) return `format=${manifest.format} ≠ ${EXPECTED_FORMAT}`;
  if (manifest.formatVersion !== EXPECTED_FORMAT_VERSION) {
    return `formatVersion=${manifest.formatVersion} ≠ ${EXPECTED_FORMAT_VERSION}`;
  }
  const cols = manifest.collections;
  if (!cols || typeof cols !== 'object' || !cols[COLLECTION]) {
    return `manifest.collections.${COLLECTION} 缺失`;
  }
  const info = cols[COLLECTION];
  if (info.file !== FILE) return `collections.${COLLECTION}.file=${info.file} ≠ ${FILE}`;
  if (!Number.isInteger(info.rows) || info.rows < 0) {
    return `collections.${COLLECTION}.rows 非整数`;
  }
  return null;
}

// 只替换单行 JSON 中目标集合的 rows 字段，保持其余集合条目字节逐字不变。
export function patchCompactManifest(manifestText, rows) {
  const needle = `"${COLLECTION}":{"file":"${FILE}","rows":`;
  const idx = manifestText.indexOf(needle);
  if (idx < 0) throw new Error('manifest.json 找不到目标集合条目');
  const start = idx + needle.length;
  const end = manifestText.indexOf('}', start);
  if (end < 0) throw new Error('manifest.json 目标集合条目未闭合');
  const oldVal = manifestText.slice(start, end);
  if (!/^\d+$/.test(oldVal)) throw new Error(`manifest.json 目标集合 rows 非法: ${oldVal}`);
  return manifestText.slice(0, start) + String(rows) + manifestText.slice(end);
}

export function verifyPackage(outDir) {
  const manifestPath = path.join(outDir, 'manifest.json');
  const indexesPath = path.join(outDir, 'indexes.json');
  if (!existsSync(manifestPath) || !existsSync(indexesPath)) {
    throw new Error('manifest.json 或 indexes.json 缺失');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const indexes = JSON.parse(readFileSync(indexesPath, 'utf8'));
  const err = validateExportManifest(manifest);
  if (err) throw new Error(err);
  const names = Object.keys(manifest.collections).sort();
  if (names.length !== 13) throw new Error(`集合数 ${names.length} ≠ 13`);
  for (const name of names) {
    const info = manifest.collections[name];
    const idx = indexes.collections?.[name];
    if (!idx || idx.file !== info.file || idx.rows !== info.rows ||
        idx.manifestRows !== info.rows) {
      throw new Error(`indexes.json 与 manifest.json 在 ${name} 不一致`);
    }
    const buf = readFileSync(path.join(outDir, info.file));
    const hash = sha256(buf);
    if (idx.sha256 !== hash) throw new Error(`${info.file} sha256 与 indexes.json 不一致`);
    if (readNdjson(buf, info.file).length !== info.rows) {
      throw new Error(`${info.file} 实际行数 ≠ manifest.rows`);
    }
  }
  return { collections: names.length, rows: manifest.collections[COLLECTION].rows };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.verify) {
    try {
      const r = verifyPackage(opts.verifyDir);
      console.log(`${PROGRAM}: VERIFY OK (${r.collections} 集合，${COLLECTION}=${r.rows} 行)`);
      return;
    } catch (e) {
      fail(e.message, 1);
    }
  }

  const exportManifestPath = path.join(opts.artifactDir, 'manifest.json');
  if (!existsSync(exportManifestPath)) fail(`manifest.json 不存在: ${exportManifestPath}`, 2);
  let exportManifest;
  try {
    exportManifest = JSON.parse(readFileSync(exportManifestPath, 'utf8'));
  } catch (e) {
    fail(`manifest.json 解析失败: ${e.message}`, 1);
  }
  const err = validateExportManifest(exportManifest);
  if (err) fail(`导出 manifest 校验失败: ${err}`, 1);

  const exportFile = path.join(opts.artifactDir, FILE);
  if (!existsSync(exportFile)) fail(`集合文件缺失: ${exportFile}`, 1);
  const ndjsonBuf = readFileSync(exportFile);
  let rows;
  try {
    rows = readNdjson(ndjsonBuf, FILE);
  } catch (e) {
    fail(e.message, 1);
  }
  if (rows.length !== exportManifest.collections[COLLECTION].rows) {
    fail(`${FILE} 实际行数 ${rows.length} ≠ 导出 manifest.rows ${exportManifest.collections[COLLECTION].rows}`, 1);
  }
  if (rows.length === 0) fail(`${FILE} 行数为 0（拒绝以空集合覆盖数据面）`, 1);
  const newHash = sha256(ndjsonBuf);
  const newRows = rows.length;

  const manifestPath = path.join(opts.out, 'manifest.json');
  const indexesPath = path.join(opts.out, 'indexes.json');
  if (!existsSync(manifestPath) || !existsSync(indexesPath)) {
    fail(`目标包缺少 manifest.json/indexes.json: ${opts.out}`, 2);
  }
  const manifestText = readFileSync(manifestPath, 'utf8');
  const indexesText = readFileSync(indexesPath, 'utf8');
  let manifest, indexes;
  try {
    manifest = JSON.parse(manifestText);
    indexes = JSON.parse(indexesText);
  } catch (e) {
    fail(`目标包 JSON 解析失败: ${e.message}`, 1);
  }
  const names = Object.keys(manifest.collections).sort();
  if (names.length !== 13 || !manifest.collections[COLLECTION]) {
    fail(`目标包集合契约应为 13 个（含 ${COLLECTION}），实际 ${names.length}`, 1);
  }
  const others = names.filter((n) => n !== COLLECTION);
  // 写入前逐字节确认其余 12 集合文件未漂移
  const otherHashes = {};
  for (const name of others) {
    const file = path.join(opts.out, manifest.collections[name].file);
    if (!existsSync(file)) fail(`其余集合文件缺失: ${file}`, 1);
    const buf = readFileSync(file);
    const hash = sha256(buf);
    if (indexes.collections?.[name]?.sha256 !== hash) {
      fail(`其余集合 ${name} 字节已与 indexes.json 不一致，拒绝写入`, 1);
    }
    otherHashes[name] = hash;
  }

  const newManifestText = patchCompactManifest(manifestText, newRows);
  const updatedManifest = JSON.parse(newManifestText);
  if (updatedManifest.collections[COLLECTION].rows !== newRows) {
    fail('manifest.json 替换失败', 1);
  }
  const updatedIndexes = { ...indexes, collections: { ...indexes.collections } };
  updatedIndexes.collections[COLLECTION] = {
    file: FILE,
    rows: newRows,
    manifestRows: exportManifest.collections[COLLECTION].rows,
    sha256: newHash,
  };
  const newIndexesText = JSON.stringify(updatedIndexes, null, 2) + '\n';

  writeFileSync(path.join(opts.out, FILE), ndjsonBuf);
  writeFileSync(manifestPath, newManifestText);
  writeFileSync(indexesPath, newIndexesText);

  try {
    const r = verifyPackage(opts.out);
    console.log(`${PROGRAM}: OK → ${opts.out}`);
    console.log(`  ${FILE}: ${r.rows} 行 sha256=${newHash}`);
    console.log(`  其余 ${others.length} 集合逐字节保留`);
  } catch (e) {
    fail(`写入后校验失败: ${e.message}`, 1);
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith(PROGRAM)) {
  try {
    main();
  } catch (e) {
    fail(e?.message ?? String(e), 2);
  }
}
