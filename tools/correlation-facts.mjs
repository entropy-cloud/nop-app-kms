// correlation-facts.mjs — 跨产物关联事实：把 model / orm / runtime / annotations /
// check-report / gap-registry 六个独立产物 join 成 knowledge-report-v1 的 facts[]。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.2（measured：永远计算、永远输出、
// 永不阻塞；缺失是 state:absent 的数据）与 §4（信封、条目契约、身份/排序）。
// 计划：docs/plans/knowledge-surface/2026-12-21-1655-wi7-correlation-facts-plan.md
//
// 设计约束：
//   - JOINS 是唯一的 join 登记表（执行顺序、所需输入、主 kind、说明）；实现按 id 查表，
//     模块装载时校验两张表一一对应。
//   - 每个 join 只消费它声明的输入；任一输入缺失 → 一条 join-skipped（state: absent），
//     subject 是 join id，消费者能区分「join 未跑」与「join 跑了但零关联」。
//   - 每条 fact 经 makeFact（内容身份、集合型 derivedFrom、value:null ⇔ state:absent），
//     报告经 buildKnowledgeReport 派生 summary。
//   - facts 永不阻塞：本模块不接门禁，CLI 成功即 exit 0。

import { readFile } from 'node:fs/promises';
import { buildKnowledgeReport, compareUtf8, makeFact } from './knowledge-report.mjs';

/** 坏输入（不可读 / 非法 JSON / 形状不符）的统一错误类型：CLI 映射为 exit 2。 */
export class CorrelationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CorrelationError';
  }
}

function joinEntry(id, inputs, kind, describe) {
  return Object.freeze({ id, inputs: Object.freeze(inputs), kind, describe });
}

/**
 * join 登记表（唯一登记处）。每项 `{id, inputs, kind, describe}`：
 * - id：join 身份，也是 join-skipped fact 的 subject；
 * - inputs：逻辑输入名（loadArtifacts 的键），缺任一即跳过并登记；
 * - kind：该 join 的主 fact kind；
 * - describe：一句话语义。
 */
export const JOINS = Object.freeze([
  joinEntry(
    'runtime-model',
    ['runtime', 'model'],
    'runtime-model-summary',
    'runtime 页面 ↔ model 实体：匹配 / 未匹配 / 模块不一致 + runtime.model.unmappedGroups',
  ),
  joinEntry(
    'runtime-orm',
    ['runtime', 'orm'],
    'runtime-orm-summary',
    'runtime 页面 ↔ orm 实体：ORM 表覆盖与未匹配实体',
  ),
  joinEntry(
    'unprovable-impact',
    ['checkReport'],
    'unprovable-impact',
    'check-report 的 NA / VACUOUS 原因影响面：按 reason 聚合模型数与示例',
  ),
  joinEntry(
    'field-surface',
    ['model', 'orm'],
    'field-surface',
    'model 字段展示面 ↔ orm 列：缺失列、歧义与零匹配简单名',
  ),
  joinEntry(
    'gap-backlinks',
    ['gapRegistry', 'orm'],
    'gap-backlink',
    'gap-registry 回链 ↔ orm 字段 / 字典：逐 gap 计数',
  ),
  joinEntry(
    'module-coupling',
    ['orm'],
    'module-coupling-summary',
    'orm 模块耦合：strict（两端单模块）/ ambiguous（至少一端多模块）边数、多模块实体与 strict 跨模块对',
  ),
  joinEntry(
    'annotations-corpus',
    ['annotations'],
    'annotations-corpus',
    'annotations 语料：空语料显式 absent，非空按 kind 计数',
  ),
]);

/** 全部 join 的 id（JOINS 的投影，顺序即执行顺序）。 */
export const JOINT_IDS = Object.freeze(JOINS.map((join) => join.id));

const JOIN_BY_ID = new Map(JOINS.map((join) => [join.id, join]));

// ---------------- 通用小工具 ----------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 对象键按 UTF-8 字节序重建（直方图的确定性形态）。 */
function sortedObject(entries) {
  const out = {};
  for (const key of Object.keys(entries).sort(compareUtf8)) out[key] = entries[key];
  return out;
}

/** §4.3 fact 排序：(subject, kind, id)，字符串一律 UTF-8 字节序。 */
function sortFacts(facts) {
  return facts.sort((a, b) => compareUtf8(a.subject, b.subject)
    || compareUtf8(a.kind, b.kind)
    || compareUtf8(a.id, b.id));
}

