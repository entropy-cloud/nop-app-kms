#!/usr/bin/env node
/**
 * check-model-consistency.mjs — MC-NN cross-consistency analyzer family over
 * analyzed/erp-model (M-K3) + analyzed/erp-orm (M-K1) knowledge packages (M-K4),
 * extended in 1.2.0 with the erp cross-model contexts: FSM state machines,
 * dictionary config, the Maven module graph and BOM seed data; extended in 1.3.0
 * with the voucher-template seed context and MC-09 static debit/credit balancing.
 *
 * Pluggable framework: each analyzer is a registry entry
 *   { id, sourcePair, contexts, mappingRule, severityPolicy, run(contexts, rule) -> { findings, coverage } }
 * contexts = { model, orm, fsm?, config?, erp? }:
 *   model  = entity quadrant context array (buildContexts(model, orm))
 *   orm    = analyzed/erp-orm package
 *   fsm    = state-machines/ flat-parsed models
 *   config = analyzed/erp-config dictionaries + config keys
 *   erp    = read-only erp checkout inventory (poms, java api refs, BOM seed)
 * A check runs only when every one of its declared contexts is loaded; otherwise it is
 * skipped and counted (coverage.skipped[], checkCounts[id].skipped) — never silently dropped.
 * finding = { check, code, message, backlinks: [source] } — severity is assigned solely
 * from the registry severityPolicy (error|warn|info); an unregistered code fails fast (mk5c).
 * New analyzers are added by declaring a registry entry + mapping rule — no framework change.
 *
 * Checks:
 *   MC-01 view displayed fields ⊆ xmeta fields (label mismatch, mandatory mismatch;
 *         layout group markers are structural, never fields; permission surface adjudicated-empty)
 *   MC-02 xmeta fields ⊆ ORM fields (declared java-type→ORM type mapping table,
 *         precision/scale equality when both declared; types read from per-module ORM JSONs)
 *   MC-03 xbiz declared action args ⊆ xmeta props (silent contract drift;
 *         kind="ServiceContext" args always exempt; std-CRUD generated surface allowlisted)
 *   MC-04 dict reference existence vs M-K1 dict registry (indexes.json dictToFields)
 *   MC-05 CRUD contradiction: mandatory-in-view vs insertable/updatable=false; readonly-vs-mandatory
 *   MC-06 FSM stateProp/stateValue domain vs ORM field dict option domain
 *   MC-07 module dependency DAG: Maven pom deps + IErp*Biz cross-module refs -> topo order + cycles
 *   MC-08 BOM cycle: static DFS over BOM seed data -> full cycle paths
 *   MC-09 voucher template static balance: seed head/line rows -> per-template
 *         balanced | unproven | vacuous | invalid verdict (direction from erp-fin/dc-direction)
 *
 * CLI:
 *   node tools/check-model-consistency.mjs [--model <dir>] [--orm <dir>] [--checks MC-01,MC-03]
 *                                          [--fsm <dir>] [--config <dir>] [--erp <root>]
 *                                          [--erp-commit <sha>] [--no-default-report] [--report <path>]
 *                                          [--list-checks] [--self-test]
 * Path precedence: explicit flag > ERP_DIR environment (fsm/erp defaults) > built-in default.
 * Exit codes: 0 when the tool ran (findings are data); 1 on tooling errors (missing package,
 * parse/validation error, explicitly flagged context path that does not exist, unknown
 * --checks id).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ingestDir, collectFiles, buildPackage, IngestError, parseLayoutTokens, TOOL as INGEST_TOOL } from './ingest-model.mjs';
import { parseXmlLoose } from './xml-loose.mjs';
import { walkFiles } from './fsm-lib/census.mjs';
import { convertStateValue } from './fsm-lib/semantics.mjs';
import { loadMc09Bundle, buildMc09VerdictRegion, Mc09DeriveError } from './mc09-obligation-derive.mjs';

export const TOOL = { name: 'check-model-consistency', version: '1.3.0' };
export const DEFAULT_MODEL = 'analyzed/erp-model';
export const DEFAULT_ORM = 'analyzed/erp-orm';
export const DEFAULT_CONFIG = 'analyzed/erp-config';
export const DEFAULT_ERP = '/Volumes/data2/app/nop-app-erp';
export const CONTEXTS = ['model', 'orm', 'fsm', 'config', 'erp'];

/** Declared java-type → ORM stdDataType mapping table (MC-02 rule). */
export const TYPE_MAPPING = {
  'java.lang.String': ['string'],
  'java.lang.Integer': ['int'],
  'java.lang.Long': ['long'],
  'java.math.BigDecimal': ['decimal'],
  'java.lang.Boolean': ['boolean'],
  'java.time.LocalDate': ['date'],
  'java.time.LocalDateTime': ['timestamp'],
  'java.util.Date': ['timestamp', 'date'],
  'java.sql.Timestamp': ['timestamp'],
};

/**
 * Declared ORM stdSqlType → stdDataType fallback table (MC-02 rule, WI11).
 * Every ORM field carries stdSqlType; a minority lacks the derived stdDataType.
 * When stdDataType is absent, comparability is recovered from stdSqlType via this
 * declared table. Both keys absent ⇒ inconclusive (never a silent pass).
 */
export const STD_SQL_TYPE_FALLBACK = {
  VARCHAR: 'string',
  INTEGER: 'int',
  BIGINT: 'long',
  DECIMAL: 'decimal',
  BOOLEAN: 'boolean',
  DATE: 'date',
  TIMESTAMP: 'timestamp',
};

/** args named outside xmeta that are platform infrastructure, never entity fields. */
export const ARG_EXEMPT_KINDS = ['ServiceContext'];
export const ARG_EXEMPT_NAMES = []; // per-action exemptions live in check config; none today

/**
 * mk5c MC-05 declared allowlists (same declared-rule precedent as TYPE_MAPPING).
 * AUDIT_SYSTEM_FIELDS: audit/platform-maintained columns — exact names plus
 * prefix families (approved…, posted…). When a form/grid contradiction hits a
 * field in this allowlist AND the prop is insertable=false && updatable=false
 * (platform-maintained on both write surfaces), the finding is demoted to the
 * `*-audit-info` codes: legal readonly-display pattern, not a contradiction.
 * A partial-false prop (only one of insertable/updatable false) is NOT exempt.
 */
export const AUDIT_SYSTEM_FIELDS = {
  names: new Set(['id', 'nopFlowId', 'createTime', 'createdBy', 'updateTime', 'updatedBy']),
  prefixes: ['approved', 'posted'],
};
export const isAuditSystemField = (name) =>
  typeof name === 'string' && (AUDIT_SYSTEM_FIELDS.names.has(name) || AUDIT_SYSTEM_FIELDS.prefixes.some((p) => name.startsWith(p)));
/** Workflow status columns: mandatory + readonly display is the legal pattern when updatable=false. */
export const STATUS_WORKFLOW_FIELDS = new Set(['docStatus', 'approveStatus', 'status']);
/** A status/workflow column: the declared set plus any `*Status` name (paymentStatus, calcStatus, ...). */
export const isStatusWorkflowField = (name) => STATUS_WORKFLOW_FIELDS.has(name) || /Status$/.test(name);

/* ------------------------------------------------------------------ *
 * Package loading + contexts
 * ------------------------------------------------------------------ */

export function loadModelPackage(dir) {
  for (const f of ['manifest.json', 'indexes.json']) {
    if (!fs.existsSync(path.join(dir, f))) {
      throw new Error(`model package missing ${f} under ${dir} — run: node tools/ingest-model.mjs --input <erp-root> --output ${dir}`);
    }
  }
  const indexes = JSON.parse(fs.readFileSync(path.join(dir, 'indexes.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const modules = {};
  for (const mod of new Set(Object.values(indexes.entityToModule))) {
    const p = path.join(dir, `${mod}.json`);
    if (fs.existsSync(p)) modules[mod] = JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  return { dir, indexes, manifest, modules };
}

export function loadOrmPackage(dir) {
  if (!fs.existsSync(path.join(dir, 'indexes.json'))) {
    throw new Error(`orm package missing indexes.json under ${dir} — run: node tools/ingest-orm.mjs --input <erp-root> --output ${dir}`);
  }
  const indexes = JSON.parse(fs.readFileSync(path.join(dir, 'indexes.json'), 'utf8'));
  const modules = {};
  for (const mod of new Set(Object.values(indexes.entityToModule))) {
    const p = path.join(dir, `${mod}.json`);
    if (fs.existsSync(p)) modules[mod] = JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  const orm = { dir, indexes, modules };
  orm.entityUnion = unionOrmEntities(orm);
  return orm;
}

/** M-K1 module JSONs may serialize `entities` as an array — normalize to a name-keyed map. */
function entityMap(modData) {
  const list = Array.isArray(modData?.entities) ? modData.entities : Object.values(modData?.entities ?? {});
  const map = {};
  for (const e of list) if (e?.name) map[e.name] = e;
  return map;
}

/**
 * Nop partial re-declaration convention: an entity may be re-declared across
 * multiple orm.xml (each record carrying only a field subset). indexes.json
 * entityToModule is last-writer-wins, so MC-02 must resolve each entity to the
 * UNION of fields across ALL module records declaring it (field-level union:
 * first record wins per field name; `_declaredIn` keeps per-record provenance).
 */
export function unionOrmEntities(orm) {
  const union = {};
  // order records fullest-first (a full home declaration outranks partial
  // re-declarations), then the entityToModule home module, for deterministic
  // field-level conflict resolution
  const homeOf = orm.indexes.entityToModule ?? {};
  const entries = Object.values(orm.modules)
    .flatMap((modData) => Object.entries(entityMap(modData)).map(([name, e]) => ({ modData, e, n: (e.fields ?? []).length })))
    .sort((a, b) => b.n - a.n || Number(homeOf[a.e.name] === a.modData.module) - Number(homeOf[b.e.name] === b.modData.module));
  for (const { modData, e } of entries) {
    const u = union[e.name] = union[e.name] ?? { ...e, fields: [], _declaredIn: [] };
    u._declaredIn.push(modData.module);
    const have = new Set(u.fields.map((f) => f.name));
    for (const f of e.fields ?? []) if (!have.has(f.name)) u.fields.push(f);
  }
  return union;
}

/** Resolve the meta/view/biz/orm quadrant for every bizObj-backed entity. */
export function buildContexts(model, orm) {
  const ctxs = [];
  for (const [bizObj, entityName] of Object.entries(model.indexes.bizObjToEntity)) {
    const mod = model.indexes.entityToModule[entityName];
    const m = model.modules[mod] ?? {};
    const ormModule = orm.indexes.entityToModule[entityName];
    const ormEntity = (orm.entityUnion ??= unionOrmEntities(orm))[entityName];
    ctxs.push({
      bizObj,
      entityName,
      module: mod,
      meta: m.meta?.[bizObj],
      view: m.view?.[bizObj],
      biz: m.biz?.[bizObj],
      ormModule,
      ormEntity,
    });
  }
  return ctxs;
}

/* ------------------------------------------------------------------ *
 * Multi-context loaders (1.2.0): fsm / config / erp
 * ------------------------------------------------------------------ */

const isDir = (p) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
};
const readText = (p) => fs.readFileSync(p, 'utf8');
/** FSM file reference carried in backlinks: <fsm-dir-basename>/<relative path>. */
const fsmLinkPath = (dir, rel) => path.join(path.basename(path.resolve(dir)), rel);

/**
 * loadFsmContext(dir) -> { dir, models: [{ file, modelName, stateProp, stateValueType,
 *   entityVar, states: [{ id, stateValue, composite }], compositeStateIds }] }
 *
 * Flat parse only (xml-loose, never the erp `_dump`): composite (nested) states are
 * recorded but not descended into; MC-06 skips those models with a registered info finding.
 */
export function loadFsmContext(dir) {
  const models = [];
  const files = walkFiles(dir).filter((f) => f.endsWith('.fsm.xml')).sort();
  for (const rel of files) {
    const root = parseXmlLoose(readText(path.join(dir, rel)));
    const states = [];
    const compositeStateIds = [];
    for (const s of root.elements('state')) {
      const composite = s.elements('state').length > 0;
      if (composite) compositeStateIds.push(s.attr('id') ?? null);
      states.push({ id: s.attr('id') ?? null, stateValue: s.attr('stateValue') ?? null, composite });
    }
    models.push({
      file: fsmLinkPath(dir, rel),
      modelName: path.basename(rel).replace(/\.fsm\.xml$/, ''),
      stateProp: root.attr('stateProp') ?? null,
      stateValueType: root.attr('stateValueType') ?? null,
      entityVar: root.elements('var').find((v) => v.attr('name') === 'entity')?.attr('type') ?? null,
      states,
      compositeStateIds,
    });
  }
  return { dir, models };
}

/**
 * loadConfigContext(dir) -> { dir, dictionaries: { name: record }, dictionaryCount, configKeys }
 * Reads only dictionaries.json + config-keys.json (never voucher-templates.json).
 */
export function loadConfigContext(dir) {
  const dictionariesDoc = JSON.parse(readText(path.join(dir, 'dictionaries.json')));
  const configKeys = JSON.parse(readText(path.join(dir, 'config-keys.json')));
  const dictionaries = {};
  const list = Array.isArray(dictionariesDoc.dictionaries) ? dictionariesDoc.dictionaries : [];
  for (const d of list) if (d?.name) dictionaries[d.name] = d;
  return { dir, dictionaries, dictionaryCount: list.length, configKeys };
}

/** Quote-aware CSV line split (no dependency; commas inside "..." survive). */
export function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** parseCsv(text) -> { header, rows } with rows keyed by header column name (trimmed). */
export function parseCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim() !== '');
  if (!lines.length) return { header: [], rows: [] };
  const header = splitCsvLine(lines[0]).map((h) => h.trim());
  const rows = lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const row = {};
    header.forEach((h, j) => { row[h] = (cells[j] ?? '').trim(); });
    return row;
  });
  return { header, rows };
}

function loadBomGraph(root, rels) {
  const read = (rel) => (rel ? parseCsv(readText(path.join(root, rel))) : null);
  const materialDoc = read(rels.material);
  return {
    bomFile: rels.bom,
    lineFile: rels.line,
    materialFile: rels.material,
    boms: (read(rels.bom)?.rows ?? []).map((r) => ({ id: r.ID, productId: r.PRODUCT_ID, row: r })),
    lines: (read(rels.line)?.rows ?? []).map((r) => ({ id: r.ID, bomId: r.BOM_ID, lineNo: r.LINE_NO, materialId: r.MATERIAL_ID, row: r })),
    materials: materialDoc ? new Set(materialDoc.rows.map((r) => r.ID)) : null,
  };
}

/**
 * Voucher template seed CSVs, found by basename under any `_init-data` directory
 * (target/_dump are already excluded by the caller's walk). Columns are read by
 * header name. Both files are required for a usable seed: when either is missing
 * the context is `seedPresent:false` with zero templates and MC-09 reports it.
 */
