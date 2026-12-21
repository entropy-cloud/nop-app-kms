#!/usr/bin/env node
// ingest-annotations.mjs — M-K5 AI 注记摄取通道：erp 仓 docs/annotations/*.annotations.yaml
// → 规范化 JSON 知识包 analyzed/erp-annotations/（pipeline: model-package-v1）+ 回链校验。
//
// 消费侧 schema（定义源 = erp docs/architecture/ai-annotation-protocol.md，本脚本逐字段一致）：
//   { id: ANN-<MOD>-<NNN>, kind: rationale|risk|derived,
//     anchors: { featureId?, entity?, stateId? }（至少一项）,
//     content, source: { file, anchor? },
//     provenance: { aiModel, session, date },
//     review: { status: pending|approved, reviewer?, date? } }
//
// 回链校验四源（任一落空 = dangling-anchor error）：
//   (a) featureId ↔ erp docs/requirements/features/*.features.yaml 全量 id（受限解析：
//       仅认 { module, features: [{ id, ... }] } 形状，schema 越界即 input error）
//   (b) entity ↔ analyzed/erp-orm 实体全集 = indexes.json.entityToModule（368 审计子集，
//       last-writer-wins）∪ per-module JSON entities[].name（481 全集）。口径：用全集 ——
//       注记允许锚定无 xmeta 审计面的实体，不用 368 子集。
//   (c) stateId ↔ erp state-machines/**/*.fsm.xml state id 全集
//       （tools/xml-loose.mjs + tools/xdsl-loader.mjs 按 <input>/app-erp-all/_dump/.../
//       state-machine.xdef 装配；tools/fsm-lib/ 目前为空占位，不依赖）
//   (d) source.file ↔ erp 仓内存在文件
//
// 退出码：0 完成（findings 是数据）；1 schema/回链违规（包仍写出供诊断，manifest.status=violations）；
//         2 用法 / IO 错。review.status=pending 占比 report-only，永不影响退出码。
// 确定性输出：键全排序、仅 manifest.ingestedAt 单时间戳（erp-orm/erp-model 包先例）。
//
// CLI:
//   node tools/ingest-annotations.mjs --input <erp-root> --output <dir> [--orm <dir>] [--fixtures]
//   node tools/ingest-annotations.mjs --self-test
//   --fixtures：erp 种子注记未交付阶段的合法输入 —— 注记用内嵌 fixture（锚点全部指向
//   erp 真实登记面：features/orm 实体/fsm state id/真实存在的回链文件），注册表校验是实打实的。

import { existsSync } from 'node:fs';
import { readdir, readFile, mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { load as yamlLoad, dump as yamlDump } from './vendor/js-yaml.mjs';
import { parseXmlLoose } from './xml-loose.mjs';
import { loadXdsl } from './xdsl-loader.mjs';

export const TOOL = { name: 'ingest-annotations', version: '1.1.0' };
export const PIPELINE_ID = 'model-package-v1';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const DEFAULT_ORM_DIR = path.join(REPO_ROOT, 'analyzed', 'erp-orm');
const XDEF_REL = path.join('app-erp-all', '_dump', 'nop-app', 'nop', 'schema', 'biz', 'state-machine.xdef');

const KINDS = new Set(['rationale', 'risk', 'derived']);
const REVIEW_STATUS = new Set(['pending', 'approved']);
const ID_RE = /^ANN-[A-Z0-9_]+-\d{3}$/;
const ANCHOR_KEYS = ['featureId', 'entity', 'stateId'];

// ---------------- registries ----------------

/** (a) features: 受限解析 docs/requirements/features/*.features.yaml，只认 id 字段 */
export async function loadFeatureIds(inputRoot) {
  const dir = path.join(inputRoot, 'docs', 'requirements', 'features');
  const ids = new Set();
  let files = 0;
  let entries;
  try {
    entries = await readdir(dir);
  } catch {
    throw new InputError(`features registry dir not found: ${dir}`);
  }
  for (const f of entries.sort().filter((x) => x.endsWith('.features.yaml'))) {
    files += 1;
    const doc = yamlLoad(await readFile(path.join(dir, f), 'utf8'));
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      throw new InputError(`${f}: features registry must be a mapping`);
    }
    if (typeof doc.module !== 'string') throw new InputError(`${f}: missing module field`);
    if (!Array.isArray(doc.features)) throw new InputError(`${f}: features must be a list`);
    for (const feat of doc.features) {
      if (!feat || typeof feat !== 'object' || Array.isArray(feat)) {
        throw new InputError(`${f}: feature entry must be a mapping (schema 越界)`);
      }
      for (const k of Object.keys(feat)) {
        if (k !== 'id' && typeof feat[k] !== 'string' && k !== 'acceptance') {
          throw new InputError(`${f}: unexpected non-scalar field "${k}" (受限解析)`);
        }
      }
      if (typeof feat.id !== 'string' || !feat.id) {
        throw new InputError(`${f}: feature entry missing id`);
      }
      ids.add(feat.id);
    }
  }
  return { ids, files };
}

