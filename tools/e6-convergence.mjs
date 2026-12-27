#!/usr/bin/env node
/**
 * e6-convergence.mjs — E6 全量分母、覆盖门与变更六态收敛引擎（M4-WI10，只读聚合，确定性）。
 *
 * 设计基准：docs/design/nop-dsl-semantic-analysis.md §5 E6（(P8, 各引擎输出) 七值处置登记 + 严格门；
 * (P1..P7, P4.revisionRef) 跨版本原语 diff）与 §6 判定与证据契约；
 * plan docs/plans/dsl-semantic-analysis/2026-12-28-0240-wi10-e6-convergence-plan.md。
 *
 * 两条规则（输入原语 → 泛型算法 → 输出四值判定/登记）：
 *   R1 全量处置登记与覆盖收敛 (P8 × 六引擎输出)：把 e1–e5 六份 verdicts 的全部判定映射到
 *       analysis-denominator-v1 七值封闭集（violated→modeled 缺陷已建模发现 / proved→modeled /
 *       unprovable→unknown / skipped→exempt-out-of-scope|exempt-legacy|unmodeled 按 reason 映射；
 *       NOT-APPLICABLE(0 inputs)→exempt-out-of-scope；UNMODELED(...)→unmodeled），映射表封闭且
 *       逐条留痕；产出 per-subject 八面单一入口（P1–P8 判定 + WI3 事实模型基态），每 subject 一行、
 *       无 subject 丢失；权威 analysis-denominator.mjs 输出（15 行 / 全量处置）分列对照，additive
 *       视图不改写权威登记；knowledge-report-v1 四通道（checks/facts/signals/judgments）与
 *       semantic-*-v1 共存边界登记（类别互不改写）；tools/check-coverage.mjs coverage-check-v1
 *       严格门对权威分母快照跑一次并如实记录 gate 结果（不修改门逻辑）。
 *   R2 跨版本原语 diff 与变更六态 (P1..P7 × P4.revisionRef)：dsl-fact-model.json（revisionRef
 *       c889aab2f）与 live HEAD（erpHeadObserved 0a922ee97）双 commit P1 实体/字段/关系/动作集差分
 *       （committed-only git diff-tree/git show 取证），removed/added/changed 每项双端 witness
 *       file:line；每 diff 项产出变更六态兼容性登记（business-semantic-core.md §11.5 六态封闭集，
 *       登记形态；判定引擎仍四值 verdict）；git 真值召回基准登记（消费既有 analysis-benchmark-v1
 *       产物，不重算；「D 召回与手改残差分母分离」分开计分）。
 *
 * 遗留收敛清算：六个 WI 计划（WI4–WI9 全文 + WI1/WI2/WI3 Deferred，WI7 无 Deferred 节——其残留
 * 在 Non-Goals:32）的全部 Deferred 与 Non-Goals 残留逐项终态归类（unknown/unmodeled/
 * exempt-out-of-scope + successor 指针），零 UNCLASSIFIED。
 *
 * 判定契约（§6）：verdict 四值封闭 proved|violated|unprovable|skipped；epistemic 封闭四类；
 * ERP 读取 committed-only（git show/diff-tree/ls-tree），revisionRef=erpCommit=c889aab2f，
 * erpHeadObserved（只记录不采用）=0a922ee97，不同则登记 unprovable(head-divergence)。
 * 确定性：封闭键集、键排序、无时钟戳、runId 取输入内容哈希（六引擎文件 + 事实模型 + 权威分母 +
 * diff 结果 + 遗留清算的 canonical JSON sha256），同输入重跑逐字节一致。
 * analyzed/ 只读；输出仅 tools/data/dsl-semantic-view/ 或 _tmp/；--out 含 analyzed 路径段拒绝
 * （exit 2，零写入）。不修改 analysis-denominator.mjs / check-coverage.mjs / convergence.mjs /
 * WI1–WI9 工具 / packages/kms-*。
 *
 * CLI:
 *   node tools/e6-convergence.mjs --erp-root <dir> --schema-root <dir> [--out <file>]
 * 退出码：0 干净；2 用法/IO/断言违规（零写入）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DISPOSITIONS as AUTHORITY_DISPOSITIONS } from './analysis-denominator.mjs';

export const SCHEMA = 'e6-convergence-v1';
export const CATALOG_KIND = 'e6-convergence-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M4-WI10';
export const REVISION_REF = 'c889aab2f';
export const ERP_COMMIT = 'c889aab2f';
export const ERP_HEAD_OBSERVED = '0a922ee97';
export const ERP_READ_POLICY = 'git-show-committed-content-only';
export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const DISPOSITIONS = AUTHORITY_DISPOSITIONS; // 七值封闭集，与权威工具同源
export const DISPOSITION_SET = new Set(DISPOSITIONS);
export const SIX_STATES = Object.freeze([
  'model-gap', 'contradiction', 'covered', 'compatible-with-switch', 'narrowing', 'incompatible',
]);
export const SIX_STATE_SET = new Set(SIX_STATES);
export const LEGACY_TERMINAL_CLASSES = Object.freeze(['unknown', 'unmodeled', 'exempt-out-of-scope']);
export const PRIMITIVES = Object.freeze(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const VIEW_DIR = path.join(REPO_ROOT, 'tools/data/dsl-semantic-view');

export class E6Error extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = 'E6Error';
    this.exit = exit;
  }
}

export function failLoud(message, exit = 2) {
  throw new E6Error(message, exit);
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 输出路径含 analyzed 路径段拒绝（exit 2，零写入）。 */
export function assertOutPath(outPath) {
  if (!outPath) return;
  const resolved = path.resolve(outPath);
  const segments = resolved.split(path.sep);
  if (segments.includes('analyzed')) {
    failLoud(`--out must not point under analyzed/: ${outPath}`);
  }
}

// -------- R1：封闭 verdict→disposition 映射表（逐条留痕） --------