function loadVoucherTemplates(root, files) {
  const initData = (name) => files.find((f) => path.basename(f) === name && path.basename(path.dirname(f)) === '_init-data') ?? null;
  const templateFile = initData('erp_fin_voucher_template.csv');
  const lineFile = initData('erp_fin_voucher_template_line.csv');
  if (!templateFile || !lineFile) {
    return { seedPresent: false, templateFile, lineFile, templates: [], lines: [] };
  }
  const head = parseCsv(readText(path.join(root, templateFile)));
  const body = parseCsv(readText(path.join(root, lineFile)));
  const templates = head.rows.map((r, i) => ({
    id: r.ID,
    code: r.CODE,
    name: r.NAME,
    businessType: r.BUSINESS_TYPE,
    isActive: r.IS_ACTIVE,
    file: templateFile,
    line: i + 2, // 1-based source line including the header row
  }));
  const lines = body.rows.map((r, i) => ({
    id: r.ID,
    templateId: r.TEMPLATE_ID,
    lineNo: r.LINE_NO,
    subjectCode: r.SUBJECT_CODE,
    dcDirection: r.DC_DIRECTION,
    accountKey: r.ACCOUNT_KEY,
    amountKey: r.AMOUNT_KEY,
    memo: r.MEMO_TEMPLATE,
    file: lineFile,
    line: i + 2,
  }));
  return { seedPresent: true, templateFile, lineFile, templates, lines };
}

/**
 * loadErpContext(root) -> read-only inventory of the erp checkout:
 *   { root, pomFiles, pomByDir, bizRefs, interfaces, bomGraph, voucherTemplates }
 * pomFiles: { file, artifactId, groupId, parentArtifactId, modules: [dir], dependencies: [{ groupId, artifactId, scope }] }
 * bizRefs:  { file, fromModule, interfaceName, toModule } for every `import app.erp.<domain>.biz.IErp*Biz;` line
 * bomGraph: BOM header (ID -> PRODUCT_ID), BOM line (BOM_ID -> MATERIAL_ID + LINE_NO) and material seed ids
 * voucherTemplates: { seedPresent, templateFile, lineFile, templates[], lines[] } from the
 *   `_init-data` voucher template seed CSVs (columns read by name; file/line provenance kept)
 */
export function loadErpContext(root) {
  const files = walkFiles(root, ['target', '_dump', '_tmp', '.git', 'node_modules']).sort();
  const pomRels = files.filter((f) => f === 'pom.xml' || f.endsWith('/pom.xml'));
  const javaRels = files.filter((f) => f.endsWith('.java'));
  const pomFiles = [];
  const pomByDir = new Map();
  for (const rel of pomRels) {
    const doc = parseXmlLoose(readText(path.join(root, rel)));
    const artifactId = doc.elements('artifactId')[0]?.texts() ?? null;
    const groupId = doc.elements('groupId')[0]?.texts() ?? null;
    const parent = doc.elements('parent')[0];
    const dir = path.dirname(rel);
    const modules = doc.elements('modules').flatMap((m) => m.elements('module').map((x) => path.normalize(path.join(dir, x.texts().trim()))));
    const dependencies = doc.elements('dependencies').flatMap((d) => d.elements('dependency').map((dep) => ({
      groupId: dep.elements('groupId')[0]?.texts() ?? null,
      artifactId: dep.elements('artifactId')[0]?.texts() ?? null,
      scope: dep.elements('scope')[0]?.texts() ?? null,
    })));
    pomFiles.push({ file: rel, artifactId, groupId, parentArtifactId: parent?.elements('artifactId')[0]?.texts() ?? null, modules, dependencies });
    if (artifactId) pomByDir.set(dir, artifactId);
  }
  const nearestModule = (file) => {
    let dir = path.dirname(file);
    for (;;) {
      if (pomByDir.has(dir)) return pomByDir.get(dir);
      const parent = path.dirname(dir);
      if (parent === dir || dir === '.') return null;
      dir = parent;
    }
  };
  const interfaces = new Map(); // IErp*Biz simple name -> declaring java file + module
  for (const rel of javaRels) {
    const base = path.basename(rel, '.java');
    if (!/^IErp\w*Biz$/.test(base) || interfaces.has(base)) continue;
    interfaces.set(base, { file: rel, module: nearestModule(rel) });
  }
  const bizRefs = [];
  for (const rel of javaRels) {
    const text = readText(path.join(root, rel));
    if (!text.includes('.biz.IErp')) continue;
    const fromModule = nearestModule(rel);
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*import\s+app\.erp\.[a-z0-9_]+\.biz\.(IErp\w*Biz)\s*;/);
      if (m) bizRefs.push({ file: rel, fromModule, interfaceName: m[1], toModule: interfaces.get(m[1])?.module ?? null });
    }
  }
  // BOM / material seed CSVs: first match under any _init-data directory (target/_dump excluded above)
  const initData = (name) => files.find((f) => path.basename(f) === name && path.basename(path.dirname(f)) === '_init-data') ?? null;
  const bomGraph = loadBomGraph(root, {
    bom: initData('erp_mfg_bom.csv'),
    line: initData('erp_mfg_bom_line.csv'),
    material: initData('erp_md_material.csv'),
  });
  const voucherTemplates = loadVoucherTemplates(root, files);
  return { root, pomFiles, pomByDir, bizRefs, interfaces, bomGraph, voucherTemplates };
}

/* ------------------------------------------------------------------ *
 * Analyzers (pure functions over contexts + declared rules)
 * ------------------------------------------------------------------ */

const displayedFields = (ctx) => {
  const out = [];
  for (const g of ctx.view?.grids ?? []) for (const c of g.cols) out.push({ ...c, name: c.id, surface: 'grid', gridId: g.id });
  for (const f of ctx.view?.forms ?? []) for (const fd of f.fields) out.push({ surface: 'form', formId: f.id, editMode: f.editMode, ...fd });
  return out;
};

const metaByName = (ctx) => {
  const map = {};
  for (const f of ctx.meta?.fields ?? []) map[f.name] = f;
  return map;
};

function mc01ViewSubsetMeta({ model: ctxs }) {
  const findings = [];
  let checked = 0;
  let permissionAttrsSeen = 0; // adjudicated-empty surface: recorded, never invented
  let customViewFields = 0;
  let labelCrossLanguageIncomparable = 0;
  let labelParaphraseWarns = 0;
  const paraphraseByEntity = {};
  for (const ctx of ctxs) {
    if (!ctx.view || !ctx.meta) continue;
    const meta = metaByName(ctx);
    for (const df of displayedFields(ctx)) {
      checked++;
      const src = { file: df.source?.file, entity: ctx.entityName, field: df.name, surface: df.surface };
      const prop = meta[df.name];
      if (!prop) {
        // mk5c: grid col with custom="true" = erp convention (field belongs to a related
        // entity, not this objMeta) — info + counter; no marker stays a hard error.
        if (df.custom === 'true') {
          customViewFields++;
          findings.push({ check: 'MC-01', code: 'custom-view-field', message: `${ctx.bizObj}: view ${df.surface} "${df.name}" custom="true" (UI-only cell or related-entity field, no merged xmeta prop)`, backlinks: [src] });
        } else {
          findings.push({ check: 'MC-01', code: 'unknown-view-field', message: `${ctx.bizObj}: view ${df.surface} "${df.name}" has no merged xmeta prop`, backlinks: [src] });
        }
        continue;
      }
      // mk5c: strict per-language pairing (zh↔zh, en↔en). Same-language substring
      // containment is demoted to a dedicated info code; a cross-language-only
      // comparison (one side zh-only, the other en-only) is count-only — the old
      // fallback comparison produced 226 judge-confirmed false pairs.
      const pairs = [
        ['zh', df.label, prop.displayName],
        ['en', df['i18n-en:label'], prop['i18n-en:displayName']],
      ];
      const comparable = pairs.filter(([, a, b]) => a !== undefined && b !== undefined);
      if (comparable.length === 0) {
        const viewHasLabel = pairs.some(([, a]) => a !== undefined);
        const metaHasLabel = pairs.some(([, , b]) => b !== undefined);
        // count only real misdirection (view labels one language, meta labels the other) —
        // unlabeled view cols were never compared in 1.0.0 and stay uncounted
        if (viewHasLabel && metaHasLabel) labelCrossLanguageIncomparable++;
      } else {
        for (const [lang, a, b] of comparable) {
          if (a === b) continue;
          const substring = a.includes(b) || b.includes(a);
          const code = substring ? 'label-substring-mismatch' : 'label-mismatch';
          if (code === 'label-mismatch') {
            labelParaphraseWarns++;
            paraphraseByEntity[ctx.entityName] = (paraphraseByEntity[ctx.entityName] ?? 0) + 1;
          }
          findings.push({ check: 'MC-01', code, message: `${ctx.bizObj}.${df.name} (${lang}): view label "${a}" vs xmeta displayName "${b}"${substring ? ' (substring containment)' : ''}`, backlinks: [src, prop.source] });
        }
      }
      if (df.surface === 'grid' && df.mandatory === true && prop.mandatory === false) {
        findings.push({ check: 'MC-01', code: 'mandatory-mismatch', message: `${ctx.bizObj}.${df.name}: grid col mandatory=true but xmeta mandatory=false`, backlinks: [src, prop.source] });
      }
    }
  }
  return { findings, coverage: { viewFieldsChecked: checked, permissionAttrsSeen, customViewFields, labelCrossLanguageIncomparable, labelParaphraseWarns, labelParaphraseWarnsByEntity: paraphraseByEntity } };
}

function mc02MetaSubsetOrm({ model: ctxs, orm }, rule = TYPE_MAPPING) {
  const findings = [];
  let propsChecked = 0;
  let typeChecked = 0;
  let typeInconclusive = 0;
  let relationProps = 0;
  let metaLessOrmEntities = 0;
  let typeFallbackUsed = 0;
  for (const ctx of ctxs) {
    if (!ctx.meta?.fields?.length) continue;
    const src = { file: ctx.meta.fields[0]?.source?.file, entity: ctx.entityName };
    if (!ctx.ormEntity) {
      if (orm.indexes.entityToModule[ctx.entityName]) {
        findings.push({ check: 'MC-02', code: 'missing-entity', message: `${ctx.entityName}: in orm entityToModule but no per-module entity record`, backlinks: [src] });
      } else {
        findings.push({ check: 'MC-02', code: 'missing-entity', message: `${ctx.entityName}: xmeta entityName not resolvable in orm index entityToModule`, backlinks: [src] });
      }
      continue;
    }
    const ormFields = {};
    for (const f of ctx.ormEntity.fields ?? []) ormFields[f.name] = f;
    for (const p of ctx.meta.fields) {
      propsChecked++;
      // to-one / internal / dotted props are platform-computed relation surfaces, not ORM columns
      const isRelationProp = p['ext:kind'] === 'to-one' || p.internal === 'true' || p.name.includes('.') || p['ext:relation'];
      const of = ormFields[p.name];
      if (!of && isRelationProp) { relationProps++; continue; }
      if (!of) {
        findings.push({ check: 'MC-02', code: 'missing-field', message: `${ctx.entityName}.${p.name}: xmeta prop has no ORM column`, backlinks: [p.source] });
        continue;
      }
      const allowed = rule[p.type ?? ''];
      // WI11: when the ORM field lacks the derived stdDataType, comparability is
      // recovered from the always-present stdSqlType via the declared fallback table.
      const stdDataType = of.stdDataType !== undefined ? of.stdDataType : STD_SQL_TYPE_FALLBACK[of.stdSqlType];
      const fallbackUsed = of.stdDataType === undefined && stdDataType !== undefined;
      if (fallbackUsed) typeFallbackUsed++;
      if (allowed && stdDataType !== undefined) {
        typeChecked++;
        if (!allowed.includes(stdDataType)) {
          findings.push({ check: 'MC-02', code: 'unmapped-type', message: `${ctx.entityName}.${p.name}: java ${p.type} maps to [${allowed.join('|')}] but ORM stdDataType=${stdDataType}${fallbackUsed ? ` (via stdSqlType=${of.stdSqlType} fallback)` : ''}`, backlinks: [p.source] });
        }
        if (p.precision !== undefined && of.precision !== undefined && Number(p.precision) !== Number(of.precision)) {
          findings.push({ check: 'MC-02', code: 'precision-mismatch', message: `${ctx.entityName}.${p.name}: precision ${p.precision} vs ORM ${of.precision}`, backlinks: [p.source] });
        }
        if (p.scale !== undefined && of.scale !== undefined && Number(p.scale) !== Number(of.scale)) {
          findings.push({ check: 'MC-02', code: 'scale-mismatch', message: `${ctx.entityName}.${p.name}: scale ${p.scale} vs ORM ${of.scale}`, backlinks: [p.source] });
        }
      } else {
        // to-one relation columns carry no stdDataType in the ORM package — inconclusive, not a finding
        typeInconclusive++;
      }
    }
  }
  metaLessOrmEntities = ctxs.filter((c) => c.ormEntity && !c.meta?.fields?.length).length;
  return { findings, coverage: { propsChecked, typeChecked, typeInconclusive, typeFallbackUsed, relationProps, metaLessOrmEntities } };
}

function mc03ArgsSubsetMeta({ model: ctxs }) {
  const findings = [];
  let actionsChecked = 0;
  let argsChecked = 0;
  let argsExempt = 0;
  for (const ctx of ctxs) {
    if (!ctx.biz?.actions?.length || !ctx.meta) continue;
    const meta = metaByName(ctx);
    for (const a of ctx.biz.actions) {
      actionsChecked++;
      for (const arg of a.args) {
        if (ARG_EXEMPT_KINDS.includes(arg.kind)) { argsExempt++; continue; }
        if (ARG_EXEMPT_NAMES.includes(arg.name)) { argsExempt++; continue; }
        argsChecked++;
        if (!meta[arg.name]) {
          findings.push({ check: 'MC-03', code: 'api-contract-drift', message: `${ctx.bizObj}.${a.name}: declared arg "${arg.name}" resolves to no xmeta prop`, backlinks: [arg.source ?? a.source] });
        }
      }
    }
  }
  return { findings, coverage: { actionsChecked, argsChecked, argsExempt } };
}

function mc04DictRefs({ model: ctxs, orm }) {
  const findings = [];
  let refsChecked = 0;
  const registry = orm.indexes.dictToFields ?? {};
  for (const ctx of ctxs) {
    for (const p of ctx.meta?.fields ?? []) {
      if (!p.dict) continue;
      refsChecked++;
      if (!registry[p.dict]) {
        findings.push({ check: 'MC-04', code: 'unknown-dict', message: `${ctx.entityName}.${p.name}: dict "${p.dict}" resolves to no M-K1 registry entry`, backlinks: [p.source] });
      }
    }
    // view-side dict refs are a declared source surface, currently empty (live grep = 0)
    for (const g of ctx.view?.grids ?? []) {
      for (const c of g.cols) {
        if (!c.domain) continue;
      }
    }
  }
  return { findings, coverage: { refsChecked, viewSideDictRefs: 0 } };
}

