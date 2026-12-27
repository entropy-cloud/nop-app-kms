// src/mcp.ts — MCP stdio exposure of the full agentic surface (roadmap WI-A2, decision
// ledger #7). Transport: newline-delimited JSON-RPC 2.0, hand-rolled handshake — no SDK
// dependency (S0 red line). Tool descriptions are written FOR an agent deciding what to
// call next, and every answer carries its provenance (doc/chapter/pages) so the agent can
// cite without a second lookup.
//
// Tools: search (with guidance), deepsearch (sync; the agent opted into the wait),
// domain (glossary|terms|concepts), chapter (full text), stats (compact).

import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { readFile as readFsFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { search, FilterError } from './search.ts';
import {
  parseSearchRequest,
  parseDeepsearchRequest,
  parseSelection,
  applySelection,
  traceabilityRequirementQueryData,
  traceabilityGapsData,
  symbolTraceData,
  impactAnalysisData,
  fieldImpactData,
  TraceabilityRequirementNotFound,
  RpcError,
} from './http.ts';
import { runDeepsearch } from './http.ts';
import { traceabilityToolSchemas } from './traceability-schemas.ts';
import { modelChecksFor, type ModelCheckFilters } from './check-results.ts';
import { derivedKnowledgeFor, type DerivedKnowledgeFilters } from './derived-knowledge.ts';
import { buildGuidance } from './v1.ts';
import {
  loadGlossary,
  loadBilingual,
  loadConceptMap,
  resolveGlossaryPath,
  normalizeKey,
} from './glossary.ts';
import { readState, isS5Done } from './walk.ts';
import {
  graphNeighbors,
  graphPath,
  loadConfigGraph,
  loadLibraryGraph,
  type GraphQuery,
  type LoadedGraph,
} from './graph.ts';
import { loadClaims } from './claims.ts';
import { checkVisibility, corpusPathFor, resolveLibraryArg } from './library.ts';
import { lookupWikiKey, lookupWikiPage, wikiStatus } from './wiki.ts';
import {
  CAPABILITY_CATALOG_MCP_V1,
  capabilityMcpToolDefinition,
  capabilityRowBy,
  runCapabilityProjection,
  CapabilityProjectionError,
} from './capability-projection.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'knowledge-query', version: '0.2.0' };

// WI12: in/out schemas of the traceability tools come from traceability-schemas.ts
// (one module owns the wire shape; no hand-written parallel set). Computed once.
const TRACEABILITY_TOOL_SCHEMAS = traceabilityToolSchemas();

const TOOL_DEFINITIONS = [
  {
    name: 'search',
    description:
      'Hybrid FTS5+vector search over the nop-app-kms corpus (' +
      'Initech/Hooli specs). Returns ranked hits with full provenance (doc, chapter file, ' +
      'PDF pages, text hash) plus a deterministic guidance block: coverage, related_terms, ' +
      'follow_ups, and dig_deeper — follow dig_deeper with the `chapter` tool for full text. ' +
      'If guidance.corpus_external is true, the corpus likely cannot answer: reformulate.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'query text (Chinese or English)' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'max hits (default 8)' },
        filter: {
          type: 'object',
          description:
            'haystack-style filter: {field, operator, value} leaf or {operator: AND|OR, conditions: []}; fields: org/system/doc/class/kind/keywords/pages',
        },
        debug: { type: 'boolean', description: 'include per-channel ranks and stage timings' },
        deep: {
          type: ['boolean', 'object'],
          description:
            'pseudo-relevance feedback expansion over the vector channel (no LLM). true = defaults',
        },
        kinds: {
          type: 'array',
          items: { type: 'string', enum: ['text', 'image-text', 'structure'] },
          description: 'chunk kinds to search (default config-driven)',
        },
      },
      required: ['q'],
    },
  },
  {
    name: 'deepsearch',
    description:
      'One-shot multi-round retrieval with per-claim citation verification. Slower than ' +
      'search (up to a few minutes; budget-capped): the engine plans aspects, retrieves ' +
      'rounds, and verifies every citation against the evidence. Returns answer, citations, ' +
      'unsupported[] (claims the evidence could not back), and evidence with provenance. ' +
      'Use for cross-chapter synthesis questions; use `search` for point lookups.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'the question to answer', maxLength: 2000 },
        filter: { type: 'object', description: 'haystack filter, inherited by every round' },
        preset: {
          type: 'string',
          enum: ['quick', 'standard', 'deep'],
          description: 'budget dial: quick=30s/4 calls, standard=120s/8 (default), deep=300s/12',
        },
        options: {
          type: 'object',
          properties: {
            max_rounds: { type: 'integer', minimum: 1, maximum: 10 },
            max_llm_calls: { type: 'integer', minimum: 1, maximum: 64 },
            wall_clock_ms: { type: 'integer', minimum: 1000 },
          },
          description: 'overrides the preset field by field',
        },
      },
      required: ['q'],
    },
  },
  {
    name: 'domain',
    description:
      'Domain knowledge tables (zero LLM, read-only): glossary (EN/zh term definitions), ' +
      'terms (bilingual EN<->zh pairs with region/kind), concepts (1-hop concept-map ' +
      'neighbours of a term). Use to canonicalize terminology before searching.',
    inputSchema: {
      type: 'object',
      properties: {
        table: { type: 'string', enum: ['glossary', 'terms', 'concepts'] },
        q: { type: 'string', description: 'substring filter on surfaces' },
        category: { type: 'string', description: 'glossary category filter' },
        region: { type: 'string', description: 'terms region filter' },
        kind: { type: 'string', description: 'terms kind filter' },
        term: { type: 'string', description: 'concepts: glossary term id for 1-hop adjacency' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0 },
      },
      required: ['table'],
    },
  },
  {
    name: 'chapter',
    description:
      'Full markdown text of one chapter: doc = document target (e.g. org-a/specs/data-dictionary), ' +
      'file = chapter .md filename from search hits or the doc chapter map. Every citation ' +
      'you emit should carry doc + chapter file + pages from here.',
    inputSchema: {
      type: 'object',
      properties: {
        doc: { type: 'string', description: 'document target path' },
        file: { type: 'string', description: 'chapter .md filename' },
      },
      required: ['doc', 'file'],
    },
  },
  {
    name: 'stats',
    description:
      'Compact service snapshot: index size, chunk/vector coverage, embedding channel state, ' +
      'deepsearch availability, freshness (stale/missing docs). Call once to understand what ' +
      'the corpus can and cannot answer.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'wiki_page',
    description:
      'READ-ONLY published wiki page from one library corpus. Supply either `key` (stable ' +
      'wiki identity from a prior wiki_page/__pages response) or `target` + `page` (locked ' +
      'relative path). Drafts and other libraries are never readable; not-found and ' +
      'unpublished are reported explicitly. Generation and publication are operator CLI ' +
      'verbs and are not available as tools.',
    inputSchema: {
      type: 'object',
      properties: {
        library: {
          type: 'string',
          description: 'registered library id (default: registry default)',
        },
        key: { type: 'string', description: 'stable wiki page key' },
        target: { type: 'string', description: 'wiki target, e.g. org-a/handbook' },
        page: { type: 'string', description: 'locked page path, e.g. pages/overview.md' },
      },
    },
  },
  {
    name: 'wiki_claims',
    description:
      'READ-ONLY atomic claims from the selected library corpus (the same claims.yaml reader ' +
      'as the __claims canonical operation). Optional claimKey narrows to one stable claim; ' +
      'no generation, ruling or publication is performed.',
    inputSchema: {
      type: 'object',
      properties: {
        library: {
          type: 'string',
          description: 'registered library id (default: registry default)',
        },
        claimKey: { type: 'string', description: 'optional stable claim key' },
      },
    },
  },
  {
    name: 'wiki_status',
    description:
      'READ-ONLY published wiki status for one library: page count, trust distribution, ' +
      'compileKey, sourceKernel and optional index chunk count. No write or generation verb ' +
      'is exposed to agents.',
    inputSchema: {
      type: 'object',
      properties: {
        library: {
          type: 'string',
          description: 'registered library id (default: registry default)',
        },
      },
    },
  },
  {
    name: 'traceability_requirement',
    description:
      'READ-ONLY traceability chain for ONE requirement over the knowledge-object store ' +
      '(the same honest envelope the canonical face returns): chain legs, typed gaps, ' +
      'coverage {implemented, verified}, fingerprintState, versionState. Pass exactly one ' +
      'of requirementId (a ko_ version id) or requirementKey (a logical key resolved to ' +
      'its accepted version; ambiguous keys error with the candidate list). Missing legs ' +
      'are typed gaps in the answer, never errors; an unknown id/key is the single error ' +
      'case. Optional @selection projects the envelope (unknown fields are a hard error).',
    inputSchema: TRACEABILITY_TOOL_SCHEMAS['traceability_requirement'].inputSchema,
  },
  {
    name: 'traceability_gaps',
    description:
      'READ-ONLY per-requirement gap report over the knowledge-object store — answers ' +
      '"which requirements lack tests" (read coverage.verified=false or filter ' +
      'kind=untested). Optional kind binds to the closed union unimplemented|untested|' +
      'unresolved-link|degraded-anchor; unknown kinds are rejected with the allowed union. ' +
      'An absent store answers an honest empty report, never an error. Optional @selection ' +
      'projects the report (unknown fields are a hard error).',
    inputSchema: TRACEABILITY_TOOL_SCHEMAS['traceability_gaps'].inputSchema,
  },
  {
    name: 'symbol_trace',
    description:
      'READ-ONLY reverse trace from an anchor ref over the knowledge-object store — answers ' +
      '"which code has no requirement": typed links pointing at the ref plus stored anchors ' +
      'carrying it, as {ref, objects, total, fingerprintState}. A ref nothing references is ' +
      'total: 0, never an error. ref is required (nop-code:/vfs: ref or ko id). Optional ' +
      '@selection projects the report (unknown fields are a hard error).',
    inputSchema: TRACEABILITY_TOOL_SCHEMAS['symbol_trace'].inputSchema,
  },
  {
    name: 'impact_analysis',
    description:
      'READ-ONLY T4 impact analysis over the knowledge-object store: requirements affected ' +
      'by the given nop-code:/vfs: refs (via stored anchors, implements links, or affects ' +
      'links), their dependents along reverse resolved depends-on links to `depth` (1-3), ' +
      'regression tests (T2 mapping), dependency cycles and honest gaps. warnings[] always ' +
      'include code-graph-edges-may-be-incomplete — the answer never claims a complete ' +
      'impact set. A ref nothing references is a gaps[] entry, never an error. Optional ' +
      '@selection projects the envelope (unknown fields are a hard error).',
    inputSchema: TRACEABILITY_TOOL_SCHEMAS['impact_analysis'].inputSchema,
  },
  {
    name: 'model_checks',
    description:
      'READ-ONLY model-check-result retrieval (M-K6) over the knowledge-object store: ' +
      'state-machine proof checks (PASS|FAIL|NOT-APPLICABLE|VACUOUS-BY-CONSTRUCTION) and ' +
      'consistency findings (error|warn) ingested from check-tool reports, each with its ' +
      'tool provenance and model anchors. Filters (all optional): tool, status (native ' +
      'scale verbatim — severities are never folded into proof verdicts), model ' +
      '(state-machine bean or finding entity). An un-ingested tool or unknown status is ' +
      'the honest empty answer (checks: [], total: 0), never an error. Returns ' +
      '{filters, checks, counts, total}. Optional @selection projects the envelope ' +
      '(unknown fields are a hard error).',
    inputSchema: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'producer name filter, e.g. nop-app-erp:check-state-machine-proofs' },
        status: {
          type: 'string',
          description:
            'result status filter: PASS|FAIL|NOT-APPLICABLE|VACUOUS-BY-CONSTRUCTION (proof checks) or error|warn (consistency findings)',
        },
        model: {
          type: 'string',
          description: 'anchored model filter: state-machine bean name or finding entity name',
        },
        '@selection': {
          type: 'string',
          description:
            'optional nop-style field projection over the envelope, e.g. "checks{model,status},counts,total"; an unknown field is a hard -32602 error',
        },
      },
    },
  },
{
  name: 'derived_knowledge',
    description:
      'READ-ONLY derived-knowledge retrieval (M3-WI9) over the knowledge-object store: ' +
      'entries ingested from knowledge-report-v1 (checks|facts|signals|judgments) with ' +
      'their epistemic class (proved|measured|heuristic|judged). Filters (all optional): ' +
      'epistemic, channel, kind, subject, scope. Judgment entries are returned with their ' +
      'actor and rationale and are never rewritten. An absent store or unknown filter ' +
      'value is the honest empty answer (items: [], total: 0), never an error. Returns ' +
      '{filters, items, counts: {byEpistemic, byChannel}, malformed, skipped, total}. ' +
      'Optional @selection projects the envelope (unknown fields are a hard error).',
    // T5: the input schema is DERIVED from the openapi document's /v1/knowledge/derived
    // path (single source, same rule as the traceability tools) — the flat query
    // parameters are already flat argument names.
    inputSchema: TRACEABILITY_TOOL_SCHEMAS['derived_knowledge'].inputSchema,
  },
  {
    name: 'graph_neighbors',
    description:
      'READ-ONLY deterministic neighbours of one node in the structure graph (curated ' +
      'concept map + nop-resource graph + derived artifact graph, the same loader the ' +
      'canonical __graphNeighbors operation uses). id is a graph node id (e.g. a WI5 ' +
      'artifact node like orm-field:app.erp.sal.dao.entity.ErpSalOrder.approveStatus or a ' +
      'page:<vfs path>). Undirected BFS; artifact-graph edges carry a `direction` field ' +
      '(out=in stored direction, in=reversed) while curated edges carry none. kinds is a ' +
      'comma-separated edge-kind filter. Optional library scopes the view; graph-unavailable ' +
      'is the single error case.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'graph node id' },
        depth: { type: 'integer', minimum: 1, maximum: 5, description: 'BFS depth (default 1)' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'per-level cap (default 20)' },
        kinds: { type: 'string', description: 'comma-separated edge-kind filter' },
        library: { type: 'string', description: 'registered library id (default: unscoped)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'graph_path',
    description:
      'READ-ONLY shortest paths between two graph nodes over the same merged structure ' +
      'graph as graph_neighbors (the canonical __graphPath engine). from/to are graph node ' +
      'ids; returns {found, hops, paths[{path, edges}]} with ties resolved deterministically. ' +
      'Undirected traversal; artifact-graph edges carry `direction`. A missing endpoint or ' +
      'no path is found:false, never an error.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'start graph node id' },
        to: { type: 'string', description: 'target graph node id' },
        maxHops: { type: 'integer', minimum: 1, maximum: 10, description: 'default 4' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'max equal-length paths (default 5)' },
        library: { type: 'string', description: 'registered library id (default: unscoped)' },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'field_impact',
    description:
      'READ-ONLY field-level impact and exact-contract write semantics (M3-WI8) over the ' +
      'unified artifact graph, the same engine as the canonical ' +
      'NopKmsSearchApi__fieldImpact operation. field is an orm-field:<Entity>.<prop> node ' +
      'id; returns the deterministic field-impact-v1 envelope with multi-hop candidates ' +
      '(view-col|dict|java-method|state-transition|test), per-candidate direction (in|out), ' +
      'via path edge kinds, provenance and epistemic (measured|heuristic). name-match edges ' +
      'are always heuristic and excluded unless includeHeuristic=true. writeCandidates are ' +
      'emitted ONLY for an exact operation contract hit (create|update); view-col and dict ' +
      'are always read-only. Zero hits is NONE (a legal empty set with denominator and ' +
      'channelEvidence), never absent/unused. Optional @selection projects the envelope.',
    inputSchema: {
      type: 'object',
      properties: {
        field: { type: 'string', description: 'orm-field:<Entity>.<prop> node id' },
        contract: {
          type: ['object', 'string'],
          description: 'optional exact write contract (closed keys) as object or JSON string',
        },
        includeHeuristic: {
          type: 'boolean',
          description: 'include name-match/heuristic edges (default false)',
        },
        '@selection': { type: 'string', description: 'optional @selection projection' },
      },
      required: ['field'],
    },
  },
  // M6-WI19: 12 read-only capability projection tools appended AFTER tool 17
  // field_impact; the first 17 positions stay frozen. Derived from the single
  // capability-catalog-mcp-v1 table.
  ...CAPABILITY_CATALOG_MCP_V1.map(capabilityMcpToolDefinition),
];

