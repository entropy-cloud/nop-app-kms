#!/usr/bin/env node
// check-repo-process-rules.mjs — 仓库卫生与流程文档增量判定（check-report-v1）。
//
// 权威：kms:docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md §「工具 5」（10 簇清单）。
// 口径（头注释明示）：本工具查「进行中的变更」是否踩流程红线——数据面 = git 工作区脏面
// （`git diff --name-only --diff-filter=AMRT HEAD`（删除不在判定面）+ `git ls-files --others --exclude-standard` 未跟踪面，
// 可选 `--ref <base>` 改为对照 base 的 diff 面）。历史审计/全量语料不在范围。
// 与 kms 既有 plan-status / check-doc-timeliness / check-doc-references / erp check-plan-gates
// 重叠的面（frontmatter schema、手写 completed、时效、引用存在性）**不做**，只做台账标注的增量。
//
// 增量模型（10 簇 → 报告模型）：
//   GEN-01   生成文件禁手改：diff 面 _gen/ 或 _ 前缀生成文件（排除 _tmp/_dump 临时区）
//   PLAN-01  计划禁 slack 词：变更计划文件 body 禁 if time permits / nice to have / maybe / as needed
//            （optional / consider 在 frontmatter 模板面合法，为防误报不查——诚实口径）
//   HYG-01   根目录卫生：未跟踪的根目录新文件须在白名单（. 开头文件豁免）
//   HYG-02   长输出落盘：.log 长输出文件只允许落 _tmp/（_tmp 唯一临时区）
//   LOG-01   日志落位：docs/ 有变更须有当日日志（主线或 -slug 后缀）；日志路径命名增量校验
//   VER-01   verify 命令对照 project-context：变更计划 fenced 块命令须出现在验证命令清单
//   DOC-01   文档落位增量：docs/ 变更文件须落在已知目录类别（含 index.md）
//   INP-01   docs/input 文件头枚举：status:/processed: 头必须存在
//   REQ-01   需求实现就绪骨架：范围/非目标/验收标准章节存在性
//   MANUAL-01 人工面规则（one-fact-one-owner 平行台账 / 章节重编号引用 / 审计冻结 /
//             保护区双代理）→ NOT-APPLICABLE，不在自动化范围
//
// 用法:
//   node tools/check-repo-process-rules.mjs --repo <path> [--ref <base>] [--json] [--report <file>] [--facts]
// 退出码: 0=无 FAIL；1=存在 FAIL 或零判定对象（零输出即失败）；2=用法/git/IO 错误（不静默跳过）。
// WI18 棘轮（模式 b）：[--emit-baseline <file>] 写快照（exit 0）；[--baseline <file>] 计数版子集对账（绿 0 / 红 1）；
//   两旗标缺省时行为不变（FAIL 即 exit 1）。语义权威 tools/lib/ratchet-baseline.mjs。
// 输出确定性：不落时间戳（当日日志文件名由运行日历日推导，属判定依据而非输出内容）。

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReport, exitCode as reportExitCode, makeCheck, renderReport } from './fsm-lib/report.mjs';
import { applyBaselineMode } from './lib/ratchet-baseline.mjs';

const PROGRAM = 'check-repo-process-rules.mjs';

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { repo: null, ref: null, json: false, report: null, facts: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') opts.repo = argv[++i];
    else if (a === '--ref') opts.ref = argv[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--facts') opts.facts = true;
    else if (a === '--report') opts.report = argv[++i];
    else if (a === '--emit-baseline') opts.emitBaseline = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else if (a === '--baseline') opts.baseline = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.repo) fail('缺少 --repo <path>', 2);
  if (!existsSync(opts.repo)) fail(`仓库路径不存在: ${opts.repo}`, 2);
  return opts;
}

