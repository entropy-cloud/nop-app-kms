#!/usr/bin/env node
// wi7-resource-deps-report.mjs — 只读报告 analyzed/erp-codegraph/resourceDependencies.ndjson
// 的 edgeType 分布与 DELTA_OVERRIDE 对 erp 32 个 _delta 文件的逐条归因。
//
// 用法: node tools/wi7-resource-deps-report.mjs [--ndjson <file>] [--erp <erp-root>] [--format json|text]
// 恒 exit 0（除用法/IO 错误 exit 2），如实报告偏差，不硬编码任何相等结论。
// 输出确定性：按 UTF-8 键排序，无时钟时间戳。

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PROGRAM = 'wi7-resource-deps-report.mjs';
const VOCAB = ['LOADER_REF', 'DELTA_OVERRIDE', 'INCLUDE', 'BIZ_REF', 'FLOW', 'ORM_REF', 'EXPR_REF'];

function fail(msg) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { ndjson: 'analyzed/erp-codegraph/resourceDependencies.ndjson',
    erp: '/Volumes/data2/app/nop-app-erp', format: 'text' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ndjson') opts.ndjson = argv[++i];
    else if (a === '--erp') opts.erp = argv[++i];
    else if (a === '--format') opts.format = argv[++i];
    else fail(`未知参数 ${a}`);
  }
  if (!existsSync(opts.ndjson)) fail(`ndjson 不存在: ${opts.ndjson}`);
  if (!['text', 'json'].includes(opts.format)) fail(`format 非法: ${opts.format}`);
  return opts;
}

// 从绝对/文件:路径中抽取相对 VFS 路径（_vfs 之后的部分，或 _delta/ 开始的部分）
export function vfsTail(p) {
  if (typeof p !== 'string') return null;
  const s = p.replace(/^file:\/\/[^/]*/, '').replace(/\\/g, '/');
  const i = s.indexOf('/_vfs/');
  if (i >= 0) return s.slice(i + '/_vfs/'.length);
  const d = s.indexOf('/_delta/');
  if (d >= 0) return s.slice(d + 1);
  return s;
}

// committed 相对路径归一化为 VFS 相对坐标：去掉 `<module>/src/{main,test}/resources/_vfs/` 前缀。
export function committedVfsKey(file) {
  const i = file.indexOf('/_vfs/');
  return i >= 0 ? file.slice(i + '/_vfs/'.length) : file;
}