function fail(id: any, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function toolError(id: any, message: string) {
  // tool-execution errors surface as result.isError so the agent can read and react,
  // mirroring MCP conventions; protocol-level failures use JSON-RPC error
  return {
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: message }], isError: true },
  };
}

function textResult(id: any, payload: unknown) {
  return {
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 1) }] },
  };
}

// ---- tool bodies ----

async function callSearch(state: any, args: any, log: (...m: string[]) => void) {
  if (!state.store) throw new Error('index not built; run index.ts first');
  const parsed = parseSearchRequest(
    { q: String(args.q || '') },
    {
      limit: args.limit !== undefined ? Number(args.limit) : 8,
      filter: args.filter || undefined,
      debug: Boolean(args.debug),
      deep: args.deep,
      ...(args.kinds ? { kinds: args.kinds } : {}),
    },
  );
  const result = await search(state.store, state.embedder, state.config, parsed, {
    vectors: state.vectors || undefined,
    log,
  });
  const guidance = buildGuidance(parsed.q, result.results, {}, state.config);
  return { ...result, guidance };
}

async function callDeepsearch(state: any, args: any, signal: AbortSignal) {
  if (!state.deepsearch.available) {
    throw new Error(`deepsearch not available: ${state.deepsearch.reason ?? 'disabled'}`);
  }
  if (!state.store) throw new Error('index not built; run index.ts first');
  const options = args.options ?? {};
  if (
    options.max_rounds !== undefined &&
    (!Number.isInteger(Number(options.max_rounds)) ||
      Number(options.max_rounds) < 1 ||
      Number(options.max_rounds) > 10)
  ) {
    throw new FilterError('options.max_rounds must be an integer 1-10');
  }
  // runDeepsearch returns the full projection (answer/citations/unsupported/evidence/stats)
  // with the engine that actually ran named inside; preset uses the same parser as REST
  const parsed = parseDeepsearchRequest({
    q: String(args.q || '').trim(),
    filter: args.filter ?? null,
    options,
    ...(args.preset !== undefined ? { preset: args.preset } : {}),
  });
  return runDeepsearch(
    state,
    {
      question: parsed.question,
      filter: parsed.filter,
      options: parsed.options,
      preset: parsed.preset,
    },
    signal,
  );
}

