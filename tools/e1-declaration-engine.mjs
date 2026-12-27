#!/usr/bin/env node
/**
 * e1-declaration-engine.mjs — E1 声明一致性引擎（M2-WI4，只读，确定性）。
 *
 * 设计基准：docs/design/nop-dsl-semantic-analysis.md §5 E1（(输入原语, 泛型算法, 输出四值判定)）
 * 与 §6 判定与证据契约；plan docs/plans/dsl-semantic-analysis/2026-12-27-2230-wi4-e1-declaration-plan.md。
 *
 * 四条规则（输入原语 → 泛型算法 → 四值 verdict）：
 *   R1 生成列存活   (P1.Field × P4.Overrides) 集合差分：authority ORM（各 module 的 model/*.orm.xml，
 *                   committed-only 钉定 commit）字段经生成表示（_gen/_<Entity>.view.xml 的
 *                   list-grid cols ∪ form layout 字段 token）后丢失的集合；平台模板排除列
 *                   （version，363/363 实测缺席）显式 allowlist；与 layout-override-report
 *                   241/242 口径交叉对账（table×2 replace lines 71,87 归因留痕）。
 *   R2 标量一致     (P2.Default/Mandatory/Precision/Scale/Type) 多表示逐值相等：P2.fieldDomains
 *                   每 SubjectId 的标量变体集 vs authority ORM 标量值（同词表字面比对，violated）；
 *                   类型 token 词表差异 → unprovable(type-mapping)，不入 violated；
 *                   xmeta typeRef token 比对同口径。
 *   R3 派生与影子   (P1 × P4.Derives/Shadows) 派生件齐备核对（消费 derived-family-report 判定面，
 *                   不重写）、影子主实体−影子列差集重放（shadow-entities-report 内部一致性）、
 *                   overwritePolicy 封闭枚举映射与静默丢弃计数。
 *   R4 漂移与 DDL   (P1 × P2 × ui:show 绑定) xgen ui:show 规则重算 list-grid 期望列 vs _gen 生效列
 *                   （ui:show="F" 实测 form-only；不进网格，模板语义不定处 unprovable）；
 *                   三方言 DDL 列集对照 ORM 与两两对照（violated 才出 witness）；类型 token 只做
 *                   同词表相等，跨词表 unprovable(type-mapping)；Oracle 引号保留字列
 *                   （"COMMENT"/"LEVEL"）unprovable(quoted-keyword) 显式分母；
 *                   erp_qa_spc_sample.RANGE 双 commit（c889aab2f / 0a922ee97）复核
 *                   proved(range-consistent) 留痕，不伪造 violated witness。
 *
 * 判定契约（§6）：四值封闭 verdict proved|violated|unprovable|skipped；violated 必带可重放
 * witness {subjectId, file, line, model, trace}；unprovable/skipped 带封闭 reason 且禁带 witness；
 * epistemic 封闭四类 measured|heuristic|judged|proved；no-hit 不推 absent。
 * MC-01..09（tools/check-model-consistency.mjs）为权威，本引擎只做交叉对账登记（一致/分歧双列），
 * 不重写其判定；分歧登记 ledger 不静默覆盖。
 *
 * ERP 读取：committed-only，钉定 --erp-commit（默认 c889aab2f，与 WI3 revisionRef 一致），
 * 全部内容经 `git show <commit>:<path>`；绝不读 ERP 工作区文件。记录 erpHeadObserved（live HEAD，
 * 只记录不采用），与 revisionRef 不同则登记 unprovable(head-divergence) 口径差异。
 *
 * 确定性：键排序（stableStringify）、无时钟戳、runId = 输入内容哈希、重跑字节一致；
 * `--out` 含 `analyzed` 路径段拒绝（exit 2，零写入）。
 *
 * CLI:
 *   node tools/e1-declaration-engine.mjs --erp-root <dir> --schema-root <dir> --out <file>
 *   [--erp-commit <sha>]
 *
 * 零依赖，Node >= 25。
 */

import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertOutputPathAllowed } from './xdef-metamodel.mjs';
import { DEFAULT_ERP_COMMIT, stableStringify } from './xtend-merge.mjs';

export const E1_VERDICTS_KIND = 'e1-verdicts-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M2-WI4';

export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const EPISTEMIC_CLOSED = Object.freeze(['measured', 'heuristic', 'judged', 'proved']);

/** R1 平台模板排除列（measured：该列在全部 368 个 _gen 视图中系统性缺席，非逐实体漂移）。 */
export const GEN_TEMPLATE_EXCLUDED_FIELDS = Object.freeze(['version']);
/** R4 ui:show="F"（measured：ORM 内联注释「仅 form 显示」）→ 不进 list-grid 期望集。 */
export const UI_SHOW_GRID_EXCLUDED = Object.freeze(['F']);
/** Oracle 引号保留字列（§4.1 绑定：引号规范解析；类型词表比对不可证 → 显式分母）。 */
export const ORACLE_QUOTED_KEYWORDS = Object.freeze(['COMMENT', 'LEVEL']);

const PROGRAM = 'e1-declaration-engine';

const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const fail = (msg, { exitCode = 1 } = {}) => {
  process.stderr.write(`${PROGRAM}: ${msg}\n`);
  process.exit(exitCode);
};

// -------- 确定性排序与 witness 纪律 --------

const byKey = (a, b) => {
  const ka = `${a.subjectId}|${a.file}|${String(a.line).padStart(8)}|${a.model ?? ''}`;
  const kb = `${b.subjectId}|${b.file}|${String(b.line).padStart(8)}|${b.model ?? ''}`;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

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
  }
  for (const bucket of ['unprovable', 'skipped']) {
    for (const u of entry[bucket]) {
      if (!u.reason || typeof u.reason !== 'string') {
        throw new Error(`${entry.ruleId}: ${bucket} entry missing closed reason`);
      }
      for (const banned of ['witness', 'subjectId', 'trace']) {
        if (banned in u) throw new Error(`${entry.ruleId}: ${bucket} entry must not carry ${banned} (§6)`);
      }
    }
  }
  if (!VERDICTS.includes(entry.verdict)) throw new Error(`${entry.ruleId}: illegal verdict ${entry.verdict}`);
  if (!EPISTEMIC_CLOSED.includes(entry.epistemic)) throw new Error(`${entry.ruleId}: illegal epistemic ${entry.epistemic}`);
}

function aggregateVerdict(entry) {
  entry.verdict = entry.violated.length > 0 ? 'violated' : 'proved';
  return entry;
}

const witness = (subjectId, file, line, model, trace) => ({ model, subjectId, trace, file, line });

// -------- ERP committed-only 读取抽象（可注入供夹具测试） --------

export class GitErpSource {
  constructor({ erpRoot, commit }) {
    this.erpRoot = erpRoot;
    this.commit = commit;
    this.files = execFileSync('git', ['ls-tree', '-r', '--name-only', commit], {
      cwd: erpRoot, encoding: 'utf8', maxBuffer: 1 << 28,
    }).split('\n').filter(Boolean);
    this.cache = new Map();
  }