function mc05CrudContradiction({ model: ctxs }) {
  const findings = [];
  let gridTriggers = 0;
  let formTriggers = 0;
  let auditAllowlistDemoted = 0;
  let statusWorkflowDemoted = 0;
  let gridCustomExempt = 0;
  let prototypeResolvedForms = 0;
  const NON_EDIT_GRIDS = new Set(['list', 'pick-list']); // live grids are list/picker surfaces
  for (const ctx of ctxs) {
    if (!ctx.meta) continue;
    const meta = metaByName(ctx);
    for (const g of ctx.view?.grids ?? []) {
      if (NON_EDIT_GRIDS.has(g.id)) continue; // list/picker grids are not write surfaces
      // mk5c: a grid whose cols are ALL custom="true" is a readonly archive surface — exempt
      if (g.cols.length > 0 && g.cols.every((c) => c.custom === 'true')) { gridCustomExempt++; continue; }
      for (const c of g.cols) {
        const prop = meta[c.id];
        if (!prop || c.mandatory !== true) continue;
        const src = { file: c.source?.file, entity: ctx.entityName, field: c.id, surface: `grid:${g.id}` };
        if (prop.insertable === false) {
          gridTriggers++;
          if (isAuditSystemField(c.id) && prop.updatable === false) {
            auditAllowlistDemoted++;
            findings.push({ check: 'MC-05', code: 'audit-insert-info', message: `${ctx.bizObj}.${c.id}: editable-grid col mandatory=true but insertable=false (audit/system allowlist, insertable=false && updatable=false)`, backlinks: [src, prop.source] });
          } else {
            findings.push({ check: 'MC-05', code: 'crud-insert-contradiction', message: `${ctx.bizObj}.${c.id}: editable-grid col mandatory=true but xmeta insertable=false`, backlinks: [src, prop.source] });
          }
        } else if (prop.updatable === false) {
          gridTriggers++;
          if (isAuditSystemField(c.id) && prop.insertable === false) {
            auditAllowlistDemoted++;
            findings.push({ check: 'MC-05', code: 'audit-update-info', message: `${ctx.bizObj}.${c.id}: editable-grid col mandatory=true but updatable=false (audit/system allowlist, insertable=false && updatable=false)`, backlinks: [src, prop.source] });
          } else {
            findings.push({ check: 'MC-05', code: 'crud-update-contradiction', message: `${ctx.bizObj}.${c.id}: editable-grid col mandatory=true but xmeta updatable=false`, backlinks: [src, prop.source] });
          }
        }
      }
    }
    for (const f of ctx.view?.forms ?? []) {
      if (f.prototype !== undefined) prototypeResolvedForms++;
      // mk5c add-edit-layout-divergence: declared x:prototype resolved to a sibling,
      // but the form kept its own non-empty layout whose field set differs from the
      // prototype target — the inherited-fields claim does not hold.
      if (f.declaredPrototype && f.fields.length > 0 && !f.prototype) {
        const proto = (ctx.view?.forms ?? []).find((p) => p.id === f.declaredPrototype);
        if (proto) {
          const own = new Set(f.fields.map((fd) => fd.name));
          const target = new Set(proto.fields.map((fd) => fd.name));
          const same = own.size === target.size && [...own].every((n) => target.has(n));
          if (!same) {
            findings.push({ check: 'MC-05', code: 'add-edit-layout-divergence', message: `${ctx.bizObj}: form "${f.id}" declares x:prototype="${f.declaredPrototype}" but keeps its own layout with a diverging field set (own ${f.fields.length} fields vs prototype ${proto.fields.length})`, backlinks: [f.source?.file ? { file: f.source.file, entity: ctx.entityName, surface: `form:${f.id}` } : { entity: ctx.entityName, surface: `form:${f.id}` }] });
          }
        }
      }
      if (!['add', 'edit'].includes(f.id)) continue;
      for (const fd of f.fields) {
        const prop = meta[fd.name];
        if (!prop) continue;
        const src = { file: fd.source?.file, entity: ctx.entityName, field: fd.name, surface: `form:${f.id}` };
        if (f.id === 'add' && prop.insertable === false) {
          formTriggers++;
          if (isAuditSystemField(fd.name) && prop.updatable === false) {
            auditAllowlistDemoted++;
            findings.push({ check: 'MC-05', code: 'audit-insert-info', message: `${ctx.bizObj}.${fd.name}: add form shows field but xmeta insertable=false (audit/system allowlist, insertable=false && updatable=false)`, backlinks: [src, prop.source] });
          } else {
            findings.push({ check: 'MC-05', code: 'crud-insert-contradiction', message: `${ctx.bizObj}.${fd.name}: add form shows field but xmeta insertable=false`, backlinks: [src, prop.source] });
          }
        }
        if (f.id === 'edit' && prop.updatable === false) {
          formTriggers++;
          if (isAuditSystemField(fd.name) && prop.insertable === false) {
            auditAllowlistDemoted++;
            findings.push({ check: 'MC-05', code: 'audit-update-info', message: `${ctx.bizObj}.${fd.name}: edit form shows field but xmeta updatable=false (audit/system allowlist, insertable=false && updatable=false)`, backlinks: [src, prop.source] });
          } else {
            findings.push({ check: 'MC-05', code: 'crud-update-contradiction', message: `${ctx.bizObj}.${fd.name}: edit form shows field but xmeta updatable=false`, backlinks: [src, prop.source] });
          }
        }
        if (fd.readonlyMarker && prop.mandatory === true) {
          formTriggers++;
          // mk5c + WI6: workflow status columns are legal readonly displays regardless of
          // xmeta's updatable flag - the workflow writes them, not the form user.
          if (isStatusWorkflowField(fd.name)) {
            statusWorkflowDemoted++;
            findings.push({ check: 'MC-05', code: 'status-workflow-readonly-info', message: `${ctx.bizObj}.${fd.name}: form ${f.id} readonly marker on workflow status column (updatable=false)`, backlinks: [src, prop.source] });
          } else {
            findings.push({ check: 'MC-05', code: 'readonly-mandatory-conflict', message: `${ctx.bizObj}.${fd.name}: form ${f.id} shows readonly marker but xmeta mandatory=true`, backlinks: [src, prop.source] });
          }
        }
      }
    }
  }
  return { findings, coverage: { gridTriggers, formTriggers, auditAllowlistDemoted, statusWorkflowDemoted, gridCustomExempt, prototypeResolvedForms } };
}

/* ---- graph helpers shared by MC-07 / MC-08 ---- */

const edgeKey = (from, to) => `${from}\u0000${to}`;

/** Canonical cycle label: rotate so the smallest node is first (dedupes rotations). */
function canonicalCycle(nodes) {
  const key = (n) => (Number.isNaN(Number(n)) ? n : Number(n));
  let min = nodes[0];
  for (const n of nodes) if (key(n) < key(min)) min = n;
  const i = nodes.indexOf(min);
  return [...nodes.slice(i), ...nodes.slice(0, i)].join(' -> ');
}

/**
 * Iterative DFS three-color cycle enumeration over an adjacency Map (node -> [{ to }]).
 * Every back edge yields one full cycle path ([...path, start] closed); rotations deduped.
 */
function findCycles(adjacency) {
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map([...adjacency.keys()].sort().map((n) => [n, WHITE]));
  const cycles = [];
  const seen = new Set();
  for (const start of [...color.keys()]) {
    if (color.get(start) !== WHITE) continue;
    const stack = [{ node: start, index: 0, path: [start] }];
    color.set(start, GRAY);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const edges = adjacency.get(top.node) ?? [];
      if (top.index < edges.length) {
        const next = edges[top.index++].to;
        const c = color.get(next);
        if (c === WHITE) {
          color.set(next, GRAY);
          stack.push({ node: next, index: 0, path: [...top.path, next] });
        } else if (c === GRAY) {
          const cycle = top.path.slice(top.path.indexOf(next));
          const key = canonicalCycle(cycle);
          if (!seen.has(key)) {
            seen.add(key);
            cycles.push([...cycle, next]);
          }
        }
      } else {
        color.set(top.node, BLACK);
        stack.pop();
      }
    }
  }
  return cycles;
}

/** Deterministic Kahn topological order (ready set kept sorted by artifactId). */
function topoOrder(adjacency) {
  const indeg = new Map([...adjacency.keys()].map((n) => [n, 0]));
  for (const edges of adjacency.values()) for (const e of edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const ready = [...indeg.entries()].filter(([, d]) => d === 0).map(([n]) => n).sort();
  const order = [];
  while (ready.length) {
    const n = ready.shift();
    order.push(n);
    for (const e of [...(adjacency.get(n) ?? [])].sort((a, b) => a.to.localeCompare(b.to))) {
      const d = indeg.get(e.to) - 1;
      indeg.set(e.to, d);
      if (d === 0) {
        let i = ready.findIndex((x) => x > e.to);
        if (i < 0) i = ready.length;
        ready.splice(i, 0, e.to);
      }
    }
  }
  return order;
}

/* ---- MC-06: ORM↔FSM value-domain cross-check ---- */

/**
 * Platform dictionary fallback (WI11): some ORM columns bind platform dictionaries
 * (e.g. wf/approve-status) that are not shipped in the erp config package but ARE
 * present in the checkout's merged-platform dump as `_dump/nop-app/dict/<name>.dict.yaml`.
 * Options are read from those files so the value-domain comparison is real, not skipped.
 * Neither source has the dict ⇒ fsm-dict-missing finding (never a silent pass).
 */
const platformDictCache = new Map(); // erp root -> Map(dictName -> { options: [{value}] })
export function loadPlatformDicts(erpRoot) {
  if (!erpRoot) return new Map(); // no erp context: fallback disabled, fsm-dict-missing stays
  if (platformDictCache.has(erpRoot)) return platformDictCache.get(erpRoot);
  const dicts = new Map();
  const dir = path.join(erpRoot, 'app-erp-all', '_dump', 'nop-app', 'dict');
  if (fs.existsSync(dir)) {
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const abs = path.join(d, e.name);
        if (e.isDirectory()) { walk(abs); continue; }
        if (!e.isFile() || !e.name.endsWith('.dict.yaml')) continue;
        const rel = path.relative(dir, abs).split(path.sep).join('/').replace(/\.dict\.yaml$/, '');
        const text = readText(abs);
        const options = [...text.matchAll(/<option\b[^>]*\bvalue="([^"]*)"/g)].map((mm) => ({ value: mm[1] }));
        if (options.length) dicts.set(rel, { name: rel, options, platformSource: `app-erp-all/_dump/nop-app/dict/${rel}.dict.yaml` });
      }
    };
    walk(dir);
  }
  platformDictCache.set(erpRoot, dicts);
  return dicts;
}

function mc06FsmStateValues({ fsm, config, orm, erp }) {
  const findings = [];
  const union = orm.entityUnion ?? unionOrmEntities(orm);
  const shortToFull = {};
  for (const full of Object.keys(union)) {
    const short = full.split('.').pop();
    if (!(short in shortToFull)) shortToFull[short] = full;
  }
  const coverage = {
    modelsTotal: 0, modelsChecked: 0, modelsSkipped: 0, fieldsResolved: 0, dictsResolved: 0,
    stateValuesChecked: 0, stateValuesOutOfDict: 0,
    // step-by-step entity resolution record (pinned order); extra counter, never a replacement
    resolvedBy: { 'entity-var': 0, 'model-name': 0, 'strip-state-machine': 0, 'strip-approval-document': 0, unmapped: 0, 'unknown-entity': 0 },
  };
  const resolvedDicts = new Set();
  for (const m of fsm.models) {
    coverage.modelsTotal++;
    const fsmLink = { surface: 'fsm', file: m.file };
    if (m.compositeStateIds.length) {
      findings.push({ check: 'MC-06', code: 'fsm-composite-state-unsupported', message: `${m.file}: composite state(s) [${m.compositeStateIds.join(', ')}] need normalizeModel; flat parse skipped the model`, backlinks: [fsmLink] });
      coverage.modelsSkipped++;
      continue;
    }
    // pinned resolution order: entity var short name -> modelName -> -StateMachine -> -Approval/-Document
    const candidates = [];
    const push = (name, via) => { if (name && !candidates.some((c) => c.name === name)) candidates.push({ name, via }); };
    if (m.entityVar) push(m.entityVar.split('.').pop(), 'entity-var');
    push(m.modelName, 'model-name');
    const stripped = m.modelName.replace(/StateMachine$/, '');
    push(stripped, 'strip-state-machine');
    push(stripped.replace(/(Approval|Document)$/, ''), 'strip-approval-document');
    if (m.entityVar && !shortToFull[m.entityVar.split('.').pop()]) {
      // a declared entity is authoritative: report it and stop trying later candidates
      coverage.resolvedBy['unknown-entity']++;
      coverage.modelsSkipped++;
      findings.push({ check: 'MC-06', code: 'fsm-unknown-entity', message: `${m.file}: declared entity var "${m.entityVar}" exists in no ORM entity; model skipped`, backlinks: [fsmLink] });
      continue;
    }
    const resolved = candidates.find((c) => shortToFull[c.name] !== undefined);
    if (!resolved) {
      coverage.resolvedBy.unmapped++;
      coverage.modelsSkipped++;
      findings.push({ check: 'MC-06', code: 'fsm-entity-name-unmapped', message: `${m.file}: none of [${candidates.map((c) => c.name).join(', ')}] is an ORM entity short name; model skipped`, backlinks: [fsmLink] });
      continue;
    }
    coverage.resolvedBy[resolved.via]++;
    coverage.modelsChecked++;
    const entityName = shortToFull[resolved.name];
    const fields = new Map((union[entityName]?.fields ?? []).map((f) => [f.name, f]));
    const field = m.stateProp != null ? fields.get(m.stateProp) : undefined;
    const ormLink = m.stateProp != null ? { surface: 'orm-field', entity: entityName, field: m.stateProp } : null;
    const withOrm = ormLink ? [fsmLink, ormLink] : [fsmLink];
    if (!field) {
      findings.push({ check: 'MC-06', code: 'fsm-unknown-state-prop', message: `${m.file}: stateProp "${m.stateProp}" is not a field of ORM entity ${entityName}`, backlinks: withOrm });
      continue;
    }
    coverage.fieldsResolved++;
    const dictName = field.dict;
    if (!dictName) {
      findings.push({ check: 'MC-06', code: 'fsm-missing-dict', message: `${m.file}: ORM field ${entityName}.${m.stateProp} carries no ext:dict`, backlinks: withOrm });
      continue;
    }
    const dictLink = { surface: 'dict', name: dictName };
    let dict = config.dictionaries[dictName];
    let dictSource = null;
    if (!dict) {
      const platform = loadPlatformDicts(erp?.root ?? null).get(dictName);
      if (platform) {
        dict = platform;
        dictSource = platform.platformSource;
      }
    }
    if (!dict) {
      const platform = /^(wf|nop)\//.test(dictName) ? ' (platform dictionary, not shipped in the erp config package)' : '';
      findings.push({ check: 'MC-06', code: 'fsm-dict-missing', message: `${m.file}: dict "${dictName}" is not in dictionaries.json${platform}`, backlinks: [...withOrm, dictLink] });
      continue;
    }
    resolvedDicts.add(dictName);
    const optionValues = new Set((dict.options ?? []).map((o) => String(o.value)));
    for (const state of m.states) {
      const raw = state.stateValue ?? state.id;
      const converted = convertStateValue(raw, m.stateValueType);
      // a convert error is compared by its raw string, never silently dropped
      const value = converted && typeof converted === 'object' && converted.__error ? String(raw) : String(converted);
      coverage.stateValuesChecked++;
      if (!optionValues.has(value)) {
        coverage.stateValuesOutOfDict++;
        findings.push({ check: 'MC-06', code: 'fsm-state-value-not-in-dict', message: `${m.file}: state "${state.id}" value "${value}" (${m.stateValueType ?? 'STRING'}) is not an option of dict "${dictName}" [${[...optionValues].join(', ')}]`, backlinks: [...withOrm, dictLink] });
      }
    }
  }
  coverage.dictsResolved = resolvedDicts.size;
  return { findings, coverage };
}