function callDomain(state: any, args: any) {
  const table = String(args.table || '');
  const limitRaw = args.limit !== undefined ? Number(args.limit) : 50;
  if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 200) {
    throw new FilterError('limit must be an integer 1-200');
  }
  const offset = args.offset !== undefined ? Number(args.offset) : 0;
  if (!Number.isInteger(offset) || offset < 0) throw new FilterError('offset must be >= 0');
  if (table === 'glossary') {
    const cfg = state.config?.domain?.glossary;
    const g = cfg?.enabled ? loadGlossary(resolveGlossaryPath(String(cfg.path || ''))) : null;
    let terms = g?.terms ?? [];
    const total = terms.length;
    if (args.category) terms = terms.filter((t: any) => t.category === args.category);
    if (args.q) {
      const needle = normalizeKey(args.q);
      terms = terms.filter((t: any) =>
        [t.en, t['zh-Hans'], ...t.variants].some((s: string) => normalizeKey(s).includes(needle)),
      );
    }
    return {
      table,
      enabled: Boolean(g),
      total,
      filtered: terms.length,
      offset,
      returned: Math.min(limitRaw, terms.length - offset),
      terms: terms.slice(offset, offset + limitRaw),
    };
  }
  if (table === 'terms') {
    const cfg = state.config?.domain?.bilingual;
    const bl = cfg?.enabled ? loadBilingual(resolveGlossaryPath(String(cfg.path || ''))) : null;
    let pairs = bl?.pairs ?? [];
    const total = pairs.length;
    if (args.region) pairs = pairs.filter((p: any) => p.region === args.region);
    if (args.kind) pairs = pairs.filter((p: any) => p.kind === args.kind);
    if (args.q) {
      const needle = normalizeKey(args.q);
      pairs = pairs.filter(
        (p: any) =>
          normalizeKey(p.en).includes(needle) || normalizeKey(p['zh-Hans']).includes(needle),
      );
    }
    return {
      table,
      enabled: Boolean(bl),
      total,
      filtered: pairs.length,
      offset,
      returned: Math.min(limitRaw, pairs.length - offset),
      pairs: pairs.slice(offset, offset + limitRaw),
    };
  }
  if (table === 'concepts') {
    const cfg = state.config?.domain?.conceptMap;
    const cm = cfg?.enabled ? loadConceptMap(resolveGlossaryPath(String(cfg.path || ''))) : null;
    const ids = cm ? [...cm.neighbors.keys()].sort() : [];
    if (!args.term) {
      return { table, enabled: Boolean(cm), terms: ids.length, sample: ids.slice(0, limitRaw) };
    }
    const key = String(args.term).replace(/^term:/, '');
    const neighbors = cm?.neighbors.get(key) ?? [];
    return { table, enabled: Boolean(cm), term: key, degree: neighbors.length, neighbors };
  }
  throw new FilterError(`table '${table}' is not glossary|terms|concepts`);
}

