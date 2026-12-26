// src/rerank-llm.ts — `llm` rerank adapter (improvement design §6; WI-R1)

// WI-R1 (improvement design §6): `llm` rerank adapter — ONE listwise LLM call over the
// top-20 fused candidates, 2s budget, silent fallback to the deterministic composite on
// ANY failure (parse/timeout/throw). Never retries; deepsearch retrieve never passes an
// llm client, so the deep pipeline stays deterministic by construction.
//
// Resource contract (aligned with embed.ts §probeEmbedder): the budget timer is ALWAYS
// cleared, and on expiry the underlying call is aborted through its signal instead of
// leaving a lost Promise.race behind. The optional timer seams exist for leak tests;
// production uses the global setTimeout/clearTimeout with the unchanged 2s budget.
export interface RerankTimerSeam {
  setTimeoutImpl?: (fn: () => void, ms: number) => any;
  clearTimeoutImpl?: (handle: any) => void;
}

export async function llmListwiseRerank(
  q: string,
  items: any[],
  llm: any,
  log: (...m: string[]) => void,
  { setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout }: RerankTimerSeam = {},
): Promise<boolean> {
  const pool = items.slice(0, 20);
  if (pool.length < 2 || !llm?.complete) return false;
  const listing = pool.map((it, i) => ({
    i,
    title: String(it.title || '').slice(0, 80),
    snippet: String(it.text || it.summary || '').slice(0, 120),
  }));
  const sys =
    'You are a search result reranker. Given a query and a numbered candidate list, ' +
    'return ONLY JSON {"order":[i,...]} ordering candidate indices best-first for the query. ' +
    'Every index must appear exactly once.';
  const controller = new AbortController();
  let timerHandle: any = null;
  const timer = new Promise<never>((_, rej) => {
    timerHandle = setTimeoutImpl(() => {
      controller.abort(); // stop the underlying call as soon as the budget is spent
      rej(new Error('rerank budget'));
    }, 2000);
  });
  try {
    const call = llm.complete(
      [
        { role: 'system', content: sys },
        { role: 'user', content: JSON.stringify({ q, candidates: listing }) },
      ],
      { timeoutMs: 2000, signal: controller.signal },
    );
    const out = await Promise.race([call, timer]);
    const text = String(out?.text || '');
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) return false;
    const order = JSON.parse(m[0])?.order;
    if (!Array.isArray(order)) return false;
    const seen = new Set<number>();
    const parsed: number[] = [];
    for (const v of order) {
      const i = Number(v);
      if (!Number.isInteger(i) || i < 0 || i >= pool.length || seen.has(i)) return false;
      seen.add(i);
      parsed.push(i);
    }
    for (let i = 0; i < pool.length; i++) if (!seen.has(i)) parsed.push(i);
    const reordered = parsed.map((i) => pool[i]);
    items.splice(0, pool.length, ...reordered, ...items.slice(pool.length));
    return true;
  } catch (e) {
    log(
      `rerank: llm adapter failed (${(e as Error).message || String(e)}), falling back to composite`,
    );
    return false;
  } finally {
    // Clear on success AND on every failure path: a 2s timer left behind per call
    // accumulates in a long-lived service and can delay process shutdown.
    if (timerHandle !== null) clearTimeoutImpl(timerHandle);
  }
}