/**
 * 构造某个 join 的 fact：provenance 固定 `correlation-facts:<join>`，
 * derivedFrom 固定为该 join 声明的全部逻辑输入（集合型去重升序由 makeFact 完成），
 * state 缺省 present。fields 可覆盖 state（如空语料的 absent）与 value。
 */
function joinFact(joinId, fields) {
  const join = JOIN_BY_ID.get(joinId);
  return makeFact({
    provenance: `correlation-facts:${joinId}`,
    derivedFrom: join.inputs.map((name) => `artifact:${name}`),
    state: 'present',
    ...fields,
  });
}

// ---------------- 规范化与简单名索引 ----------------

/**
 * 实体名规范化：`module:FQ` → `FQ`（首个 ':' 前是模块名）；已是 FQ 的原样返回。
 * orm 的 entityToModule / fieldNames 值是 `module:FQ`，model 的是 FQ。
 */
export function normalizeEntity(name) {
  if (typeof name !== 'string' || !name) throw new CorrelationError('normalizeEntity: 需要非空字符串');
  const separator = name.indexOf(':');
  return separator < 0 ? name : name.slice(separator + 1);
}

/**
 * 简单名索引：FQ 末段 → FQ 数组（每桶 UTF-8 升序）。
 * 查询方用 `index.get(name) ?? []`（零匹配即空数组）；多匹配由调用方登记歧义，不猜。
 */
export function simpleNameIndex(entityToModule) {
  if (!isPlainObject(entityToModule)) {
    throw new CorrelationError('simpleNameIndex: entityToModule 必须是对象');
  }
  const index = new Map();
  for (const fq of Object.keys(entityToModule)) {
    const simpleName = fq.slice(fq.lastIndexOf('.') + 1);
    const bucket = index.get(simpleName);
    if (bucket) bucket.push(fq);
    else index.set(simpleName, [fq]);
  }
  for (const bucket of index.values()) bucket.sort(compareUtf8);
  return index;
}

// ---------------- 产物加载与形状校验 ----------------

function assertArtifactObject(artifact, name) {
  if (!isPlainObject(artifact)) throw new Error(`${name} 必须是 JSON 对象`);
}

function assertObjectField(obj, key, where) {
  if (!isPlainObject(obj[key])) throw new Error(`${where}.${key} 必须是对象`);
}

function assertArrayField(obj, key, where) {
  if (!Array.isArray(obj[key])) throw new Error(`${where}.${key} 必须是数组`);
}

function assertStringMap(map, where) {
  for (const [key, value] of Object.entries(map)) {
    if (typeof value !== 'string') throw new Error(`${where}["${key}"] 必须是字符串`);
  }
}

function assertStringArrayMap(map, where) {
  for (const [key, value] of Object.entries(map)) {
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      throw new Error(`${where}["${key}"] 必须是字符串数组`);
    }
  }
}

function validateModel(artifact) {
  assertArtifactObject(artifact, 'model');
  assertObjectField(artifact, 'entityToModule', 'model');
  assertStringMap(artifact.entityToModule, 'model.entityToModule');
  assertObjectField(artifact, 'metaFieldNames', 'model');
  assertStringArrayMap(artifact.metaFieldNames, 'model.metaFieldNames');
  assertObjectField(artifact, 'viewFieldNames', 'model');
  assertStringArrayMap(artifact.viewFieldNames, 'model.viewFieldNames');
}

function validateOrm(artifact) {
  assertArtifactObject(artifact, 'orm');
  assertObjectField(artifact, 'entityToModule', 'orm');
  assertStringMap(artifact.entityToModule, 'orm.entityToModule');
  assertObjectField(artifact, 'fieldNames', 'orm');
  assertStringArrayMap(artifact.fieldNames, 'orm.fieldNames');
  assertObjectField(artifact, 'dictToFields', 'orm');
}

function validateRuntime(artifact) {
  assertArtifactObject(artifact, 'runtime');
  assertArrayField(artifact, 'pages', 'runtime');
  artifact.pages.forEach((page, i) => {
    if (!isPlainObject(page)) throw new Error(`runtime.pages[${i}] 必须是对象`);
  });
  assertObjectField(artifact, 'model', 'runtime');
  assertObjectField(artifact.model, 'unmappedGroups', 'runtime.model');
  for (const [name, pages] of Object.entries(artifact.model.unmappedGroups)) {
    if (typeof pages !== 'number' || !Number.isFinite(pages)) {
      throw new Error(`runtime.model.unmappedGroups["${name}"] 必须是有限数字`);
    }
  }
}