async function callChapter(state: any, args: any) {
  const doc = String(args.doc || '');
  const file = String(args.file || '');
  if (!doc || !file) throw new FilterError('doc and file are required');
  if (doc.includes('..')) throw new FilterError('doc must not contain ..'); // 同 serveChapter/serveDocStructure 契约（审计 P2-1）
  if (file.includes('/') || file.includes('..') || !file.endsWith('.md')) {
    throw new FilterError('file must be a chapter file name');
  }
  const corpus = path.isAbsolute(String(state.config.corpus))
    ? String(state.config.corpus)
    : path.resolve(state.root, String(state.config.corpus));
  const docDir = path.join(corpus, ...doc.split('/'));
  const stateYaml = await readState(docDir);
  if (!stateYaml || !isS5Done(stateYaml)) throw new Error(`doc not found or not ready: ${doc}`);
  const filePath = path.join(docDir, 'split', 'chapters', file);
  if (
    !filePath.startsWith(path.join(docDir, 'split', 'chapters') + path.sep) ||
    !existsSync(filePath)
  ) {
    throw new Error(`chapter not found: ${file}`);
  }
  const text = await readFsFile(filePath, 'utf8');
  let title = null;
  let summary = null;
  let pages = null;
  try {
    const side = yaml.load(await readFsFile(filePath.replace(/\.md$/, '.yaml'), 'utf8'));
    title = side?.title ?? null;
    summary = side?.summary ?? null;
    pages = side?.source?.pages ?? null;
  } catch {
    /* sidecar optional */
  }
  return { doc, chapter_file: file, title, summary, pages, chars: text.length, text };
}

