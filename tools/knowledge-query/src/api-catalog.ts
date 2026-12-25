// src/api-catalog.ts — compact self-describing API catalog for AI autonomous exploration.
//
// Design: one-line descriptions, params as "name: meaning (type, default)" strings,
// no verbose schema trees. AI reads GET /api once, then navigates docs → chapters →
// full text (or search first). Every data endpoint also embeds a one-line `usage`
// so a single response is self-describing without prior catalog knowledge.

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
}

export const API_VERSION = '0.2.0';

export function apiCatalog(): ApiCatalog {
  return {
    name: 'knowledge-query',
    version: API_VERSION,
    deprecation_policy:
      'Breaking changes ship only on /v1 with a major version bump; legacy (unversioned) ' +
      'routes are frozen byte-compatible. A route slated for removal is announced here ' +
      '(deprecations[]) and in docs/age-guides/api-changelog.md at least one minor version ' +
      'ahead, with its successor named — no silent removals.',
    deprecations: [],
    howto:
      'Explore: GET /docs?org=... to find a doc -> GET /docs/{target} for its chapter map ' +
      '(title+summary per chapter) -> GET /chapter?doc=&file= for full markdown text. ' +
      'Or GET /search?q=... first, then use hit.doc + hit.chapter_file in the two steps above. ' +
      'Cite as: doc target + chapter_file + PDF pages.',
    endpoints: [
      {
        m: 'GET',
        p: '/api',
        d: 'this catalog',
        returns: '{name,version,howto,endpoints[]}',
      },
      {
        m: 'GET',
        p: '/v1/openapi.json',
        d: 'machine-readable OpenAPI 3.0 contract for the versioned /v1 surface (guidance block, error taxonomy)',
        returns: 'OpenAPI 3.0 document',
        ex: '/v1/openapi.json',
      },
      {
        m: 'GET,POST',
        p: '/v1/search',
        d: 'versioned search: same params as /search plus a deterministic guidance block (coverage/related_terms/follow_ups/dig_deeper/filters_seen) and unified {error:{code,message}} errors',
        params: { q: 'query text (required)', limit: 'max hits 1-100 (int, default 8)' },
        returns: '{results,total,degraded,timings,guidance}',
        ex: '/v1/search?q=response%20code%2005',
      },
      {
        m: 'POST',
        p: '/v1/deepsearch',
        d: 'versioned deepsearch: same contract as /deepsearch with unified error taxonomy (503 llm-unavailable instead of a bare 500)',
        params: { q: 'question (required)', filter: 'object', options: '{max_rounds}' },
        returns: '{answer,citations,unsupported,evidence,stats,flags,degraded}',
      },
      {
        m: 'POST',
        p: '/v1/deepsearch/stream',
        d: 'versioned deepsearch as an SSE stream: same body/budget as /v1/deepsearch; events status→(kernel progress)→synthesis→done|error, heartbeat comments every 15s, disconnect cancels',
        params: {
          q: 'question (required)',
          filter: 'object',
          options: '{max_rounds}',
          preset: 'quick|standard|deep',
        },
        returns: 'text/event-stream',
      },
      {
        m: 'GET',
        p: '/v1/graph/neighbors',
        d: 'deterministic structure-graph BFS neighbors (glossary terms + extracted structures, typed edges: co-occurs/field-of/enumerates/relates-to/uses-message/parent-of/key-field-of)',
        params: {
          id: 'node id (required, str; e.g. term:0100 or org-a/specs/structure/field/sample-field-22)',
          depth: '1-3 (int, default 1)',
          kinds: 'comma-separated edge-kind filter (str, optional)',
          limit: 'per-level cap 1-100 (int, default 20)',
        },
        returns: '{node,nodes,edges,truncated}',
        ex: '/v1/graph/neighbors?id=term:0100&depth=1&kinds=field-of,uses-message',
      },
      {
        m: 'GET',
        p: '/v1/graph/path',
        d: 'deterministic shortest path between two graph nodes (BFS, ties broken by node-id sequence)',
        params: {
          from: 'node id (required, str)',
          to: 'node id (required, str)',
          'max-hops': '1-4 (int, default 3)',
          limit: 'equal-length paths returned 1-5 (int, default 1)',
        },
        returns: '{found,hops,paths:[{path,edges}]}',
        ex: '/v1/graph/path?from=term:0100&to=term:pos-condition-code',
      },
      {
        m: 'GET',
        p: '/v1/traceability/requirement',
        d: 'T1 traceability chain by requirementId (version) or requirementKey (resolved accepted version); exactly one query parameter; ambiguous keys are 409 nop.err.kq.traceability.ambiguous-key, unknown/no-accepted 404, parameter errors 400; thin adapter over KnowledgeQueryApi__traceability',
        params: {
          requirementId: 'ko_ version id (exclusive with requirementKey, str)',
          requirementKey: 'logical key <authority>:<key> (exclusive with requirementId, str)',
        },
        returns:
          '{requirementId,requirementKey?,versionState,chain:[...],gaps:[...],coverage:{implemented,verified},fingerprintState}',
        ex: '/v1/traceability/requirement?requirementKey=acme%3Areq-1',
      },
      {
        m: 'GET',
        p: '/v1/traceability/requirement/{id}',
        d: 'WI8 traceability chain for one requirement (implements/verifies/derived-from legs + typed gaps + coverage); thin adapter over KnowledgeQueryApi__traceability',
        params: { id: 'knowledge-object requirement id (required, str)' },
        returns:
          '{requirementId,chain:[{leg,direction,to,resolved,anchor?,evidence?}],gaps:[{kind,leg,expectedTarget,reason,ref?}],coverage:{implemented,verified},fingerprintState}',
      },
      {
        m: 'GET',
        p: '/v1/traceability/gaps',
        d: 'WI8 per-requirement gap report — "which requirements lack tests" = ?kind=untested; thin adapter over KnowledgeQueryApi__traceabilityGaps; empty lists are answers, never errors',
        params: {
          kind: 'optional gap filter: unimplemented|untested|unresolved-link|degraded-anchor',
        },
        returns: '{requirements:[{requirementId,coverage,gaps,fingerprintState}],total,kinds}',
        ex: '/v1/traceability/gaps?kind=untested',
      },
      {
        m: 'GET',
        p: '/v1/traceability/symbol/{ref}',
        d: 'WI8 reverse trace: objects anchoring or linking to a code-symbol/vfs ref ("which code has no requirement" = the empty-object answer); thin adapter over KnowledgeQueryApi__symbolTrace',
        params: { ref: 'nop-code:/vfs: anchor ref or ko id (required, URL-encoded str)' },
        returns:
          '{ref,objects:[{id,type,title,leg,direction,resolved,evidence?}],total,fingerprintState}',
        ex: '/v1/traceability/symbol/nop-code%3Asvc%3Aorder',
      },
      {
        m: 'GET',
        p: '/v1/traceability/impact',
        d: 'T4 impact analysis: requirements affected by nop-code:/vfs: refs, dependents along reverse depends-on to depth (1-3), regression tests, dependency cycles, honest gaps + warnings; thin adapter over KnowledgeQueryApi__impactAnalysis',
        params: {
          refs: 'repeated query parameter, one percent-encoded nop-code:/vfs: ref each (required, array)',
          depth: 'reverse depends-on expansion depth 1-3 (int, default 1)',
        },
        returns:
          '{refs,affectedRequirements:[{requirementId,requirementKey?,via:[{kind,ref,sourceObjectId?}]}],dependentRequirements:[{requirementId,requirementKey?,viaRequirementId,depth}],regressionTests,gaps,dependencyCycles,fingerprintState,truncated,warnings}',
        ex: '/v1/traceability/impact?refs=nop-code%3Asvc%3Aorder&refs=vfs%3A%2Fapp%2Fmeta&depth=2',
      },
      {
        m: 'GET',
        p: '/v1/model/checks',
        d: 'M-K6 model-check-result retrieval over the knowledge-object store: state-machine proof checks (four-state) + consistency findings (error|warn), honest FAIL/error results included as-is; thin adapter over KnowledgeQueryApi__modelChecks; empty answers are answers, never errors',
        params: {
          tool: 'producer name filter, e.g. nop-app-erp:check-state-machine-proofs (str)',
          status: 'result status filter: PASS|FAIL|NOT-APPLICABLE|VACUOUS-BY-CONSTRUCTION or error|warn (str, native scale verbatim)',
          model: 'anchored model filter: state-machine bean or finding entity (str)',
        },
        returns:
          '{filters:{tool,status,model},checks:[{objectId,tool,model,checkId,status,sourceFormat,modelFile,detail,anchors}],counts:{<status>:n},total}',
        ex: '/v1/model/checks?status=VACUOUS-BY-CONSTRUCTION',
      },
      {
        m: 'GET',
        p: '/v1/knowledge/derived',
        d: 'M3-WI9 derived-knowledge retrieval over the knowledge-object store: knowledge-report-v1 entries (checks/facts/signals/judgments) with their epistemic class, judgment entries read-only with actor/rationale; thin adapter over KnowledgeQueryApi__derivedKnowledge; empty answers are answers, never errors',
        params: {
          epistemic: 'epistemic class filter: proved|measured|heuristic|judged (str)',
          channel: 'report channel filter: checks|facts|signals|judgments (str)',
          kind: 'entry kind filter (str)',
          subject: 'entry subject filter (str)',
          scope: 'entry scope filter (str)',
        },
        returns:
          '{filters:{epistemic,channel,kind,subject,scope},items:[{objectId,epistemic,channel,kind?,subject?,scope?,question?,verdict?,actor?,rationale?}],counts:{byEpistemic,byChannel},malformed,skipped,total}',
        ex: '/v1/knowledge/derived?epistemic=judged',
      },
      {
        m: 'GET',
        p: '/docs',
        d: 'list indexed documents',
        params: {
          org: 'first path-segment filter, e.g. acme (str)',
          system: 'second path-segment filter (str)',
          class: 'doc class A|B|C|D|E (str)',
          q: 'path-substring filter on target (str). For CONTENT search use /search, not this.',
          limit: 'max rows 1-500 (int, default 100)',
          offset: 'skip N rows (int, default 0)',
        },
        returns: '{total,docs:[{target,org,system,class,chunks,indexed_at}]}',
        ex: '/docs?org=acme&class=D&limit=20',
      },
      {
        m: 'GET',
        p: '/docs/{target}',
        d: 'chapter map of one document: every chapter with title, summary, pages, keywords, chunk count. Same data at /doc-structure?doc=.',
        params: {
          target: 'doc path in URL (e.g. /docs/org-a/handbook/user-guide) or ?doc= query param',
        },
        returns:
          '{doc,class,chapter_count,chapters:[{file,seq,title,summary,pages,keywords,chunks}]}',
        ex: '/docs/org-b/specs/data-dictionary/response-codes  (see /docs?org=org-b first)',
      },
      {
        m: 'GET',
        p: '/chapter',
        d: 'full markdown text of one chapter',
        params: {
          doc: 'doc target path (required, str)',
          file: 'chapter .md filename from /docs/{target} (required, str)',
        },
        returns: '{doc,chapter_file,title,summary,pages,text}',
        ex: 'GET /docs?org=acme&limit=5 then /chapter?doc=<target>&file=<from chapter map>',
      },
      {
        m: 'GET,POST',
        p: '/search',
        d: 'hybrid FTS5+vector search; ranked snippets with provenance (useful when you do not know which doc holds the answer)',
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
        ex: '/search?q=response%20code%2005&limit=5',
      },
      {
        m: 'GET',
        p: '/stats',
        d: 'index size, org/class distribution, vector coverage, freshness (stale/missing docs)',
        returns: '{index,chunks,coverage,vectors,distribution,build,freshness}',
      },
      {
        m: 'GET',
        p: '/health',
        d: 'liveness + effective config summary',
        returns: '{ok,uptime_s,index,config}',
      },
      {
        m: 'GET',
        p: '/baseline',
        d: 'frozen regression query table (tests only)',
        returns: '{queries:[...]}',
      },
      {
        m: 'POST,GET,DELETE',
        p: '/admin/reindex',
        d: 'trigger/poll/cancel a background reindex (POST needs {confirm:true})',
        returns: 'job summary {status,mode,elapsed_ms,exit_code,lines[]}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeWikiApi__pages',
        d: 'library-scoped published wiki pages only (drafts and other libraries are refused); requires the search scope; supports @selection',
        params: {
          library: 'registered library id (default: registry default)',
          target: 'optional wiki target (e.g. org-a/handbook) within this library',
        },
        returns:
          '{library,pages:[{key,target,page,title,text,trust,sourceKernel,compileKey,publishRunId,sourceUri}],total}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeWikiApi__page',
        d: 'one published wiki page by stable key or by target+page; not-found and unpublished have explicit reasons; requires the search scope; supports @selection',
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
        m: 'GET,POST',
        p: '/r/KnowledgeWikiApi__wikiStatus',
        d: 'published wiki status: page count, trust distribution, compileKey, sourceKernel and optional index chunk count; requires the search scope; supports @selection',
        params: { library: 'registered library id (default: registry default)' },
        returns:
          '{library,pageCount,trustDistribution,compileKey,sourceKernel,targets,indexedChunks}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeQueryApi__traceability',
        d: 'WI8 canonical traceability chain for one requirement (design §3): honest envelope with legs, typed gaps and real-leg coverage; requires the search scope; supports @selection',
        params: { requirementId: 'knowledge-object requirement id (required)' },
        returns: '{requirementId,chain,gaps,coverage:{implemented,verified},fingerprintState}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeQueryApi__traceabilityGaps',
        d: 'WI8 canonical per-requirement gap report; optional kind filter bound to the closed union unimplemented|untested|unresolved-link|degraded-anchor; requires the search scope; supports @selection',
        params: { kind: 'optional gap kind filter (see the closed union above)' },
        returns: '{requirements:[{requirementId,coverage,gaps,fingerprintState}],total,kinds}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeQueryApi__symbolTrace',
        d: 'WI8 canonical reverse trace from a nop-code:/vfs: ref or ko id to the objects linking to or anchoring it; a ref with zero hits is an empty objects array, not a 404; requires the search scope; supports @selection',
        params: { ref: 'anchor ref or ko id (required)' },
        returns: '{ref,objects,total,fingerprintState}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeQueryApi__impactAnalysis',
        d: 'T4 canonical impact analysis over the knowledge-object store (requirements-traceability §5.5): refs passed through verbatim (no comma splitting), the five affected-requirement traversal rules, reverse resolved depends-on dependents to depth, T2 regression tests, cycles, honest warnings; requires the search scope; supports @selection',
        params: {
          refs: 'array of nop-code:/vfs: refs (required; on GET, repeated refs= parameters)',
          depth: 'integer 1-3, default 1 (optional)',
        },
        returns:
          '{refs,affectedRequirements,dependentRequirements,regressionTests,gaps,dependencyCycles,fingerprintState,truncated,warnings}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeQueryApi__modelChecks',
        d: 'M-K6 canonical check-result retrieval over the knowledge-object store: §8 four-state proof verdicts and native error|warn finding severities, never folded into each other; an un-ingested tool or unknown status is an honest empty envelope, not an error; requires the search scope; supports @selection',
        params: {
          tool: 'producer name filter (optional)',
          status: 'result status filter, native scale verbatim (optional)',
          model: 'anchored model filter: bean or entity (optional)',
        },
        returns: '{filters:{tool,status,model},checks:[{objectId,tool,model,checkId,status,sourceFormat,modelFile,detail,anchors}],counts,total}',
      },
      {
        m: 'GET,POST',
        p: '/r/KnowledgeQueryApi__derivedKnowledge',
        d: 'M3-WI9 canonical derived-knowledge retrieval over the knowledge-object store: exact-match filters epistemic/channel/kind/subject/scope, post-filter counts, malformed body lines and skipped objects counted honestly; judgment entries read-only with actor/rationale; an absent store or unknown filter value is an empty envelope, not an error; requires the search scope; supports @selection',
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
    ],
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
