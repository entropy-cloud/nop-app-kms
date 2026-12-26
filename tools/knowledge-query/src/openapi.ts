// src/openapi.ts — machine-readable contract for the /v1 surface (deployment design
// §2), served at GET /v1/openapi.json. FROZEN LEGACY SURFACE: this hand-built
// OpenAPI 3.0 document is served byte-stable and must not grow new operations; the
// successor discovery contract is GET /openapi.json (src/openapi-projected.ts,
// OpenAPI 3.1 projected from the operation registry in src/api-catalog.ts).
// Hand-built object rather than a schema-parsing
// dependency: the surface is small and fixed, and the zero-heavy-deps red line (S0)
// forbids pulling a swagger toolkit into the runtime. tests/v1.test.ts asserts the
// structural invariants a Swagger UI render needs (3.x doc, per-operation responses,
// local $refs resolve).

const errorSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: {
          type: 'string',
          enum: [
            'invalid-parameter',
            'auth-required',
            'not-found',
            'index-mismatch',
            'rate-limited',
            'capacity',
            'index-not-ready',
            'llm-unavailable',
            'internal-error',
          ],
        },
        message: { type: 'string' },
        detail: {},
      },
    },
  },
};

const guidanceSchema = {
  type: 'object',
  description:
    'Deterministic navigation hints (zero LLM). coverage: sparse = empty results or top score < 0.5, direct = top score >= 0.6, related = between. honest_empty=true means the corpus gave no usable evidence and results were suppressed instead of guessed (WI-S2).',
  required: ['coverage', 'filters_seen'],
  properties: {
    coverage: { type: 'string', enum: ['direct', 'related', 'sparse'] },
    honest_empty: {
      type: 'boolean',
      description: 'corpus-external question: honest empty/degraded',
    },
    corpus_external: {
      type: 'boolean',
      description:
        'no corpus metadata shows lexical grip on the question; treat the hits as weak incidental matches',
    },
    note: { type: 'string' },
    related_terms: { type: 'array', items: { type: 'string' }, maxItems: 5 },
    follow_ups: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    dig_deeper: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        required: ['doc', 'chapter'],
        properties: {
          doc: { type: 'string' },
          chapter: { type: 'string' },
          pages: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
    filters_seen: { type: 'object', additionalProperties: { type: 'string' } },
  },
};

const searchResponse = {
  type: 'object',
  required: ['results', 'guidance'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        required: ['doc', 'chapter_file', 'score'],
        properties: {
          doc: { type: 'string' },
          class: { type: 'string', nullable: true },
          chapter_file: { type: 'string' },
          kind: { type: 'string' },
          title: { type: 'string', nullable: true },
          pages: { type: 'array', items: { type: 'integer' }, nullable: true },
          breadcrumb: { type: 'string', nullable: true },
          score: { type: 'number' },
          summary_snippet: { type: 'string' },
          text_snippet: { type: 'string' },
          source: { type: 'object' },
        },
      },
    },
    total: { type: 'integer' },
    returned: { type: 'integer' },
    degraded: { type: 'object' },
    timings: { type: 'object' },
    guidance: { $ref: '#/components/schemas/Guidance' },
  },
};

const deepsearchResponse = {
  type: 'object',
  description:
    'Deep retrieval projection (WI-D1 standardized): answer = synthesized text, null when the evidence could not back any answer (honest empty; stats.stopReason=unanswerable|budget). citations[] = per-claim {n, claim, quote?, verdict?} verified against evidence. unsupported[] = claims WITHOUT evidence backing — never cite them as settled. aspects[] = program-side coverage ({id,text,covered}); degraded[] = deterministic fallbacks that fired (llm-unavailable, budget, plan-failed...); stats.stopReason enum: complete|enough|converged|max-rounds|budget|unanswerable|error|cancelled. evidence[] carries doc/chapter/pages for citation.',
  required: ['answer', 'citations', 'unsupported', 'stats'],
  properties: {
    question: { type: 'string' },
    answer: { type: 'string', nullable: true },
    citations: { type: 'array', items: { type: 'object' } },
    unsupported: { type: 'array', items: { type: 'object' } },
    evidence: { type: 'array', items: { type: 'object' } },
    aspects: { type: 'array', items: { type: 'object' } },
    round: { type: 'integer' },
    queries: { type: 'array', items: { type: 'object' } },
    stats: { type: 'object' },
    flags: { type: 'array', items: { type: 'object' } },
    degraded: { type: 'array', items: { type: 'string' } },
    reason: { type: 'string', nullable: true },
    deepsearch: { type: 'object' },
  },
};

// WI8 traceability: honest envelopes over the knowledge-object store. Empty arrays are
// answers, never errors; fingerprintState is 'absent' in the shipped no-resolver mode.
const chainLegSchema = {
  type: 'object',
  required: ['leg', 'direction', 'to', 'resolved', 'evidenceRefs'],
  properties: {
    leg: { type: 'string' },
    direction: { type: 'string', enum: ['outgoing', 'incoming', 'stored-anchor'] },
    fromId: { type: 'string' },
    to: { type: 'string' },
    resolved: { type: 'boolean' },
    anchor: { type: 'object' },
    evidenceRefs: {
      type: 'array',
      items: { type: 'string' },
      description:
        'ALL distinct evidence blobRefs of the leg (T7) — UTF-8 sorted, deduped, [] when none',
    },
    evidence: {
      type: 'string',
      description: 'the evidenceRefs[0] projection kept for legacy consumers',
    },
  },
};

