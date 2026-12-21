// declared-edges.mjs — 可移植的状态机模型补全规则（来自 erp extract-state-machines 的实践）。
//
// 规则：
//   1. 生成模型若只来自「守卫表 / 动态穷举」（D），会漏掉状态机自己声明、但无守卫的迁移
//      （例如 DRAFT->PLANNED 这类纯算法写）。`transitions()` 元数据是 SM 的契约，应并入模型。
//   2. 并集去重键默认是 `(event, from, to)`；新增边单独计数，便于 coverage 报告。
//   3. 可达性从 initial 出发；不可达状态分为 declared-only（不被任何声明边引用）
//      与普通不可达（可能是真实缺陷）。

/**
 * 合并声明边到模型边集（不修改入参）。
 * @param {{event?:string, from:string, to:string}[]} edges
 * @param {{event?:string, from:string, to:string}[]} declared
 * @param {{dedupeKey?:(e:object)=>string}} [options]
 * @returns {{edges:object[], added:object[]}}
 */
export function mergeDeclaredEdges(edges, declared, { dedupeKey = (e) => `${e.event ?? ''}|${e.from}|${e.to}` } = {}) {
  if (!Array.isArray(edges) || !Array.isArray(declared)) throw new Error('mergeDeclaredEdges: edges/declared 必须是数组');
  const seen = new Set(edges.map(dedupeKey));
  const merged = [...edges];
  const added = [];
  for (const e of declared) {
    const k = dedupeKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(e);
    added.push(e);
  }
  return { edges: merged, added };
}

/**
 * 从 initial 出发的可达状态集合。
 * @param {string} initial
 * @param {{from:string, to:string}[]} edges
 * @returns {Set<string>}
 */
export function reachableFrom(initial, edges) {
  const reachable = new Set([initial]);
  const stack = [initial];
  while (stack.length) {
    const cur = stack.pop();
    for (const e of edges) {
      if (e.from !== cur || reachable.has(e.to)) continue;
      reachable.add(e.to);
      stack.push(e.to);
    }
  }
  return reachable;
}

/**
 * 不可达状态（升序）。
 * @param {Iterable<string>} states
 * @param {string} initial
 * @param {{from:string, to:string}[]} edges
 * @returns {string[]}
 */
export function unreachableStates(states, initial, edges) {
  const reachable = reachableFrom(initial, edges);
  return [...states].filter((s) => !reachable.has(s)).sort();
}

/**
 * declared-only 状态：不可达且不被任何声明边引用（死枚举候选）。
 * @param {Iterable<string>} states
 * @param {string} initial
 * @param {{from:string, to:string}[]} edges
 * @param {{from:string, to:string}[]} declared
 * @returns {string[]}
 */
export function declaredOnlyStates(states, initial, edges, declared) {
  const unreachable = new Set(unreachableStates(states, initial, edges));
  const declaredStates = new Set(declared.flatMap((e) => [e.from, e.to]));
  return [...unreachable].filter((s) => !declaredStates.has(s)).sort();
}
