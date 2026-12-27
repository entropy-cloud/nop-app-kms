#!/usr/bin/env node
/**
 * runtime-real-gate.mjs — 跨仓 harness ask-first 门执行面（差分 ①③）。
 *
 * 契约权威：docs/design/fsm-proof-toolchain.md「真实真值输入与 provenance（M7-WI23）」与
 * docs/plans/analysis-capability-supremacy/2026-12-28-0110-m7-wi23-runtime-harness-plan.md Phase 2/3。
 *
 * 用法:
 *   node tools/fsm-lib/runtime-real-gate.mjs --proposal _tmp/wi23/entropy-harness-proposal/ --out _tmp/wi23/runtime-real-gate.json \
 *     [--marker _tmp/wi23/approval.marker] [--traces _tmp/wi23/traces]
 *
 * 行为（契约钉死）:
 *   - marker 缺省路径不存在 → 未批准：报告 `verdict: skipped` + `reason: non-projectable`，
 *     ①③ boundary 保持 `harness-pending`，exit 0（诚实跳过，绝不报 proved）；
 *   - marker 存在但畸形（非法 JSON / 封闭键违背）→ fail-loud exit 2（防篡改：approval.marker 检查与 plan 回执不可分叉）；
 *   - marker 合法但 `_tmp/wi23/traces/` 无 manifest/真值 → `skipped(non-projectable)` exit 0；
 *   - marker 合法且有真值 manifest → 调 runtime-differential 以真值重判 ①（load-diff）与 ③（step-diff），
 *     边界按判定结果登记（differential-green / differential-divergent / harness-pending）；
 *   - 无时间戳、确定性、拒写 analyzed/。
 *
 * 退出码: 0 = skipped 或真值判定完成；2 = usage / marker 畸形 / IO 错 / --out 写 analyzed/。
 */

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { canonicalJson, sha256 } from '../semantic-core/lexer.mjs';
import { loadDiff, stepDiff } from './runtime-differential.mjs';
import { isProtectedOut } from './wf-task-differential.mjs';

const USAGE = '用法: node tools/fsm-lib/runtime-real-gate.mjs --proposal <dir> --out <path> [--marker <path>] [--traces <dir>]';

const GATE_SCHEMA = 'runtime-real-gate-v1';
const MARKER_SCHEMA = 'wi23-approval-marker-v1';
const MANIFEST_SCHEMA = 'wi23-trace-manifest-v1';
const MARKER_KEYS = Object.freeze(['schema', 'approvedBy', 'approvedAt', 'plan', 'branch', 'worktree']);
const MANIFEST_KEYS = Object.freeze(['schema', 'xdef', 'corpusDir', 'loadSnapshot', 'stepTraces']);

class GateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RuntimeRealGateError';
    this.code = 'E_GATE';
  }
}

function parseArgs(argv) {
  const opts = { proposal: null, out: null, marker: '_tmp/wi23/approval.marker', traces: '_tmp/wi23/traces' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--proposal' || a === '--out' || a === '--marker' || a === '--traces') {
      if (i + 1 >= argv.length) return null;
      opts[a.slice(2)] = argv[++i];
      continue;
    }
    return null;
  }
  if (!opts.proposal || !opts.out) return null;
  return opts;
}

function assertClosed(obj, keys, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new GateError(`${label} must be an object`);
  }
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  if (extra.length) throw new GateError(`${label} closed-key violation: ${extra.sort().join(', ')}`);
  const missing = keys.filter((k) => !Object.prototype.hasOwnProperty.call(obj, k));
  if (missing.length) throw new GateError(`${label} missing closed keys: ${missing.sort().join(', ')}`);
  for (const k of keys) {
    if (typeof obj[k] !== 'string' || !obj[k]) throw new GateError(`${label}.${k} must be a non-empty string`);
  }
}