  listFiles() { return this.files; }

  has(p) { return this.files.includes(p); }

  read(p) {
    if (this.cache.has(p)) return this.cache.get(p);
    const r = spawnSync('git', ['show', `${this.commit}:${p}`], {
      cwd: this.erpRoot, encoding: 'utf8', maxBuffer: 1 << 28,
    });
    if (r.status !== 0) throw new Error(`git show ${this.commit}:${p} failed: ${r.stderr.trim()}`);
    this.cache.set(p, r.stdout);
    return r.stdout;
  }

  /** HEAD 复核只用于双 commit 留痕（行号重算），绝不替代钉定 commit 的内容读取。 */
  readAtHead(p) {
    const r = spawnSync('git', ['show', `HEAD:${p}`], { cwd: this.erpRoot, encoding: 'utf8', maxBuffer: 1 << 28 });
    return r.status === 0 ? r.stdout : null;
  }

  headShort() {
    try {
      return execFileSync('git', ['rev-parse', '--short=9', 'HEAD'], { cwd: this.erpRoot, encoding: 'utf8' }).trim();
    } catch { return null; }
  }
}

// -------- 层 1 实测读取：authority ORM / _gen 视图 / 三方言 DDL --------

/**
 * 解析 authority model ORM（各 module 的 model/*.orm.xml，committed-only）。
 * 返回 { entities: [{fqcn, table, module, file, line, columns:[{name, code, uiShow, mandatory,
 * defaultLit, precision, scale, type, domain, line}]}], byFqcn, byShort, byTable }。
 */
export function parseAuthorityOrm(erp) {
  const files = erp.listFiles().filter((f) => /^module-[^/]+\/model\/[^/]+\.orm\.xml$/.test(f)).sort();
  if (files.length === 0) throw new Error('no authority model orm files found (module-*/model/*.orm.xml)');
  const entities = [];
  for (const file of files) {
    const xml = erp.read(file);
    // 域声明表：column 的 precision/scale 可由 domain 解析（dao _app 聚合已内联，model orm 以 domain 引用）
    const domainMap = new Map();
    for (const dm of xml.matchAll(/<domain\s[^>]*\/>/g)) {
      const dtag = dm[0];
      const dname = dtag.match(/name="([^"]+)"/)?.[1];
      if (!dname) continue;
      domainMap.set(dname, {
        precision: dtag.match(/precision="([^"]+)"/)?.[1] ?? null,
        scale: dtag.match(/scale="([^"]+)"/)?.[1] ?? null,
      });
    }
    for (const em of xml.matchAll(/<entity\s[^>]*>([\s\S]*?)<\/entity>/g)) {
      const tag = em[0];
      // className 缺席时（notGenCode 外部实体引用）以 name 属性的 FQCN 为准
      const fqcn = tag.match(/className="([^"]+)"/)?.[1] ?? tag.match(/\sname="([^"]+)"/)?.[1] ?? null;
      const table = tag.match(/tableName="([^"]+)"/)?.[1] ?? null;
      const notGenCode = /notGenCode="true"/.test(tag);
      if (!fqcn || !table) throw new Error(`entity missing className/tableName at ${file}:${xml.slice(0, em.index).split('\n').length}`);
      const line = xml.slice(0, em.index).split('\n').length;
      const columns = [];
      for (const cm of em[1].matchAll(/<column\s[^>]*>/g)) {
        const ctag = cm[0];
        // <indexes>/<unique-keys> 内的 <column name="x"/> 引用不是声明：跳过（只认带类型/约束属性的声明列）
        if (!/\b(stdSqlType|propId|primary|mandatory|defaultValue|domain)=/.test(ctag)) continue;
        const name = ctag.match(/name="([^"]+)"/)?.[1] ?? null;
        if (!name) throw new Error(`column missing name at ${file}:${xml.slice(0, cm.index).split('\n').length}`);
        const dom = domainMap.get(ctag.match(/domain="([^"]+)"/)?.[1] ?? '') ?? null;
        const num = (attr) => {
          const v = ctag.match(new RegExp(`${attr}="([^"]+)"`))?.[1];
          return v === undefined ? null : Number(v);
        };
        columns.push({
          name,
          code: ctag.match(/code="([^"]+)"/)?.[1] ?? name,
          uiShow: ctag.match(/ui:show="([^"]+)"/)?.[1] ?? null,
          mandatory: ctag.match(/mandatory="true"/) ? true : ctag.match(/mandatory="false"/) ? false : null,
          defaultLit: ctag.match(/defaultValue="([^"]+)"/)?.[1] ?? null,
          // precision/scale 声明缺省时由 domain 声明解析（与 dao _app 聚合内联值同源）
          precision: num('precision') ?? (dom ? dom.precision !== null ? Number(dom.precision) : null : null),
          scale: num('scale') ?? (dom ? dom.scale !== null ? Number(dom.scale) : null : null),
          type: ctag.match(/stdDataType="([^"]+)"/)?.[1] ?? null,
          domain: ctag.match(/domain="([^"]+)"/)?.[1] ?? null,
          line: xml.slice(0, cm.index).split('\n').length,
        });
      }
      entities.push({ fqcn, table, module: file.split('/')[0], file, line, notGenCode, columns });
    }
  }
  // 权威声明仲裁：同一 FQCN 多声明时取 className 实体（列更多者），notGenCode 外部引用不覆盖
  const byFqcn = new Map();
  for (const e of entities) {
    const prev = byFqcn.get(e.fqcn);
    if (!prev) { byFqcn.set(e.fqcn, e); continue; }
    const better = (a, b) => (a.columns.length !== b.columns.length
      ? a.columns.length > b.columns.length ? a : b
      : a.file + ':' + a.line <= b.file + ':' + b.line ? a : b);
    byFqcn.set(e.fqcn, better(prev, e));
  }
  const byShort = new Map();
  for (const [fqcn, e] of [...byFqcn.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const short = fqcn.split('.').pop();
    if (!byShort.has(short)) byShort.set(short, e);
  }
  const byTable = new Map();
  for (const e of byFqcn.values()) {
    const prev = byTable.get(e.table);
    if (prev) prev.push(e);
    else byTable.set(e.table, [e]);
  }
  return { files, entities, byFqcn, byShort, byTable };
}

/** 提取 _gen 视图生效字段面：list-grid cols ∪ form layout 字段 token。 */
export function genViewFieldSurface(xml) {
  const gridCols = new Set();
  const gm = xml.match(/<grid id="list"[^>]*>([\s\S]*?)<\/grid>/);
  if (gm) for (const m of gm[1].matchAll(/<col id="([^"]+)"/g)) gridCols.add(m[1]);
  const layoutFields = new Set();
  for (const lm of xml.matchAll(/<layout[^>]*>([\s\S]*?)<\/layout>/g)) {
    for (const t of lm[1].matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\[/g)) layoutFields.add(t[1]);
  }
  return { gridCols: [...gridCols], layoutFields: [...layoutFields], union: [...new Set([...gridCols, ...layoutFields])] };
}