const gapSchema = {
  type: 'object',
  required: ['kind', 'leg', 'expectedTarget', 'reason'],
  properties: {
    kind: {
      type: 'string',
      enum: ['unimplemented', 'untested', 'unresolved-link', 'degraded-anchor'],
    },
    leg: { type: 'string' },
    expectedTarget: { type: 'string' },
    reason: { type: 'string' },
    ref: { type: 'string' },
  },
};

// T2 verification (requirements-traceability design §5.2(2)): the normalized test facts
// behind a requirement. coverage.verified semantics are UNCHANGED — consumers must read
// verification for outcomes and never equate verified=true with tests passing.
const verificationResponse = {
  type: 'object',
  required: ['tests', 'outcomes'],
  properties: {
    tests: {
      type: 'array',
      description:
        'test-result objects with a RESOLVED verifies link to the queried requirement, deduped by objectId (multiple verifies links from one object appear once; link evidence lives in the chain-leg evidenceRefs), UTF-8 sorted. v1 objects carry their normalized fields; legacy (non-v1) objects map honestly to {outcome:"unknown", acs:[], rawEvidence: bodyHash} — the body blob hash.',
      items: {
        type: 'object',
        required: ['objectId', 'outcome', 'acs', 'rawEvidence'],
        properties: {
          objectId: { type: 'string' },
          outcome: { type: 'string', enum: ['passed', 'failed', 'skipped', 'unknown'] },
          acs: { type: 'array', items: { type: 'string' } },
          rawEvidence: {
            type: 'string',
            description: 'v1: blobRef of the raw result-file bytes; legacy: the body blob hash',
          },
        },
      },
    },
    outcomes: {
      type: 'object',
      description: 'counts over tests[] — the closed four-key outcome histogram',
      required: ['passed', 'failed', 'skipped', 'unknown'],
      properties: {
        passed: { type: 'integer' },
        failed: { type: 'integer' },
        skipped: { type: 'integer' },
        unknown: { type: 'integer' },
      },
    },
  },
};

