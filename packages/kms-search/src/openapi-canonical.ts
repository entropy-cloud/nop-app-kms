// src/openapi-canonical.ts — the canonical operation registry for the merged
// /openapi.json of the unified app (M2-WI2 Phase 5; docs/analysis/2026-12-26-unified-canonical-map.md §4).
//
// One declaration per canonical operation (`BizObj__method`), GET for queries /
// POST for mutations, flat arguments, ApiResponse envelope, `@selection`
// supported unless marked otherwise. The legacy unversioned routes are gone
// (zero-compat) and are not declared here. The preserved non-renamed BizObj
// families (LoginApi/NopAuthUser/NopAuthUserRole/NopKmsLibrary/NopKmsLibraryMember/
// NopKmsApiToken) keep their delivered names and semantics (requirement Non-Goals).

import { CAPABILITY_CATALOG_MCP_V1 } from './api-catalog.ts';

export interface CanonicalOperation {
  /** full operation name, e.g. NopKmsSearchApi__search */
  name: string;
  method: 'GET' | 'POST';
  /** one-line summary */
  summary: string;
  /** required token scope; null = public (still behind the app-level token) */
  scope: string | null;
  /** top-level response data keys, as delivered (informative) */
  returns: string;
  /** flat request parameters (name: meaning) */
  params?: string[];
  /** binary / streaming response: no JSON envelope */
  raw?: boolean;
}

const q = (name: string, summary: string, scope: string | null, returns: string, params?: string[]): CanonicalOperation =>
  ({ name, method: name.endsWith('__reindex') ? 'POST' : 'GET', summary, scope, returns, params });

/** NopKmsSearchApi__* — the renamed KnowledgeQueryApi__* family (23 ops). */
export const SEARCH_OPERATIONS: CanonicalOperation[] = [
  q('NopKmsSearchApi__libraries', 'registered libraries visible to the caller', 'search', '{default,libraries[]}'),
  q('NopKmsSearchApi__route', 'front-door scope decision with deterministic fallback; library-exempt', 'search', '{library,scope,reason,method,latencyMs,indexCallsSaved}', ['q: question text (required)']),
  q('NopKmsSearchApi__search', 'ranked hits + optional structural attributes', 'search', '{results[],total,returned,degraded,timings,...}', ['q: query text (required)', 'limit: max hits 1-100 (default 8)', 'library: library id']),
  q('NopKmsSearchApi__readChapter', 'full chapter Markdown from the authoritative workdir', 'search', '{doc,chapter,chapterFile,text,...}', ['doc: document id (required)', 'chapter: chapter id (required)', 'library: library id']),
  q('NopKmsSearchApi__stats', 'index/health statistics', 'search', '{chunks,docs,health}'),
  q('NopKmsSearchApi__compileStatus', 'compile fingerprint verdict with named drift inputs', 'search', '{library,buildId,fingerprint,verdict,inputs,drift}', ['library: library id']),
  q('NopKmsSearchApi__claims', 'library-scoped atomic claims with located evidence', 'search', '{library,claims[],total}', ['library: library id']),
  q('NopKmsSearchApi__lineage', 'claim→evidence URI→page span resolution', 'search', '{library,chains[],missing[],stale[]}', ['claimKey | uri: required selector (exactly one)', 'library: library id']),
  q('NopKmsSearchApi__events', 'append-only telemetry event records', 'search', '{library,records[],total}', ['library: library id', 'limit: 1..1000 (default 100)', 'since: ISO timestamp', 'outcome: ok|error']),
  q('NopKmsSearchApi__cost', 'telemetry cost ledger incl. zero-cost deterministic rows', 'search', '{library,records[],total}', ['library: library id', 'limit: 1..1000 (default 100)', 'since: ISO timestamp', 'outcome: ok|error']),
  q('NopKmsSearchApi__graphNeighbors', 'typed-graph BFS neighbours', 'graph', '{node,nodes[],edges[],truncated}', ['id: node id (required)', 'depth: 1-3 (default 1)', 'kinds: comma-separated edge-kind filter', 'limit: per-level cap (default 20)']),
  q('NopKmsSearchApi__graphPath', 'typed-graph shortest path', 'graph', '{found,hops,paths}', ['from: node id (required)', 'to: node id (required)']),
  q('NopKmsSearchApi__domain', 'glossary / bilingual terms / concept map', 'domain', '{terms[] | concepts[] | glossary{...}}', ['view: glossary|concepts|terms (default terms)', 'q: filter text']),
  q('NopKmsSearchApi__synthesize', 'answer synthesis over retrieved evidence', 'search', '{question,answer,mode,citations,unsupported,evidence,degraded,timings}', ['q: question (required)', 'mode: compact|refine|tree', 'library: library id']),
  q('NopKmsSearchApi__evaluate', 'batch retrieval evaluation metrics', 'search', '{cases[],aggregate}', ['cases: [{q,gold,anchors}] (required)', 'limit: per-case hits', 'k: metric cutoff']),
  q('NopKmsSearchApi__deepsearch', 'multi-round question answering with verified citations', 'deepsearch', '{question,aspects,round,queries,evidence,answer,...}', ['q: question (required)', 'filter: object', 'options: {max_rounds}']),
  q('NopKmsSearchApi__traceability', 'one requirement: legs + typed gaps + coverage', 'search', '{requirement,chain[],gaps[],coverage,...}', ['requirementId | requirementKey: required selector (exactly one)', 'include: optional attributes (e.g. chapterDiff)']),
  q('NopKmsSearchApi__traceabilityGaps', 'per-requirement gap report', 'search', '{requirements[],total,kinds,conflicts,unresolvedKeys}', ['kind: closed gap union filter']),
  q('NopKmsSearchApi__symbolTrace', 'T8 reverse trace for one nop-code:/vfs: ref or ko id', 'search', '{ref,objects[],total,fingerprintState,gaps[]}', ['ref: anchor reference (required)']),
  q('NopKmsSearchApi__impactAnalysis', 'T4 impact analysis over stored anchors', 'search', '{refs,affectedRequirements[],dependentRequirements[],regressionTests[],gaps[],dependencyCycles,fingerprintState,truncated,warnings[]}', ['refs: repeated percent-encoded refs (required)', 'depth: integer 1..3']),
  q('NopKmsSearchApi__modelChecks', 'check-result retrieval over the knowledge-object store', 'search', '{filters,checks[],counts,total}', ['tool: producer filter', 'status: status filter', 'model: bean/entity filter']),
  q('NopKmsSearchApi__derivedKnowledge', 'derived-knowledge retrieval over the knowledge-object store', 'search', '{filters,items[],counts,malformed,skipped,total}', ['epistemic: closed class filter', 'channel: checks|facts|signals|judgments', 'kind/subject/scope: exact filters']),
  q('NopKmsSearchApi__fieldImpact', 'field-level impact and exact-contract write semantics over the unified artifact graph', 'search', '{schema,runId,field,candidates[],writeContract,summary}', ['field: orm-field:<Entity>.<prop> node id (required)', 'contract: exact write contract JSON (optional)', 'includeHeuristic: include name-match edges (default false)']),
  {
    name: 'NopKmsSearchApi__reindex',
    method: 'POST',
    summary: 'rebuild the disposable index',
    scope: 'admin',
    returns: '{started,job|null}',
    params: ['force: rebuild even when the corpus is unchanged'],
  },
];

