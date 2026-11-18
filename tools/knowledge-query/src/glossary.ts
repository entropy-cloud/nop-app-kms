// src/glossary.ts — domain glossary loading + deterministic query understanding
// (roadmap WI-DM3; discussion §3A/§3E, design §9 "domain.unavailable").
//
// Zero LLM: matching is longest-surface-first over the glossary's surfaces (en /
// zh-Hans / zh-Hant / variants) under NFKC + lowercase normalization — the same
// normalizeKey contract as tools/scripts/gen-glossary.mjs (keep in sync). A miss
// (no term matched, glossary missing/corrupt, feature disabled) is a strict no-op:
// the caller's output must stay byte-identical (decision appendix D #8).

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { REPO_ROOT } from './config.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

export interface GlossaryTerm {
  id: string;
  en: string;
  'zh-Hans': string;
  'zh-Hant'?: string;
  variants: string[];
  category?: string;
  'definition-en'?: string;
  'definition-zh-Hans'?: string;
  confidence?: string;
}

export interface LoadedGlossary {
  file: string;
  generatedAt: string;
  terms: GlossaryTerm[];
  /** normalized surface -> owning term (first term wins for determinism) */
  surfaces: Map<string, GlossaryTerm>;
}

export interface UnderstoodTerm {
  surface: string;
  canonical: string;
  kind: 'term' | 'acronym' | 'code' | 'other';
}

export interface QueryUnderstanding {
  terms: UnderstoodTerm[];
  expansions: string[];
}

export function normalizeKey(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function isCjk(s: string): boolean {
  return /[\u4e00-\u9fff]/.test(s);
}

function surfaceKind(surface: string): UnderstoodTerm['kind'] {
  const compact = surface.replace(/\s+/g, '');
  if (/^\d+$/.test(compact) || /^[a-z]\d+[a-z0-9]*$/i.test(compact)) return 'code';
  if (/^[a-z][a-z0-9]*$/i.test(compact) && compact.length <= 6 && compact === compact.toUpperCase())
    return 'acronym';
  return 'term';
}

// resolve a glossary config path: absolute as-is, otherwise relative to the repo root
// (extracted/ lives at the repo root, unlike index-data which resolves to the package)
export function resolveGlossaryPath(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p);
}

const cache = new Map<string, { key: string; glossary: LoadedGlossary | null }>();

function* walkSurfaces(t: GlossaryTerm): Generator<[string, string]> {
  const own: string[] = [t.en, t['zh-Hans']];
  const hant = t['zh-Hant'];
  if (hant) own.push(hant);
  for (const s of own) yield [s, 'own'];
  for (const v of t.variants) if (v) yield [v, 'variant'];
}

export function parseGlossary(raw: unknown, file: string): LoadedGlossary {
  const obj = (raw ?? {}) as Record<string, unknown>;
  // schema requires variants, but this parses untrusted YAML: normalize before the
  // interface type is trusted anywhere below
  const terms = (Array.isArray(obj.terms) ? obj.terms : []).map((t) => {
    const term = t as GlossaryTerm;
    return { ...term, variants: Array.isArray(term.variants) ? term.variants : [] };
  });
  const surfaces = new Map<string, GlossaryTerm>();
  for (const t of terms) {
    for (const [surface] of walkSurfaces(t)) {
      const key = normalizeKey(surface);
      if (key && !surfaces.has(key)) surfaces.set(key, t);
    }
  }
  return {
    file,
    generatedAt: typeof obj.generated_at === 'string' ? obj.generated_at : '',
    terms,
    surfaces,
  };
}

// load + cache by (path, mtime, size) so tests rewriting fixture files stay correct;
// a missing or broken file is a silent null (design §9 degradation), never a throw
export function loadGlossary(file: string): LoadedGlossary | null {
  if (!file || !existsSync(file)) return null;
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(file);
  } catch {
    return null;
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = cache.get(file);
  if (hit && hit.key === key) return hit.glossary;
  let glossary: LoadedGlossary | null = null;
  try {
    glossary = parseGlossary(yaml.load(readFileSync(file, 'utf8')), file);
  } catch {
    glossary = null;
  }
  cache.set(file, { key, glossary });
  return glossary;
}