const traceabilityResponse = {
  type: 'object',
  required: [
    'requirementId',
    'versionState',
    'chain',
    'gaps',
    'coverage',
    'fingerprintState',
    'verification',
    'confirmation',
    'reviewState',
  ],
  properties: {
    requirementId: { type: 'string' },
    requirementKey: { type: 'string', description: 'the resolved logical key (T1)' },
    versionState: {
      type: 'string',
      enum: ['current', 'historical', 'unaccepted', 'conflict', 'unversioned'],
      description: 'exhaustive per-object version state (requirements-traceability §2.2)',
    },
    chain: { type: 'array', items: chainLegSchema },
    gaps: { type: 'array', items: gapSchema },
    coverage: {
      type: 'object',
      required: ['implemented', 'verified'],
      properties: { implemented: { type: 'boolean' }, verified: { type: 'boolean' } },
    },
    fingerprintState: { type: 'string', enum: ['absent', 'matched', 'stale'] },
    // T6 (requirements-traceability design §2.3): the declared acceptance denominator,
    // echoed verbatim from the requirement object's metadata. OPTIONAL — absent when the
    // requirement declares no `<doc>.acceptance.json` sidecar; absence is never faked
    // with an empty array (empty arrays are rejected at capture).
    acceptanceRefs: {
      type: 'array',
      description:
        'T6 declared acceptance denominator (requirement-acceptance-v1 sidecar): [{ref, verification ∈ automated|manual}], UTF-8 sorted. Absent when the requirement declares no sidecar — no denominator is faked.',
      items: {
        type: 'object',
        required: ['ref', 'verification'],
        properties: {
          ref: { type: 'string' },
          verification: { type: 'string', enum: ['automated', 'manual'] },
        },
      },
    },
    verification: {
      ...verificationResponse,
      description:
        'T2 normalized test facts (requirements-traceability §5.2): read THIS for outcomes — coverage.verified never means tests passed',
    },
    confirmation: {
      type: 'object',
      description:
        'T3 human-confirmation summary (requirements-traceability §5.3(5)), derived at query time from stored confirmation-v1 objects — no second status surface; coverage.verified is never interpreted as confirmation',
      required: ['targetRequirementId', 'state', 'confirmedRefs', 'unconfirmedRefs', 'conflicts', 'latest'],
      properties: {
        targetRequirementId: { type: 'string' },
        requirementKey: { type: 'string', description: 'the resolved logical key (T1)' },
        state: {
          type: 'string',
          enum: ['confirmed', 'partial', 'unconfirmed', 'conflict'],
          description: 'conflict takes priority over the other states',
        },
        confirmedRefs: { type: 'array', items: { type: 'string' } },
        unconfirmedRefs: { type: 'array', items: { type: 'string' } },
        conflicts: {
          type: 'array',
          description: 'same-scope same-observedAt different-verdict ties (never auto-resolved)',
          items: {
            type: 'object',
            required: ['scope', 'confirmations'],
            properties: {
              scope: { type: 'string' },
              confirmations: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['objectId', 'verdict', 'observedAt'],
                  properties: {
                    objectId: { type: 'string' },
                    verdict: { type: 'string', enum: ['confirm', 'reject', 'revoke'] },
                    observedAt: { type: 'string' },
                  },
                },
              },
            },
          },
        },
        latest: {
          type: 'array',
          description: 'accepted, non-superseded records of this target version, (observedAt, objectId) ascending',
          items: {
            type: 'object',
            required: ['objectId', 'actor', 'verdict', 'acRefs', 'observedAt', 'rationale', 'evidence'],
            properties: {
              objectId: { type: 'string' },
              actor: { type: 'string' },
              verdict: { type: 'string', enum: ['confirm', 'reject', 'revoke'] },
              acRefs: { type: 'array', items: { type: 'string' } },
              observedAt: { type: 'string' },
              rationale: { type: 'string' },
              evidence: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    },
    reviewState: {
      type: 'string',
      enum: ['current', 'pending-review', 'unconfirmed', 'conflict'],
      description:
        'T3 (requirements-traceability §5.3(4)): current = unique accepted vertex + confirmed; pending-review = current vertex missing scopes a supersedes-reachable earlier version once had confirmed',
    },
  },
};

const traceabilityGapsResponse = {
  type: 'object',
  required: ['requirements', 'total', 'kinds', 'conflicts', 'unresolvedKeys'],
  properties: {
    requirements: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'requirementId',
          'versionState',
          'coverage',
          'gaps',
          'fingerprintState',
          'reviewState',
          'confirmationState',
        ],
        properties: {
          requirementId: { type: 'string' },
          requirementKey: { type: 'string', description: 'the row logical key (T1)' },
          versionState: {
            type: 'string',
            enum: ['current', 'historical', 'unaccepted', 'conflict', 'unversioned'],
          },
          coverage: {
            type: 'object',
            required: ['implemented', 'verified'],
            properties: { implemented: { type: 'boolean' }, verified: { type: 'boolean' } },
          },
          gaps: { type: 'array', items: gapSchema },
          fingerprintState: { type: 'string' },
          reviewState: {
            type: 'string',
            enum: ['current', 'pending-review', 'unconfirmed', 'conflict'],
            description: 'T3 derived per requirements-traceability §5.3(4)',
          },
          confirmationState: {
            type: 'string',
            enum: ['confirmed', 'partial', 'unconfirmed', 'conflict'],
            description: 'equals the row requirement confirmation.state (T3 §5.3(5))',
          },
        },
      },
    },
    total: { type: 'integer' },
    conflicts: {
      type: 'array',
      description: 'ambiguous logical keys — never resolved by a capture-time tiebreak',
      items: {
        type: 'object',
        required: ['logicalKey', 'candidateIds', 'reason'],
        properties: {
          logicalKey: { type: 'string' },
          candidateIds: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string', enum: ['multiple-accepted-vertices', 'supersedes-cycle'] },
        },
      },
    },
    unresolvedKeys: {
      type: 'array',
      items: {
        type: 'object',
        required: ['logicalKey', 'state', 'objectIds'],
        properties: {
          logicalKey: { type: 'string' },
          state: { type: 'string', enum: ['no-accepted-version'] },
          objectIds: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    kinds: {
      type: 'array',
      items: {
        type: 'string',
        enum: ['unimplemented', 'untested', 'unresolved-link', 'degraded-anchor'],
      },
    },
  },
};

const symbolTraceResponse = {
  type: 'object',
  required: ['ref', 'objects', 'total', 'fingerprintState', 'gaps'],
  properties: {
    ref: { type: 'string' },
    objects: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'type', 'title', 'leg', 'direction', 'resolved'],
        properties: {
          id: { type: 'string' },
          type: { type: 'string' },
          title: { type: 'string' },
          leg: { type: 'string' },
          direction: { type: 'string' },
          resolved: { type: 'boolean' },
          anchorKind: {
            type: 'string',
            description: 'stored-anchor legs only: the anchor kind (code-symbol | resource-path | biz-method | orm-field)',
          },
          anchorStatus: {
            type: 'string',
            enum: ['matched', 'degraded', 'stale', 'unresolved'],
            description: 'stored-anchor legs only: the T8 resolution status',
          },
          reason: {
            type: 'string',
            description: 'stored-anchor legs only: the truthful resolution reason',
          },
          evidence: { type: 'string' },
        },
      },
    },
    total: { type: 'integer' },
    fingerprintState: { type: 'string' },
    gaps: {
      type: 'array',
      description:
        'ALWAYS present (T8): unresolved stored anchors produce unresolved-link gaps, degraded anchors produce degraded-anchor gaps; stale produces no gap; [] when none',
      items: gapSchema,
    },
  },
};

