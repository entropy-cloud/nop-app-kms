// ratchet-baseline.mjs — 五 checker 共享 baseline 对账 lib（invariant-guards 模式 b 移植）。
//
// 语义权威：nop-entropy docs-for-ai/02-core-guides/invariant-guards.md「模式 b（baseline 快照对账）语义」节；
// 计划：kms docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-2130-wi18-ci-gate-plan.md（WI18）。
//
// 对账键 = <file>|<rule>|<归一化命中文本>。键归一化规则（Decision，本 lib 权威）：
//   1. 不含行号——file:line 前缀剥离，行号漂移不误伤对账；
//   2. 归一化命中文本 = 命中描述 +（id 中文件路径后的选择器段，如有）整体做首尾空白剥离；
//      内部空白不做折叠（保持逐字面可追溯）；
//   3. 无可解析文件路径的聚合型条目（如 LOG-01 当日日志存在，reason 内嵌变更计数会随会话漂移）
//      键退化为 (no-file)|<rule>|（文本不参与）——计数语义仍成立。
// 对账语义 = 计数版子集（⊆）：每键当前次数 ≤ baseline 记录次数 → 绿；超计数或 baseline 外新键 → 红；
//   次数减少为绿（渐进修复期间门保持绿，无需逐笔同步收缩）。
// baseline 收缩只能随修复/裁定终态/GEN-01 regen 批次登记落地（须可追溯引用）；禁止无依据扩张。
// 放行注释机制：五 checker 无行内放行通路（见计划 Deferred 节），豁免只经快照收缩承载。
// 零判定对象边界：check-repo-process-rules 在干净 checkout（变更面为空）属正常形态，
//   baseline 模式下零 face = 零命中 = 平凡绿（exit 0，显式打印零 face 说明，不静默）；
//   其余四 checker 的零判定对象（仓库无代码文件等）保持原 fail 语义——那是 checkout 配置错误，
//   不属「命中减少」。
//
// 快照格式（封闭键）: { tool, generatedAt, keys: { "<file>|<rule>|<text>": count } }
// 退出码: --emit-baseline → 快照落档成功即 0（操作者显式再生成通道）；--baseline → 对账通过 0 / 红 1 / 用法 IO 错误 2。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SCHEMA_VERSION = 'ratchet-baseline-v1';

// ── 键提取（纯函数，测试直连） ────────────────────────────────────────────────

const PATH_SUFFIX_RE = /\.(java|ts|tsx|js|mjs|xml|md|json|sql|yaml|yml|properties|txt|html|css)$/;

function looksLikePath(p) {
  return p.includes('/') || PATH_SUFFIX_RE.test(p);
}

/** reason 前缀的 file:line 剥离（java-style 形态："<path>:<line> <text>"）。 */
function splitReasonFileLine(reason) {
  const m = /^([^\s:][^:]*):(\d+)\s+(.*)$/.exec(reason);
  if (m && looksLikePath(m[1])) return { file: m[1], text: m[3], line: Number(m[2]) };
  return null;
}

/**
 * 从一条 check-report-v1 FAIL check 提取 { rule, file, sel, text }。
 * rule = id 首个空白前 token；id 余段按形态拆出文件路径与选择器段：
 *   "<path>"（repo-process / test-e2e）| "<path>:<line>"（biz-structure）|
 *   "<path>:<选择器...>[ <选择器...>]"（orm-rules）| "<子规则 tag>"（java-style，路径在 reason 里）。
 */
export function failEntry(check) {
  if (!check || typeof check !== 'object' || check.verdict !== 'FAIL') {
    throw new Error('failEntry: 入参须为 verdict=FAIL 的 check 对象');
  }
  const rule = String(check.id).split(/\s+/)[0];
  const rest = String(check.id).slice(rule.length).trim();
  const reason = String(check.reason ?? '').trim();
  let file = null;
  let sel = '';
  let text = reason;

  // 1) reason 内嵌 file:line（java-style 形态优先）
  const rl = splitReasonFileLine(reason);
  if (rl) {
    file = rl.file;
    text = rl.text;
  }
  // 2) id 余段拆文件路径
  if (!file && rest) {
    const ci = rest.indexOf(':');
    const si = rest.indexOf(' ');
    let cut = rest;
    if (ci >= 0 && (si < 0 || ci < si)) cut = rest.slice(0, ci);
    else if (si >= 0) cut = rest.slice(0, si);
    if (looksLikePath(cut)) {
      file = cut;
      sel = rest.slice(cut.length);
      // 剥离 ":<line>"（biz-structure 形态；orm 形态 ":<选择器>" 保留）
      const lm = /^:(\d+)\s*(.*)$/.exec(sel);
      if (lm) sel = lm[2] ? ` ${lm[2]}` : '';
    }
  }
  if (!file) {
    // 聚合型条目：文本不参与键（reason 内嵌易漂移计数等），退化为规则级键
    return { rule, file: '(no-file)', text: '' };
  }
  return { rule, file, text: `${sel} ${text}`.trim() };
}

/** 归一化：首尾空白剥离（不含行号已在提取层保证）。 */
export function normalizeText(text) {
  return String(text).trim();
}

export function entryKey(entry) {
  return `${entry.file}|${entry.rule}|${normalizeText(entry.text)}`;
}

