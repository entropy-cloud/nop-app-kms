#!/usr/bin/env node
// arch-attribution.mjs — 对 check-report-v1（check:arch）的每条 FAIL 产出 arch-attribution-v1 归因台账。
// 分类是机械预分类（erp 豁免登记 committed-content @pin + 代码图事实），不是洗绿：
// erp-defect-awaiting-fix 计入已归因但必须回指 convergence-roadmap WI10，上游代码修复不在本工具。
// 无时间戳；runId = aa- + sha256(canonicalJson(payload))[0:16]；--out 拒绝 analyzed/。

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ATTRIBUTION_SCHEMA = 'arch-attribution-v1';
export const ATTRIBUTION_KEYS = Object.freeze(['schema', 'runId', 'erpCommit', 'sourceHead', 'total', 'attributed', 'unexplained', 'byCategory', 'entries']);
export const ENTRY_KEYS = Object.freeze(['check', 'subject', 'category', 'evidence', 'ownerPointer', 'epistemic']);
export const CATEGORIES = Object.freeze(['declared-exemption', 'exemption-registry-candidate', 'erp-defect-awaiting-fix', 'tool-scope-boundary']);
export const EPISTEMICS = Object.freeze(['measured']);
export const DEFAULT_ERP = '/Volumes/data2/app/nop-app-erp';
export const DEFAULT_ERP_COMMIT = 'c889aab2f';
const REGISTRY_PATH = 'docs/architecture/processor-per-mutation-exemption-registry.md';
const OWNER_REGISTRY = `erp:${REGISTRY_PATH}@${DEFAULT_ERP_COMMIT}`;
const OWNER_CONVERGENCE = 'docs/roadmaps/erp-analysis-convergence-roadmap.md#wi10';
const OWNER_SCOPE = 'docs/architecture/knowledge-query.md#analysis-denominator-registry';
const ENGINE_SUFFIX = /(Engine|Dispatcher|Calculator|Poster|Generator|Registry|Provider|Settler|Gateway)$/;

export class ArchAttributionError extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = 'ArchAttributionError';
    this.exit = exit;
  }
}

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export function isProtectedOut(p) {
  const abs = path.resolve(p);
  return abs === path.parse(abs).root || abs.split(path.sep).includes('analyzed');
}