// ── git 数据面 ────────────────────────────────────────────────────────────────
export function gitDiffFace(repo, ref = null) {
  const spec = ref ? [ref] : ['HEAD'];
  const run = (args) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    if (r.error) fail(`git 不可用（${r.error.message}）——不静默跳过`, 2);
    if (r.status !== 0) fail(`git ${args.join(' ')} 失败（exit ${r.status}）：${String(r.stderr).trim()}`, 2);
    return r.stdout;
  };
  const changed = run(['diff', '--name-only', '--diff-filter=AMRT', ...spec]).split('\n').map((s) => s.trim()).filter(Boolean);
  const untracked = run(['ls-files', '--others', '--exclude-standard']).split('\n').map((s) => s.trim()).filter(Boolean);
  return { changed, untracked, ref };
}

// ── 共享小工具 ────────────────────────────────────────────────────────────────
const toPosix = (p) => String(p).replace(/\\/g, '/');
const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
const inTempArea = (p) => /(^|\/)_tmp(\/|$)/.test(p) || /(^|\/)_dump(\/|$)/.test(p);
const isGenPath = (p) => {
  if (inTempArea(p)) return false;
  if (/(^|\/)_gen(\/|$)/.test(p)) return true;
  const b = basename(p);
  return b.startsWith('_');
};
const stripFrontmatter = (text) => {
  const m = /^---\n[\s\S]*?\n---\n/.exec(text);
  return m ? text.slice(m[0].length) : text;
};

const BASE_ASSUMPTIONS = [
  'diff 面口径：进行中的变更（git diff --diff-filter=AMRT HEAD——删除不判定 + 未跟踪面；--ref 时为对照 base 的 diff），历史审计不在范围',
  '规则正文以 kms 台账「工具 5」节为权威；与 plan-status/check-doc-* 重叠面不做',
];

function vacuousOr(checks, modelLabel, denomDesc) {
  if (checks.length > 0) return checks;
  return [makeCheck(`${modelLabel} 判定对象`, 'VACUOUS-BY-CONSTRUCTION', {
    reason: `变更面无 ${denomDesc}，本模型无判定对象`,
  })];
}

// 当日日志相对路径（主线 + slug 后缀变体），由运行日历日推导（本地时区）
export function todayLogRelPaths(now = new Date()) {
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { year: y, main: `docs/logs/${y}/${m}-${d}.md`, dayTag: `${m}-${d}`, slugRe: new RegExp(`^${m}-${d}(-[a-z0-9][a-z0-9-]*)?\\.md$`) };
}

// ── 各簇判定 ─────────────────────────────────────────────────────────────────
export function runGenChecks(diffPaths) {
  const assumptions = [...BASE_ASSUMPTIONS, '_gen/ 目录或 _ 前缀文件名为生成产物标记（nop 平台惯例）；_tmp/_dump 为临时区豁免'];
  const hits = diffPaths.filter(isGenPath);
  const checks = hits.map((p) => makeCheck(`GEN-01 ${p}`, 'FAIL', {
    approx: 'exact', assumptions,
    reason: '生成文件出现在进行中的变更面——禁止手改，应改模型/源后重新生成',
  }));
  return { model: 'GEN-01 gen-no-handedit', checks: vacuousOr(checks, 'GEN-01', '生成文件路径'), hits };
}

export const SLACK_WORDS = ['if time permits', 'nice to have', 'maybe', 'as needed'];

export function runPlanSlackChecks(repo, diffPaths, read) {
  const assumptions = [...BASE_ASSUMPTIONS,
    '只扫变更计划文件 frontmatter 之后的 body；optional/consider 在 frontmatter 模板面合法故不查（防误报，过近似口径偏松）'];
  const plans = diffPaths.filter((p) => /^docs\/plans\/[^/]+\.md$/.test(p));
  const checks = [];
  const hits = [];
  for (const p of plans) {
    const body = stripFrontmatter(read(p));
    for (const w of SLACK_WORDS) {
      if (body.toLowerCase().includes(w)) {
        hits.push({ path: p, word: w });
        checks.push(makeCheck(`PLAN-01 ${p} [${w}]`, 'FAIL', {
          approx: 'exact', assumptions,
          reason: `计划 body 含 slack 词 "${w}"——in-scope 条目须落到 landed/adjudicated/successor/removed-with-reason 之一`,
        }));
      }
    }
  }
  return { model: 'PLAN-01 plan-no-slack-words', checks: vacuousOr(checks, 'PLAN-01', '变更计划文件'), hits };
}