/** NopKmsWikiApi__* — the renamed KnowledgeWikiApi__* family (3 ops, read-only). */
export const WIKI_OPERATIONS: CanonicalOperation[] = [
  q('NopKmsWikiApi__pages', 'published wiki pages of one library', 'search', '{library,pages[],total}', ['library: library id', 'target: optional target filter']),
  q('NopKmsWikiApi__page', 'one published wiki page by key or target+page', 'search', '{library,page{...}}', ['key | target+page: required selector', 'library: library id']),
  q('NopKmsWikiApi__wikiStatus', 'published wiki status', 'search', '{library,pageCount,trustDistribution,compileKey,sourceKernel,targets}', ['library: library id']),
];

/** NopKmsAnalysisApi__* — the 12 capability projection ops (M6-WI19, read-only).
 *  Projected from the single `capability-catalog-mcp-v1` table. */
export const ANALYSIS_OPERATIONS: CanonicalOperation[] = CAPABILITY_CATALOG_MCP_V1.map((row) =>
  q(
    row.rpc,
    `read-only ${row.id} capability projection (${row.responseSchema}; direction=${row.direction}; epistemic=${row.epistemic})`,
    row.scope,
    '{schema,runId,data}',
    row.args.map((key) => `${key}: registered closed argument`),
  ),
);