// T4 (requirements-traceability design §5.5): impact analysis response. Warnings always
// name code-graph incompleteness; `truncated` adds the depth warning — the surface never
// claims a complete impact set.
const impactAnalysisResponse = {
  type: 'object',
  required: [
    'refs',
    'affectedRequirements',
    'dependentRequirements',
    'regressionTests',
    'gaps',
    'dependencyCycles',
    'fingerprintState',
    'truncated',
    'warnings',
  ],
  properties: {
    refs: {
      type: 'array',
      description: 'the input refs, deduped and UTF-8 sorted',
      items: { type: 'string' },
    },
    affectedRequirements: {
      type: 'array',
      description:
        'requirements reached by the five traversal rules (stored anchor / implements → ref / implements → ko with anchor / affects via anchored object), deduped, UTF-8 sorted by requirementId; via entries sorted and deduped by (kind, ref, sourceObjectId)',
      items: {
        type: 'object',
        required: ['requirementId', 'via'],
        properties: {
          requirementId: { type: 'string' },
          requirementKey: { type: 'string', description: 'the requirement logical key (T1)' },
          via: {
            type: 'array',
            items: {
              type: 'object',
              required: ['kind', 'ref'],
              properties: {
                kind: { type: 'string', enum: ['anchor', 'implements', 'affects'] },
                ref: { type: 'string' },
                sourceObjectId: {
                  type: 'string',
                  description: 'the intermediate ko object (implements-to-ko and affects rules)',
                },
              },
            },
          },
        },
      },
    },
    dependentRequirements: {
      type: 'array',
      description:
        'reverse resolved depends-on expansion from the affected set, to `depth` layers (affected = depth 0); minimal depth per node, viaRequirementId = the UTF-8-smallest parent at that depth',
      items: {
        type: 'object',
        required: ['requirementId', 'viaRequirementId', 'depth'],
        properties: {
          requirementId: { type: 'string' },
          requirementKey: { type: 'string', description: 'the requirement logical key (T1)' },
          viaRequirementId: { type: 'string' },
          depth: { type: 'integer', minimum: 1, maximum: 3 },
        },
      },
    },
    regressionTests: {
      type: 'array',
      description:
        'T2-normalized test-results covering affected ∪ dependent requirements, deduped per objectId (a test covering several requirements names the UTF-8-smallest one), UTF-8 sorted',
      items: {
        type: 'object',
        required: ['objectId', 'requirementId', 'outcome', 'acs', 'rawEvidence'],
        properties: {
          objectId: { type: 'string' },
          requirementId: { type: 'string' },
          outcome: { type: 'string', enum: ['passed', 'failed', 'skipped', 'unknown'] },
          acs: { type: 'array', items: { type: 'string' } },
          rawEvidence: { type: 'string' },
        },
      },
    },
    gaps: {
      type: 'array',
      description:
        'TraceabilityGap rows: format-legal refs with no match / unresolved or degraded anchors land here, never as parameter errors',
      items: gapSchema,
    },
    dependencyCycles: {
      type: 'array',
      description:
        'elementary depends-on cycles over the visited subgraph; ids UTF-8 sorted with the smallest first; the list is sorted by first element',
      items: { type: 'array', items: { type: 'string' } },
    },
    fingerprintState: {
      type: 'string',
      enum: ['absent', 'matched', 'stale'],
      description: 'aggregate over every anchor resolution consulted (stale > matched > absent)',
    },
    truncated: {
      type: 'boolean',
      description: 'true when dependents remained unexpanded at the depth limit',
    },
    warnings: {
      type: 'array',
      description:
        'always contains code-graph-edges-may-be-incomplete; dependency-depth-truncated is added when truncated=true',
      items: { type: 'string' },
    },
  },
};

// T5 (requirements-traceability design §6.1): unresolved exact-reference tokens of a
// derived-knowledge item, read from the knowledge_object_unresolved_refs table. A failed
// token carries NO link/anchor — this table is the only failure channel.
const unresolvedRefSchema = {
  type: 'object',
  required: ['field', 'token', 'reason'],
  properties: {
    field: {
      type: 'string',
      enum: ['subject', 'derivedFrom', 'inputs', 'suggests'],
      description: 'the report field the failed token came from (the channel rides on the item)',
    },
    token: { type: 'string', description: 'the exact token verbatim (no trim, no case folding)' },
    reason: {
      type: 'string',
      enum: ['not-found', 'no-accepted-version', 'logical-key-conflict', 'wrong-target-type'],
    },
    candidates: {
      type: 'array',
      items: { type: 'string' },
      description: 'logical-key-conflict only: the conflicting candidate ids, UTF-8 sorted',
    },
  },
};