function callStats(state: any) {
  if (!state.store) throw new Error('index not built; run index.ts first');
  const chunkTotal = state.store.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n;
  const vectorTotal = state.store.vectorCount();
  return {
    index: { path: state.dbPath, docs: state.store.docCount?.() ?? null, chunks: chunkTotal },
    coverage: {
      chunks: chunkTotal,
      vectors: vectorTotal,
      pct: chunkTotal ? Math.round((vectorTotal / chunkTotal) * 1000) / 10 : 0,
    },
    embedding: state.embedding,
    deepsearch: {
      enabled: state.deepsearch.enabled,
      available: state.deepsearch.available,
      engine: state.deepsearch.engine,
      reason: state.deepsearch.reason,
    },
    started_at: state.startedAt,
    requests_served: state.requestsServed,
  };
}

// ---- read-only wiki tools (no generate/publish verb) ----

function wikiLibrary(state: any, args: any) {
  const lib = resolveLibraryArg(state.registry, args.library);
  if (checkVisibility(state.registry, lib.id, 'wiki', null, []) !== 'allow')
    throw new Error(`library '${lib.id}' is not visible to wiki tools`);
  return lib;
}

function callWikiPage(state: any, args: any) {
  const lib = wikiLibrary(state, args);
  const corpus = corpusPathFor(lib, state.root);
  const key = String(args.key ?? '');
  const pagePath = String(args.page ?? '');
  const target = String(args.target ?? '');
  if (!key && (!target || !pagePath)) throw new FilterError('key or target+page is required');
  const found = key ? lookupWikiKey(corpus, key) : lookupWikiPage(corpus, target, pagePath);
  if (found.status !== 'ok') throw new Error(`wiki page ${found.status}: ${found.reason}`);
  return { library: lib.id, page: found.page };
}