function validateAnnotations(artifact) {
  assertArtifactObject(artifact, 'annotations');
  assertArrayField(artifact, 'records', 'annotations');
}

function validateCheckReport(artifact) {
  assertArtifactObject(artifact, 'check-report');
  assertArrayField(artifact, 'models', 'check-report');
  artifact.models.forEach((model, i) => {
    if (!isPlainObject(model)) throw new Error(`check-report.models[${i}] 必须是对象`);
    if (typeof model.file !== 'string' || !model.file) {
      throw new Error(`check-report.models[${i}].file 必须是非空字符串`);
    }
    if (!Array.isArray(model.checks)) {
      throw new Error(`check-report.models[${i}].checks 必须是数组`);
    }
    model.checks.forEach((check, j) => {
      if (!isPlainObject(check)) throw new Error(`check-report.models[${i}].checks[${j}] 必须是对象`);
      if (typeof check.status !== 'string') {
        throw new Error(`check-report.models[${i}].checks[${j}].status 必须是字符串`);
      }
      if (typeof check.detail !== 'string') {
        throw new Error(`check-report.models[${i}].checks[${j}].detail 必须是字符串`);
      }
    });
  });
}

function validateGapRegistry(artifact) {
  assertArtifactObject(artifact, 'gap-registry');
  assertArrayField(artifact, 'gaps', 'gap-registry');
  artifact.gaps.forEach((gap, i) => {
    if (!isPlainObject(gap)) throw new Error(`gap-registry.gaps[${i}] 必须是对象`);
    if (typeof gap.id !== 'string' || !gap.id) {
      throw new Error(`gap-registry.gaps[${i}].id 必须是非空字符串`);
    }
    if (typeof gap.dimension !== 'string' || !gap.dimension) {
      throw new Error(`gap-registry.gaps[${i}].dimension 必须是非空字符串`);
    }
    if (typeof gap.knownAxis !== 'boolean') {
      throw new Error(`gap-registry.gaps[${i}].knownAxis 必须是布尔值`);
    }
    if (gap.status !== undefined && typeof gap.status !== 'string') {
      throw new Error(`gap-registry.gaps[${i}].status 必须是字符串`);
    }
    if (!Array.isArray(gap.ormBacklinks)) {
      throw new Error(`gap-registry.gaps[${i}].ormBacklinks 必须是数组`);
    }
    gap.ormBacklinks.forEach((backlink, j) => {
      if (!isPlainObject(backlink)) {
        throw new Error(`gap-registry.gaps[${i}].ormBacklinks[${j}] 必须是对象`);
      }
      for (const key of ['entity', 'field', 'dict']) {
        if (backlink[key] !== undefined && (typeof backlink[key] !== 'string' || !backlink[key])) {
          throw new Error(`gap-registry.gaps[${i}].ormBacklinks[${j}].${key} 必须是非空字符串`);
        }
      }
    });
  });
}

const ARTIFACT_VALIDATORS = Object.freeze({
  model: validateModel,
  orm: validateOrm,
  runtime: validateRuntime,
  annotations: validateAnnotations,
  checkReport: validateCheckReport,
  gapRegistry: validateGapRegistry,
});

/**
 * 读取并校验任意输入子集：`{<逻辑名>: <路径>}` → `{<逻辑名>: <JSON 对象>}`。
 * 形状校验在这里逐层覆盖 join 会解引用的键（合法 JSON 但缺键也是坏输入）；
 * 不可读 / 非法 JSON / 形状不符统一抛 CorrelationError。
 */
export async function loadArtifacts(paths = {}) {
  if (!isPlainObject(paths)) throw new CorrelationError('loadArtifacts: paths 必须是对象');
  const artifacts = {};
  for (const name of Object.keys(paths)) {
    const validator = ARTIFACT_VALIDATORS[name];
    if (!validator) {
      throw new CorrelationError(`未知输入 "${name}"（允许: ${Object.keys(ARTIFACT_VALIDATORS).join(', ')}）`);
    }
    const file = paths[name];
    if (typeof file !== 'string' || !file) throw new CorrelationError(`${name}: 路径必须是非空字符串`);
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch (e) {
      throw new CorrelationError(`${name}: 不可读 ${file}（${e.code ?? e.message}）`);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new CorrelationError(`${name}: JSON 非法 ${file}: ${e.message}`);
    }
    try {
      validator(parsed);
    } catch (e) {
      throw new CorrelationError(`${name}: 形状非法 ${file}: ${e.message}`);
    }
    artifacts[name] = parsed;
  }
  return artifacts;
}

