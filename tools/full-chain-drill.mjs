#!/usr/bin/env node
// full-chain-drill.mjs — M5-WI14 全链路演练：check-report → KMS 摄取 → 查询 → 裁决 → 四类混合报告。
//
// 权威：docs/design/knowledge-surface-epistemics.md §4（报告信封）与 §5（消费规则：只阻塞
// proved ∧ exact 的 FAIL）；计划
// docs/plans/knowledge-surface/2026-12-21-2215-wi14-full-chain-drill-plan.md。
//
// 四段都真实执行，不模拟返回值：
//   1. check-report：调用方给出的 knowledge-report-v1（CLI 缺省用 DRILL_MODEL_DATA 经
//      verifyModel → toKnowledgeReport 构造；真实链路用 `fsm-check.mjs --report` 的产物）。
//   2. KMS：knowledgeEntryInput 投影 + openKnowledgeStore().put（记录 minted / deduped）。
//   3. 查询：derivedKnowledgeFor(store, {})，按 epistemic 分组取真实 ko id（确定性选择，
//      不调用任何 LLM，也不把它伪装成模型推理）。
//   4. 裁决：recordDecision 只消费第 3 步查到的 ko id，随后从 store 读回 decision body。
// 混合报告：checks / facts 取自 check-report，signals 取自 committed fixture 的 heuristic
// 条目，judgments 由第 4 步的裁决派生（question / verdict / actor / rationale / inputs /
// observedAt），四通道都非空并经 buildKnowledgeReport 校验。
//
// 确定性：observedAt 是固定输入常量（不取时钟），它进入 decision 身份与 judgment；
// 同一输入双跑产物字节一致。
//
// 用法: node tools/full-chain-drill.mjs --out <dir> [--fsm <report.json>]
//         [--fixture <report.json>] [--observed-at <iso>] [--repo-root <dir>] [--help]
// 退出码: 0 成功；2 用法/IO；1 演练内部错误。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toKnowledgeReport, verifyModel } from './fsm-check.mjs';
import {
  buildKnowledgeReport,
  compareUtf8,
  gateDecision,
  makeFact,
  makeJudgment,
  serializeReport,
  validateKnowledgeReport,
} from './knowledge-report.mjs';
import { openKnowledgeStore } from './knowledge-query/src/knowledge-store.ts';
import { knowledgeEntryInput } from './knowledge-query/src/knowledge-report.ts';
import { derivedKnowledgeFor } from './knowledge-query/src/derived-knowledge.ts';
import { parseDecisionBody, recordDecision } from './knowledge-query/src/decision-records.ts';

const USAGE = `用法: node tools/full-chain-drill.mjs --out <dir> [options]

在 <dir> 里真实执行 check-report → KMS 摄取 → 查询 → 裁决，写出四类混合报告与演练摘要。

  --out <dir>          必填；输出目录（mixed-report.json、drill-summary.json 与临时知识库）
  --fsm <report.json>  knowledge-report-v1 输入；缺省用 DRILL_MODEL_DATA 经
                       verifyModel → toKnowledgeReport 构造
  --fixture <report.json>  signals 来源；缺省为 committed fixture
                       tools/knowledge-query/tests/fixtures/derived-knowledge-report.json
  --observed-at <iso>  固定时间常量（进入 decision 身份与 judgment；不取时钟）
  --repo-root <dir>    解析默认 fixture 与相对 --out/--fsm/--fixture 的仓库根
  --help               打印本用法`;

/** 四通道声明顺序（§4.1）。 */
const REPORT_CHANNELS = ['checks', 'facts', 'signals', 'judgments'];

/** 封闭四类的固定输出顺序（§2）。 */
const EPISTEMIC_ORDER = ['proved', 'measured', 'heuristic', 'judged'];

/** 演练模型名：计划中的 `<drill-default>` 即此具名常量。 */
export const DRILL_MODEL_NAME = 'drill-default';

/**
 * 演练模型数据：恰好产生一条 proved exact FAIL（P1 可达性）。
 * C 是终态且无出边，不触发 P2/P3/P4；无守卫故 P5 不适用。
 */
export const DRILL_MODEL_DATA = {
  stateValueType: 'string',
  initial: 'A',
  state: {
    A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
    B: { final: true, transition: {} },
    C: { final: true, transition: {} },
  },
  var: {},
};