// M3-WI9 / T5 derived-knowledge retrieval response. The MCP derived_knowledge tool takes
// its schemas from THIS component (single source), like the traceability tools.
const derivedKnowledgeResponse = {
  type: 'object',
  required: ['filters', 'items', 'counts', 'malformed', 'skipped', 'total'],
  properties: {
    filters: {
      type: 'object',
      properties: {
        epistemic: { type: 'string' },
        channel: { type: 'string' },
        kind: { type: 'string' },
        subject: { type: 'string' },
        scope: { type: 'string' },
      },
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['objectId', 'epistemic', 'channel'],
        properties: {
          objectId: { type: 'string' },
          epistemic: {
            type: 'string',
            enum: ['proved', 'measured', 'heuristic', 'judged'],
          },
          channel: {
            type: 'string',
            enum: ['checks', 'facts', 'signals', 'judgments'],
          },
          kind: { type: 'string', description: 'facts/signals only' },
          subject: { type: 'string', description: 'checks/facts/signals only' },
          scope: { type: 'string' },
          question: { type: 'string', description: 'judgments only' },
          verdict: { type: 'string', description: 'judgments only' },
          actor: { type: 'string', description: 'judgments only, read-only' },
          rationale: { type: 'string', description: 'judgments only, read-only' },
          unresolvedRefs: {
            type: 'array',
            description:
              'T5 failed exact-reference tokens (requirement:/ko_/nop-code:/vfs: whole-field match), sorted by (field, token, reason); present only when non-empty. A failed token never produced a link or anchor.',
            items: unresolvedRefSchema,
          },
        },
      },
    },
    counts: {
      type: 'object',
      required: ['byEpistemic', 'byChannel'],
      properties: {
        byEpistemic: { type: 'object', additionalProperties: { type: 'integer' } },
        byChannel: { type: 'object', additionalProperties: { type: 'integer' } },
      },
    },
    malformed: { type: 'integer', description: 'body lines that failed the key: JSON parse' },
    skipped: {
      type: 'integer',
      description: 'objects dropped for a missing/invalid epistemic or channel',
    },
    total: { type: 'integer', description: 'always items.length (post-filter)' },
  },
};

const err = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});
const ok = (schema: unknown, description = 'OK') => ({
  description,
  content: { 'application/json': { schema } },
});

const SEARCH_PARAMS = [
  { name: 'q', in: 'query', required: true, schema: { type: 'string' }, description: 'query text' },
  {
    name: 'limit',
    in: 'query',
    schema: { type: 'integer', minimum: 1, maximum: 100 },
    description: 'max hits, default 8',
  },
  { name: 'org', in: 'query', schema: { type: 'string' }, description: 'flat equality filter' },
  { name: 'system', in: 'query', schema: { type: 'string' } },
  { name: 'class', in: 'query', schema: { type: 'string' } },
  { name: 'kind', in: 'query', schema: { type: 'string' } },
  { name: 'doc', in: 'query', schema: { type: 'string' } },
  { name: 'chapter', in: 'query', schema: { type: 'string' } },
  { name: 'filter', in: 'query', schema: { type: 'string' }, description: 'JSON filter tree' },
  { name: 'debug', in: 'query', schema: { type: 'boolean' } },
];

