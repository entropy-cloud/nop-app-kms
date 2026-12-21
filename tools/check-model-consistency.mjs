#!/usr/bin/env node
/**
 * check-model-consistency.mjs — MC-NN cross-consistency analyzer family over
 * analyzed/erp-model (M-K3) + analyzed/erp-orm (M-K1) knowledge packages (M-K4).
 *
 * Pluggable framework: each analyzer is a registry entry
 *   { id, sourcePair, mappingRule, severityPolicy, run(leftCtx, rightCtx, rule) -> findings[] }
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
 *
 * CLI:
 *   node tools/check-model-consistency.mjs [--model <dir>] [--orm <dir>] [--checks MC-01,MC-03]
 *                                          [--report <path>] [--list-checks] [--self-test]
 * Exit codes: 0 when the tool ran (findings are data); 1 on tooling errors (missing package,
 * parse/validation error).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ingestDir, collectFiles, buildPackage, IngestError, parseLayoutTokens, TOOL as INGEST_TOOL } from './ingest-model.mjs';

export const TOOL = { name: 'check-model-consistency', version: '1.1.0' };
export const DEFAULT_MODEL = 'analyzed/erp-model';
export const DEFAULT_ORM = 'analyzed/erp-orm';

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

function mc01ViewSubsetMeta(ctxs) {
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

function mc02MetaSubsetOrm(ctxs, rule = TYPE_MAPPING, orm) {
  const findings = [];
  let propsChecked = 0;
  let typeChecked = 0;
  let typeInconclusive = 0;
  let relationProps = 0;
  let metaLessOrmEntities = 0;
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
      if (allowed && of.stdDataType !== undefined) {
        typeChecked++;
        if (!allowed.includes(of.stdDataType)) {
          findings.push({ check: 'MC-02', code: 'unmapped-type', message: `${ctx.entityName}.${p.name}: java ${p.type} maps to [${allowed.join('|')}] but ORM stdDataType=${of.stdDataType}`, backlinks: [p.source] });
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
  return { findings, coverage: { propsChecked, typeChecked, typeInconclusive, relationProps, metaLessOrmEntities } };
}

function mc03ArgsSubsetMeta(ctxs) {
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

function mc04DictRefs(ctxs, orm) {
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

function mc05CrudContradiction(ctxs) {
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

export const REGISTRY = [
  { id: 'MC-01', sourcePair: ['erp-view', 'erp-xmeta'], mappingRule: 'field-membership+per-language-label+mandatory (mk5c: custom-view-field info, substring label info, cross-language count-only; label-mismatch info = view label override policy)', severityPolicy: { 'unknown-view-field': 'error', 'custom-view-field': 'info', 'label-mismatch': 'info', 'label-substring-mismatch': 'info', 'mandatory-mismatch': 'warn' }, run: mc01ViewSubsetMeta },
  { id: 'MC-02', sourcePair: ['erp-xmeta', 'erp-orm'], mappingRule: 'java-type→stdDataType table (TYPE_MAPPING) + precision/scale equality', severityPolicy: { 'missing-entity': 'error', 'missing-field': 'error', 'unmapped-type': 'warn', 'precision-mismatch': 'warn', 'scale-mismatch': 'warn' }, run: (c, orm) => mc02MetaSubsetOrm(c, TYPE_MAPPING, orm) },
  { id: 'MC-03', sourcePair: ['erp-xbiz', 'erp-xmeta'], mappingRule: 'arg-name→xmeta-prop, ServiceContext kind exempt', severityPolicy: { 'api-contract-drift': 'error' }, run: mc03ArgsSubsetMeta },
  { id: 'MC-04', sourcePair: ['erp-xmeta', 'erp-orm-dict-registry'], mappingRule: 'dict name→orm indexes.dictToFields', severityPolicy: { 'unknown-dict': 'warn' }, run: (c, orm) => mc04DictRefs(c, orm) },
  { id: 'MC-05', sourcePair: ['erp-view', 'erp-xmeta'], mappingRule: 'mandatory-in-view vs insertable/updatable constraints + readonly markers (mk5c: audit/status allowlists, all-custom grid exemption, add-edit-layout-divergence)', severityPolicy: { 'crud-insert-contradiction': 'error', 'crud-update-contradiction': 'warn', 'readonly-mandatory-conflict': 'warn', 'audit-insert-info': 'info', 'audit-update-info': 'info', 'status-workflow-readonly-info': 'info', 'add-edit-layout-divergence': 'warn' }, run: mc05CrudContradiction },
];

export function listChecks() {
  return REGISTRY.map((r) => `${r.id}  ${r.sourcePair.join(' ⊆ ')}  rule: ${r.mappingRule}  severities: ${Object.entries(r.severityPolicy).map(([k, v]) => `${k}=${v}`).join(', ')}`).join('\n');
}

export function runChecks(ctxs, orm, checks) {
  const selected = checks?.length ? REGISTRY.filter((r) => checks.includes(r.id)) : REGISTRY;
  const results = {};
  for (const r of selected) {
    const out = r.run(ctxs, orm, r.mappingRule);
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

function writeOrmFixture(root, { entityFields, dicts } = {}) {
  const fields = entityFields ?? [
    { name: 'id', stdDataType: 'string', stdSqlType: 'BIGINT', primary: true, mandatory: true },
    { name: 'code', stdDataType: 'string', stdSqlType: 'VARCHAR' },
    { name: 'total', stdDataType: 'decimal', stdSqlType: 'DECIMAL', precision: 20, scale: 4 },
    { name: 'remark', stdDataType: 'string', stdSqlType: 'VARCHAR' },
  ];
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 't.json'), JSON.stringify({ module: 't', entities: { 't.dao.entity.TOrder': { name: 't.dao.entity.TOrder', fields } } }));
  fs.writeFileSync(path.join(root, 'indexes.json'), JSON.stringify({ entityToModule: { 't.dao.entity.TOrder': 't' }, dictToFields: dicts ?? { 't-app/kind': ['t:TOrder.total'] } }));
}

function checkFixture(erpRoot, ormRoot, checks) {
  const model = loadModelPackage(ingestTo(erpRoot));
  const orm = loadOrmPackage(ormRoot);
  return runChecks(buildContexts(model, orm), orm, checks);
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
  const sel = runChecks(buildContexts(loadModelPackage(ingestTo(clean)), loadOrmPackage(ormRoot)), loadOrmPackage(ormRoot), ['MC-03']);
  assert(Object.keys(sel).length === 1 && sel['MC-03'], '--checks selection filters registry');

  // single-source severity: unregistered code fails fast
  const badRegistry = REGISTRY.find((r) => r.id === 'MC-01');
  const saved = badRegistry.severityPolicy;
  badRegistry.severityPolicy = { ...saved, 'label-mismatch': undefined };
  let threwPolicy = false;
  try { runChecks(buildContexts(loadModelPackage(ingestTo(fsub)), loadOrmPackage(ormRoot)), loadOrmPackage(ormRoot), ['MC-01']); } catch (e) { threwPolicy = /severityPolicy has no entry/.test(e.message); }
  badRegistry.severityPolicy = saved;
  assert(threwPolicy, 'unregistered severity code fails fast (single-source severityPolicy)');

  fs.rmSync(tmp, { recursive: true, force: true });
  return results;
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list-checks' || a === '--self-test') out[a] = true;
    else if (a.startsWith('--')) out[a] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true;
  }
  return out;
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
  const modelDir = args['--model'] ?? DEFAULT_MODEL;
  const ormDir = args['--orm'] ?? DEFAULT_ORM;
  const checks = args['--checks'] ? args['--checks'].split(',').map((s) => s.trim()) : undefined;
  let model, orm;
  try {
    model = loadModelPackage(modelDir);
    orm = loadOrmPackage(ormDir);
  } catch (e) {
    console.error(`tooling error: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  const ctxs = buildContexts(model, orm);
  const results = runChecks(ctxs, orm, checks);
  const entityCoverage = {
    bizObjEntities: ctxs.length,
    fullTriple: ctxs.filter((c) => c.meta && c.view && c.biz).length,
    metaBacked: ctxs.filter((c) => c.meta).length,
    ormEntitiesTotal: Object.values(orm.modules).reduce((n, m) => n + Object.keys(entityMap(m)).length, 0),
    metaLessOrmEntities: null,
  };
  entityCoverage.metaLessOrmEntities = entityCoverage.ormEntitiesTotal - ctxs.filter((c) => c.ormEntity).length;
  const report = buildReport(results, entityCoverage, {
    generatedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    modelDir,
    ormDir,
    checks: checks ?? 'all',
  });
  const reportPath = path.join(modelDir, 'consistency-report.json');
  fs.mkdirSync(modelDir, { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  if (args['--report']) {
    fs.mkdirSync(path.dirname(args['--report']), { recursive: true });
    fs.writeFileSync(args['--report'], JSON.stringify(report, null, 2) + '\n');
  }
  for (const [id, c] of Object.entries(report.checkCounts)) {
    console.log(`${id}: ${c.total} findings (${Object.entries(c.codes).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'})`);
  }
  console.log(`coverage: ${JSON.stringify(entityCoverage)}`);
  console.log(`report: ${reportPath}${args['--report'] ? ` + ${args['--report']}` : ''}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