// ---------------- 六个 join 的实现 ----------------

/** runtime-model：页面 ↔ model 实体；moduleMismatch 只量已匹配 model 的页面。 */
function joinRuntimeModel({ runtime, model }) {
  const pages = runtime.pages;
  const entityToModule = model.entityToModule;
  const unmatchedPages = new Map();
  let withEntity = 0;
  let matchedModel = 0;
  let moduleMismatch = 0;
  for (const page of pages) {
    if (!page.entity) continue;
    withEntity++;
    if (Object.hasOwn(entityToModule, page.entity)) {
      matchedModel++;
      // 只对已匹配 model 的页面比较模块，避免与 unmatchedModel 重叠计数。
      if (page.entityModule !== entityToModule[page.entity]) moduleMismatch++;
    } else {
      unmatchedPages.set(page.entity, (unmatchedPages.get(page.entity) ?? 0) + 1);
    }
  }
  const facts = [joinFact('runtime-model', {
    kind: 'runtime-model-summary',
    subject: 'runtime',
    value: {
      pages: pages.length,
      withEntity,
      matchedModel,
      unmatchedModel: withEntity - matchedModel,
      moduleMismatch,
    },
  })];
  for (const [entity, count] of unmatchedPages) {
    facts.push(joinFact('runtime-model', {
      kind: 'runtime-entity-unmatched',
      subject: entity,
      value: { pages: count },
    }));
  }
  for (const [name, count] of Object.entries(runtime.model.unmappedGroups)) {
    facts.push(joinFact('runtime-model', {
      kind: 'runtime-unmapped-group',
      subject: name,
      value: { pages: count },
    }));
  }
  return facts;
}

/** runtime-orm：页面 ↔ orm 实体；reported* 来自 runtime.orm 的既有摘要（不重算）。 */
function joinRuntimeOrm({ runtime, orm }) {
  const pages = runtime.pages;
  const unmatchedPages = new Map();
  let withOrmTable = 0;
  let matchedOrm = 0;
  for (const page of pages) {
    if (page.ormTable) withOrmTable++;
    if (!page.entity) continue;
    if (Object.hasOwn(orm.entityToModule, page.entity)) matchedOrm++;
    else unmatchedPages.set(page.entity, (unmatchedPages.get(page.entity) ?? 0) + 1);
  }
  const reported = isPlainObject(runtime.orm) ? runtime.orm : {};
  const facts = [joinFact('runtime-orm', {
    kind: 'runtime-orm-summary',
    subject: 'runtime',
    value: {
      pages: pages.length,
      withOrmTable,
      matchedOrm,
      unmatchedOrm: [...unmatchedPages.values()].reduce((sum, count) => sum + count, 0),
      reportedMappedPages: reported.mappedPages ?? null,
      reportedUnmappedPages: reported.unmappedPages ?? null,
    },
  })];
  for (const [entity, count] of unmatchedPages) {
    facts.push(joinFact('runtime-orm', {
      kind: 'runtime-entity-unmatched-orm',
      subject: entity,
      value: { pages: count },
    }));
  }
  return facts;
}

/**
 * unprovable-impact：check-report 的 NA / VACUOUS 条目。
 * erp JSON 投影把 §8 的 reason 折叠进 detail：reasonText = detail，不另造；
 * detail 为空是投影损失，显式聚合为 unprovable-reason-unrecorded，不补造理由。
 */