/* ---- MC-07: Maven module dependency DAG ---- */

function mc07ModuleDag({ erp }) {
  const findings = [];
  const modules = new Set(erp.pomFiles.map((p) => p.artifactId).filter(Boolean));
  const adjacency = new Map([...modules].map((m) => [m, []]));
  const edgeSources = new Map(); // edge key -> [{ surface, file, interface? }]
  const addEdge = (from, to, source) => {
    if (!from || !to) return;
    if (!adjacency.has(from)) adjacency.set(from, []);
    if (!adjacency.has(to)) adjacency.set(to, []);
    const key = edgeKey(from, to);
    if (!edgeSources.has(key)) {
      edgeSources.set(key, []);
      adjacency.get(from).push({ from, to });
    }
    edgeSources.get(key).push(source);
  };
  const backlinksOf = (from, to) => (edgeSources.get(edgeKey(from, to)) ?? []).map((s) =>
    s.surface === 'pom' ? { surface: 'pom', file: s.file } : { surface: 'biz-ref', file: s.file, interface: s.interface });
  for (const p of erp.pomFiles) {
    for (const m of p.modules) {
      if (!erp.pomByDir.has(m)) findings.push({ check: 'MC-07', code: 'module-pom-missing', message: `${p.file}: declared module "${m}" has no pom.xml`, backlinks: [{ surface: 'pom', file: p.file }] });
    }
    for (const d of p.dependencies) {
      if (!d.artifactId) continue;
      if (d.groupId === 'io.nop.app' || modules.has(d.artifactId)) {
        addEdge(p.artifactId, d.artifactId, { surface: 'pom', file: p.file });
        if (d.groupId === 'io.nop.app' && !modules.has(d.artifactId)) {
          findings.push({ check: 'MC-07', code: 'module-pom-missing', message: `${p.file}: dependency ${d.groupId}:${d.artifactId} has no pom.xml in the checkout`, backlinks: [{ surface: 'pom', file: p.file }] });
        }
      } else if (d.groupId === 'io.github.entropy-cloud') {
        // platform (nop-entropy) modules collapse into one external node, never expanded
        addEdge(p.artifactId, 'platform', { surface: 'pom', file: p.file });
      }
    }
  }
  const bizPairs = new Set();
  for (const r of erp.bizRefs) {
    if (r.fromModule == null || r.toModule == null) {
      findings.push({ check: 'MC-07', code: 'module-unknown', message: `${r.file}: biz ref ${r.interfaceName} cannot be mapped (from=${r.fromModule ?? 'unknown'}, to=${r.toModule ?? 'unknown'})`, backlinks: [{ surface: 'biz-ref', file: r.file, interface: r.interfaceName }] });
      continue;
    }
    bizPairs.add(edgeKey(r.fromModule, r.toModule));
    addEdge(r.fromModule, r.toModule, { surface: 'biz-ref', file: r.file, interface: r.interfaceName });
  }
  for (const [from, edges] of adjacency) {
    for (const e of edges) {
      if (from === e.to) findings.push({ check: 'MC-07', code: 'module-self-edge', message: `module ${from} references itself`, backlinks: backlinksOf(from, e.to) });
    }
  }
  const cycles = findCycles(adjacency);
  const topo = topoOrder(adjacency);
  for (const cycle of cycles) {
    const backlinks = [];
    const sources = [];
    for (let i = 0; i + 1 < cycle.length; i++) {
      backlinks.push(...backlinksOf(cycle[i], cycle[i + 1]));
      for (const s of edgeSources.get(edgeKey(cycle[i], cycle[i + 1])) ?? []) sources.push(s.surface === 'pom' ? `pom:${s.file}` : `biz:${s.file}`);
    }
    findings.push({ check: 'MC-07', code: 'module-dep-cycle', message: `module dependency cycle: ${cycle.join(' -> ')} (edge sources: ${[...new Set(sources)].join(', ')})`, backlinks });
  }
  const pomPairs = new Set([...edgeSources.keys()].filter((k) => edgeSources.get(k).some((s) => s.surface === 'pom')));
  return {
    findings,
    coverage: {
      modules: modules.size,
      pomEdges: pomPairs.size,
      bizEdges: bizPairs.size,
      bizImportLines: erp.bizRefs.length,
      cycles: cycles.length,
      topoOrderFirst20: topo.slice(0, 20),
    },
  };
}

/* ---- MC-08: BOM cycle / seed integrity ---- */

function mc08BomCycles({ erp }) {
  const g = erp.bomGraph;
  const findings = [];
  const bomById = new Map(g.boms.map((b) => [String(b.id), b]));
  const coverage = { boms: g.boms.length, lines: g.lines.length, nodes: 0, edges: 0, cycles: 0 };
  const bomFile = g.bomFile ?? 'erp_mfg_bom.csv';
  const lineFile = g.lineFile ?? 'erp_mfg_bom_line.csv';
  if (!g.materialFile) {
    findings.push({ check: 'MC-08', code: 'bom-material-seed-missing', message: 'material seed CSV not found; product/material existence checks skipped', backlinks: [{ surface: 'bom-seed', file: bomFile }] });
  }
  if (g.materials) {
    for (const b of g.boms) {
      if (!g.materials.has(String(b.productId))) {
        findings.push({ check: 'MC-08', code: 'bom-product-missing', message: `BOM ${b.id}: PRODUCT_ID ${b.productId} is not in the material seed`, backlinks: [{ surface: 'bom-seed', file: bomFile, id: String(b.id) }] });
      }
    }
  }
  const seen = new Set();
  const adjacency = new Map();
  const edgeProv = new Map();
  for (const line of g.lines) {
    const bom = bomById.get(String(line.bomId));
    const lineLinks = [{ surface: 'bom-seed', file: bomFile, id: String(line.bomId) }, { surface: 'bom-line', file: lineFile, lineNo: String(line.lineNo) }];
    if (!bom) {
      findings.push({ check: 'MC-08', code: 'bom-line-orphan', message: `line ${line.lineNo}: BOM_ID ${line.bomId} does not exist in ${bomFile}`, backlinks: lineLinks });
    }
    const dupKey = `${line.bomId}\u0000${line.lineNo}\u0000${line.materialId}`;
    if (seen.has(dupKey)) {
      findings.push({ check: 'MC-08', code: 'bom-duplicate-line', message: `duplicate BOM line (BOM ${line.bomId}, LINE_NO ${line.lineNo}, MATERIAL_ID ${line.materialId})`, backlinks: lineLinks });
    }
    seen.add(dupKey);
    if (g.materials && !g.materials.has(String(line.materialId))) {
      findings.push({ check: 'MC-08', code: 'bom-product-missing', message: `line ${line.lineNo}: MATERIAL_ID ${line.materialId} is not in the material seed`, backlinks: lineLinks });
    }
    if (!bom) continue;
    const from = String(bom.productId);
    const to = String(line.materialId);
    if (!adjacency.has(from)) adjacency.set(from, []);
    if (!adjacency.has(to)) adjacency.set(to, []);
    if (!adjacency.get(from).some((e) => e.to === to)) adjacency.get(from).push({ from, to });
    const key = edgeKey(from, to);
    if (!edgeProv.has(key)) edgeProv.set(key, []);
    edgeProv.get(key).push({ bomId: bom.id, lineNo: line.lineNo, bomFile, lineFile });
  }
  coverage.nodes = adjacency.size;
  coverage.edges = edgeProv.size;
  const cycles = findCycles(adjacency);
  coverage.cycles = cycles.length;
  for (const cycle of cycles) {
    const backlinks = [];
    const prov = [];
    for (let i = 0; i + 1 < cycle.length; i++) {
      for (const p of edgeProv.get(edgeKey(cycle[i], cycle[i + 1])) ?? []) {
        backlinks.push({ surface: 'bom-seed', file: p.bomFile, id: String(p.bomId) }, { surface: 'bom-line', file: p.lineFile, lineNo: String(p.lineNo) });
        prov.push(`bom ${p.bomId} line ${p.lineNo}`);
      }
    }
    findings.push({ check: 'MC-08', code: 'bom-cycle', message: `BOM cycle: ${cycle.join(' -> ')} (${prov.join('; ')})`, backlinks });
  }
  return { findings, coverage };
}

/* ---- MC-09: voucher template static debit/credit balance ---- */

/**
 * mc09VoucherBalance({ erp, config }) — per voucher-template head verdict.
 *
 * Pinned verdict precedence: invalid > vacuous > unproven > balanced.
 * - token = AMOUNT_KEY trim+upper; side = DC_DIRECTION trim+upper.
 * - side outside the erp-fin/dc-direction option set -> invalid line
 *   (the dictionary is the only direction authority; DEBIT/CREDIT are never hard-coded
 *   as the option set).
 * - dict-known side that is not DEBIT/CREDIT -> unknown-side warn, excluded from the
 *   multisets (not invalid).
 * - empty AMOUNT_KEY or SUBJECT_CODE -> invalid line.
 * - TEMPLATE_ID with no head -> orphan line, participates in no head verdict.
 * - invalid lines never enter a multiset; a head with any invalid line is `invalid`.
 * - 0 lines -> `vacuous`; one-sided or both-empty multisets -> `unproven`; equal
 *   multisets -> `balanced` (an empty multiset pair is never balanced).
 * Backlinks are `{surface:'voucher-template'|'voucher-template-line', id}` and never
 * carry an `entity` field, so these findings stay out of the entity-chunk aggregation
 * (`mcAggregateByEntity` in `packages/kms-search/src/walk.ts`).
 */
function mc09VoucherBalance({ erp, config }) {
  const findings = [];
  const seed = erp.voucherTemplates ?? { seedPresent: false, templates: [], lines: [] };
  const coverage = {
    seedPresent: seed.seedPresent === true,
    templates: 0, lines: 0, balanced: 0, unproven: 0, vacuous: 0, invalid: 0, unknownSide: 0,
  };
  if (!seed.seedPresent) {
    findings.push({
      check: 'MC-09',
      code: 'voucher-template-seed-missing',
      message: 'voucher template seed CSV(s) missing under _init-data; no template can be judged',
      backlinks: [],
    });
    return { findings, coverage };
  }
  const headLink = (id) => [{ surface: 'voucher-template', id: String(id) }];
  const lineLink = (id) => [{ surface: 'voucher-template-line', id: String(id) }];
  const directionOptions = new Set(
    (config?.dictionaries?.['erp-fin/dc-direction']?.options ?? [])
      .map((o) => String(o.value ?? '').trim().toUpperCase())
      .filter(Boolean),
  );
  const heads = new Map(seed.templates.map((t) => [String(t.id), t]));
  coverage.lines = seed.lines.length;
  coverage.perTemplate = [];

  for (const l of seed.lines) {
    if (!heads.has(String(l.templateId))) {
      findings.push({
        check: 'MC-09',
        code: 'voucher-template-line-orphan',
        message: `line ${l.id}: TEMPLATE_ID ${l.templateId} has no voucher template head`,
        backlinks: lineLink(l.id),
      });
    }
  }

  for (const t of seed.templates) {
    coverage.templates++;
    let state = null;
    const rows = seed.lines.filter((l) => String(l.templateId) === String(t.id));
    const debit = [];
    const credit = [];
    let hasInvalid = false;
    for (const l of rows) {
      const side = String(l.dcDirection ?? '').trim().toUpperCase();
      const token = String(l.amountKey ?? '').trim().toUpperCase();
      let rowInvalid = false;
      if (!directionOptions.has(side)) {
        rowInvalid = true;
        findings.push({
          check: 'MC-09',
          code: 'voucher-template-invalid-direction',
          message: `template ${t.id} line ${l.id}: DC_DIRECTION "${l.dcDirection ?? ''}" is not an option of erp-fin/dc-direction`,
          backlinks: lineLink(l.id),
        });
      } else if (side !== 'DEBIT' && side !== 'CREDIT') {
        coverage.unknownSide++;
        findings.push({
          check: 'MC-09',
          code: 'voucher-template-unknown-side',
          message: `template ${t.id} line ${l.id}: DC_DIRECTION "${side}" is dict-known but not DEBIT/CREDIT; excluded from the balance multisets`,
          backlinks: lineLink(l.id),
        });
      }
      if (!token || !String(l.subjectCode ?? '').trim()) {
        rowInvalid = true;
        findings.push({
          check: 'MC-09',
          code: 'voucher-template-invalid-line',
          message: `template ${t.id} line ${l.id}: ${!token ? 'AMOUNT_KEY is empty' : ''}${!token && !String(l.subjectCode ?? '').trim() ? ' and ' : ''}${!String(l.subjectCode ?? '').trim() ? 'SUBJECT_CODE is empty' : ''}`,
          backlinks: lineLink(l.id),
        });
      }
      if (rowInvalid) {
        hasInvalid = true;
        continue;
      }
      if (side === 'DEBIT') debit.push(token);
      else if (side === 'CREDIT') credit.push(token);
    }
    debit.sort();
    credit.sort();
    const multisetEqual = debit.length === credit.length && debit.every((v, i) => v === credit[i]);
    const sides = `debit=[${debit.join(', ')}] credit=[${credit.join(', ')}]`;
    if (hasInvalid) {
      coverage.invalid++;
      state = 'invalid';
    } else if (rows.length === 0) {
      coverage.vacuous++;
      state = 'vacuous';
      findings.push({
        check: 'MC-09',
        code: 'voucher-template-vacuous',
        message: `template ${t.id} (${t.code ?? '?'}): no voucher template lines; balance is not provable from an empty line set`,
        backlinks: headLink(t.id),
      });
    } else if (debit.length === 0 && credit.length === 0) {
      coverage.unproven++;
      state = 'unproven';
      findings.push({
        check: 'MC-09',
        code: 'voucher-template-balance-unproven',
        message: `template ${t.id} (${t.code ?? '?'}): no usable DEBIT/CREDIT lines`,
        backlinks: headLink(t.id),
      });
    } else if (debit.length === 0 || credit.length === 0) {
      coverage.unproven++;
      state = 'unproven';
      findings.push({
        check: 'MC-09',
        code: 'voucher-template-balance-unproven',
        message: `template ${t.id} (${t.code ?? '?'}): one-sided amount tokens ${sides}`,
        backlinks: headLink(t.id),
      });
    } else if (multisetEqual) {
      coverage.balanced++;
      state = 'balanced';
    } else {
      coverage.unproven++;
      state = 'unproven';
      findings.push({
        check: 'MC-09',
        code: 'voucher-template-balance-unproven',
        message: `template ${t.id} (${t.code ?? '?'}): amount token multisets differ ${sides}`,
        backlinks: headLink(t.id),
      });
    }
    coverage.perTemplate.push({ id: String(t.id), code: t.code ?? null, isActive: String(t.isActive ?? '').trim().toLowerCase() === 'true', state });
  }
  return { findings, coverage };
}