export function deltaFiles(erpRoot) {
  const out = execFileSync('git', ['-C', erpRoot, 'ls-files', '*/_delta/*'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\n').filter((f) => f.includes('/_delta/') && !f.includes('/_dump/')).sort();
}

export function buildReport(ndjsonText, erpRoot) {
  const rows = ndjsonText.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  const byEdgeType = {};
  for (const r of rows) {
    const k = r.edgeType ?? 'null';
    byEdgeType[k] = (byEdgeType[k] || 0) + 1;
  }
  const known = Object.fromEntries(VOCAB.map((k) => [k, byEdgeType[k] || 0]));
  const unknown = Object.fromEntries(Object.entries(byEdgeType)
    .filter(([k]) => !VOCAB.includes(k)).sort());

  const committed = deltaFiles(erpRoot);
  const committedByKey = new Map(committed.map((f) => [committedVfsKey(f), f]));
  const deltaEdges = rows.filter((r) => r.edgeType === 'DELTA_OVERRIDE');
  const edgeFromSet = new Set(deltaEdges.map((r) => vfsTail(r.fromPath)));
  const edgeFromRaw = new Set(deltaEdges.map((r) => r.fromPath));

  // 逐条归因：每条 DELTA_OVERRIDE 边按 fromPath 的 VFS 相对坐标匹配 committed delta 文件
  const matchedCommitted = new Set();
  const edgeAttribution = deltaEdges.map((r, idx) => {
    const tail = vfsTail(r.fromPath);
    const match = committedByKey.get(tail) ?? null;
    if (match) matchedCommitted.add(match);
    return {
      index: idx,
      fromPath: r.fromPath ?? null,
      vfsTail: tail,
      toPath: r.toPath ?? null,
      deltaLayer: r.deltaLayer ?? null,
      resolved: r.resolved ?? null,
      matchedCommittedFile: match,
      attribution: match ? 'committed-delta-file' : 'no-committed-delta-file-match',
    };
  });

  const unmatchedEdges = edgeAttribution.filter((e) => !e.matchedCommittedFile);
  const uncoveredCommitted = committed.filter((f) => !matchedCommitted.has(f));
  const extraCommittedMatches = [...matchedCommitted].filter((f) => !committed.includes(f));

  // 按 committed 文件分组：0/1/多条边，逐文件归因（不硬编码相等）
  const coveredSuffixes = ['.orm.xml', '.xmeta', '.xbiz', '.view.xml', '.page.yaml', '.flux.yaml'];
  const perFile = committed.map((f) => {
    const rawHits = deltaEdges.filter((r) => committedVfsKey(f) === vfsTail(r.fromPath));
    const suffixCovered = coveredSuffixes.some((s) => f.endsWith(s));
    const layerMatch = f.match(/\/_delta\/([^/]+)\//);
    return {
      file: f,
      edgeCount: rawHits.length,
      suffixClass: suffixCovered ? 'model-adapter-suffix' : 'unregistered-suffix',
      deltaLayerInPath: layerMatch ? layerMatch[1] : null,
      layer: rawHits[0]?.deltaLayer ?? null,
      resolved: rawHits.length ? rawHits.map((h) => h.resolved) : [],
      attribution: rawHits.length === 0
        ? (suffixCovered ? 'no-DELTA_OVERRIDE-edge-despite-covered-suffix' : 'outside-collectRegisteredSuffixes')
        : (rawHits.every((h) => h.resolved === true) ? 'paired-with-base' : 'edge-present-unresolved-base'),
    };
  });
  const uncoveredBreakdown = Object.fromEntries(
    [...new Set(perFile.filter((p) => p.edgeCount === 0).map((p) => p.attribution))]
      .map((k) => [k, perFile.filter((p) => p.attribution === k).length]));

  return {
    schema: 'wi7-resource-deps-report-v1',
    ndjsonRows: rows.length,
    edgeTypeDistribution: { vocabulary: known, unknown, total: rows.length },
    deltaTruth: {
      committedDeltaFiles: committed.length,
      deltaOverrideEdges: deltaEdges.length,
      distinctEdgeFromPaths: edgeFromSet.size,
      distinctEdgeFromRawPaths: edgeFromRaw.size,
      matchedCommittedFiles: matchedCommitted.size,
      unmatchedEdgeCount: unmatchedEdges.length,
      uncoveredCommittedFileCount: uncoveredCommitted.length,
      equality: deltaEdges.length === committed.length ? 'equal-count' : 'deviation',
    },
    deltaOverrideAttribution: {
      perCommittedFile: perFile,
      unmatchedEdges,
      uncoveredCommittedFiles: uncoveredCommitted,
      uncoveredBreakdown,
      extraCommittedMatches,
    },
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const report = buildReport(readFileSync(opts.ndjson, 'utf8'), opts.erp);
  if (opts.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const d = report.edgeTypeDistribution;
  console.log(`${PROGRAM}: rows=${report.ndjsonRows}`);
  console.log('edgeType distribution:');
  for (const [k, v] of Object.entries(d.vocabulary).sort()) console.log(`  ${k}: ${v}`);
  for (const [k, v] of Object.entries(d.unknown)) console.log(`  ${k} (unknown): ${v}`);
  const t = report.deltaTruth;
  console.log(`DELTA_OVERRIDE: edges=${t.deltaOverrideEdges} committedDeltaFiles=${t.committedDeltaFiles} `
    + `matchedCommitted=${t.matchedCommittedFiles} unmatchedEdges=${t.unmatchedEdgeCount} `
    + `uncoveredCommitted=${t.uncoveredCommittedFileCount} equality=${t.equality}`);
  console.log('uncovered breakdown: ' + JSON.stringify(report.deltaOverrideAttribution.uncoveredBreakdown));
  console.log('per committed _delta file attribution:');
  for (const p of report.deltaOverrideAttribution.perCommittedFile) {
    console.log(`  [${p.edgeCount}] ${p.file} :: ${p.attribution}`);
  }
  if (report.deltaOverrideAttribution.unmatchedEdges.length) {
    console.log('unmatched DELTA_OVERRIDE edges:');
    for (const e of report.deltaOverrideAttribution.unmatchedEdges) {
      console.log(`  ${e.fromPath} -> ${e.toPath} :: ${e.attribution}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith(PROGRAM)) {
  main();
}