function joinUnprovableImpact({ checkReport }) {
  const byReason = new Map();
  const unrecordedModels = new Set();
  const blockedModels = new Set();
  let unrecordedChecks = 0;
  for (const model of checkReport.models) {
    for (const check of model.checks) {
      if (check.status !== 'NOT-APPLICABLE' && check.status !== 'VACUOUS-BY-CONSTRUCTION') continue;
      blockedModels.add(model.file);
      const reasonText = check.detail;
      if (!reasonText) {
        unrecordedChecks++;
        unrecordedModels.add(model.file);
        continue;
      }
      let aggregate = byReason.get(reasonText);
      if (!aggregate) {
        aggregate = { models: new Set(), checks: 0, example: model.file };
        byReason.set(reasonText, aggregate);
      }
      aggregate.models.add(model.file);
      aggregate.checks++;
    }
  }
  const facts = [];
  for (const [reasonText, aggregate] of byReason) {
    facts.push(joinFact('unprovable-impact', {
      kind: 'unprovable-impact',
      subject: reasonText,
      value: { models: aggregate.models.size, checks: aggregate.checks, example: aggregate.example },
    }));
  }
  // 零也输出（§2.2：永远计算、永远输出）：unrecordedChecks 在两条 fact 中同口径。
  facts.push(joinFact('unprovable-impact', {
    kind: 'unprovable-reason-unrecorded',
    subject: 'check-report',
    value: { checks: unrecordedChecks, models: unrecordedModels.size },
  }));
  facts.push(joinFact('unprovable-impact', {
    kind: 'unprovable-reason-count',
    subject: 'check-report',
    value: { reasons: byReason.size, unrecordedChecks, modelsBlocked: blockedModels.size },
  }));
  return facts;
}

/**
 * field-surface：model 展示面 ↔ orm 列。
 * displayed = metaFieldNames（FQ）∪ 可解析的 viewFieldNames（简单名经 simpleNameIndex）。
 * 歧义（多匹配）与未解析（零匹配）不归属到任何实体，各自显式登记，不猜。
 * withOrmColumn 先 normalizeEntity（`module:FQ` → FQ）再去重；missing 是显式集合差。
 */
function joinFieldSurface({ model, orm }) {
  const nameIndex = simpleNameIndex(model.entityToModule);
  const fields = [...new Set([
    ...Object.keys(model.metaFieldNames),
    ...Object.keys(model.viewFieldNames),
  ])].sort(compareUtf8);
  const perEntity = new Map();
  const ambiguous = new Map();
  const unresolved = new Map();
  for (const field of fields) {
    const displayed = new Set(model.metaFieldNames[field] ?? []);
    for (const simpleName of model.viewFieldNames[field] ?? []) {
      const candidates = nameIndex.get(simpleName) ?? [];
      if (candidates.length === 0) {
        unresolved.set(`${field}\u0000${simpleName}`, { field, simpleName });
      } else if (candidates.length > 1) {
        ambiguous.set(`${field}\u0000${simpleName}`, { field, simpleName, candidates });
      } else {
        displayed.add(candidates[0]);
      }
    }
    const withOrmColumn = new Set((orm.fieldNames[field] ?? []).map(normalizeEntity));
    for (const entity of displayed) {
      let row = perEntity.get(entity);
      if (!row) {
        row = { displayed: new Set(), withOrmColumn: new Set(), missingOrmColumn: new Set() };
        perEntity.set(entity, row);
      }
      row.displayed.add(field);
      if (withOrmColumn.has(entity)) row.withOrmColumn.add(field);
      else row.missingOrmColumn.add(field);
    }
  }
  const facts = [];
  const entityRows = [...perEntity.entries()].sort((a, b) => compareUtf8(a[0], b[0]));
  for (const [entity, row] of entityRows) {
    facts.push(joinFact('field-surface', {
      kind: 'field-surface',
      subject: entity,
      value: {
        displayed: [...row.displayed].sort(compareUtf8),
        withOrmColumn: [...row.withOrmColumn].sort(compareUtf8),
        missingOrmColumn: [...row.missingOrmColumn].sort(compareUtf8),
      },
    }));
  }
  for (const { field, simpleName, candidates } of ambiguous.values()) {
    facts.push(joinFact('field-surface', {
      kind: 'field-surface-ambiguity',
      subject: `field:${field}`,
      value: { simpleName, candidates: [...candidates].sort(compareUtf8) },
    }));
  }
  for (const { field, simpleName } of unresolved.values()) {
    facts.push(joinFact('field-surface', {
      kind: 'field-surface-unresolved',
      subject: `field:${field}`,
      value: { simpleName },
    }));
  }
  facts.push(joinFact('field-surface', {
    kind: 'field-surface-summary',
    subject: 'field-surface',
    value: {
      entities: entityRows.length,
      entitiesWithMissing: entityRows.filter(([, row]) => row.missingOrmColumn.size > 0).length,
      missingTotal: entityRows.reduce((sum, [, row]) => sum + row.missingOrmColumn.size, 0),
      ambiguousNames: new Set([...ambiguous.values()].map((item) => item.simpleName)).size,
      unresolvedNames: new Set([...unresolved.values()].map((item) => item.simpleName)).size,
    },
  }));
  return facts;
}