/** 固定输入时间常量：不取时钟，保证 decision 身份与 judgment 字节可复现。 */
export const DEFAULT_OBSERVED_AT = '2026-12-21T14:00:00Z';

/** committed fixture：四通道各一条（含 heuristic signal 与 judged judgment）。 */
export const DEFAULT_FIXTURE_PATH = path.join(
  'tools',
  'knowledge-query',
  'tests',
  'fixtures',
  'derived-knowledge-report.json',
);

/** 混合报告 domain：它组合三种产物，不冒充 fsm-check 的 domain。 */
const MIXED_REPORT_DOMAIN = 'full-chain-drill';

const DECISION_QUESTION =
  'Do the proved checks and measured facts from the full chain justify accepting the mixed report?';
const DECISION_VERDICT = 'accept';
const DECISION_ACTOR = 'ai:full-chain-drill';
const DECISION_RATIONALE =
  'proved checks and measured facts were queried from the ingested check report; '
  + 'only an exact proved FAIL may block (knowledge-surface-epistemics §5)';

/** 仓库根由模块位置决定：tools/full-chain-drill.mjs → '..' 即仓库根，与 cwd 无关。 */
export function repoRootFromModule() {
  return fileURLToPath(new URL('..', import.meta.url));
}

/**
 * 构造 CLI 缺省的 check-report：与 fsm-check 的 --report 投影同一路径
 * （verifyModel 的原始判定 → toKnowledgeReport），不是 verifyModel + buildKnowledgeReport。
 */
export function buildDrillFsmReport(modelData = DRILL_MODEL_DATA, modelName = DRILL_MODEL_NAME) {
  const { checks, warns, stats, findings } = verifyModel(modelData, modelName);
  return toKnowledgeReport({
    domain: 'fsm-check',
    models: [{ model: modelName, checks, warns, stats, findings }],
  });
}

/** 报告输入：对象直接校验；字符串按文件读取并校验。 */
function loadReport(input, label) {
  if (typeof input !== 'string') {
    validateKnowledgeReport(input);
    return input;
  }
  let text;
  try {
    text = readFileSync(input, 'utf8');
  } catch (e) {
    throw new Error(`${label} 不可读: ${input}（${e.code ?? e.message}）`);
  }
  let report;
  try {
    report = JSON.parse(text);
  } catch (e) {
    throw new Error(`${label} JSON 非法: ${input}: ${e.message}`);
  }
  validateKnowledgeReport(report);
  return report;
}

/** 逐条投影并写入 store；返回真实计数（不是模拟返回值）。 */
function ingestReport(store, report, capturedAt) {
  const totals = { accepted: 0, minted: 0, deduped: 0 };
  for (const channel of REPORT_CHANNELS) {
    for (const entry of report[channel]) {
      const { created } = store.put(
        knowledgeEntryInput(entry, channel, { capturedAt, domain: report.domain }),
      );
      totals.accepted++;
      if (created) totals.minted++;
      else totals.deduped++;
    }
  }
  return totals;
}

/** 按封闭类别顺序分组查询到的 ko id（JSON 键序稳定）。 */
function groupObjectIds(items) {
  const groups = {};
  for (const cls of EPISTEMIC_ORDER) {
    const ids = items
      .filter((item) => item.epistemic === cls)
      .map((item) => item.objectId)
      .sort(compareUtf8);
    if (ids.length) groups[cls] = ids;
  }
  return groups;
}

/** 固定类别顺序的计数对象（不依赖 Map 插入序）。 */
function orderedCounts(counts) {
  const out = {};
  for (const cls of EPISTEMIC_ORDER) if (counts[cls] !== undefined) out[cls] = counts[cls];
  return out;
}

function checkKey(entry) {
  return `${entry.subject}\u0000${entry.id}`;
}

function displayKey(entry) {
  return `${entry.subject}#${entry.id}`;
}

function gateAssert(condition, message) {
  if (!condition) throw new Error(`verifyGate: ${message}`);
}

