#!/usr/bin/env node
// customization-qa.mjs — 定制问答确定性取证助手（C4-WI11）。
//
// 权威：.agents/skills/nop-customization-qa/SKILL.md、references/report-template.md；
// 基准与 replay 语义：docs/architecture/analysis-benchmark.md。
// 只读：除 --self-test 的临时目录外不写仓库；不调用 LLM。
//
// 用法：
//   node tools/customization-qa.mjs --requirement "<text>" [--min-score <n>] [--json]
//   node tools/customization-qa.mjs --benchmark <file.json> --question Qn [--json]
//   node tools/customization-qa.mjs --benchmark <file.json> --drill [--json]
//   node tools/customization-qa.mjs --self-test [--json]
//   内部 seam：--surfaces '{"<code>":["<path>",...]}'（仅供测试，不属于公共契约）
// 退出码：0 成功；1 有未满足断言/证据缺失；2 用法/IO 错误。

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReplay } from './benchmark-verify.mjs';
import { validateBenchmark } from './benchmark-check.mjs';

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

// 证据面路径表（钉死）。--surfaces 提供时整表替换（内部 seam）。
export const SURFACE_PATHS = Object.freeze({
  K: ['analyzed/erp-customization-registry/registry.json'],
  C: [
    'analyzed/erp-config/config-keys.json',
    'analyzed/erp-config/dictionaries.json',
    'analyzed/erp-config/voucher-templates.json',
  ],
  S: [
    'analyzed/erp-assembly/beans.json',
    'analyzed/erp-assembly/xlib.json',
    'analyzed/erp-assembly/tasks.json',
    'analyzed/erp-assembly/actions.json',
    'analyzed/erp-assembly/indexes.json',
  ],
  M: ['analyzed/erp-model/indexes.json', 'analyzed/erp-model/consistency-report.json'],
  O: ['analyzed/erp-orm/indexes.json', 'analyzed/erp-orm/check-reports/state-machine-proofs.json'],
  F: ['analyzed/erp-orm/check-reports/state-machine-proofs.json'],
  X: ['analyzed/erp-model/consistency-report.json'],
});

export const SECTION_DEFS = Object.freeze([
  { title: '1. 定制面归类', todo: '这条需求落在哪个定制面？registry 推荐手段与备选是什么？' },
  { title: '2. 定制点定位', todo: '定制点的声明/装配/工件入口在哪里（config key、bean、BizModel、delta 文件）？' },
  { title: '3. 定制步骤', todo: '按推荐手段执行时先改哪层、要补哪些工件、引用哪份 guide 章节？' },
  { title: '4. 影响面', todo: '升级后该定制是否保留、哪层会被刷新、impact level 与依据是什么？' },
  { title: '5. 完备性证明引用', todo: '相关完备性证明能引用哪份报告、覆盖多少、失败多少、结论边界是什么？' },
]);

export const SECTION_TITLES = Object.freeze(SECTION_DEFS.map((s) => s.title));

export const STOPWORDS = Object.freeze(new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'is', 'are']));

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const isCjk = (ch) => CJK_RE.test(ch);

/**
 * 钉死的 tokenizer：小写 ASCII 字母数字串；CJK 连续段长度 1 保留单字，否则切相邻 bigram；
 * 英文停用词过滤，CJK bigram 不过滤。返回出现顺序（含重复）。
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const s = String(text ?? '');
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/[A-Za-z0-9]/.test(ch)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9]/.test(s[j])) j++;
      const tok = s.slice(i, j).toLowerCase();
      if (!STOPWORDS.has(tok)) tokens.push(tok);
      i = j;
    } else if (isCjk(ch)) {
      let j = i;
      while (j < s.length && isCjk(s[j])) j++;
      const run = s.slice(i, j);
      if (run.length === 1) tokens.push(run);
      else for (let k = 0; k + 1 < run.length; k++) tokens.push(run.slice(k, k + 2));
      i = j;
    } else {
      i++;
    }
  }
  return tokens;
}

/** 去重并保持首次出现顺序。 */
export function distinctTokens(text) {
  return [...new Set(tokenize(text))];
}

