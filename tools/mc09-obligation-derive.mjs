#!/usr/bin/env node
// mc09-obligation-derive.mjs — 从 erp pinned commit 的 committed-content 读真实凭证模板种子，
// 机械派生 obligation-input-v1（quantity-conservation 义务），并产出证据侧账（file:line + observed-HEAD + pin/live hash）。
// 只读 erp checkout：绝不写入 erp 仓；--out 拒绝 analyzed/；无时间戳，runId=内容哈希。

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateInput, judge, INPUT_SCHEMA } from './quantity-obligations.mjs';

export const DERIVE_SCHEMA = 'mc09-obligation-derive-v1';
export const DEFAULT_ERP_COMMIT = 'c889aab2f';
const TEMPLATE_BASENAME = 'erp_fin_voucher_template.csv';
const LINE_BASENAME = 'erp_fin_voucher_template_line.csv';
const DICT_BASENAME = 'dc-direction.dict.yaml';
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'mc09');
export const DEFAULT_INPUT_PATH = path.join(DATA_DIR, 'mc09-obligation-input.json');
export const DEFAULT_EVIDENCE_PATH = path.join(DATA_DIR, 'mc09-derive-evidence.json');

export class Mc09DeriveError extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = 'Mc09DeriveError';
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

/** RFC 4180 单行 CSV（本项目种子不含跨行字段；引号字段支持转义引号）。 */
export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l, i, a) => !(l === '' && i === a.length - 1));
  if (lines.length === 0) return { header: [], rows: [] };
  const header = parseCsvLine(lines[0]);
  const rows = lines.slice(1).filter((l) => l.trim() !== '').map((l) => {
    const cells = parseCsvLine(l);
    const row = {};
    header.forEach((h, i) => { row[h] = cells[i] ?? ''; });
    return row;
  });
  return { header, rows };
}