async function readMarker(markerPath) {
  let text;
  try {
    text = await readFile(path.resolve(markerPath), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new GateError(`cannot read approval.marker ${markerPath}: ${e.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new GateError(`approval.marker is malformed (fail-loud tamper check): ${e.message}`);
  }
  assertClosed(parsed, MARKER_KEYS, 'approval.marker');
  if (parsed.schema !== MARKER_SCHEMA) {
    throw new GateError(`approval.marker.schema "${String(parsed.schema)}" must be ${MARKER_SCHEMA}`);
  }
  return parsed;
}

async function readManifest(tracesDir) {
  const manifestPath = path.resolve(tracesDir, 'manifest.json');
  let parsed;
  try {
    parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new GateError(`trace manifest unreadable: ${e.message}`);
  }
  assertClosed(parsed, MANIFEST_KEYS, 'trace manifest');
  if (parsed.schema !== MANIFEST_SCHEMA) {
    throw new GateError(`trace manifest schema "${String(parsed.schema)}" must be ${MANIFEST_SCHEMA}`);
  }
  if (!Array.isArray(parsed.stepTraces) || !parsed.stepTraces.length) {
    throw new GateError('trace manifest.stepTraces must be a non-empty string array');
  }
  return parsed;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    if (isProtectedOut(opts.out)) {
      process.stderr.write(`[runtime-real-gate] --out refuses protected analyzed/ path: ${opts.out}\n`);
      return 2;
    }
    const proposalDir = path.resolve(opts.proposal);
    let proposalPresent = false;
    try {
      await readdir(proposalDir);
      proposalPresent = true;
    } catch {
      // 提案缺失不阻塞未批准路径的诚实跳过，但记录状态。
    }
    const marker = await readMarker(opts.marker);
    let manifest = null;
    let tracesError = null;
    if (marker) {
      try {
        manifest = await readManifest(opts.traces);
      } catch (e) {
        tracesError = e.message;
      }
    }
    const diffs = { load: null, step: null };
    let gate = 'unapproved';
    let verdict = 'skipped';
    let reason = 'non-projectable';
    let boundary = { load: 'harness-pending', step: 'harness-pending' };

    if (!marker) {
      // 未批准：①③ 保持 harness-pending，诚实 skipped(non-projectable)。
    } else if (!manifest) {
      gate = 'approved-no-traces';
    } else {
      gate = 'approved';
      const tracesDir = path.resolve(opts.traces);
      const snapshotPath = path.resolve(tracesDir, manifest.loadSnapshot);
      let snapshot = null;
      try {
        snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
      } catch (e) {
        if (e.code !== 'ENOENT') throw new GateError(`load snapshot unreadable: ${e.message}`);
      }
      if (snapshot) {
        diffs.load = await loadDiff({ corpus: path.resolve(manifest.corpusDir), xdef: path.resolve(manifest.xdef), snapshot, corpusLabel: manifest.corpusDir });
      }
      for (const t of manifest.stepTraces) {
        const trace = JSON.parse(await readFile(path.resolve(tracesDir, t), 'utf8'));
        const r = await stepDiff({ trace, tracePath: path.resolve(tracesDir, t) });
        diffs.step = diffs.step ?? [];
        diffs.step.push(r);
      }
      // 由下方聚合 verdict。
      boundary.load = diffs.load ? diffs.load.verdict === 'proved' ? 'differential-green' : diffs.load.verdict === 'violated' ? 'differential-divergent' : 'harness-pending' : 'harness-pending';
      const stepRows = Array.isArray(diffs.step) ? diffs.step : [];
      if (stepRows.length) {
        boundary.step = stepRows.every((r) => r.verdict === 'proved') ? 'differential-green'
          : stepRows.some((r) => r.verdict === 'violated') ? 'differential-divergent' : 'harness-pending';
      }
      const all = [...(diffs.load ? [diffs.load] : []), ...stepRows];
      verdict = all.length && all.every((r) => r.verdict === 'proved') ? 'proved'
        : all.some((r) => r.verdict === 'violated') ? 'violated' : all.length ? 'unprovable' : 'skipped';
      reason = verdict === 'skipped' ? 'non-projectable' : null;
    }

    const markerState = marker ? 'present' : 'absent';
    const tracesState = marker ? (manifest ? 'present' : (tracesError ? `invalid: ${tracesError}` : 'missing')) : 'not-read';
    const runId = `rrg-${sha256(canonicalJson({ proposal: proposalDir, markerState, tracesState })).slice(0, 16)}`;
    const report = {
      schema: GATE_SCHEMA,
      runId,
      gate,
      marker: markerState,
      traces: tracesState,
      proposal: proposalDir,
      proposalPresent,
      verdict: verdict ?? 'skipped',
      reason,
      boundary,
      diffs,
    };
    const outPath = path.resolve(opts.out);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    process.stdout.write(`[runtime-real-gate] ${runId} gate=${gate} verdict=${report.verdict} reason=${reason} boundary=${JSON.stringify(boundary)}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`[runtime-real-gate] ${e.message}\n`);
    return 2;
  }
}

const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  process.exitCode = await main(process.argv.slice(2));
}