/**
 * 机械验证「只有 proved 阻塞」。
 *
 * 前置断言：mixedReport 的 checks 中恰好一条 proved exact FAIL（不允许在没有 FAIL 的
 * 报告上演示）。四种情形：
 *   - provedFail：原报告 → blocked，blocking 只含该 FAIL。
 *   - nonExactFail：该 FAIL 的 approx 改为 over（仍 proved）→ accepted，条目仍在 advisory。
 *   - measuredOnly：把该 FAIL 从 checks 移到 facts（measured，带原 verdict）→ accepted，
 *     该条目不进入 blocking/advisory（只在 facts 面）。
 *   - clean：删除该 FAIL → accepted。
 * 另断言空 checks 的报告不 accepted（零输出失败）。
 *
 * 返回 { provedFail, nonExactFail, measuredOnly, clean, results }；每项携带对应的
 * gateDecision 结果，供调用方逐项断言而不是只看布尔。
 */
export function verifyGate(mixedReport) {
  validateKnowledgeReport(mixedReport);
  const exactFails = mixedReport.checks.filter(
    (c) => c.verdict === 'FAIL' && c.approx === 'exact' && c.epistemic === 'proved',
  );
  if (exactFails.length !== 1) {
    throw new Error(
      `verifyGate: 需要恰好一条 proved exact FAIL（得到 ${exactFails.length}），不允许在没有 FAIL 的报告上演示`,
    );
  }
  const target = exactFails[0];
  const targetKey = checkKey(target);

  // 1. provedFail：唯一阻塞面就是这条 proved exact FAIL。
  const provedGate = gateDecision(mixedReport);
  gateAssert(provedGate.accepted === false, `proved exact FAIL 必须 blocked（${displayKey(target)}）`);
  gateAssert(
    provedGate.blocking.length === 1 && checkKey(provedGate.blocking[0]) === targetKey,
    `blocking 必须只含 ${displayKey(target)}（得到 ${
      provedGate.blocking.map(displayKey).join(', ') || '空'
    }）`,
  );

  // 2. nonExactFail：仍 proved 但 approx=over → 不阻塞，仍在 advisory。
  const overReport = structuredClone(mixedReport);
  overReport.checks.find((c) => checkKey(c) === targetKey).approx = 'over';
  validateKnowledgeReport(overReport);
  const overGate = gateDecision(overReport);
  gateAssert(overGate.accepted === true, 'over 近似的 proved FAIL 必须 accepted');
  gateAssert(overGate.blocking.length === 0, 'over 近似不得阻塞');
  gateAssert(
    overGate.advisory.some((c) => checkKey(c) === targetKey),
    'over 近似条目必须仍在 advisory',
  );

  // 3. measuredOnly：同一 FAIL 移入 facts（measured）→ 不阻塞，只留在 facts 面。
  const measuredCheck = mixedReport.checks.find((c) => checkKey(c) === targetKey);
  const measuredFact = makeFact({
    kind: 'drill-measured-fail',
    subject: measuredCheck.subject,
    value: { checkId: measuredCheck.id, verdict: measuredCheck.verdict, approx: measuredCheck.approx },
    provenance: 'full-chain-drill:verifyGate',
    derivedFrom: [],
    state: 'present',
  });
  const measuredReport = buildKnowledgeReport({
    domain: mixedReport.domain,
    checks: mixedReport.checks.filter((c) => checkKey(c) !== targetKey),
    facts: [...mixedReport.facts, measuredFact],
    signals: mixedReport.signals,
    judgments: mixedReport.judgments,
  });
  const measuredGate = gateDecision(measuredReport);
  gateAssert(measuredGate.accepted === true, 'measured 的 FAIL 面必须 accepted');
  gateAssert(measuredGate.blocking.length === 0, 'measured 条目不进入 blocking');
  gateAssert(
    !measuredGate.advisory.some((c) => checkKey(c) === targetKey),
    'measured 条目不得出现在 checks advisory',
  );
  gateAssert(
    measuredReport.facts.some((f) => f.id === measuredFact.id),
    'measured FAIL 必须落在 facts 通道',
  );

  // 4. clean：删除该 FAIL → accepted。
  const cleanReport = buildKnowledgeReport({
    domain: mixedReport.domain,
    checks: mixedReport.checks.filter((c) => checkKey(c) !== targetKey),
    facts: mixedReport.facts,
    signals: mixedReport.signals,
    judgments: mixedReport.judgments,
  });
  const cleanGate = gateDecision(cleanReport);
  gateAssert(cleanGate.accepted === true, '无 FAIL 的报告必须 accepted');
  gateAssert(cleanGate.blocking.length === 0, '无 FAIL 的报告 blocking 必须为空');

  // 5. 零输出失败：空 checks 不算通过。
  const emptyReport = buildKnowledgeReport({
    domain: mixedReport.domain,
    checks: [],
    facts: mixedReport.facts,
    signals: mixedReport.signals,
    judgments: mixedReport.judgments,
  });
  const emptyGate = gateDecision(emptyReport);
  gateAssert(emptyGate.accepted === false, '空 checks 必须不 accepted（零输出失败）');
  gateAssert(emptyGate.reasons.includes('zero-checks'), '空 checks 必须带 zero-checks reason');

  return {
    provedFail: { gate: provedGate, blockingIds: provedGate.blocking.map((c) => c.id) },
    nonExactFail: { gate: overGate, advisoryIds: overGate.advisory.map((c) => c.id) },
    measuredOnly: { gate: measuredGate, measuredFact },
    clean: { gate: cleanGate },
    results: { emptyChecks: { gate: emptyGate } },
  };
}