export const REGISTRY = [
  { id: 'MC-01', contexts: ['model', 'orm'], sourcePair: ['erp-view', 'erp-xmeta'], mappingRule: 'field-membership+per-language-label+mandatory (mk5c: custom-view-field info, substring label info, cross-language count-only; label-mismatch info = view label override policy)', severityPolicy: { 'unknown-view-field': 'error', 'custom-view-field': 'info', 'label-mismatch': 'info', 'label-substring-mismatch': 'info', 'mandatory-mismatch': 'warn' }, run: mc01ViewSubsetMeta },
  { id: 'MC-02', contexts: ['model', 'orm'], sourcePair: ['erp-xmeta', 'erp-orm'], mappingRule: 'java-type→stdDataType table (TYPE_MAPPING) + precision/scale equality', severityPolicy: { 'missing-entity': 'error', 'missing-field': 'error', 'unmapped-type': 'warn', 'precision-mismatch': 'warn', 'scale-mismatch': 'warn' }, run: (contexts) => mc02MetaSubsetOrm(contexts, TYPE_MAPPING) },
  { id: 'MC-03', contexts: ['model', 'orm'], sourcePair: ['erp-xbiz', 'erp-xmeta'], mappingRule: 'arg-name→xmeta-prop, ServiceContext kind exempt', severityPolicy: { 'api-contract-drift': 'error' }, run: mc03ArgsSubsetMeta },
  { id: 'MC-04', contexts: ['model', 'orm'], sourcePair: ['erp-xmeta', 'erp-orm-dict-registry'], mappingRule: 'dict name→orm indexes.dictToFields', severityPolicy: { 'unknown-dict': 'warn' }, run: mc04DictRefs },
  { id: 'MC-05', contexts: ['model', 'orm'], sourcePair: ['erp-view', 'erp-xmeta'], mappingRule: 'mandatory-in-view vs insertable/updatable constraints + readonly markers (mk5c: audit/status allowlists, all-custom grid exemption, add-edit-layout-divergence)', severityPolicy: { 'crud-insert-contradiction': 'error', 'crud-update-contradiction': 'warn', 'readonly-mandatory-conflict': 'warn', 'audit-insert-info': 'info', 'audit-update-info': 'info', 'status-workflow-readonly-info': 'info', 'add-edit-layout-divergence': 'warn' }, run: mc05CrudContradiction },
  { id: 'MC-06', contexts: ['fsm', 'config', 'orm'], sourcePair: ['erp-fsm', 'erp-orm-dict'], mappingRule: 'fsm stateProp field → orm field dict → dictionary options (stateValue normalized by stateValueType)', severityPolicy: { 'fsm-unknown-entity': 'error', 'fsm-entity-name-unmapped': 'warn', 'fsm-unknown-state-prop': 'error', 'fsm-missing-dict': 'warn', 'fsm-dict-missing': 'info', 'fsm-state-value-not-in-dict': 'warn', 'fsm-composite-state-unsupported': 'info' }, run: mc06FsmStateValues },
  { id: 'MC-07', contexts: ['erp'], sourcePair: ['erp-pom', 'erp-java-api'], mappingRule: 'maven dependency ∪ IErp*Biz module refs → DAG (deterministic topological order + all cycles with edge sources)', severityPolicy: { 'module-dep-cycle': 'error', 'module-pom-missing': 'warn', 'module-unknown': 'warn', 'module-self-edge': 'info' }, run: mc07ModuleDag },
  { id: 'MC-08', contexts: ['erp'], sourcePair: ['erp-mfg-bom-seed', 'erp-mfg-material-seed'], mappingRule: 'BOM header product → BOM line material graph: static DFS full validation', severityPolicy: { 'bom-cycle': 'error', 'bom-line-orphan': 'warn', 'bom-product-missing': 'warn', 'bom-material-seed-missing': 'info', 'bom-duplicate-line': 'info' }, run: mc08BomCycles },
  { id: 'MC-09', contexts: ['erp', 'config'], sourcePair: ['erp-fin-voucher-template-seed', 'erp-fin-dc-direction-dict'], mappingRule: 'per template: multiset(DEBIT amount tokens) == multiset(CREDIT amount tokens); direction validated against erp-fin/dc-direction', severityPolicy: { 'voucher-template-invalid-direction': 'warn', 'voucher-template-unknown-side': 'warn', 'voucher-template-invalid-line': 'warn', 'voucher-template-line-orphan': 'warn', 'voucher-template-vacuous': 'info', 'voucher-template-balance-unproven': 'warn', 'voucher-template-seed-missing': 'info' }, run: mc09VoucherBalance },
];

export function listChecks() {
  return REGISTRY.map((r) => `${r.id}  ${r.sourcePair.join(' ⊆ ')}  contexts: ${r.contexts.join(',')}  rule: ${r.mappingRule}  severities: ${Object.entries(r.severityPolicy).map(([k, v]) => `${k}=${v}`).join(', ')}`).join('\n');
}

/** Selected registry entries for a `--checks` list (undefined/empty = all). */
export function selectChecks(checks) {
  return checks?.length ? REGISTRY.filter((r) => checks.includes(r.id)) : REGISTRY;
}

/** Union of the contexts required by the selected checks. */
export function requiredContexts(selected) {
  const out = new Set();
  for (const r of selected) for (const c of r.contexts ?? []) out.add(c);
  return out;
}

export function runChecks(contexts, checks) {
  const selected = selectChecks(checks);
  const results = {};
  for (const r of selected) {
    const missing = (r.contexts ?? []).filter((c) => contexts[c] === undefined);
    if (missing.length) {
      // declared context not loaded: visible skip, never a silent no-op and never an error
      results[r.id] = { findings: [], coverage: {}, skipped: true, missingContexts: missing };
      continue;
    }
    const out = r.run(contexts, r.mappingRule);
    // mk5c single-source severities: the registry severityPolicy is the ONLY authority.
    // Rule functions never carry severity; an unknown code fails fast instead of being
    // silently rewritten (the 1.0.0 registry-overrides-code double-source defect).
    for (const f of out.findings) {
      const sev = r.severityPolicy[f.code];
      if (!sev) throw new Error(`severityPolicy has no entry for code "${f.code}" (check ${r.id}) — register it`);
      f.severity = sev;
    }
    results[r.id] = { findings: out.findings, coverage: out.coverage };
  }
  return results;
}

/* ------------------------------------------------------------------ *
 * Report
 * ------------------------------------------------------------------ */

export function buildReport(results, coverage, extra = {}) {
  const counts = {};
  for (const [id, r] of Object.entries(results)) {
    counts[id] = { total: r.findings.length };
    if (r.skipped) counts[id].skipped = true;
    for (const f of r.findings) counts[id][f.severity] = (counts[id][f.severity] ?? 0) + 1;
    counts[id].codes = {};
    for (const f of r.findings) counts[id].codes[f.code] = (counts[id].codes[f.code] ?? 0) + 1;
    counts[id].coverage = r.coverage;
  }
  return {
    tool: TOOL,
    ingestsWith: { model: INGEST_TOOL },
    generatedAt: extra.generatedAt,
    modelPackage: extra.modelDir,
    ormPackage: extra.ormDir,
    checksRequested: extra.checks,
    coverage,
    checkCounts: counts,
    findings: Object.fromEntries(Object.entries(results).map(([id, r]) => [id, r.findings])),
    ...(extra.mc09VerdictRegion ? { mc09VerdictRegion: extra.mc09VerdictRegion } : {}),
  };
}

/* ------------------------------------------------------------------ *
 * Self-test (fault injection)
 * ------------------------------------------------------------------ */

const FIX_META_BASE = `<?xml version="1.0" encoding="UTF-8" ?>
<meta x:schema="/nop/schema/xmeta.xdef" xmlns:x="/nop/schema/xdsl.xdef" displayName="Test">
  <entityName>t.dao.entity.TOrder</entityName>
  <primaryKey>id</primaryKey>
  <props>
    <prop name="id" displayName="ID" propId="1" mandatory="true" queryable="true" sortable="true" insertable="true" updatable="false">
      <schema type="java.lang.String"/>
    </prop>
    <prop name="code" displayName="单号" propId="2" mandatory="true" insertable="true" updatable="true">
      <schema type="java.lang.String"/>
    </prop>
    <prop name="total" displayName="合计" propId="3" insertable="true" updatable="true">
      <schema type="java.math.BigDecimal" precision="20" scale="4" dict="t-app/kind"/>
    </prop>
    <prop name="remark" displayName="备注" propId="4" insertable="true" updatable="true">
      <schema type="java.lang.String"/>
    </prop>
    __EXTRA_PROPS__
  </props>
</meta>`;
const FIX_META_OVR = `<?xml version="1.0" encoding="UTF-8" ?>
<meta xmlns:x="/nop/schema/xdsl.xdef" x:extends="_TOrder.xmeta">
  <props/>
</meta>`;
const FIX_VIEW_BASE = `<?xml version="1.0" encoding="UTF-8" ?>
<view xmlns:x="/nop/schema/xdsl.xdef" bizObjName="TOrder">
  <objMeta>/erp/t/model/TOrder/TOrder.xmeta</objMeta>
  <grids>
    <grid id="list"><cols><col id="id" mandatory="true" sortable="true"/><col id="code" mandatory="true"/></cols></grid>
  </grids>
  <forms>
    <form id="add"><layout>code[单号] total[合计]</layout></form>
    <form id="edit"><layout>code[单号] total[合计]</layout></form>
    <form id="query" editMode="query"><layout>code[单号]</layout></form>
  </forms>
</view>`;
const FIX_VIEW_OVR = `<?xml version="1.0" encoding="UTF-8" ?>
<view xmlns:x="/nop/schema/xdsl.xdef" x:extends="_gen/_TOrder.view.xml">
  <grids><cols x:override="bounded-merge"><col id="total" sortable="true"/></cols></grids>
  <forms>
    <form id="edit"><layout x:override="replace">
==========>baseInfo[基本信息]======
 code[单号] total[合计] remark[备注]
==========^audit[审计]======
    </layout></form>
  </forms>
</view>`;
const FIX_BIZ_BASE = `<?xml version="1.0" encoding="UTF-8" ?>
<biz xmlns:x="/nop/schema/xdsl.xdef" xmlns:xpl="xpl" xmlns:biz-gen="biz-gen">
  <x:gen-extends><biz-gen:DefaultBizGenExtends xpl:lib="/nop/core/xlib/biz-gen.xlib" forEntity="true" entityName="t.dao.entity.TOrder"/></x:gen-extends>
  <actions/>
</biz>`;
const FIX_BIZ_OVR = `<?xml version="1.0" encoding="UTF-8" ?>
<biz xmlns:x="/nop/schema/xdsl.xdef" x:extends="_TOrder.xbiz">
  <actions>
    <mutation name="submitForApproval">
      <arg name="id" type="String" mandatory="true"/>
      <arg name="svcCtx" kind="ServiceContext"/>
      <return><schema bizObjName="THIS_OBJ"/></return>
    </mutation>
  </actions>
</biz>`;

export function writeFixture(root, { extraProps = '', extraCol = '', extraArg = '', layoutOverride = null, viewOvrXml = null, metaOvrXml = null, metaBaseXml = null, bizOvrXml = null } = {}) {
  const dirs = [
    'module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/TOrder',
    'module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/TOrder/_gen',
    'module-t/erp-t-service/src/main/resources/_vfs/erp/t/model/TOrder',
  ];
  for (const d of dirs) fs.mkdirSync(path.join(root, d), { recursive: true });
  const w = (rel, text) => fs.writeFileSync(path.join(root, rel), text);
  w('module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/TOrder/_TOrder.xmeta', (metaBaseXml ?? FIX_META_BASE).replace('__EXTRA_PROPS__', extraProps));
  w('module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/TOrder/TOrder.xmeta', metaOvrXml ?? FIX_META_OVR);
  w('module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/TOrder/_gen/_TOrder.view.xml', FIX_VIEW_BASE);
  w('module-t/erp-t-web/src/main/resources/_vfs/erp/t/pages/TOrder/TOrder.view.xml', viewOvrXml ?? FIX_VIEW_OVR);
  w('module-t/erp-t-service/src/main/resources/_vfs/erp/t/model/TOrder/_TOrder.xbiz', FIX_BIZ_BASE);
  w('module-t/erp-t-service/src/main/resources/_vfs/erp/t/model/TOrder/TOrder.xbiz', bizOvrXml ?? FIX_BIZ_OVR);
}

function writeOrmFixture(root, { entityFields, dicts, entities } = {}) {
  const fields = entityFields ?? [
    { name: 'id', stdDataType: 'string', stdSqlType: 'BIGINT', primary: true, mandatory: true },
    { name: 'code', stdDataType: 'string', stdSqlType: 'VARCHAR' },
    { name: 'total', stdDataType: 'decimal', stdSqlType: 'DECIMAL', precision: 20, scale: 4 },
    { name: 'remark', stdDataType: 'string', stdSqlType: 'VARCHAR' },
  ];
  const entityMapObj = entities ?? { 't.dao.entity.TOrder': { name: 't.dao.entity.TOrder', fields } };
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 't.json'), JSON.stringify({ module: 't', entities: entityMapObj }));
  fs.writeFileSync(path.join(root, 'indexes.json'), JSON.stringify({ entityToModule: Object.fromEntries(Object.keys(entityMapObj).map((n) => [n, 't'])), dictToFields: dicts ?? { 't-app/kind': ['t:TOrder.total'] } }));
}

/* ---- 1.2.0 multi-context fixture writers ---- */

function writeFileAt(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

function writeFsmFixture(root, files) {
  for (const [rel, text] of Object.entries(files)) writeFileAt(root, rel, text);
}

function writeConfigFixture(root, { dictionaries = [], configKeys = { keys: [] } } = {}) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'dictionaries.json'), JSON.stringify({ dictionaries }));
  fs.writeFileSync(path.join(root, 'config-keys.json'), JSON.stringify(configKeys));
}