export function buildOpenApiDocument(): Record<string, unknown> {
  return {
    openapi: '3.0.3',
    info: {
      title: 'knowledge-query /v1',
      version: '1.2.0',
      description:
        'Knowledge retrieval for AI clients. Agentic clients: search -> read guidance -> dig_deeper via /chapter. Non-agentic clients: POST /v1/deepsearch. Old (unversioned) routes remain frozen byte-compatible; all new fields live only under /v1.',
    },
    servers: [{ url: '/', description: 'same origin as the service' }],
    security: [{ bearer: [] }, { queryToken: [] }],
    paths: {
      '/v1/search': {
        get: {
          operationId: 'search',
          summary: 'hybrid FTS5+vector search with deterministic guidance',
          parameters: SEARCH_PARAMS,
          responses: {
            200: ok({ $ref: '#/components/schemas/SearchResponse' }),
            400: err('invalid parameter'),
            503: err('index not ready'),
          },
        },
        post: {
          operationId: 'searchPost',
          summary: 'same contract with a JSON body',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['q'],
                  properties: {
                    q: { type: 'string' },
                    limit: { type: 'integer' },
                    filter: { type: 'object' },
                    debug: { type: 'boolean' },
                    kinds: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          responses: {
            200: ok({ $ref: '#/components/schemas/SearchResponse' }),
            400: err('invalid parameter'),
            503: err('index not ready'),
          },
        },
      },
      '/v1/deepsearch': {
        post: {
          operationId: 'deepsearch',
          summary: 'one-shot multi-round retrieval with citation verification',
          description:
            'Non-agentic one-hop contract. preset dial (deployment design section 2.4): quick=1 round/4 llm calls/30s wall clock, standard (default)=2/8/120s, deep=3/12/300s; explicit options override the preset field by field. A soft budget stop still synthesizes from the evidence at hand (degraded[] names it, stats.stopReason=budget); unsupported[] lists assertions the evidence could not back — never cite them as settled.',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['q'],
                  properties: {
                    q: { type: 'string', maxLength: 2000 },
                    preset: { type: 'string', enum: ['quick', 'standard', 'deep'] },
                    filter: { type: 'object' },
                    options: {
                      type: 'object',
                      properties: {
                        max_rounds: { type: 'integer', minimum: 1, maximum: 10 },
                        max_llm_calls: { type: 'integer', minimum: 1, maximum: 64 },
                        wall_clock_ms: { type: 'integer', minimum: 1000, maximum: 3600000 },
                      },
                      description: 'overrides the preset field by field',
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: ok({ $ref: '#/components/schemas/DeepsearchResponse' }),
            400: err('invalid parameter'),
            429: err('deepsearch slot overflow (Retry-After header)'),
            503: err('index not ready or llm unavailable'),
          },
        },
      },
      '/v1/deepsearch/stream': {
        post: {
          operationId: 'deepsearchStream',
          summary: 'one-shot multi-round retrieval as a text/event-stream (SSE)',
          description:
            'Same request body and budget semantics as POST /v1/deepsearch. Event order: status → kernel progress events (queries/evidence/answer/flags) → synthesis → done (full projection) | error. Heartbeat comments every 15s; client disconnect cancels the job (soft budget stop).',
          requestBody: { content: { 'application/json': { schema: { type: 'object' } } } },
          responses: {
            200: {
              description: 'text/event-stream',
              content: { 'text/event-stream': { schema: { type: 'string' } } },
            },
            400: err('invalid body / clarify requires job mode'),
            429: err('deepsearch slot overflow'),
            503: err('deepsearch not available'),
          },
        },
      },
      '/v1/chapter': {
        get: {
          operationId: 'chapter',
          summary: 'full markdown text of one chapter',
          parameters: [
            { name: 'doc', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'file', in: 'query', required: true, schema: { type: 'string' } },
          ],
          responses: {
            200: ok({ type: 'object' }),
            400: err('missing parameter'),
            404: err('chapter not found'),
          },
        },
      },
      '/v1/domain/glossary': {
        get: {
          operationId: 'domainGlossary',
          summary: 'domain glossary terms (category/q filters, paging)',
          parameters: [
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
            { name: 'offset', in: 'query', schema: { type: 'integer' } },
          ],
          responses: { 200: ok({ type: 'object' }) },
        },
      },
      '/v1/domain/terms': {
        get: {
          operationId: 'domainTerms',
          summary: 'bilingual EN/zh term pairs (region/kind/q filters, paging)',
          parameters: [
            { name: 'region', in: 'query', schema: { type: 'string' } },
            { name: 'kind', in: 'query', schema: { type: 'string' } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
            { name: 'offset', in: 'query', schema: { type: 'integer' } },
          ],
          responses: { 200: ok({ type: 'object' }) },
        },
      },
      '/v1/domain/concepts': {
        get: {
          operationId: 'domainConcepts',
          summary: 'concept map 1-hop adjacency lookup',
          parameters: [
            {
              name: 'term',
              in: 'query',
              schema: { type: 'string' },
              description: 'glossary term id',
            },
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
          ],
          responses: { 200: ok({ type: 'object' }) },
        },
      },
      '/v1/graph/neighbors': {
        get: {
          operationId: 'graphNeighbors',
          summary: 'deterministic BFS neighbors in the structure graph (zero-LLM)',
          description:
            'Traverses the domain concept map (glossary term nodes + extracted-structure nodes, typed edges). ' +
            'Per level, edges are ordered by weight desc then target id; `limit` caps each level and `truncated` reports a hit cap.',
          parameters: [
            {
              name: 'id',
              in: 'query',
              required: true,
              schema: { type: 'string' },
              description:
                'node id: term:<glossary-id> or <org>/<system>/structure/<type>/<fileId>',
            },
            { name: 'depth', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 3 } },
            {
              name: 'kinds',
              in: 'query',
              schema: { type: 'string' },
              description:
                'comma-separated edge kinds (co-occurs/field-of/enumerates/relates-to/uses-message/parent-of/key-field-of)',
            },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
          ],
          responses: {
            200: ok({ type: 'object' }),
            400: err('invalid depth/kinds/limit'),
            404: err('node not found'),
            503: err('concept map not available'),
          },
        },
      },
      '/v1/graph/path': {
        get: {
          operationId: 'graphPath',
          summary: 'deterministic shortest path between two graph nodes',
          description:
            'BFS shortest path; equal-length ties are ordered by node-id sequence. `limit` returns up to 5 equal-length paths.',
          parameters: [
            { name: 'from', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'to', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'max-hops', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 4 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 5 } },
          ],
          responses: {
            200: ok({ type: 'object' }),
            400: err('invalid max-hops/limit'),
            404: err('node not found'),
            503: err('concept map not available'),
          },
        },
      },
      '/v1/traceability/requirement/{id}': {
        get: {
          operationId: 'traceabilityRequirement',
          summary: 'WI8 traceability chain for one requirement (typed gaps, real-leg coverage)',
          description:
            'Thin adapter over /r/KnowledgeQueryApi__traceability (design §3): same internals, no independent logic. A nonexistent requirement id is the single 404; missing chain legs are typed gaps, never errors. fingerprintState is absent-mode until the WI10 live seam activates.',
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'knowledge-object requirement id',
            },
          ],
          responses: {
            200: ok({ $ref: '#/components/schemas/TraceabilityResponse' }),
            400: err('missing id'),
            404: err('requirement not found'),
          },
        },
      },
      '/v1/traceability/requirement': {
        get: {
          operationId: 'traceabilityRequirementQuery',
          summary:
            'T1 traceability chain by requirementId (version) or requirementKey (resolved version)',
          description:
            'Query parameters requirementId and requirementKey are mutually exclusive — exactly one. requirementKey resolves through the shared T1 version resolver over the supersedes chain: an ambiguous key (cycle or multiple accepted vertices) is HTTP 409 code nop.err.kq.traceability.ambiguous-key with errors.candidates[]/errors.reason; no accepted version or unknown key is 404 (a non-accepted record adds errors.state no-accepted-version); parameter errors are 400. The /v1/traceability/requirement/{id} path stays frozen to requirementId.',
          parameters: [
            {
              name: 'requirementId',
              in: 'query',
              schema: { type: 'string' },
              description: 'knowledge-object requirement version id (ko_) — exclusive with requirementKey',
            },
            {
              name: 'requirementKey',
              in: 'query',
              schema: { type: 'string' },
              description: 'logical key <authority>:<key> resolved to the accepted version — exclusive with requirementId',
            },
          ],
          responses: {
            200: ok({ $ref: '#/components/schemas/TraceabilityResponse' }),
            400: err('parameter errors (both/neither, invalid key)'),
            404: err('unknown id/key or no accepted version'),
            409: err('ambiguous logical key (cycle or multiple accepted vertices)'),
          },
        },
      },
      '/v1/traceability/gaps': {
        get: {
          operationId: 'traceabilityGaps',
          summary: 'WI8 per-requirement gap report ("which requirements lack tests")',
          description:
            'Thin adapter over /r/KnowledgeQueryApi__traceabilityGaps. kind filters the closed WI7 gap union; an absent store answers an honest empty report, never a 503.',
          parameters: [
            {
              name: 'kind',
              in: 'query',
              schema: {
                type: 'string',
                enum: ['unimplemented', 'untested', 'unresolved-link', 'degraded-anchor'],
              },
              description: 'gap-kind filter (closed union; unknown values are a 400 with allowed)',
            },
          ],
          responses: {
            200: ok({ $ref: '#/components/schemas/TraceabilityGapsResponse' }),
            400: err('unknown kind'),
          },
        },
      },
      '/v1/traceability/symbol/{ref}': {
        get: {
          operationId: 'traceabilitySymbol',
          summary: 'WI8 reverse trace from an anchor ref ("which code has no requirement")',
          description:
            'Thin adapter over /r/KnowledgeQueryApi__symbolTrace. ref is a nop-code:/vfs: anchor ref or ko id, percent-encoded (a vfs path may contain /). A ref nothing references is an empty objects array with HTTP 200, not a 404.',
          parameters: [
            {
              name: 'ref',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'anchor ref or ko id, URL-encoded',
            },
          ],
          responses: {
            200: ok({ $ref: '#/components/schemas/SymbolTraceResponse' }),
            400: err('missing ref'),
          },
        },
      },
      '/v1/traceability/impact': {
        get: {
          operationId: 'traceabilityImpact',
          summary: 'T4 impact analysis: affected + dependent requirements, cycles, regression tests',
          description:
            'Thin adapter over /r/KnowledgeQueryApi__impactAnalysis. refs are repeated query ' +
            'parameters (style form, explode true): refs=<percent-encoded ref>&refs=<...>, each ' +
            'ref independently percent-encoded (nop-code:<symbolId> or vfs:<path> may contain ' +
            '/, :, ,). The array is passed through verbatim — no comma splitting. depth is an ' +
            'integer 1..3 (default 1). Format-legal refs that match nothing resolve into gaps[] ' +
            'with HTTP 200, not a parameter error; the warnings[] always name ' +
            'code-graph-edges-may-be-incomplete.',
          parameters: [
            {
              name: 'refs',
              in: 'query',
              required: true,
              schema: { type: 'array', items: { type: 'string' }, minItems: 1 },
              style: 'form',
              explode: true,
              description:
                'anchor refs to analyze, each nop-code:<symbolId> or vfs:<path>, repeated query parameters, percent-encoded per ref',
            },
            {
              name: 'depth',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 3 },
              description: 'reverse depends-on expansion depth, default 1',
            },
          ],
          responses: {
            200: ok({ $ref: '#/components/schemas/ImpactAnalysisResponse' }),
            400: err('invalid parameter (empty/illegal refs, depth outside 1..3)'),
          },
        },
      },
      '/v1/knowledge/derived': {
        get: {
          operationId: 'knowledgeDerived',
          summary:
            'M3-WI9/T5 derived-knowledge retrieval over the knowledge-object store (flat filters, honest empty answers)',
          description:
            'Thin adapter over /r/KnowledgeQueryApi__derivedKnowledge. Items are knowledge-report-v1 entries with their epistemic class; judgment rows are read-only. items[].unresolvedRefs (T5) carries failed exact-reference tokens; unknown filter values are the honest empty set, never errors.',
          parameters: [
            {
              name: 'epistemic',
              in: 'query',
              schema: { type: 'string' },
              description: 'epistemic class filter: proved|measured|heuristic|judged',
            },
            {
              name: 'channel',
              in: 'query',
              schema: { type: 'string' },
              description: 'report channel filter: checks|facts|signals|judgments',
            },
            {
              name: 'kind',
              in: 'query',
              schema: { type: 'string' },
              description: 'entry kind filter (facts/signals)',
            },
            {
              name: 'subject',
              in: 'query',
              schema: { type: 'string' },
              description: 'entry subject filter',
            },
            {
              name: 'scope',
              in: 'query',
              schema: { type: 'string' },
              description: 'entry scope filter',
            },
          ],
          responses: {
            200: ok({ $ref: '#/components/schemas/DerivedKnowledgeResponse' }),
            400: err('invalid parameter'),
          },
        },
      },
      '/v1/stats': {
        get: {
          operationId: 'stats',
          summary: 'index size, coverage, freshness, service counters',
          responses: { 200: ok({ type: 'object' }), 503: err('index not ready') },
        },
      },
    },
    components: {
      securitySchemes: {
        bearer: {
          type: 'http',
          scheme: 'bearer',
          description: 'Authorization: Bearer <server.auth-token> — the program path.',
        },
        queryToken: {
          type: 'apiKey',
          in: 'query',
          name: 'token',
          description:
            'token=<server.auth-token> query parameter — the browser path (a page navigation cannot attach a header). The header wins when both are present.',
        },
      },
      schemas: {
        Error: errorSchema,
        Guidance: guidanceSchema,
        SearchResponse: searchResponse,
        DeepsearchResponse: deepsearchResponse,
        TraceabilityResponse: traceabilityResponse,
        TraceabilityGapsResponse: traceabilityGapsResponse,
        SymbolTraceResponse: symbolTraceResponse,
        ImpactAnalysisResponse: impactAnalysisResponse,
        DerivedKnowledgeResponse: derivedKnowledgeResponse,
      },
    },
  };
}

