#!/usr/bin/env node
/**
 * ingest-orm.mjs — nop-app-erp orm.xml → normalized JSON knowledge package.
 *
 * Zero-dependency flat script (checker-family convention). Parses
 * `<input>/module-X/model/app-erp-X.orm.xml` files with tools/xml-loose.mjs and emits:
 *   <output>/manifest.json           — tool version, input, per-file sha256, totals
 *   <output>/<module>.json           — one normalized JSON per erp module
 *   <output>/indexes.json            — entity→module / field→entities / dict→fields / relation graph
 *   <output>/completeness-report.json
 *   <output>/gap-registry.json
 *
 * Every emitted node carries `source: { file, entity, field? }` back-links.
 * Exit codes: 0 complete; 1 parse/validation error (stderr names file+line+node).
 *
 * CLI:
 *   node tools/ingest-orm.mjs [--input <erp-root>] [--output <dir>] [--module <name>…] [--self-test]
 */
import { parseXmlLoose } from './xml-loose.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const TOOL = { name: 'ingest-orm', version: '1.1.0' };
export const DEFAULT_INPUT = '/Volumes/data2/app/nop-app-erp';
export const DEFAULT_OUTPUT = 'analyzed/erp-orm';

class IngestError extends Error {
  constructor(message, loc) {
    super(loc ? `${loc}: ${message}` : message);
    this.name = 'IngestError';
  }
}

const extProps = (node, prefix = 'ext:') => {
  const out = {};
  for (const [k, v] of node.attrs) if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  return out;
};
const has = (v) => v !== undefined;