function callWikiClaims(state: any, args: any) {
  const lib = wikiLibrary(state, args);
  const claimKey = String(args.claimKey ?? '');
  const claims = loadClaims(corpusPathFor(lib, state.root));
  const selected = claimKey ? claims.filter((c) => c.claimKey === claimKey) : claims;
  return {
    library: lib.id,
    claims: selected.map((c) => ({
      id: c.id,
      claimKey: c.claimKey,
      statement: c.statement,
      evidence: c.evidence,
      status: c.status,
      label: c.label,
      source: c.source,
      compileKey: c.compileKey,
    })),
    total: selected.length,
  };
}

function callWikiStatus(state: any, args: any) {
  const lib = wikiLibrary(state, args);
  const store = typeof state.storeFor === 'function' ? state.storeFor(lib.id) : null;
  return { library: lib.id, ...wikiStatus(corpusPathFor(lib, state.root), store) };
}

// ---- WI12 traceability tools: forward to the shared WI8 helpers ----
//
// Zero traceability logic lives here (design §5 "MCP mirrors REST"): the bodies call the
// exact helpers behind the canonical /r/ operations, then project with the SAME
// parseSelection/applySelection pair the /r/ face uses. RpcError from the selection
// parser/projection translates to -32602 in the handler catch; the unknown-requirement
// case stays the single tool error (mirroring the canonical 404).

function mcpProjection(data: unknown, rawSelection: unknown) {
  return applySelection(data, parseSelection(rawSelection));
}

async function callTraceabilityRequirement(state: any, args: any) {
  // T1: exactly one of requirementId / requirementKey, mirrored from the canonical face
  // (the derived schema carries both as optional query-parameter arguments).
  const requirementId =
    args.requirementId === undefined ? undefined : String(args.requirementId).trim();
  const requirementKey =
    args.requirementKey === undefined ? undefined : String(args.requirementKey).trim();
  if ((requirementId && requirementKey) || (!requirementId && !requirementKey))
    throw new FilterError('exactly one of requirementId or requirementKey is required');
  try {
    return mcpProjection(
      await traceabilityRequirementQueryData(state, {
        ...(requirementId ? { requirementId } : {}),
        ...(requirementKey ? { requirementKey } : {}),
      }),
      args['@selection'],
    );
  } catch (e) {
    if (e instanceof TraceabilityRequirementNotFound)
      throw new Error(`requirement not found: ${requirementId ?? requirementKey}`);
    if (e instanceof RpcError) throw new FilterError(e.message);
    throw e;
  }
}

async function callTraceabilityGaps(state: any, args: any) {
  const kind = args.kind === undefined ? null : String(args.kind);
  return mcpProjection(await traceabilityGapsData(state, kind as any), args['@selection']);
}

async function callSymbolTrace(state: any, args: any) {
  const ref = String(args.ref ?? '').trim();
  if (!ref) throw new FilterError('ref is required');
  return mcpProjection(await symbolTraceData(state, ref), args['@selection']);
}