// test hook: reset the mtime-keyed cache (a same-size, same-timestamp rewrite would
// otherwise serve stale content)
export function resetGlossaryCache(): void {
  cache.clear();
  bilingualCache.clear();
}

// ---- bilingual table (WI-DM4) ----

export interface BilingualPair {
  en: string;
  'zh-Hans': string;
  'zh-Hant'?: string;
  region?: string;
  kind?: string;
  confidence?: string;
  source?: string;
}

export interface LoadedBilingual {
  file: string;
  pairs: BilingualPair[];
  /** reuses the glossary matcher: zh surfaces index into a terms-shaped view */
  view: LoadedGlossary;
}

const bilingualCache = new Map<string, { key: string; table: LoadedBilingual | null }>();

export function parseBilingual(raw: unknown, file: string): LoadedBilingual | null {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const rawPairs = Array.isArray(obj.pairs) ? obj.pairs : [];
  const pairs: BilingualPair[] = rawPairs.map((p) => {
    const pair = p as Partial<BilingualPair>; // untrusted YAML: fields may be missing
    return {
      en: pair.en ?? '',
      'zh-Hans': pair['zh-Hans'] ?? '',
      ...(pair['zh-Hant'] ? { 'zh-Hant': pair['zh-Hant'] } : {}),
      ...(pair.region ? { region: pair.region } : {}),
      ...(pair.kind ? { kind: pair.kind } : {}),
      ...(pair.confidence ? { confidence: pair.confidence } : {}),
      ...(pair.source ? { source: pair.source } : {}),
    };
  });
  const terms: GlossaryTerm[] = pairs
    .filter((p) => p.en && isCjk(p['zh-Hans']))
    .map((p, i) => ({
      id: `bl-${i}`,
      en: p.en,
      'zh-Hans': p['zh-Hans'],
      ...(p['zh-Hant'] ? { 'zh-Hant': p['zh-Hant'] } : {}),
      variants: [],
    }));
  // expandable surfaces are the zh sides; understandQuery() then yields the en names
  const surfaces = new Map<string, GlossaryTerm>();
  for (const t of terms) {
    for (const zh of [t['zh-Hans'], t['zh-Hant']]) {
      if (!zh) continue;
      const key = normalizeKey(zh);
      if (key && !surfaces.has(key)) surfaces.set(key, t);
    }
  }
  return {
    file,
    pairs,
    view: {
      file,
      generatedAt: typeof obj.generated_at === 'string' ? obj.generated_at : '',
      terms,
      surfaces,
    },
  };
}

// ---- concept map (WI-DM5): 1-hop term adjacency for neighbour expansion ----

export interface LoadedConceptMap {
  file: string;
  /** undirected 1-hop adjacency over term nodes (ids without the `term:` prefix) */
  neighbors: Map<string, string[]>;
}

const conceptMapCache = new Map<string, { key: string; map: LoadedConceptMap | null }>();

export function loadConceptMap(file: string): LoadedConceptMap | null {
  if (!file || !existsSync(file)) return null;
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(file);
  } catch {
    return null;
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = conceptMapCache.get(file);
  if (hit && hit.key === key) return hit.map;
  let map: LoadedConceptMap | null = null;
  try {
    const doc = yaml.load(readFileSync(file, 'utf8')) as {
      nodes?: { id: string; kind: string }[];
      edges?: { from: string; to: string }[];
    };
    const termIds = new Set((doc.nodes ?? []).filter((n) => n.kind === 'term').map((n) => n.id));
    const neighbors = new Map<string, string[]>();
    const link = (a: string, b: string) => {
      if (!termIds.has(a) || !termIds.has(b) || a === b) return;
      const ka = a.replace(/^term:/, '');
      const kb = b.replace(/^term:/, '');
      const la = neighbors.get(ka) ?? [];
      const lb = neighbors.get(kb) ?? [];
      if (!la.includes(kb)) la.push(kb);
      if (!lb.includes(ka)) lb.push(ka);
      neighbors.set(ka, la);
      neighbors.set(kb, lb);
    };
    for (const e of doc.edges ?? []) link(e.from, e.to);
    map = { file, neighbors };
  } catch {
    map = null;
  }
  conceptMapCache.set(file, { key, map });
  return map;
}