/** 摘要里的 gate 投影：只留可读的判定与条目键，不重复整份报告。 */
function compactGate(gateCase) {
  return {
    accepted: gateCase.gate.accepted,
    blocking: gateCase.gate.blocking.map(displayKey),
    advisory: gateCase.gate.advisory.map(displayKey),
    reasons: gateCase.gate.reasons,
  };
}

/**
 * 执行一次完整演练：四段真实执行 + 四类混合报告 + 门禁验证。
 *
 * @param {object} options
 * @param {string} options.outDir 输出目录（必需）
 * @param {string} [options.repoRoot] 仓库根（解析默认 fixture）
 * @param {string} [options.dbPath] 知识库路径（缺省 <outDir>/knowledge-objects.sqlite）
 * @param {object|string} [options.fsmReport] v1 报告对象或路径（缺省 DRILL_MODEL_DATA 构造）
 * @param {object|string} [options.fixture] v1 报告对象或路径（缺省 committed fixture）
 * @param {string} [options.observedAt] 固定时间常量（缺省 DEFAULT_OBSERVED_AT）
 * @returns {{mixedReport: object, summary: object}}
 */
export function runDrill(options = {}) {
  const {
    outDir,
    repoRoot = repoRootFromModule(),
    dbPath,
    fsmReport,
    fixture,
    observedAt = DEFAULT_OBSERVED_AT,
  } = options;
  if (typeof outDir !== 'string' || !outDir) throw new Error('runDrill: outDir 必填');
  const out = path.resolve(outDir);
  mkdirSync(out, { recursive: true });

  const fsmSource = fsmReport ?? buildDrillFsmReport();
  const fsm = loadReport(fsmSource, 'fsmReport');
  const fixtureReport = loadReport(fixture ?? path.join(repoRoot, DEFAULT_FIXTURE_PATH), 'fixture');
  if (fixtureReport.signals.length === 0) {
    throw new Error('runDrill: fixture 没有 heuristic signal 条目，无法组装四类混合报告');
  }

  const db = dbPath ? path.resolve(dbPath) : path.join(out, 'knowledge-objects.sqlite');
  const store = openKnowledgeStore(db, path.join(path.dirname(db), 'blobs'));
  try {
    // 2. KMS 摄取（真实写入临时库）。
    const ingest = ingestReport(store, fsm, observedAt);

    // 3. 查询（确定性选择，不是模型调用）。
    const query = derivedKnowledgeFor(store, {});
    const objectIds = groupObjectIds(query.items);
    const consumed = [...(objectIds.proved ?? []), ...(objectIds.measured ?? [])].sort(compareUtf8);
    if (consumed.length === 0) {
      throw new Error('runDrill: 查询没有返回任何 proved/measured ko id，裁决无输入');
    }

    // 4. 裁决：只消费真实查到的 ko id，再从 store 读回 body。
    const recorded = recordDecision(store, {
      question: DECISION_QUESTION,
      verdict: DECISION_VERDICT,
      actor: DECISION_ACTOR,
      rationale: DECISION_RATIONALE,
      observedAt,
      consumed,
    });
    const decisionObject = store.get(recorded.object.id);
    if (!decisionObject) throw new Error(`runDrill: 裁决写入后读不回 ${recorded.object.id}`);
    const fields = parseDecisionBody(decisionObject.body).fields;

    // 5. 混合报告：judgment 从 decision body 派生，不另造。
    const judgment = makeJudgment({
      question: String(fields.question),
      verdict: String(fields.verdict),
      actor: String(fields.actor),
      rationale: String(fields.rationale),
      inputs: consumed,
      observedAt: String(fields.observedAt),
    });
    const mixedReport = buildKnowledgeReport({
      domain: MIXED_REPORT_DOMAIN,
      checks: fsm.checks,
      facts: fsm.facts,
      signals: fixtureReport.signals,
      judgments: [judgment],
    });

    // 6. 门禁机械验证 + 摘要 + 产物。
    const gate = verifyGate(mixedReport);
    const summary = {
      steps: {
        fsm: {
          landed: true,
          // 输入来源：调用方给出（文件或对象）还是 DRILL_MODEL_DATA 缺省构造。
          source: fsmReport === undefined ? 'default' : 'provided',
          checks: fsm.checks.length,
          facts: fsm.facts.length,
        },
        ingest: { landed: true, ...ingest },
        query: {
          landed: true,
          total: query.total,
          byEpistemic: orderedCounts(query.counts.byEpistemic),
        },
        decision: { landed: true, created: recorded.created, decisionId: recorded.object.id },
      },
      channels: {
        checks: mixedReport.checks.length,
        facts: mixedReport.facts.length,
        signals: mixedReport.signals.length,
        judgments: mixedReport.judgments.length,
      },
      objectIds,
      decisionId: recorded.object.id,
      gate: {
        provedFail: compactGate(gate.provedFail),
        nonExactFail: compactGate(gate.nonExactFail),
        measuredOnly: {
          ...compactGate(gate.measuredOnly),
          measuredFactId: gate.measuredOnly.measuredFact.id,
        },
        clean: compactGate(gate.clean),
        emptyChecks: compactGate(gate.results.emptyChecks),
      },
    };
    writeFileSync(path.join(out, 'mixed-report.json'), serializeReport(mixedReport), 'utf8');
    writeFileSync(
      path.join(out, 'drill-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf8',
    );
    return { mixedReport, summary };
  } finally {
    store.close();
  }
}

// ---------------- CLI ----------------

const VALUE_OPTIONS = new Set(['--out', '--fsm', '--fixture', '--observed-at', '--repo-root']);
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** 用法/IO 错误：CLI 以 exit 2 收口（演练内部错误才是 1）。 */
class UsageError extends Error {}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (!VALUE_OPTIONS.has(arg)) throw new UsageError(`未知参数 "${arg}"`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} 需要一个值`);
    opts[arg.slice(2)] = value;
  }
  return opts;
}

function readReportFile(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    throw new UsageError(`${label} 不可读: ${file}（${e.code ?? e.message}）`);
  }
  let report;
  try {
    report = JSON.parse(text);
  } catch (e) {
    throw new UsageError(`${label} JSON 非法: ${file}: ${e.message}`);
  }
  try {
    validateKnowledgeReport(report);
  } catch (e) {
    throw new UsageError(`${label} 不是 knowledge-report-v1: ${e.message}`);
  }
  return report;
}

function runCli(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (!opts.out) throw new UsageError('--out 必填');
  const repoRoot = opts['repo-root']
    ? path.resolve(opts['repo-root'])
    : repoRootFromModule();
  const observedAt = opts['observed-at'] ?? DEFAULT_OBSERVED_AT;
  if (!ISO_INSTANT.test(observedAt) || Number.isNaN(Date.parse(observedAt))) {
    throw new UsageError(`--observed-at 不是 ISO 8601 时间: ${observedAt}`);
  }
  const { summary } = runDrill({
    outDir: path.resolve(repoRoot, opts.out),
    repoRoot,
    fsmReport: opts.fsm ? readReportFile(path.resolve(repoRoot, opts.fsm), '--fsm') : undefined,
    fixture: opts.fixture
      ? readReportFile(path.resolve(repoRoot, opts.fixture), '--fixture')
      : undefined,
    observedAt,
  });
  console.log(JSON.stringify(summary, null, 2));
  return 0;
}

function main(argv) {
  try {
    return runCli(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`[full-chain-drill] ${e.message}\n${USAGE}`);
      return 2;
    }
    console.error(`[full-chain-drill] ${e.message}`);
    return 1;
  }
}

// 主入口判定：argv[1] 经 realpath 后比较，符号链接/相对路径调用行为一致。
const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  process.exitCode = main(process.argv.slice(2));
}