/** Parse one orm.xml file into its normalized module JSON. Throws IngestError on faults. */
export function parseOrmModule(file, relFile, text) {
  let root;
  try {
    root = parseXmlLoose(text);
  } catch (e) {
    throw new IngestError(`XML parse error: ${e.message}`, `${relFile}`);
  }
  if (root.tag !== 'orm') throw new IngestError(`root element <${root.tag}>, expected <orm>`, `${relFile}:1`);

  const module = relFile.split('/')[0].replace(/^module-/, '');
  const danglingDictRefs = [];
  const dicts = {};
  const dictsNode = root.elements('dicts')[0];
  for (const d of dictsNode ? dictsNode.elements('dict') : []) {
    const name = d.attr('name');
    if (!name) throw new IngestError('dict without name', `${relFile}:${d.line}`);
    if (dicts[name]) throw new IngestError(`duplicate dict name <${name}>`, `${relFile}:${d.line}`);
    const options = d.elements('option').map((o) => ({
      code: o.attr('code'),
      label: o.attr('label'),
      value: o.attr('value'),
      i18n: extProps(o, 'i18n-'),
      source: { file: relFile, dict: name, option: o.attr('code') },
    }));
    dicts[name] = {
      name, label: d.attr('label'), valueType: d.attr('valueType'),
      i18n: extProps(d, 'i18n-'), options, source: { file: relFile, dict: name },
    };
  }

  const entities = [];
  const seenNames = new Set();
  const entitiesNode = root.elements('entities')[0];
  for (const en of entitiesNode ? entitiesNode.elements('entity') : []) {
    const name = en.attr('name');
    const loc = `${relFile}:${en.line}`;
    if (!name) throw new IngestError('entity without name', loc);
    if (seenNames.has(name)) throw new IngestError(`duplicate entity name <${name}>`, loc);
    seenNames.add(name);
    const entity = {
      name,
      tableName: en.attr('tableName'),
      displayName: en.attr('displayName'),
      i18n: extProps(en, 'i18n-'),
      props: extProps(en),
      auditProps: {},
      fields: [],
      relations: [],
      source: { file: relFile, entity: name },
    };
    for (const p of ['createTimeProp', 'createrProp', 'updateTimeProp', 'updaterProp', 'useLogicalDelete', 'deleteFlagProp', 'deleteVersionProp', 'versionProp'])
      if (has(en.attr(p))) entity.auditProps[p] = en.attr(p);

    // fields
    let pkCount = 0;
    const colsNode = en.elements('columns')[0];
    for (const c of colsNode ? colsNode.elements('column') : []) {
      const floc = `${loc} <column ${c.attr('name')}>`;
      const fieldName = c.attr('name');
      const field = {
        name: fieldName,
        displayName: c.attr('displayName'),
        stdSqlType: c.attr('stdSqlType'),
        stdDomain: c.attr('stdDomain'),
        domain: c.attr('domain'),
        precision: c.attr('precision'),
        scale: c.attr('scale'),
        mandatory: c.attr('mandatory') === 'true',
        defaultValue: c.attr('defaultValue'),
        code: c.attr('code'),
        propId: c.attr('propId'),
        stdDataType: c.attr('stdDataType'),
        uiShow: c.attr('ui:show'),
        tagSet: c.attr('tagSet'),
        i18n: extProps(c, 'i18n-'),
        primary: c.attr('primary') === 'true',
        dict: c.attr('ext:dict'),
        source: { file: relFile, entity: name, field: fieldName },
      };
      if (field.primary) {
        pkCount++;
        field.primary = true;
      }
      if (!field.stdSqlType && !field.stdDomain)
        throw new IngestError(`field <${fieldName}> has neither stdSqlType nor stdDomain`, floc);
      if (field.dict && !dicts[field.dict]) danglingDictRefs.push({ file: relFile, entity: name, field: fieldName, dict: field.dict, line: c.line });
      entity.fields.push(field);
    }
    if (pkCount !== 1)
      throw new IngestError(`entity <${name}> has ${pkCount} primary="true" columns, expected exactly 1`, loc);
    entity.primaryKey = entity.fields.find((f) => f.primary).name;

    // relations
    const fieldNames = new Set(entity.fields.map((f) => f.name));
    for (const relGroup of ['to-one', 'to-many']) {
      const relsNode = en.elements('relations')[0];
      for (const r of relsNode ? relsNode.elements(relGroup) : []) {
        const rloc = `${loc} <${relGroup} ${r.attr('name')}>`;
        const ref = r.attr('refEntityName');
        const join = r.elements('join')[0];
        const on = join ? join.elements('on').map((o) => ({ left: o.attr('leftProp'), right: o.attr('rightProp') })) : [];
        const isFk = relGroup === 'to-one' && on.some((j) => fieldNames.has(j.left));
        entity.relations.push({
          kind: relGroup,
          name: r.attr('name'),
          ref,
          tagSet: r.attr('tagSet'),
          i18n: extProps(r, 'i18n-'),
          props: extProps(r),
          join: on,
          fk: isFk,
          source: { file: relFile, entity: name, relation: r.attr('name') },
        });
        if (!ref) throw new IngestError(`relation without refEntityName`, rloc);
      }
    }
    entities.push(entity);
  }
  if (!entities.length) throw new IngestError('no entities found', `${relFile}`);

  return { module, file: relFile, props: extProps(root), dicts: Object.values(dicts), entities, danglingDictRefs };
}

/** Cross-module validation: every relation refEntityName must resolve to some ingested entity. */
export function validateCrossRefs(modules) {
  const all = new Map();
  for (const m of modules) for (const e of m.entities) all.set(e.name, m.module);
  const errors = [];
  for (const m of modules)
    for (const e of m.entities)
      for (const r of e.relations)
        if (!all.has(r.ref))
          errors.push(new IngestError(`relation <${r.name}> of <${e.name}> references unknown entity <${r.ref}>`, r.source.file).message);
  return errors;
}

/** Dict refs resolve globally: defined in ANY ingested file. Returns still-unresolved refs. */
export function unresolvedDictRefs(modules) {
  const defined = new Set(modules.flatMap((m) => m.dicts.map((d) => d.name)));
  return modules.flatMap((m) => m.danglingDictRefs.filter((r) => !defined.has(r.dict)));
}