function git(erpRoot, args) {
  try {
    return execFileSync('git', args, { cwd: erpRoot, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch (e) {
    throw new ArchAttributionError(`git ${args.join(' ')} failed in ${erpRoot}: ${e.message}`);
  }
}

/** symbols.ndjson → qualifiedName 与末两段短名 → {file,line} 的确定性索引（重载取 (file,line) 最小者）。 */
export function loadSymbolIndex(dataDir) {
  const file = path.join(dataDir, 'symbols.ndjson');
  if (!existsSync(file)) throw new ArchAttributionError(`codegraph data plane missing: ${file}`);
  const byQualified = new Map();
  const byShort = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    const rec = { file: r.filePath, line: r.line };
    const prevQ = byQualified.get(r.qualifiedName);
    if (!prevQ || `${rec.file}:${rec.line}` < `${prevQ.file}:${prevQ.line}`) byQualified.set(r.qualifiedName, rec);
    const parts = r.qualifiedName.split('.');
    const short = parts.length >= 2 ? `${parts.at(-2)}.${parts.at(-1)}` : r.qualifiedName;
    const arr = byShort.get(short) ?? [];
    arr.push(rec);
    byShort.set(short, arr);
  }
  for (const [k, arr] of byShort) {
    arr.sort((a, b) => `${a.file}:${a.line}`.localeCompare(`${b.file}:${b.line}`));
    byShort.set(k, arr[0]);
  }
  return { byQualified, byShort };
}

/** 豁免登记 committed-content → 已登记 `Class.method` 短名集合（§A/§B/§C/§Engine 全文机械抽取）。 */
export function loadDeclaredExemptions(erpRoot, erpCommit) {
  const text = git(erpRoot, ['show', `${erpCommit}:${REGISTRY_PATH}`]);
  const declared = new Set();
  for (const m of text.matchAll(/([A-Za-z0-9_]+(?:BizModel|Processor))\.([a-zA-Z0-9_]+)/g)) {
    declared.add(`${m[1]}.${m[2]}`);
  }
  if (declared.size === 0) throw new ArchAttributionError(`exemption registry at ${erpCommit}:${REGISTRY_PATH} yielded zero declared methods`);
  return declared;
}

const domainOf = (fqcn) => {
  const parts = fqcn.split('.');
  return parts[0] === 'app' && parts[1] === 'erp' ? parts[2] : null;
};

const shortName = (fqcnMethod) => {
  const parts = fqcnMethod.split('.');
  return `${parts.at(-2)}.${parts.at(-1)}`;
};

/** 机械预分类；declared 集来自 pinned 豁免登记。 */
export function classifySubject({ subject, callees, declared }) {
  const cls = subject.split('.').at(-2);
  const method = subject.split('.').at(-1);
  if (declared.has(`${cls}.${method}`)) return 'declared-exemption';
  const subjDomain = domainOf(subject);
  for (const c of callees) {
    const calleeClass = c.split('.').at(-2);
    if (ENGINE_SUFFIX.test(calleeClass ?? '')) return 'erp-defect-awaiting-fix';
    const d = domainOf(c);
    if (d && subjDomain && d !== subjDomain) return 'erp-defect-awaiting-fix';
  }
  return 'exemption-registry-candidate';
}

/** 解析一条 FAIL 为 {check, subject, callees[]}；PROC-03 逐符号展开（每 caller→callee 一条）。 */
export function parseFail(fail) {
  const check = fail.id.split(' ')[0];
  const [lhs, rhs] = fail.reason.split('→');
  const subject = lhs.trim();
  const callees = (rhs ?? '').split(check === 'PROC-03' ? '|' : ',').map((s) => s.trim()).filter(Boolean);
  return { check, subject, callees };
}

export function buildAttribution({ report, symbolIndex, declared }) {
  if (report.schema !== 'check-report-v1') throw new ArchAttributionError(`report schema must be check-report-v1, got ${report.schema}`);
  const fails = report.models.flatMap((m) => m.checks.filter((c) => c.verdict === 'FAIL'));
  const lookup = (name) => symbolIndex.byQualified.get(name) ?? symbolIndex.byShort.get(shortName(name)) ?? { file: null, line: null };
  const resolved = (rec) => rec.file !== null && rec.line !== null;
  const entries = [];
  const covered = new Set();
  for (const fail of fails) {
    const { check, subject, callees } = parseFail(fail);
    let evidenceResolved = true;
    const pushEntry = (subj, calleeList, category) => {
      const evidence = [ { symbol: subj, ...lookup(subj) }, ...calleeList.map((c) => ({ symbol: c, ...lookup(c) })) ];
      if (evidence.some((ev) => !resolved(ev))) evidenceResolved = false;
      entries.push({
        check,
        subject: subj,
        category,
        evidence,
        ownerPointer: category === 'erp-defect-awaiting-fix' ? OWNER_CONVERGENCE : category === 'tool-scope-boundary' ? OWNER_SCOPE : OWNER_REGISTRY,
        epistemic: 'measured',
      });
    };
    if (check === 'PROC-03') {
      // 逐符号展开：每条 caller→callee 引用单独归因，subject=caller mutation。
      for (const part of fail.reason.split('|')) {
        const [caller, callee] = part.split('→').map((s) => s.trim());
        pushEntry(caller, [callee], classifySubject({ subject: caller, callees: [callee], declared }));
      }
    } else {
      pushEntry(subject, callees, classifySubject({ subject, callees, declared }));
    }
    // 门禁覆盖要求 measured 证据完整（subject + 全部命中符号均有 file:line）；
    // 代码图缺符号的 FAIL 保持 unexplained，绝不以 null 证据洗绿。
    if (evidenceResolved) covered.add(fail.id);
  }
  entries.sort((a, b) => `${a.check}|${a.subject}|${JSON.stringify(a.evidence)}`.localeCompare(`${b.check}|${b.subject}|${JSON.stringify(b.evidence)}`));
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, entries.filter((e) => e.category === c).length]));
  const total = fails.length;
  const attributed = covered.size;
  const unexplained = total - attributed;
  return { entries, byCategory, total, attributed, unexplained, covered };
}