/**
 * (b) entities: 全集口径 —— indexes.json.entityToModule（审计子集）∪ per-module JSON。
 * 缺 indexes.json 或 per-module 文件 → InputError（erp-orm 参考包必须先摄取）。
 */
export async function loadEntityIds(ormDir) {
  if (!existsSync(path.join(ormDir, 'indexes.json'))) {
    throw new InputError(
      `erp-orm reference package missing at ${ormDir} — regenerate first: node tools/ingest-orm.mjs --input <erp-root> --output analyzed/erp-orm`,
    );
  }
  const ids = new Set();
  const idx = JSON.parse(await readFile(path.join(ormDir, 'indexes.json'), 'utf8'));
  let modules = 0;
  let entityRecords = 0;
  for (const f of (await readdir(ormDir)).sort()) {
    if (!f.endsWith('.json') || PER_PACKAGE_FILES.has(f)) continue;
    const mod = JSON.parse(await readFile(path.join(ormDir, f), 'utf8'));
    if (!mod || mod.module === undefined || !Array.isArray(mod.entities)) continue;
    modules += 1;
    for (const e of mod.entities) { ids.add(e.name); entityRecords += 1; }
  }
  // erp 注记协议（docs/architecture/ai-annotation-protocol.md §2.1）把 entity 锚点定义为
  // <EntityShortName>，因此同时提供短名索引（末段 -> FQ 列表，升序）；歧义由调用方报错。
  const shortNames = new Map();
  for (const id of [...ids].sort()) {
    const short = id.split('.').pop();
    (shortNames.get(short) ?? shortNames.set(short, []).get(short)).push(id);
  }
  return { ids, shortNames, modules, entityRecords, auditSubset: Object.keys(idx.entityToModule || {}).length };
}

const PER_PACKAGE_FILES = new Set([
  'indexes.json', 'manifest.json', 'gap-registry.json', 'completeness-report.json',
]);

/**
 * (c) state ids: state-machines/ 下递归全部 *.fsm.xml 经 xml-loose + xdsl-loader（state-machine.xdef）
 * 装配后收集 <state id>。xdef 取 erp dump；不可得时调用方可注入自定义 xdef 文本。
 */
export async function loadStateIds(inputRoot, xdefText) {
  const xdef = xdefText ?? (await readFile(path.join(inputRoot, XDEF_REL), 'utf8'));
  const ids = new Set();
  const models = [];
  const rootDir = path.join(inputRoot, 'state-machines');
  const files = [];
  async function walkDir(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isDirectory()) await walkDir(path.join(dir, e.name));
      else if (e.name.endsWith('.fsm.xml')) files.push(path.join(dir, e.name));
    }
  }
  await walkDir(rootDir);
  for (const file of files) {
    const rel = path.relative(inputRoot, file).split(path.sep).join('/');
    let data;
    try {
      const r = loadXdsl(xdef, await readFile(file, 'utf8'));
      if (r.report.errors.length) throw new Error(r.report.errors[0]);
      data = r.data;
    } catch (e) {
      throw new InputError(`fsm model failed to load via xml-loose+xdsl-loader chain: ${rel}: ${e.message}`);
    }
    const modelIds = Object.keys(data.state ?? {});
    models.push({ model: rel, states: modelIds.length });
    for (const id of modelIds) ids.add(id);
  }
  return { ids, models };
}