export function loadBilingual(file: string): LoadedBilingual | null {
  if (!file || !existsSync(file)) return null;
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(file);
  } catch {
    return null;
  }
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = bilingualCache.get(file);
  if (hit && hit.key === key) return hit.table;
  let table: LoadedBilingual | null = null;
  try {
    table = parseBilingual(yaml.load(readFileSync(file, 'utf8')), file);
  } catch {
    table = null;
  }
  bilingualCache.set(file, { key, table });
  return table;
}

// Longest-match scan over the normalized query with matched spans masked off, so
// "acme direct" wins over "acme" and one surface never fires twice. Expansions are
// the hit terms' OTHER surfaces (cross-language counterparts and non-folded
// variants) that the query does not already contain, capped by the caller.
export function understandQuery(
  glossary: LoadedGlossary,
  q: string,
  maxExpansions = 3,
): QueryUnderstanding {
  const norm = ` ${normalizeKey(q)} `;
  if (!norm.trim() || !glossary.surfaces.size) return { terms: [], expansions: [] };
  const chars = Array.from(norm);
  const lengths = [...glossary.surfaces.keys()].map((k) => k.length);
  const maxLen = Math.max(...lengths);
  const terms: UnderstoodTerm[] = [];
  const hitSurfaces: string[] = [];
  const boundary = (c: string | undefined) => c === undefined || c === ' ' || c === '\u0000';
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === ' ' || chars[i] === '\u0000') continue;
    for (let len = Math.min(maxLen, chars.length - i); len >= 1; len--) {
      // multi-word surfaces contain spaces by design; masked (\u0000) spans simply
      // never hit the surfaces map, so no extra guard is needed here
      const slice = chars.slice(i, i + len).join('');
      const term = glossary.surfaces.get(slice);
      if (!term) continue;
      // ASCII surfaces need word boundaries; CJK matches anywhere
      if (!isCjk(slice) && !(boundary(chars[i - 1]) && boundary(chars[i + len]))) continue;
      terms.push({ surface: slice, canonical: term.id, kind: surfaceKind(slice) });
      hitSurfaces.push(slice);
      for (let k = i; k < i + len; k++) chars[k] = '\u0000'; // mask: no overlap re-fire
      break;
    }
  }
  const expansions: string[] = [];
  const hitSet = new Set(hitSurfaces);
  // co-hit pass (V1 wave): a compound surface (e.g. "0420 冲正通知") masks the clean term
  // it contains ("冲正通知" -> Reversal Advice), which used to leave the expansion set with
  // only code/hant variants and zero English grip. A term whose surface appears INSIDE a
  // matched surface is a co-hit: its other surfaces join the expansion candidates.
  const coHits: GlossaryTerm[] = [];
  if (hitSurfaces.length) {
    const directIds = new Set(terms.map((u) => u.canonical));
    for (const t of glossary.terms) {
      if (directIds.has(t.id)) continue;
      for (const [surface] of walkSurfaces(t)) {
        const key = normalizeKey(surface);
        if (key.length < 2) continue;
        if (hitSurfaces.some((m) => m.includes(key))) {
          coHits.push(t);
          break;
        }
      }
    }
  }
  const collect = (pool: GlossaryTerm[]) => {
    if (!hitSurfaces.length) return;
    for (const t of pool) {
      for (const [surface] of walkSurfaces(t)) {
        const key = normalizeKey(surface);
        if (!key || hitSet.has(key)) continue;
        if (norm.includes(key)) continue; // already present in the query text
        if (!expansions.includes(surface)) expansions.push(surface);
      }
    }
  };
  collect(glossary.terms.filter((t) => terms.some((u) => u.canonical === t.id)));
  collect(coHits);
  // English surfaces carry the cross-language grip the FTS needs; order them first so
  // the caller's max-expansions cap keeps them when the surface set is wide
  const asciiFirst = [...expansions].sort((a, b) => {
    const aEn = /[a-z]/i.test(a) ? 0 : 1;
    const bEn = /[a-z]/i.test(b) ? 0 : 1;
    return aEn - bEn;
  });
  return { terms, expansions: asciiFirst.slice(0, Math.max(0, maxExpansions)) };
}