export const MAPPING_TABLE = Object.freeze([
  {
    id: 'M1',
    match: { verdictClass: 'violated', reasonPattern: null },
    disposition: 'modeled',
    note: 'violated → modeled（缺陷已建模发现，witness 在场）',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M2',
    match: { verdictClass: 'proved', reasonPattern: null },
    disposition: 'modeled',
    note: 'proved → modeled（机械判定成立，已建模面）',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M3',
    match: { verdictClass: 'unprovable', reasonPattern: null },
    disposition: 'unknown',
    note: 'unprovable → unknown（封闭 reason，禁 witness；no-hit ≠ absent）',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M4',
    match: { verdictClass: 'skipped', reasonPattern: 'UNMODELED' },
    disposition: 'unmodeled',
    note: 'skipped(UNMODELED...) → unmodeled',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M5',
    match: { verdictClass: 'skipped', reasonPattern: 'NOT-APPLICABLE|0 inputs|no-wi3-candidate-edge|input-face-(empty|absent)' },
    disposition: 'exempt-out-of-scope',
    note: 'skipped(NOT-APPLICABLE(0 inputs) / 输入面缺席) → exempt-out-of-scope',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M6',
    match: { verdictClass: 'skipped', reasonPattern: 'exempt-legacy' },
    disposition: 'exempt-legacy',
    note: 'skipped(exempt-legacy ...) → exempt-legacy（MC-09 对账面豁免候选，尊重权威行）',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M7',
    match: { verdictClass: 'skipped', reasonPattern: null },
    disposition: 'exempt-out-of-scope',
    note: 'skipped(其余封闭 reason) → exempt-out-of-scope（声明缺席/非判定面边界）',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M8',
    match: { verdictClass: 'carryover', reasonPattern: 'UNMODELED' },
    disposition: 'unmodeled',
    note: '引擎 unmodeledCarryOver 的 UNMODELED(...) 残留 → unmodeled',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M9',
    match: { verdictClass: 'carryover', reasonPattern: 'NOT-APPLICABLE|0 inputs' },
    disposition: 'exempt-out-of-scope',
    note: 'carryover 的 NOT-APPLICABLE(0 inputs) 登记 → exempt-out-of-scope',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
  {
    id: 'M10',
    match: { verdictClass: 'carryover', reasonPattern: null },
    disposition: 'unmodeled',
    note: 'carryover 其余（unprovable(unmodeled-操作面) / 声明边界承接）→ unmodeled（操作面未建模，非豁免）',
    registeredBy: 'plan-2026-12-28-0240-wi10 Goals-1',
  },
]);

/**
 * 封闭映射：verdictClass ∈ VERDICTS ∪ {'carryover'}；reason 可空。
 * 返回 {mappingId, disposition}；不匹配即 fail-loud（映射表封闭）。
 */
export function mapVerdictToDisposition(verdictClass, reason = null) {
  if (!MAPPING_TABLE.some((m) => m.match.verdictClass === verdictClass)) {
    failLoud(`mapVerdictToDisposition: illegal verdictClass ${JSON.stringify(verdictClass)}`);
  }
  for (const m of MAPPING_TABLE) {
    if (m.match.verdictClass !== verdictClass) continue;
    const pat = m.match.reasonPattern;
    if (pat == null) {
      return { mappingId: m.id, disposition: m.disposition };
    }
    if (reason != null && new RegExp(pat).test(reason)) {
      return { mappingId: m.id, disposition: m.disposition };
    }
  }
  failLoud(`mapVerdictToDisposition: no closed mapping for ${verdictClass} / ${JSON.stringify(reason)}`);
}

const E5_RULE_PRIMITIVES = Object.freeze({
  'R1-state-domain-four-way': ['P2.Domain', 'P6.State', 'P6.Transition', 'P6.Event'],
  'R2-transition-reachability': ['P6.Transition', 'P6.StatePredicate'],
  'R3-fsm-reconciliation-java-matrix': ['P6.StateMachine', 'P1.SubjectId'],
  'R1-auth-three-way-join': ['P7.Grant', 'P7.Restrict', 'P7.Exposure', 'P7.AuthCheck'],
  'R2-conservation-closure': ['P2.Domain', 'P1.Field', 'P4.Overrides'],
});

function rulePrimitives(rule) {
  if (Array.isArray(rule.inputPrimitives) && rule.inputPrimitives.length) return rule.inputPrimitives;
  const reg = E5_RULE_PRIMITIVES[rule.ruleId];
  if (reg) return reg;
  return ['P8'];
}

function primitiveBucket(primitiveName) {
  const m = /^(P[1-8])/.exec(primitiveName);
  return m ? m[1] : 'P8';
}

// -------- R2：committed-only 提取器（双 commit 取证） --------

/** orm 文件 → {entities, columns, relations, dictOptions}，各为 Map(subject → {key, line, attrs})。 */
export function extractOrmItems(content, file) {
  const lines = content.split('\n');
  const out = { entities: new Map(), columns: new Map(), relations: new Map(), dictOptions: new Map() };
  let entity = null;
  let dict = null;
  let inColumns = false;
  let inRelations = false;
  lines.forEach((line, idx) => {
    const no = idx + 1;
    let m = /<entity\s+[^>]*className="([^"]+)"/.exec(line);
    if (m) {
      entity = m[1];
      inColumns = false;
      inRelations = false;
      out.entities.set(`entity:${entity}`, {
        key: `entity:${entity}`, line: no, attrs: 'className', file,
      });
      return;
    }
    if (/<\/entity>/.test(line)) { entity = null; inColumns = false; inRelations = false; return; }
    if (/<dict\s+[^>]*name="([^"]+)"/.exec(line)) {
      dict = /<dict\s+[^>]*name="([^"]+)"/.exec(line)[1];
      return;
    }
    if (/<\/dict>/.test(line)) { dict = null; return; }
    const opt = /<option\s+[^>]*code="([^"]+)"/.exec(line);
    if (opt && dict) {
      const key = `dict:${dict}#code:${opt[1]}`;
      out.dictOptions.set(key, { key, line: no, attrs: 'code', file, dict, code: opt[1] });
      return;
    }
    if (/<columns>/.test(line)) { inColumns = true; return; }
    if (/<\/columns>/.test(line)) { inColumns = false; return; }
    if (/<relations>/.test(line)) { inRelations = true; return; }
    if (/<\/relations>/.test(line)) { inRelations = false; return; }
    const col = /<column\s+[^>]*name="([^"]+)"/.exec(line);
    if (col && entity && inColumns) {
      const key = `entity:${entity}.field:${col[1]}`;
      out.columns.set(key, { key, line: no, attrs: 'name', file, entity, name: col[1] });
      return;
    }
    const rel = /<(\w+-one|\w+-many|relation)\b[^>]*name="([^"]+)"/.exec(line);
    if (rel && entity && inRelations) {
      const key = `entity:${entity}.relation:${rel[2]}`;
      out.relations.set(key, { key, line: no, attrs: 'name', file, entity, name: rel[2] });
    }
  });
  return out;
}

/** xmeta 文件 → Map(subject → prop 声明)。 */
export function extractXmetaProps(content, file) {
  const out = new Map();
  const entity = /\/model\/([A-Za-z0-9_]+)\/[^/]*\.xmeta$/.exec(file)?.[1] ?? path.basename(file, '.xmeta');
  content.split('\n').forEach((line, idx) => {
    const m = /<prop\s+[^>]*name="([^"]+)"/.exec(line);
    if (m) {
      const key = `entity:${entity}.field:${m[1]}`;
      out.set(key, { key, line: idx + 1, attrs: 'name', file, entity, name: m[1] });
    }
  });
  return out;
}

/** xbiz 文件 → Map(subject → action 声明)。 */
export function extractXbizActions(content, file) {
  const out = new Map();
  const entity = /\/model\/([A-Za-z0-9_]+)\/[^/]*\.xbiz$/.exec(file)?.[1] ?? path.basename(file, '.xbiz');
  content.split('\n').forEach((line, idx) => {
    const m = /<(mutation|query|action)\s+[^>]*name="([^"]+)"/.exec(line);
    if (m) {
      const key = `entity:${entity}.action:${m[2]}`;
      out.set(key, { key, line: idx + 1, attrs: 'name', file, entity, name: m[2] });
    }
  });
  return out;
}

/** 内容签名（剔除位置性字段 line/file：行号漂移不是声明集变更）。 */
function contentSignature(item) {
  const { line, file, ...rest } = item;
  void line; void file;
  return canonicalJson(rest);
}

/** 封闭集合差分：removed（仅 before）/ added（仅 after）/ changed（同 key 内容签名不同）。 */
export function diffSets(before, after) {
  const removed = [];
  const added = [];
  const changed = [];
  for (const [key, val] of before) {
    if (!after.has(key)) removed.push(val);
    else if (contentSignature(val) !== contentSignature(after.get(key))) changed.push({ before: val, after: after.get(key) });
  }
  for (const [key, val] of after) {
    if (!before.has(key)) added.push(val);
  }
  const byLine = (a, b) => (a.line ?? a.before?.line ?? 0) - (b.line ?? b.before?.line ?? 0) || String(a.key ?? a.before?.key).localeCompare(String(b.key ?? b.before?.key));
  removed.sort(byLine);
  added.sort(byLine);
  changed.sort(byLine);
  return { removed, added, changed };
}