// erp 根目录白名单（豁免：. 开头文件、已跟踪文件的修改不算新增面）
export const ROOT_ALLOW = new Set([
  'AGENTS.md', 'README.md', 'LICENSE', 'pom.xml', 'mvnw', 'mvnw.cmd',
  'build.sh', 'codegen.sh', 'AGE_VERSION', 'nop-ib.config.json',
  'package.json', 'package-lock.json',
  'node_modules', '_tmp', '_dump', 'audit', 'db', 'guide', 'docs', 'nop-file-store', 'target',
]);

export function runRootHygieneChecks(diffPaths) {
  const assumptions = [...BASE_ASSUMPTIONS,
    '只查未跟踪的根目录新文件（git ls-files --others），已跟踪根文件的修改不算散落；. 开头文件与白名单豁免'];
  const stray = diffPaths.filter((p) => {
    if (p.includes('/')) return false;
    if (p.startsWith('.')) return false;
    return !ROOT_ALLOW.has(p);
  });
  const checks = stray.map((p) => makeCheck(`HYG-01 ${p}`, 'FAIL', {
    approx: 'exact', assumptions,
    reason: '根目录散落新文件——脚本/临时物应落 tools/、_tmp/ 或文档目录（根目录卫生）',
  }));
  return { model: 'HYG-01 workspace-hygiene', checks: vacuousOr(checks, 'HYG-01', '根目录未跟踪新文件'), hits: stray };
}

export function runTmpLogChecks(diffPaths) {
  const assumptions = [...BASE_ASSUMPTIONS, '长输出（.log）只允许落 _tmp/（_tmp 唯一临时区）；_dump 同属豁免临时区'];
  const hits = diffPaths.filter((p) => /\.log$/i.test(p) && !inTempArea(p));
  const checks = hits.map((p) => makeCheck(`HYG-02 ${p}`, 'FAIL', {
    approx: 'exact', assumptions,
    reason: '.log 长输出未落 _tmp/——长输出落盘规范要求临时区唯一为 _tmp/',
  }));
  return { model: 'HYG-02 tmp-log-discipline', checks: vacuousOr(checks, 'HYG-02', '.log 落盘违规'), hits };
}

export function runLogPlacementChecks(repo, diffPaths, read, now = new Date()) {
  const assumptions = [...BASE_ASSUMPTIONS,
    '日志路径约定：docs/logs/{year}/{month}-{day}.md（主线）或 {month}-{day}-{slug}.md（roadmap worktree）；00-* 与 index.md 为元文件豁免',
    '「docs/ 有变更须有当日日志」以运行日历日推导，属进行中变更口径'];
  const changedDocs = diffPaths.filter((p) => p.startsWith('docs/') && !p.startsWith('docs/logs/'));
  const checks = [];
  const hits = [];
  if (changedDocs.length > 0) {
    const t = todayLogRelPaths(now);
    const yearDir = path.join(repo, 'docs', 'logs', t.year);
    let hasToday = false;
    if (existsSync(yearDir)) {
      hasToday = readdirSync(yearDir).some((f) => t.slugRe.test(f));
    }
    if (!hasToday) {
      hits.push({ missing: t.main });
      checks.push(makeCheck('LOG-01 当日日志存在', 'FAIL', {
        approx: 'exact', assumptions,
        reason: `docs/ 有 ${changedDocs.length} 个进行中变更，但当日日志（${t.main} 或 ${t.dayTag}-<slug>.md）不存在`,
      }));
    } else {
      checks.push(makeCheck('LOG-01 当日日志存在', 'PASS', { approx: 'exact', assumptions }));
    }
  }
  // 命名增量：变更的日志文件本身须符合路径模式（元文件豁免）
  const badNamed = diffPaths.filter((p) => {
    if (!p.startsWith('docs/logs/')) return false;
    const b = basename(p);
    if (b.startsWith('00-') || b === 'index.md' || b === 'README.md') return false;
    return !/^docs\/logs\/\d{4}\/\d{2}-\d{2}(-[a-z0-9][a-z0-9-]*)?\.md$/.test(p);
  });
  for (const p of badNamed) {
    hits.push({ path: p });
    checks.push(makeCheck(`LOG-01 ${p}`, 'FAIL', {
      approx: 'exact', assumptions,
      reason: '日志路径不符合 docs/logs/{year}/{month}-{day}(-slug)?.md 约定',
    }));
  }
  return { model: 'LOG-01 log-file-placement', checks: vacuousOr(checks, 'LOG-01', 'docs 变更/日志路径对象'), hits };
}