// T4: forward to the shared impact helper (same zero-logic-here rule). refs arrives as
// the flat string[] argument derived from the OpenAPI explode-form parameter; the array
// is passed through verbatim, no comma splitting.
async function callImpactAnalysis(state: any, args: any) {
  if (!Array.isArray(args.refs))
    throw new FilterError('refs must be a non-empty array of nop-code:/vfs: refs');
  return mcpProjection(
    await impactAnalysisData(state, {
      refs: args.refs.map((r: unknown) => String(r)),
      depth: args.depth,
    }),
    args['@selection'],
  );
}

// M2-WI9: forward to the same graph engine the canonical __graphNeighbors/__graphPath
// operations use (flat arguments, same defaults, same not-found error when no graph is
// configured). The optional library argument resolves through the same registry and
// visibility gate as the canonical face.
function mcpRpcGraph(state: any, library?: string | null): LoadedGraph | null {
  const curated = loadConfigGraph(state.config);
  if (!curated) return null;
  if (library === undefined || library === null || library === '') return curated;
  const lib = resolveLibraryArg(state.registry, library);
  if (checkVisibility(state.registry, lib.id, 'graph', null, []) !== 'allow')
    throw new RpcError('nop.err.kq.auth.permission-denied', `library not visible: ${lib.id}`);
  return loadLibraryGraph(curated, lib.id, corpusPathFor(lib, state.root));
}

function callGraphNeighbors(state: any, args: any) {
  const g = mcpRpcGraph(state, args.library);
  if (!g) throw new RpcError('nop.err.kq.doc.not-found', 'concept map not available');
  const kindsRaw = args.kinds;
  return (
    graphNeighbors(g, String(args.id), {
      depth: Number(args.depth ?? 1),
      limit: Number(args.limit ?? 20),
      kinds: kindsRaw
        ? new Set(String(kindsRaw).split(',').map((k: string) => k.trim()))
        : undefined,
    } as GraphQuery) ?? { node: null, nodes: [], edges: [], truncated: false }
  );
}

function callGraphPath(state: any, args: any) {
  const g = mcpRpcGraph(state, args.library);
  if (!g) throw new RpcError('nop.err.kq.doc.not-found', 'concept map not available');
  return graphPath(
    g,
    String(args.from ?? ''),
    String(args.to ?? ''),
    Number(args.maxHops ?? 4),
    Number(args.limit ?? 5),
  );
}

// M3-WI8: forward to the exact shared field-impact engine behind the canonical
// __fieldImpact operation (no graph logic lives in the MCP layer).
function callFieldImpact(state: any, args: any) {
  return mcpProjection(fieldImpactData(state, args, args), args['@selection']);
}

// M-K6: forward to the shared check-results helper (same zero-logic-here rule); filters
// are plain strings — an unknown status just filters to the honest empty set.
function callModelChecks(state: any, args: any) {
  const filters: ModelCheckFilters = {};
  if (args.tool !== undefined) filters.tool = String(args.tool);
  if (args.status !== undefined) filters.status = String(args.status);
  if (args.model !== undefined) filters.model = String(args.model);
  return mcpProjection(modelChecksFor(state.koStoreFor(), filters), args['@selection']);
}

// M3-WI9: forward to the shared derived-knowledge helper (same zero-logic-here rule);
// filters are plain strings and unknown values just filter to the honest empty set.
function callDerivedKnowledge(state: any, args: any) {
  const filters: DerivedKnowledgeFilters = {};
  for (const key of ['epistemic', 'channel', 'kind', 'subject', 'scope'] as const)
    if (args[key] !== undefined) filters[key] = String(args[key]);
  return mcpProjection(derivedKnowledgeFor(state.koStoreFor(), filters), args['@selection']);
}