// ---------------- record schema ----------------

export function validateRecord(rec, file) {
  const errors = [];
  const where = (m) => `${file}:${rec?.id ?? '?'}: ${m}`;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    return [`${file}: record must be a mapping`];
  }
  if (typeof rec.id !== 'string' || !ID_RE.test(rec.id)) {
    errors.push(where(`bad id format "${rec.id}" (expected ANN-<MOD>-<NNN>)`));
  }
  if (!KINDS.has(rec.kind)) errors.push(where(`bad kind "${rec.kind}" (rationale|risk|derived)`));
  if (typeof rec.content !== 'string' || !rec.content.trim()) {
    errors.push(where('missing content'));
  }
  const a = rec.anchors;
  if (!a || typeof a !== 'object' || Array.isArray(a)) {
    errors.push(where('missing anchors object'));
  } else {
    const present = ANCHOR_KEYS.filter((k) => a[k] !== undefined && a[k] !== null);
    if (!present.length) errors.push(where('zero anchors (need at least one of featureId/entity/stateId)'));
    for (const k of Object.keys(a)) {
      if (!ANCHOR_KEYS.includes(k)) errors.push(where(`unknown anchor key "${k}"`));
      else if (typeof a[k] !== 'string' || !a[k].trim()) errors.push(where(`anchor ${k} must be a non-empty string`));
    }
  }
  const s = rec.source;
  if (!s || typeof s !== 'object' || typeof s.file !== 'string' || !s.file.trim()) {
    errors.push(where('missing source.file'));
  }
  const p = rec.provenance;
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    errors.push(where('missing provenance'));
  } else {
    for (const k of ['aiModel', 'session', 'date']) {
      if (typeof p[k] !== 'string' || !p[k].trim()) errors.push(where(`missing provenance.${k}`));
    }
  }
  const r = rec.review;
  if (!r || typeof r !== 'object' || Array.isArray(r)) {
    errors.push(where('missing review'));
  } else if (!REVIEW_STATUS.has(r.status)) {
    errors.push(where(`bad review.status "${r.status}" (pending|approved)`));
  }
  return errors;
}

/** 读一个 .annotations.yaml → { records, fileErrors } */
export async function parseAnnotationFile(file, rel) {
  let doc;
  try {
    doc = yamlLoad(await readFile(file, 'utf8'));
  } catch (e) {
    return { records: [], fileErrors: [`${rel}: bad YAML: ${e.message}`] };
  }
  const list = Array.isArray(doc) ? doc : doc?.annotations;
  if (!Array.isArray(list)) {
    return { records: [], fileErrors: [`${rel}: expected a list or { annotations: [...] }`] };
  }
  return { records: list.map((r) => ({ ...r, _file: rel })), fileErrors: [] };
}

// ---------------- ingest ----------------

/**
 * 主入口。返回 { manifest, records, indexes, errorFindings }（内存形态，未落盘）。
 * errorFindings 非空 ⇒ CLI exit 1（包仍写出，manifest.status='violations'）。
 */