/** @param {string} p */
export function pathExists(p) {
  return existsSync(resolve(REPO_ROOT, p));
}

/** 声明路径中缺失的部分（去重、保持顺序）。 */
export function missingPaths(surfaces) {
  const seen = new Set();
  const out = [];
  for (const paths of Object.values(surfaces)) {
    for (const p of paths) {
      if (!seen.has(p) && !pathExists(p)) {
        seen.add(p);
        out.push(p);
      }
    }
  }
  return out;
}

function readJson(p) {
  const abs = resolve(REPO_ROOT, p);
  if (!existsSync(abs)) return { path: p, exists: false, data: null };
  try {
    return { path: p, exists: true, data: JSON.parse(readFileSync(abs, 'utf8')) };
  } catch (e) {
    const err = new Error(`无法解析 ${p}: ${e.message}`);
    err.code = 'IO';
    throw err;
  }
}

function readJsonArray(surfaces, code, pick) {
  const out = [];
  for (const p of surfaces[code] ?? []) {
    const r = readJson(p);
    if (!r.exists) continue;
    for (const item of pick(r.data) ?? []) out.push(item);
  }
  return out;
}

function compareIds(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function scoreFields(fields, tokens) {
  const hay = fields.filter((f) => typeof f === 'string').map((f) => f.toLowerCase());
  let score = 0;
  for (const t of tokens) if (hay.some((h) => h.includes(t))) score++;
  return score;
}

function rank(candidates, tokens, minScore, limit = 5) {
  const byId = new Map();
  for (const c of candidates) {
    const score = scoreFields(c.fields, tokens);
    if (score < minScore) continue;
    const prev = byId.get(c.id);
    if (!prev || score > prev.score) byId.set(c.id, { ...c, score });
  }
  return [...byId.values()]
    .sort((a, b) => b.score - a.score || compareIds(a.id, b.id))
    .slice(0, limit);
}

/**
 * --requirement 模式：K/C/S 三面各自过滤 minScore 后取前 N=5。
 * @param {string} requirement
 * @param {{surfaces?:Record<string,string[]>, minScore?:number}} [options]
 */
export function matchRequirement(requirement, { surfaces = SURFACE_PATHS, minScore = 1 } = {}) {
  const tokens = distinctTokens(requirement);
  const kCandidates = readJsonArray(surfaces, 'K', (d) => (Array.isArray(d?.entries) ? d.entries : [])).map((e) => ({
    id: e.id,
    means: e.recommendedPoint?.means ?? '',
    epistemic: e.epistemic ?? '',
    source: e.source?.file ?? 'absent',
    fields: [e.requirementCategory, e.recommendedPoint?.label, e.recommendedPoint?.detail, e.recommendedPoint?.means],
  }));
  const cCandidates = readJsonArray(surfaces, 'C', (d) => (Array.isArray(d?.keys) ? d.keys : [])).map((k) => ({
    id: k.key,
    fields: [k.key],
  }));
  const beanIds = readJsonArray(surfaces, 'S', (d) =>
    Array.isArray(d?.files) ? d.files.flatMap((f) => (Array.isArray(f?.beans) ? f.beans.map((b) => b.id) : [])) : [],
  );
  const actionEntities = readJsonArray(surfaces, 'S', (d) => (Array.isArray(d?.actions) ? d.actions : []))
    .filter((a) => typeof a?.entity === 'string' && a.entity)
    .map((a) => a.entity);
  const sCandidates = [...beanIds, ...actionEntities].map((id) => ({ id, fields: [id] }));
  const k = rank(kCandidates, tokens, minScore);
  const c = rank(cCandidates, tokens, minScore);
  const s = rank(sCandidates, tokens, minScore);
  return {
    requirement,
    tokens,
    surfaces: {
      K: k.map(({ id, means, epistemic, score, source }) => ({ id, means, epistemic, score, source })),
      C: c.map(({ id, score }) => ({ key: id, score })),
      S: s.map(({ id, score }) => ({ bean: id, score })),
    },
    missing: missingPaths(surfaces),
  };
}

/** 渲染 --requirement 文本输出（钉死格式）。 */
export function renderRequirement(result) {
  const lines = [];
  for (const k of result.surfaces.K) lines.push(`K ${k.id} means=${k.means} epistemic=${k.epistemic} score=${k.score} source=${k.source}`);
  for (const c of result.surfaces.C) lines.push(`C key=${c.key} score=${c.score}`);
  for (const s of result.surfaces.S) lines.push(`S bean=${s.bean} score=${s.score}`);
  if (!lines.length) lines.push('no-candidates');
  return lines.join('\n');
}

function evidenceForSection(question, surfaces, index) {
  const codes = Array.isArray(question.evidence) && question.evidence.length ? question.evidence : ['(none)'];
  const code = codes[index % codes.length];
  const paths = surfaces[code] ?? [];
  if (!paths.length) return [{ code, path: '(not declared)', exists: false }];
  return paths.map((path) => ({ code, path, exists: pathExists(path) }));
}

/**
 * --question 模式：复用 runReplay 执行该题 replay，产出五节报告骨架与机械事实。
 * replay 非 0 或 expect token 缺失时仍输出报告，exit=1。
 * @param {object} question
 * @param {{cwd?:string, run?:Function, surfaces?:Record<string,string[]>}} [options]
 */
export function buildQuestionReport(question, { cwd = REPO_ROOT, run = runReplay, surfaces = SURFACE_PATHS } = {}) {
  const replay = run(question.replay, { cwd });
  const stdout = typeof replay.stdout === 'string' ? replay.stdout : '';
  const stderr = typeof replay.stderr === 'string' ? replay.stderr : '';
  const expect = question.expect.map((token) => ({ token, found: stdout.includes(token) }));
  const replayExit = replay.status;
  const ok = replayExit === 0 && expect.every((e) => e.found);
  const sections = SECTION_DEFS.map((def, i) => ({
    title: def.title,
    todo: def.todo,
    evidence: evidenceForSection(question, surfaces, i),
  }));
  const missing = missingPaths(surfaces);
  const lines = [];
  lines.push(`# 定制问答报告骨架 ${question.id}`, '');
  lines.push(`> ${question.question}`, '');
  for (const s of sections) {
    lines.push(`## ${s.title}`, '');
    for (const e of s.evidence) lines.push(`Evidence (${e.code}): ${e.path} ${e.exists ? 'exists' : 'missing'}`);
    lines.push(`TODO(AI): ${s.todo}`, '');
  }
  lines.push('## Evidence', '');
  for (const e of expect) lines.push(`- ${e.token}: ${e.found ? 'found' : 'missing'}`);
  lines.push('', '## Tool output', '');
  lines.push(`exit: ${replayExit === null ? 'null (error/timeout)' : replayExit}`);
  lines.push('', '```text', stdout.replace(/\n$/, ''), '```');
  if (stderr) lines.push('', 'stderr:', '', '```text', stderr.replace(/\n$/, ''), '```');
  lines.push('', '## Epistemics', '');
  lines.push('- measured: tool output + declared index rows');
  lines.push('- heuristic: name-based candidates');
  for (const s of sections) {
    if (!s.evidence.some((e) => e.exists)) lines.push(`- measured (state: absent, reason: ${s.title} 无可用证据面)`);
  }
  return {
    id: question.id,
    question: question.question,
    ok,
    exit: ok ? 0 : 1,
    replayExit,
    expect,
    missing,
    sections,
    report: lines.join('\n') + '\n',
  };
}

/**
 * --drill：对 benchmark 全部题目跑 --question 并逐题断言。
 * @param {object} benchmark
 * @param {{cwd?:string, run?:Function, surfaces?:Record<string,string[]>}} [options]
 */
export function runDrill(benchmark, { cwd = REPO_ROOT, run = runReplay, surfaces = SURFACE_PATHS } = {}) {
  const results = benchmark.questions.map((q) => {
    const r = buildQuestionReport(q, { cwd, run, surfaces });
    const reasons = [];
    if (r.replayExit !== 0) reasons.push(`replay-exit:${r.replayExit}`);
    for (const e of r.expect) if (!e.found) reasons.push(`missing:${e.token}`);
    if (r.sections.length !== SECTION_DEFS.length) reasons.push(`sections:${r.sections.length}`);
    for (const s of r.sections) {
      if (!s.evidence.length) reasons.push(`section-no-evidence:${s.title}`);
      else if (!s.evidence.some((e) => e.exists)) reasons.push(`section-evidence-missing:${s.title}`);
    }
    if (r.missing.length) reasons.push(`surface-missing:${r.missing.join(',')}`);
    return { id: q.id, ok: reasons.length === 0, reasons };
  });
  return { ok: results.every((r) => r.ok), results };
}

/**
 * --self-test：内嵌 fixture benchmark（全命中 + 缺 token）与临时证据面，断言报告结构、
 * drill 的失败检测与退出码。临时证据面经同一 surfaces seam（等价于 --surfaces）。
 * @param {{surfaces?:Record<string,string[]>}} [options]
 */
export function selfTest({ surfaces = null } = {}) {
  const assertions = [];
  const check = (name, cond, detail = '') => assertions.push({ name, ok: Boolean(cond), detail });
  const dir = mkdtempSync(join(tmpdir(), 'customization-qa-'));
  try {
    const write = (name, data) => {
      const p = join(dir, name);
      writeFileSync(p, JSON.stringify(data));
      return p;
    };
    const registry = write('registry.json', {
      entries: [
        {
          id: 'k-neg',
          requirementCategory: '允许/禁止负库存',
          recommendedPoint: { means: 'config', label: '负库存开关', detail: '库存配置' },
          alternatives: [{ means: 'model-first' }],
          upgradeImpact: { level: 'low', basis: 'measured' },
          epistemic: 'measured',
          source: { file: 'docs/age-guides/erp-impl-guide/recipes.md' },
        },
        {
          id: 'k-po',
          requirementCategory: '采购订单多级审批',
          recommendedPoint: { means: 'processor', label: '流程扩展', detail: '审批链' },
          alternatives: [{ means: 'delta' }],
          upgradeImpact: { level: 'medium', basis: 'inferred' },
          epistemic: 'heuristic',
          source: { file: 'docs/age-guides/erp-dev-guide/processor-extension.md' },
        },
      ],
    });
    const config = write('config-keys.json', { keys: [{ key: 'erp-inv.allow-negative-stock' }, { key: 'erp-pur.approval-levels' }] });
    const beans = write('beans.json', { files: [{ file: 'x/_delta/a.beans.xml', beans: [{ id: 'biz_Demo' }] }] });
    const actions = write('actions.json', { actions: [{ entity: 'ErpPurOrder', name: 'approve' }] });
    const fixtureSurfaces = surfaces ?? { K: [registry], C: [config], S: [beans, actions] };

    check('CJK bigram tokenizer', JSON.stringify(tokenize('采购订单')) === JSON.stringify(['采购', '购订', '订单']), JSON.stringify(tokenize('采购订单')));
    check('single CJK char kept', JSON.stringify(tokenize('单')) === JSON.stringify(['单']));
    check('English stopwords filtered', !tokenize('the stock of a order').includes('the'));

    const neg = matchRequirement('negative stock', { surfaces: fixtureSurfaces });
    check('negative stock hits C key', neg.surfaces.C.some((c) => c.key === 'erp-inv.allow-negative-stock'));
    check('negative stock scores both tokens', neg.surfaces.C[0]?.score === 2);
    const cjk = matchRequirement('负库存', { surfaces: fixtureSurfaces });
    check('CJK requirement hits K', cjk.surfaces.K.length > 0);
    check('CJK requirement has no C', cjk.surfaces.C.length === 0);
    const po = matchRequirement('客户要求采购订单新增两级审批', { surfaces: fixtureSurfaces });
    check('purchase-order bigram hits K', po.surfaces.K.length > 0);
    const none = matchRequirement('zzzz', { surfaces: fixtureSurfaces });
    check('no-candidates', none.surfaces.K.length + none.surfaces.C.length + none.surfaces.S.length === 0);

    const q1 = {
      id: 'Q1',
      question: '[需求归类] fixture 全命中问题（至少十个字符）',
      evidence: ['K', 'C'],
      answerForm: 'fixture',
      replay: 'node -e "console.log(\'alpha=1\')"',
      expect: ['alpha=1'],
    };
    const q2 = { ...q1, id: 'Q2', replay: 'node -e "console.log(\'beta=1\')"', expect: ['beta=2'] };
    const r1 = buildQuestionReport(q1, { surfaces: fixtureSurfaces });
    check('report exit 0', r1.exit === 0);
    for (const title of SECTION_TITLES) check(`section ${title}`, r1.report.includes(`## ${title}`));
    check('report Evidence summary', r1.report.includes('## Evidence') && r1.report.includes('- alpha=1: found'));
    check('report Tool output', r1.report.includes('## Tool output'));
    check('report Epistemics', r1.report.includes('## Epistemics'));
    check('every section has existing evidence', r1.sections.every((s) => s.evidence.some((e) => e.exists)));
    const r2 = buildQuestionReport(q2, { surfaces: fixtureSurfaces });
    check('missing token exits 1 with report', r2.exit === 1 && r2.expect.some((e) => !e.found) && r2.report.includes('beta=2: missing'));

    const good = runDrill({ questions: [q1] }, { surfaces: fixtureSurfaces });
    check('drill pass', good.ok === true);
    const bad = runDrill({ questions: [q1, q2] }, { surfaces: fixtureSurfaces });
    check('drill detects missing token', bad.ok === false && bad.results.find((r) => r.id === 'Q2').ok === false);
    const missingSurface = runDrill({ questions: [q1] }, { surfaces: { K: [join(dir, 'nope.json')], C: [config] } });
    check('drill detects missing surface', missingSurface.ok === false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { ok: assertions.every((a) => a.ok), assertions };
}

/** 解析 --surfaces seam；提供时整表替换内置常量表。 */
export function normalizeSurfaces(raw) {
  if (raw == null) return SURFACE_PATHS;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`--surfaces 不是合法 JSON: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('--surfaces 必须是 {"<code>":["<path>", ...]}');
  const out = {};
  for (const [code, paths] of Object.entries(parsed)) {
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p)) throw new Error(`--surfaces["${code}"] 必须是非空字符串数组`);
    out[code] = paths;
  }
  return out;
}

function usage() {
  return [
    '用法: node tools/customization-qa.mjs [--requirement "<text>" [--min-score <n>]]',
    '       [--benchmark <file.json> --question Qn | --drill] [--json] [--self-test] [--surfaces <json>]',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = { requirement: null, benchmark: null, question: null, drill: false, json: false, selfTest: false, surfaces: null, minScore: 1 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      return v === undefined || v.startsWith('--') ? null : v;
    };
    switch (arg) {
      case '--requirement':
        opts.requirement = value();
        if (opts.requirement === null) return { error: '--requirement 需要一个文本值' };
        break;
      case '--benchmark':
        opts.benchmark = value();
        if (opts.benchmark === null) return { error: '--benchmark 需要一个文件路径' };
        break;
      case '--question':
        opts.question = value();
        if (opts.question === null) return { error: '--question 需要一个题 id（如 Q4）' };
        break;
      case '--min-score': {
        const v = value();
        const n = Number(v);
        if (v === null || !Number.isInteger(n) || n < 1) return { error: '--min-score 需要 >=1 的整数' };
        opts.minScore = n;
        break;
      }
      case '--surfaces':
        opts.surfaces = value();
        if (opts.surfaces === null) return { error: '--surfaces 需要一个 JSON 值' };
        break;
      case '--drill':
        opts.drill = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--self-test':
        opts.selfTest = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        return { error: `未知参数 ${arg}` };
    }
  }
  if (opts.help) return opts;
  const modes = [opts.requirement !== null, opts.benchmark !== null || opts.question !== null || opts.drill, opts.selfTest];
  if (modes.filter(Boolean).length !== 1) return { error: '必须且只能选择一种模式：--requirement、--benchmark + (--question|--drill)、--self-test' };
  if (opts.benchmark !== null && !opts.question && !opts.drill) return { error: '--benchmark 需要配合 --question 或 --drill' };
  if ((opts.question || opts.drill) && opts.benchmark === null) return { error: '--question 或 --drill 需要 --benchmark' };
  if (opts.question && opts.drill) return { error: '--question 与 --drill 不能同时使用' };
  if (opts.minScore !== 1 && opts.requirement === null) return { error: '--min-score 只用于 --requirement' };
  return opts;
}

function loadBenchmark(file) {
  let data;
  try {
    data = JSON.parse(readFileSync(resolve(REPO_ROOT, file), 'utf8'));
  } catch (e) {
    throw new Error(`无法读取 benchmark ${file}: ${e.message}`);
  }
  const errors = validateBenchmark(data);
  if (errors.length) throw new Error(`benchmark 不合法 ${file}:\n  - ${errors.join('\n  - ')}`);
  return data;
}

export function main(argv) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(`[customization-qa] ${opts.error}`);
    console.error(usage());
    return 2;
  }
  if (opts.help) {
    console.log(usage());
    return 0;
  }
  let surfaces;
  try {
    surfaces = normalizeSurfaces(opts.surfaces);
  } catch (e) {
    console.error(`[customization-qa] ${e.message}`);
    return 2;
  }
  try {
    if (opts.requirement !== null) {
      const result = matchRequirement(opts.requirement, { surfaces, minScore: opts.minScore });
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else console.log(renderRequirement(result));
      return result.missing.length ? 1 : 0;
    }
    if (opts.selfTest) {
      const result = selfTest({ surfaces: opts.surfaces === null ? null : surfaces });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.ok) {
        console.log(`self-test: OK (${result.assertions.length} assertions)`);
      } else {
        console.error('self-test: FAIL');
        for (const a of result.assertions.filter((x) => !x.ok)) console.error(`  - ${a.name}${a.detail ? `: ${a.detail}` : ''}`);
      }
      return result.ok ? 0 : 1;
    }
    const benchmark = loadBenchmark(opts.benchmark);
    if (opts.question) {
      const question = benchmark.questions.find((q) => q.id === opts.question);
      if (!question) {
        console.error(`[customization-qa] benchmark 中不存在题 ${opts.question}`);
        return 2;
      }
      const report = buildQuestionReport(question, { surfaces });
      if (opts.json) {
        console.log(JSON.stringify({ id: report.id, ok: report.ok, exit: report.exit, replayExit: report.replayExit, expect: report.expect, missing: report.missing, sections: report.sections, report: report.report }, null, 2));
      } else {
        console.log(report.report.replace(/\n$/, ''));
      }
      return report.exit;
    }
    const drill = runDrill(benchmark, { surfaces });
    if (opts.json) {
      console.log(JSON.stringify({ ok: drill.ok, passed: drill.results.filter((r) => r.ok).length, total: drill.results.length, results: drill.results }, null, 2));
    } else {
      for (const r of drill.results) console.log(r.ok ? `${r.id} ok` : `${r.id} FAIL: ${r.reasons.join('; ')}`);
      console.log(`drill: ${drill.results.filter((r) => r.ok).length}/${drill.results.length} ok`);
    }
    return drill.ok ? 0 : 1;
  } catch (e) {
    console.error(`[customization-qa] ${e.message}`);
    return 2;
  }
}

if (process.argv[1] && process.argv[1].endsWith('customization-qa.mjs')) process.exit(main(process.argv.slice(2)));