export function finalizeLedger({ built, erpCommit, sourceHead }) {
  const { entries, byCategory, total, attributed, unexplained } = built;
  for (const e of entries) {
    for (const k of Object.keys(e)) if (!ENTRY_KEYS.includes(k)) throw new ArchAttributionError(`entry closed-key violation: ${k}`, 1);
    if (!CATEGORIES.includes(e.category)) throw new ArchAttributionError(`category out of closed set: ${e.category}`, 1);
  }
  const runId = `aa-${sha256(stableStringify({ erpCommit, total, attributed, unexplained, byCategory, entries })).slice(0, 16)}`;
  return {
    schema: ATTRIBUTION_SCHEMA,
    runId,
    erpCommit,
    sourceHead,
    total,
    attributed,
    unexplained,
    byCategory,
    entries,
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true;
  }
  return out;
}

function main(argv) {
  const args = parseArgs(argv);
  const reportPath = typeof args['--report'] === 'string' ? args['--report'] : null;
  const dataDir = typeof args['--data'] === 'string' ? args['--data'] : null;
  const out = typeof args['--out'] === 'string' ? args['--out'] : null;
  const gate = args['--gate'] === true;
  const erpRoot = typeof args['--erp'] === 'string' ? args['--erp'] : (process.env.ERP_DIR ?? DEFAULT_ERP);
  const erpCommit = typeof args['--erp-commit'] === 'string' ? args['--erp-commit'] : DEFAULT_ERP_COMMIT;
  if (!reportPath || !dataDir || !out || !existsSync(reportPath)) {
    console.error('usage: node tools/arch-attribution.mjs --report <check-report-v1.json> --data <erp-codegraph-dir> --out <path> [--gate] [--erp <dir>] [--erp-commit <sha>]');
    process.exitCode = 2;
    return;
  }
  if (isProtectedOut(out)) {
    console.error(`--out must be a writable path outside analyzed/: ${out}`);
    process.exitCode = 2;
    return;
  }
  try {
    git(erpRoot, ['cat-file', '-e', `${erpCommit}^{commit}`]);
  } catch {
    console.error(`pinned commit ${erpCommit} not found in ${erpRoot}`);
    process.exitCode = 2;
    return;
  }
  try {
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const symbolIndex = loadSymbolIndex(dataDir);
    const declared = loadDeclaredExemptions(erpRoot, erpCommit);
    const built = buildAttribution({ report, symbolIndex, declared });
    const sourceHead = (() => {
      try { return git(erpRoot, ['rev-parse', 'HEAD']).trim(); } catch { return null; }
    })();
    const ledger = finalizeLedger({ built, erpCommit, sourceHead });
    for (const k of Object.keys(ledger)) if (!ATTRIBUTION_KEYS.includes(k)) throw new ArchAttributionError(`ledger closed-key violation: ${k}`, 1);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(ledger, null, 2) + '\n');
    const gateOutput = { total: ledger.total, attributed: ledger.attributed, unexplained: ledger.unexplained, byCategory: ledger.byCategory };
    console.log(`arch-attribution: ${JSON.stringify(gateOutput)} runId=${ledger.runId} erpCommit=${erpCommit} entries=${ledger.entries.length}`);
    console.log(`out: ${out}`);
    process.exitCode = gate && ledger.unexplained > 0 ? 1 : 0;
  } catch (e) {
    console.error(`arch-attribution: ${e.message}`);
    process.exitCode = e.exit ?? 2;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