const sum = (modules, fn) => modules.reduce((acc, m) => acc + fn(m), 0);

/** Build manifest, indexes, completeness report, gap registry. */
export function buildPackage(modules, inputRoot, ingestedAt) {
  const manifest = {
    tool: TOOL,
    input: inputRoot,
    ingestedAt,
    files: modules.map((m) => ({
      file: m.file,
      module: m.module,
      entities: m.entities.length,
      fields: sum([m], (x) => x.entities.reduce((a, e) => a + e.fields.length, 0)),
      dicts: m.dicts.length,
      relations: sum([m], (x) => x.entities.reduce((a, e) => a + e.relations.length, 0)),
    })),
    totals: {
      modules: modules.length,
      entities: sum(modules, (m) => m.entities.length),
      fields: sum(modules, (m) => m.entities.reduce((a, e) => a + e.fields.length, 0)),
      dicts: sum(modules, (m) => m.dicts.length),
      relations: sum(modules, (m) => m.entities.reduce((a, e) => a + e.relations.length, 0)),
    },
    // mk5b: model-package-v1 manifest face (additive; appended after the existing keys,
    // construction order preserved). chunkEstimate = one orm-entity chunk per entity.
    pipeline: 'model-package-v1',
    packageKind: 'orm',
    chunkEstimate: sum(modules, (m) => m.entities.length),
  };

  // indexes
  const entityToModule = {};
  const fieldNameToEntities = {};
  const dictToFields = {};
  const relationGraph = [];
  for (const m of modules) {
    for (const e of m.entities) {
      entityToModule[e.name] = m.module;
      for (const f of e.fields) {
        (fieldNameToEntities[f.name] ||= []).push(`${m.module}:${e.name}`);
        if (f.dict) (dictToFields[f.dict] ||= []).push(`${m.module}:${e.name}.${f.name}`);
      }
      for (const r of e.relations)
        relationGraph.push({ from: e.name, to: r.ref, kind: r.kind, fk: r.fk, name: r.name, source: r.source });
    }
  }
  for (const k of Object.keys(fieldNameToEntities)) fieldNameToEntities[k].sort();
  const indexes = {
    entityToModule,
    fieldNames: fieldNameToEntities,
    dictToFields,
    relations: relationGraph,
  };

  // completeness audit
  const allFields = modules.flatMap((m) => m.entities.flatMap((e) => e.fields.map((f) => ({ m, e, f }))));
  const audit = {
    scope: 'KMS ERP analysis inventory was empty before this plan; "covered" = normalized by this ingester and indexed in indexes.json. Anything beyond (retrieval, cross-checkers) is registered as a gap in gap-registry.json.',
    entityInventory: {
      modulesExpected: 19,
      modulesIngested: modules.length,
      complete: modules.length === 19,
      perModule: manifest.files.map((f) => ({ module: f.module, entities: f.entities, fields: f.fields, dicts: f.dicts, relations: f.relations })),
    },
    fieldDimensions: {
      total: allFields.length,
      withType: allFields.filter((x) => has(x.f.stdSqlType) || has(x.f.stdDomain)).length,
      withDefault: allFields.filter((x) => has(x.f.defaultValue)).length,
      mandatory: allFields.filter((x) => x.f.mandatory).length,
      withDictBinding: allFields.filter((x) => has(x.f.dict)).length,
      withDisplayName: allFields.filter((x) => has(x.f.displayName)).length,
      withCode: allFields.filter((x) => has(x.f.code)).length,
    },
    relations: {
      total: manifest.totals.relations,
      toOne: sum(modules, (m) => m.entities.reduce((a, e) => a + e.relations.filter((r) => r.kind === 'to-one').length, 0)),
      toMany: sum(modules, (m) => m.entities.reduce((a, e) => a + e.relations.filter((r) => r.kind === 'to-many').length, 0)),
      fkToOne: sum(modules, (m) => m.entities.reduce((a, e) => a + e.relations.filter((r) => r.kind === 'to-one' && r.fk).length, 0)),
      nonFkRefs: sum(modules, (m) => m.entities.reduce((a, e) => a + e.relations.filter((r) => !r.fk).length, 0)),
      pkEntities: manifest.totals.entities,
    },
    tenantAudit: {
      convention: 'Confirmed from live data: NO tenant discriminator column exists in any orm.xml (grep name="tenant*" across all 19 files: 0 hits). Audit convention = entity-level props (createTimeProp/createrProp/updateTimeProp/updaterProp/versionProp/useLogicalDelete) + per-entity columns createdBy/createTime/updatedBy/updateTime/version/delVersion; user references use stdDomain="userId".',
      entitiesWithAuditProps: sum(modules, (m) => m.entities.filter((e) => Object.keys(e.auditProps).length > 0).length),
      tenantColumns: 0,
      userIdDomainFields: allFields.filter((x) => x.f.stdDomain === 'userId').length,
    },
  };

  // gap registry — first inventory: everything exists in ORM but no KMS capability covers it beyond normalization/indexing
  const knownAxes = [
    { axis: 'acctSchemaId', match: (f) => f.name === 'acctSchemaId', description: 'multi-ledger axis: mandatory acctSchemaId column + to-one acctSchema ref per voucher/ledger table' },
    { axis: 'posted', match: (f) => f.name === 'posted' || f.name === 'postedBy' || f.name === 'postedAt', description: 'posting axis: posted flag + postedBy/postedAt (stdDomain=userId / tagSet=clock)' },
  ];
  const axisBacklinks = {};
  for (const ax of knownAxes) axisBacklinks[ax.axis] = allFields.filter((x) => ax.match(x.f)).map((x) => ({ file: x.f.source.file, entity: x.e.name, field: x.f.name }));

  const gaps = [
    {
      id: 'GAP-retrieval',
      dimension: 'retrieval',
      knownAxis: false,
      description: 'knowledge-query cannot yet search analyzed/erp-orm/ by entity/field/dict id (roadmap acceptance item, M-K3+ surface). Coverage here stops at normalization + indexes.json.',
      ormBacklinks: [{ file: 'analyzed/erp-orm/indexes.json' }],
    },
    {
      id: 'GAP-cross-consistency',
      dimension: 'cross-consistency',
      knownAxis: false,
      description: 'no MC-NN checker family yet (view⊆meta⊆orm, API⊆meta, dict-reference existence) over the ingested ORM package (M-K3/M-K4 surface).',
      ormBacklinks: [{ file: 'analyzed/erp-orm/manifest.json' }],
    },
    {
      id: 'GAP-dimension-xmeta-view-api',
      dimension: 'artifact-coverage',
      knownAxis: false,
      description: 'xmeta / view.xml / xbiz(API) artifacts are not ingested; only the ORM layer of the model is normalized.',
      ormBacklinks: manifest.files.map((f) => ({ file: f.file })),
    },
    {
      id: 'GAP-axis-acctSchemaId',
      dimension: 'business-axis',
      knownAxis: true,
      description: knownAxes[0].description,
      ormBacklinks: axisBacklinks.acctSchemaId,
    },
    {
      id: 'GAP-axis-posted',
      dimension: 'business-axis',
      knownAxis: true,
      description: knownAxes[1].description,
      ormBacklinks: axisBacklinks.posted,
    },
    {
      id: 'GAP-axis-ui-visibility',
      dimension: 'business-axis',
      knownAxis: false,
      description: 'ui:show="R" read-only visibility tags and tagSet="pub" cross-entity markers are normalized but not interpreted by any KMS capability.',
      ormBacklinks: allFields.filter((x) => x.f.uiShow === 'R').slice(0, 20).map((x) => ({ file: x.f.source.file, entity: x.e.name, field: x.f.name })),
      omittedBacklinkCount: Math.max(0, allFields.filter((x) => x.f.uiShow === 'R').length - 20),
    },
    {
      id: 'GAP-axis-tenant',
      dimension: 'tenant-audit',
      knownAxis: false,
      description: 'No tenant discriminator column exists in the ORM sources (confirmed live); if tenant isolation is later introduced at the model level it will be a new gap. Current audit-column coverage is recorded in completeness-report.json tenantAudit.',
      ormBacklinks: [{ file: manifest.files[0].file }],
    },
  ];

  return { manifest, indexes, audit, gaps };
}