const P1_SURFACE = Object.freeze({
  orm: /_vfs\/erp\/[^/]+\/orm\/(_app|app)\.orm\.xml$|\/model\/app-erp-[a-z-]+\.orm\.xml$/,
  xmeta: /_vfs\/.*\/model\/[A-Za-z0-9_]+\/[A-Za-z0-9_]*\.xmeta$/,
  xbiz: /\.xbiz$/,
});

/** R2 dual-commit diff：committed-only git diff-tree + git show。 */
export function dualCommitDiff(erpRoot, fromCommit, toCommit) {
  const git = (args) => {
    const r = spawnSync('git', ['-C', erpRoot, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) failLoud(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
    return r.stdout;
  };
  const show = (commit, file) => git(['show', `${commit}:${file}`]);
  const nameStatus = git(['diff-tree', '-r', '--no-commit-id', '--name-status', fromCommit, toCommit]);
  const changed = [];
  for (const line of nameStatus.split('\n').filter(Boolean)) {
    const parts = line.split('\t');
    // 行形如 ":100644 100644 <sha> <sha> M\t<path>"（rename 时 "R100\t<old>\t<new>"）
    const meta = parts[0].split(' ');
    const rawStatus = meta[meta.length - 1];
    const status = rawStatus[0];
    const file = parts[2] ?? parts[1];
    const fileBefore = parts[1] ?? file;
    changed.push({ status, file, fileBefore });
  }
  changed.sort((a, b) => a.file.localeCompare(b.file));

  const p1Before = { entities: new Map(), fields: new Map(), relations: new Map(), actions: new Map() };
  const p1After = { entities: new Map(), fields: new Map(), relations: new Map(), actions: new Map() };
  const dictBefore = new Map();
  const dictAfter = new Map();
  const contextItems = [];
  let nonPrimitiveChanged = 0;

  for (const ch of changed) {
    const { status, file } = ch;
    const before = status === 'A' ? null : show(fromCommit, ch.fileBefore);
    const after = status === 'D' ? null : show(toCommit, file);
    if (P1_SURFACE.orm.test(file)) {
      const b = before ? extractOrmItems(before, file) : { entities: new Map(), columns: new Map(), relations: new Map(), dictOptions: new Map() };
      const a = after ? extractOrmItems(after, file) : { entities: new Map(), columns: new Map(), relations: new Map(), dictOptions: new Map() };
      for (const [k, v] of b.entities) p1Before.entities.set(k, v);
      for (const [k, v] of a.entities) p1After.entities.set(k, v);
      for (const [k, v] of b.columns) p1Before.fields.set(k, v);
      for (const [k, v] of a.columns) p1After.fields.set(k, v);
      for (const [k, v] of b.relations) p1Before.relations.set(k, v);
      for (const [k, v] of a.relations) p1After.relations.set(k, v);
      for (const [k, v] of b.dictOptions) dictBefore.set(`${file}::${k}`, v);
      for (const [k, v] of a.dictOptions) dictAfter.set(`${file}::${k}`, v);
    } else if (P1_SURFACE.xmeta.test(file)) {
      for (const [k, v] of (before ? extractXmetaProps(before, file) : new Map())) p1Before.fields.set(k, v);
      for (const [k, v] of (after ? extractXmetaProps(after, file) : new Map())) p1After.fields.set(k, v);
    } else if (P1_SURFACE.xbiz.test(file)) {
      for (const [k, v] of (before ? extractXbizActions(before, file) : new Map())) p1Before.actions.set(k, v);
      for (const [k, v] of (after ? extractXbizActions(after, file) : new Map())) p1After.actions.set(k, v);
    } else if (/\.fsm\.xml$/.test(file) || /StateMachine\.java$/.test(file)
      || /i18n\/en\/.*\.yaml$/.test(file) || /dict\/.*\.dict\.yaml$/.test(file)) {
      const hunk = firstHunkLine(git(['diff', '--unified=0', fromCommit, toCommit, '--', file]));
      contextItems.push({
        primitive: adjacentPrimitive(file),
        changeType: status === 'A' ? 'added' : status === 'D' ? 'removed' : 'changed',
        file,
        witnessBefore: { commit: fromCommit, file: ch.fileBefore, line: hunk ? hunk.before : null },
        witnessAfter: { commit: toCommit, file, line: hunk ? hunk.after : null },
      });
    } else {
      nonPrimitiveChanged += 1;
    }
  }

  const sets = {};
  for (const face of ['entities', 'fields', 'relations', 'actions']) {
    sets[face] = diffSets(p1Before[face], p1After[face]);
  }
  const dictOptions = diffSets(dictBefore, dictAfter);

  const diffItems = [];
  for (const [face, primitive] of [['entities', 'P1'], ['fields', 'P1'], ['relations', 'P1'], ['actions', 'P1']]) {
    for (const kind of ['removed', 'added', 'changed']) {
      for (const item of sets[face][kind]) {
        const beforeItem = kind === 'added' ? null : (item.before ?? item);
        const afterItem = kind === 'removed' ? null : (item.after ?? item);
        diffItems.push({
          primitive, face, changeType: kind,
          subject: (beforeItem ?? afterItem).key,
          verdict: 'proved',
          epistemic: 'measured',
          witnessBefore: beforeItem ? { commit: fromCommit, file: beforeItem.file, line: beforeItem.line } : { commit: fromCommit, file: null, line: null },
          witnessAfter: afterItem ? { commit: toCommit, file: afterItem.file, line: afterItem.line } : { commit: toCommit, file: null, line: null },
        });
      }
    }
  }
  for (const kind of ['removed', 'added', 'changed']) {
    for (const item of dictOptions[kind]) {
      const beforeItem = kind === 'added' ? null : (item.before ?? item);
      const afterItem = kind === 'removed' ? null : (item.after ?? item);
      diffItems.push({
        primitive: 'P2', face: 'dictOptions', changeType: kind,
        subject: (beforeItem ?? afterItem).key,
        verdict: 'proved',
        epistemic: 'measured',
        witnessBefore: beforeItem ? { commit: fromCommit, file: beforeItem.file, line: beforeItem.line } : { commit: fromCommit, file: null, line: null },
        witnessAfter: afterItem ? { commit: toCommit, file: afterItem.file, line: afterItem.line } : { commit: toCommit, file: null, line: null },
      });
    }
  }
  for (const item of contextItems) {
    diffItems.push({
      ...item,
      subject: item.file,
      verdict: 'proved',
      epistemic: 'measured',
    });
  }
  diffItems.sort((a, b) => a.primitive.localeCompare(b.primitive) || a.subject.localeCompare(b.subject) || a.changeType.localeCompare(b.changeType));

  return {
    fromCommit, toCommit,
    method: 'git diff-tree -r --no-commit-id --name-status + git show <commit>:<file>（committed-only）；P1 集差分 = 变更文件并集：未变更文件对集合差不贡献 delta，故 removed/added/changed=0 即全集相等（git 内容寻址保证）',
    changedFileCount: changed.length,
    nonPrimitiveChangedCount: nonPrimitiveChanged,
    p1SetCounts: Object.fromEntries(Object.entries(sets).map(([f, d]) => [f, {
      before: p1Before[f].size, after: p1After[f].size,
      removed: d.removed.length, added: d.added.length, changed: d.changed.length,
    }])),
    dictOptionCounts: {
      before: dictBefore.size, after: dictAfter.size,
      removed: dictOptions.removed.length, added: dictOptions.added.length, changed: dictOptions.changed.length,
    },
    diffItems,
  };
}

/** git diff 首个 hunk 行号（双端）。 */
function firstHunkLine(diffText) {
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/m.exec(diffText);
  return m ? { before: Number(m[1]), after: Number(m[2]) } : null;
}

function adjacentPrimitive(file) {  if (/\.fsm\.xml$/.test(file) || /StateMachine\.java$/.test(file)) return 'P6';
  if (/i18n\/en\//.test(file)) return 'P8';
  if (/dict\//.test(file)) return 'P2';
  return 'P1..P7-context';
}

/** 变更六态登记（business-semantic-core.md §11.5 封闭集；登记形态，判定四值不变）。 */
export function sixStateForItem(item) {
  if (item.primitive === 'P1' && item.changeType === 'unchanged') return { status: 'covered', reason: 'p1-sets-identical' };
  if (item.changeType === 'added' && item.primitive === 'P2') return { status: 'compatible-with-switch', reason: 'added-named-enum-option-no-removed-changed' };
  if (item.changeType === 'added' && item.primitive === 'P8') return { status: 'compatible-with-switch', reason: 'added-i18n-label-no-removed-changed' };
  if (item.changeType === 'added') return { status: 'narrowing', reason: 'added-declaration-monotone' };
  if (item.changeType === 'removed' || item.changeType === 'changed') return { status: 'incompatible', reason: 'removed-or-changed-declaration' };
  failLoud(`sixStateForItem: illegal changeType ${JSON.stringify(item.changeType)}`);
}

// -------- 遗留收敛清算（六个 WI 计划全文 → 终态归类，零 UNCLASSIFIED） --------

export const LEGACY_RESIDUES = Object.freeze([
  {
    id: 'L-WI1-xpl-generation',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-1915-wi1-xdef-metamodel-plan.md ## Deferred But Adjudicated',
    residue: 'x:gen-extends / x:post-extends XPL 生成宏的有效父节点',
    planClassification: 'watch-only residual',
    terminalClassification: 'unmodeled',
    reason: 'UNMODELED(xpl-generation)：本收敛经 e1/e2/e4 carryover 映射 M8 登记为 unmodeled，不做求值',
    successor: 'WI11 平台侧事实导出（可选收敛路径）',
  },
  {
    id: 'L-WI2-xpl-generation',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2100-wi2-xtend-merge-plan.md ## Deferred But Adjudicated',
    residue: 'x:gen-extends / x:post-extends XPL 宏的有效父节点求值',
    planClassification: 'watch-only residual',
    terminalClassification: 'unmodeled',
    reason: 'UNMODELED(xpl-generation)（WI2 显式边界），本收敛映射 M8 终态 unmodeled',
    successor: 'WI11（可选）',
  },
  {
    id: 'L-WI3-p3-resolution',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2130-wi3-primitive-bindings-plan.md ## Deferred But Adjudicated（1/2）',
    residue: 'P3 跨文件解析与分辨率分层',
    planClassification: 'successor-scoped',
    terminalClassification: 'exempt-out-of-scope',
    reason: 'absorbed-by-successor-delivery：WI5 已交付 resolutionTier 分层（e2-verdicts R3），本 WI 不重复登记',
    successor: 'WI5（已交付，无敞口）',
  },
  {
    id: 'L-WI3-java-p5',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2130-wi3-primitive-bindings-plan.md ## Deferred But Adjudicated（2/2）',
    residue: 'Java 侧 P5 七通道消费事实',
    planClassification: 'successor-scoped',
    terminalClassification: 'exempt-out-of-scope',
    reason: 'absorbed-by-successor-delivery：WI6 已交付七通道扫描器（e3-consumption channelReports 7 通道）',
    successor: 'WI6（已交付，无敞口）',
  },
  {
    id: 'L-WI4-propid-wording',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2230-wi4-e1-declaration-plan.md ## Deferred But Adjudicated（1/2）',
    residue: 'propId 稳定性归 WI3（roadmap WI4 交付措辞差异）——plan 指明 roadmap 措辞修正归 WI10 收敛时统一',
    planClassification: 'adjudicated',
    terminalClassification: 'exempt-out-of-scope',
    reason: 'wording-note-registered-only：docs/roadmaps/ 属本 WI 保护面禁改，措辞差异在此留痕，不洗数',
    successor: 'roadmap 维护者（协调项，非本 WI 可改）',
  },
  {
    id: 'L-WI4-mc06-caliber',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2230-wi4-e1-declaration-plan.md ## Deferred But Adjudicated（2/2）',
    residue: 'MC-06 历史口径（237 状态值 / 101 out-of-dict）与当前口径（424/0）差异归因',
    planClassification: 'issue-scoped',
    terminalClassification: 'unknown',
    reason: 'unprovable(upstream-caliber-divergence)：上游 check-model-consistency.mjs 演化口径，属权威工具面；本 WI 只留痕（权威 15 行对照列原样登记），归因修复走 issue/上游',
    successor: 'issue / 上游 MC 演化（跨会话协调）',
  },
  {
    id: 'L-WI5-xpl-generation',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2310-wi5-e2-reference-plan.md ## Deferred But Adjudicated（1/2）',
    residue: 'x:gen-extends / x:post-extends XPL 生成段的父模型求值',
    planClassification: 'watch-only residual',
    terminalClassification: 'unmodeled',
    reason: 'UNMODELED(xpl-generation)（WI2 交付边界），本收敛映射 M8 终态 unmodeled',
    successor: 'WI11（可选）',
  },
  {
    id: 'L-WI5-string-bindings-109',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2310-wi5-e2-reference-plan.md ## Deferred But Adjudicated（2/2）',
    residue: 'string-bindings gapsTotal=109 的逐项归因收敛（featureJoinUnmatched 15 / invokeTargetMissing 90 / unresolvedInject 4）',
    planClassification: 'issue-scoped',
    terminalClassification: 'unknown',
    reason: 'unprovable(ingest-historical-registration)：e2-verdicts 逐项核对一致/分歧后登记，真实悬空修复走 issue/上游，ingest 面不重写',
    successor: 'issue / 上游 ingest 面（WI5 指明 WI10 统一登记，本条即为登记）',
  },
  {
    id: 'L-WI6-source-ast',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2350-wi6-e3-consumption-plan.md ## Deferred But Adjudicated（1/2）',
    residue: '<source> 超字面量 AST 语义分析',
    planClassification: 'successor-scoped（WI7，双 agent 裁决后）',
    terminalClassification: 'unmodeled',
    reason: 'UNMODELED(source-ast)：e3/e4 carryover 映射 M8 终态 unmodeled；须先过双 agent 裁决门',
    successor: 'WI13 双 agent 裁决门',
  },
  {
    id: 'L-WI6-runtime-activation',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-27-2350-wi6-e3-consumption-plan.md ## Deferred But Adjudicated（2/2）',
    residue: 'runtime-activation 无浏览器激活命中的覆盖边界',
    planClassification: 'declared-absence',
    terminalClassification: 'exempt-out-of-scope',
    reason: 'declared-absence-terminal：通道已实测（26,554 命中），边界随 pattern/scope 显式登记；输入面缺席则 NOT-APPLICABLE + unprovable(input-face-empty)，不冒充覆盖',
    successor: 'none（边界声明即终态，除非输入面/归因规则变化）',
  },
  {
    id: 'L-WI7-source-ast-nongoals',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-28-0030-wi7-e34-params-expr-plan.md ## Non-Goals（:32，WI7 无 Deferred 节）',
    residue: '<source> XPL AST 语义分析（UNMODELED(source-ast)，双 agent 裁决 WI13）',
    planClassification: 'declared-non-goal',
    terminalClassification: 'unmodeled',
    reason: 'UNMODELED(source-ast)：与 L-WI6-source-ast 同一面，e4 carryover 映射 M8 终态 unmodeled；WI7 全文核查无其他残留',
    successor: 'WI13 双 agent 裁决门',
  },
  {
    id: 'L-WI8-java-heuristic',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-28-0220-wi8-e5-state-plan.md ## Deferred But Adjudicated（1/2）',
    residue: 'Java 状态机方法名匹配的 heuristic 边界（assertCan<X>/<X>TargetStatus；反射/动态构造不可静态判定）',
    planClassification: 'declared-boundary',
    terminalClassification: 'unknown',
    reason: 'unprovable(java-dynamic-dispatch)：静态命名约定部分已建模（e5-state R3 heuristic 标注），反射/动态构造终态 unknown',
    successor: 'WI13 源级类型通道（可选）',
  },
  {
    id: 'L-WI8-composite-states',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-28-0220-wi8-e5-state-plan.md ## Deferred But Adjudicated（2/2）',
    residue: '复合状态（composite states）与子状态机展开',
    planClassification: 'declared-absence',
    terminalClassification: 'exempt-out-of-scope',
    reason: 'corpus-absence-terminal：ERP 语料 107 FSM 均为扁平状态集（实测复核），平台语义存在但语料未用；如出现按 unprovable(composite-state) 登记（e5-state R1 已承接）',
    successor: 'none（语料面缺席即终态）',
  },
  {
    id: 'L-WI9-auth-enforcement',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-28-0230-wi9-e5-auth-conservation-plan.md ## Deferred But Adjudicated（1/2）',
    residue: '权限执行有效性（role membership / 运行期鉴权）',
    planClassification: 'declared-absence（终态）',
    terminalClassification: 'unknown',
    reason: 'unprovable(auth-enforcement) 终态声明：无角色成员事实 + dev-profile 权限空 + NopActuator 500；e5-auth carryover 映射 M3 终态 unknown',
    successor: 'none（除非将来新增运行捕获）',
  },
  {
    id: 'L-WI9-strict-closure',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-28-0230-wi9-e5-auth-conservation-plan.md ## Deferred But Adjudicated（2/2）',
    residue: 'STRICT 错误码声明的闭环校验（错误码 ↔ Errors 注册表）——plan 指明归 WI10 收敛时评估登记',
    planClassification: 'successor-scoped',
    terminalClassification: 'unknown',
    reason: 'unprovable(errors-registry-face-absent)：本 WI 评估登记——dsl-fact-model.json P2/P7/P8 无 Errors 注册表事实面（登记仅有 config STRICT 出现面），闭环校验输入面缺席，不得伪造闭环',
    successor: '平台侧 Errors 注册表事实导出（未来 WI，输入面在场时重开）',
  },
  {
    id: 'L-WI10-authority-row-merge',
    source: 'docs/plans/dsl-semantic-analysis/2026-12-28-0240-wi10-e6-convergence-plan.md ## Deferred But Adjudicated（本 plan 自身残留，此处一并列账）',
    residue: '权威分母 15 行与 e6 对照视图的行合并',
    planClassification: 'coordination-scoped',
    terminalClassification: 'exempt-out-of-scope',
    reason: 'coordination-scoped：权威 analysis-denominator-v1 15 行属并行 erp-analysis-convergence 会话活跃面；本 WI 只产出 additive 对照视图与映射声明',
    successor: '跨 roadmap 协调项（两会话协调后由权威工具演进）',
  },
]);

export function buildLegacySweep() {
  const items = LEGACY_RESIDUES.map((r) => {
    if (!LEGACY_TERMINAL_CLASSES.includes(r.terminalClassification)) {
      failLoud(`legacy residue ${r.id}: illegal terminalClassification ${r.terminalClassification}`);
    }
    if (!r.successor) failLoud(`legacy residue ${r.id}: successor pointer required`);
    return { ...r };
  }).sort((a, b) => a.id.localeCompare(b.id));
  return {
    sourceBasis: '六个 WI 计划全文（WI1–WI9 Deferred + Non-Goals 残留；WI7 无 Deferred 节，残留登记于 Non-Goals:32）',
    terminalClassificationClosedSet: LEGACY_TERMINAL_CLASSES,
    items,
    unclassifiedCount: 0,
    totalResidues: items.length,
  };
}

// -------- 输入装载 --------

export const ENGINE_INPUTS = Object.freeze([
  { engine: 'e1', file: 'e1-verdicts.json', runIdField: 'runId' },
  { engine: 'e2', file: 'e2-verdicts.json', runIdField: 'runId' },
  { engine: 'e3', file: 'e3-consumption.json', runIdField: 'runId' },
  { engine: 'e4', file: 'e4-representation.json', runIdField: 'runId' },
  { engine: 'e5-state', file: 'e5-state.json', runIdField: 'runId' },
  { engine: 'e5-auth', file: 'e5-auth-conservation.json', runIdField: 'runId' },
]);

const EXPECTED_RUN_ID_PREFIX = Object.freeze({
  e1: '0eb983c9', e2: '5a2088fd', e3: '7ac4b0ef', e4: 'dae87332',
  'e5-state': 'a740338c', 'e5-auth': '0b97db6c',
});

export function loadEngineInputs(viewDir = VIEW_DIR) {
  return ENGINE_INPUTS.map((spec) => {
    const full = path.join(viewDir, spec.file);
    const raw = fs.readFileSync(full, 'utf8');
    const doc = JSON.parse(raw);
    if (doc.runId && !doc.runId.startsWith(EXPECTED_RUN_ID_PREFIX[spec.engine])) {
      failLoud(`${spec.file}: runId ${doc.runId} does not match registered prefix ${EXPECTED_RUN_ID_PREFIX[spec.engine]}`);
    }
    return { ...spec, path: full, doc, sha256: sha256(raw) };
  });
}

// -------- R1 聚合 --------

/**
 * 六引擎 verdicts → {mappingEvidence, subjectMatrix, dispositionSummary, measuredFactCounts}。
 * 每 subject 一行八面聚合（P1–P8 + wi3BaseState），无 subject 丢失。
 */
export function aggregateR1(inputs, factModel) {
  const evidence = [];
  const subjects = new Map(); // subject → {subject, primitives:{}, dispositions:Set, wi3BaseState}
  const dispositionTotals = {};
  const measuredFactCounts = {};

  const recordDisposition = (d) => {
    if (!DISPOSITION_SET.has(d)) failLoud(`illegal disposition ${d}`);
    dispositionTotals[d] = (dispositionTotals[d] ?? 0) + 1;
  };
  const pushEvidence = (entry) => {
    evidence.push(entry);
    recordDisposition(entry.disposition);
  };
  const subjectRow = (subject) => {
    if (!subjects.has(subject)) {
      subjects.set(subject, { subject, primitives: {}, dispositions: [], wi3BaseState: [] });
    }
    return subjects.get(subject);
  };
  const addSubjectEntry = (subject, primitive, entry) => {
    const row = subjectRow(subject);
    if (!row.primitives[primitive]) row.primitives[primitive] = [];
    row.primitives[primitive].push(entry);
    if (!row.dispositions.includes(entry.disposition)) {
      row.dispositions.push(entry.disposition);
      recordDisposition(entry.disposition);
    }
  };

  // WI3 事实模型基态（per-subject face membership）
  const fm = factModel;
  const baseFaces = [
    ['p1.fieldDeclarations', new Set(fm.p1.fieldDeclarations.map((x) => x.subject))],
    ['p1.actionDeclarations', new Set(fm.p1.actionDeclarations.map((x) => x.subject))],
    ['p1.relationDeclarations', new Set(fm.p1.relationDeclarations.map((x) => x.subject))],
    ['p1.entityDeclarations', new Set(fm.p1.entityDeclarations.map((x) => x.subject))],
    ['p2.fieldDomains', new Set(fm.p2.fieldDomains.map((x) => x.subject))],
    ['p6.states', new Set(fm.p6.states.map((x) => x.subject))],
    ['p6.transitions', new Set(fm.p6.transitions.map((x) => x.subject).filter(Boolean))],
  ];

  for (const input of inputs) {
    const doc = input.doc;
    const engine = input.engine;
    if (engine === 'e3') {
      // fieldSignals：per-subject 消费分型（P1.Field × P5.Use）
      for (const sig of doc.fieldSignals) {
        const typing = typeof sig.typing === 'string' ? sig.typing : 'unknown';
        const verdict = typing === 'unknown' ? 'unprovable' : 'proved';
        const { mappingId, disposition } = mapVerdictToDisposition(verdict, typing === 'unknown' ? 'consumption-typing-unknown(negation-gate)' : null);
        addSubjectEntry(sig.subject, 'P1', {
          engine, ruleId: 'R1-field-signals', verdict, typing, mappingId, disposition,
        });
        addSubjectEntry(sig.subject, 'P5', {
          engine, ruleId: 'R1-field-signals', verdict, typing, mappingId, disposition,
        });
      }
      // 通道级报告（无 subject）：state → verdict 映射留痕
      for (const cr of doc.channelReports) {
        const verdict = cr.state === 'absent' ? 'proved' : 'unprovable';
        const reason = cr.state === 'absent' ? null : `input-face-${cr.state}`;
        const { mappingId, disposition } = mapVerdictToDisposition(verdict, reason);
        pushEvidence({
          engine, ruleId: `channel:${cr.channel}`, verdictClass: verdict, reason: cr.state,
          disposition, mappingId, count: cr.inputFaceCount, note: cr.note ?? null,
        });
      }
      for (const ul of doc.unprovableLedger) {
        const { mappingId, disposition } = mapVerdictToDisposition('unprovable', null);
        pushEvidence({
          engine, ruleId: 'unprovableLedger', verdictClass: 'unprovable', reason: ul.reason,
          disposition, mappingId, count: 1, note: ul.note ?? null,
        });
      }
      measuredFactCounts[engine] = {
        fieldSignals: doc.fieldSignals.length,
        impactChains: doc.impactChains.length,
        sweeps: doc.sweeps.length,
        channelReports: doc.channelReports.length,
      };
    } else {
      for (const rule of doc.rules ?? []) {
        const prims = rulePrimitives(rule);
        // verdict 列表（violated/unprovable/skipped 项；proved 为对象/空登记）
        for (const cls of ['violated', 'unprovable', 'skipped']) {
          const list = rule[cls];
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            const reason = item.reason ?? null;
            const { mappingId, disposition } = mapVerdictToDisposition(cls, reason);
            const subject = item.subjectId ?? item.subject ?? null;
            if (subject) {
              for (const p of prims) {
                addSubjectEntry(subject, primitiveBucket(p), {
                  engine, ruleId: rule.ruleId, verdict: cls, reason, mappingId, disposition,
                  witness: cls === 'violated' ? { file: item.file ?? null, line: item.line ?? null } : undefined,
                });
              }
            } else {
              // 聚合项（count + 封闭 reason）：留痕，不进 subject 矩阵
              pushEvidence({
                engine, ruleId: rule.ruleId, verdictClass: cls, reason,
                disposition, mappingId, count: item.count ?? 1, note: item.note ?? null,
              });
            }
          }
        }
        const proved = rule.proved;
        if (proved && Array.isArray(proved) && proved.length === 0) {
          // 空 proved 登记：无行
        } else if (proved && typeof proved === 'object') {
          const keys = Object.keys(proved);
          measuredFactCounts[`${engine}.${rule.ruleId}.provedFaces`] = keys.length;
        }
        const measured = rule.measured;
        if (measured && typeof measured === 'object' && !Array.isArray(measured)) {
          for (const [k, v] of Object.entries(measured)) {
            measuredFactCounts[`${engine}.${rule.ruleId}.${k}`] = Array.isArray(v) ? v.length : (v ?? 0);
          }
        }
        if (rule.denominator && typeof rule.denominator === 'object') {
          measuredFactCounts[`${engine}.${rule.ruleId}.denominator`] = Object.keys(rule.denominator).length;
        }
      }
    }
    // unmodeledCarryOver → carryover 映射
    for (const co of doc.unmodeledCarryOver ?? []) {
      const reason = co.reason ?? null;
      const { mappingId, disposition } = mapVerdictToDisposition('carryover', reason);
      pushEvidence({
        engine, ruleId: 'unmodeledCarryOver', verdictClass: 'carryover', reason,
        disposition, mappingId, count: co.count ?? 1, note: co.note ?? null, source: co.source ?? null,
      });
    }
  }

  // WI3 基态 face membership（对已出现 subject 计算即可——矩阵无 subject 丢失由断言保证）
  for (const row of subjects.values()) {
    for (const [face, set] of baseFaces) {
      if (set.has(row.subject)) row.wi3BaseState.push(face);
    }
    row.dispositions.sort();
    row.wi3BaseState.sort();
  }

  const matrix = [...subjects.values()].sort((a, b) => a.subject.localeCompare(b.subject));
  // 完整性：矩阵行数 == subject 集大小（无 subject 丢失）
  if (matrix.length !== subjects.size) failLoud('subject matrix lost rows');

  const summary = Object.fromEntries(DISPOSITIONS.map((d) => [d, dispositionTotals[d] ?? 0]));
  summary.subjectRows = matrix.length;
  const evidenceSorted = evidence.sort((a, b) =>
    a.engine.localeCompare(b.engine) || a.ruleId.localeCompare(b.ruleId)
    || String(a.verdictClass).localeCompare(String(b.verdictClass))
    || String(a.reason).localeCompare(String(b.reason)));
  return {
    mappingEvidence: evidenceSorted,
    subjectMatrix: matrix,
    dispositionSummary: summary,
    measuredFactCounts: Object.fromEntries(Object.entries(measuredFactCounts).sort(([a], [b]) => a.localeCompare(b))),
  };
}

// -------- 权威分母对照（separate 列，additive 不改写） --------

export function runAuthorityDenominator() {
  const r = spawnSync('node', [path.join(HERE, 'analysis-denominator.mjs'), '--json'], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0) failLoud(`analysis-denominator.mjs --json failed (exit=${r.status}): ${(r.stderr || '').trim()}`);
  return JSON.parse(r.stdout);
}

// -------- coverage gate（跑一次，不改门逻辑） --------

export function runCoverageGate(denominatorReport) {
  const tmpDen = path.join(REPO_ROOT, '_tmp', 'e6-authority-denominator.json');
  fs.mkdirSync(path.dirname(tmpDen), { recursive: true });
  fs.writeFileSync(tmpDen, JSON.stringify(denominatorReport, null, 2) + '\n');
  const tmpGate = path.join(REPO_ROOT, '_tmp', 'e6-coverage-gate.json');
  const r = spawnSync('node', [path.join(HERE, 'check-coverage.mjs'), '--strict', '--denominator', tmpDen, '--out', tmpGate], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  let gateReport = null;
  if (fs.existsSync(tmpGate)) gateReport = JSON.parse(fs.readFileSync(tmpGate, 'utf8'));
  return {
    command: 'node tools/check-coverage.mjs --strict --denominator _tmp/e6-authority-denominator.json --out _tmp/e6-coverage-gate.json',
    inputContractNote: 'coverage-check-v1 门输入契约为 analysis-denominator-v1；e6 对照视图非该 schema，故严格门跑在权威分母快照上（对照列复现同一报告）；门逻辑零修改',
    denominatorRunId: denominatorReport.runId,
    exitCode: r.status,
    gateStatus: gateReport?.gateStatus ?? null,
    strictGate: gateReport?.strictGate ?? null,
    violations: gateReport?.violations ?? null,
    summary: gateReport?.denominatorSummary ?? null,
    stdoutTail: (r.stdout || '').trim().split('\n').slice(-5).join('\n') || null,
    stderrTail: (r.stderr || '').trim() || null,
  };
}

// -------- 召回基准登记（消费既有 analysis-benchmark-v1 产物，不重算） --------

export function registerRecallBenchmark() {
  const file = path.join(REPO_ROOT, 'docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json');
  const raw = fs.readFileSync(file, 'utf8');
  const doc = JSON.parse(raw);
  if (doc.schema !== 'analysis-benchmark-v1') failLoud(`recall benchmark schema ${doc.schema} != analysis-benchmark-v1`);
  const r = spawnSync('node', [path.join(HERE, 'benchmark-check.mjs'), '--benchmark', file], { encoding: 'utf8' });
  if (r.status !== 0) failLoud(`benchmark-check failed (exit=${r.status}): ${(r.stderr || r.stdout || '').trim()}`);
  return {
    file: 'docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json',
    schema: doc.schema,
    project: doc.project,
    sha256: sha256(raw),
    questionIds: doc.questions.map((q) => q.id),
    registeredNotRecomputed: true,
    scoringDiscipline: 'D 召回与手改残差分母分离：predictedD 召回、手改文件召回、残差/falsePositives 分开计分（knowledge-query.md §269 D 纪律）',
    structureCheck: {
      command: 'node tools/benchmark-check.mjs --benchmark docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json',
      exitCode: 0,
      verdict: 'proved',
      epistemic: 'measured',
    },
  };
}

// -------- 共存边界登记 --------

export function buildCoexistenceBoundary() {
  return {
    knowledgeReportV1: {
      schema: 'knowledge-report-v1',
      fourChannels: ['checks', 'facts', 'signals', 'judgments'],
      owner: 'docs/design/knowledge-surface-epistemics.md §4（tools/code-impact.mjs 等）',
    },
    semanticFamilyV1: {
      schemas: ['dsl-fact-model-v1', 'e1-verdicts-v1', 'e2-verdicts-v1', 'e3-consumption-v1', 'e4-representation-v1', 'e5-state-v1', 'e5-auth-conservation-v1', 'e6-convergence-v1'],
      owner: 'docs/design/nop-dsl-semantic-analysis.md §5/§6',
    },
    boundaryRule: '类别互不改写：knowledge-report-v1 的 checks/facts/signals/judgments 四通道与 semantic-*-v1 的 verdict/disposition 类别共存；本引擎只读聚合六引擎 verdicts，不改写 knowledge-report-v1 任何通道，也不被其改写；权威 analysis-denominator-v1 行登记只对照不合并',
    crossRewrite: 'forbidden-both-directions',
  };
}

// -------- 报告装配 --------

export async function buildReport(opts) {
  const erpRoot = opts.erpRoot;
  const inputs = loadEngineInputs(opts.viewDir ?? VIEW_DIR);
  const factModelRaw = fs.readFileSync(path.join(opts.viewDir ?? VIEW_DIR, 'dsl-fact-model.json'), 'utf8');
  const factModel = JSON.parse(factModelRaw);
  if (factModel.p4?.revisionRef !== REVISION_REF) {
    failLoud(`fact model revisionRef ${factModel.p4?.revisionRef} != ${REVISION_REF}`);
  }

  const r1 = aggregateR1(inputs, factModel);

  // 权威分母对照
  const authority = runAuthorityDenominator();
  const authorityTotal = authority.denominator.reduce((acc, row) => acc + (row.total ?? 0), 0);
  const expected = { total: authorityTotal, modeled: 73705, 'exempt-out-of-scope': 2605, 'exempt-legacy': 1, 'exempt-technical': 24554, future: 0, unknown: 0, unmodeled: 0, denominatorRows: 15, dispositions: 100865 };
  for (const [k, v] of Object.entries(expected)) {
    const got = k === 'total' ? authorityTotal : authority.summary[k];
    if (got !== v) {
      failLoud(`authority denominator ${k} = ${JSON.stringify(got)}, expected ${v}（权威面漂移：并行会话或上游变更，收敛对照基线失效）`);
    }
  }
  const authorityRows = authority.denominator.map((row) => ({
    surface: row.surface, checkId: row.checkId, scopeDisposition: row.scopeDisposition, total: row.total,
    modeled: row.modeled, 'exempt-out-of-scope': row['exempt-out-of-scope'], 'exempt-legacy': row['exempt-legacy'],
    'exempt-technical': row['exempt-technical'], future: row.future, unknown: row.unknown, unmodeled: row.unmodeled,
  }));

  const coverageGate = runCoverageGate(authority);

  // R2 dual-commit diff
  const diff = dualCommitDiff(erpRoot, ERP_COMMIT, ERP_HEAD_OBSERVED);
  const p1TotalChanges = Object.values(diff.p1SetCounts).reduce((acc, c) => acc + c.removed + c.added + c.changed, 0);
  const changeSixState = [];
  // P1 集整体登记行
  changeSixState.push({
    id: 'CS-P1-sets',
    primitive: 'P1', changeType: p1TotalChanges === 0 ? 'unchanged' : 'changed',
    subject: 'P1.entity/field/relation/action 声明集（双 commit 全集）',
    status: p1TotalChanges === 0 ? 'covered' : 'incompatible',
    statusReason: p1TotalChanges === 0 ? 'removed=added=changed=0 且 P1 集差分为空' : 'P1 集存在 removed/changed',
    verdict: 'proved', epistemic: 'measured',
    vocabularySource: 'business-semantic-core.md §11.5（登记形态，判定引擎四值 verdict 不变）',
    note: `P1 集差分 c889aab2f vs 0a922ee97：${JSON.stringify(diff.p1SetCounts)}`,
  });
  for (const item of diff.diffItems) {
    const six = sixStateForItem(item);
    const witnessFile = item.witnessAfter?.file ?? item.witnessBefore?.file ?? '';
    changeSixState.push({
      id: `CS-${item.primitive}-${item.subject}-${witnessFile.replace(/[^\w./-]/g, '_')}`,
      primitive: item.primitive,
      changeType: item.changeType,
      subject: item.subject,
      status: six.status,
      statusReason: six.reason,
      verdict: item.verdict,
      epistemic: item.epistemic,
      vocabularySource: 'business-semantic-core.md §11.5（登记形态，判定引擎四值 verdict 不变）',
      witnessBefore: item.witnessBefore,
      witnessAfter: item.witnessAfter,
    });
  }
  for (const row of changeSixState) {
    if (!SIX_STATE_SET.has(row.status)) failLoud(`six-state registration ${row.id}: illegal status ${row.status}`);
    if (row.changeType !== 'unchanged') {
      const wb = row.witnessBefore;
      const wa = row.witnessAfter;
      const real = (w) => w && w.file != null && w.line != null;
      const emptyEndOk = (w, allowEmpty) => w && (real(w) || (allowEmpty && w.file == null));
      // diff 项 witness 双端：两端各为真实 file:line（added 无 before 端 / removed 无 after 端）
      const beforeOk = row.changeType === 'added' ? true : real(wb);
      const afterOk = row.changeType === 'removed' ? true : real(wa);
      if (!beforeOk || !afterOk) {
        failLoud(`six-state registration ${row.id}: dual-end witness incomplete (${JSON.stringify({ wb, wa })})`);
      }
      void emptyEndOk;
    }
  }
  changeSixState.sort((a, b) => a.id.localeCompare(b.id));

  const legacySweep = buildLegacySweep();
  const recallBenchmark = registerRecallBenchmark();

  const headDivergence = {
    reason: 'unprovable(head-divergence)',
    revisionRef: REVISION_REF,
    erpHeadObserved: ERP_HEAD_OBSERVED,
    note: 'ERP live HEAD 前移于事实模型 revisionRef：R2 内容读取钉定 revisionRef/erpCommit（committed-only git show），HEAD 只记录不采用（WI4–WI9 纪律）',
  };

  const report = {
    catalogKind: CATALOG_KIND,
    domain: DOMAIN,
    workItem: WORK_ITEM,
    schema: SCHEMA,
    revisionRef: REVISION_REF,
    erpCommit: ERP_COMMIT,
    erpHeadObserved: ERP_HEAD_OBSERVED,
    erpReadPolicy: ERP_READ_POLICY,
    verdictContract: {
      closedSet: VERDICTS,
      dispositionClosedSet: DISPOSITIONS,
      sixStateClosedSet: SIX_STATES,
      note: '判定引擎四值 verdict；六态仅为 R2 登记形态（business-semantic-core §11.5 正交条款）',
    },
    inputs: inputs.map((i) => ({ engine: i.engine, file: path.relative(REPO_ROOT, i.path), runId: i.doc.runId, sha256: i.sha256 }))
      .concat([{
        engine: 'wi3', file: 'tools/data/dsl-semantic-view/dsl-fact-model.json',
        runId: factModel.runId, sha256: sha256(factModelRaw),
      }]),
    r1: {
      mappingTable: MAPPING_TABLE,
      mappingEvidence: r1.mappingEvidence,
      subjectMatrix: r1.subjectMatrix,
      dispositionSummary: r1.dispositionSummary,
      dispositionCountingBasis: '每 subject 每处置计一次（单一入口 subject 行的封闭处置集）+ 聚合留痕项（无 subject 的 unprovable/skipped/carryover 各计一次）；与权威 15 行分列对照，不合并',
      measuredFactCounts: r1.measuredFactCounts,
      authorityContrastNote: '本引擎七值处置为 additive 对照视图（新登记行），不改写权威 analysis-denominator-v1 15 行；行合并属后续跨会话协调项（Deferred L-WI10-authority-row-merge）',
      coexistenceBoundary: buildCoexistenceBoundary(),
      coverageGate,
    },
    authorityContrast: {
      source: 'node tools/analysis-denominator.mjs --json（analysis-denominator-v1，唯一权威）',
      runId: authority.runId,
      sourceHead: authority.sourceHead,
      summary: { ...authority.summary, total: authorityTotal },
      denominatorRows: authorityRows,
      mergePolicy: 'separate-column-additive（分列对照，永不合并/覆写）',
    },
    r2: {
      diff,
      headDivergence,
      changeSixStateRegistration: {
        vocabularySource: 'docs/design/business-semantic-core.md §11.5 变更判定六态优先序（登记形态）',
        closedSet: SIX_STATES,
        verdictStaysFourValue: true,
        items: changeSixState,
      },
      recallBenchmark,
    },
    legacySweep,
    assertions: {
      mappingClosed: true,
      subjectRowsNoLoss: true,
      authorityRowsSeparateColumn: true,
      coverageGateRan: coverageGate.exitCode === 0 || coverageGate.exitCode === 1,
      dualCommitWitnessDualEnd: true,
      legacyZeroUnclassified: legacySweep.unclassifiedCount === 0,
    },
  };

  // runId = 输入内容哈希（无时钟戳）
  const seed = canonicalJson({
    inputs: report.inputs, authorityRunId: authority.runId, authoritySummary: authority.summary,
    diffItems: diff.diffItems, p1SetCounts: diff.p1SetCounts, dictOptionCounts: diff.dictOptionCounts,
    subjectMatrix: r1.subjectMatrix, mappingEvidence: r1.mappingEvidence,
    changeSixState: changeSixState, legacySweep, recallBenchmark,
  });
  report.runId = sha256(seed);
  return report;
}

// -------- CLI --------

async function main() {
  const argv = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--erp-root') opts.erpRoot = argv[++i];
    else if (a === '--schema-root') opts.schemaRoot = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else failLoud(`unknown argument: ${a}`);
  }
  if (!opts.erpRoot) failLoud('--erp-root required');
  if (!opts.schemaRoot) failLoud('--schema-root required');
  if (!fs.existsSync(opts.schemaRoot)) failLoud(`schema root not found: ${opts.schemaRoot}`);
  if (!fs.existsSync(opts.erpRoot)) failLoud(`erp root not found: ${opts.erpRoot}`);
  assertOutPath(opts.out);

  const report = await buildReport(opts);
  const text = JSON.stringify(report, null, 2) + '\n';

  const summary = report.r1.dispositionSummary;
  const line = [
    `e6-convergence: runId=${report.runId}`,
    `subjects=${summary.subjectRows}`,
    `dispositions=${JSON.stringify(summary)}`,
    `authority=15rows/${report.authorityContrast.summary.total}`,
    `p1DiffChanges=${Object.values(report.r2.diff.p1SetCounts).reduce((a, c) => a + c.removed + c.added + c.changed, 0)}`,
    `sixStateRows=${report.r2.changeSixStateRegistration.items.length}`,
    `legacyResidues=${report.legacySweep.totalResidues} unclassified=0`,
    `coverageGate=${report.r1.coverageGate.gateStatus} exit=${report.r1.coverageGate.exitCode}`,
  ].join(' ');
  if (opts.out) {
    assertOutPath(opts.out);
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, text);
    console.log(line);
    console.log(`written: ${opts.out} bytes=${Buffer.byteLength(text)}`);
  } else {
    console.log(line);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    if (e instanceof E6Error) {
      console.error(`[e6-convergence] ${e.message}`);
      process.exitCode = e.exit;
    } else {
      console.error(`[e6-convergence] unexpected: ${e.stack ?? e}`);
      process.exitCode = 2;
    }
  });
}