/**
 * gap-backlinks：逐 gap 的可重算计数（口径写死）：
 * - backlinks：回链元素出现数；dictBacklinks：带 dict 的元素出现数；
 * - entities / fields：distinct 值个数；
 * - ormResolved / ormMissing：带 entity 的 distinct (entity, field) 对中，field 在 orm.fieldNames
 *   且规范化后包含该 entity 的 / 其余不可解析的（两者之和 = 该类对数）；
 * - dictResolved / dictMissing：distinct dict 名在 / 不在 orm.dictToFields 键集中。
 */
function joinGapBacklinks({ gapRegistry, orm }) {
  const dictKeys = new Set(Object.keys(orm.dictToFields));
  const facts = [];
  for (const gap of gapRegistry.gaps) {
    const backlinks = gap.ormBacklinks;
    const entities = new Set();
    const fields = new Set();
    const dicts = new Set();
    const entityFieldPairs = new Map();
    let dictBacklinks = 0;
    for (const backlink of backlinks) {
      if (backlink.entity) entities.add(backlink.entity);
      if (backlink.field) fields.add(backlink.field);
      if (backlink.dict) {
        dictBacklinks++;
        dicts.add(backlink.dict);
      }
      if (backlink.entity) {
        const key = `${backlink.entity}\u0000${backlink.field ?? ''}`;
        if (!entityFieldPairs.has(key)) {
          entityFieldPairs.set(key, { entity: backlink.entity, field: backlink.field });
        }
      }
    }
    let ormResolved = 0;
    let ormMissing = 0;
    for (const { entity, field } of entityFieldPairs.values()) {
      const candidates = typeof field === 'string' ? (orm.fieldNames[field] ?? []) : [];
      if (candidates.some((name) => normalizeEntity(name) === entity)) ormResolved++;
      else ormMissing++;
    }
    let dictResolved = 0;
    let dictMissing = 0;
    for (const dict of dicts) {
      if (dictKeys.has(dict)) dictResolved++;
      else dictMissing++;
    }
    facts.push(joinFact('gap-backlinks', {
      kind: 'gap-backlink',
      subject: gap.id,
      value: {
        dimension: gap.dimension,
        knownAxis: gap.knownAxis,
        status: gap.status ?? 'open',
        backlinks: backlinks.length,
        entities: entities.size,
        fields: fields.size,
        ormResolved,
        ormMissing,
        dictBacklinks,
        dictResolved,
        dictMissing,
      },
    }));
  }
  return facts;
}

/** annotations-corpus：空语料是 absent 数据（value:null + 固定 reason），非空按 kind 计数。 */
function joinAnnotationsCorpus({ annotations }) {
  const records = annotations.records;
  if (records.length === 0) {
    return [joinFact('annotations-corpus', {
      kind: 'annotations-corpus',
      subject: 'annotations',
      value: null,
      state: 'absent',
      reason: 'empty-records',
    })];
  }
  const kinds = {};
  for (const record of records) {
    const kind = record && typeof record.kind === 'string' && record.kind ? record.kind : 'unknown';
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  return [joinFact('annotations-corpus', {
    kind: 'annotations-corpus',
    subject: 'annotations',
    value: { records: records.length, kinds: sortedObject(kinds) },
  })];
}

/** 实现表：键必须是 JOINS 的 id（装载时校验一一对应，见文件末尾）。 */
/** 模块耦合：用 entityModules（真实归属集合）区分 strict 与 ambiguous 关系边。 */
function joinModuleCoupling({ orm }) {
  const entityModules = isPlainObject(orm.entityModules) ? orm.entityModules : null;
  const entityToModule = isPlainObject(orm.entityToModule) ? orm.entityToModule : {};
  const ownershipSource = entityModules ? 'entityModules' : 'entityToModule';
  const modulesOf = (entity) => {
    const set = entityModules?.[entity];
    if (Array.isArray(set) && set.length) return [...set].sort();
    return entityToModule[entity] ? [entityToModule[entity]] : [];
  };
  let edges = 0;
  let strict = 0;
  let ambiguous = 0;
  let strictCrossModule = 0;
  const strictPairs = {};
  const depended = {};
  for (const relation of orm.relations ?? []) {
    const from = modulesOf(relation.from);
    const to = modulesOf(relation.to);
    if (!from.length || !to.length) continue;
    edges++;
    if (from.length === 1 && to.length === 1) {
      strict++;
      if (from[0] !== to[0]) {
        strictCrossModule++;
        const pair = `${from[0]}->${to[0]}`;
        strictPairs[pair] = (strictPairs[pair] ?? 0) + 1;
        depended[to[0]] = (depended[to[0]] ?? 0) + 1;
      }
    } else {
      ambiguous++;
    }
  }
  const multiModuleEntities = Object.values(entityModules ?? {})
    .filter((mods) => Array.isArray(mods) && mods.length > 1).length;
  const topStrictPairs = Object.entries(strictPairs)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10)
    .map(([pair, count]) => ({ pair, count }));
  const topDepended = Object.entries(depended)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10)
    .map(([module, count]) => ({ module, count }));
  return [makeFact({
    kind: 'module-coupling-summary',
    subject: 'module-coupling',
    value: { edges, strict, ambiguous, strictCrossModule, multiModuleEntities, ownershipSource, topStrictPairs, topDepended },
    provenance: 'correlation-facts:module-coupling',
    derivedFrom: ['artifact:analyzed/erp-orm/indexes.json'],
    state: 'present',
  })];
}