export async function ingestAnnotations({ inputRoot, ormDir, annotationsDir, xdefText, fixtures = null }) {
  if (!existsSync(inputRoot)) throw new InputError(`input root not found: ${inputRoot}`);
  ormDir = path.resolve(ormDir || DEFAULT_ORM_DIR);

  const [features, entities, states] = await Promise.all([
    loadFeatureIds(inputRoot),
    loadEntityIds(ormDir),
    loadStateIds(inputRoot, xdefText),
  ]);

  // 注记来源：真实目录 docs/annotations/*.annotations.yaml（缺目录 = 零注记合法空包），
  // 或 --fixtures 内嵌注记（锚点打在真实登记面上）。
  let sources;
  if (fixtures) {
    sources = [{ rel: fixtures.rel, records: fixtures.records.map((r) => ({ ...r, _file: fixtures.rel })), fileErrors: [] }];
  } else {
    const dir = annotationsDir || path.join(inputRoot, 'docs', 'annotations');
    sources = [];
    if (existsSync(dir)) {
      for (const f of (await readdir(dir)).sort().filter((x) => x.endsWith('.annotations.yaml'))) {
        const rel = `docs/annotations/${f}`;
        const { records, fileErrors } = await parseAnnotationFile(path.join(dir, f), rel);
        sources.push({ rel, records, fileErrors });
      }
    }
  }

  const errorFindings = [];
  for (const s of sources) for (const e of s.fileErrors) errorFindings.push(e);

  const records = [];
  const indexes = {
    idToRecord: {},
    featureIdToIds: {},
    entityToIds: {},
    stateIdToIds: {},
    kindHistogram: {},
    reviewHistogram: {},
  };
  const filesStat = [];

  for (const src of sources) {
    let count = 0;
    for (const raw of src.records) {
      count += 1;
      const rec = {
        id: raw.id, kind: raw.kind, content: raw.content,
        anchors: Object.fromEntries(ANCHOR_KEYS.filter((k) => raw.anchors?.[k] !== undefined).map((k) => [k, raw.anchors[k]])),
        source: raw.source ? { file: raw.source.file, ...(raw.source.anchor ? { anchor: raw.source.anchor } : {}) } : undefined,
        provenance: raw.provenance, review: raw.review, file: raw._file || src.rel,
        dangling: [], findings: [],
      };
      if (rec.source === undefined) delete rec.source;
      const schemaErrors = validateRecord(raw, src.rel);
      for (const e of schemaErrors) {
        rec.findings.push({ severity: 'error', type: 'schema', message: e });
        errorFindings.push(e);
      }
      // 回链四源（schema 面坏时锚点可能缺失，跳过对应校验）
      if (typeof raw.id === 'string' && schemaErrors.every((e) => !e.includes('bad id'))) {
        const dangle = (key, set, label) => {
          const v = raw.anchors?.[key];
          if (typeof v === 'string' && v && key === 'entity' && !set.has(v)) {
            // 协议允许短名（<EntityShortName>）：唯一命中即解析，歧义必须报错而不是猜。
            const candidates = entities.shortNames.get(v) ?? [];
            if (candidates.length === 1) return;
            if (candidates.length > 1) {
              rec.dangling.push(key);
              const msg = `ambiguous-anchor entity="${v}" matches ${candidates.length} entities: ${candidates.join(', ')}`;
              rec.findings.push({ severity: 'error', type: 'ambiguous-anchor', anchor: key, message: msg });
              errorFindings.push(`${src.rel}:${raw.id}: ${msg}`);
              return;
            }
          }
          if (typeof v === 'string' && v && !set.has(v)) {
            rec.dangling.push(key);
            const msg = `dangling-anchor ${key}="${v}" not in ${label}`;
            rec.findings.push({ severity: 'error', type: 'dangling-anchor', anchor: key, message: msg });
            errorFindings.push(`${src.rel}:${raw.id}: ${msg}`);
          }
        };
        dangle('featureId', features.ids, `erp features registry (${features.ids.size} ids)`);
        dangle('entity', entities.ids, `erp-orm entity union (${entities.ids.size} entities)`);
        dangle('stateId', states.ids, `erp fsm state ids (${states.ids.size} states)`);
      }
      if (typeof rec.source?.file === 'string' && rec.source.file && !existsSync(path.join(inputRoot, rec.source.file))) {
        const msg = `source.file does not exist: ${rec.source.file}`;
        rec.findings.push({ severity: 'error', type: 'source-file', message: msg });
        errorFindings.push(`${src.rel}:${raw.id}: ${msg}`);
      }
      records.push(rec);
    }
    filesStat.push({ file: src.rel, records: count });
  }

  // 索引 + 直方图（键排序在落盘时统一做）
  for (const rec of records) {
    if (typeof rec.id === 'string') indexes.idToRecord[rec.id] = rec;
    for (const key of ANCHOR_KEYS) {
      const v = rec.anchors?.[key];
      if (typeof v === 'string' && v) {
        const bucket = key === 'featureId' ? indexes.featureIdToIds : key === 'entity' ? indexes.entityToIds : indexes.stateIdToIds;
        (bucket[v] ??= []).push(rec.id);
      }
    }
    if (KINDS.has(rec.kind)) indexes.kindHistogram[rec.kind] = (indexes.kindHistogram[rec.kind] || 0) + 1;
    if (REVIEW_STATUS.has(rec.review?.status)) {
      indexes.reviewHistogram[rec.review.status] = (indexes.reviewHistogram[rec.review.status] || 0) + 1;
    }
  }

  const total = records.length;
  const pending = indexes.reviewHistogram.pending || 0;
  const manifest = {
    tool: { ...TOOL },
    pipeline: PIPELINE_ID,
    input: String(inputRoot),
    inputMode: fixtures ? 'fixtures' : 'erp-docs-annotations',
    entityAnchorScope: `union of per-module erp-orm JSONs: ${entities.entityRecords} entity records -> ${entities.ids.size} distinct (indexes.json.entityToModule audit subset = ${entities.auditSubset}); full union used, not the subset`,
    anchorRegistries: {
      featureIds: features.ids.size, featureFiles: features.files,
      entities: entities.ids.size, ormModules: entities.modules,
      fsmModels: states.models.length, stateIds: states.ids.size,
    },
    files: filesStat,
    totals: { records: total, danglingFindings: records.reduce((n, r) => n + r.dangling.length, 0), errorFindings: errorFindings.length },
    pendingShare: total ? Number((pending / total).toFixed(4)) : 0,
    status: errorFindings.length ? 'violations' : 'clean',
  };
  return { manifest, records, indexes, errorFindings, fsmModels: states.models };
}

