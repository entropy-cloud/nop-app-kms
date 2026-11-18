// src/pool.ts — bounded-concurrency map helper.
//
// Resource contract (perf review): parallel file work must hold peak in-flight promises
// (and the fds/read buffers they own) at a fixed ceiling — never one promise per item.
// Output order always matches input order, so callers can keep sorted semantics.

export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