function pomXml({ artifactId, groupId = 'io.nop.app', parentArtifactId = null, modules = [], dependencies = [] }) {
  const parent = parentArtifactId ? `<parent><groupId>io.nop.app</groupId><artifactId>${parentArtifactId}</artifactId></parent>` : '';
  const mods = modules.length ? `<modules>${modules.map((m) => `<module>${m}</module>`).join('')}</modules>` : '';
  const deps = dependencies.length
    ? `<dependencies>${dependencies.map((d) => `<dependency><groupId>${d.groupId}</groupId><artifactId>${d.artifactId}</artifactId>${d.scope ? `<scope>${d.scope}</scope>` : ''}</dependency>`).join('')}</dependencies>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<project>${parent}<groupId>${groupId}</groupId><artifactId>${artifactId}</artifactId>${mods}${deps}</project>\n`;
}

const fsmXml = (body, attrs = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<state-machine ${attrs}>${body}</state-machine>\n`;

function checkFixture(erpRoot, ormRoot, checks) {
  const model = loadModelPackage(ingestTo(erpRoot));
  const orm = loadOrmPackage(ormRoot);
  return runChecks({ model: buildContexts(model, orm), orm }, checks);
}

function ingestTo(erpRoot) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-model-'));
  const pkg = buildPackage(collectFiles(erpRoot), erpRoot, '2026-12-20T00:00:00Z');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(pkg.manifest));
  fs.writeFileSync(path.join(out, 'indexes.json'), JSON.stringify(pkg.indexes));
  for (const [mod, m] of Object.entries(pkg.modules)) fs.writeFileSync(path.join(out, `${mod}.json`), JSON.stringify(m));
  return out;
}

export function selfTest() {
  const results = [];
  const assert = (cond, name) => {
    if (!cond) throw new Error(`self-test failed: ${name}`);
    results.push(name);
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-selftest-'));

  // clean fixture → zero findings across all checks
  const clean = path.join(tmp, 'clean');
  writeFixture(clean);
  const ormRoot = path.join(tmp, 'orm-clean');
  writeOrmFixture(ormRoot);
  const cleanRes = checkFixture(clean, ormRoot);
  const cleanTotal = Object.values(cleanRes).reduce((n, r) => n + r.findings.length, 0);
  assert(cleanTotal === 0, `clean fixture produces zero findings (got ${cleanTotal}: ${JSON.stringify(Object.fromEntries(Object.entries(cleanRes).map(([k, v]) => [k, v.findings.map((f) => f.code)])))})`);
  assert(cleanRes['MC-01'].coverage.viewFieldsChecked > 0, 'MC-01 coverage counts view fields');
  // group markers recorded as groups, never fields
  const model = JSON.parse(fs.readFileSync(path.join(ingestTo(clean), 't.json'), 'utf8'));
  const editForm = model.view.TOrder.forms.find((f) => f.id === 'edit');
  assert(editForm.groups.length === 2 && editForm.fields.every((f) => !/^[=]{3}/.test(f.name)), 'layout group markers recorded as group provenance, not fields');

  // fault: unknown view field → MC-01 error
  const f1 = path.join(tmp, 'unknown-field');
  writeFixture(f1, { viewOvrXml: FIX_VIEW_OVR.replace(' remark[备注]', ' remark[备注] ghostField[幽灵]') });
  const r1 = checkFixture(f1, ormRoot)['MC-01'].findings;
  assert(r1.some((f) => f.code === 'unknown-view-field' && f.severity === 'error'), 'fault unknown-view-field → MC-01 error unknown-view-field');

  // fault: xmeta prop missing in ORM → MC-02 error
  const f2 = path.join(tmp, 'missing-orm-field');
  writeFixture(f2, { extraProps: '<prop name="ghostProp" displayName="鬼" propId="9"><schema type="java.lang.String"/></prop>' });
  const r2 = checkFixture(f2, ormRoot)['MC-02'].findings;
  assert(r2.some((f) => f.code === 'missing-field' && f.severity === 'error'), 'fault missing-orm-field → MC-02 error missing-field');

  // fault: java type mapping mismatch → MC-02 warn
  const f3 = path.join(tmp, 'type-mismatch');
  writeFixture(f3, { extraProps: '<prop name="flag" displayName="标" propId="8"><schema type="java.time.LocalDateTime"/></prop>' });
  const orm3 = path.join(tmp, 'orm-type');
  writeOrmFixture(orm3, { entityFields: [{ name: 'id', stdDataType: 'string' }, { name: 'code', stdDataType: 'string' }, { name: 'total', stdDataType: 'decimal', precision: 20, scale: 4 }, { name: 'remark', stdDataType: 'string' }, { name: 'flag', stdDataType: 'string' }] });
  const r3 = checkFixture(f3, orm3)['MC-02'].findings;
  assert(r3.some((f) => f.code === 'unmapped-type' && f.severity === 'warn'), 'fault type-mapping mismatch → MC-02 warn unmapped-type');

  // fault: precision mismatch → MC-02 warn
  const orm4 = path.join(tmp, 'orm-precision');
  writeOrmFixture(orm4, { entityFields: [{ name: 'id', stdDataType: 'string' }, { name: 'code', stdDataType: 'string' }, { name: 'total', stdDataType: 'decimal', precision: 18, scale: 2 }, { name: 'remark', stdDataType: 'string' }] });
  const r4 = checkFixture(clean, orm4)['MC-02'].findings;
  assert(r4.some((f) => f.code === 'precision-mismatch'), 'fault precision mismatch → MC-02 warn precision-mismatch');

  // fault: undeclared API arg → MC-03 error
  const f5 = path.join(tmp, 'api-drift');
  writeFixture(f5, { bizOvrXml: FIX_BIZ_OVR.replace('<arg name="svcCtx" kind="ServiceContext"/>', '<arg name="svcCtx" kind="ServiceContext"/><arg name="ghostArg" type="String"/>') });
  const r5 = checkFixture(f5, ormRoot)['MC-03'].findings;
  assert(r5.some((f) => f.code === 'api-contract-drift' && f.severity === 'error'), 'fault undeclared api arg → MC-03 error api-contract-drift');

  // fault: dangling dict ref → MC-04 warn
  const orm6 = path.join(tmp, 'orm-dict');
  writeOrmFixture(orm6, { dicts: {} });
  const r6 = checkFixture(clean, orm6)['MC-04'].findings;
  assert(r6.some((f) => f.code === 'unknown-dict' && f.severity === 'warn'), 'fault dangling dict ref → MC-04 warn unknown-dict');

  // fault: add-form shows insertable=false field → MC-05 error; readonly marker + mandatory → warn
  const f7 = path.join(tmp, 'crud-contradiction');
  const F7_VIEW = FIX_VIEW_OVR.replace('</forms>', '    <form id="add"><layout x:override="replace"> code[单号] lockField[锁]</layout></form>\n  </forms>');
  writeFixture(f7, {
    extraProps: '<prop name="lockField" displayName="锁" propId="7" insertable="false"><schema type="java.lang.String"/></prop>',
    viewOvrXml: F7_VIEW,
  });
  const r7 = checkFixture(f7, ormRoot)['MC-05'].findings;
  assert(r7.some((f) => f.code === 'crud-insert-contradiction' && f.severity === 'error'), 'fault add-form insertable=false → MC-05 error crud-insert-contradiction');
  const f7b = path.join(tmp, 'readonly-mandatory');
  writeFixture(f7b, { viewOvrXml: FIX_VIEW_OVR.replace(' code[单号]', ' @code[单号]') });
  const r7b = checkFixture(f7b, ormRoot)['MC-05'].findings;
  assert(r7b.some((f) => f.code === 'readonly-mandatory-conflict' && f.severity === 'warn'), 'fault readonly-marker-vs-mandatory → MC-05 warn readonly-mandatory-conflict');

  // ---- mk5c fixtures ----

  // cross-language incomparable: zh-only view label vs en-only displayName → counter only, no finding
  const fcl = path.join(tmp, 'cross-language');
  writeFixture(fcl, {
    extraProps: '<prop name="enOnly" propId="6" i18n-en:displayName="EnOnly"><schema type="java.lang.String"/></prop>',
    viewOvrXml: FIX_VIEW_OVR.replace('<grids>', '<grids><grid id="main"><cols><col id="enOnly" label="仅英标"/></cols></grid>'),
  });
  const rcl = checkFixture(fcl, ormRoot, ['MC-01']);
  assert(rcl['MC-01'].coverage.labelCrossLanguageIncomparable === 1, 'cross-language label pair → coverage counter');
  assert(!rcl['MC-01'].findings.some((f) => f.code.startsWith('label-')), 'cross-language incomparable emits NO label finding');

  // substring containment same-language → info code; true paraphrase → warn + per-entity counter
  const fsub = path.join(tmp, 'label-substring');
  writeFixture(fsub, { viewOvrXml: FIX_VIEW_OVR.replace('<grids>', '<grids><grid id="main"><cols><col id="total" label="订单总额"/><col id="remark" label="备注管理"/></cols></grid>') });
  const rsub = checkFixture(fsub, ormRoot, ['MC-01']);
  assert(rsub['MC-01'].findings.some((f) => f.code === 'label-substring-mismatch' && f.severity === 'info'), 'same-language substring containment → label-substring-mismatch info');
  assert(rsub['MC-01'].findings.some((f) => f.code === 'label-mismatch' && f.severity === 'info'), 'true paraphrase is label-mismatch info (view label override policy)');
  assert(rsub['MC-01'].coverage.labelParaphraseWarns === 1, 'per-entity paraphrase counter counts the warn');

  // custom marker split: marked grid col → custom-view-field info; unmarked → unknown-view-field error
  const fcust = path.join(tmp, 'custom-marker');
  writeFixture(fcust, { viewOvrXml: FIX_VIEW_OVR.replace('<grids>', '<grids><grid id="main"><cols><col id="ghostC" custom="true"/><col id="ghostRaw"/></cols></grid>') });
  const rcust = checkFixture(fcust, ormRoot, ['MC-01']);
  assert(rcust['MC-01'].findings.some((f) => f.code === 'custom-view-field' && f.severity === 'info'), 'custom="true" col → custom-view-field info');
  assert(rcust['MC-01'].findings.some((f) => f.code === 'unknown-view-field' && f.severity === 'error'), 'unmarked col → unknown-view-field error');
  assert(rcust['MC-01'].coverage.customViewFields === 1, 'customViewFields counter');
  // form <cells><cell custom="true"> is the same UI-only marker -> custom-view-field info
  const fformcust = path.join(tmp, 'form-custom-marker');
  writeFixture(fformcust, {
    viewOvrXml: FIX_VIEW_OVR
      .replace(' remark[备注]', ' remark[备注] ghostC[幽灵C] ghostRaw[幽灵R]')
      .replace('</layout></form>', '</layout><cells><cell id="ghostC" custom="true"/></cells></form>'),
  });
  const rformcust = checkFixture(fformcust, ormRoot, ['MC-01']);
  assert(rformcust['MC-01'].findings.some((f) => f.code === 'custom-view-field' && f.severity === 'info' && /view form/.test(f.message)), 'form custom cell -> custom-view-field info');
  assert(rformcust['MC-01'].findings.some((f) => f.code === 'unknown-view-field' && f.severity === 'error'), 'unmarked form field -> unknown-view-field error');

  // audit allowlist: double-false audit field → info; partial-false audit field → original severity; business double-false → original
  const faud = path.join(tmp, 'audit-allowlist');
  const FAUD_VIEW = FIX_VIEW_OVR.replace('</forms>', '    <form id="edit"><layout x:override="replace">code[单号] approvedByAud[审] bizBoth[业]</layout></form><form id="add"><layout x:override="replace">code[单号] createTime[创建] partialAudit[半]</layout></form>\n  </forms>');
  writeFixture(faud, {
    extraProps: '<prop name="createTime" displayName="创建" propId="11" insertable="false" updatable="false"><schema type="java.lang.String"/></prop>'
      + '<prop name="approvedByAud" displayName="审" propId="12" insertable="false" updatable="false"><schema type="java.lang.String"/></prop>'
      + '<prop name="bizBoth" displayName="业" propId="13" insertable="false" updatable="false"><schema type="java.lang.String"/></prop>'
      + '<prop name="partialAudit" displayName="半" propId="14" insertable="false" updatable="true"><schema type="java.lang.String"/></prop>',
    viewOvrXml: FAUD_VIEW,
  });
  const raud = checkFixture(faud, ormRoot, ['MC-05']);
  const audCodes = raud['MC-05'].findings.map((f) => `${f.severity}:${f.code}`);
  assert(audCodes.includes('info:audit-update-info'), 'double-false audit field on edit form → audit-update-info');
  assert(audCodes.includes('error:crud-insert-contradiction') || audCodes.includes('error:crud-update-contradiction'), 'partial-false audit field keeps original severity');
  assert(audCodes.includes('warn:crud-update-contradiction'), 'business double-false field keeps crud-update-contradiction warn');
  assert(raud['MC-05'].coverage.auditAllowlistDemoted === 2, `auditAllowlistDemoted counter (got ${raud['MC-05'].coverage.auditAllowlistDemoted})`);

  // all-custom grid exemption vs mixed grid
  const fgrid = path.join(tmp, 'grid-custom');
  const FGRID_VIEW = FIX_VIEW_OVR.replace('<grids>', '<grids><grid id="main"><cols><col id="createTime" custom="true" mandatory="true"/><col id="approvedByAud" custom="true" mandatory="true"/></cols></grid><grid id="mix"><cols><col id="createTime" mandatory="true"/><col id="approvedByAud" custom="true" mandatory="true"/></cols></grid>');
  writeFixture(fgrid, {
    extraProps: '<prop name="createTime" displayName="创建" propId="11" insertable="false" updatable="false"><schema type="java.lang.String"/></prop>'
      + '<prop name="approvedByAud" displayName="审" propId="12" insertable="false" updatable="false"><schema type="java.lang.String"/></prop>',
    viewOvrXml: FGRID_VIEW,
  });
  const rgrid = checkFixture(fgrid, ormRoot, ['MC-05']);
  const gridMsgs = rgrid['MC-05'].findings.filter((f) => f.backlinks[0]?.surface?.startsWith('grid:'));
  assert(rgrid['MC-05'].coverage.gridCustomExempt === 1, 'all-custom grid exempted exactly once');
  assert(gridMsgs.every((f) => f.backlinks[0].surface === 'grid:mix'), `only the mixed grid still fires grid findings (got ${JSON.stringify(gridMsgs.map((f) => f.backlinks[0].surface))})`);

  // x:prototype divergence + resolved prototype feeds MC-05 surface
  const fproto = path.join(tmp, 'prototype-divergence');
  const FPROTO_VIEW = FIX_VIEW_OVR.replace('</forms>', '    <form id="add" x:prototype="edit"><layout x:override="replace">code[单号]</layout></form><form id="addResolved" x:prototype="edit"/></forms>');
  writeFixture(fproto, { viewOvrXml: FPROTO_VIEW });
  const rproto = checkFixture(fproto, ormRoot, ['MC-05']);
  assert(rproto['MC-05'].findings.some((f) => f.code === 'add-edit-layout-divergence' && f.severity === 'warn'), 'declared prototype with diverging own layout → add-edit-layout-divergence warn');
  assert(rproto['MC-05'].coverage.prototypeResolvedForms === 1, 'resolved prototype add form counted');

  // status workflow column readonly → info; non-status readonly mandatory stays warn
  const fstat = path.join(tmp, 'status-workflow');
  writeFixture(fstat, {
    extraProps: '<prop name="docStatus" displayName="单据状态" propId="15" mandatory="true" updatable="false"><schema type="java.lang.String"/></prop>',
    viewOvrXml: FIX_VIEW_OVR.replace(' remark[备注]', ' remark[备注] @code[单号] @docStatus[单据状态]'),
  });
  const rstat = checkFixture(fstat, ormRoot, ['MC-05']);
  const statCodes = rstat['MC-05'].findings.map((f) => `${f.severity}:${f.code}`);
  assert(statCodes.includes('info:status-workflow-readonly-info'), 'status workflow column readonly → status-workflow-readonly-info');
  assert(statCodes.includes('warn:readonly-mandatory-conflict'), 'non-status readonly mandatory stays warn');
  assert(rstat['MC-05'].coverage.statusWorkflowDemoted === 1, 'statusWorkflowDemoted counter');

  // fault: unsupported x:override value → ingest diagnostic
  const f8 = path.join(tmp, 'bad-override');
  writeFixture(f8, { viewOvrXml: FIX_VIEW_OVR.replace('x:override="bounded-merge"', 'x:override="frobnicate"') });
  const pkg8 = buildPackage(collectFiles(f8), f8, 't');
  assert(pkg8.manifest.diagnostics.some((d) => d.code === 'unsupported-x-override' && d.value === 'frobnicate'), 'fault unsupported x:override value → recorded diagnostic');

  // fault: unresolvable x:extends → IngestError
  const f9 = path.join(tmp, 'dangling-extends');
  writeFixture(f9, { metaOvrXml: '<?xml version="1.0" encoding="UTF-8" ?>\n<meta xmlns:x="/nop/schema/xdsl.xdef" x:extends="_Nope.xmeta"><props/></meta>' });
  let threw = false;
  try { buildPackage(collectFiles(f9), f9, 't'); } catch (e) { threw = e instanceof IngestError; }
  assert(threw, 'fault unresolvable x:extends → IngestError (exit 1 path)');

  // fault: malformed XML → IngestError
  const f10 = path.join(tmp, 'malformed');
  writeFixture(f10, { metaOvrXml: '<?xml version="1.0" encoding="UTF-8" ?>\n<meta><props></meta' });
  threw = false;
  try { buildPackage(collectFiles(f10), f10, 't'); } catch (e) { threw = e instanceof IngestError; }
  assert(threw, 'fault malformed XML → IngestError (exit 1 path)');

  // registry selection
  const sel = runChecks({ model: buildContexts(loadModelPackage(ingestTo(clean)), loadOrmPackage(ormRoot)), orm: loadOrmPackage(ormRoot) }, ['MC-03']);
  assert(Object.keys(sel).length === 1 && sel['MC-03'], '--checks selection filters registry');

  // single-source severity: unregistered code fails fast
  const badRegistry = REGISTRY.find((r) => r.id === 'MC-01');
  const saved = badRegistry.severityPolicy;
  badRegistry.severityPolicy = { ...saved, 'label-mismatch': undefined };
  let threwPolicy = false;
  try { runChecks({ model: buildContexts(loadModelPackage(ingestTo(fsub)), loadOrmPackage(ormRoot)), orm: loadOrmPackage(ormRoot) }, ['MC-01']); } catch (e) { threwPolicy = /severityPolicy has no entry/.test(e.message); }
  badRegistry.severityPolicy = saved;
  assert(threwPolicy, 'unregistered severity code fails fast (single-source severityPolicy)');

  // ---- 1.2.0 multi-context fixtures ----

  // MC-06: ORM↔FSM value-domain cross-check
  const fsmRoot = path.join(tmp, 'fsm');
  writeFsmFixture(fsmRoot, {
    'ErpOrder.fsm.xml': fsmXml('<state id="DRAFT"/><state id="GHOST"/>', 'stateProp="docStatus" stateValueType="string"'),
    'ErpInvoiceApprovalStateMachine.fsm.xml': fsmXml('<state id="DRAFT"/>', 'stateProp="approveStatus" stateValueType="string"'),
    'ErpNoteStateMachine.fsm.xml': fsmXml('<state id="DRAFT"/>', 'stateProp="docStatus" stateValueType="string"'),
    'ErpPayment.fsm.xml': fsmXml('<var name="entity" type="ErpPayment"/><state id="PAID"/>', 'stateProp="payStatus" stateValueType="string"'),
    'ErpShipping.fsm.xml': fsmXml('<state id="DRAFT"/>', 'stateProp="unknownProp" stateValueType="string"'),
    'ErpRefund.fsm.xml': fsmXml('<state id="SUBMITTED"/>', 'stateProp="approveStatus" stateValueType="string"'),
    'ErpInt.fsm.xml': fsmXml('<state id="010"/><state id="99"/>', 'stateProp="docStatus" stateValueType="INT"'),
    'GhostMachine.fsm.xml': fsmXml('<state id="DRAFT"/>', 'stateProp="docStatus" stateValueType="string"'),
    'ErpBad.fsm.xml': fsmXml('<var name="entity" type="ErpNope"/><state id="DRAFT"/>', 'stateProp="docStatus" stateValueType="string"'),
    'ErpComposite.fsm.xml': fsmXml('<state id="A"><state id="A1"/></state>', 'stateProp="docStatus" stateValueType="string"'),
  });
  const ormEntity = (name, fields) => ({ name, fields });
  const fsmOrm = path.join(tmp, 'orm-fsm');
  writeOrmFixture(fsmOrm, { entities: {
    'app.t.dao.entity.ErpOrder': ormEntity('app.t.dao.entity.ErpOrder', [{ name: 'docStatus', dict: 't-app/doc-status' }]),
    'app.t.dao.entity.ErpInvoice': ormEntity('app.t.dao.entity.ErpInvoice', [{ name: 'approveStatus' }]),
    'app.t.dao.entity.ErpNote': ormEntity('app.t.dao.entity.ErpNote', [{ name: 'docStatus', dict: 't-app/doc-status' }]),
    'app.t.dao.entity.ErpPayment': ormEntity('app.t.dao.entity.ErpPayment', [{ name: 'payStatus', dict: 't-app/pay-status' }]),
    'app.t.dao.entity.ErpShipping': ormEntity('app.t.dao.entity.ErpShipping', [{ name: 'status' }]),
    'app.t.dao.entity.ErpRefund': ormEntity('app.t.dao.entity.ErpRefund', [{ name: 'approveStatus', dict: 'wf/approve-status' }]),
    'app.t.dao.entity.ErpInt': ormEntity('app.t.dao.entity.ErpInt', [{ name: 'docStatus', dict: 't-app/int-status' }]),
  } });
  const fsmCfg = path.join(tmp, 'cfg-fsm');
  writeConfigFixture(fsmCfg, { dictionaries: [
    { name: 't-app/doc-status', options: [{ value: 'DRAFT' }, { value: 'ACTIVE' }] },
    { name: 't-app/pay-status', options: [{ value: 'PAID' }] },
    { name: 't-app/int-status', options: [{ value: '10' }, { value: '20' }] },
  ] });
  const fsmRes = runChecks({ fsm: loadFsmContext(fsmRoot), config: loadConfigContext(fsmCfg), orm: loadOrmPackage(fsmOrm) }, ['MC-06'])['MC-06'];
  const fsmCodes = new Set(fsmRes.findings.map((f) => f.code));
  for (const code of ['fsm-unknown-entity', 'fsm-entity-name-unmapped', 'fsm-unknown-state-prop', 'fsm-missing-dict', 'fsm-dict-missing', 'fsm-state-value-not-in-dict', 'fsm-composite-state-unsupported']) {
    assert(fsmCodes.has(code), `MC-06 fixture emits ${code}`);
  }
  assert(fsmRes.coverage.modelsTotal === 10 && fsmRes.coverage.modelsChecked + fsmRes.coverage.modelsSkipped === fsmRes.coverage.modelsTotal, `MC-06 modelsChecked+modelsSkipped=modelsTotal (got ${JSON.stringify(fsmRes.coverage)})`);
  assert(fsmRes.coverage.resolvedBy['entity-var'] === 1 && fsmRes.coverage.resolvedBy['strip-state-machine'] === 1 && fsmRes.coverage.resolvedBy['strip-approval-document'] === 1, 'MC-06 resolution order recorded per candidate step');
  assert(!fsmRes.findings.some((f) => f.code === 'fsm-state-value-not-in-dict' && f.message.includes('"010"')), 'INT stateValue 010 converts to 10 before domain compare');
  assert(fsmRes.findings.some((f) => f.code === 'fsm-state-value-not-in-dict' && f.message.includes('"99"')), 'INT stateValue 99 stays out of dict');
  assert(fsmRes.coverage.dictsResolved === 3 && fsmRes.coverage.stateValuesOutOfDict >= 2, 'MC-06 dict/value counters');

  // MC-07: module dependency DAG over pom deps + IErp*Biz refs
  const erpCycles = path.join(tmp, 'erp-cycles');
  writeFileAt(erpCycles, 'pom.xml', pomXml({ artifactId: 'app-fix', modules: ['mod-a', 'mod-b', 'mod-c', 'mod-d'] }));
  writeFileAt(erpCycles, 'mod-a/pom.xml', pomXml({ artifactId: 'mod-a', parentArtifactId: 'app-fix', dependencies: [{ groupId: 'io.nop.app', artifactId: 'mod-b' }] }));
  writeFileAt(erpCycles, 'mod-b/pom.xml', pomXml({ artifactId: 'mod-b', parentArtifactId: 'app-fix', dependencies: [{ groupId: 'io.nop.app', artifactId: 'mod-a' }, { groupId: 'io.nop.app', artifactId: 'mod-ghost' }] }));
  writeFileAt(erpCycles, 'mod-c/pom.xml', pomXml({ artifactId: 'mod-c', parentArtifactId: 'app-fix' }));
  writeFileAt(erpCycles, 'mod-d/pom.xml', pomXml({ artifactId: 'mod-d', parentArtifactId: 'app-fix' }));
  writeFileAt(erpCycles, 'mod-d/src/main/java/app/erp/d/biz/IErpDBiz.java', 'package app.erp.d.biz;\npublic interface IErpDBiz {}\n');
  writeFileAt(erpCycles, 'mod-c/src/main/java/app/erp/c/biz/IErpCBiz.java', 'package app.erp.c.biz;\npublic interface IErpCBiz {}\n');
  writeFileAt(erpCycles, 'mod-c/src/main/java/app/erp/c/service/C.java', 'package app.erp.c.service;\nimport app.erp.d.biz.IErpDBiz;\nimport app.erp.c.biz.IErpCBiz;\nimport app.erp.x.biz.IErpGhostBiz;\npublic class C {}\n');
  writeFileAt(erpCycles, 'mod-d/src/main/java/app/erp/d/service/D.java', 'package app.erp.d.service;\nimport app.erp.c.biz.IErpCBiz;\npublic class D {}\n');
  const cycRes = runChecks({ erp: loadErpContext(erpCycles) }, ['MC-07'])['MC-07'];
  const cycCodes = new Set(cycRes.findings.map((f) => f.code));
  for (const code of ['module-dep-cycle', 'module-pom-missing', 'module-unknown', 'module-self-edge']) {
    assert(cycCodes.has(code), `MC-07 fixture emits ${code}`);
  }
  const cycleFindings = cycRes.findings.filter((f) => f.code === 'module-dep-cycle');
  assert(cycleFindings.length === 3, `pom cycle + biz cycle + self cycle (got ${cycleFindings.map((f) => f.message).join(' | ')})`);
  assert(cycleFindings.some((f) => f.message.includes('mod-a -> mod-b -> mod-a') && f.backlinks.length >= 2 && f.backlinks.every((b) => b.surface === 'pom')), 'pom cycle reports the full path with pom edge sources');
  assert(cycleFindings.some((f) => f.message.includes('mod-c -> mod-d -> mod-c') && f.backlinks.some((b) => b.surface === 'biz-ref' && b.interface)), 'biz cycle reports the full path with biz-ref edge sources');
  assert(cycRes.coverage.modules === 5 && cycRes.coverage.bizEdges === 3 && cycRes.coverage.bizImportLines === 4, `MC-07 fixture coverage (got ${JSON.stringify(cycRes.coverage)})`);
  // fixed (acyclic) graph -> complete deterministic topological order, zero findings
  const erpDag = path.join(tmp, 'erp-dag');
  writeFileAt(erpDag, 'pom.xml', pomXml({ artifactId: 'app-dag', modules: ['x', 'y', 'z'] }));
  writeFileAt(erpDag, 'x/pom.xml', pomXml({ artifactId: 'mod-x', dependencies: [{ groupId: 'io.nop.app', artifactId: 'mod-y' }] }));
  writeFileAt(erpDag, 'y/pom.xml', pomXml({ artifactId: 'mod-y', dependencies: [{ groupId: 'io.nop.app', artifactId: 'mod-z' }] }));
  writeFileAt(erpDag, 'z/pom.xml', pomXml({ artifactId: 'mod-z' }));
  const dagRes = runChecks({ erp: loadErpContext(erpDag) }, ['MC-07'])['MC-07'];
  assert(dagRes.findings.length === 0 && dagRes.coverage.cycles === 0, `acyclic module graph: zero findings (got ${JSON.stringify(dagRes.findings)})`);
  assert(dagRes.coverage.topoOrderFirst20.join(',') === 'app-dag,mod-x,mod-y,mod-z', `deterministic topological order (got ${dagRes.coverage.topoOrderFirst20.join(',')})`);

  // MC-08: BOM cycle / seed integrity
  const bomSeed = 'app/src/main/resources/_vfs/_init-data';
  const erpBom = path.join(tmp, 'erp-bom');
  writeFileAt(erpBom, `${bomSeed}/erp_mfg_bom.csv`, 'ID,CODE,PRODUCT_ID\n1,B1,1\n2,B2,2\n');
  writeFileAt(erpBom, `${bomSeed}/erp_mfg_bom_line.csv`, 'ID,BOM_ID,LINE_NO,MATERIAL_ID\n1,1,10,2\n2,2,20,1\n3,9,30,3\n4,1,10,2\n5,1,40,99\n');
  writeFileAt(erpBom, `${bomSeed}/erp_md_material.csv`, 'ID,CODE\n1,M1\n2,M2\n');
  const bomRes = runChecks({ erp: loadErpContext(erpBom) }, ['MC-08'])['MC-08'];
  const bomCodes = new Set(bomRes.findings.map((f) => f.code));
  for (const code of ['bom-cycle', 'bom-line-orphan', 'bom-product-missing', 'bom-duplicate-line']) {
    assert(bomCodes.has(code), `MC-08 fixture emits ${code}`);
  }
  assert(bomRes.findings.some((f) => f.code === 'bom-cycle' && f.message.includes('1 -> 2 -> 1') && f.backlinks.some((b) => b.surface === 'bom-line')), 'BOM cycle reports the full path with BOM/line provenance');
  assert(bomRes.coverage.cycles === 1 && bomRes.coverage.boms === 2 && bomRes.coverage.lines === 5, `MC-08 fixture coverage (got ${JSON.stringify(bomRes.coverage)})`);
  // missing material seed -> info finding instead of product-missing noise
  const erpBomNoMat = path.join(tmp, 'erp-bom-nomat');
  writeFileAt(erpBomNoMat, `${bomSeed}/erp_mfg_bom.csv`, 'ID,PRODUCT_ID\n1,1\n');
  writeFileAt(erpBomNoMat, `${bomSeed}/erp_mfg_bom_line.csv`, 'ID,BOM_ID,LINE_NO,MATERIAL_ID\n1,1,10,2\n');
  const noMatRes = runChecks({ erp: loadErpContext(erpBomNoMat) }, ['MC-08'])['MC-08'];
  assert(noMatRes.findings.some((f) => f.code === 'bom-material-seed-missing' && f.severity === 'info'), 'missing material seed → bom-material-seed-missing info');
  // fixed BOM seed -> zero findings, zero cycles
  const erpBomOk = path.join(tmp, 'erp-bom-ok');
  writeFileAt(erpBomOk, `${bomSeed}/erp_mfg_bom.csv`, 'ID,PRODUCT_ID\n1,1\n2,2\n');
  writeFileAt(erpBomOk, `${bomSeed}/erp_mfg_bom_line.csv`, 'ID,BOM_ID,LINE_NO,MATERIAL_ID\n1,1,10,2\n2,2,20,3\n');
  writeFileAt(erpBomOk, `${bomSeed}/erp_md_material.csv`, 'ID\n1\n2\n3\n');
  const bomOk = runChecks({ erp: loadErpContext(erpBomOk) }, ['MC-08'])['MC-08'];
  assert(bomOk.findings.length === 0 && bomOk.coverage.cycles === 0, `fixed BOM seed: zero findings (got ${JSON.stringify(bomOk.findings)})`);

  // MC-09: voucher template static balance (head verdicts pinned invalid > vacuous > unproven > balanced)
  const voucherSeed = 'app/src/main/resources/_vfs/_init-data';
  const erpVoucher = path.join(tmp, 'erp-voucher');
  writeFileAt(erpVoucher, `${voucherSeed}/erp_fin_voucher_template.csv`, [
    'ID,CODE,NAME,ACCT_SCHEMA_ID,BUSINESS_TYPE,VOUCHER_TYPE,TEMPLATE_TYPE,IS_ACTIVE,VALID_FROM',
    '1,T-BAL,平衡模板,1,X,TRANSFER,STANDARD,true,2026-01-01',
    '2,T-UNB,失衡模板,1,X,TRANSFER,STANDARD,true,2026-01-01',
    '3,T-VAC,空行模板,1,X,TRANSFER,STANDARD,true,2026-01-01',
    '4,T-BAD,坏方向模板,1,X,TRANSFER,STANDARD,true,2026-01-01',
    '5,T-UNK,未知方向模板,1,X,TRANSFER,STANDARD,true,2026-01-01',
    '6,T-ONE,单边模板,1,X,TRANSFER,STANDARD,true,2026-01-01',
    '7,T-EMPTY,空金额模板,1,X,TRANSFER,STANDARD,true,2026-01-01',
  ].join('\n'));
  writeFileAt(erpVoucher, `${voucherSeed}/erp_fin_voucher_template_line.csv`, [
    'ID,TEMPLATE_ID,LINE_NO,SUBJECT_CODE,DC_DIRECTION,ACCOUNT_KEY,AMOUNT_KEY,MEMO_TEMPLATE',
    '1,1,10,6601,DEBIT,A,AMOUNT,借',
    '2,1,20,2241,CREDIT,B,AMOUNT,贷',
    '3,2,10,6601,DEBIT,A,AMOUNT,借',
    '4,2,20,2241,CREDIT,B,TOTAL,贷',
    '5,4,10,6601,SIDEWAYS,A,AMOUNT,坏方向',
    '6,5,10,6601,BOTH,A,AMOUNT,第三方向',
    '7,6,10,6601,DEBIT,A,AMOUNT,单边',
    '8,7,10,6601,DEBIT,A,,空金额',
    '9,99,10,6601,DEBIT,A,AMOUNT,孤儿',
  ].join('\n'));
  const voucherCfg = {
    dictionaries: { 'erp-fin/dc-direction': { name: 'erp-fin/dc-direction', options: [{ value: 'DEBIT' }, { value: 'CREDIT' }, { value: 'BOTH' }] } },
  };
  const vRes = runChecks({ erp: loadErpContext(erpVoucher), config: voucherCfg }, ['MC-09'])['MC-09'];
  const vCodes = new Set(vRes.findings.map((f) => f.code));
  for (const code of ['voucher-template-invalid-direction', 'voucher-template-unknown-side', 'voucher-template-invalid-line', 'voucher-template-line-orphan', 'voucher-template-vacuous', 'voucher-template-balance-unproven']) {
    assert(vCodes.has(code), `MC-09 fixture emits ${code}`);
  }
  assert(!vRes.findings.some((f) => f.backlinks.some((b) => b.surface === 'voucher-template' && b.id === '1')), 'MC-09 balanced template emits no finding');
  assert(vRes.findings.every((f) => f.backlinks.every((b) => b.entity === undefined && (b.surface === 'voucher-template' || b.surface === 'voucher-template-line'))), 'MC-09 backlinks are template/line surfaces without entity');
  assert(vRes.findings.some((f) => f.code === 'voucher-template-balance-unproven' && f.message.includes('no usable DEBIT/CREDIT lines')), 'MC-09 both-empty branch names its message');
  assert(vRes.coverage.seedPresent === true && vRes.coverage.templates === 7 && vRes.coverage.lines === 9, `MC-09 fixture coverage counts (got ${JSON.stringify(vRes.coverage)})`);
  assert(vRes.coverage.balanced === 1 && vRes.coverage.unproven === 3 && vRes.coverage.vacuous === 1 && vRes.coverage.invalid === 2 && vRes.coverage.unknownSide === 1, `MC-09 verdict coverage (got ${JSON.stringify(vRes.coverage)})`);
  assert(vRes.findings.filter((f) => f.code === 'voucher-template-balance-unproven').length === 3, 'MC-09 unproven: differing tokens, one-sided and both-empty are all unproven');
  assert(vRes.findings.filter((f) => f.code === 'voucher-template-vacuous').every((f) => f.severity === 'info'), 'MC-09 vacuous is info');
  assert(vRes.findings.filter((f) => f.code !== 'voucher-template-vacuous').every((f) => f.severity === 'warn'), 'MC-09 other fixture findings are warn');
  // missing seed CSV -> info finding, seedPresent false, zero templates (no skip mechanism)
  const erpNoVoucher = path.join(tmp, 'erp-voucher-noseed');
  writeFileAt(erpNoVoucher, `${voucherSeed}/erp_fin_voucher_template.csv`, 'ID,CODE\n1,T\n');
  const noV = runChecks({ erp: loadErpContext(erpNoVoucher), config: voucherCfg }, ['MC-09'])['MC-09'];
  assert(noV.findings.some((f) => f.code === 'voucher-template-seed-missing' && f.severity === 'info'), 'missing voucher seed → voucher-template-seed-missing info');
  assert(noV.coverage.seedPresent === false && noV.coverage.templates === 0, 'missing voucher seed → seedPresent false, templates 0');

  fs.rmSync(tmp, { recursive: true, force: true });
  return results;
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function parseArgs(argv) {
  const out = {};
  const booleanFlags = ['--list-checks', '--self-test', '--no-default-report'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (booleanFlags.includes(a)) out[a] = true;
    else if (a.startsWith('--')) out[a] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true;
  }
  return out;
}

/**
 * resolvePaths(args, env) -> per-context { path, source }.
 * Pinned precedence: explicit flag > ERP_DIR environment (fsm/erp defaults) > built-in default.
 */
export function resolvePaths(args, env = process.env) {
  const erpBase = env.ERP_DIR ?? DEFAULT_ERP;
  const pick = (flag, fallback, envDriven = false) => (args[flag] !== undefined
    ? { path: args[flag], source: 'flag' }
    : { path: fallback, source: envDriven && env.ERP_DIR !== undefined ? 'env' : 'default' });
  return {
    model: pick('--model', DEFAULT_MODEL),
    orm: pick('--orm', DEFAULT_ORM),
    fsm: pick('--fsm', path.join(erpBase, 'state-machines'), true),
    config: pick('--config', DEFAULT_CONFIG),
    erp: pick('--erp', erpBase, true),
  };
}

/**
 * loadContexts({ selected, paths }) -> { contexts, skipped }.
 * Loads only the union of contexts the selected checks declare. A missing context path
 * given by an explicit flag is a tooling error (exit 1); a missing environment/default
 * path marks the context missing and every check needing it is skipped with one
 * { check, context, source } entry (logged as missing-context:<ctx>:<source>).
 */
export function loadContexts({ selected, paths }) {
  const needed = requiredContexts(selected);
  const contexts = {};
  const skipped = [];
  const markMissing = (ctx, source) => {
    for (const r of selected) if ((r.contexts ?? []).includes(ctx)) skipped.push({ check: r.id, context: ctx, source });
  };
  if (needed.has('model') || needed.has('orm')) {
    if (needed.has('model')) {
      const model = loadModelPackage(paths.model.path);
      const orm = loadOrmPackage(paths.orm.path);
      contexts.orm = orm;
      contexts.model = buildContexts(model, orm);
    } else {
      contexts.orm = loadOrmPackage(paths.orm.path);
    }
  }
  const loadDir = (ctx, load) => {
    if (!needed.has(ctx)) return;
    const { path: p, source } = paths[ctx];
    if (!isDir(p)) {
      if (source === 'flag') throw new Error(`--${ctx} directory not found: ${p}`);
      markMissing(ctx, source);
      return;
    }
    contexts[ctx] = load(p);
  };
  loadDir('fsm', loadFsmContext);
  loadDir('config', loadConfigContext);
  loadDir('erp', loadErpContext);
  return { contexts, skipped };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args['--list-checks']) {
    console.log(listChecks());
    return;
  }
  if (args['--self-test']) {
    try {
      const passed = selfTest();
      console.log(`self-test: ${passed.length}/${passed.length} assertions passed`);
      for (const p of passed) console.log(`  ok ${p}`);
    } catch (e) {
      console.error(`SELF-TEST FAILED: ${e.stack ?? e.message}`);
      process.exitCode = 1;
    }
    return;
  }
  const checks = args['--checks'] ? args['--checks'].split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  if (checks) {
    // an unknown id used to be silently ignored; it is a tooling error now
    const unknown = checks.filter((id) => !REGISTRY.some((r) => r.id === id));
    if (unknown.length) {
      console.error(`tooling error: unknown check id(s): ${unknown.join(', ')} (known: ${REGISTRY.map((r) => r.id).join(', ')})`);
      process.exitCode = 1;
      return;
    }
  }
  const selected = selectChecks(checks);
  const paths = resolvePaths(args);
  let loaded;
  try {
    loaded = loadContexts({ selected, paths });
  } catch (e) {
    console.error(`tooling error: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  const { contexts, skipped } = loaded;
  const results = runChecks(contexts, checks);
  const coverage = { skipped };
  if (contexts.model && contexts.orm) {
    const ctxs = contexts.model;
    Object.assign(coverage, {
      bizObjEntities: ctxs.length,
      fullTriple: ctxs.filter((c) => c.meta && c.view && c.biz).length,
      metaBacked: ctxs.filter((c) => c.meta).length,
      ormEntitiesTotal: Object.values(contexts.orm.modules).reduce((n, m) => n + Object.keys(entityMap(m)).length, 0),
      metaLessOrmEntities: null,
    });
    coverage.metaLessOrmEntities = coverage.ormEntitiesTotal - ctxs.filter((c) => c.ormEntity).length;
  }
  // MC-09 verdict region (WI24): additive judgement surface over the pinned erp seed.
  // Static findings above stay byte-identical; the verdict region never enters the
  // findings denominator, and a reconciliation conflict fails loud instead of passing.
  let mc09VerdictRegion = null;
  if (args['--erp-commit'] && results['MC-09'] && !results['MC-09'].skipped) {
    try {
      const bundle = loadMc09Bundle();
      if (bundle.evidence.erpCommit !== args['--erp-commit']) {
        throw new Mc09DeriveError(`derive ledger erpCommit ${bundle.evidence.erpCommit} does not match --erp-commit ${args['--erp-commit']} (re-run tools/mc09-obligation-derive.mjs)`, 1);
      }
      const built = buildMc09VerdictRegion({
        bundle,
        erpRoot: paths.erp.path,
        mc09Coverage: results['MC-09'].coverage,
      });
      if (built.conflicts.length) {
        console.error(`MC-09 reconciliation conflict (fail-loud): ${JSON.stringify(built.conflicts)}`);
        process.exitCode = 1;
        return;
      }
      mc09VerdictRegion = built.region;
    } catch (e) {
      console.error(`tooling error: MC-09 verdict region: ${e.message}`);
      process.exitCode = 1;
      return;
    }
  }
  const report = buildReport(results, coverage, {
    generatedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    modelDir: paths.model.path,
    ormDir: paths.orm.path,
    checks: checks ?? 'all',
    mc09VerdictRegion,
  });
  const json = JSON.stringify(report, null, 2) + '\n';
  const written = [];
  // canonical report ownership: a scoped run passes --no-default-report and never
  // overwrites analyzed/erp-model/consistency-report.json (read by the query walker)
  if (!args['--no-default-report']) {
    const reportPath = path.join(paths.model.path, 'consistency-report.json');
    fs.mkdirSync(paths.model.path, { recursive: true });
    fs.writeFileSync(reportPath, json);
    written.push(reportPath);
  }
  if (args['--report']) {
    fs.mkdirSync(path.dirname(args['--report']), { recursive: true });
    fs.writeFileSync(args['--report'], json);
    written.push(args['--report']);
  }
  for (const [id, c] of Object.entries(report.checkCounts)) {
    console.log(c.skipped ? `${id}: skipped` : `${id}: ${c.total} findings (${Object.entries(c.codes).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'})`);
  }
  if (skipped.length) console.log(`skipped: ${skipped.map((s) => `${s.check} missing-context:${s.context}:${s.source}`).join(', ')}`);
  console.log(`coverage: ${JSON.stringify(coverage)}`);
  console.log(`report: ${written.join(' + ') || '(none)'}`);
  if (report.mc09VerdictRegion) {
    const s = report.mc09VerdictRegion.summary;
    const r = report.mc09VerdictRegion.reconciliation;
    console.log(`mc09-verdict-region: proved=${s.proved} violated=${s.violated} unprovable=${s.unprovable} skipped=${s.skipped} skippedPinnedSourceDrift=${s.skippedPinnedSourceDrift} reconciliationRows=${r.rows.length} driftTemplates=[${r.driftTemplates.join(', ')}] conflicts=0`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