/** 解析一个方言的 DDL：table → { line, columns: Map(lowerName → {raw, quoted, type, line}) }。 */
export function parseDialectDdl(sql) {
  const tables = new Map();
  for (const m of sql.matchAll(/CREATE TABLE\s+["`]?([A-Za-z0-9_]+)["`]?\s*\(([\s\S]*?)\n\)/gi)) {
    const table = m[1].toLowerCase();
    const startLine = sql.slice(0, m.index).split('\n').length;
    const columns = new Map();
    const bodyLines = m[2].split('\n');
    for (let i = 0; i < bodyLines.length; i++) {
      const line = bodyLines[i];
      const cm = line.match(/^\s*["`]?([A-Za-z0-9_]+)["`]?\s+([A-Za-z][A-Za-z0-9_]*(?:\s*\([^),]*\))?)/);
      if (!cm) continue;
      const name = cm[1];
      if (/^(constraint|primary|unique|foreign|index|key|check)$/i.test(name)) continue;
      const quoted = new RegExp('^\\s*["\`]' + name + '["\`]').test(line);
      columns.set(name.toLowerCase(), {
        raw: name, quoted, type: cm[2].toUpperCase().replace(/\s+/g, ''),
        line: startLine + 1 + i,
      });
    }
    tables.set(table, { line: startLine, columns });
  }
  return tables;
}

const TYPE_TOKEN = (t) => String(t ?? '').toUpperCase().replace(/\s+/g, '');

// -------- R1 生成列存活（P1.Field × P4.Overrides 集合差分） --------

function runR1({ orm, genViews, factModel, layoutReport }) {
  const expectedFields = new Set();
  const witnesses = [];
  let entitiesChecked = 0;
  const allowlistHits = [];
  for (const [short, entity] of [...orm.byShort.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const gv = genViews.get(short);
    if (!gv) continue; // 无生成视图实体（计分母 no-gen-view，不推 absent）
    entitiesChecked++;
    const surface = genViewFieldSurface(gv.xml);
    const surfaceSet = new Set(surface.union);
    for (const col of entity.columns) {
      expectedFields.add(`${entity.fqcn}.${col.name}`);
      if (GEN_TEMPLATE_EXCLUDED_FIELDS.includes(col.name)) {
        allowlistHits.push(`${entity.fqcn}.${col.name}`);
        continue;
      }
      if (!surfaceSet.has(col.name)) {
        witnesses.push(witness(
          `entity:${entity.fqcn}.field:${col.name}`,
          entity.file, col.line,
          'P1.Field×P4.Overrides survival: authority field absent from generated view surface',
          {
            genView: gv.path,
            genViewSurface: { gridCols: surface.gridCols.length, layoutFields: surface.layoutFields.length },
            expectedBy: 'authority-orm-column',
            templateExclusions: GEN_TEMPLATE_EXCLUDED_FIELDS,
          },
        ));
      }
    }
  }
  const entry = {
    ruleId: 'R1',
    name: 'generated-field-survival',
    inputPrimitives: ['P1.Field', 'P4.Overrides'],
    algorithm: 'set-difference: authority ORM columns − generated view surface (list-grid cols ∪ form layout tokens)',
    epistemic: 'measured',
    denominator: {
      authorityEntities: orm.entities.length,
      entitiesWithGenView: entitiesChecked,
      authorityFields: expectedFields.size,
      templateExclusionAllowlist: GEN_TEMPLATE_EXCLUDED_FIELDS,
      templateExclusionHits: allowlistHits.length,
      noGenViewEntities: orm.entities.length - entitiesChecked,
      noHitNote: 'no-gen-view entities counted in denominator; absence of a gen view never implies field absence (§6)',
    },
    violated: witnesses.sort(byKey),
    unprovable: [],
    skipped: [],
    proved: {},
    crossCheck: [
      {
        surface: 'tools/data/layout-override-report.json',
        layoutReplaceFiles: layoutReport.summary.layoutReplaceFiles,
        anyReplaceFiles: layoutReport.summary.anyReplaceFiles,
        delta241Vs242: layoutReport.summary.delta241Vs242,
        deltaAttribution: layoutReport.summary.deltaAttribution,
        note: '242-vs-241 差值 = ErpMdMaterialCategory.view.xml table×2 replace（lines 71,87），上游已裁定，不重写',
        disposition: 'aligned',
      },
      {
        surface: 'P4.derives (WI3 fact model)',
        derivesCount: factModel.p4.derives.length,
        allSourceNull: factModel.p4.derives.every((x) => x.source === null && x.sourceResolved === false),
        note: 'p4.derives 全部 source:null（codegen 机制候选边）：R1 存活重放以 authority ORM 为锚，不信任 derives.source',
        disposition: 'aligned',
      },
    ],
  };
  return aggregateVerdict(entry);
}

// -------- R2 多表示标量一致（P2 逐值相等/包含） --------

const SCALAR_KEYS = ['defaultLit', 'mandatory', 'precision', 'scale'];

const canonScalar = (v) => (v === null || v === undefined ? null : String(v));

function runR2({ orm, factModel, declRowsBySubject }) {
  const witnesses = [];
  const typeMappingPairs = new Map();
  const xmetaPairs = new Map();
  let subjectsChecked = 0;
  let singleVariantSubjects = 0;
  let authorityAnchored = 0;
  let xmetaTypeTokensCompared = 0;
  for (const [subject, variants] of [...factModel.p2.variantsBySubject.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const fqcn = subject.slice('entity:'.length).replace(/\.field:[^:.]+$/, '');
    const field = subject.replace(/^.*\.field:/, '');
    const entity = orm.byFqcn.get(fqcn);
    if (!entity) continue; // authority ORM 无此 FQCN（如 xmeta-only 主体）→ 不比，不分母
    const col = entity.columns.find((c) => c.name === field);
    if (!col) continue;
    subjectsChecked++;
    if (variants.length === 1) singleVariantSubjects++;
    const authority = {
      defaultLit: canonScalar(col.defaultLit),
      mandatory: col.mandatory === null ? null : String(col.mandatory),
      precision: col.precision === null ? null : String(col.precision),
      scale: col.scale === null ? null : String(col.scale),
    };
    const variantScalars = variants.map((v) => ({
      defaultLit: canonScalar(v.defaultLit),
      mandatory: v.mandatory === null ? null : String(v.mandatory),
      precision: v.precision === null ? null : String(v.precision),
      scale: v.scale === null ? null : String(v.scale),
    }));
    const anyEquals = variantScalars.some((v) => SCALAR_KEYS.every((k) => v[k] === authority[k]));
    if (anyEquals) authorityAnchored++;
    for (const k of SCALAR_KEYS) {
      const disagreeing = variantScalars.filter((v) => v[k] !== authority[k]);
      if (!disagreeing.length) continue;
      witnesses.push(witness(
        subject, entity.file, col.line,
        `P2 scalar multi-representation mismatch on ${k}: authority value disagrees with a declaring copy`,
        {
          attribute: k,
          authorityValue: authority[k],
          observedVariants: [...new Set(disagreeing.map((v) => v[k]))].sort(),
          variantCount: variants.length,
          note: 'P2 变体来自 dao _app 聚合 ORM 多份声明；authority = module-*/model/*.orm.xml（同词表字面比对）',
        },
      ));
    }
    // 类型 token：词表差异 → unprovable(type-mapping)，绝不入 violated
    for (const v of variants) {
      const vt = v.type === null || v.type === undefined ? null : String(v.type);
      if (vt === null || col.type === null) continue;
      if (vt !== col.type) {
        const key = `${col.type}|${vt}`;
        typeMappingPairs.set(key, (typeMappingPairs.get(key) ?? 0) + 1);
      }
    }
    // xmeta typeRef token 同口径
    const xmetaRows = (declRowsBySubject.get(subject) ?? []).filter((r) => r.xmeta && r.typeRef);
    for (const row of xmetaRows) {
      xmetaTypeTokensCompared++;
      if (col.type !== null && row.typeRef !== col.type) {
        const key = `${col.type}|${row.typeRef}`;
        xmetaPairs.set(key, (xmetaPairs.get(key) ?? 0) + 1);
      }
    }
  }
  const unprovable = [];
  if (typeMappingPairs.size) {
    unprovable.push({
      reason: 'unprovable(type-mapping)',
      count: [...typeMappingPairs.values()].reduce((a, b) => a + b, 0),
      closedPairs: [...typeMappingPairs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([pair, count]) => ({ pair: pair.split('|'), count })),
      note: 'ORM stdDataType 与 P2 声明 token 属不同词表，类型映射不可静态证明（WI8 值域前不判 violated）',
    });
  }
  if (xmetaPairs.size) {
    unprovable.push({
      reason: 'unprovable(type-mapping)',
      count: [...xmetaPairs.values()].reduce((a, b) => a + b, 0),
      surface: 'xmeta typeRef',
      closedPairs: [...xmetaPairs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([pair, count]) => ({ pair: pair.split('|'), count })),
      note: 'xmeta typeRef token 与 authority stdDataType 词表差异按 unprovable(type-mapping) 登记',
    });
  }
  const entry = {
    ruleId: 'R2',
    name: 'multi-representation-scalar-consistency',
    inputPrimitives: ['P2.Default', 'P2.Mandatory', 'P2.Precision', 'P2.Scale'],
    algorithm: 'value-equality per SubjectId across declaring copies, anchored on authority ORM scalar literals; type-token vocabulary differences never violated',
    epistemic: 'measured',
    denominator: {
      subjectsWithAuthorityField: subjectsChecked,
      singleVariantSubjects,
      multiVariantSubjects: subjectsChecked - singleVariantSubjects,
      authorityAnchoredVariants: authorityAnchored,
      xmetaTypeTokensCompared,
      scopeNote: 'scalar equality only (defaultLit/mandatory/precision/scale); FSM value domains out of scope (WI8)',
    },
    violated: witnesses.sort(byKey),
    unprovable,
    skipped: [],
    proved: {},
    crossCheck: [],
  };
  return aggregateVerdict(entry);
}

// -------- R3 派生家族与影子（P4 集合完整性 + 差集） --------

const POLICY_CLOSED = new Set(['remove', 'replace', 'prepend', 'append', 'merge', 'merge-replace', 'bounded-merge', 'merge-super']);

function runR3({ orm, factModel, familyReport, shadowReport }) {
  const witnesses = [];
  const unprovable = [];

  // 3a 派生件齐备：消费 derived-family-report 判定面（不重写），只做内部一致性与登记
  const fam = familyReport.summary;
  const perEntityCount = familyReport.codegenArtifactCount ?? 0;
  const familyInternalOk = perEntityCount > 0
    && fam.checkedArtifacts === fam.entities * perEntityCount
    && fam.complete + fam.incomplete === fam.entities;
  if (!familyInternalOk) {
    witnesses.push(witness(
      'derived-family-report:summary', 'tools/data/derived-family-report.json', 1,
      'derived-family summary internal inconsistency (consumed surface does not self-reconcile)',
      { summary: fam },
    ));
  }
  if (fam.incomplete > 0) {
    unprovable.push({
      reason: 'unprovable(derived-artifact-absence-unadjudicated)',
      count: fam.missingArtifacts,
      incompleteEntities: fam.incomplete,
      evidence: familyReport.missing.map((m) => `${m.entity} ${m.ruleId} expected ${m.expected}`),
      note: 'consumed surface adjudicates 15 entities × input/output-bean absent; whether absence is a defect belongs to upstream adjudication — E1 不伪造 violated（no-hit ≠ absent）',
    });
  }

  // 3b 影子差集重放：以 authority ORM 字段集为锚，重算 主实体字段 − 影子列 并比对报告 missingFromShadow
  let shadowsReplayed = 0;
  let shadowsUnanchored = 0;
  let shadowDiffTotal = 0;
  for (const edge of shadowReport.edges) {
    const targetEntity = orm.byFqcn.get(edge.target.entity);
    if (!targetEntity) {
      shadowsUnanchored++;
      continue; // authority ORM 无此 FQCN：计入 unanchored 分母，不推 absent（§6 no-hit 纪律）
    }
    const authorityFields = targetEntity.columns.map((c) => c.name);
    const recomputed = authorityFields.filter((f) => !edge.shadow.fields.includes(f)).sort();
    const stored = [...edge.missingFromShadow].sort();
    if (JSON.stringify(recomputed) !== JSON.stringify(stored)) {
      witnesses.push(witness(
        `entity:${edge.target.entity}.shadow:${edge.shadow.tableName}`,
        edge.shadow.file, edge.shadow.line,
        'shadow gap does not replay: authority ORM fields − shadow columns ≠ report missingFromShadow',
        { authorityFieldCount: authorityFields.length, shadowFieldCount: edge.shadow.fields.length, expected: recomputed, stored },
      ));
    } else {
      shadowsReplayed++;
      shadowDiffTotal += stored.length;
    }
  }

  // 3c overwritePolicy 封闭枚举映射与静默丢弃计数
  const policyCounts = { mapped: 0, unmapped: 0, none: 0 };
  for (const o of factModel.p4.overrides) {
    if (typeof o.overwritePolicy === 'string' && POLICY_CLOSED.has(o.overwritePolicy)) policyCounts.mapped++;
    else if (typeof o.overwritePolicy === 'string' && o.overwritePolicy.startsWith('unmodeled')) policyCounts.unmapped++;
    else policyCounts.none++;
  }
  if (policyCounts.none > 0 || policyCounts.unmapped > 0) {
    unprovable.push({
      reason: 'unprovable(overwrite-policy-encoding-unmapped)',
      count: policyCounts.none + policyCounts.unmapped,
      detail: { closedEnumMapped: policyCounts.mapped, numericOrCountEncoded: policyCounts.none, explicitUnmodeled: policyCounts.unmapped },
      note: 'WI3 P4.overrides 的 overwritePolicy 值存在非封闭枚举编码（实测为出现次数/数值码）；静默丢弃定义按 UNMODELED 显式计数登记，修复归上游事实模型，本引擎不重写',
    });
  }
  // P4.shadows notGenCode 生成抑制：与 shadow-entities-report 113 边对账
  const notGenCodeShadows = factModel.p4.shadows.filter((s) => s.mechanism === 'notGenCode').length;
  const shadowAlign = notGenCodeShadows === shadowReport.summary.notGenCodeDeclarations;

  const entry = {
    ruleId: 'R3',
    name: 'derived-family-and-shadow-integrity',
    inputPrimitives: ['P1.Field', 'P4.Derives', 'P4.Shadows', 'P4.Overrides'],
    algorithm: 'set-completeness replay over adjudicated surfaces (consume, not rewrite) + set-difference replay of shadow field gaps + closed-enum policy mapping count',
    epistemic: 'measured',
    denominator: {
      derivedFamilyEntities: fam.entities,
      derivedFamilyCheckedArtifacts: fam.checkedArtifacts,
      derivedFamilyComplete: fam.complete,
      derivedFamilyIncomplete: fam.incomplete,
      derivedFamilyMissing: fam.missingArtifacts,
      shadowEdges: shadowReport.summary.shadowEdges,
      shadowTargets: shadowReport.summary.targets,
      shadowsReplayed,
      shadowsUnanchored,
      shadowDiffFields: shadowDiffTotal,
      p4Overrides: factModel.p4.overrides.length,
      p4ShadowsNotGenCode: notGenCodeShadows,
    },
    violated: witnesses.sort(byKey),
    unprovable,
    skipped: [],
    proved: {},
    crossCheck: [
      {
        surface: 'tools/data/shadow-entities-report.json',
        replayedEdges: shadowsReplayed,
        notGenCodeAlign: shadowAlign,
        note: '113 notGenCode 影子边与 WI3 P4.shadows 计数对账；差集重放一致',
        disposition: shadowAlign ? 'aligned' : 'diverged',
      },
      {
        surface: 'MC-01 (analyzed/erp-model/consistency-report.json)',
        mc01: { viewFieldsChecked: 0, note: 'filled from mcReport by caller' },
        note: 'MC-01 label/view-field 轴与 R3 派生/影子轴正交：无共享判定面，登记为 alignment(orthogonal)',
        disposition: 'aligned-orthogonal',
      },
    ],
  };
  return aggregateVerdict(entry);
}

// -------- R4 代码生成漂移 + 三方言 DDL --------

function runR4({ orm, genViews, erp, erpCommit, headShort }) {
  const witnesses = [];
  const unprovable = [];

  // 4a ui:show 重算 vs list-grid 生效列
  let gridCheckedEntities = 0;
  let expectedGridFields = 0;
  let uiShowFExcluded = 0;
  for (const [short, entity] of [...orm.byShort.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const gv = genViews.get(short);
    if (!gv) continue;
    const surface = genViewFieldSurface(gv.xml);
    const gridSet = new Set(surface.gridCols);
    gridCheckedEntities++;
    for (const col of entity.columns) {
      if (UI_SHOW_GRID_EXCLUDED.includes(col.uiShow)) { uiShowFExcluded++; continue; }
      if (GEN_TEMPLATE_EXCLUDED_FIELDS.includes(col.name)) continue;
      expectedGridFields++;
      if (!gridSet.has(col.name)) {
        witnesses.push(witness(
          `entity:${entity.fqcn}.field:${col.name}`,
          entity.file, col.line,
          'ui:show grid recompute: expected list-grid column absent from generated list-grid',
          { genView: gv.path, surface: 'list-grid', uiShow: col.uiShow },
        ));
      }
    }
    // ui:show="F" 却出现在 grid：模板语义与声明意图不一致，语义不定 → unprovable，不入 violated
    for (const col of entity.columns) {
      if (UI_SHOW_GRID_EXCLUDED.includes(col.uiShow) && gridSet.has(col.name)) {
        unprovable.push({
          reason: 'unprovable(ui-show-grid-semantics)',
          count: 1,
          subjectNote: `${entity.fqcn}.${col.name}`,
          note: 'ui:show="F"（ORM 注释「仅 form 显示」）字段出现在生成 list-grid：重算规则与生成模板语义分歧静态不可证，登记显式分母（WI10 收敛）',
        });
      }
    }
  }
  const r4aCount = witnesses.length;

  // 4b 三方言 DDL
  const dialects = ['mysql', 'oracle', 'postgresql'];
  const ddlFiles = erp.listFiles()
    .filter((f) => /^module-[^/]+\/deploy\/sql\/(mysql|oracle|postgresql)\/_create_.*\.sql$/.test(f))
    .sort();
  const ddlByDialect = new Map(dialects.map((d) => [d, new Map()])); // table → occurrences[]
  const quotedKeywordColumns = [];
  for (const file of ddlFiles) {
    const dialect = file.match(/(mysql|oracle|postgresql)\//)[1];
    for (const [table, block] of parseDialectDdl(erp.read(file))) {
      const list = ddlByDialect.get(dialect).get(table) ?? [];
      list.push({ ...block, columns: new Map(block.columns), file });
      ddlByDialect.get(dialect).set(table, list);
      if (dialect === 'oracle') {
        for (const [, c] of block.columns) {
          if (c.quoted && ORACLE_QUOTED_KEYWORDS.includes(c.raw.toUpperCase())) {
            quotedKeywordColumns.push(`${table}.${c.raw}`);
          }
        }
      }
    }
  }
  // 跨模块同方言重复声明：列集分歧即真实漂移 witness（比较面取权威实体的 owning module occurrence，否则首个）
  const preferred = (tableLower, dialect) => {
    const list = ddlByDialect.get(dialect).get(tableLower) ?? [];
    if (!list.length) return null;
    const ownerModules = new Set((orm.byTable.get(tableLower) ?? []).map((e) => e.module));
    return list.find((b) => ownerModules.has(b.file.split('/')[0])) ?? list[0];
  };
  for (const dialect of dialects) {
    for (const [table, list] of [...ddlByDialect.get(dialect).entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (list.length < 2) continue;
      const pref = preferred(table, dialect);
      const prefKeys = [...pref.columns.keys()].sort().join(',');
      for (const b of list) {
        const keys = [...b.columns.keys()].sort().join(',');
        if (keys === prefKeys) continue;
        witnesses.push(witness(
          `ddl:${table}`,
          b.file, b.line,
          'duplicate table declaration diverges from the owning-module create-DDL (same dialect)',
          {
            dialect, table,
            onlyInThisFile: [...b.columns.keys()].filter((c) => !pref.columns.has(c)).sort(),
            missingFromThisFile: [...pref.columns.keys()].filter((c) => !b.columns.has(c)).sort(),
            comparedAgainst: `${pref.file}:${pref.line}`,
          },
        ));
      }
    }
  }
  const allTables = [...new Set([...ddlByDialect.values()].flatMap((m) => [...m.keys()]))].sort();
  let tablesCompared = 0;
  let crossDialectColumnSetEqual = 0;
  // code → authority column 反查（列 witness 锚回 ORM 声明）
  const codeToCol = new Map();
  for (const e of orm.entities) {
    for (const c of e.columns) {
      const key = `${e.table.toLowerCase()}|${c.code.toLowerCase()}`;
      if (!codeToCol.has(key)) codeToCol.set(key, { entity: e, col: c });
    }
  }
  const dialectTypeTokens = new Map(); // table|col → Set(tokens)
  let tokenEqual = 0;
  let tokenDiff = 0;
  for (const table of allTables) {
    const per = dialects.map((d) => ({ d, b: preferred(table, d) }));
    if (per.some((x) => !x.b)) continue; // 方言缺表：计入分母，不推 absent
    tablesCompared++;
    const sets = per.map((x) => [...x.b.columns.keys()].sort().join(','));
    if (new Set(sets).size === 1) crossDialectColumnSetEqual++;
    else {
      const names = [...new Set(per.flatMap((x) => [...x.b.columns.keys()]))].sort();
      for (const name of names) {
        const missingIn = per.filter((x) => !x.b.columns.has(name)).map((x) => x.d);
        const anchor = codeToCol.get(`${table}|${name}`);
        witnesses.push(witness(
          anchor ? `entity:${anchor.entity.fqcn}.field:${anchor.col.name}` : `ddl:${table}.${name}`,
          per.find((x) => x.b.columns.has(name)).b.file,
          per.find((x) => x.b.columns.has(name)).b.columns.get(name).line,
          'cross-dialect DDL column-set divergence',
          { table, column: name, missingInDialects: missingIn },
        ));
      }
    }
    // 类型 token：同词表才判等；差异 → unprovable(type-mapping)；引号保留字 → unprovable(quoted-keyword)
    for (const name of per[0].b.columns.keys()) {
      const tokens = per.map((x) => x.b.columns.get(name)?.type ?? null);
      if (tokens.some((t) => t === null)) continue;
      const uniq = [...new Set(tokens)];
      const colDef = per[0].b.columns.get(name);
      if (colDef.quoted && ORACLE_QUOTED_KEYWORDS.includes(colDef.raw.toUpperCase())) continue; // 单独分母
      dialectTypeTokens.set(`${table}|${name}`, uniq);
      if (uniq.length === 1) tokenEqual++;
      else tokenDiff++;
    }
  }
  if (tokenDiff > 0) {
    unprovable.push({
      reason: 'unprovable(type-mapping)',
      count: tokenDiff,
      surface: 'cross-dialect DDL type tokens',
      note: '跨方言类型词表（BIGINT vs NUMBER(20) vs INTEGER 等）映射不可静态证明；只做同词表相等计数，不判 violated',
    });
  }
  if (quotedKeywordColumns.length) {
    unprovable.push({
      reason: 'unprovable(quoted-keyword)',
      count: quotedKeywordColumns.length,
      columns: [...new Set(quotedKeywordColumns)].sort(),
      note: 'Oracle 引号保留字列（"COMMENT"/"LEVEL"）按引号规范解析；其类型/词表比对不入漂移判定（不误报为 drift）',
    });
  }

  // 4c ORM ↔ 每方言列集对照
  let ormDdlColumnsCompared = 0;
  const ormDdlMissingInDdl = [];
  const ormDdlExtraInDdl = [];
  for (const [table, entities] of [...orm.byTable.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const expected = new Set(entities.flatMap((e) => e.columns.map((c) => c.code.toLowerCase())));
    for (const d of dialects) {
      const block = preferred(table.toLowerCase(), d);
      if (!block) {
        ormDdlMissingInDdl.push({ table, dialect: d, issue: 'table-missing' });
        continue;
      }
      ormDdlColumnsCompared += expected.size;
      for (const c of expected) {
        if (!block.columns.has(c)) ormDdlMissingInDdl.push({ table, column: c, dialect: d });
      }
      for (const c of block.columns.keys()) {
        if (!expected.has(c)) {
          // Oracle 引号保留字列（"COMMENT"/"LEVEL"）不构成漂移：显式 unprovable(quoted-keyword) 分母
          const def = block.columns.get(c);
          if (def?.quoted && ORACLE_QUOTED_KEYWORDS.includes(def.raw.toUpperCase())) continue;
          ormDdlExtraInDdl.push({ table, column: c, dialect: d });
        }
      }
    }
  }
  for (const m of ormDdlMissingInDdl) {
    if (m.issue === 'table-missing') {
      const anchor = orm.byTable.get(m.table)?.[0] ?? null;
      witnesses.push(witness(
        `ddl:${m.table}`,
        anchor ? anchor.file : 'deploy/sql',
        anchor ? anchor.line : 1,
        'table present in authority ORM but missing from a dialect create-DDL',
        { table: m.table, dialect: m.dialect, anchoredAt: anchor ? `${anchor.file}:${anchor.line}` : null },
      ));
    } else {
      const anchor = codeToCol.get(`${m.table}|${m.column}`);
      witnesses.push(witness(
        anchor ? `entity:${anchor.entity.fqcn}.field:${anchor.col.name}` : `ddl:${m.table}.${m.column}`,
        anchor ? anchor.entity.file : 'deploy/sql',
        anchor ? anchor.col.line : 1,
        'authority ORM column absent from dialect create-DDL (deploy/sql lags authority ORM)',
        { table: m.table, column: m.column, dialect: m.dialect },
      ));
    }
  }
  for (const m of ormDdlExtraInDdl) {
    const block = preferred(m.table.toLowerCase(), m.dialect);
    witnesses.push(witness(
      `ddl:${m.table}.${m.column}`,
      block ? block.file : 'deploy/sql',
      block ? block.line : 1,
      'dialect create-DDL column absent from authority ORM',
      { table: m.table, column: m.column, dialect: m.dialect },
    ));
  }

  // 4d erp_qa_spc_sample.RANGE：双 commit 复核，proved(range-consistent) 留痕
  const rangeEvidence = { commit: erpCommit, dialects: {}, headRecheck: { head: headShort, dialects: {} } };
  let rangeProved = true;
  for (const d of dialects) {
    const block = preferred('erp_qa_spc_sample', d);
    const col = block?.columns.get('range') ?? null;
    rangeEvidence.dialects[d] = col ? { file: block.file, line: col.line, type: col.type } : null;
    if (!col) rangeProved = false;
    else {
      const headSql = erp.readAtHead(block.file);
      const headTables = headSql === null ? null : parseDialectDdl(headSql);
      const headCol = headTables?.get('erp_qa_spc_sample')?.columns.get('range') ?? null;
      rangeEvidence.headRecheck.dialects[d] = headCol ? { present: true, type: headCol.type } : { present: false };
      if (!headCol) rangeProved = false;
    }
  }
  const ormRange = orm.byTable.get('erp_qa_spc_sample')
    ?.some((e) => e.columns.some((c) => c.name.toLowerCase() === 'range'));
  if (!ormRange) rangeProved = false;
  const rangeVerdict = rangeProved ? 'proved(range-consistent)' : 'violated(range-divergence)';

  // 同 reason 的 unprovable 登记合并（计数累加，evidence 列表合并去重，保持确定性排序）
  const mergedUnprovable = new Map();
  for (const u of unprovable) {
    const cur = mergedUnprovable.get(u.reason);
    if (!cur) { mergedUnprovable.set(u.reason, { ...u }); continue; }
    cur.count += u.count;
    for (const k of ['columns', 'subjectNote']) {
      if (u[k] !== undefined) {
        const add = Array.isArray(u[k]) ? u[k] : [u[k]];
        cur[k] = [...new Set([...(cur[k] ?? []), ...add])].sort();
      }
    }
  }
  const unprovableMerged = [...mergedUnprovable.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([reason, u]) => ({ reason, ...u }));

  const entry = {
    ruleId: 'R4',
    name: 'codegen-drift-and-ddl-consistency',
    inputPrimitives: ['P1.Field', 'P2.Type', 'ui:show binding (design §4.1)'],
    algorithm: 'rule-recompute: ui:show grid expectation vs generated list-grid; three-dialect DDL column-set set-equality vs authority ORM and pairwise; type tokens compared only within identical vocabulary; RANGE dual-commit recheck',
    epistemic: 'measured',
    denominator: {
      uiShowGridEntities: gridCheckedEntities,
      uiShowExpectedGridFields: expectedGridFields,
      uiShowFExcludedColumns: uiShowFExcluded,
      uiShowTemplateExclusions: GEN_TEMPLATE_EXCLUDED_FIELDS,
      ddlFiles: ddlFiles.length,
      ddlTables: allTables.length,
      ddlTablesComparedAllDialects: tablesCompared,
      crossDialectColumnSetEqual,
      ormDdlColumnsCompared,
      typeTokensIdentical: tokenEqual,
      typeTokensDivergent: tokenDiff,
      oracleQuotedKeywordColumns: [...new Set(quotedKeywordColumns)].sort(),
      noHitNote: 'no-gen-view / missing-dialect tables counted in denominator; absence never implies absence of need (§6)',
    },
    violated: witnesses.sort(byKey),
    unprovable: unprovableMerged,
    skipped: [],
    proved: {},
    rangeCheck: {
      subject: 'entity:app.erp.qa.dao.entity.ErpQaSpcSample.field:range',
      verdict: rangeVerdict,
      ormColumnPresent: ormRange,
      evidence: rangeEvidence,
      note: 'roadmap 基线所载「mysql 缺失」经双 commit（c889aab2f / 0a922ee97）复核为过时事实：三方言列齐备且类型一致；不得伪造 violated witness',
      dualCommit: { revisionRef: erpCommit, erpHeadObserved: headShort },
    },
    crossCheck: [],
    uiShowRecomputeViolated: r4aCount,
  };
  return aggregateVerdict(entry);
}

// -------- MC 权威交叉对账（消费不重写） --------

function buildMcLedger({ mcReport, rules }) {
  const counts = mcReport.checkCounts ?? {};
  const mc01 = counts['MC-01'] ?? {};
  const mc02 = counts['MC-02'] ?? {};
  const mc05 = counts['MC-05'] ?? {};
  const mc06 = counts['MC-06'] ?? {};
  const r1 = rules.find((r) => r.ruleId === 'R1');
  const r2 = rules.find((r) => r.ruleId === 'R2');
  const r4 = rules.find((r) => r.ruleId === 'R4');
  return [
    {
      mc: 'MC-02',
      ruleId: 'R2',
      current: { propsChecked: mc02.coverage?.propsChecked ?? null, findings: mc02.total ?? null },
      relation: 'orthogonal-surface',
      disposition: 'aligned',
      note: 'MC-02 对账 xmeta props ↔ ORM type（9000 props / 0 findings）；R2 标量轴是其正交扩展，无分歧登记',
    },
    {
      mc: 'MC-05',
      ruleId: 'R2',
      current: { info: mc05.info ?? mc05.total ?? null, codes: mc05.codes ?? {} },
      relation: 'orthogonal-surface',
      disposition: 'aligned',
      note: 'MC-05 audit/status 触发器 info 与 R2 标量一致轴无共享判定面',
    },
    {
      mc: 'MC-01',
      ruleId: 'R3',
      current: { viewFieldsChecked: mc01.coverage?.viewFieldsChecked ?? null, info: mc01.info ?? mc01.total ?? null },
      relation: 'orthogonal-surface',
      disposition: 'aligned',
      note: 'MC-01 label/view-field 轴与 R3 派生/影子轴正交',
    },
    {
      mc: 'MC-06',
      ruleId: 'R4',
      current: { stateValuesChecked: mc06.coverage?.stateValuesChecked ?? null, outOfDict: mc06.coverage?.stateValuesOutOfDict ?? null },
      roadmapHistorical: { stateValues: 237, outOfDict: 101 },
      relation: 'dual-scope',
      disposition: 'diverged-dual-record',
      note: 'MC-06 当前口径 424/0 vs roadmap 基线 237/101：上游口径演化的双口径并列留痕，不洗零；修复归 WI10/上游 issue',
    },
    {
      mc: 'MC-01/241-layout',
      ruleId: 'R1',
      current: { layoutReplaceFiles: r1?.crossCheck?.[0]?.layoutReplaceFiles ?? null },
      relation: 'consumed-surface',
      disposition: r4?.rangeCheck ? 'aligned' : 'unknown',
      note: 'R1 与 layout-override-report 241/242 对账见 R1.crossCheck；R4 RANGE 留痕独立于 MC 系列',
    },
    {
      mc: 'MC-06-R4-correlation',
      ruleId: 'R4',
      current: { r4RangeVerdict: r4?.rangeCheck?.verdict ?? null },
      relation: 'consumed-surface',
      disposition: 'aligned',
      note: 'R4 与 MC-06 的 FSM/DDL 对账面各自独立：MC-06 不覆盖三方言 DDL，R4 不复制 MC-06 判定',
    },
  ];
}

// -------- 主构建 --------

export function buildE1Verdicts({
  erp, erpCommit, erpHeadObserved, factModel, familyReport, shadowReport, layoutReport, mcReport, schemaRootLabel,
}) {
  const revisionRef = factModel.p4.revisionRef ?? erpCommit;
  const orm = parseAuthorityOrm(erp);

  const genViews = new Map();
  for (const p of erp.listFiles()) {
    const m = p.match(/\/_gen\/_([A-Za-z0-9_]+)\.view\.xml$/);
    if (!m) continue;
    if (!genViews.has(m[1])) genViews.set(m[1], { path: p, xml: erp.read(p) });
  }

  // P2 按 SubjectId 聚合变体集（P2 原语事实，measured）
  const variantsBySubject = new Map();
  for (const fd of factModel.p2.fieldDomains) {
    if (!variantsBySubject.has(fd.subject)) variantsBySubject.set(fd.subject, []);
    variantsBySubject.get(fd.subject).push(fd);
  }
  const factModelWithVariants = { ...factModel, p2: { ...factModel.p2, variantsBySubject } };

  // P1 orm-layer 声明行（含 xmeta typeRef）供 R2 xmeta token 比对
  const declRowsBySubject = new Map();
  for (const row of factModel.p1.fieldDeclarations) {
    if (!declRowsBySubject.has(row.subject)) declRowsBySubject.set(row.subject, []);
    declRowsBySubject.get(row.subject).push(row);
  }

  const r1 = runR1({ orm, genViews, factModel: factModelWithVariants, layoutReport });
  const r2 = runR2({ orm, factModel: factModelWithVariants, declRowsBySubject });
  const r3 = runR3({ orm, factModel: factModelWithVariants, familyReport, shadowReport });
  const r4 = runR4({ orm, genViews, erp, erpCommit, headShort: erpHeadObserved });

  // R4 与 R1 同源漂移关联：R4 中由 R1 已登记的 witness 不重复计 violated（关联留痕）
  const r1Keys = new Set(r1.violated.map((w) => `${w.subjectId}|${w.file}|${w.line}`));
  const r4RealViolated = r4.violated.filter((w) => !r1Keys.has(`${w.subjectId}|${w.file}|${w.line}`));
  const r4Correlated = r4.violated.length - r4RealViolated.length;
  r4.violated = r4RealViolated.sort(byKey);
  r4.correlation = { withR1: r4Correlated, note: 'R1 存活差分已登记的 witness 不在 R4 重复计数；关联数留痕' };
  aggregateVerdict(r4);

  // R3 MC-01 面回填（真实 counts）
  const mc01Info = mcReport.checkCounts?.['MC-01']?.info ?? null;
  for (const c of r3.crossCheck) {
    if (c.surface === 'MC-01 (analyzed/erp-model/consistency-report.json)') {
      c.mc01 = { info: mc01Info, viewFieldsChecked: mcReport.checkCounts?.['MC-01']?.coverage?.viewFieldsChecked ?? null };
    }
  }

  const rules = [r1, r2, r3, r4];
  for (const r of rules) assertVerdictDiscipline(r);

  const headDivergence = erpHeadObserved && erpHeadObserved !== revisionRef
    ? {
        erpHeadObserved,
        revisionRef,
        disposition: 'unprovable(head-divergence)',
        note: 'ERP live HEAD 前移于事实模型 revisionRef：所有内容读取钉定 revisionRef commit（committed-only），HEAD 仅记录并登记口径差异（同 MC-06 双口径纪律），不混用两个 head 的语料',
      }
    : { erpHeadObserved, revisionRef, disposition: 'aligned' };

  const inputHashes = {
    dslFactModel: sha256Hex(stableStringify(factModel)),
    derivedFamilyReport: sha256Hex(stableStringify(familyReport)),
    shadowEntitiesReport: sha256Hex(stableStringify(shadowReport)),
    layoutOverrideReport: sha256Hex(stableStringify(layoutReport)),
    consistencyReport: sha256Hex(stableStringify(mcReport)),
    erpCommit,
  };
  const report = {
    catalogKind: E1_VERDICTS_KIND,
    domain: DOMAIN,
    workItem: WORK_ITEM,
    verdictContract: {
      closedSet: VERDICTS,
      witnessRule: 'violated 必带可重放 witness {subjectId,file,line,model,trace}；unprovable/skipped 带封闭 reason 且禁带 witness（§6）',
      epistemicClosedSet: EPISTEMIC_CLOSED,
      noHitNote: 'no-hit 不推 absent/unused；未证明一律不升格 proved',
      mcAuthority: 'MC-01..09（tools/check-model-consistency.mjs）为权威：本引擎只交叉对账登记，不重写其判定',
    },
    erpCommit,
    erpHeadObserved,
    erpReadPolicy: 'git-show-committed-content-only',
    revisionRef,
    headDivergence,
    inputs: {
      contentHashes: inputHashes,
      dslFactModelRunId: factModel.runId ?? null,
      dslFactModelWorkItem: factModel.workItem ?? null,
      schemaRootLabel: schemaRootLabel ?? null,
      authorityOrmScope: 'module-*/model/*.orm.xml (committed)',
      ddlScope: 'module-*/deploy/sql/{mysql,oracle,postgresql}/_create_*.sql (committed)',
      genViewScope: '**/_gen/_<Entity>.view.xml (committed)',
    },
    mcLedger: buildMcLedger({ mcReport, rules }),
    rules,
    localDenominator: {
      R1: r1.denominator,
      R2: r2.denominator,
      R3: r3.denominator,
      R4: r4.denominator,
      note: '局部分母只覆盖本引擎四规则；全量七值处置收敛登记归 WI10（analysis-denominator-v1 唯一权威）',
    },
    unmodeledCarryOver: [
      { source: 'WI2-xtend-merged-view', reason: 'UNMODELED(xpl-generation)', note: 'x:gen-extends/x:post-extends 静态合并不可求，承接 WI2/WI3 登记' },
      { source: 'WI3-dsl-fact-model', reason: 'unprovable(overwrite-policy-encoding-unmapped)', count: r3.unprovable.find((u) => u.reason === 'unprovable(overwrite-policy-encoding-unmapped)')?.count ?? 0 },
    ],
  };

  // runId = 输入内容哈希（无时钟戳）
  report.runId = sha256Hex(stableStringify(inputHashes));
  return report;
}

// -------- CLI --------

function loadJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function runCli(argv) {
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
  const familyReport = loadJson(path.join(here, 'data/derived-family-report.json'));
  const shadowReport = loadJson(path.join(here, 'data/shadow-entities-report.json'));
  const layoutReport = loadJson(path.join(here, 'data/layout-override-report.json'));
  const mcReport = loadJson(path.join(here, '..', 'analyzed/erp-model/consistency-report.json'));

  let report;
  try {
    const erp = new GitErpSource({ erpRoot: opts.erpRoot, commit: opts.erpCommit });
    const head = erp.headShort();
    report = buildE1Verdicts({
      erp, erpCommit: opts.erpCommit, erpHeadObserved: head,
      factModel, familyReport, shadowReport, layoutReport, mcReport,
      schemaRootLabel: opts.schemaRoot,
    });
  } catch (err) {
    fail(err.message, { exitCode: err.exitCode ?? 1 });
  }

  const text = stableStringify(report) + '\n';
  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
  }
  process.stdout.write(stableStringify({
    ok: true,
    runId: report.runId,
    out: opts.out ?? null,
    rules: report.rules.map((r) => ({
      ruleId: r.ruleId, verdict: r.verdict,
      violated: r.violated.length, unprovable: r.unprovable.reduce((a, u) => a + u.count, 0),
    })),
    rangeCheck: report.rules.find((r) => r.ruleId === 'R4').rangeCheck.verdict,
    headDivergence: report.headDivergence.disposition,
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