// ---- WI12 MCP schema derivation (design §5: MCP mirrors REST, same source) ----
//
// The three traceability MCP tools take their in/out schemas from THIS document — the
// same machine-readable contract the /v1 surface serves — instead of a hand-maintained
// parallel JSON Schema set (the drift WI8's single-source rule exists to prevent). The
// only new logic is the mapping itself: OpenAPI path/query parameters become MCP tool
// arguments (`id` is renamed `requirementId` to match the flat canonical body), the
// response component schema becomes the tool's outputSchema, and an optional `@selection`
// argument is added so the MCP face projects exactly like the canonical face. mcp.ts is
// the only consumer.

const TRACEABILITY_TOOL_PARAM_RENAMES = new Map<string, string>([['id', 'requirementId']]);

export function traceabilityToolSchemas(): Record<
  string,
  { inputSchema: Record<string, any>; outputSchema: unknown }
> {
  const doc = buildOpenApiDocument();
  const components = (doc.components as any).schemas;
  const derive = (path: string, outputSchemaName: string) => {
    const op = (doc.paths as any)[path].get;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const p of op.parameters ?? []) {
      const name = TRACEABILITY_TOOL_PARAM_RENAMES.get(p.name) ?? p.name;
      properties[name] = { ...(p.schema ?? { type: 'string' }), description: p.description };
      if (p.required) required.push(name);
    }
    properties['@selection'] = {
      type: 'string',
      description:
        'optional nop-style field projection over the envelope, e.g. "requirementId,coverage{implemented,verified}"; ' +
        'an unknown field is a hard -32602 error naming the field (same semantics as the canonical face)',
    };
    return {
      inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}) },
      outputSchema: components[outputSchemaName],
    };
  };
  return {
    // T1: the requirement tool takes its schema from the NEW query path (requirementId /
    // requirementKey are already flat argument names — no rename needed); the frozen
    // /{id} path remains the schema source for nothing and is kept out of MCP.
    traceability_requirement: derive('/v1/traceability/requirement', 'TraceabilityResponse'),
    traceability_gaps: derive('/v1/traceability/gaps', 'TraceabilityGapsResponse'),
    symbol_trace: derive('/v1/traceability/symbol/{ref}', 'SymbolTraceResponse'),
    // T4: impact_analysis joins the single-source derivation (refs derives as the flat
    // string[] argument from the explode-form query parameter; output = the
    // ImpactAnalysisResponse component).
    impact_analysis: derive('/v1/traceability/impact', 'ImpactAnalysisResponse'),
    // T5/M3-WI9: derived_knowledge joins the single-source derivation (its flat query
    // parameters are already flat argument names; output = DerivedKnowledgeResponse).
    derived_knowledge: derive('/v1/knowledge/derived', 'DerivedKnowledgeResponse'),
  };
}