const JOIN_RUNNERS = Object.freeze({
  'runtime-model': joinRuntimeModel,
  'runtime-orm': joinRuntimeOrm,
  'unprovable-impact': joinUnprovableImpact,
  'field-surface': joinFieldSurface,
  'gap-backlinks': joinGapBacklinks,
  'annotations-corpus': joinAnnotationsCorpus,
  'module-coupling': joinModuleCoupling,
});

// ---------------- 关联入口 ----------------

/**
 * 按 JOINS 顺序执行 join，返回经 makeFact 构造、按 §4.3 排序的 facts 数组。
 * 缺失输入的 join 只产出一条 join-skipped（state:absent、value:null、
 * reason:'input-not-provided'、subject:<join id>、derivedFrom:[]）。
 * join 内漏网的异常（如 TypeError）统一包装为 CorrelationError（防御，不替代 loadArtifacts 校验）。
 */
export function correlate(artifacts = {}) {
  if (!isPlainObject(artifacts)) throw new CorrelationError('correlate: artifacts 必须是对象');
  for (const name of Object.keys(artifacts)) {
    if (!ARTIFACT_VALIDATORS[name]) throw new CorrelationError(`correlate: 未知输入 "${name}"`);
  }
  const facts = [];
  for (const join of JOINS) {
    const missing = join.inputs.filter((name) => artifacts[name] === undefined);
    if (missing.length > 0) {
      facts.push(makeFact({
        kind: 'join-skipped',
        subject: join.id,
        value: null,
        state: 'absent',
        reason: 'input-not-provided',
        provenance: `correlation-facts:${join.id}`,
        derivedFrom: [],
      }));
      continue;
    }
    const runner = JOIN_RUNNERS[join.id];
    try {
      facts.push(...runner(artifacts));
    } catch (e) {
      if (e instanceof CorrelationError) throw e;
      throw new CorrelationError(`${join.id}: ${e?.message ?? e}`);
    }
  }
  return sortFacts(facts);
}

/**
 * 用共享信封内核装配只含 facts 的合法 v1 报告（checks/signals/judgments 为空数组）。
 * facts 按 §4.3 排序，summary 派生。
 */
export function factsReport(facts) {
  if (!Array.isArray(facts)) throw new CorrelationError('factsReport: facts 必须是数组');
  return buildKnowledgeReport({ domain: 'correlation-facts', checks: [], facts, signals: [], judgments: [] });
}

// 登记表是唯一分派处：实现表不得有未登记的 join，登记项也不得缺实现。
for (const join of JOINS) {
  if (typeof JOIN_RUNNERS[join.id] !== 'function') {
    throw new Error(`correlation-facts: join "${join.id}" 已登记但没有实现`);
  }
}
if (Object.keys(JOIN_RUNNERS).length !== JOINS.length) {
  throw new Error('correlation-facts: 实现表存在未登记的 join');
}