/** report.models[].checks[] 中 FAIL 面抽键计数（PASS/warn/NOT-APPLICABLE 不进对账）。 */
export function reportKeyCounts(report) {
  const counts = {};
  if (!report || !Array.isArray(report.models)) throw new Error('reportKeyCounts: report 形态非法（缺 models）');
  for (const model of report.models) {
    for (const check of model.checks ?? []) {
      if (check.verdict !== 'FAIL') continue;
      const key = entryKey(failEntry(check));
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

// ── 快照与对账 ───────────────────────────────────────────────────────────────

export function buildBaselineSnapshot(tool, report, now = new Date()) {
  return {
    schema: SCHEMA_VERSION,
    tool,
    generatedAt: now.toISOString(),
    keys: reportKeyCounts(report),
  };
}

export function readBaselineSnapshot(p) {
  if (!existsSync(p)) throw new Error(`baseline 快照不存在: ${p}`);
  let raw;
  try {
    raw = JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`baseline 快照 JSON 解析失败: ${p}（${e.message}）`);
  }
  if (raw?.schema !== SCHEMA_VERSION || typeof raw.tool !== 'string' || raw.keys === null || typeof raw.keys !== 'object') {
    throw new Error(`baseline 快照格式非法（须 ${SCHEMA_VERSION} 封闭键）: ${p}`);
  }
  return raw;
}

/**
 * 计数版子集对账。返回 { ok, added, over, shrunk, currentTotal, baselineTotal }：
 *   added  = baseline 外新键（红）；over = 超计数键（红）；shrunk = 次数下降键（绿，收缩候选展示）。
 */
export function reconcileKeys(baselineKeys, currentKeys) {
  const added = [];
  const over = [];
  const shrunk = [];
  for (const [key, count] of Object.entries(currentKeys)) {
    const base = baselineKeys[key];
    if (base === undefined) {
      added.push({ key, count });
    } else if (count > base) {
      over.push({ key, count, baseline: base });
    } else if (count < base) {
      shrunk.push({ key, count, baseline: base });
    }
  }
  // baseline 中键整体消失（count→0）亦属收缩候选——报告不静默
  for (const [key, base] of Object.entries(baselineKeys)) {
    if (currentKeys[key] === undefined) shrunk.push({ key, count: 0, baseline: base });
  }
  const currentTotal = Object.values(currentKeys).reduce((a, b) => a + b, 0);
  const baselineTotal = Object.values(baselineKeys).reduce((a, b) => a + b, 0);
  return { ok: added.length === 0 && over.length === 0, added, over, shrunk, currentTotal, baselineTotal };
}

// ── CLI 接线（五 checker 共用） ───────────────────────────────────────────────

export function addBaselineArgs(parseArgsFn) {
  return function parseArgsWithBaseline(argv, opts) {
    const merged = { ...opts };
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--emit-baseline') merged.emitBaseline = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      else if (a === '--baseline') merged.baseline = argv[++i];
    }
    return parseArgsFn(argv, merged);
  };
}

/**
 * 五 checker main 出口统一调用：emit 或对账模式处理，返回进程退出码。
 * opts: { tool, report, emitBaseline(bool|string|undefined), baselinePath, zeroFace? }
 * 输出三节对账报告：Baseline-外新增 / 超计数 / 收缩候选——无静默盲区。
 */
export function applyBaselineMode(opts) {
  const { tool, report, emitBaseline, baselinePath, zeroFace = false } = opts;
  if (emitBaseline) {
    const outPath = typeof emitBaseline === 'string' ? emitBaseline : null;
    const snapshot = buildBaselineSnapshot(tool, report);
    const json = JSON.stringify(snapshot, null, 2) + '\n';
    if (outPath) {
      mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      writeFileSync(path.resolve(outPath), json);
      console.log(`[ratchet] baseline 快照已写 ${outPath}（tool=${tool} keys=${Object.keys(snapshot.keys).length} totalHits=${Object.values(snapshot.keys).reduce((a, b) => a + b, 0)}）`);
    } else {
      process.stdout.write(json);
    }
    return 0;
  }
  if (zeroFace) {
    console.log(`[ratchet] 变更面为空（干净 checkout 正常形态）：零命中 ⊆ 任意 baseline，平凡绿 exit=0`);
    return 0;
  }
  let baseline;
  try {
    baseline = readBaselineSnapshot(baselinePath);
  } catch (e) {
    console.error(`[ratchet] ${e.message}`);
    return 2;
  }
  const toolMismatch = baseline.tool !== tool;
  const result = reconcileKeys(baseline.keys, reportKeyCounts(report));
  console.log(`[ratchet] tool=${tool} baseline=${baselinePath}${toolMismatch ? `（⚠ baseline.tool=${baseline.tool} 与本工具不符）` : ''}`);
  console.log(`[ratchet] 命中计数：当前 total=${result.currentTotal} / baseline total=${result.baselineTotal}（减少=绿）`);
  console.log(`[ratchet] Baseline-外新增: ${result.added.length}`);
  for (const { key, count } of result.added.slice(0, 20)) console.log(`  + (${count}) ${key}`);
  if (result.added.length > 20) console.log(`  …共 ${result.added.length} 键`);
  console.log(`[ratchet] 超计数: ${result.over.length}`);
  for (const { key, count, baseline: base } of result.over.slice(0, 20)) console.log(`  ↑ (${base}→${count}) ${key}`);
  if (result.over.length > 20) console.log(`  …共 ${result.over.length} 键`);
  console.log(`[ratchet] 收缩候选（次数下降，绿；收缩 baseline 须随修复/裁定/regen 批次登记可追溯落地）: ${result.shrunk.length}`);
  for (const { key, count, baseline: base } of result.shrunk.slice(0, 10)) console.log(`  ↓ (${base}→${count}) ${key}`);
  if (result.shrunk.length > 10) console.log(`  …共 ${result.shrunk.length} 键`);
  if (!result.ok) {
    console.error(`[ratchet] 对账红：${result.added.length} 新键 + ${result.over.length} 超计数键（棘轮语义：baseline 之上无新增才绿）`);
    return 1;
  }
  console.log(`[ratchet] 对账绿：命中集 ⊆ baseline（计数版子集语义）`);
  return 0;
}
