// src/api-catalog.ts — THE single operation registry (service-discovery convention
// docs/architecture/service-discovery-convention.md: one declaration, many projections).
//
// Every public operation is declared exactly once here, carrying: REST `path` (legacy
// unversioned routes declared as-is), optional canonical RPC name, scope, summary,
// one-line usage, an executable `example` request object, params and returns.
// `apiCatalog()` (GET /api), `capabilities.ts` (GET /v1/capabilities) and
// `openapi-projected.ts` (GET /openapi.json) are pure projections of this registry —
// a second hand-maintained endpoint list is a defect.
//
// Design: one-line descriptions, params as "name: meaning (type, default)" strings,
// no verbose schema trees. AI reads GET /api once, then navigates docs → chapters →
// full text (or search first). Every data endpoint also embeds a one-line `usage`
// so a single response is self-describing without prior catalog knowledge.

export interface OperationExample {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface OperationEntry {
  /** stable operation id (operationId in the OpenAPI projection) */
  id: string;
  /** HTTP methods this operation answers */
  methods: string[];
  /** REST path as served (legacy unversioned, /v1, or /r/{BizObj}__{method}) */
  path: string;
  /** canonical RPC operation name (`BizObj__method`) this operation exposes or adapts */
  rpc?: string;
  /** required token scope; null = public/discovery (never requires auth) */
  scope: string | null;
  /** one-line summary (the legacy `d` field, converged verbatim) */
  summary: string;
  /** one line: when to call this and what it returns */
  usage: string;
  /** complete executable request (method, path, minimal legal headers/body) */
  example: OperationExample;
  /**
   * exact legacy `ex` string served at GET /api; present only for entries that had one —
   * the /api view is wire-frozen, so this field preserves the historical value verbatim.
   */
  legacyEx?: string;
  params?: Record<string, string>;
  returns?: string;
  /** false = not listed in the legacy GET /api view (discovery endpoints themselves) */
  legacyCatalog?: boolean;
}

/** The one registry. Order is the /api listing order (wire-frozen). */
export const OPERATIONS: OperationEntry[] = [
  {
    id: 'api-catalog',
    methods: ['GET'],
    path: '/api',
    scope: null,
    summary: 'this catalog',
    usage: 'Read once to discover every operation; each data response also embeds its usage line.',
    example: { method: 'GET', path: '/api' },
    returns: '{name,version,howto,endpoints[]}',
  },
  {
    id: 'legacy-openapi',
    methods: ['GET'],
    path: '/v1/openapi.json',
    scope: null,
    summary:
      'machine-readable OpenAPI 3.0 contract for the versioned /v1 surface (guidance block, error taxonomy)',
    usage:
      'Frozen legacy contract for /v1; the successor discovery document is GET /openapi.json.',
    example: { method: 'GET', path: '/v1/openapi.json' },
    legacyEx: '/v1/openapi.json',
    returns: 'OpenAPI 3.0 document',
  },
  {
    id: 'v1-search',
    methods: ['GET', 'POST'],
    path: '/v1/search',
    scope: 'search',
    summary:
      'versioned search: same params as /search plus a deterministic guidance block (coverage/related_terms/follow_ups/dig_deeper/filters_seen) and unified {error:{code,message}} errors',
    usage:
      'Content search over the indexed corpus; returns ranked hits with snippets plus a guidance block.',
    example: { method: 'GET', path: '/v1/search?q=response%20code%2005' },
    legacyEx: '/v1/search?q=response%20code%2005',
    params: { q: 'query text (required)', limit: 'max hits 1-100 (int, default 8)' },
    returns: '{results,total,degraded,timings,guidance}',
  },
  {
    id: 'v1-deepsearch',
    methods: ['POST'],
    path: '/v1/deepsearch',
    scope: 'deepsearch',
    summary:
      'versioned deepsearch: same contract as /deepsearch with unified error taxonomy (503 llm-unavailable instead of a bare 500)',
    usage:
      'Multi-round question answering over the corpus; returns an answer with verified citations and evidence.',
    example: {
      method: 'POST',
      path: '/v1/deepsearch',
      headers: { 'content-type': 'application/json' },
      body: { q: 'response code 05' },
    },
    params: { q: 'question (required)', filter: 'object', options: '{max_rounds}' },
    returns: '{answer,citations,unsupported,evidence,stats,flags,degraded}',
  },
  {
    id: 'v1-deepsearch-stream',
    methods: ['POST'],
    path: '/v1/deepsearch/stream',
    scope: 'deepsearch',
    summary:
      'versioned deepsearch as an SSE stream: same body/budget as /v1/deepsearch; events status→(kernel progress)→synthesis→done|error, heartbeat comments every 15s, disconnect cancels',
    usage:
      'Streaming form of /v1/deepsearch; consumes SSE events until done or error, heartbeat keeps the connection alive.',
    example: {
      method: 'POST',
      path: '/v1/deepsearch/stream',
      headers: { 'content-type': 'application/json' },
      body: { q: 'response code 05' },
    },
    params: {
      q: 'question (required)',
      filter: 'object',
      options: '{max_rounds}',
      preset: 'quick|standard|deep',
    },
    returns: 'text/event-stream',
  },
  {
    id: 'v1-graph-neighbors',
    methods: ['GET'],
    path: '/v1/graph/neighbors',
    rpc: 'KnowledgeQueryApi__graphNeighbors',
    scope: 'graph',
    summary:
      'deterministic structure-graph BFS neighbors (glossary terms + extracted structures, typed edges: co-occurs/field-of/enumerates/relates-to/uses-message/parent-of/key-field-of)',
    usage:
      'Structure-graph exploration; returns typed neighbor nodes and edges for one node id.',
    example: { method: 'GET', path: '/v1/graph/neighbors?id=term:0100&depth=1&kinds=field-of,uses-message' },
    legacyEx: '/v1/graph/neighbors?id=term:0100&depth=1&kinds=field-of,uses-message',
    params: {
      id: 'node id (required, str; e.g. term:0100 or org-a/specs/structure/field/sample-field-22)',
      depth: '1-3 (int, default 1)',
      kinds: 'comma-separated edge-kind filter (str, optional)',
      limit: 'per-level cap 1-100 (int, default 20)',
    },
    returns: '{node,nodes,edges,truncated}',
  },
  {
    id: 'v1-graph-path',
    methods: ['GET'],
    path: '/v1/graph/path',
    rpc: 'KnowledgeQueryApi__graphPath',
    scope: 'graph',
    summary:
      'deterministic shortest path between two graph nodes (BFS, ties broken by node-id sequence)',
    usage: 'Structure-graph navigation; returns the shortest path(s) between two node ids.',
    example: { method: 'GET', path: '/v1/graph/path?from=term:0100&to=term:pos-condition-code' },
    legacyEx: '/v1/graph/path?from=term:0100&to=term:pos-condition-code',
    params: {
      from: 'node id (required, str)',
      to: 'node id (required, str)',
      'max-hops': '1-4 (int, default 3)',
      limit: 'equal-length paths returned 1-5 (int, default 1)',
    },
    returns: '{found,hops,paths:[{path,edges}]}',
  },
  {
    id: 'v1-traceability-requirement',
    methods: ['GET'],
    path: '/v1/traceability/requirement',
    rpc: 'KnowledgeQueryApi__traceability',
    scope: 'search',
    summary:
      'T1 traceability chain by requirementId (version) or requirementKey (resolved accepted version); exactly one query parameter; ambiguous keys are 409 nop.err.kq.traceability.ambiguous-key, unknown/no-accepted 404, parameter errors 400; thin adapter over KnowledgeQueryApi__traceability',
    usage:
      'T1 requirement coverage question; returns the traceability chain, typed gaps and coverage for one requirement.',
    example: { method: 'GET', path: '/v1/traceability/requirement?requirementKey=acme%3Areq-1' },
    legacyEx: '/v1/traceability/requirement?requirementKey=acme%3Areq-1',
    params: {
      requirementId: 'ko_ version id (exclusive with requirementKey, str)',
      requirementKey: 'logical key <authority>:<key> (exclusive with requirementId, str)',
    },
    returns:
      '{requirementId,requirementKey?,versionState,chain:[...],gaps:[...],coverage:{implemented,verified},fingerprintState}',
  },
  {
    id: 'v1-traceability-requirement-by-id',
    methods: ['GET'],
    path: '/v1/traceability/requirement/{id}',
    rpc: 'KnowledgeQueryApi__traceability',
    scope: 'search',
    summary:
      'WI8 traceability chain for one requirement (implements/verifies/derived-from legs + typed gaps + coverage); thin adapter over KnowledgeQueryApi__traceability',
    usage:
      'Frozen by-id form of the T1 chain; returns legs, typed gaps and coverage for one requirement id.',
    example: { method: 'GET', path: '/v1/traceability/requirement/ko_req_1' },
    params: { id: 'knowledge-object requirement id (required, str)' },
    returns:
      '{requirementId,chain:[{leg,direction,to,resolved,anchor?,evidence?}],gaps:[{kind,leg,expectedTarget,reason,ref?}],coverage:{implemented,verified},fingerprintState}',
  },
  {
    id: 'v1-traceability-gaps',
    methods: ['GET'],
    path: '/v1/traceability/gaps',
    rpc: 'KnowledgeQueryApi__traceabilityGaps',
    scope: 'search',
    summary:
      'WI8 per-requirement gap report — "which requirements lack tests" = ?kind=untested; thin adapter over KnowledgeQueryApi__traceabilityGaps; empty lists are answers, never errors',
    usage:
      'Per-requirement gap report over the knowledge-object store; returns the requirement rowset with per-requirement coverage and gaps.',
    example: { method: 'GET', path: '/v1/traceability/gaps?kind=untested' },
    legacyEx: '/v1/traceability/gaps?kind=untested',
    params: {
      kind: 'optional gap filter: unimplemented|untested|unresolved-link|degraded-anchor',
    },
    returns: '{requirements:[{requirementId,coverage,gaps,fingerprintState}],total,kinds}',
  },
  {
    id: 'v1-traceability-symbol',
    methods: ['GET'],
    path: '/v1/traceability/symbol/{ref}',
    rpc: 'KnowledgeQueryApi__symbolTrace',
    scope: 'search',
    summary:
      'WI8 reverse trace: objects anchoring or linking to a code-symbol/vfs ref ("which code has no requirement" = the empty-object answer); thin adapter over KnowledgeQueryApi__symbolTrace',
    usage:
      'Reverse trace from a nop-code:/vfs: anchor ref; returns the objects linking to or anchoring it.',
    example: { method: 'GET', path: '/v1/traceability/symbol/nop-code%3Asvc%3Aorder' },
    legacyEx: '/v1/traceability/symbol/nop-code%3Asvc%3Aorder',
    params: { ref: 'nop-code:/vfs: anchor ref or ko id (required, URL-encoded str)' },
    returns:
      '{ref,objects:[{id,type,title,leg,direction,resolved,evidence?}],total,fingerprintState}',
  },
  {
    id: 'v1-traceability-impact',
    methods: ['GET'],
    path: '/v1/traceability/impact',
    rpc: 'KnowledgeQueryApi__impactAnalysis',
    scope: 'search',
    summary:
      'T4 impact analysis: requirements affected by nop-code:/vfs: refs, dependents along reverse depends-on to depth (1-3), regression tests, dependency cycles, honest gaps + warnings; thin adapter over KnowledgeQueryApi__impactAnalysis',
    usage:
      'T4 impact question; returns affected/dependent requirements, regression tests, cycles and honest warnings for the given refs.',
    example: {
      method: 'GET',
      path: '/v1/traceability/impact?refs=nop-code%3Asvc%3Aorder&refs=vfs%3A%2Fapp%2Fmeta&depth=2',
    },
    legacyEx: '/v1/traceability/impact?refs=nop-code%3Asvc%3Aorder&refs=vfs%3A%2Fapp%2Fmeta&depth=2',
    params: {
      refs: 'repeated query parameter, one percent-encoded nop-code:/vfs: ref each (required, array)',
      depth: 'reverse depends-on expansion depth 1-3 (int, default 1)',
    },
    returns:
      '{refs,affectedRequirements:[{requirementId,requirementKey?,via:[{kind,ref,sourceObjectId?}]}],dependentRequirements:[{requirementId,requirementKey?,viaRequirementId,depth}],regressionTests,gaps,dependencyCycles,fingerprintState,truncated,warnings}',
  },
  {
    id: 'v1-model-checks',
    methods: ['GET'],
    path: '/v1/model/checks',
    rpc: 'KnowledgeQueryApi__modelChecks',
    scope: 'search',
    summary:
      'M-K6 model-check-result retrieval over the knowledge-object store: state-machine proof checks (four-state) + consistency findings (error|warn), honest FAIL/error results included as-is; thin adapter over KnowledgeQueryApi__modelChecks; empty answers are answers, never errors',
    usage:
      'Check-result retrieval over the knowledge-object store; returns proof and consistency checks with tool provenance and model anchors.',
    example: { method: 'GET', path: '/v1/model/checks?status=VACUOUS-BY-CONSTRUCTION' },
    legacyEx: '/v1/model/checks?status=VACUOUS-BY-CONSTRUCTION',
    params: {
      tool: 'producer name filter, e.g. nop-app-erp:check-state-machine-proofs (str)',
      status: 'result status filter: PASS|FAIL|NOT-APPLICABLE|VACUOUS-BY-CONSTRUCTION or error|warn (str, native scale verbatim)',
      model: 'anchored model filter: state-machine bean or finding entity (str)',
    },
    returns:
      '{filters:{tool,status,model},checks:[{objectId,tool,model,checkId,status,sourceFormat,modelFile,detail,anchors}],counts:{<status>:n},total}',
  },
  {
    id: 'v1-knowledge-derived',
    methods: ['GET'],
    path: '/v1/knowledge/derived',
    rpc: 'KnowledgeQueryApi__derivedKnowledge',
    scope: 'search',
    summary:
      'M3-WI9 derived-knowledge retrieval over the knowledge-object store: knowledge-report-v1 entries (checks/facts/signals/judgments) with their epistemic class, judgment entries read-only with actor/rationale; thin adapter over KnowledgeQueryApi__derivedKnowledge; empty answers are answers, never errors',
    usage:
      'Derived-knowledge retrieval over the knowledge-object store; returns checks/facts/signals/judgments entries with their epistemic class.',
    example: { method: 'GET', path: '/v1/knowledge/derived?epistemic=judged' },
    legacyEx: '/v1/knowledge/derived?epistemic=judged',
    params: {
      epistemic: 'epistemic class filter: proved|measured|heuristic|judged (str)',
      channel: 'report channel filter: checks|facts|signals|judgments (str)',
      kind: 'entry kind filter (str)',
      subject: 'entry subject filter (str)',
      scope: 'entry scope filter (str)',
    },
    returns:
      '{filters:{epistemic,channel,kind,subject,scope},items:[{objectId,epistemic,channel,kind?,subject?,scope?,question?,verdict?,actor?,rationale?}],counts:{byEpistemic,byChannel},malformed,skipped,total}',
  },
  {
    id: 'docs-list',
    methods: ['GET'],
    path: '/docs',
    scope: null,
    summary: 'list indexed documents',
    usage:
      'Enumerate indexed documents; returns targets with org/system/class metadata — pick one, then read its chapter map.',
    example: { method: 'GET', path: '/docs?org=acme&class=D&limit=20' },
    legacyEx: '/docs?org=acme&class=D&limit=20',
    params: {
      org: 'first path-segment filter, e.g. acme (str)',
      system: 'second path-segment filter (str)',
      class: 'doc class A|B|C|D|E (str)',
      q: 'path-substring filter on target (str). For CONTENT search use /search, not this.',
      limit: 'max rows 1-500 (int, default 100)',
      offset: 'skip N rows (int, default 0)',
    },
    returns: '{total,docs:[{target,org,system,class,chunks,indexed_at}]}',
  },
  {
    id: 'doc-chapters',
    methods: ['GET'],
    path: '/docs/{target}',
    scope: null,
    summary:
      'chapter map of one document: every chapter with title, summary, pages, keywords, chunk count. Same data at /doc-structure?doc=.',
    usage:
      'Chapter map of one document; returns title+summary per chapter — pick a chapter file for full text.',
    example: { method: 'GET', path: '/docs/org-b/specs/data-dictionary/response-codes' },
    legacyEx: '/docs/org-b/specs/data-dictionary/response-codes  (see /docs?org=org-b first)',
    params: {
      target: 'doc path in URL (e.g. /docs/org-a/handbook/user-guide) or ?doc= query param',
    },
    returns:
      '{doc,class,chapter_count,chapters:[{file,seq,title,summary,pages,keywords,chunks}]}',
  },
  {
    id: 'chapter-text',
    methods: ['GET'],
    path: '/chapter',
    scope: null,
    summary: 'full markdown text of one chapter',
    usage: 'Full chapter text; returns the markdown body plus doc/chapter identity and pages.',
    example: { method: 'GET', path: '/chapter?doc=org-a/handbook/user-guide&file=01-intro.md' },
    legacyEx: 'GET /docs?org=acme&limit=5 then /chapter?doc=<target>&file=<from chapter map>',
    params: {
      doc: 'doc target path (required, str)',
      file: 'chapter .md filename from /docs/{target} (required, str)',
    },
    returns: '{doc,chapter_file,title,summary,pages,text}',
  },
  {
    id: 'search',
    methods: ['GET', 'POST'],
    path: '/search',
    scope: null,
    summary:
      'hybrid FTS5+vector search; ranked snippets with provenance (useful when you do not know which doc holds the answer)',
    usage:
      'Hybrid search; returns ranked snippets with provenance — fetch full text via /chapter next.',
    example: { method: 'GET', path: '/search?q=response%20code%2005&limit=5' },
    legacyEx: '/search?q=response%20code%2005&limit=5',
    params: {
      q: 'query text (required, str)',
      limit: 'max hits 1-100 (int, default 8)',
      'org,system,class,kind,doc,chapter': 'flat equality filters (str, GET only)',
      filter:
        'JSON filter tree: {field,operator,value} leaf, operators =,!=,in,not_in; or {operator:AND|OR,conditions:[...]}. Fields: org,system,doc,chapter,class,kind,keywords,pages',
      deep: 'true = pseudo-relevance feedback expansion for better recall (bool|JSON)',
      debug: 'true = per-channel ranks + stage timings (bool)',
    },
    returns:
      '{results:[{doc,chapter_file,title,pages,score,summary_snippet,text_snippet,source}],total,degraded,timings}',
  },
  {
    id: 'stats',
    methods: ['GET'],
    path: '/stats',
    scope: null,
    summary: 'index size, org/class distribution, vector coverage, freshness (stale/missing docs)',
    usage: 'Index overview; returns corpus size, coverage and freshness — enumerate docs via /docs.',
    example: { method: 'GET', path: '/stats' },
    returns: '{index,chunks,coverage,vectors,distribution,build,freshness}',
  },
  {
    id: 'health',
    methods: ['GET'],
    path: '/health',
    scope: null,
    summary: 'liveness + effective config summary',
    usage: 'Liveness probe; returns ok, uptime and the effective config summary.',
    example: { method: 'GET', path: '/health' },
    returns: '{ok,uptime_s,index,config}',
  },
  {
    id: 'baseline',
    methods: ['GET'],
    path: '/baseline',
    scope: null,
    summary: 'frozen regression query table (tests only)',
    usage: 'Frozen regression query table used by the baseline quality gate (tests only).',
    example: { method: 'GET', path: '/baseline' },
    returns: '{queries:[...]}',
  },
  {
    id: 'admin-reindex',
    methods: ['POST', 'GET', 'DELETE'],
    path: '/admin/reindex',
    scope: null,
    summary: 'trigger/poll/cancel a background reindex (POST needs {confirm:true})',
    usage:
      'Background reindex control; POST triggers (needs {confirm:true}), GET polls, DELETE cancels — returns the job summary.',
    example: {
      method: 'POST',
      path: '/admin/reindex',
      headers: { 'content-type': 'application/json' },
      body: { confirm: true },
    },
    returns: 'job summary {status,mode,elapsed_ms,exit_code,lines[]}',
  },
  {
    id: 'rpc-wiki-pages',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeWikiApi__pages',
    rpc: 'KnowledgeWikiApi__pages',
    scope: 'search',
    summary:
      'library-scoped published wiki pages only (drafts and other libraries are refused); requires the search scope; supports @selection',
    usage:
      'Canonical wiki-pages listing; returns published pages of one library with trust and compile provenance.',
    example: { method: 'GET', path: '/r/KnowledgeWikiApi__pages?library=default' },
    params: {
      library: 'registered library id (default: registry default)',
      target: 'optional wiki target (e.g. org-a/handbook) within this library',
    },
    returns:
      '{library,pages:[{key,target,page,title,text,trust,sourceKernel,compileKey,publishRunId,sourceUri}],total}',
  },
  {
    id: 'rpc-wiki-page',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeWikiApi__page',
    rpc: 'KnowledgeWikiApi__page',
    scope: 'search',
    summary:
      'one published wiki page by stable key or by target+page; not-found and unpublished have explicit reasons; requires the search scope; supports @selection',
    usage:
      'Canonical single wiki page fetch; returns the published page by key or by target+page.',
    example: {
      method: 'GET',
      path: '/r/KnowledgeWikiApi__page?target=org-a/handbook&page=01-intro.md',
    },
    params: {
      library: 'registered library id (default: registry default)',
      key: 'stable wiki key (sha256 of target + locked page path)',
      target: 'wiki target — required when key is absent',
      page: 'locked page path — required when key is absent',
    },
    returns:
      '{library,page:{key,target,page,title,text,trust,sourceKernel,compileKey,publishRunId,sourceUri}}',
  },
  {
    id: 'rpc-wiki-status',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeWikiApi__wikiStatus',
    rpc: 'KnowledgeWikiApi__wikiStatus',
    scope: 'search',
    summary:
      'published wiki status: page count, trust distribution, compileKey, sourceKernel and optional index chunk count; requires the search scope; supports @selection',
    usage:
      'Canonical wiki status; returns page count, trust distribution and compile provenance for one library.',
    example: { method: 'GET', path: '/r/KnowledgeWikiApi__wikiStatus?library=default' },
    params: { library: 'registered library id (default: registry default)' },
    returns:
      '{library,pageCount,trustDistribution,compileKey,sourceKernel,targets,indexedChunks}',
  },
  {
    id: 'rpc-traceability',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeQueryApi__traceability',
    rpc: 'KnowledgeQueryApi__traceability',
    scope: 'search',
    summary:
      'WI8 canonical traceability chain for one requirement (design §3): honest envelope with legs, typed gaps and real-leg coverage; requires the search scope; supports @selection',
    usage:
      'Canonical traceability chain; returns legs, typed gaps and real-leg coverage for one requirement id.',
    example: { method: 'GET', path: '/r/KnowledgeQueryApi__traceability?requirementId=ko_req_1' },
    params: { requirementId: 'knowledge-object requirement id (required)' },
    returns: '{requirementId,chain,gaps,coverage:{implemented,verified},fingerprintState}',
  },
  {
    id: 'rpc-traceability-gaps',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeQueryApi__traceabilityGaps',
    rpc: 'KnowledgeQueryApi__traceabilityGaps',
    scope: 'search',
    summary:
      'WI8 canonical per-requirement gap report; optional kind filter bound to the closed union unimplemented|untested|unresolved-link|degraded-anchor; requires the search scope; supports @selection',
    usage:
      'Canonical gap report; returns the per-requirement coverage/gap rowset with the closed kind union.',
    example: { method: 'GET', path: '/r/KnowledgeQueryApi__traceabilityGaps?kind=untested' },
    params: { kind: 'optional gap kind filter (see the closed union above)' },
    returns: '{requirements:[{requirementId,coverage,gaps,fingerprintState}],total,kinds}',
  },
  {
    id: 'rpc-symbol-trace',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeQueryApi__symbolTrace',
    rpc: 'KnowledgeQueryApi__symbolTrace',
    scope: 'search',
    summary:
      'WI8 canonical reverse trace from a nop-code:/vfs: ref or ko id to the objects linking to or anchoring it; a ref with zero hits is an empty objects array, not a 404; requires the search scope; supports @selection',
    usage:
      'Canonical reverse trace; returns the objects linking to or anchoring one ref (zero hits = empty array).',
    example: { method: 'GET', path: '/r/KnowledgeQueryApi__symbolTrace?ref=nop-code%3Asvc%3Aorder' },
    params: { ref: 'anchor ref or ko id (required)' },
    returns: '{ref,objects,total,fingerprintState}',
  },
  {
    id: 'rpc-impact-analysis',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeQueryApi__impactAnalysis',
    rpc: 'KnowledgeQueryApi__impactAnalysis',
    scope: 'search',
    summary:
      'T4 canonical impact analysis over the knowledge-object store (requirements-traceability §5.5): refs passed through verbatim (no comma splitting), the five affected-requirement traversal rules, reverse resolved depends-on dependents to depth, T2 regression tests, cycles, honest warnings; requires the search scope; supports @selection',
    usage:
      'Canonical impact analysis; returns affected/dependent requirements, regression tests, cycles and honest warnings for the given refs.',
    example: {
      method: 'GET',
      path: '/r/KnowledgeQueryApi__impactAnalysis?refs=nop-code%3Asvc%3Aorder&depth=1',
    },
    params: {
      refs: 'array of nop-code:/vfs: refs (required; on GET, repeated refs= parameters)',
      depth: 'integer 1-3, default 1 (optional)',
    },
    returns:
      '{refs,affectedRequirements,dependentRequirements,regressionTests,gaps,dependencyCycles,fingerprintState,truncated,warnings}',
  },
  {
    id: 'rpc-model-checks',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeQueryApi__modelChecks',
    rpc: 'KnowledgeQueryApi__modelChecks',
    scope: 'search',
    summary:
      'M-K6 canonical check-result retrieval over the knowledge-object store: §8 four-state proof verdicts and native error|warn finding severities, never folded into each other; an un-ingested tool or unknown status is an honest empty envelope, not an error; requires the search scope; supports @selection',
    usage:
      'Canonical check-result retrieval; returns proof and consistency checks with tool provenance and model anchors.',
    example: { method: 'GET', path: '/r/KnowledgeQueryApi__modelChecks?status=PASS' },
    params: {
      tool: 'producer name filter (optional)',
      status: 'result status filter, native scale verbatim (optional)',
      model: 'anchored model filter: bean or entity (optional)',
    },
    returns: '{filters:{tool,status,model},checks:[{objectId,tool,model,checkId,status,sourceFormat,modelFile,detail,anchors}],counts,total}',
  },
  {
    id: 'rpc-derived-knowledge',
    methods: ['GET', 'POST'],
    path: '/r/KnowledgeQueryApi__derivedKnowledge',
    rpc: 'KnowledgeQueryApi__derivedKnowledge',
    scope: 'search',
    summary:
      'M3-WI9 canonical derived-knowledge retrieval over the knowledge-object store: exact-match filters epistemic/channel/kind/subject/scope, post-filter counts, malformed body lines and skipped objects counted honestly; judgment entries read-only with actor/rationale; an absent store or unknown filter value is an empty envelope, not an error; requires the search scope; supports @selection',
    usage:
      'Canonical derived-knowledge retrieval; returns checks/facts/signals/judgments entries with epistemic class and honest counts.',
    example: { method: 'GET', path: '/r/KnowledgeQueryApi__derivedKnowledge?epistemic=judged' },
    params: {
      epistemic: 'epistemic class filter (optional)',
      channel: 'report channel filter (optional)',
      kind: 'entry kind filter (optional)',
      subject: 'entry subject filter (optional)',
      scope: 'entry scope filter (optional)',
    },
    returns:
      '{filters,items,counts:{byEpistemic,byChannel},malformed,skipped,total}',
  },
  {
    id: 'capabilities',
    methods: ['GET'],
    path: '/v1/capabilities',
    scope: null,
    summary: 'capability document: every operation with one-line usage and an executable example',
    usage: 'Agent discovery document; returns the full endpoint help projected from this registry.',
    example: { method: 'GET', path: '/v1/capabilities' },
    returns: '{service,version,apiVersion,description,auth,limits,endpoints[],links}',
    legacyCatalog: false,
  },
  {
    id: 'openapi',
    methods: ['GET'],
    path: '/openapi.json',
    scope: null,
    summary: 'OpenAPI 3.1 document projected from the operation registry',
    usage: 'Machine-readable discovery contract for standard OpenAPI toolchains.',
    example: { method: 'GET', path: '/openapi.json' },
    returns: 'OpenAPI 3.1 document',
    legacyCatalog: false,
  },
];

export interface EndpointDoc {
  m: string;
  p: string;
  d: string;
  params?: Record<string, string>;
  returns?: string;
  ex?: string;
}

export interface ApiCatalog {
  name: string;
  version: string;
  howto: string;
  endpoints: EndpointDoc[];
  deprecation_policy: string;
  deprecations: { route: string; since: string; removal: string; successor: string }[];
  deprecated: boolean;
  successor: string;
  removalDeadline: string;
}

export const API_VERSION = '0.2.0';

// The single deprecation declaration for GET /api (service-discovery convention
// §Deprecation: 90-day window default). Every /api deprecation marker is projected
// from this object — a second hand-written copy is a defect.
export const API_DEPRECATION = {
  route: '/api',
  since: '2026-12-26',
  removal: '2027-03-26',
  successor: '/v1/capabilities',
} as const;

// Legacy /api view: a pure projection of the registry, field-identical to the
// pre-registry hand-built catalog (wire-frozen; pinned by tests/golden.test.ts).
export function apiCatalog(): ApiCatalog {
  return {
    name: 'knowledge-query',
    version: API_VERSION,
    deprecation_policy:
      'Breaking changes ship only on /v1 with a major version bump; legacy (unversioned) ' +
      'routes are frozen byte-compatible. A route slated for removal is announced here ' +
      '(deprecations[]) and in docs/age-guides/api-changelog.md at least one minor version ' +
      'ahead, with its successor named — no silent removals.',
    deprecations: [API_DEPRECATION],
    deprecated: true,
    successor: API_DEPRECATION.successor,
    removalDeadline: API_DEPRECATION.removal,
    howto:
      'Explore: GET /docs?org=... to find a doc -> GET /docs/{target} for its chapter map ' +
      '(title+summary per chapter) -> GET /chapter?doc=&file= for full markdown text. ' +
      'Or GET /search?q=... first, then use hit.doc + hit.chapter_file in the two steps above. ' +
      'Cite as: doc target + chapter_file + PDF pages.',
    endpoints: OPERATIONS.filter((op) => op.legacyCatalog !== false).map((op) => {
      const doc: EndpointDoc = { m: op.methods.join(','), p: op.path, d: op.summary };
      if (op.params) doc.params = op.params;
      if (op.returns) doc.returns = op.returns;
      if (op.legacyEx !== undefined) doc.ex = op.legacyEx;
      return doc;
    }),
  };
}

// One-line usage strings embedded in data responses (self-describing without /api).
export const USAGE = {
  docs: 'GET /docs — list docs; filter: org, system, class, q (path substring — for CONTENT use /search), limit(<=500), offset. Next: GET /docs/{target} for chapters.',
  docStructure:
    'Doc chapter map — pick a chapter file, then GET /chapter?doc=&file= for full text. Search siblings via /search?q=...&doc=.',
  chapter:
    'Full chapter text (markdown). If text is near-empty, the source chapter was heading-only — try a sibling or /search. Sibling chapters: GET /docs/{doc}. Related hits: /search with filter {doc}.',
  search:
    'Snippets only — for full context GET /chapter?doc=<hit.doc>&file=<hit.chapter_file>. Chapter map: GET /docs/<hit.doc>. total = fused candidates pre-MMR; results = returned top-k.',
  stats: 'Overview only — enumerate docs via GET /docs.',
  graph:
    'Deterministic structure graph over glossary terms and extracted structures. Node ids are graph node ids (term:<id> or <org>/<system>/structure/<type>/<fileId>); structure targets double as search docs. Next: /v1/search?q= for content, /v1/chapter for text.',
  traceability:
    'WI8 coverage questions over the knowledge-object store (absent store = honest empty answer). requirement?requirementId=|requirementKey= = one chain by version or resolved logical key (T1; ambiguous keys 409); requirement/{id} = the frozen by-id chain; gaps?kind= = per-requirement gap report (key rowset with conflicts/unresolvedKeys); symbol/{ref} = reverse trace from an anchor ref; impact?refs=&depth= = T4 impact analysis (repeated percent-encoded refs params). Canonical forms: /r/KnowledgeQueryApi__traceability(-Gaps), /r/KnowledgeQueryApi__symbolTrace, /r/KnowledgeQueryApi__impactAnalysis.',
  modelChecks:
    'M-K6 check-result retrieval over the knowledge-object store (absent store / un-ingested tool / unknown status = honest empty answer): proof four-state + consistency error|warn results with tool provenance and model anchors. Filters: tool, status, model. Canonical form: /r/KnowledgeQueryApi__modelChecks.',
  derivedKnowledge:
    'M3-WI9 derived-knowledge retrieval over the knowledge-object store (absent store / unknown filter value = honest empty answer): checks/facts/signals/judgments with their epistemic class, exact-match filters epistemic/channel/kind/subject/scope, post-filter counts, malformed lines and skipped objects counted; judgment entries are READ-ONLY and carry actor/rationale. Canonical form: /r/KnowledgeQueryApi__derivedKnowledge.',
} as const;