/** Preserved (non-renamed) canonical families: names and semantics unchanged. */
export const PRESERVED_OPERATIONS: CanonicalOperation[] = [
  { name: 'LoginApi__login', method: 'POST', summary: 'principal login -> access/refresh tokens', scope: null, returns: 'LoginResult' },
  { name: 'LoginApi__logout', method: 'POST', summary: 'mark the session logged out', scope: null, returns: 'null' },
  { name: 'LoginApi__refreshToken', method: 'POST', summary: 'rotate tokens in the same session row', scope: null, returns: 'LoginResult' },
  { name: 'LoginApi__getLoginUserInfo', method: 'POST', summary: 'session access token -> LoginUserInfo', scope: null, returns: 'LoginUserInfo' },
  { name: 'NopAuthUser__findPage', method: 'POST', summary: 'admin user page', scope: 'admin', returns: 'page bean' },
  { name: 'NopAuthUser__get', method: 'GET', summary: 'self-or-admin single user (never password/salt)', scope: 'search', returns: 'user bean' },
  { name: 'NopAuthUser__save', method: 'POST', summary: 'admin user create', scope: 'admin', returns: 'user bean' },
  { name: 'NopAuthUser__update', method: 'POST', summary: 'admin user update (rejects password/salt)', scope: 'admin', returns: 'user bean' },
  { name: 'NopAuthUser__delete', method: 'POST', summary: 'logical user delete', scope: 'admin', returns: 'boolean' },
  { name: 'NopAuthUser__changeSelfPassword', method: 'POST', summary: 'self-service password change (keeps session)', scope: 'search', returns: 'boolean' },
  { name: 'NopAuthUser__resetUserPassword', method: 'POST', summary: 'admin password reset (clears sessions)', scope: 'admin', returns: 'boolean' },
  { name: 'NopAuthUserRole__save', method: 'POST', summary: 'admin role grant (admin role grants the admin scope)', scope: 'admin', returns: 'role bean' },
  { name: 'NopAuthUserRole__delete', method: 'POST', summary: 'admin role revoke', scope: 'admin', returns: 'boolean' },
  { name: 'NopKmsLibrary__findPage', method: 'POST', summary: 'admin library-registry page', scope: 'admin', returns: 'page bean' },
  { name: 'NopKmsLibrary__get', method: 'GET', summary: 'library registry row', scope: 'search', returns: 'library bean' },
  { name: 'NopKmsLibrary__save', method: 'POST', summary: 'library create', scope: 'admin', returns: 'library bean' },
  { name: 'NopKmsLibrary__update', method: 'POST', summary: 'library update', scope: 'admin', returns: 'library bean' },
  { name: 'NopKmsLibrary__delete', method: 'POST', summary: 'library delete', scope: 'admin', returns: 'boolean' },
  { name: 'NopKmsLibrary__importFromYaml', method: 'POST', summary: 'idempotent YAML registry upsert (never deletes)', scope: 'admin', returns: 'import summary' },
  { name: 'NopKmsLibraryMember__save', method: 'POST', summary: 'membership upsert', scope: 'admin', returns: 'member bean' },
  { name: 'NopKmsLibraryMember__delete', method: 'POST', summary: 'membership delete', scope: 'admin', returns: 'boolean' },
  { name: 'NopKmsApiToken__findPage', method: 'POST', summary: 'machine-token page', scope: 'admin', returns: 'page bean' },
  { name: 'NopKmsApiToken__mint', method: 'POST', summary: 'mint a machine token (plaintext returned once)', scope: 'admin', returns: 'token bean' },
  { name: 'NopKmsApiToken__revoke', method: 'POST', summary: 'revoke a machine token', scope: 'admin', returns: 'token bean' },
];

export const ALL_CANONICAL_OPERATIONS: CanonicalOperation[] = [
  ...SEARCH_OPERATIONS,
  ...WIKI_OPERATIONS,
  ...ANALYSIS_OPERATIONS,
  ...PRESERVED_OPERATIONS,
];

function bizTag(name: string): string {
  return name.slice(0, name.indexOf('__'));
}

/** Nop-format OpenAPI 3.1 projection of the canonical search/wiki/preserved ops. */
export function buildCanonicalOpenApi(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of ALL_CANONICAL_OPERATIONS) {
    const item = (paths[`/r/${op.name}`] ??= {});
    item[op.method.toLowerCase()] = {
      operationId: op.name,
      summary: op.summary,
      description:
        'ApiResponse envelope; flat request arguments' +
        (op.raw ? '; binary/streaming response (no JSON envelope)' : '; @selection supported'),
      tags: [bizTag(op.name)],
      security: op.scope ? [{ bearerAuth: [] }] : [],
      responses: {
        '200': {
          description: 'ApiResponse envelope',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                description: `data keys: ${op.returns}`,
              },
            },
          },
        },
        ...(op.scope ? { '401': { description: 'Missing or invalid credentials' }, '403': { description: 'Token lacks the required scope' } } : {}),
        '400': { description: 'Business failure (nop.err.kq.* / nop.err.kms.ingest.*)' },
      },
    };
  }
  const tags = [...new Set(ALL_CANONICAL_OPERATIONS.map((op) => bizTag(op.name)))];
  return {
    openapi: '3.1.0',
    info: {
      title: 'kms-search canonical surface',
      version: '1.0.0',
      description:
        'Projected from src/openapi-canonical.ts; the single registry for the merged kms-app document.',
    },
    tags: tags.map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
    },
  };
}