function writeJson(dir, name, obj) {
  fs.writeFileSync(path.join(dir, name), JSON.stringify(obj, null, 2) + '\n');
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function run(args) {
  const input = args.input || DEFAULT_INPUT;
  const output = args.output || DEFAULT_OUTPUT;
  const only = args.module && args.module.length ? args.module : null;

  const files = fs.readdirSync(input).filter((d) => /^module-/.test(d) && fs.statSync(path.join(input, d)).isDirectory())
    .flatMap((d) => {
      const model = path.join(input, d, 'model');
      return fs.existsSync(model)
        ? fs.readdirSync(model).filter((f) => /^app-erp-.*\.orm\.xml$/.test(f)).map((f) => path.join(d, 'model', f))
        : [];
    }).sort();
  if (only) {
    const filtered = files.filter((f) => only.some((m) => f.startsWith(`module-${m}/`)));
    if (!filtered.length) throw new IngestError(`no orm files matched --module ${only.join(',')}`, input);
    files.length = 0;
    files.push(...filtered);
  }
  if (!files.length) throw new IngestError('no module-*/model/app-erp-*.orm.xml found', input);

  const modules = files.map((rel) => {
    const abs = path.join(input, rel);
    const text = fs.readFileSync(abs, 'utf8');
    const m = parseOrmModule(abs, rel, text);
    m.sha256 = sha256(Buffer.from(text, 'utf8'));
    return m;
  });
  const crossErrors = validateCrossRefs(modules);
  if (crossErrors.length) for (const e of crossErrors) process.stderr.write(`[ingest-orm] ERROR ${e}\n`);
  if (crossErrors.length) throw new IngestError(`${crossErrors.length} cross-module relation errors`, input);

  const { manifest, indexes, audit, gaps } = buildPackage(modules, input, new Date().toISOString());
  const dangling = unresolvedDictRefs(modules);
  if (dangling.length) {
    manifest.danglingDictRefs = dangling;
    gaps.push({
      id: 'GAP-dangling-dict-refs',
      dimension: 'dict-binding',
      knownAxis: false,
      description: `${dangling.length} ext:dict references resolve to no dict defined in any ingested orm.xml (includes comment placeholder artifacts); recorded verbatim, no capability interprets them.`,
      ormBacklinks: dangling.map((r) => ({ file: r.file, entity: r.entity, field: r.field, dict: r.dict })),
    });
    for (const r of dangling) process.stderr.write(`[ingest-orm] WARN dangling dict ref <${r.dict}> at ${r.file}:${r.line} <${r.entity}.${r.field}>\n`);
  }
  fs.mkdirSync(output, { recursive: true });
  writeJson(output, 'manifest.json', manifest);
  for (const m of modules) writeJson(output, `${m.module}.json`, { module: m.module, source: { file: m.file, sha256: m.sha256 }, props: m.props, dicts: m.dicts, entities: m.entities });
  writeJson(output, 'indexes.json', indexes);
  writeJson(output, 'completeness-report.json', audit);
  writeJson(output, 'gap-registry.json', { tool: TOOL, generatedFrom: 'analyzed/erp-orm', gaps });

  process.stdout.write(`ingested ${manifest.totals.modules} modules, ${manifest.totals.entities} entities, ${manifest.totals.fields} fields, ${manifest.totals.dicts} dicts, ${manifest.totals.relations} relations -> ${output}\n`);
  return manifest;
}

// ---------------- self-test ----------------
const CLEAN_FIXTURE = `<?xml version="1.0" encoding="UTF-8" ?>
<orm ext:appName="t-app" ext:entityPackageName="t.dao.entity" ext:dialect="mysql">
  <dicts>
    <dict name="t-app/kind" label="Kind" valueType="string">
      <option code="A" label="A" value="A"/>
    </dict>
  </dicts>
  <entities>
    <entity name="t.dao.entity.TOrder" tableName="t_order" displayName="Order" createTimeProp="createTime">
      <columns>
        <column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1"/>
        <column name="kind" stdSqlType="VARCHAR" ext:dict="t-app/kind" code="KIND" propId="2"/>
        <column name="partnerId" stdSqlType="BIGINT" code="PARTNER_ID" propId="3"/>
        <column name="note" stdSqlType="VARCHAR" defaultValue="x" code="NOTE" propId="4"/>
      </columns>
      <relations>
        <to-one name="partner" refEntityName="t.dao.entity.TPartner" tagSet="pub"><join><on leftProp="partnerId" rightProp="id"/></join></to-one>
        <to-many name="lines" refEntityName="t.dao.entity.TLine"><join><on leftProp="id" rightProp="orderId"/></join></to-many>
      </relations>
    </entity>
    <entity name="t.dao.entity.TPartner" tableName="t_partner" displayName="Partner">
      <columns><column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1"/></columns>
      <relations/>
    </entity>
    <entity name="t.dao.entity.TLine" tableName="t_line" displayName="Line">
      <columns><column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1"/></columns>
      <relations/>
    </entity>
  </entities>
</orm>`;

const ent = (body) => `<orm><entities>${body}</entities></orm>`;
const FIXTURES = {
  'malformed-xml': `<orm><entities><entity`,
  'missing-dict': ent(`<entity name="t.dao.entity.TOrder" tableName="t_order"><columns><column name="id" stdSqlType="BIGINT" primary="true"/><column name="kind" stdSqlType="VARCHAR" ext:dict="t-app/absent"/></columns></entity>`),
  'duplicate-entity': ent(`<entity name="t.dao.entity.TA" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/></columns></entity><entity name="t.dao.entity.TA" tableName="a2"><columns><column name="id" stdSqlType="BIGINT" primary="true"/></columns></entity>`),
  'unknown-relation': ent(`<entity name="t.dao.entity.TA" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/></columns><relations><to-one name="x" refEntityName="t.dao.entity.TGhost"><join><on leftProp="id" rightProp="id"/></join></to-one></relations></entity>`),
  'mandatory-no-type': ent(`<entity name="t.dao.entity.TA" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/><column name="q" mandatory="true"/></columns></entity>`),
  'no-pk': ent(`<entity name="t.dao.entity.TA" tableName="a"><columns><column name="id" stdSqlType="BIGINT"/></columns></entity>`),
  'two-pk': ent(`<entity name="t.dao.entity.TA" tableName="a"><columns><column name="id" stdSqlType="BIGINT" primary="true"/><column name="id2" stdSqlType="BIGINT" primary="true"/></columns></entity>`),
};

export function selfTest() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP_DIR || fs.mkdtempSync(path.join('tools', '.ingest-selftest-')), 'case-'));
  const results = [];
  const expectFail = (label, xml) => {
    const dir = path.join(tmp, label);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'module-t', 'model'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'module-t', 'model', 'app-erp-t.orm.xml'), xml);
    let out = '';
    try {
      run({ input: dir, output: path.join(dir, 'out') });
      out = 'UNEXPECTED PASS';
    } catch (e) {
      out = `exit=1 ${e.message}`;
    }
    results.push(`${label}: ${out}`);
    if (out === 'UNEXPECTED PASS') throw new IngestError(`self-test fault '${label}' did not fail`, 'self-test');
  };
  for (const [label, xml] of Object.entries(FIXTURES))
    if (label !== 'missing-dict') expectFail(label, xml);

  // clean fixture end-to-end
  const dir = path.join(tmp, 'clean');
  fs.mkdirSync(path.join(dir, 'module-t', 'model'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'module-t', 'model', 'app-erp-t.orm.xml'), CLEAN_FIXTURE);
  const manifest = run({ input: dir, output: path.join(dir, 'out') });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'out', 't.json'), 'utf8'));
  const order = pkg.entities.find((e) => e.name === 't.dao.entity.TOrder');
  const checks = [
    manifest.totals.entities === 3,
    manifest.totals.dicts === 1,
    order.fields.length === 4,
    order.fields.find((f) => f.name === 'kind').dict === 't-app/kind',
    order.primaryKey === 'id',
    order.relations.find((r) => r.name === 'partner').fk === true,
    order.relations.find((r) => r.name === 'lines').fk === false,
    order.fields.every((f) => f.source.file === 'module-t/model/app-erp-t.orm.xml'),
    fs.existsSync(path.join(dir, 'out', 'indexes.json')),
    fs.existsSync(path.join(dir, 'out', 'completeness-report.json')),
    fs.existsSync(path.join(dir, 'out', 'gap-registry.json')),
  ];
  if (!checks.every(Boolean)) throw new IngestError(`clean fixture checks failed: ${checks.map((c, i) => (c ? '' : i)).filter(Boolean).join(',')}`, 'self-test');
  results.push('clean-fixture: pass (3 entities, dict binding, PK, FK/non-FK relations, back-links, package surfaces)');
  // missing-dict fault is a recorded diagnostic, not fatal (live erp data contains genuinely dangling refs)
  {
    const dir2 = path.join(tmp, 'dict-diag');
    fs.mkdirSync(path.join(dir2, 'module-t', 'model'), { recursive: true });
    fs.writeFileSync(path.join(dir2, 'module-t', 'model', 'app-erp-t.orm.xml'), FIXTURES['missing-dict']);
    const m2 = run({ input: dir2, output: path.join(dir2, 'out') });
    const gaps2 = JSON.parse(fs.readFileSync(path.join(dir2, 'out', 'gap-registry.json'), 'utf8'));
    const diagOk = m2.danglingDictRefs?.length === 1 && gaps2.gaps.some((g) => g.id === 'GAP-dangling-dict-refs');
    results.push(`missing-dict diagnostic: ${diagOk ? 'pass (danglingDictRefs recorded + GAP-dangling-dict-refs)' : 'FAIL'}`);
    if (!diagOk) throw new IngestError('missing-dict fault did not produce expected diagnostic', 'self-test');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const r of results) process.stdout.write(`[self-test] ${r}\n`);
  process.stdout.write('[self-test] all cases pass, exit 0\n');
}

// ---------------- CLI ----------------
const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (!isMain) {
  // imported as a module (tests): no CLI execution
} else {
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? (argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[i + 1]) : undefined;
};
const args = { input: flag('--input'), output: flag('--output') };
args.module = argv.includes('--module') ? argv.slice(argv.indexOf('--module') + 1).filter((a) => !a.startsWith('--')) : null;
if (typeof args.input === 'boolean') args.input = undefined;
if (typeof args.output === 'boolean') args.output = undefined;

if (argv.includes('--self-test')) {
  try {
    selfTest();
    process.exit(0);
  } catch (e) {
    process.stderr.write(`[ingest-orm] SELF-TEST FAILED: ${e.message}\n`);
    process.exit(1);
  }
}

try {
  await run(args);
  process.exit(0);
} catch (e) {
  process.stderr.write(`[ingest-orm] ERROR exit=1 ${e.message}\n`);
  process.exit(1);
}
}