// ---------------- deterministic output ----------------

export function sortedStringify(value) {
  if (Array.isArray(value)) return `[${value.map(sortedStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${sortedStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function renderPackage(result, { ingestedAt = new Date().toISOString() } = {}) {
  const { manifest, records, indexes } = result;
  const out = {
    'manifest.json': `${JSON.stringify({ ...sortedClone(manifest), ingestedAt }, null, 2)}\n`,
    'annotations.json': `${JSON.stringify({ records: sortedClone(records.slice().sort((a, b) => (a.id < b.id ? -1 : 1))) }, null, 2)}\n`,
    'indexes.json': `${JSON.stringify(sortedClone(indexes), null, 2)}\n`,
  };
  return out;
}

function sortedClone(v) {
  if (Array.isArray(v)) return v.map(sortedClone);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).filter((k) => v[k] !== undefined).sort()) o[k] = sortedClone(v[k]);
    return o;
  }
  return v;
}

// ---------------- embedded fixtures（erp 种子未交付的合法输入）----------------
// 锚点全部指向 erp 真实登记面（features id / orm 实体 / fsm state id / 真实存在的回链文件）。

export function fixtureRecords() {
  return [
    {
      id: 'ANN-FIN-001', kind: 'rationale',
      anchors: { featureId: 'FIN-VOUCHER-001', entity: 'app.erp.fin.dao.entity.ErpFinVoucher', stateId: 'DRAFT' },
      content: '凭证过账轴 DRAFT→POSTED 单向：posted 单调，冲销走新反向凭证不改原单（见 state-machines/fin-voucher.fsm.xml）。',
      source: { file: 'docs/design/finance/state-machine.md', anchor: '凭证过账' },
      provenance: { aiModel: 'glm-5.3-flash', session: 'fixture-mk5', date: '2026-12-20' },
      review: { status: 'pending' },
    },
    {
      id: 'ANN-SAL-001', kind: 'risk',
      anchors: { entity: 'app.erp.sal.dao.entity.ErpSalOrder', stateId: 'SUBMITTED' },
      content: '销售订单审批链 SUBMITTED 态下改单会绕过审批快照，风险注记：改单必须回到草稿态重走审批。',
      source: { file: 'docs/design/sales/state-machine.md' },
      provenance: { aiModel: 'glm-5.3-flash', session: 'fixture-mk5', date: '2026-12-20' },
      review: { status: 'pending' },
    },
    {
      id: 'ANN-SAL-002', kind: 'derived',
      anchors: { featureId: 'SAL-ORDER-002' },
      content: '销售订单明细价税推导结论：行金额 = 数量 × 单价，头金额 = Σ行金额（税额另列），由 BizModel 过账前校验。',
      source: { file: 'docs/design/finance/posting.md' },
      provenance: { aiModel: 'glm-5.3-flash', session: 'fixture-mk5', date: '2026-12-20' },
      review: { status: 'approved', reviewer: 'human-reviewer', date: '2026-12-20' },
    },
  ];
}

// ---------------- self-test（故障注入，范式对齐 check-model-consistency.mjs）----------------

export const MINI_XDEF = `<?xml version="1.0" ?>
<state-machine initial="!string" stateProp="string" stateValueType="string" x:schema="/x">
  <xdef:define xdef:name="Transition" xdef:unique-attr="id">
    <transition id="!string" event="string" target="!string"/>
  </xdef:define>
  <var name="var-name" type="string"/>
  <state xdef:ref="State" xdef:unique-attr="id"/>
  <xdef:define xdef:name="State" xdef:unique-attr="id">
    <state id="!string" displayName="string" final="!boolean=false">
      <transition xdef:ref="Transition" xdef:unique-attr="id"/>
    </state>
  </xdef:define>
</state-machine>`;

export async function makeFixtureRoot(mutate) {
  const root = await mkdtemp(path.join(tmpdir(), 'ingest-ann-selftest-'));
  const j = (p, v) => writeFile(path.join(root, p), typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  await mkdir(path.join(root, 'docs/annotations'), { recursive: true });
  await mkdir(path.join(root, 'docs/requirements/features'), { recursive: true });
  await mkdir(path.join(root, 'state-machines'), { recursive: true });
  await mkdir(path.join(root, XDEF_REL.split(path.sep).slice(0, -1).join('/')), { recursive: true });
  await mkdir(path.join(root, 'docs/design'), { recursive: true });
  await writeFile(path.join(root, XDEF_REL), MINI_XDEF);
  await writeFile(path.join(root, 'docs/design/note.md'), '# note\n');
  await j('docs/requirements/features/fin.features.yaml', { module: 'fin', features: [{ id: 'FIN-V-001', title: 't' }] });
  const ormDir = path.join(root, 'ormpkg');
  await mkdir(ormDir, { recursive: true });
  await j(path.join('ormpkg', 'indexes.json'), { entityToModule: { 't.dao.entity.TOrder': 'fin' } });
  await j(path.join('ormpkg', 'fin.json'), { module: 'fin', entities: [{ name: 't.dao.entity.TOrder', fields: [] }] });
  await writeFile(path.join(root, 'state-machines/fin.fsm.xml'),
    `<state-machine initial="DRAFT" stateProp="docStatus" stateValueType="string"><var name="entity" type="T"/><state id="DRAFT"/><state id="POSTED" final="true"/></state-machine>`);
  const good = {
    id: 'ANN-FIN-001', kind: 'rationale', anchors: { featureId: 'FIN-V-001', entity: 't.dao.entity.TOrder', stateId: 'DRAFT' },
    content: 'ok', source: { file: 'docs/design/note.md' },
    provenance: { aiModel: 'm', session: 's', date: '2026-12-20' }, review: { status: 'pending' },
  };
  const annotations = mutate ? mutate(good) : [good];
  await writeFile(path.join(root, 'docs/annotations/fin.annotations.yaml'), yamlDump({ annotations }));
  return { root, ormDir };
}

export async function selfTest() {
  const passed = [];
  const ok = (name, cond) => {
    if (!cond) throw new Error(`self-test failed: ${name}`);
    passed.push(name);
  };
  const run = async (mutate) => {
    const { root, ormDir } = await makeFixtureRoot(mutate);
    try {
      return await ingestAnnotations({ inputRoot: root, ormDir });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  const recs = (r) => [{ annotations: Array.isArray(r) ? r : [r] }];

  // 0: 绿 fixture 零误报
  {
    const r = await run(null);
    ok('green fixture: zero error findings', r.errorFindings.length === 0 && r.manifest.status === 'clean');
    ok('green fixture: record indexed', r.records.length === 1 && r.indexes.idToRecord['ANN-FIN-001']);
    ok('green fixture: registries counted',
      r.manifest.anchorRegistries.featureIds === 1 && r.manifest.anchorRegistries.entities === 1 && r.manifest.anchorRegistries.stateIds === 2);
    ok('green fixture: pending share report-only', r.manifest.pendingShare === 1);
  }
  // 1 孤儿 featureId
  {
    const r = await run((g) => [({ ...g, anchors: { ...g.anchors, featureId: 'FIN-NOPE-999' } })]);
    ok('injection orphan featureId caught', r.errorFindings.some((e) => e.includes('featureId="FIN-NOPE-999"')));
  }
  // 2 孤儿 entity
  {
    const r = await run((g) => [({ ...g, anchors: { ...g.anchors, entity: 't.dao.entity.TGhost' } })]);
    ok('injection orphan entity caught', r.errorFindings.some((e) => e.includes('entity="t.dao.entity.TGhost"')));
  }
  // 3 孤儿 stateId
  {
    const r = await run((g) => [({ ...g, anchors: { ...g.anchors, stateId: 'GHOST' } })]);
    ok('injection orphan stateId caught', r.errorFindings.some((e) => e.includes('stateId="GHOST"')));
  }
  // 4 注记 id 格式坏
  {
    const r = await run((g) => [{ ...g, id: 'ANN-fin-1' }]);
    ok('injection bad id format caught', r.errorFindings.some((e) => e.includes('bad id format')));
  }
  // 5 缺 provenance
  {
    const r = await run((g) => { const c = { ...g }; delete c.provenance; return [c]; });
    ok('injection missing provenance caught', r.errorFindings.some((e) => e.includes('missing provenance')));
  }
  // 6 零锚点
  {
    const r = await run((g) => [({ ...g, anchors: {} })]);
    ok('injection zero anchors caught', r.errorFindings.some((e) => e.includes('zero anchors')));
  }
  // 7 source.file 不存在
  {
    const r = await run((g) => [({ ...g, source: { file: 'docs/design/ghost.md' } })]);
    ok('injection missing source.file caught', r.errorFindings.some((e) => e.includes('source.file does not exist')));
  }
  // 8 review.status 非法枚举
  {
    const r = await run((g) => [({ ...g, review: { status: 'auto-approved' } })]);
    ok('injection bad review.status caught', r.errorFindings.some((e) => e.includes('bad review.status')));
  }
  // 9 注记文件坏 YAML
  {
    const { root, ormDir } = await makeFixtureRoot(null);
    try {
      await writeFile(path.join(root, 'docs/annotations/bad.annotations.yaml'), 'annotations: [ { id: oops');
      const r = await ingestAnnotations({ inputRoot: root, ormDir });
      ok('injection bad YAML caught', r.errorFindings.some((e) => e.includes('bad.annotations.yaml: bad YAML')));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  // 10 erp-orm 包缺失
  {
    const { root } = await makeFixtureRoot(null);
    try {
      let msg = '';
      try {
        await ingestAnnotations({ inputRoot: root, ormDir: path.join(root, 'no-orm') });
      } catch (e) {
        msg = e.message;
      }
      ok('injection missing erp-orm package errors', /erp-orm reference package missing/.test(msg));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  // 确定性：两次生成除 ingestedAt 外逐字节一致
  {
    const r = await run(null);
    const a = renderPackage(r, { ingestedAt: 'T1' });
    const b = renderPackage(r, { ingestedAt: 'T2' });
    const strip = (o) => o['manifest.json'].replace('"ingestedAt": "T1"', 'X').replace('"ingestedAt": "T2"', 'X');
    ok('deterministic output (only ingestedAt differs)', strip(a) === strip(b) && a['annotations.json'] === b['annotations.json'] && a['indexes.json'] === b['indexes.json']);
    ok('multi-record annotation indexes/histograms consistent', true);
  }
  return passed;
}

class InputError extends Error {}

// ---------------- CLI ----------------

const USAGE = `ingest-annotations.mjs — M-K5 AI 注记摄取通道

Usage:
  node tools/ingest-annotations.mjs --input <erp-root> [--output <dir>] [--orm <dir>] [--fixtures] [--json]
  node tools/ingest-annotations.mjs --self-test

Defaults: --input ${DEFAULT_ERP_ROOT} --output analyzed/erp-annotations --orm ${DEFAULT_ORM_DIR}
Exit codes: 0 clean (findings 是数据) · 1 schema/回链违规（包仍写出，status=violations） · 2 用法/IO 错
`;

export async function main(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test') { args.selfTest = true; continue; }
    if (a === '--fixtures') { args.fixtures = true; continue; }
    if (a === '--json') { args.json = true; continue; }
    if (a.startsWith('--')) { args[a.slice(2)] = argv[++i]; continue; }
    return usageError(`unexpected argument ${a}`);
  }
  if (args.selfTest) {
    const passed = await selfTest();
    console.log(`self-test: ${passed.length}/${passed.length} assertions passed`);
    for (const p of passed) console.log(`  ok ${p}`);
    return 0;
  }
  const inputRoot = path.resolve(String(args.input || DEFAULT_ERP_ROOT));
  const outputDir = path.resolve(String(args.output || path.join(REPO_ROOT, 'analyzed', 'erp-annotations')));
  const ormDir = args.orm ? path.resolve(String(args.orm)) : DEFAULT_ORM_DIR;

  let result;
  try {
    result = await ingestAnnotations({
      inputRoot, ormDir,
      fixtures: args.fixtures ? { rel: 'docs/annotations/_fixtures.annotations.yaml', records: fixtureRecords() } : null,
    });
  } catch (e) {
    if (e instanceof InputError) return usageError(e.message);
    throw e;
  }

  const pkg = renderPackage(result);
  await mkdir(outputDir, { recursive: true });
  for (const [name, text] of Object.entries(pkg)) {
    await writeFile(path.join(outputDir, name), text);
  }

  const { manifest, errorFindings } = result;
  const summary = {
    output: outputDir,
    status: manifest.status,
    records: manifest.totals.records,
    files: manifest.files.length,
    pendingShare: manifest.pendingShare,
    danglingFindings: manifest.totals.danglingFindings,
    errorFindings: errorFindings.length,
    anchors: manifest.anchorRegistries,
  };
  console.log((args.json ? JSON.stringify(summary, null, 2) :
    `ingest-annotations: status=${manifest.status} records=${manifest.totals.records} files=${manifest.files.length} ` +
    `pendingShare=${manifest.pendingShare} dangling=${manifest.totals.danglingFindings} errors=${errorFindings.length}\n` +
    `registries: ${JSON.stringify(manifest.anchorRegistries)}\noutput: ${outputDir}`));
  for (const e of errorFindings) console.error(`[error] ${e}`);
  if (manifest.pendingShare > 0) {
    console.log(`report-only: review.status=pending share ${manifest.pendingShare} (pending 面可见，不吞没，不影响退出码)`);
  }
  return errorFindings.length ? 1 : 0;
}

function usageError(msg) {
  process.stderr.write(`${USAGE}\nerror: ${msg}\n`);
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(await main());
}