export function createMcpHandler({
  getState,
  log = () => {},
}: {
  getState: () => any;
  log?: (...m: string[]) => void;
}) {
  return async function handle(message: any) {
    const { id, method, params } = message || {};
    const reply = (result: any) => ({ jsonrpc: '2.0', id, result });

    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
      case 'notifications/initialized':
        return null; // notification: no reply
      case 'tools/list':
        return reply({ tools: TOOL_DEFINITIONS });
      case 'tools/call': {
        const name = params?.name;
        const tool = TOOL_DEFINITIONS.find((t) => t.name === name);
        if (!tool) return fail(id, -32602, `unknown tool: ${name}`);
        const args = params?.arguments || {};
        // schema gate before any state access: required fields and enum members are the
        // protocol's job here, value ranges belong to the validators below
        for (const key of tool.inputSchema.required ?? []) {
          if (args[key] === undefined) return fail(id, -32602, `missing required argument: ${key}`);
        }
        if (
          name === 'domain' &&
          args.table !== undefined &&
          !['glossary', 'terms', 'concepts'].includes(args.table)
        ) {
          return fail(id, -32602, `table '${args.table}' is not glossary|terms|concepts`);
        }
        if (name === 'search' && args.limit !== undefined) {
          const n = Number(args.limit);
          if (!Number.isInteger(n) || n < 1 || n > 100)
            return fail(id, -32602, 'limit must be an integer 1-100');
        }
        // WI12: the gap kind binds to the frozen union carried by the DERIVED schema's
        // enum; an unknown value is the protocol error with the allowed union, mirroring
        // the canonical invalid-parameter behavior (which reports the same union).
        if (name === 'traceability_gaps' && args.kind !== undefined) {
          const allowed: string[] = tool.inputSchema.properties?.kind?.enum ?? [];
          if (!allowed.includes(String(args.kind)))
            return fail(
              id,
              -32602,
              `unknown gap kind: ${args.kind} (allowed: ${allowed.join('|')})`,
            );
        }
        const state = getState();
        // index-backed tools keep the protocol-level "no index" error (pre-A2 contract);
        // chapter/domain read corpus/artifact files and work without an index
        if (!state.store && ['search', 'deepsearch', 'stats'].includes(name)) {
          return fail(id, -32002, 'index not built; run index.ts first');
        }
        const controller = new AbortController(); // deepsearch honors client cancellation
        try {
          switch (name) {
            case 'search':
              return textResult(id, await callSearch(state, args, log));
            case 'deepsearch':
              return textResult(id, await callDeepsearch(state, args, controller.signal));
            case 'domain':
              return textResult(id, callDomain(state, args));
            case 'chapter':
              return textResult(id, await callChapter(state, args));
            case 'stats':
              return textResult(id, callStats(state));
            case 'wiki_page':
              return textResult(id, callWikiPage(state, args));
            case 'wiki_claims':
              return textResult(id, callWikiClaims(state, args));
            case 'wiki_status':
              return textResult(id, callWikiStatus(state, args));
            case 'traceability_requirement':
              return textResult(id, await callTraceabilityRequirement(state, args));
            case 'traceability_gaps':
              return textResult(id, await callTraceabilityGaps(state, args));
            case 'symbol_trace':
              return textResult(id, await callSymbolTrace(state, args));
            case 'impact_analysis':
              return textResult(id, await callImpactAnalysis(state, args));
            case 'graph_neighbors':
              return textResult(id, callGraphNeighbors(state, args));
            case 'graph_path':
              return textResult(id, callGraphPath(state, args));
            case 'field_impact':
              return textResult(id, callFieldImpact(state, args));
            case 'model_checks':
              return textResult(id, callModelChecks(state, args));
            case 'derived_knowledge':
              return textResult(id, callDerivedKnowledge(state, args));
            case 'capability_denominator':
            case 'capability_coverage':
            case 'semantic_validate':
            case 'semantic_prove':
            case 'semantic_analyze_change':
            case 'field_certificate':
            case 'field_channel_negation':
            case 'runtime_differential':
            case 'quantity_obligations':
            case 'derived_family':
            case 'unified_change_plan':
            case 'draft_validate':
              return textResult(id, runCapabilityProjection(name, args));
            default:
              return fail(id, -32602, `unknown tool: ${name}`);
          }
        } catch (e) {
          if (e instanceof RpcError) return fail(id, -32602, e.message);
          if (e instanceof CapabilityProjectionError) return fail(id, -32602, e.message);
          if (e instanceof FilterError) return fail(id, -32602, e.message);
          log(`mcp: ${name} failed: ${(e as Error).stack || String(e)}`);
          return toolError(id, String((e as Error).message || e));
        }
      }
      case 'ping':
        return reply({});
      default:
        if (method?.startsWith('notifications/')) return null;
        return fail(id, -32601, `method not found: ${method}`);
    }
  };
}

// stdin/stdout loop: one JSON-RPC message per line, replies flushed per line.
export function runMcpStdio(
  {
    getState,
    log = () => {},
    input = process.stdin,
    output = process.stdout,
  }: { getState: () => any; log?: (...m: string[]) => void; input?: any; output?: any } = {} as any,
) {
  const handle = createMcpHandler({ getState, log });
  const rl = createInterface({ input });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      const reply = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } };
      output.write(`${JSON.stringify(reply)}\n`);
      return;
    }
    handle(message)
      .then((reply) => {
        if (reply) output.write(`${JSON.stringify(reply)}\n`);
      })
      .catch((e: unknown) => {
        log(`mcp: handler threw: ${(e as Error).stack || String(e)}`);
        const reply = {
          jsonrpc: '2.0',
          id: message?.id ?? null,
          error: { code: -32603, message: 'internal error' },
        };
        output.write(`${JSON.stringify(reply)}\n`);
      });
  });
  return rl;
}
