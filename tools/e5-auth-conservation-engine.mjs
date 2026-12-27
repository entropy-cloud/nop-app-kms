#!/usr/bin/env node
/**
 * e5-auth-conservation-engine.mjs — E5 权限暴露三向 join + 业务守恒判定引擎（M4-WI9，只读，确定性）。
 *
 * 设计基准：docs/design/nop-dsl-semantic-analysis.md §5 E5 第三条 (输入原语, 泛型算法, 输出四值判定)
 * 与 §6 判定与证据契约；plan docs/plans/dsl-semantic-analysis/2026-12-28-0230-wi9-e5-auth-conservation-plan.md。
 *
 * 两条规则（输入原语 → 泛型算法 → 四值 verdict）：
 *   R1 权限声明↔暴露↔执行证据三向 join (P7.Grant/Restrict/Exposure × P7.AuthCheck × runtime sitemap)：
 *       集合差分四方：xbiz `<auth permissions>` grant 面（p7.grants 字符串形态）↔ action-auth FNPT
 *       grant/exposure 面（p7.grants 数组形态 / p7.exposures surface `FNPT:<Entity>:<perm>`）↔ sitemap
 *       资源面（committed *.action-auth.xml `<resource>` raw face + analyzed/erp-runtime 合并权威
 *       nodeCount=515 / pageResources=345）。violated 方向（封闭三向，witness 可重放）：
 *         - unregistered-permission：xbiz grant (Entity:perm) 既无 FNPT exposure 面（同 Entity:perm）
 *           也无 sitemap 资源面（同 Entity 前缀资源）；
 *         - orphan-resource：sitemap FLUX 页面资源（id `<Entity>-main` / url `/pages/<Entity>/`）
 *           无任何形态 grant（xbiz 或 FNPT）；
 *         - exposure-without-grant：FNPT exposure (Entity:perm) 无 xbiz grant（同 Entity:perm，字面）。
 *       权限名匹配 STRICT 字面（无别名推断，closed-loop 归 WI10）。执行落地一律终态
 *       unprovable(auth-enforcement)（dev-profile 权限空 + NopActuator 500，无运行证据；
 *       声明齐备绝不冒充已授权）。`.action-auth.xml`/`.data-auth.xml` 声明面与 xmeta `<prop><auth>`
 *       声明面如实测量（no-hit 不推 absent）。`feat:featId` 绑定与 config STRICT 错误码字面登记
 *       （P8 局部分母，闭环校验 successor-scoped WI10）。restricts=0 如实留痕。角色-权限有效性
 *       （role membership）declared-absence 终态（无角色成员事实，Non-Goals）。
 *   R2 守恒与封闭性判定 (P2.Domain × P1 × P4)：
 *       - 凭证模板静态借贷平衡：DC_DIRECTION 多集按 AMOUNT_KEY 配对（语义对齐 MC-09：token=trim+upper，
 *         dict erp-fin/dc-direction 为方向权威；invalid > vacuous > unproven > balanced 前序；
 *         空行集 vacuous，单侧/双侧空 multiset unproven，等 multiset balanced）。停用模板
 *         IS_ACTIVE=false → exempt-legacy 候选处置登记（不判 violated）；终判尊重 MC-09 权威——
 *         消费 analyzed/erp-model/consistency-report.json MC-09 findings/perTemplate 对账留痕，
 *         分歧登记 issue 不覆盖（pinned c889aab2f 与 MC-09 live-tree 口径漂移属预期，WI24 先例）。
 *       - BOM 引用闭环：_init-data erp_mfg_bom(_line) CSV 建图（head.product_id ← line.material_id），
 *         环检测（有环 = violated witness）；对账 MC-08 boms/lines/nodes/edges/cycles。
 *       - seed 字面量入域：全部 _init-data CSV 列头（camelCase 化）∈ P1.Field 声明集（表名→实体短名
 *         精确单命中解析；零命中/多命中 unprovable，no-hit 不推 absent）；dict 绑定列（p2.fieldDomains.dict
 *         → committed dict.yaml options）行字面量 ∈ 域（出域 violated witness 按 (csv,列) 聚合）。
 *       - 跨方言 DDL 一致性：复用 WI4 e1-verdicts.json R4 产物对账（不重扫 DDL）。
 *       - config 56 zero-consumer key 字面登记（check-config-keys 权威 verdict 不重写）。
 *
 * MC-08/MC-09 与 check-config-keys 为既定权威；本引擎只对账登记（§6.5），不复制注册表、不洗数。
 *
 * 判定契约（§6）：四值封闭 verdict proved|violated|unprovable|skipped；violated 必带可重放 witness
 * {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness；epistemic 封闭
 * 四类 measured|heuristic|judged|proved；no-hit 不推 absent。
 *
 * ERP 读取：committed-only，钉定 --erp-commit（默认 c889aab2f），全部内容经 git show/ls-tree；
 * 记录 erpHeadObserved（只记录不采用），与 revisionRef 不同则登记 unprovable(head-divergence)
 * （WI4-WI8 先例）。analyzed/ 只读。输出仅 tools/data/dsl-semantic-view/ 或 _tmp/；
 * `--out` 含 `analyzed` 路径段拒绝（exit 2，零写入）。
 *
 * 确定性：键排序（stableStringify）、无时钟戳、runId = 输入内容哈希、同输入重跑逐字节一致。
 *
 * CLI:
 *   node tools/e5-auth-conservation-engine.mjs --erp-root <dir> --schema-root <dir> --out <file>
 *     [--erp-commit <sha>]
 *
 * 零依赖，Node >= 25。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertOutputPathAllowed } from './xdef-metamodel.mjs';
import { DEFAULT_ERP_COMMIT, stableStringify } from './xtend-merge.mjs';
import { GitErpSource } from './e1-declaration-engine.mjs';
import { parseXmlLoose } from './xml-loose.mjs';
import { collectDictOptions } from './e5-state-engine.mjs';

export const E5_AUTH_VERDICTS_KIND = 'e5-auth-conservation-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M4-WI9';
export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const EPISTEMIC_CLOSED = Object.freeze(['measured', 'heuristic', 'judged', 'proved']);

const PROGRAM = 'e5-auth-conservation-engine';

const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const fail = (msg, { exitCode = 1 } = {}) => {
  process.stderr.write(`${PROGRAM}: ${msg}\n`);
  process.exit(exitCode);
};

const compareUtf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const lineOf = (content, index) => {
  let line = 1;
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
};

const witness = (subjectId, file, line, model, trace) => ({ model, subjectId, trace, file, line });

const byKey = (a, b) => {
  const ka = `${a.subjectId}|${a.file}|${String(a.line).padStart(8)}|${a.model ?? ''}`;
  const kb = `${b.subjectId}|${b.file}|${String(b.line).padStart(8)}|${b.model ?? ''}`;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

const sortedUnique = (xs) => [...new Set(xs)].sort(compareUtf8);

// -------- verdict 纪律（e1-e5 范式） --------

function assertVerdictDiscipline(entry) {
  for (const w of entry.violated) {
    for (const k of ['subjectId', 'file', 'line', 'model']) {
      if (w[k] === undefined || w[k] === null) {
        throw new Error(`${entry.ruleId}: violated witness missing ${k}: ${stableStringify(w)}`);
      }
    }
    if (!Number.isInteger(w.line) || w.line < 1) {
      throw new Error(`${entry.ruleId}: witness line must be a positive integer`);
    }
    if (w.trace === undefined || w.trace === null || String(w.trace) === '') {
      throw new Error(`${entry.ruleId}: violated witness missing replayable trace`);
    }
  }
  for (const bucket of ['unprovable', 'skipped']) {
    for (const u of entry[bucket]) {
      if (!u.reason || typeof u.reason !== 'string') {
        throw new Error(`${entry.ruleId}: ${bucket} entry missing closed reason`);
      }
      for (const k of ['subjectId', 'file', 'line', 'trace']) {
        if (u[k] !== undefined) throw new Error(`${entry.ruleId}: ${bucket} entry must not carry ${k}`);
      }
    }
  }
  if (!VERDICTS.includes(entry.verdict)) throw new Error(`${entry.ruleId}: illegal verdict ${entry.verdict}`);
  if (!EPISTEMIC_CLOSED.includes(entry.epistemic)) throw new Error(`${entry.ruleId}: illegal epistemic ${entry.epistemic}`);
}

function aggregateVerdict(entry) {
  entry.verdict = entry.violated.length > 0 ? 'violated'
    : entry.unprovable.length > 0 ? 'unprovable'
      : entry.skipped.length > 0 ? 'skipped' : 'proved';
  return entry;
}

function newRule(ruleId, title, epistemic) {
  return {
    ruleId, title, epistemic,
    verdict: null,
    violated: [],
    unprovable: [],
    skipped: [],
    denominator: {},
    measured: {},
    notes: [],
  };
}

function addUnprovable(entry, reason, note) {
  const hit = entry.unprovable.find((u) => u.reason === reason);
  if (hit) { hit.count++; if (note && !hit.notes.includes(note)) hit.notes.push(note); }
  else entry.unprovable.push({ reason, count: 1, notes: note ? [note] : [] });
}

function addSkipped(entry, reason, note) {
  const hit = entry.skipped.find((s) => s.reason === reason);
  if (hit) { hit.count++; if (note && !hit.notes.includes(note)) hit.notes.push(note); }
  else entry.skipped.push({ reason, count: 1, notes: note ? [note] : [] });
}

function finalizeRules(rules) {
  for (const e of rules) {
    e.violated.sort(byKey);
    e.unprovable.sort((a, b) => compareUtf8(a.reason, b.reason));
    e.skipped.sort((a, b) => compareUtf8(a.reason, b.reason));
    aggregateVerdict(e);
    assertVerdictDiscipline(e);
  }
  for (const e of rules) {
    e.unprovable = e.unprovable.map((u) => ({ reason: u.reason, count: u.count, notes: [...u.notes].sort(compareUtf8) }));
    e.skipped = e.skipped.map((s) => ({ reason: s.reason, count: s.count, notes: [...s.notes].sort(compareUtf8) }));
  }
}

// -------- 字面解析原语（导出供夹具测试） --------

/** parseCsvRows(text) — RFC4180 子集：双引号转义、CRLF、末行无换行。确定性。 */
export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const endRow = () => {
    row.push(field);
    field = '';
    if (row.length > 1 || (row[0] ?? '') !== '') rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else field += c;
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/** parseSeedCsv(text) — 表头 + 行（line 为 1-based 物理行号，表头=1）。 */
export function parseSeedCsv(text) {
  const rows = parseCsvRows(text);
  if (rows.length === 0) return { header: [], dataRows: [] };
  return {
    header: rows[0],
    dataRows: rows.slice(1).map((r, i) => ({ line: i + 2, cells: r })),
  };
}

export const columnToField = (col) => String(col).trim().toLowerCase()
  .replace(/_([a-z0-9])/g, (m, x) => x.toUpperCase());

export const tableNameToEntityShort = (table) => String(table).trim()
  .split('_').filter(Boolean)
  .map((s) => s[0].toUpperCase() + s.slice(1).toLowerCase())
  .join('');

const walkXml = (node, visit) => {
  visit(node);
  for (const c of node.elements()) walkXml(c, visit);
};

/**
 * parseActionAuthResources(text) — committed `<auth>` site → resource 声明面（raw，未合并 xtend）。
 * 返回 { resources:[{id,url,component,resourceType,roles,removed,line}] }；
 * `x:override="remove"` 资源标 removed=true（合并权威面归 analyzed/erp-runtime/sitemap-summary.json）。
 */
export function parseActionAuthResources(text) {
  const root = parseXmlLoose(text);
  const resources = [];
  walkXml(root, (el) => {
    if (el.tag !== 'resource') return;
    resources.push({
      id: el.attr('id') ?? null,
      url: el.attr('url') ?? null,
      component: el.attr('component') ?? null,
      resourceType: el.attr('resourceType') ?? null,
      roles: el.attr('roles') ?? null,
      removed: el.attr('x:override') === 'remove',
      line: el.line ?? 1,
    });
  });
  return { resources };
}

/**
 * collectViewMutations(viewText) — view.xml `@mutation:<Entity>__<action>` UI 按钮暴露面（字面）。
 * 返回 [{entity, action, line}]（逐出现处，含 file 由调用方补）。
 */
export function collectViewMutations(viewText) {
  const out = [];
  const re = /@mutation:([A-Za-z0-9_]+)__([A-Za-z0-9_]+)/g;
  for (const m of viewText.matchAll(re)) out.push({ entity: m[1], action: m[2], line: lineOf(viewText, m.index) });
  return out;
}

const findLine = (text, re) => {
  const m = text.match(re);
  return m ? lineOf(text, m.index) : 1;
};

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** multisetPairState(debitTokens, creditTokens) — MC-09 同族配对语义（token trim+upper 排序比较）。 */
export function multisetPairState(debitTokens, creditTokens) {
  const d = debitTokens.map((t) => String(t).trim().toUpperCase()).sort();
  const c = creditTokens.map((t) => String(t).trim().toUpperCase()).sort();
  if (d.length === 0 && c.length === 0) return 'both-empty';
  const equal = d.length === c.length && d.every((v, i) => v === c[i]);
  return equal ? 'balanced' : 'one-sided';
}

const RESOURCE_ENTITY_ID_RE = /^([A-Za-z][A-Za-z0-9_]+)-main$/;
const RESOURCE_ENTITY_URL_RE = /\/pages\/([A-Za-z][A-Za-z0-9_]+)\//;

/** sitemap 资源 → 实体短名（id `<Entity>-main` 优先，url `/pages/<Entity>/` 兜底）。 */
function sitemapEntityShort(r) {
  const byId = r.id ? RESOURCE_ENTITY_ID_RE.exec(r.id) : null;
  if (byId) return byId[1];
  const byUrl = r.url ? RESOURCE_ENTITY_URL_RE.exec(r.url) : null;
  return byUrl ? byUrl[1] : null;
}

/**
 * buildE5AuthConservation({ erp, erpCommit, erpHeadObserved, factModel, consistencyReport,
 *                           runtimeAnalysis, sitemapSummary, configKeys, e1Verdicts })
 * — 纯构建（IO 之外无副作用），确定性。
 */
export function buildE5AuthConservation({
  erp, erpCommit, erpHeadObserved, factModel, consistencyReport, runtimeAnalysis, sitemapSummary, configKeys, e1Verdicts,
}) {
  const revisionRef = erpCommit ?? DEFAULT_ERP_COMMIT;

  // ---- committed 文件面 ----
  const allFiles = erp.listFiles();
  const actionAuthPaths = allFiles.filter((p) => p.endsWith('.action-auth.xml')).sort(compareUtf8);
  const dataAuthPaths = allFiles.filter((p) => p.endsWith('.data-auth.xml')).sort(compareUtf8);
  const viewPaths = allFiles.filter((p) => p.endsWith('.view.xml') && p.includes('/_vfs/')).sort(compareUtf8);
  const xmetaPaths = allFiles.filter((p) => p.endsWith('.xmeta') && p.includes('/_vfs/')).sort(compareUtf8);
  const xbizPaths = allFiles.filter((p) => p.endsWith('.xbiz') && p.includes('/_vfs/')).sort(compareUtf8);
  const initDataPaths = allFiles.filter((p) => p.includes('/_init-data/') && p.endsWith('.csv')).sort(compareUtf8);
  const initDataOtherPaths = allFiles.filter((p) => p.includes('/_init-data/') && !p.endsWith('.csv')).sort(compareUtf8);

  const committedHashes = {};
  const read = (p) => {
    const text = erp.read(p);
    committedHashes[p] = sha256Hex(text);
    return text;
  };

  // ---- vpath（去 _vfs 前缀）→ committed 全路径 ----
  const vpathToFull = new Map();
  for (const p of allFiles) {
    const i = p.indexOf('/_vfs/');
    if (i >= 0) vpathToFull.set(p.slice(i + 6), p);
  }
  const fullOfVpath = (declaredIn) => {
    const v = String(declaredIn ?? '').replace(/^vfs:/, '');
    return vpathToFull.get(v) ?? null;
  };

  // ---- 事实模型索引 ----
  const grants = factModel.p7?.grants ?? [];
  const exposures = factModel.p7?.exposures ?? [];
  const restricts = factModel.p7?.restricts ?? [];
  const enforcementEvidence = factModel.p7?.enforcementEvidence ?? null;
  const fieldDeclarations = factModel.p1?.fieldDeclarations ?? [];
  const fieldSubjects = new Set(fieldDeclarations.map((f) => f.subject));
  const fieldsByFqcn = new Map();
  for (const f of fieldDeclarations) {
    const m = String(f.subject ?? '').match(/^entity:(.+)\.field:([A-Za-z0-9_]+)$/);
    if (!m) continue;
    const fqcn = m[1];
    if (!fieldsByFqcn.has(fqcn)) fieldsByFqcn.set(fqcn, new Set());
    fieldsByFqcn.get(fqcn).add(m[2]);
  }
  const fqcnByShort = new Map();
  for (const fqcn of fieldsByFqcn.keys()) {
    const short = fqcn.split('.').pop() ?? fqcn;
    if (!fqcnByShort.has(short)) fqcnByShort.set(short, []);
    fqcnByShort.get(short).push(fqcn);
  }
  const fieldDomainsBySubject = new Map((factModel.p2?.fieldDomains ?? []).map((d) => [d.subject, d]));

  // P7 grant 面：字符串形态 = xbiz <auth permissions>；数组形态 = action-auth FNPT 节点
  const xbizGrants = grants.filter((g) => typeof g.principalOrPermission === 'string');
  const fnptGrants = grants.filter((g) => Array.isArray(g.principalOrPermission));
  const xbizGrantPairs = new Map(); // `${entityShort}:${perm}` → grant
  const xbizGrantEntities = new Set();
  for (const g of xbizGrants) {
    const perm = String(g.principalOrPermission);
    const i = perm.indexOf(':');
    const entityShort = i > 0 ? perm.slice(0, i) : perm;
    xbizGrantPairs.set(`${entityShort}:${i > 0 ? perm.slice(i + 1) : ''}`, g);
    xbizGrantEntities.add(entityShort);
  }
  const fnptExposurePairs = new Set(); // `EntityShort:perm`（exposures FNPT surface）
  const fnptExposureEntities = new Set();
  for (const e of exposures) {
    const parts = String(e.surface ?? '').split(':');
    if (parts.length >= 3 && parts[0] === 'FNPT') {
      fnptExposurePairs.add(`${parts[parts.length - 2]}:${parts[parts.length - 1]}`);
      fnptExposureEntities.add(parts[parts.length - 2]);
    }
  }

  // ---- committed action-auth resource 面 ----
  const authResourceById = new Map(); // resourceId → {file, line, ...}
  const authResourcesRaw = [];
  for (const p of actionAuthPaths) {
    const { resources } = parseActionAuthResources(read(p));
    for (const r of resources) {
      authResourcesRaw.push({ file: p, ...r });
      if (r.id && !r.removed && !authResourceById.has(r.id)) authResourceById.set(r.id, { file: p, ...r });
    }
  }
  const dataAuthFaces = dataAuthPaths.map((p) => {
    const text = read(p);
    const root = parseXmlLoose(text);
    let entries = 0;
    walkXml(root, (el) => { if (el.tag === 'resource' || el.tag === 'row-auth' || el.tag === 'auth') entries++; });
    return { file: p, rootTag: root.tag, entries, hasGenExtends: /x:gen-extends/.test(text) };
  });

  // ---- sitemap 合并权威面（analyzed/erp-runtime/sitemap-summary.json，只读转录） ----
  const sitemapResources = Array.isArray(sitemapSummary?.resources) ? sitemapSummary.resources : [];
  const sitemapNodeCount = Number(sitemapSummary?.nodeCount ?? 0);
  const sitemapEntityShorts = new Set();
  for (const r of sitemapResources) {
    const s = sitemapEntityShort(r);
    if (s) sitemapEntityShorts.add(s);
  }
  // committed raw resource ids 也作为 grant 可达面证据（x:extends 合并前的本文件声明层）
  const rawResourceEntityShorts = new Set();
  for (const r of authResourcesRaw) {
    if (r.removed) continue;
    const s = r.id ? RESOURCE_ENTITY_ID_RE.exec(r.id) : null;
    if (s) rawResourceEntityShorts.add(s[1]);
  }

  // ---- committed view 按钮暴露面 ----
  const viewMutations = [];
  for (const p of viewPaths) {
    for (const m of collectViewMutations(read(p))) viewMutations.push({ file: p, ...m });
  }
  const viewMutationEntities = new Set(viewMutations.map((m) => m.entity));

  // ---- xmeta <auth> 声明面 + feat:featId 绑定（如实测量，no-hit 不推 absent） ----
  let xmetaAuthFiles = 0;
  let xmetaAuthProps = 0;
  const featBindings = new Map(); // featId → [vpaths]
  const FEAT_RE = /feat:featId="([^"]+)"/g;
  const scanFeat = (vpathKey, text) => {
    for (const m of text.matchAll(FEAT_RE)) {
      const id = m[1];
      if (!featBindings.has(id)) featBindings.set(id, []);
      const arr = featBindings.get(id);
      if (!arr.includes(vpathKey)) arr.push(vpathKey);
    }
  };
  for (const p of xmetaPaths) {
    const text = read(p);
    const n = (text.match(/<auth\b/g) ?? []).length;
    if (n > 0) { xmetaAuthFiles++; xmetaAuthProps += n; }
    scanFeat(p.replace(/.*\/_vfs\//, ''), text);
  }
  for (const p of xbizPaths) scanFeat(p.replace(/.*\/_vfs\//, ''), read(p));

  // =================================================================
  // R1 — 权限声明↔暴露↔执行证据三向 join
  // =================================================================

  const r1 = newRule(
    'R1-auth-three-way-join',
    'P7.Grant/Restrict/Exposure × P7.AuthCheck × runtime sitemap 声明↔暴露↔执行证据三向 join（STRICT 字面集合差分）',
    'measured',
  );

  // 方向 1：unregistered-permission（xbiz grant 无 FNPT exposure 且无 sitemap 资源面）
  let unregisteredCount = 0;
  for (const [pair, g] of [...xbizGrantPairs].sort(compareUtf8)) {
    const entityShort = pair.slice(0, pair.indexOf(':'));
    if (fnptExposurePairs.has(pair) || fnptExposureEntities.has(entityShort)) continue;
    if (sitemapEntityShorts.has(entityShort) || rawResourceEntityShorts.has(entityShort)) continue;
    unregisteredCount++;
    const full = fullOfVpath(g.declaredIn);
    let file = full ?? String(g.declaredIn ?? '').replace(/^vfs:/, '');
    let line = 1;
    if (full) {
      const text = read(full);
      line = findLine(text, new RegExp(`permissions="${escapeRe(String(g.principalOrPermission))}"`));
    }
    r1.violated.push(witness(
      String(g.subject ?? `vfs:${g.declaredIn}`), file, line, 'R1',
      `unregistered-permission: xbiz grant "${String(g.principalOrPermission)}" 无同 (Entity:perm) FNPT exposure 面`
      + `（FNPT distinct ${fnptExposurePairs.size} 面）也无 sitemap 资源面（合并权威 ${sitemapEntityShorts.size} 实体短名 / committed raw ${rawResourceEntityShorts.size}）；`
      + `STRICT 字面匹配，无别名推断（${file}:${line} 可重放）`,
    ));
  }

  // 方向 2：orphan-resource（sitemap FLUX 页面资源无任何形态 grant）
  let orphanCount = 0;
  let orphanUnresolved = 0;
  for (const r of [...sitemapResources].sort((a, b) => compareUtf8(String(a.id), String(b.id)))) {
    const entityShort = sitemapEntityShort(r);
    if (!entityShort) { orphanUnresolved++; addUnprovable(r1, 'orphan-resource-entity-unresolved', `sitemap 资源 ${r.id ?? '?'} 无实体短名面（id/url 不匹配 <Entity>-main / /pages/<Entity>/）；no-hit 不推 absent`); continue; }
    if (xbizGrantEntities.has(entityShort) || fnptExposureEntities.has(entityShort)) continue;
    orphanCount++;
    const hit = authResourceById.get(r.id);
    const file = hit?.file ?? '(merged-sitemap-face)';
    const line = hit?.line ?? 1;
    r1.violated.push(witness(
      `vfs:${r.url ?? r.id}`, file, line, 'R1',
      `orphan-resource: sitemap 资源 "${r.id}"（url=${r.url ?? '?'}）实体 ${entityShort} 无任何形态 grant`
      + `（xbiz grant 实体集 ${xbizGrantEntities.size} / FNPT exposure 实体集 ${fnptExposureEntities.size} 均无此前缀）；`
      + `file:${line} 为 committed action-auth 声明位（合并权威面资源，analyzed/erp-runtime/sitemap-summary.json 转录）`,
    ));
  }

  // 方向 3：exposure-without-grant（FNPT exposure 无 xbiz 同 (Entity:perm) grant，字面）
  let exposureWithoutGrant = 0;
  for (const pair of [...fnptExposurePairs].sort(compareUtf8)) {
    if (xbizGrantPairs.has(pair)) continue;
    exposureWithoutGrant++;
    const expo = exposures.find((x) => String(x.surface ?? '') === `FNPT:${pair}`);
    const g = fnptGrants.find((x) => Array.isArray(x.principalOrPermission) && x.principalOrPermission[0] === pair);
    const declaredIn = expo?.declaredIn ?? expo?.subject ?? g?.declaredIn ?? null;
    const full = fullOfVpath(declaredIn);
    if (!full) {
      addUnprovable(r1, 'exposure-declaration-file-unresolvable',
        `FNPT exposure "${pair}" 无 xbiz 同名 (Entity:perm) grant，且声明文件 vpath 不可解析（${declaredIn ?? 'none'}）；no-hit 不推 absent，不入 violated`);
      continue;
    }
    const line = findLine(read(full), new RegExp(escapeRe(`FNPT:${pair}`)));
    r1.violated.push(witness(
      `vfs:${String(declaredIn).replace(/^vfs:/, '')}`, full, line, 'R1',
      `exposure-without-grant: FNPT exposure "${pair}" 无 xbiz 同名 (Entity:perm) 权限声明（xbiz grant 面 ${xbizGrantPairs.size} 对，STRICT 字面匹配）；${full}:${line} 可重放`,
    ));
  }

  // 执行面：终态 unprovable(auth-enforcement)，声明齐备绝不冒充已授权
  const enforcementCount = grants.filter((g) => g.enforcementEvidence === 'unprovable(auth-enforcement)').length
    + exposures.filter((e) => e.enforcementEvidence === 'unprovable(auth-enforcement)').length;
  addUnprovable(r1, 'auth-enforcement',
    `终态：${enforcementCount}/${grants.length + exposures.length} 条 grant/exposure enforcementEvidence=unprovable(auth-enforcement)`
    + `（dev-profile 权限空 ${runtimeAnalysis?.roleExposure?.pagesWithNoPermissions ?? '?'}/${runtimeAnalysis?.roleExposure?.pageResources ?? '?'} 页`
    + ` + NopActuator 500 无执行证据）；声明↔暴露 join 齐备不改变执行面判定`);

  // 声明面登记（诚实测量）
  r1.notes.push({
    checkId: 'declaration-face-registration',
    disposition: 'modeled',
    count: actionAuthPaths.length + dataAuthPaths.length,
    note: `.action-auth.xml=${actionAuthPaths.length} / .data-auth.xml=${dataAuthPaths.length} committed；`
      + `raw resource 节点=${authResourcesRaw.length}（含 x:override=remove ${authResourcesRaw.filter((r) => r.removed).length}）；`
      + `xmeta <auth> 声明面实测 files=${xmetaAuthFiles} props=${xmetaAuthProps}（no-hit 不推 absent；MC-01 permissionAttrsSeen 口径对账）；`
      + `data-auth x:gen-extends 文件数=${dataAuthFaces.filter((d) => d.hasGenExtends).length}（XPL 生成 UNMODELED(xpl-generation)）`,
  });
  if (restricts.length === 0) {
    r1.notes.push({
      checkId: 'restricts-empty-registration',
      disposition: 'exempt-empty',
      count: 0,
      note: 'p7.restricts 为空数组（WI3 实测语料无 Restrict 声明面）；如实留痕，不冒充通过',
    });
  }
  if (xmetaAuthProps === 0) {
    addUnprovable(r1, 'xmeta-auth-face-absent',
      `xmeta <prop><auth> 声明面实测 ${xmetaAuthProps} 处（${xmetaPaths.length} 文件全量扫描）；no-hit 不推 absent，与 MC-01 permissionAttrsSeen=0 口径一致`);
  }
  if (viewMutations.length === 0) {
    addUnprovable(r1, 'view-mutation-face-absent', `view.xml @mutation 按钮面实测 0（${viewPaths.length} 文件全量扫描）；no-hit 不推 absent`);
  }
  r1.denominator = {
    grantsTotal: grants.length,
    xbizGrants: xbizGrants.length,
    fnptGrants: fnptGrants.length,
    exposuresTotal: exposures.length,
    restricts: restricts.length,
    sitemapNodesMerged: sitemapNodeCount,
    sitemapPageResourcesMerged: sitemapResources.length,
    actionAuthFiles: actionAuthPaths.length,
    dataAuthFiles: dataAuthPaths.length,
    viewFilesScanned: viewPaths.length,
    xmetaFilesScanned: xmetaPaths.length,
    xbizFilesScanned: xbizPaths.length,
    viewMutationSites: viewMutations.length,
    viewMutationEntities: viewMutationEntities.size,
    fnptExposurePairs: fnptExposurePairs.size,
    xbizGrantPairs: xbizGrantPairs.size,
  };
  r1.measured = {
    unregisteredPermission: unregisteredCount,
    orphanResource: orphanCount,
    exposureWithoutGrant,
    sitemapEntityShortsResolved: sitemapEntityShorts.size,
    sitemapEntityExtraction: 'heuristic（id `<Entity>-main` 精确面；url `/pages/<X>/` 兜底为路径段面，如 dashboard 目录页——witness trace 均带原始 url 可复核）',
    xmetaAuthProps,
    devProfileMayDisableAuth: runtimeAnalysis?.roleExposure?.devProfileMayDisableAuth ?? null,
    permissionNameMatching: 'STRICT 字面 (Entity:perm) 相等；无别名/层级推断（closed-loop 归 WI10）',
    roleEffectiveness: 'declared-absence（无角色成员事实，Non-Goals；roles 属性仅登记不推演）',
  };

  // =================================================================
  // R2 — 守恒与封闭性
  // =================================================================

  const r2 = newRule(
    'R2-conservation-closure',
    'P2.Domain × P1 × P4 凭证借贷平衡 / BOM 闭环 / seed 字面量入域 / WI4 R4 DDL 对账（MC-08/MC-09 权威对齐不重写）',
    'measured',
  );

  const initDataByBasename = new Map();
  for (const p of initDataPaths) {
    const base = p.replace(/.*\//, '');
    if (!initDataByBasename.has(base)) initDataByBasename.set(base, p);
  }
  const initDataFull = (base) => initDataByBasename.get(base) ?? null;
  const vpathKey = (p) => p.slice(p.indexOf('/_vfs/') + 6);

  // ---- 2a 凭证模板静态借贷平衡（MC-09 同族配对语义） ----
  const templatePath = initDataFull('erp_fin_voucher_template.csv');
  const linePath = initDataFull('erp_fin_voucher_template_line.csv');
  const dcDirectionDict = 'dict/erp-fin/dc-direction.dict.yaml';
  const dcDirectionFull = vpathToFull.get(dcDirectionDict) ?? null;
  const dcOptions = dcDirectionFull ? collectDictOptions(read(dcDirectionFull)) : [];
  const dcOptionSet = new Set(dcOptions.map((o) => String(o).trim().toUpperCase()).filter(Boolean));
  const voucherPerTemplate = [];
  if (templatePath && linePath) {
    const headCsv = parseSeedCsv(read(templatePath));
    const lineCsv = parseSeedCsv(read(linePath));
    const colIdx = (header, name) => header.findIndex((h) => columnToField(h) === name);
    const hIdx = { id: colIdx(headCsv.header, 'id'), code: colIdx(headCsv.header, 'code'), isActive: colIdx(headCsv.header, 'isActive') };
    const lIdx = {
      id: colIdx(lineCsv.header, 'id'), templateId: colIdx(lineCsv.header, 'templateId'),
      subjectCode: colIdx(lineCsv.header, 'subjectCode'), dcDirection: colIdx(lineCsv.header, 'dcDirection'),
      amountKey: colIdx(lineCsv.header, 'amountKey'),
    };
    const heads = new Map();
    for (const r of headCsv.dataRows) heads.set(String(r.cells[hIdx.id] ?? ''), {
      id: r.cells[hIdx.id], code: r.cells[hIdx.code], isActive: String(r.cells[hIdx.isActive] ?? '').trim().toLowerCase(), line: r.line,
    });
    for (const r of lineCsv.dataRows) {
      const tid = String(r.cells[lIdx.templateId] ?? '');
      if (!heads.has(tid)) {
        r2.violated.push(witness(
          `vfs:${vpathKey(linePath)}`, linePath, r.line, 'R2',
          `voucher-template-line-orphan: 行 ${r.line} TEMPLATE_ID=${tid} 无凭证模板头（${linePath}:${r.line} 可重放）`,
        ));
      }
    }
    for (const [tid, head] of [...heads].sort(compareUtf8)) {
      const rows = lineCsv.dataRows.filter((r) => String(r.cells[lIdx.templateId] ?? '') === tid);
      const debit = [];
      const credit = [];
      let invalid = 0;
      let unknownSide = 0;
      const invalidDetails = [];
      for (const r of rows) {
        const side = String(r.cells[lIdx.dcDirection] ?? '').trim().toUpperCase();
        const token = String(r.cells[lIdx.amountKey] ?? '').trim().toUpperCase();
        const subject = String(r.cells[lIdx.subjectCode] ?? '').trim();
        if (!dcOptionSet.has(side)) {
          invalid++;
          invalidDetails.push(`line@${r.line}: DC_DIRECTION "${side}" 非 dict ${dcDirectionDict} option [${dcOptions.join(', ')}]`);
          continue;
        }
        if (side !== 'DEBIT' && side !== 'CREDIT') { unknownSide++; continue; }
        if (!token || !subject) {
          invalid++;
          invalidDetails.push(`line@${r.line}: ${!token ? 'AMOUNT_KEY 空' : ''}${!token && !subject ? ' 且 ' : ''}${!subject ? 'SUBJECT_CODE 空' : ''}`);
          continue;
        }
        (side === 'DEBIT' ? debit : credit).push(token);
      }
      const pair = multisetPairState(debit, credit);
      let state;
      if (invalid > 0) state = 'invalid';
      else if (rows.length === 0) state = 'vacuous';
      else if (pair === 'one-sided' || pair === 'both-empty') state = 'unproven';
      else state = 'balanced';
      // 停用模板豁免处置：IS_ACTIVE=false → exempt-legacy 候选，不判 violated
      if (head.isActive === 'false' && (state === 'vacuous' || state === 'unproven')) {
        addSkipped(r2, 'exempt-legacy-inactive-template',
          `模板 ${tid} (${head.code}) IS_ACTIVE=false 停用行：exempt-legacy 候选处置（静态配对面 state=${state}）；终判尊重 MC-09 权威 finding 对账（crossCheck.mc09）`);
      } else if (state === 'invalid') {
        r2.violated.push(witness(
          `vfs:${vpathKey(templatePath)}`, templatePath, head.line, 'R2',
          `voucher-template-invalid: 模板 ${tid} (${head.code}) ${invalid} 行无效（${invalidDetails.join('; ')}；${templatePath} 头行 ${head.line}）`,
        ));
      } else if (state === 'unproven') {
        addUnprovable(r2, 'voucher-balance-unproven',
          `模板 ${tid} (${head.code}) 借贷 multiset 不配对：debit=[${debit.join(', ')}] credit=[${credit.join(', ')}]`
          + `（pinned ${revisionRef} committed 内容，AMOUNT_KEY 字面；MC-09 live-tree 口径对账见 crossCheck.mc09，权威不重写）`);
      } else if (state === 'vacuous') {
        addUnprovable(r2, 'voucher-balance-vacuous-active',
          `模板 ${tid} (${head.code}) IS_ACTIVE=true 但零行：balance 不可证（MC-09 vacuous 同族口径）`);
      }
      voucherPerTemplate.push({
        id: tid, code: head.code, isActive: head.isActive === 'true', lines: rows.length,
        debit: debit.sort(), credit: credit.sort(), pairState: pair, state,
        headCsvLine: head.line,
      });
    }
  } else {
    addUnprovable(r2, 'voucher-seed-missing',
      `_init-data 凭证模板种子 CSV 缺席（template=${templatePath ? 'present' : 'missing'} line=${linePath ? 'present' : 'missing'}）；无模板可判`);
  }

  // ---- 2b BOM 引用闭环（MC-08 对账） ----
  const bomPath = initDataFull('erp_mfg_bom.csv');
  const bomLinePath = initDataFull('erp_mfg_bom_line.csv');
  const byproductPath = initDataFull('erp_mfg_bom_byproduct.csv');
  const bomOperationPath = initDataFull('erp_mfg_bom_operation.csv');
  let bomFace = null;
  if (bomPath && bomLinePath) {
    const bomCsv = parseSeedCsv(read(bomPath));
    const lineCsv = parseSeedCsv(read(bomLinePath));
    const idOf = (row, header, name) => String(row.cells[header.findIndex((h) => columnToField(h) === name)] ?? '');
    const bomProduct = new Map(); // bomId → productId
    for (const r of bomCsv.dataRows) bomProduct.set(idOf(r, bomCsv.header, 'id'), idOf(r, bomCsv.header, 'productId'));
    // 图：materialId → {bomId 其 product 为该 material}；edges = bomLine 条数
    const edges = [];
    const lineWitness = new Map(); // `${from}>${to}` → {file,line}
    for (const r of lineCsv.dataRows) {
      const bomId = idOf(r, lineCsv.header, 'bomId');
      const materialId = idOf(r, lineCsv.header, 'materialId');
      const productId = bomProduct.get(bomId);
      if (productId == null) continue;
      edges.push([productId, materialId]);
      lineWitness.set(`${productId}>${materialId}`, { file: bomLinePath, line: r.line });
    }
    const nodes = sortedUnique([...edges.flat()]);
    const adj = new Map(nodes.map((n) => [n, []]));
    for (const [a, b] of edges) adj.get(a).push(b);
    for (const [n, list] of adj) list.sort(compareUtf8);
    // 环检测（确定性 DFS，白/灰/黑三色）
    const color = new Map(nodes.map((n) => [n, 0]));
    const cycles = [];
    const dfs = (n, stack) => {
      color.set(n, 1);
      stack.push(n);
      for (const m of adj.get(n) ?? []) {
        if (color.get(m) === 1) {
          const i = stack.indexOf(m);
          cycles.push([...stack.slice(i), m]);
        } else if (color.get(m) === 0) dfs(m, stack);
      }
      stack.pop();
      color.set(n, 2);
    };
    for (const n of nodes) if (color.get(n) === 0) dfs(n, []);
    for (const cyc of cycles) {
      const firstEdge = lineWitness.get(`${cyc[0]}>${cyc[1]}`) ?? { file: bomLinePath, line: 2 };
      r2.violated.push(witness(
        `vfs:${vpathKey(firstEdge.file)}`, firstEdge.file, firstEdge.line, 'R2',
        `bom-cycle: 物料引用环 ${cyc.join(' -> ')}（${firstEdge.file}:${firstEdge.line} 可重放；图 = bom.product_id ← bom_line.material_id）`,
      ));
    }
    bomFace = {
      boms: bomCsv.dataRows.length, lines: lineCsv.dataRows.length,
      nodes: nodes.length, edges: edges.length, cycles: cycles.length,
      byproducts: byproductPath ? parseSeedCsv(read(byproductPath)).dataRows.length : null,
      operations: bomOperationPath ? parseSeedCsv(read(bomOperationPath)).dataRows.length : null,
      bomCsvFile: vpathKey(bomPath), bomLineCsvFile: vpathKey(bomLinePath),
    };
  } else {
    addUnprovable(r2, 'bom-seed-missing', `_init-data BOM 种子 CSV 缺席（bom=${bomPath ? 'present' : 'missing'} line=${bomLinePath ? 'present' : 'missing'}）`);
  }

  // ---- 2c seed 字面量入域（全部 _init-data CSV 列头 ∈ P1.Field + dict 绑定列字面量 ∈ 域） ----
  const dictOptionsCache = new Map();
  const dictOptionsOf = (dictName) => {
    if (dictOptionsCache.has(dictName)) return dictOptionsCache.get(dictName);
    const full = vpathToFull.get(`dict/${dictName}.dict.yaml`) ?? null;
    const opts = full ? collectDictOptions(read(full)) : null;
    dictOptionsCache.set(dictName, opts);
    return opts;
  };
  const seedFilesChecked = [];
  let seedEntityResolved = 0;
  let seedEntityUnresolved = 0;
  let seedEntityAmbiguous = 0;
  let seedColumnMatches = 0;
  const danglingColumnEntities = new Set();
  const supersetDiffTotal = new Set();
  const literalColumnsChecked = new Set();
  const literalOutOfDomain = [];
  for (const p of initDataPaths) {
    const base = p.replace(/.*\//, '');
    const table = base.replace(/\.csv$/, '');
    const short = tableNameToEntityShort(table);
    const candidates = fqcnByShort.get(short) ?? [];
    const csv = parseSeedCsv(read(p));
    const face = { file: vpathKey(p), table, entityShort: short, columns: csv.header.map((h) => columnToField(h)), entityFqcn: null };
    if (candidates.length === 0) {
      seedEntityUnresolved++;
      addUnprovable(r2, 'seed-entity-unresolved', `${base}: 表 ${table} → 实体短名 ${short} 无 P1.Field 声明面精确命中（no-hit 不推 absent；平台/nop 表或未声明实体）`);
    } else if (candidates.length > 1) {
      seedEntityAmbiguous++;
      addUnprovable(r2, 'seed-entity-ambiguous', `${base}: 实体短名 ${short} 多命中 [${candidates.join(', ')}]；不裁决`);
    } else {
      const fqcn = candidates[0];
      seedEntityResolved++;
      face.entityFqcn = fqcn;
      const fields = fieldsByFqcn.get(fqcn);
      for (const col of face.columns) {
        if (fields.has(col)) { seedColumnMatches++; continue; }
        danglingColumnEntities.add(`${fqcn}.${col}`);
        const firstLine = 1;
        r2.violated.push(witness(
          `entity:${fqcn}.field:${col}`, p, firstLine, 'R2',
          `seed-column-dangling: ${base} 列头 "${col}"（camelCase 化）不在实体 ${fqcn} 的 P1.Field 声明集（${p}:1 表头行）`,
        ));
      }
      // dict 绑定列字面量 ∈ 域（聚合 (csv,列) 一个 witness）
      for (let ci = 0; ci < csv.header.length; ci++) {
        const col = columnToField(csv.header[ci]);
        const domain = fieldDomainsBySubject.get(`entity:${fqcn}.field:${col}`);
        if (!domain?.dict) continue;
        const opts = dictOptionsOf(domain.dict);
        if (opts == null) { addUnprovable(r2, 'seed-dict-options-unmeasured', `${base}.${col}: dict "${domain.dict}" committed 文件缺席；no-hit 不推 absent`); continue; }
        literalColumnsChecked.add(`${base}.${col}`);
        const optSet = new Set(opts);
        const offenders = [];
        for (const r of csv.dataRows) {
          const lit = String(r.cells[ci] ?? '').trim();
          if (lit === '') continue;
          if (!optSet.has(lit)) offenders.push({ line: r.line, lit });
        }
        if (offenders.length > 0) {
          literalOutOfDomain.push({ csv: base, column: col, dict: domain.dict, count: offenders.length, firstLine: offenders[0].line });
          r2.violated.push(witness(
            `entity:${fqcn}.field:${col}`, p, offenders[0].line, 'R2',
            `seed-literal-out-of-domain: ${base} 列 "${col}"（dict "${domain.dict}" 值域 [${opts.join(', ')}]）`
            + `${offenders.length} 个行字面量出域（首个 "${offenders[0].lit}" @ 行 ${offenders[0].line}；${p}:${offenders[0].line} 可重放）`,
          ));
        }
      }
      for (const f of fields) {
        if (!face.columns.includes(f)) supersetDiffTotal.add(`${fqcn}.${f}`);
      }
    }
    seedFilesChecked.push(face);
  }
  seedFilesChecked.sort((a, b) => compareUtf8(a.file, b.file));

  // ---- 2d WI4 R4 DDL 产物消费对账（不重扫 DDL） ----
  const e1R4 = (e1Verdicts?.rules ?? []).find((r) => String(r.ruleId).startsWith('R4')) ?? null;
  const e1R4Face = e1R4 ? {
    ruleId: e1R4.ruleId, verdict: e1R4.verdict, epistemic: e1R4.epistemic,
    denominator: e1R4.denominator ?? null, runId: e1Verdicts.runId ?? null,
  } : null;
  if (!e1R4Face) addUnprovable(r2, 'e1-r4-face-absent', 'e1-verdicts.json 无 R4 规则面；DDL 跨方言对账面缺席（不重扫）');
  if (e1R4Face) {
    r2.notes.push({
      checkId: 'wi4-r4-ddl-consumed',
      disposition: 'modeled',
      count: e1R4Face.denominator?.ddlTablesComparedAllDialects ?? 0,
      note: `WI4 R4 产物消费对账（不重扫）：crossDialectColumnSetEqual=${e1R4Face.denominator?.crossDialectColumnSetEqual ?? '?'}`
        + ` / ddlTablesComparedAllDialects=${e1R4Face.denominator?.ddlTablesComparedAllDialects ?? '?'}`
        + ` / typeTokensDivergent=${e1R4Face.denominator?.typeTokensDivergent ?? '?'}（runId ${e1R4Face.runId ?? '?'}）；verdict 不重写`,
    });
  }

  // ---- config 56 zero-consumer + STRICT 错误码字面登记（check-config-keys verdict 不重写） ----
  const zeroConsumerKeys = sortedUnique(
    (Array.isArray(configKeys?.keys) ? configKeys.keys : [])
      .filter((k) => !Array.isArray(k.consumers) || k.consumers.length === 0)
      .map((k) => String(k.key)),
  );
  r2.notes.push({
    checkId: 'config-zero-consumer-registration',
    disposition: 'exempt-out-of-scope',
    count: zeroConsumerKeys.length,
    note: `check-config-keys 权威 433 keys / ${zeroConsumerKeys.length} zero-consumer 字面登记（key 列表见 registrationFaces.configZeroConsumerKeys）；`
      + `verdict 不重写（§6.5）；STRICT 错误码 ${configKeys?.errorCodes?.count ?? '?'} 处字面登记，闭环校验 successor-scoped WI10`,
  });

  r2.denominator = {
    initDataCsvFiles: initDataPaths.length,
    initDataNonCsvFiles: initDataOtherPaths.length,
    seedFilesChecked: seedFilesChecked.length,
    seedEntityResolved,
    seedEntityUnresolved,
    seedEntityAmbiguous,
    seedColumnMatches,
    literalColumnsChecked: literalColumnsChecked.size,
    voucherTemplates: voucherPerTemplate.length,
    bomFacePresent: bomFace != null,
    e1R4Consumed: e1R4Face != null,
  };
  r2.measured = {
    voucherPerTemplate,
    bomFace,
    seedColumnDangling: danglingColumnEntities.size,
    seedDeclaredFieldsNotInCsv: supersetDiffTotal.size,
    literalOutOfDomainColumns: literalOutOfDomain,
    zeroConsumerKeys: zeroConsumerKeys.length,
    mcAuthorityNote: 'MC-08/MC-09 与 check-config-keys 为既定权威；本引擎消费其 findings 对账留痕，不重写判定（§6.5）',
    csvParser: 'parseCsvRows（RFC4180 子集，双引号转义/CRLF）；表名→实体短名 snake→Pascal 精确单命中',
  };

  finalizeRules([r1, r2]);

  // ---- MC-08 / MC-09 权威对账（消费 findings，分歧留痕不覆盖） ----
  const checkCounts = consistencyReport?.checkCounts ?? {};
  const mc08Coverage = checkCounts['MC-08']?.coverage ?? null;
  const mc09Coverage = checkCounts['MC-09']?.coverage ?? null;
  const mc09Findings = consistencyReport?.findings?.['MC-09'] ?? [];
  const voucherAlignment = (() => {
    if (!mc09Coverage) return null;
    const mine = {
      templates: voucherPerTemplate.length,
      lines: voucherPerTemplate.reduce((n, t) => n + t.lines, 0),
      balanced: voucherPerTemplate.filter((t) => t.state === 'balanced').length,
      unproven: voucherPerTemplate.filter((t) => t.state === 'unproven').length,
      vacuous: voucherPerTemplate.filter((t) => t.state === 'vacuous').length,
      invalid: voucherPerTemplate.filter((t) => t.state === 'invalid').length,
    };
    const same = mine.templates === mc09Coverage.templates && mine.lines === mc09Coverage.lines
      && mine.balanced === mc09Coverage.balanced && mine.unproven === mc09Coverage.unproven
      && mine.vacuous === mc09Coverage.vacuous && mine.invalid === mc09Coverage.invalid;
    return {
      mc09Authority: {
        templates: mc09Coverage.templates, lines: mc09Coverage.lines, balanced: mc09Coverage.balanced,
        unproven: mc09Coverage.unproven, vacuous: mc09Coverage.vacuous, invalid: mc09Coverage.invalid,
        perTemplate: mc09Coverage.perTemplate ?? null,
      },
      enginePinned: mine,
      alignment: same ? 'aligned' : 'divergent(pinned-source-drift)',
      authorityNote: 'MC-09 为凭证平衡判定权威（live-tree 口径）；引擎按 pinned committed 内容复算同族配对语义；'
        + '分歧登记为 issue 不覆盖（WI24 先例：pinned 线 AMOUNT_KEY 与活树漂移如实列名）',
      mc09FindingsConsumed: mc09Findings.map((f) => ({ code: f.code, message: f.message, severity: f.severity })),
    };
  })();
  const bomAlignment = (() => {
    if (!mc08Coverage || !bomFace) return null;
    const same = bomFace.boms === mc08Coverage.boms && bomFace.lines === mc08Coverage.lines
      && bomFace.nodes === mc08Coverage.nodes && bomFace.edges === mc08Coverage.edges
      && bomFace.cycles === mc08Coverage.cycles;
    return {
      mc08Authority: {
        boms: mc08Coverage.boms, lines: mc08Coverage.lines, nodes: mc08Coverage.nodes,
        edges: mc08Coverage.edges, cycles: mc08Coverage.cycles,
      },
      enginePinned: { boms: bomFace.boms, lines: bomFace.lines, nodes: bomFace.nodes, edges: bomFace.edges, cycles: bomFace.cycles },
      alignment: same ? 'aligned' : 'divergent',
      authorityNote: 'MC-08 为 BOM 环判定权威；引擎 pinned 复算对账留痕，分歧不覆盖',
    };
  })();

  const crossCheck = {
    mc08: bomAlignment,
    mc09: voucherAlignment,
    sitemapAuthorityDualFace: {
      mergedNodeCount: sitemapNodeCount,
      mergedPageResources: sitemapResources.length,
      committedRawResourceNodes: authResourcesRaw.length,
      committedActionAuthFiles: actionAuthPaths.length,
      note: 'analyzed/erp-runtime/sitemap-summary.json 为 xtend 合并权威（515 节点 / duplicateCount 转录）；'
        + 'committed raw 面为未合并声明层（含 x:override=remove），仅作 grant 可达面证据，不替代权威计数',
    },
    configKeysAuthority: {
      source: 'analyzed/erp-config/config-keys.json',
      keysTotal: Array.isArray(configKeys?.keys) ? configKeys.keys.length : null,
      zeroConsumer: zeroConsumerKeys.length,
      strictErrorCodes: configKeys?.errorCodes?.count ?? null,
      note: 'check-config-keys verdict 不重写；STRICT 闭环校验 successor-scoped WI10',
    },
  };

  // ---- head divergence（只记录不采用） ----
  const headDivergence = erpHeadObserved && erpHeadObserved !== revisionRef
    ? {
      erpHeadObserved, revisionRef,
      disposition: 'unprovable(head-divergence)',
      note: 'committed-only 读取钉定 revisionRef；HEAD 观测值仅留痕',
    }
    : { erpHeadObserved, revisionRef, disposition: 'aligned' };

  const inputHashes = {
    committedErpFiles: sha256Hex(stableStringify(
      Object.keys(committedHashes).sort(compareUtf8).map((k) => [k, committedHashes[k]]),
    )),
    dslFactModel: sha256Hex(stableStringify({
      grants, exposures, restricts, fieldDeclarations,
      fieldDomains: factModel.p2?.fieldDomains ?? null,
    })),
    consistencyReportMc08Mc09: sha256Hex(stableStringify({ mc08Coverage, mc09Coverage, mc09Findings })),
    runtimeSitemap: sha256Hex(stableStringify({ nodeCount: sitemapNodeCount, resources: sitemapResources })),
    configKeys: sha256Hex(stableStringify({ keys: (configKeys?.keys ?? []).length, errorCodes: configKeys?.errorCodes ?? null })),
    e1VerdictsR4: sha256Hex(stableStringify(e1R4Face)),
  };

  const report = {
    catalogKind: E5_AUTH_VERDICTS_KIND,
    domain: DOMAIN,
    workItem: WORK_ITEM,
    verdictContract: {
      closedSet: VERDICTS,
      witnessRule: 'violated 必带可重放 witness {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness（§6）',
      epistemicClosedSet: EPISTEMIC_CLOSED,
      noHitNote: 'no-hit 不推 absent；auth-enforcement 终态 / seed-entity-unresolved / xmeta-auth-face-absent / orphan-resource-entity-unresolved 均入封闭分母',
      authorityNote: 'MC-08/MC-09 与 check-config-keys 为既定权威；本引擎只对账登记，不重写判定（§6.5）',
    },
    erpCommit: revisionRef,
    erpHeadObserved,
    erpReadPolicy: 'git-show-committed-content-only',
    revisionRef,
    headDivergence,
    inputs: {
      contentHashes: inputHashes,
      dslFactModelRunId: factModel.runId ?? null,
      dslFactModelWorkItem: factModel.workItem ?? null,
      e1VerdictsRunId: e1Verdicts?.runId ?? null,
      runtimeAnalysisSource: 'analyzed/erp-runtime/runtime-analysis.json + sitemap-summary.json（只读转录）',
      consumedFaces: [
        'tools/data/dsl-semantic-view/dsl-fact-model.json (WI3: P7.grants/exposures/restricts/enforcementEvidence + P1.fieldDeclarations + P2.fieldDomains.dict)',
        'analyzed/erp-model/consistency-report.json (MC-08/MC-09 crossCheck，只对账)',
        'analyzed/erp-runtime/{runtime-analysis,sitemap-summary}.json (sitemap 合并权威 + dev-profile 留痕)',
        'analyzed/erp-config/config-keys.json (433 keys / zero-consumer / STRICT errorCodes 字面登记)',
        'tools/data/dsl-semantic-view/e1-verdicts.json (WI4 R4 DDL 产物消费，不重扫)',
        'committed ERP: *.action-auth.xml / *.data-auth.xml / *.view.xml / *.xmeta / *.xbiz / _init-data/*.csv / dict/*.dict.yaml (git show, pinned commit)',
      ],
    },
    rules: [r1, r2],
    registrationFaces: {
      actionAuthFiles: actionAuthPaths,
      dataAuthFaces,
      rawResourceNodes: authResourcesRaw.length,
      rawRemovedResourceNodes: authResourcesRaw.filter((r) => r.removed).length,
      xmetaAuthFiles: xmetaAuthFiles,
      xmetaAuthProps: xmetaAuthProps,
      featBindings: {
        count: featBindings.size,
        ids: sortedUnique([...featBindings.keys()]),
        filesPerId: Object.fromEntries(sortedUnique([...featBindings.keys()]).map((id) => [id, sortedUnique(featBindings.get(id))])),
        note: 'feat:featId 字面登记（xbiz/xmeta 全量扫描）；feature 绑定闭环校验归 WI10',
      },
      configStrictErrorCodes: { count: configKeys?.errorCodes?.count ?? null, source: 'analyzed/erp-config/config-keys.json' },
      configZeroConsumerKeys: zeroConsumerKeys,
      sitemapMergedAuthority: { nodeCount: sitemapNodeCount, pageResources: sitemapResources.length },
    },
    crossCheck,
    localDenominator: {
      R1: r1.denominator,
      R2: r2.denominator,
      note: '局部分母只覆盖本引擎两规则；全量七值处置收敛登记归 WI10（analysis-denominator-v1 唯一权威）',
    },
    unmodeledCarryOver: [
      { source: 'plan-Deferred', reason: 'declared-absence', note: '权限执行有效性（role membership / 运行期鉴权）：无角色成员事实 + dev-profile 权限空 + NopActuator 500；unprovable(auth-enforcement) 终态' },
      { source: 'plan-Deferred', reason: 'successor-scoped', note: 'STRICT 错误码闭环校验（错误码 ↔ Errors 注册表）归 WI10' },
      { source: 'plan-NonGoals', reason: 'declared-absence', note: '角色-权限有效性推演（roles 属性仅登记，不推演成员→权限有效性）' },
      { source: 'data-auth', reason: 'unmodeled(xpl-generation)', note: `${dataAuthFaces.filter((d) => d.hasGenExtends).length} 个 data-auth 文件 x:gen-extends 生成面，静态 XML 合并不求有效内容` },
    ],
  };

  report.runId = sha256Hex(stableStringify(inputHashes));
  return report;
}

// -------- CLI --------

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function runCli(argv) {
  const opts = { erpCommit: DEFAULT_ERP_COMMIT };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--erp-root') opts.erpRoot = argv[++i];
    else if (a === '--schema-root') opts.schemaRoot = argv[++i];
    else if (a === '--erp-commit') opts.erpCommit = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else fail(`unknown argument: ${a}`, { exitCode: 2 });
  }
  if (!opts.erpRoot) fail('--erp-root required', { exitCode: 2 });
  if (!opts.schemaRoot) fail('--schema-root required', { exitCode: 2 });
  if (!fs.existsSync(opts.schemaRoot)) fail(`schema root not found: ${opts.schemaRoot}`, { exitCode: 2 });
  if (opts.out) assertOutputPathAllowed(opts.out);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const factModel = loadJson(path.join(here, 'data/dsl-semantic-view/dsl-fact-model.json'));
  const consistencyReport = loadJson(path.join(here, '..', 'analyzed/erp-model/consistency-report.json'));
  const runtimeAnalysis = loadJson(path.join(here, '..', 'analyzed/erp-runtime/runtime-analysis.json'));
  const sitemapSummary = loadJson(path.join(here, '..', 'analyzed/erp-runtime/sitemap-summary.json'));
  const configKeys = loadJson(path.join(here, '..', 'analyzed/erp-config/config-keys.json'));
  const e1Verdicts = loadJson(path.join(here, 'data/dsl-semantic-view/e1-verdicts.json'));

  let report;
  try {
    const erp = new GitErpSource({ erpRoot: opts.erpRoot, commit: opts.erpCommit });
    report = buildE5AuthConservation({
      erp, erpCommit: opts.erpCommit, erpHeadObserved: erp.headShort(),
      factModel, consistencyReport, runtimeAnalysis, sitemapSummary, configKeys, e1Verdicts,
    });
  } catch (err) {
    process.stderr.write(`${PROGRAM}: ${err.stack ?? err.message}\n`);
    process.exit(err.exitCode ?? 1);
  }

  const text = stableStringify(report) + '\n';
  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
  }
  const ruleSummary = (r) => ({
    verdict: r.verdict,
    violated: r.violated.length,
    unprovableReasons: r.unprovable.map((u) => `${u.reason}:${u.count}`),
    skippedReasons: r.skipped.map((s) => `${s.reason}:${s.count}`),
    denominator: Object.fromEntries(Object.entries(r.denominator).filter(([, v]) => typeof v === 'number')),
  });
  process.stdout.write(stableStringify({
    ok: true,
    runId: report.runId,
    out: opts.out ?? null,
    headDivergence: report.headDivergence.disposition,
    rules: Object.fromEntries(report.rules.map((r) => [r.ruleId, ruleSummary(r)])),
    mc08: report.crossCheck.mc08?.alignment ?? null,
    mc09: report.crossCheck.mc09?.alignment ?? null,
    configZeroConsumer: report.registrationFaces.configZeroConsumerKeys.length,
  }) + '\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    runCli(process.argv);
  } catch (err) {
    process.stderr.write(`${PROGRAM}: ${err.message}\n`);
    process.exit(err.exitCode ?? 1);
  }
}