// fenced 代码块内的命令行抽取（跳过空行与注释行；仅命令型语言块 bash/sh/shell/console 或裸 ```）
export const COMMAND_FENCE_LANGS = new Set(['bash', 'sh', 'shell', 'console', 'zsh']);
export function extractCommands(mdText) {
  const out = [];
  let inFence = false;
  let fenceLang = '';
  for (const line of mdText.split('\n')) {
    if (/^\s*```/.test(line)) {
      if (!inFence) { inFence = true; fenceLang = line.trim().slice(3).trim().split(/\s+/)[0] ?? ''; }
      else { inFence = false; fenceLang = ''; }
      continue;
    }
    if (!inFence) continue;
    if (fenceLang && !COMMAND_FENCE_LANGS.has(fenceLang)) continue;
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    out.push(t);
  }
  return out;
}

export function runVerifyCommandChecks(repo, diffPaths, read, readContext) {
  const assumptions = [...BASE_ASSUMPTIONS,
    'verify 面 = 变更计划文件命令型 fenced 代码块（bash/sh/shell/console 或裸 ```）内非注释行，逐行须为 project-context.md 验证命令清单子串；跨行续行命令不支持（over 口径，漏报侧）',
    'project-context.md 缺失时本模型 NOT-APPLICABLE（不静默判 PASS）'];
  const plans = diffPaths.filter((p) => /^docs\/plans\/[^/]+\.md$/.test(p));
  const checks = [];
  const hits = [];
  const context = readContext();
  if (!context) {
    return { model: 'VER-01 verification-command-real', checks: [makeCheck('VER-01 project-context', 'NOT-APPLICABLE', {
      reason: 'docs/context/project-context.md 缺失，verify 命令对照无法执行',
    })], hits };
  }
  for (const p of plans) {
    for (const cmd of extractCommands(read(p))) {
      if (context.includes(cmd)) continue;
      hits.push({ path: p, cmd });
      checks.push(makeCheck(`VER-01 ${p} [${cmd}]`, 'FAIL', {
        approx: 'over', assumptions,
        reason: 'verify 命令不在 project-context.md 验证命令清单——验证入口须真实可执行',
      }));
    }
  }
  return { model: 'VER-01 verification-command-real', checks: vacuousOr(checks, 'VER-01', '变更计划 verify 命令'), hits };
}

// erp 已知 docs 目录类别（台账 doc-placement-category 增量；index.md 为根路由豁免）
export const DOCS_CATEGORIES = new Set([
  'age-guides', 'analysis', 'annotations', 'architecture', 'archive', 'articles', 'audits',
  'backlog', 'bugs', 'context', 'design', 'discussions', 'errors', 'examples', 'generated',
  'input', 'lessons', 'logs', 'opencode', 'plans', 'ppts', 'process', 'references',
  'registries', 'requirements', 'retrospectives', 'roadmaps', 'skills', 'testing',
]);

export function runDocPlacementChecks(diffPaths) {
  const assumptions = [...BASE_ASSUMPTIONS,
    'docs/ 变更文件首段目录须属已知类别（台账 doc-placement 增量）；docs/index.md 与 docs/README.md 根级豁免'];
  const hits = diffPaths.filter((p) => {
    if (!p.startsWith('docs/')) return false;
    const rest = p.slice('docs/'.length);
    if (rest === 'index.md' || rest === 'README.md') return false;
    const top = rest.split('/')[0];
    return !DOCS_CATEGORIES.has(top);
  });
  const checks = hits.map((p) => makeCheck(`DOC-01 ${p}`, 'FAIL', {
    approx: 'exact', assumptions,
    reason: `docs/ 下未知目录类别（${p.split('/')[1] ?? '<root>'}）——文档落位须按类别目录（doc-organization）`,
  }));
  return { model: 'DOC-01 doc-placement-increment', checks: vacuousOr(checks, 'DOC-01', 'docs 落位违规'), hits };
}

const INPUT_META_EXEMPT = new Set(['README.md', '00-input-processing-guide.md']);

export function runInputHeaderChecks(diffPaths, read) {
  const assumptions = [...BASE_ASSUMPTIONS,
    'docs/input 头约定（00-input-processing-guide.md）：status: new|supplement|supersedes <f> 与 processed: pending|partial|done；README/00-guide 元文件豁免'];
  const inputs = diffPaths.filter((p) => /^docs\/input\/[^/]+\.md$/.test(p) && !INPUT_META_EXEMPT.has(basename(p)));
  const checks = [];
  const hits = [];
  for (const p of inputs) {
    const text = read(p);
    const missing = [];
    if (!/^status:[ \t]*\S/m.test(text)) missing.push('status:');
    if (!/^processed:[ \t]*\S/m.test(text)) missing.push('processed:');
    if (missing.length > 0) {
      hits.push({ path: p, missing });
      checks.push(makeCheck(`INP-01 ${p}`, 'FAIL', {
        approx: 'exact', assumptions,
        reason: `docs/input 文件缺头枚举：${missing.join(' ')}（人工放置时 AI 须补推断头）`,
      }));
    }
  }
  return { model: 'INP-01 input-header-convention', checks: vacuousOr(checks, 'INP-01', '变更 input 文件'), hits };
}

const REQ_SECTION_SYNONYMS = {
  scope: ['## 范围', '## Scope', '## In Scope', '范围边界'],
  nonGoals: ['## 非目标', '## Non-goal', '## Out of Scope', '非目标'],
  acceptance: ['## 验收标准', '## Acceptance', '验收标准'],
};

export function runRequirementGateChecks(diffPaths, read) {
  const assumptions = [...BASE_ASSUMPTIONS,
    '骨架章节按 00-requirement-synthesis-guide.md 输出期望：范围/非目标/验收标准（含英文别名与散文别名，同义词命中即过）；README/00-guide/features/ 子目录豁免'];
  const reqs = diffPaths.filter((p) => /^docs\/requirements\/[^/]+\.md$/.test(p)
    && !INPUT_META_EXEMPT.has(basename(p)) && basename(p) !== '00-requirement-synthesis-guide.md');
  const checks = [];
  const hits = [];
  for (const p of reqs) {
    const text = read(p);
    const missing = Object.entries(REQ_SECTION_SYNONYMS)
      .filter(([, alts]) => !alts.some((a) => text.includes(a)))
      .map(([k]) => k);
    if (missing.length > 0) {
      hits.push({ path: p, missing });
      checks.push(makeCheck(`REQ-01 ${p}`, 'FAIL', {
        approx: 'exact', assumptions,
        reason: `需求文件缺实现就绪骨架章节：${missing.join(', ')}（scope/nonGoals/acceptance）`,
      }));
    }
  }
  return { model: 'REQ-01 requirement-impl-ready-gate', checks: vacuousOr(checks, 'REQ-01', '变更需求文件'), hits };
}

export function runManualFaceModel() {
  const checks = [
    ['one-fact-one-owner', '平行状态台账检测依赖语义裁定（哪个 owner 持有事实），自动化面不足'],
    ['cross-ref-section-renumber', '章节重编号后的交叉引用修复需语义理解，非正则可判'],
    ['audit-frozen-report', '审计报告冻结为流程纪律，无静态数据面'],
    ['protected-area-dual-agent', '保护区双代理批准为流程行为，仓库内无判定数据面'],
  ].map(([rule, why]) => makeCheck(`MANUAL-01 ${rule}`, 'NOT-APPLICABLE', {
    reason: `人工面规则（台账工具 5 第 10 行）：${why}`,
  }));
  return { model: 'MANUAL-01 manual-face-rules', checks };
}

// ── 装配 ─────────────────────────────────────────────────────────────────────
export function runRepoProcessChecks(repo, face, { now = new Date(), readContext = null } = {}) {
  const readRepo = (rel) => {
    const p = path.join(repo, rel);
    if (!existsSync(p)) throw new Error(`变更面文件缺失: ${rel}`);
    return readFileSync(p, 'utf8');
  };
  const ctxReader = readContext ?? (() => {
    const p = path.join(repo, 'docs', 'context', 'project-context.md');
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  });
  const all = [...face.changed, ...face.untracked];
  const models = [
    runGenChecks(all),
    runPlanSlackChecks(repo, all, readRepo),
    runRootHygieneChecks(all),
    runTmpLogChecks(all),
    runLogPlacementChecks(repo, all, readRepo, now),
    runVerifyCommandChecks(repo, all, readRepo, ctxReader),
    runDocPlacementChecks(all),
    runInputHeaderChecks(all, readRepo),
    runRequirementGateChecks(all, readRepo),
    runManualFaceModel(),
  ];
  return { report: buildReport({ domain: 'repo-process-rules', models }) };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const face = gitDiffFace(opts.repo, opts.ref);
  if (opts.facts) console.log(`facts: changed=${face.changed.length} untracked=${face.untracked.length} ref=${face.ref ?? 'HEAD'}`);
  const total = face.changed.length + face.untracked.length;
  if (total === 0) {
    if (opts.baseline || opts.emitBaseline) {
      // 干净 checkout（CI 形态）属正常零面：零命中 ⊆ 任意 baseline，平凡绿——不属命中减少的静默盲区，
      // 显式打印后退出（见 tools/lib/ratchet-baseline.mjs 头注释零判定对象边界）。
      console.log('changed=0 untracked=0 ref=' + (opts.ref ?? 'HEAD') + '（零变更面）');
      process.exit(applyBaselineMode({ tool: PROGRAM, report: { models: [] }, emitBaseline: opts.emitBaseline, baselinePath: opts.baseline, zeroFace: !opts.emitBaseline }));
    }
    fail('零判定对象：变更面为空（工作区无未提交变更' + (opts.ref ? `，--ref ${opts.ref} 对照面也为空` : '') + '）——零输出即失败', 1);
  }
  const { report } = runRepoProcessChecks(opts.repo, face);
  const code = reportExitCode(report);
  console.log(`changed=${face.changed.length} untracked=${face.untracked.length} ref=${face.ref ?? 'HEAD'} fail=${report.summary.fail}`);
  if (opts.report) {
    mkdirSync(path.dirname(path.resolve(opts.report)), { recursive: true });
    writeFileSync(path.resolve(opts.report), JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else console.log(renderReport(report));
  if (opts.emitBaseline || opts.baseline) {
    process.exit(applyBaselineMode({ tool: PROGRAM, report, emitBaseline: opts.emitBaseline, baselinePath: opts.baseline }));
  }
  process.exit(code);
}

function invokedDirectly() {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    main();
  } catch (e) {
    fail(e?.message ?? String(e), 2);
  }
}