function git(erpRoot, args) {
  try {
    return execFileSync('git', args, { cwd: erpRoot, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch (e) {
    throw new Mc09DeriveError(`git ${args.join(' ')} failed in ${erpRoot}: ${e.message}`);
  }
}

function resolveSeedPaths(erpRoot, commit) {
  const lsTree = git(erpRoot, ['ls-tree', '-r', '--name-only', commit]).split('\n').filter(Boolean);
  const pick = (base) => {
    const hits = lsTree.filter((p) => path.basename(p) === base
      && p.includes('/src/main/resources/_vfs/_init-data/')).sort();
    if (hits.length === 0) throw new Mc09DeriveError(`pinned commit ${commit} has no ${base} under src/main/resources/_vfs/_init-data`);
    return hits[0];
  };
  const dictHits = lsTree.filter((p) => path.basename(p) === DICT_BASENAME
    && p.includes('/src/main/resources/_vfs/dict/erp-fin/')).sort();
  if (dictHits.length === 0) throw new Mc09DeriveError(`pinned commit ${commit} has no ${DICT_BASENAME} under src/main/resources/_vfs/dict/erp-fin`);
  return { template: pick(TEMPLATE_BASENAME), line: pick(LINE_BASENAME), dict: dictHits[0] };
}

function parseDirectionDict(yamlText) {
  const m = /options:\s*\n([\s\S]*)$/.exec(yamlText);
  if (!m) throw new Mc09DeriveError(`direction dict has no options block`);
  const options = [...m[1].matchAll(/^\s*-\s*label:.*$\n?\s*value:\s*(\S+)\s*$/gm)].map((x) => x[1]);
  const fallback = [...m[1].matchAll(/value:\s*([A-Z_]+)/g)].map((x) => x[1]);
  const list = [...new Set(options.length ? options : fallback)].sort();
  if (!list.includes('DEBIT') || !list.includes('CREDIT')) {
    throw new Mc09DeriveError(`direction dict options must contain DEBIT and CREDIT; got ${JSON.stringify(list)}`);
  }
  return list;
}

/** 派生核心：纯函数，便于测试。pinRows/liveRows 由调用方从 committed-content 读出。 */
export function deriveMc09Obligations({ templateRows, lineRows, directionOptions, liveTemplateRows, liveLineRows, seedFiles, erpCommit }) {
  const templates = templateRows.map((r, i) => ({
    id: String(r.ID ?? '').trim(),
    code: String(r.CODE ?? '').trim(),
    isActive: String(r.IS_ACTIVE ?? '').trim().toLowerCase() === 'true',
    evidence: { file: seedFiles.template, line: i + 2 },
  }));
  const liveHeadById = new Map((liveTemplateRows ?? []).map((r) => [String(r.ID ?? '').trim(), r]));
  const linesAll = lineRows.map((r, i) => ({
    id: String(r.ID ?? '').trim(),
    templateId: String(r.TEMPLATE_ID ?? '').trim(),
    lineNo: String(r.LINE_NO ?? '').trim(),
    subjectCode: String(r.SUBJECT_CODE ?? '').trim(),
    dcDirection: String(r.DC_DIRECTION ?? '').trim().toUpperCase(),
    accountKey: String(r.ACCOUNT_KEY ?? '').trim().toUpperCase(),
    amountKey: String(r.AMOUNT_KEY ?? '').trim().toUpperCase(),
    memo: String(r.MEMO_TEMPLATE ?? '').trim(),
    evidence: { file: seedFiles.line, line: i + 2 },
  }));
  const liveLinesAll = (liveLineRows ?? []).map((r) => ({
    id: String(r.ID ?? '').trim(),
    templateId: String(r.TEMPLATE_ID ?? '').trim(),
    lineNo: String(r.LINE_NO ?? '').trim(),
    subjectCode: String(r.SUBJECT_CODE ?? '').trim(),
    dcDirection: String(r.DC_DIRECTION ?? '').trim().toUpperCase(),
    accountKey: String(r.ACCOUNT_KEY ?? '').trim().toUpperCase(),
    amountKey: String(r.AMOUNT_KEY ?? '').trim().toUpperCase(),
    memo: String(r.MEMO_TEMPLATE ?? '').trim(),
  }));
  const options = new Set(directionOptions);

  const obligations = [];
  const templateRecords = [];
  const skipCandidates = [];
  for (const t of templates) {
    const raw = linesAll.filter((l) => l.templateId === t.id);
    const usable = [];
    const lineRecords = [];
    for (const l of raw) {
      const directionInDict = options.has(l.dcDirection);
      const isDebitCredit = l.dcDirection === 'DEBIT' || l.dcDirection === 'CREDIT';
      const rowValid = directionInDict && isDebitCredit && l.amountKey !== '' && l.subjectCode !== '';
      lineRecords.push({
        id: l.id, lineNo: l.lineNo, dcDirection: l.dcDirection, accountKey: l.accountKey,
        amountKey: l.amountKey, subjectCode: l.subjectCode,
        evidence: l.evidence, directionInDict, usable: rowValid,
      });
      if (rowValid) usable.push(l);
    }
    const liveRaw = liveLinesAll.filter((l) => l.templateId === t.id);
    const headDrift = (() => {
      const live = liveHeadById.get(t.id);
      if (!live) return true;
      const pin = templateRows.find((r) => String(r.ID ?? '').trim() === t.id);
      return stableStringify(pin ?? {}) !== stableStringify(live);
    })();
    const lineDrift = stableStringify(raw.map((l) => ({ ...l, evidence: undefined })))
      !== stableStringify(liveRaw);
    const drift = Boolean(headDrift || lineDrift);

    const tokens = [...new Set(usable.map((l) => l.amountKey))].sort();
    const accountKeys = [...new Set(usable.map((l) => l.accountKey))].sort();
    const netOf = (tok) => usable.filter((l) => l.amountKey === tok && l.dcDirection === 'DEBIT').length
      - usable.filter((l) => l.amountKey === tok && l.dcDirection === 'CREDIT').length;
    const obligationId = `mc09-template-${t.id}`;
    const transitions = t.isActive
      ? tokens.map((tok) => ({ id: `net:${t.id}:${tok}`, from: 'open', to: 'open', deltas: { [tok]: String(netOf(tok)) } }))
      : [];
    const initial = { state: 'open', ...Object.fromEntries(accountKeys.map((k) => [k, '0'])) };
    const invariant = { stateKey: 'posting', multipliers: Object.fromEntries(tokens.map((tok) => [tok, '1'])), balance: '0' };
    const claim = { claim: 'net-conservation', directionDict: 'erp-fin/dc-direction', active: t.isActive };
    obligations.push({
      id: obligationId,
      kind: 'quantity-conservation',
      subject: `erp:voucher-template:${t.id}:${t.code}`,
      model: { transitions },
      claim,
      initial,
      invariant,
    });
    if (!t.isActive) {
      skipCandidates.push({
        obligationId, templateId: t.id, reason: 'inactive',
        evidence: { ...t.evidence, field: 'IS_ACTIVE', value: 'false' },
      });
    }
    templateRecords.push({
      id: t.id, code: t.code, isActive: t.isActive, obligationId, drift,
      evidence: t.evidence,
      lines: lineRecords,
      netConservation: Object.fromEntries(tokens.map((tok) => [tok, netOf(tok)])),
    });
  }

  const input = { schema: INPUT_SCHEMA, obligations };
  validateInput(input);
  const evidence = {
    schema: DERIVE_SCHEMA,
    erpCommit,
    seedFiles: { template: seedFiles.template, line: seedFiles.line, directionDict: seedFiles.dict },
    directionOptions: [...directionOptions].sort(),
    templates: templateRecords,
    skipCandidates,
  };
  return { input, evidence };
}

export function loadMc09Bundle({ inputPath = DEFAULT_INPUT_PATH, evidencePath = DEFAULT_EVIDENCE_PATH } = {}) {
  if (!existsSync(inputPath) || !existsSync(evidencePath)) {
    throw new Mc09DeriveError(`mc09 derive bundle missing; run tools/mc09-obligation-derive.mjs first (${inputPath}, ${evidencePath})`, 1);
  }
  const input = JSON.parse(readFileSync(inputPath, 'utf8'));
  const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
  validateInput(input);
  if (evidence.schema !== DERIVE_SCHEMA) throw new Mc09DeriveError(`evidence schema must be ${DERIVE_SCHEMA}`, 1);
  return { input, evidence };
}

export function isProtectedOut(p) {
  const abs = path.resolve(p);
  return abs === path.parse(abs).root || abs.split(path.sep).includes('analyzed');
}

export const VERDICT_REGION_SCHEMA = 'mc09-verdict-region-v1';
export const VERDICT_REGION_KEYS = Object.freeze(['schema', 'sourceHead', 'erpCommit', 'obligations', 'verdicts', 'summary', 'reconciliation']);
export const VERDICTS_FOUR_VALUE = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const DRIFT_REASON = 'pinned-source-drift';
/** 静态态 → 合法 verdict 集（Q3：drift skip 恒合法但必须显式列名）。 */
export const STATIC_STATE_ALLOWED_VERDICTS = Object.freeze({
  balanced: Object.freeze(['proved']),
  unproven: Object.freeze(['unprovable', 'violated']),
  vacuous: Object.freeze(['skipped']),
  invalid: Object.freeze(['skipped']),
});

const templateIdOf = (obligationId) => obligationId.replace(/^mc09-template-/, '');

/**
 * buildMc09VerdictRegion({ bundle, erpRoot, mc09Coverage }) -> { region, conflicts }.
 * judge() 判定 + pin↔活树 drift 覆写（skipped(pinned-source-drift)）+ 静态 findings 对账。
 * verdict 区是附加判定面：不计入 findings 分母、severityPolicy 不变（no-double-count）。
 */
export function buildMc09VerdictRegion({ bundle, erpRoot, mc09Coverage }) {
  const { input, evidence } = bundle;
  const liveHash = (rel) => {
    const p = path.join(erpRoot, rel);
    return existsSync(p) ? sha256(readFileSync(p, 'utf8')) : null;
  };
  for (const key of ['template', 'line']) {
    const now = liveHash(evidence.seedFiles[key]);
    if (now !== evidence.liveFiles[key]) {
      throw new Mc09DeriveError(`derive ledger stale: live hash of ${evidence.seedFiles[key]} differs from recorded liveFiles.${key} (re-run tools/mc09-obligation-derive.mjs)`, 1);
    }
  }
  const report = judge(input);
  const driftIds = evidence.templates.filter((t) => t.drift).map((t) => t.id);
  const verdicts = report.obligations.map((r) => {
    const base = { id: r.id, kind: r.kind, verdict: r.verdict, reason: r.reason, approx: r.approx, polarity: r.polarity };
    if (r.certificate !== undefined) base.certificate = r.certificate;
    if (r.witness !== undefined) base.witness = r.witness;
    if (driftIds.includes(templateIdOf(r.id))) {
      return { ...base, verdict: 'skipped', reason: DRIFT_REASON };
    }
    return base;
  });
  const skippedPinnedSourceDrift = verdicts.filter((v) => v.reason === DRIFT_REASON).length;
  const summary = { ...report.summary, skippedPinnedSourceDrift };

  const perTemplate = new Map((mc09Coverage?.perTemplate ?? []).map((t) => [String(t.id), t]));
  const rows = [];
  const conflicts = [];
  for (const t of evidence.templates) {
    const st = perTemplate.get(String(t.id));
    const v = verdicts.find((x) => templateIdOf(x.id) === String(t.id));
    const row = {
      templateId: String(t.id),
      obligationId: t.obligationId,
      staticState: st?.state ?? null,
      verdict: v?.verdict ?? null,
      reason: v?.reason ?? null,
    };
    if (v?.reason === DRIFT_REASON) {
      row.status = 'drift-skip';
    } else if (st?.state && v && STATIC_STATE_ALLOWED_VERDICTS[st.state].includes(v.verdict)) {
      row.status = 'match';
    } else {
      row.status = 'conflict';
      conflicts.push(row);
    }
    rows.push(row);
  }
  const region = {
    schema: VERDICT_REGION_SCHEMA,
    sourceHead: evidence.sourceHead,
    erpCommit: evidence.erpCommit,
    obligations: input.obligations,
    verdicts,
    summary,
    reconciliation: {
      rows,
      conflicts,
      driftTemplates: driftIds,
      staticCounts: {
        balanced: mc09Coverage?.balanced ?? null,
        unproven: mc09Coverage?.unproven ?? null,
        vacuous: mc09Coverage?.vacuous ?? null,
        invalid: mc09Coverage?.invalid ?? null,
        unknownSide: mc09Coverage?.unknownSide ?? null,
      },
      findingsDenominatorUnchanged: true,
    },
  };
  for (const k of Object.keys(region)) {
    if (!VERDICT_REGION_KEYS.includes(k)) throw new Mc09DeriveError(`verdict region closed-key violation: ${k}`, 1);
  }
  return { region, conflicts };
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
  const erp = typeof args['--erp'] === 'string' ? args['--erp'] : null;
  const commit = typeof args['--erp-commit'] === 'string' ? args['--erp-commit'] : DEFAULT_ERP_COMMIT;
  const out = typeof args['--out'] === 'string' ? args['--out'] : DEFAULT_INPUT_PATH;
  if (!erp || !existsSync(erp)) {
    console.error('usage: node tools/mc09-obligation-derive.mjs --erp <erp-checkout> [--erp-commit <sha>] [--out <path>]');
    process.exitCode = 2;
    return;
  }
  if (typeof out !== 'string' || isProtectedOut(out)) {
    console.error(`--out must be a writable path outside analyzed/: ${out}`);
    process.exitCode = 2;
    return;
  }
  try {
    git(erp, ['cat-file', '-e', `${commit}^{commit}`]);
  } catch (e) {
    console.error(`pinned commit ${commit} not found in ${erp}`);
    process.exitCode = 2;
    return;
  }
  try {
    const seeds = resolveSeedPaths(erp, commit);
    const pinnedTemplate = git(erp, ['show', `${commit}:${seeds.template}`]);
    const pinnedLine = git(erp, ['show', `${commit}:${seeds.line}`]);
    const dictYaml = git(erp, ['show', `${commit}:${seeds.dict}`]);
    const directionOptions = parseDirectionDict(dictYaml);
    const liveTemplatePath = path.join(erp, seeds.template);
    const liveLinePath = path.join(erp, seeds.line);
    const liveTemplate = existsSync(liveTemplatePath) ? readFileSync(liveTemplatePath, 'utf8') : null;
    const liveLine = existsSync(liveLinePath) ? readFileSync(liveLinePath, 'utf8') : null;

    const { input, evidence } = deriveMc09Obligations({
      templateRows: parseCsv(pinnedTemplate).rows,
      lineRows: parseCsv(pinnedLine).rows,
      liveTemplateRows: liveTemplate ? parseCsv(liveTemplate).rows : null,
      liveLineRows: liveLine ? parseCsv(liveLine).rows : null,
      directionOptions,
      seedFiles: seeds,
      erpCommit: commit,
    });
    evidence.pinnedFiles = { template: sha256(pinnedTemplate), line: sha256(pinnedLine) };
    evidence.liveFiles = { template: liveTemplate === null ? null : sha256(liveTemplate), line: liveLine === null ? null : sha256(liveLine) };
    evidence.seedDrift = {
      template: evidence.pinnedFiles.template !== evidence.liveFiles.template,
      line: evidence.pinnedFiles.line !== evidence.liveFiles.line,
    };
    evidence.sourceHead = (() => {
      try { return git(erp, ['rev-parse', 'HEAD']).trim(); } catch { return null; }
    })();
    evidence.runId = `m09d-${sha256(stableStringify({ erpCommit: commit, seedFiles: seeds, input, evidence: { ...evidence, runId: undefined } })).slice(0, 16)}`;

    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(input, null, 2) + '\n');
    const evidencePath = path.join(path.dirname(out), 'mc09-derive-evidence.json');
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
    const drifted = evidence.templates.filter((t) => t.drift).map((t) => t.id);
    console.log(`mc09-obligation-derive: obligations=${input.obligations.length} active=${evidence.templates.filter((t) => t.isActive).length} skipCandidates=${evidence.skipCandidates.length} seedDrift=${JSON.stringify(evidence.seedDrift)} driftTemplates=[${drifted.join(', ')}] erpCommit=${commit} runId=${evidence.runId}`);
    console.log(`out: ${out} + ${evidencePath}`);
  } catch (e) {
    console.error(`mc09-obligation-derive: ${e.message}`);
    process.exitCode = e.exit ?? 2;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
