// src/local-code-graph.ts — M2-WI9 default local `NopCodeResolver` implementation over
// the `analyzed/erp-codegraph` nop-code export (audit E-9d). Join-only: the module reads
// the export's ndjson rows (symbols / calls / inheritances) and never parses source code —
// the same data-plane contract as `tools/code-impact.mjs`. The resolver is opt-in: callers
// construct and inject it at the `NopCodeResolver` seam boundary; nothing in the shipped
// path auto-wires it (absent mode stays `null` per docs/architecture/knowledge-query.md
// §Code Anchors). `approx` follows the WI4/WI5 convention: rows joined by symbol id are
// `exact`; name-based joins would be `upper` (this implementation makes none).

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { NopCodeLookup, NopCodeRelation, NopCodeRelations, NopCodeResolver } from './code-anchor.ts';

interface SymbolRow {
  symbolId: string;
  qualifiedName: string;
  name: string;
  kind?: string;
  filePath?: string;
  line?: number;
}

interface CallRow {
  callerId: string;
  calleeId: string;
}

interface InheritanceRow {
  subTypeId: string;
  superTypeId: string;
}

interface CodeGraphIndex {
  byId: Map<string, SymbolRow>;
  byQualifiedName: Map<string, SymbolRow>;
  callersOf: Map<string, string[]>; // calleeId -> callerIds
  calleesOf: Map<string, string[]>; // callerId -> calleeIds
  subtypesOf: Map<string, string[]>; // superTypeId -> subTypeIds
}

const cache = new Map<string, { key: string; index: CodeGraphIndex }>();

async function readNdjson(file: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  try {
    const raw = await readFile(file, 'utf8');
    for (const line of raw.split('\n')) {
      const text = line.trim();
      if (!text) continue;
      try {
        rows.push(JSON.parse(text));
      } catch {
        /* a corrupt row is skipped, never faked */
      }
    }
  } catch {
    /* a missing collection is an empty surface, never an error */
  }
  return rows;
}

function upsert(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** mtime-keyed load (same cache discipline as the graph loaders in src/graph.ts). */
async function loadIndex(dir: string): Promise<CodeGraphIndex | null> {
  let key = '';
  try {
    const st = await stat(dir);
    key = `${st.mtimeMs}`;
  } catch {
    return null;
  }
  const hit = cache.get(dir);
  if (hit && hit.key === key) return hit.index;
  const index: CodeGraphIndex = {
    byId: new Map(),
    byQualifiedName: new Map(),
    callersOf: new Map(),
    calleesOf: new Map(),
    subtypesOf: new Map(),
  };
  for (const row of await readNdjson(path.join(dir, 'symbols.ndjson'))) {
    const s = row as SymbolRow;
    if (typeof s.symbolId !== 'string' || typeof s.qualifiedName !== 'string') continue;
    const entry: SymbolRow = {
      symbolId: s.symbolId,
      qualifiedName: s.qualifiedName,
      name: typeof s.name === 'string' ? s.name : s.qualifiedName,
      kind: typeof s.kind === 'string' ? s.kind : undefined,
      filePath: typeof s.filePath === 'string' ? s.filePath : undefined,
      line: typeof s.line === 'number' ? s.line : undefined,
    };
    index.byId.set(entry.symbolId, entry);
    index.byQualifiedName.set(entry.qualifiedName, entry);
  }
  for (const row of await readNdjson(path.join(dir, 'calls.ndjson'))) {
    const c = row as CallRow;
    if (typeof c.callerId !== 'string' || typeof c.calleeId !== 'string') continue;
    upsert(index.calleesOf, c.callerId, c.calleeId);
    upsert(index.callersOf, c.calleeId, c.callerId);
  }
  for (const row of await readNdjson(path.join(dir, 'inheritances.ndjson'))) {
    const r = row as InheritanceRow;
    if (typeof r.subTypeId !== 'string' || typeof r.superTypeId !== 'string') continue;
    upsert(index.subtypesOf, r.superTypeId, r.subTypeId);
  }
  cache.set(dir, { key, index });
  return index;
}

/** Ref grammar: `nop-code:<symbolId|qualifiedName>` (a `bean:` segment is stripped, the
 *  WI15 self-assigned anchor shape `nop-code:bean:<FQCN>` joins by qualified name). */
function refToKey(ref: string): string {
  return ref.replace(/^(nop-code:)?(bean:)?/, '');
}

function resolveSymbol(index: CodeGraphIndex | null, ref: string): SymbolRow | null {
  if (!index) return null;
  const key = refToKey(ref);
  return index.byId.get(key) ?? index.byQualifiedName.get(key) ?? null;
}

function relationIds(
  index: CodeGraphIndex,
  ref: string,
  map: 'callersOf' | 'calleesOf' | 'subtypesOf',
): string[] {
  const anchor = resolveSymbol(index, ref);
  if (!anchor) return [];
  return index[map].get(anchor.symbolId) ?? [];
}

function relationsFor(
  index: CodeGraphIndex | null,
  ref: string,
  ids: string[],
  direction: NopCodeRelation['direction'],
  limit = 50,
): NopCodeRelations {
  const anchor = resolveSymbol(index, ref);
  if (!anchor) return { found: false, ref, relations: [] };
  const relations: NopCodeRelation[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (relations.length >= Math.max(0, limit)) break;
    const symbol = index?.byId.get(id);
    if (!symbol || seen.has(id)) continue;
    seen.add(id);
    relations.push({ direction, symbolId: id, qualifiedName: symbol.qualifiedName, approx: 'exact' });
  }
  return { found: true, ref, relations };
}

/** Opt-in local resolver over one `analyzed/erp-codegraph` directory. */
export function createLocalCodeGraphResolver(codegraphDir: string): NopCodeResolver {
  return {
    async lookupSymbol(ref: string): Promise<NopCodeLookup> {
      const symbol = resolveSymbol(await loadIndex(codegraphDir), ref);
      if (!symbol) return { found: false };
      return {
        found: true,
        symbolId: symbol.symbolId,
        path: symbol.filePath ?? symbol.qualifiedName,
        // The local export carries no graph fingerprint (that surface is external
        // nop-entropy WI10 scope); an empty placeholder keeps the seam shape honest —
        // fingerprint comparison code treats any stored fingerprint as a mismatch
        // against this value, never as a silent match.
        graphFingerprint: '',
      };
    },
    async callers(ref: string, limit?: number): Promise<NopCodeRelations> {
      const index = await loadIndex(codegraphDir);
      return Promise.resolve(relationsFor(index, ref, index ? relationIds(index, ref, 'callersOf') : [], 'caller', limit));
    },
    async callees(ref: string, limit?: number): Promise<NopCodeRelations> {
      const index = await loadIndex(codegraphDir);
      return Promise.resolve(relationsFor(index, ref, index ? relationIds(index, ref, 'calleesOf') : [], 'callee', limit));
    },
    async subtypes(ref: string, limit?: number): Promise<NopCodeRelations> {
      const index = await loadIndex(codegraphDir);
      return Promise.resolve(relationsFor(index, ref, index ? relationIds(index, ref, 'subtypesOf') : [], 'subtype', limit));
    },
  };
}

export function resetLocalCodeGraphCache(): void {
  cache.clear();
}
