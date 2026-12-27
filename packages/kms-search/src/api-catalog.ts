// src/api-catalog.ts — THE single operation registry (service-discovery convention
// docs/architecture/service-discovery-convention.md: one declaration, many projections).
//
// Every public operation is declared exactly once here, carrying its canonical REST
// `path` (/r/{BizObj}__{method}), scope, summary, one-line usage, an executable
// `example` request object, params and returns. M2-WI2 zero-compat: the legacy
// unversioned and /v1 entries are removed — this registry is canonical-only.
// `openapi-projected.ts` (GET /openapi.json) is a pure projection of this registry.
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
  params?: Record<string, string>;
  returns?: string;
}

/** The one registry. */
export const OPERATIONS: OperationEntry[] = [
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
    id: 'rpc-wiki-pages',
    methods: ['GET', 'POST'],
    path: '/r/NopKmsWikiApi__pages',
    rpc: 'NopKmsWikiApi__pages',
    scope: 'search',
    summary:
      'library-scoped published wiki pages only (drafts and other libraries are refused); requires the search scope; supports @selection',
    usage:
      'Canonical wiki-pages listing; returns published pages of one library with trust and compile provenance.',
    example: { method: 'GET', path: '/r/NopKmsWikiApi__pages?library=default' },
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
    path: '/r/NopKmsWikiApi__page',
    rpc: 'NopKmsWikiApi__page',
    scope: 'search',
    summary:
      'one published wiki page by stable key or by target+page; not-found and unpublished have explicit reasons; requires the search scope; supports @selection',
    usage:
      'Canonical single wiki page fetch; returns the published page by key or by target+page.',
    example: {
      method: 'GET',
      path: '/r/NopKmsWikiApi__page?target=org-a/handbook&page=01-intro.md',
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
    path: '/r/NopKmsWikiApi__wikiStatus',
    rpc: 'NopKmsWikiApi__wikiStatus',
    scope: 'search',
    summary:
      'published wiki status: page count, trust distribution, compileKey, sourceKernel and optional index chunk count; requires the search scope; supports @selection',
    usage:
      'Canonical wiki status; returns page count, trust distribution and compile provenance for one library.',
    example: { method: 'GET', path: '/r/NopKmsWikiApi__wikiStatus?library=default' },
    params: { library: 'registered library id (default: registry default)' },
    returns:
      '{library,pageCount,trustDistribution,compileKey,sourceKernel,targets,indexedChunks}',
  },
  {
    id: 'rpc-traceability',
    methods: ['GET', 'POST'],
    path: '/r/NopKmsSearchApi__traceability',
    rpc: 'NopKmsSearchApi__traceability',
    scope: 'search',
    summary:
      'WI8 canonical traceability chain for one requirement (design §3): honest envelope with legs, typed gaps and real-leg coverage; requires the search scope; supports @selection',
    usage:
      'Canonical traceability chain; returns legs, typed gaps and real-leg coverage for one requirement id.',
    example: { method: 'GET', path: '/r/NopKmsSearchApi__traceability?requirementId=ko_req_1' },
    params: { requirementId: 'knowledge-object requirement id (required)' },
    returns: '{requirementId,chain,gaps,coverage:{implemented,verified},fingerprintState}',
  },
  {
    id: 'rpc-traceability-gaps',
    methods: ['GET', 'POST'],
    path: '/r/NopKmsSearchApi__traceabilityGaps',
    rpc: 'NopKmsSearchApi__traceabilityGaps',
    scope: 'search',
    summary:
      'WI8 canonical per-requirement gap report; optional kind filter bound to the closed union unimplemented|untested|unresolved-link|degraded-anchor; requires the search scope; supports @selection',
    usage:
      'Canonical gap report; returns the per-requirement coverage/gap rowset with the closed kind union.',
    example: { method: 'GET', path: '/r/NopKmsSearchApi__traceabilityGaps?kind=untested' },
    params: { kind: 'optional gap kind filter (see the closed union above)' },
    returns: '{requirements:[{requirementId,coverage,gaps,fingerprintState}],total,kinds}',
  },
  {
    id: 'rpc-symbol-trace',
    methods: ['GET', 'POST'],
    path: '/r/NopKmsSearchApi__symbolTrace',
    rpc: 'NopKmsSearchApi__symbolTrace',
    scope: 'search',
    summary:
      'WI8 canonical reverse trace from a nop-code:/vfs: ref or ko id to the objects linking to or anchoring it; a ref with zero hits is an empty objects array, not a 404; requires the search scope; supports @selection',
    usage:
      'Canonical reverse trace; returns the objects linking to or anchoring one ref (zero hits = empty array).',
    example: { method: 'GET', path: '/r/NopKmsSearchApi__symbolTrace?ref=nop-code%3Asvc%3Aorder' },
    params: { ref: 'anchor ref or ko id (required)' },
    returns: '{ref,objects,total,fingerprintState}',
  },
  {
    id: 'rpc-impact-analysis',
    methods: ['GET', 'POST'],
    path: '/r/NopKmsSearchApi__impactAnalysis',
    rpc: 'NopKmsSearchApi__impactAnalysis',
    scope: 'search',
    summary:
      'T4 canonical impact analysis over the knowledge-object store (requirements-traceability §5.5): refs passed through verbatim (no comma splitting), the five affected-requirement traversal rules, reverse resolved depends-on dependents to depth, T2 regression tests, cycles, honest warnings; requires the search scope; supports @selection',
    usage:
      'Canonical impact analysis; returns affected/dependent requirements, regression tests, cycles and honest warnings for the given refs.',
    example: {
      method: 'GET',
      path: '/r/NopKmsSearchApi__impactAnalysis?refs=nop-code%3Asvc%3Aorder&depth=1',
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
    path: '/r/NopKmsSearchApi__modelChecks',
    rpc: 'NopKmsSearchApi__modelChecks',
    scope: 'search',
    summary:
      'M-K6 canonical check-result retrieval over the knowledge-object store: §8 four-state proof verdicts and native error|warn finding severities, never folded into each other; an un-ingested tool or unknown status is an honest empty envelope, not an error; requires the search scope; supports @selection',
    usage:
      'Canonical check-result retrieval; returns proof and consistency checks with tool provenance and model anchors.',
    example: { method: 'GET', path: '/r/NopKmsSearchApi__modelChecks?status=PASS' },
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
    path: '/r/NopKmsSearchApi__derivedKnowledge',
    rpc: 'NopKmsSearchApi__derivedKnowledge',
    scope: 'search',
    summary:
      'M3-WI9 canonical derived-knowledge retrieval over the knowledge-object store: exact-match filters epistemic/channel/kind/subject/scope, post-filter counts, malformed body lines and skipped objects counted honestly; judgment entries read-only with actor/rationale; an absent store or unknown filter value is an empty envelope, not an error; requires the search scope; supports @selection',
    usage:
      'Canonical derived-knowledge retrieval; returns checks/facts/signals/judgments entries with epistemic class and honest counts.',
    example: { method: 'GET', path: '/r/NopKmsSearchApi__derivedKnowledge?epistemic=judged' },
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
    id: 'rpc-field-impact',
    methods: ['GET', 'POST'],
    path: '/r/NopKmsSearchApi__fieldImpact',
    rpc: 'NopKmsSearchApi__fieldImpact',
    scope: 'search',
    summary:
      'M3-WI8 canonical field-level impact and exact-contract write semantics over the read-only unified artifact graph: multi-hop orm-field -> view-col|dict|java-method|state-transition|test with per-candidate direction/epistemic, name-match heuristic filterable via includeHeuristic, writeCandidates only from an exact operation contract (view-col/dict always read-only), NONE as a legal empty set with denominator and channelEvidence; requires the search scope; supports @selection',
    usage:
      'Canonical field impact; returns the deterministic field-impact-v1 envelope for one orm-field node.',
    example: {
      method: 'GET',
      path: '/r/NopKmsSearchApi__fieldImpact?field=orm-field%3Aapp.erp.sal.dao.entity.ErpSalOrder.docStatus',
    },
    params: {
      field: 'orm-field:<Entity>.<prop> node id (required)',
      contract: 'optional exact write contract JSON object or JSON string (closed keys)',
      includeHeuristic: 'include name-match/heuristic edges (default false)',
    },
    returns:
      '{schema,runId,field,candidates[],writeContract:{mode,writeCandidates[],readOnlyTargets[],reason},summary:{denominatorNodes,denominatorEdges,reachableNodes,candidateCount,heuristicCount,writeCandidateCount,none,channelEvidence}}',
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
  },
];

export const API_VERSION = '0.2.0';

// One-line usage strings embedded in data responses (self-describing without a catalog call).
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
    'WI8 coverage questions over the knowledge-object store (absent store = honest empty answer). requirement?requirementId=|requirementKey= = one chain by version or resolved logical key (T1; ambiguous keys 409); requirement/{id} = the frozen by-id chain; gaps?kind= = per-requirement gap report (key rowset with conflicts/unresolvedKeys); symbol/{ref} = reverse trace from an anchor ref; impact?refs=&depth= = T4 impact analysis (repeated percent-encoded refs params). Canonical forms: /r/NopKmsSearchApi__traceability(-Gaps), /r/NopKmsSearchApi__symbolTrace, /r/NopKmsSearchApi__impactAnalysis.',
  modelChecks:
    'M-K6 check-result retrieval over the knowledge-object store (absent store / un-ingested tool / unknown status = honest empty answer): proof four-state + consistency error|warn results with tool provenance and model anchors. Filters: tool, status, model. Canonical form: /r/NopKmsSearchApi__modelChecks.',
  derivedKnowledge:
    'M3-WI9 derived-knowledge retrieval over the knowledge-object store (absent store / unknown filter value = honest empty answer): checks/facts/signals/judgments with their epistemic class, exact-match filters epistemic/channel/kind/subject/scope, post-filter counts, malformed lines and skipped objects counted; judgment entries are READ-ONLY and carry actor/rationale. Canonical form: /r/NopKmsSearchApi__derivedKnowledge.',
} as const;
