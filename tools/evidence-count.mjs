// evidence-count.mjs — distinct-id counting for declaration indexes.
//
// 问题（实测两次）：`analyzed/erp-orm/indexes.json` 的 `fieldNames`/`entityToModule`
// 是逐声明条目：同一 FQ 实体被多个模块重声明时会重复出现。直接 `.length` 会
// 得出错误结论（曾据此错误声称 sales 是 524 边汇聚中心、42 个实体有 status 列而无
// xmeta 属性；按 distinct 重算后分别撤回）。
//
// 口径：
//   - 引用值形如 `module:FQ` 或 `FQ`；归一化为 FQ（去首个 `:` 前的模块前缀）。
//   - 计数一律按 distinct FQ；原始条目数另存 `entries`，两者之差即重复声明。
//   - 模块归属优先用 `entityModules`（FQ -> 升序模块数组，真实多模块集合）；
//     只有旧索引时退回 `entityToModule`（last-writer-wins，单值，必须在结果里标注）。

/**
 * `module:FQ` -> `FQ`；已是 FQ 原样返回。
 * @param {string} ref
 * @returns {string}
 */
export function normalizeEntityRef(ref) {
  if (typeof ref !== 'string' || !ref) throw new Error('normalizeEntityRef: 需要非空字符串');
  const i = ref.indexOf(':');
  return i === -1 ? ref : ref.slice(i + 1);
}

/**
 * 统计一组声明引用。
 * @param {string[]} values 形如 `module:FQ` 或 `FQ` 的声明条目（可重复）
 * @returns {{entries:number, distinct:number, duplicates:{entity:string, declarations:number}[]}}
 */
export function countDistinctRefs(values) {
  if (!Array.isArray(values)) throw new Error('countDistinctRefs: 需要数组');
  const byEntity = new Map();
  for (const v of values) {
    const e = normalizeEntityRef(v);
    byEntity.set(e, (byEntity.get(e) ?? 0) + 1);
  }
  const duplicates = [...byEntity]
    .filter(([, n]) => n > 1)
    .map(([entity, declarations]) => ({ entity, declarations }))
    .sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0));
  return { entries: values.length, distinct: byEntity.size, duplicates };
}

/**
 * 对整个索引（键 -> 声明引用数组）逐键统计。
 * @param {Record<string, string[]>} index
 * @returns {Record<string, {entries:number, distinct:number, duplicates:{entity:string, declarations:number}[]}>}
 */
export function countIndex(index) {
  if (!index || typeof index !== 'object' || Array.isArray(index)) throw new Error('countIndex: 需要对象索引');
  const out = {};
  for (const key of Object.keys(index).sort()) out[key] = countDistinctRefs(index[key]);
  return out;
}

/**
 * 一个实体的模块集合。
 * @param {string} entity FQ 实体名
 * @param {{entityModules?: Record<string,string[]>, entityToModule?: Record<string,string>}} indexes
 * @returns {{modules:string[], source:'entityModules'|'entityToModule'}}
 */
export function moduleSetFor(entity, { entityModules, entityToModule } = {}) {
  const fq = normalizeEntityRef(entity);
  if (entityModules && Array.isArray(entityModules[fq]) && entityModules[fq].length) {
    return { modules: [...entityModules[fq]].sort(), source: 'entityModules' };
  }
  if (entityToModule && typeof entityToModule[fq] === 'string') {
    return { modules: [entityToModule[fq]], source: 'entityToModule' };
  }
  return { modules: [], source: 'entityToModule' };
}

/**
 * 多模块重声明实体清单（只对有 entityModules 的索引有意义）。
 * @param {Record<string,string[]>} entityModules
 * @returns {{entity:string, modules:string[]}[]}
 */
export function multiModuleEntities(entityModules) {
  if (!entityModules || typeof entityModules !== 'object') throw new Error('multiModuleEntities: 需要 entityModules 对象');
  return Object.entries(entityModules)
    .filter(([, mods]) => Array.isArray(mods) && mods.length > 1)
    .map(([entity, mods]) => ({ entity, modules: [...mods].sort() }))
    .sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0));
}
