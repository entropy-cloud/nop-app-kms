// src/http.ts — REST surface: /search, /health, /stats, /chapter, /doc-structure,
// /baseline, plus the opt-in /admin/reindex control (see createReindexJob for why the
// console gained a write path and what guards it).
// Plain node:http, no framework (S0 zero-heavy-deps red line). The query process opens the
// index read-only: search never writes, and a reindex run happens in a child process that
// is reloaded into this one on success (freshness walk caches 60s in-process).

import { DatabaseSync } from 'node:sqlite';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile as readFsFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { stderrLine } from './log.ts';
import {
  TelemetryStore,
  tokensFromChars,
  type TelemetryCost,
  type TelemetryEvent,
  type TelemetryOutcome,
} from './telemetry.ts';
import { fileURLToPath } from 'node:url';
import { Store } from './store.ts';
import { search, FilterError } from './search.ts';
import {
  loadGlossary,
  loadBilingual,
  loadConceptMap,
  resolveGlossaryPath,
  normalizeKey,
} from './glossary.ts';
import {
  graphNeighbors,
  graphPath,
  loadConfigGraph,
  loadLibraryGraph,
  resolveNodeId,
  EDGE_KINDS,
  type LoadedGraph,
} from './graph.ts';
import { createEmbedder, probeEmbedder } from './embed.ts';
import { CHUNK_KINDS } from './kinds.ts';
import { walkDocs, readState, isS5Done } from './walk.ts';
import {
  chapterHashDiff,
  compileStatus,
  computeCompileInputs,
  INPUT_NAMES,
  type CompileInputs,
} from './fingerprint.ts';
import { apiCatalog, OPERATIONS, USAGE } from './api-catalog.ts';
import { createLlmClient, probeLlm, type LlmClient } from './deepsearch/llm.ts';
import { runDeepsearch as runDeepsearchEngine } from './deepsearch/engine.ts';
import { JobGate, Semaphore } from './deepsearch/concurrency.ts';
import { JobManager } from './deepsearch/jobs.ts';
import { JobDb, deriveIndexBuildId } from './deepsearch/jobdb.ts';
import { assertEgressPolicy } from './deepsearch/netgate.ts';
import { startLanggraphRun } from './deepsearch/graph.ts';
import { stateProjection } from './deepsearch/state.ts';
import {
  isPreset,
  withDeepsearchPreset,
  type DeepsearchRequestOptions,
} from './deepsearch/presets.ts';
import { buildGuidance, sendV1Error, classifyThrown, codeForStatus } from './v1.ts';
import { synthesizeMessages } from './deepsearch/prompts.ts';
import { evaluateRanking, answerAnchorCoverage, type RankedItem } from './metrics.ts';
import { buildOpenApiDocument } from './openapi.ts';
// service-discovery convention: capabilities + successor openapi.json are pure
// projections of the same operation registry that serves GET /api.
import { buildCapabilities } from './capabilities.ts';
import { buildProjectedOpenApi } from './openapi-projected.ts';
import {
  validateLogicalKey,
  type AnchorKind,
  type KnowledgeObject,
} from './knowledge-objects.ts';
import { openKnowledgeStore, type KnowledgeStore } from './knowledge-store.ts';
import {
  aggregateFingerprintState,
  type NopCodeResolver,
  type ResourcePathResolver,
} from './code-anchor.ts';
import {
  TRACEABILITY_GAP_KINDS,
  traceabilityChain,
  type TraceabilityGap as TraceabilityGapType,
  resolveRequirementVersion,
  type TraceabilityChainResult,
  type TraceabilityGapKind,
} from './traceability.ts';
// T4 impact analysis (requirements-traceability design §5.5): derivation lives in
// impact.ts; this module owns only transport parsing + error translation.
import { impactAnalysisFor, ImpactParameterError } from './impact.ts';
import { modelChecksFor, type ModelCheckFilters } from './check-results.ts';
import { derivedKnowledgeFor, type DerivedKnowledgeFilters } from './derived-knowledge.ts';
import { bearerFrom, corsHeadersFor, RateLimiter } from './auth.ts';
import type { RegistryDb } from './registry-db.ts';
import { RegistryError } from './registry-db.ts';
import { createMcpHandler } from './mcp.ts';
import { PACKAGE_ROOT, textValue } from './config.ts';
import {
  AUTH_ERRORS,
  KMS_ERRORS,
  RegistryOps,
  libraryAccessVerdict,
  scopesForRoles,
  type CallerContext,
  type ResolvedApiToken,
  type ResolvedSession,
} from './registry-ops.ts';
import { PASSWORD_LENGTH_ERROR } from './password.ts';
import {
  LibraryError,
  checkVisibility,
  corpusPathFor,
  findLibrary,
  indexPathFor,
  loadRegistry,
  recordApprovalWorkitem,
  recordLibraryApprovalWorkitem,
  resolveLibraryArg,
  visibleLibraries,
  type AccessVerdict,
  type LibraryRecord,
} from './library.ts';
import { decide, type DecisionProvider } from './router.ts';
import { loadClaims, type ClaimRecord } from './claims.ts';
import { resolveEvidenceUri } from './evidence.ts';
import { loadWikiPages, lookupWikiKey, lookupWikiPage, wikiStatus } from './wiki.ts';

const MAX_BODY_BYTES = 1024 * 1024;
const WALK_CACHE_MS = 60_000;

/** Nop marks these LoginApi methods @Auth(publicAccess = true); each validates its own token. */
const PUBLIC_RPC_OPERATIONS = new Set([
  'LoginApi__login',
  'LoginApi__logout',
  'LoginApi__refreshToken',
  'LoginApi__getLoginUserInfo',
]);

// Service-discovery endpoints are always public, read-only and unauthenticated
// (convention §Required Discovery Endpoints); /health stays open as before.
function isPublicDiscoveryPath(pathname: string): boolean {
  return pathname === '/openapi.json' || pathname === '/v1/capabilities';
}

/** Project-level allowlist check (inlined from the deleted access.ts adapter). */
function projectAllowed(
  auth: { scopes: string[]; projects: string[] } | null,
  projectId: string,
): boolean {
  if (!auth) return true; // auth disabled
  if (auth.scopes.includes('admin')) return true;
  if (!auth.projects.length) return true;
  return auth.projects.includes(projectId);
}
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
// The console is a built React bundle (tools/knowledge-query/web -> public/_assets). The
// hand-written page is gone; a missing bundle is reported as such rather than failing as a
// blank page, because the two failure modes look identical in a browser.
const ASSETS_DIR = path.join(PUBLIC_DIR, '_assets');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export class ServiceState {
  declare config: any;
  declare root: string;
  declare log: (...m: string[]) => void;
  declare store: Store | null;
  /** versioned library registry; the default library binds state.store */
  declare registry: ReturnType<typeof loadRegistry>;
  /** read-only handles for named libraries, opened lazily by storeFor() */
  declare libraryStores: Map<string, Store>;
  declare embedder: any;
  declare embedding: {
    adapter: string;
    active: boolean;
    degraded: boolean;
    reason: string | null;
    dim: number | null;
    probed_ms: number | null;
  };
  declare vectors: Map<number, Float32Array> | null;
  declare startedAt: number;
  declare dbPath: string;
  declare requestsServed: number;
  declare recentLatencies: number[];
  declare walkCache: { at: number; walked: string[] } | null;
  declare reindex: any;
  declare reindexRunner: any;
  declare supersededStores: Store[];
  // deepsearch availability is a STARTUP decision (deepsearch design §9): enabled but
  // probed-unreachable -> every deepsearch endpoint answers 404 with this reason instead
  // of exposing a half-working capability. Runtime LLM failures degrade per request.
  declare deepsearch: {
    enabled: boolean;
    engine: string;
    model: string | null;
    key_present: boolean;
    remote_allowed: boolean;
    available: boolean;
    reason: string | null;
    llm: LlmClient | null;
  };
  declare deepsearchGate: JobGate;
  declare llmSemaphore: Semaphore;
  declare jobManager: JobManager | null;
  declare jobDb: JobDb | null;
  declare suspiciousEvidence: number;
  // scenario observability hook (roadmap WI-S1): requests tagged with X-KQS-Scenario
  // are counted here; /stats exposure lands with WI-O3. Capped so an unbounded header
  // value space cannot grow the map forever.
  declare scenarioHits: Map<string, number>;
  /** append-only per-library event/cost ledgers (improvement design §6) */
  declare telemetry: TelemetryStore;
  /** identity/scopes resolved by the auth gate for the CURRENT request (WI8) */
  declare authedIdentity: string | null;
  /** NopAuthUser.userName of the current principal (YAML `readers` match this) */
  declare authedUserName: string | null;
  declare authedScopes: string[];
  declare authedDepartments: string[];
  /** project allowlist of the CURRENT token; empty = unrestricted */
  declare authedProjects: string[];
  /** SQLite project/token registry; null when server.registry-db is not configured */
  declare registryDb: RegistryDb | null;
  /** NopAuthSession identity resolved by the auth gate for the CURRENT request */
  declare authedSessionId: string | null;
  declare authedUserId: string | null;
  /** injectable WI7 decision provider; absent -> deterministic fallback */
  declare routeDecider?: DecisionProvider | null;
  /** lazily-opened WI1 knowledge-object store (WI8); null when unconfigured or absent */
  private koStore: KnowledgeStore | null = null;
  private koTried = false;
  /** config fact reported at /health: a knowledge-objects db path is in effect */
  private koConfigured = false;

  constructor({
    config,
    root,
    log = () => {},
    store = null,
    embedder = null,
    vectors = null,
    startedAt = Date.now(),
  }: {
    config: any;
    root: string;
    log?: (...m: string[]) => void;
    store?: Store | null;
    embedder?: any;
    vectors?: Map<number, Float32Array> | null;
    startedAt?: number;
  }) {
    this.config = config;
    this.root = root; // repo root (corpus resolution)
    this.log = log;
    this.store = store;
    this.registry = loadRegistry(config, root, PACKAGE_ROOT);
    this.libraryStores = new Map();
    this.embedder = embedder;
    this.embedding = {
      adapter: config?.embedding?.adapter || 'none',
      active: !!embedder,
      degraded: false,
      reason: embedder ? null : 'adapter=none',
      dim: null,
      probed_ms: null,
    };
    this.vectors = vectors;
    this.startedAt = startedAt;
    this.dbPath = path.join(root, 'index-data', 'kb.sqlite'); // set by openIndex
    this.requestsServed = 0;
    this.recentLatencies = [];
    this.walkCache = null;
    this.reindex = null; // set by createReindexJob when one is running
    // handles displaced by reloadIndex, closed only at shutdown (see reloadIndex)
    this.supersededStores = [];
    this.deepsearch = {
      enabled: Boolean(config?.deepsearch?.enabled),
      engine: String(config?.deepsearch?.engine || 'sequential'),
      model: String(config?.deepsearch?.provider?.model || '') || null,
      key_present: Boolean(String(config?.deepsearch?.provider?.['api-key'] || '')),
      remote_allowed: Boolean(config?.deepsearch?.provider?.['allow-remote-endpoint']),
      available: false,
      reason: 'disabled',
      llm: null,
    };
    const conc = config?.deepsearch?.concurrency || {};
    this.deepsearchGate = new JobGate({
      maxJobs: Number(conc['max-jobs']) || 2,
      onOverflow: conc['on-overflow'] === 'queue' ? 'queue' : 'reject',
      queueDepth: Number(conc['queue-depth']) || 8,
      retryAfterSeconds: 5,
    });
    this.llmSemaphore = new Semaphore(Number(conc['max-llm-calls']) || 4);
    this.jobManager = null; // set by open() once the LLM probe decided availability
    this.jobDb = null; // opened by open() alongside the manager
    this.suspiciousEvidence = 0;
    this.scenarioHits = new Map();
    this.telemetry = new TelemetryStore({ root: config?.telemetry?.root ?? null });
    this.authedIdentity = null;
    this.authedUserName = null;
    this.authedScopes = [];
    this.authedDepartments = [];
    this.authedProjects = [];
    this.registryDb = null;
    this.authedSessionId = null;
    this.authedUserId = null;
    this.routeDecider = null;
  }

  /** WI8 read-path handle over the knowledge-object store (traceability queries).
   *  Config keys: `knowledge-objects.db` / `knowledge-objects.blob-root` (relative paths
   *  resolve against PACKAGE_ROOT like server.registry-db); defaults match the WI2/WI11
   *  CLI tools (`index-data/knowledge-objects.sqlite` + `<db dir>/blobs`). Absent config
   *  or absent db file answers null — the traceability operations turn that into the
   *  honest empty envelope, never a 500 and never a default-store fallback surprise.
   *  `db: null` (or '') disables the feature explicitly (configured=false). */
  koStoreFor(): KnowledgeStore | null {
    if (this.koTried) return this.koStore;
    this.koTried = true;
    const cfg = this.config?.['knowledge-objects'];
    const dbRaw = cfg && typeof cfg === 'object' && typeof cfg.db === 'string' ? cfg.db : undefined;
    const disabled = cfg != null && typeof cfg === 'object' && (cfg.db === null || cfg.db === '');
    // `configured` = a knowledge-objects config section is actually in effect — an
    // unconfigured service reports configured:false, not a vacuous true.
    this.koConfigured = cfg != null && typeof cfg === 'object' && !disabled;
    if (disabled) return null;
    const dbPath = path.resolve(PACKAGE_ROOT, dbRaw || 'index-data/knowledge-objects.sqlite');
    if (!existsSync(dbPath)) return null;
    const blobRootRaw =
      cfg &&
      typeof cfg === 'object' &&
      typeof cfg['blob-root'] === 'string' &&
      cfg['blob-root'].trim()
        ? cfg['blob-root']
        : null;
    const blobRoot = blobRootRaw
      ? path.resolve(PACKAGE_ROOT, blobRootRaw)
      : path.join(path.dirname(dbPath), 'blobs');
    try {
      this.koStore = openKnowledgeStore(dbPath, blobRoot);
    } catch (e) {
      this.log(`knowledge-objects: store open failed: ${String((e as Error).message || e)}`);
      return null;
    }
    return this.koStore;
  }

  /** Read-only store bound to a library. The default library keeps this.store (the
   *  frozen index path); a named library opens its own index once and caches the handle.
   *  A missing index returns null — never the default store as a fallback. */
  storeFor(id: string): Store | null {
    const lib = findLibrary(this.registry, id);
    if (!lib) return null;
    if (lib.id === this.registry.defaultLibrary) return this.store;
    const cached = this.libraryStores.get(lib.id);
    if (cached) return cached;
    const indexFile = indexPathFor(lib, PACKAGE_ROOT);
    if (!existsSync(indexFile)) return null;
    const store = openReadOnly(
      indexFile,
      String(this.config?.index?.['fts-tokenizer'] || 'trigram'),
    );
    this.libraryStores.set(lib.id, store);
    return store;
  }

  noteScenario(id: string) {
    if (this.scenarioHits.size < 200 || this.scenarioHits.has(id))
      this.scenarioHits.set(id, (this.scenarioHits.get(id) ?? 0) + 1);
  }

  static async open({
    config,
    root,
    indexRoot,
    log = () => {},
  }: {
    config: any;
    root: string;
    indexRoot: string;
    log?: (...m: string[]) => void;
  }): Promise<ServiceState> {
    const dbPath = path.join(indexRoot, 'kb.sqlite');
    const state = new ServiceState({ config, root, log });
    state.dbPath = dbPath;
    if (!existsSync(dbPath)) return state;
    state.store = openReadOnly(dbPath, config.index?.['fts-tokenizer'] || 'trigram');
    state.embedder = createEmbedder(config, { log });
    state.embedding.adapter = config?.embedding?.adapter || 'none';
    // Startup probe: one round trip decides whether the vector channel is usable for the
    // whole process. Without it every query on a model-less machine pays MAX_RETRIES +
    // RETRY_BACKOFF_MS before search() degrades (~1.5 s of dead wait, per request). After
    // degradation the stored vectors are left on disk untouched — if the endpoint comes back
    // the next restart (or a reindex) picks the channel up again.
    if (state.embedder && state.config.embedding?.probe !== false) {
      const probe = await probeEmbedder(state.config, state.embedder, {
        timeoutMs: Number(state.config.embedding?.['probe-timeout-ms'] || 30000),
        log,
      });
      state.embedding.probed_ms = probe.ms;
      state.embedding.dim = probe.dim;
      if (probe.ok) {
        state.embedding.active = true;
      } else if (state.config.embedding?.['degrade-on-probe-failure'] === false) {
        log(
          `embedding: probe failed (${probe.reason}) — degrade-on-probe-failure=false, keeping the vector channel on`,
        );
      } else {
        log(
          `embedding: ${probe.reason} — vector channel OFF, serving FTS5 only (set embedding.adapter: none to make this explicit)`,
        );
        state.embedder = null;
        state.embedding.active = false;
        state.embedding.degraded = true;
        state.embedding.reason = probe.reason;
      }
    } else if (!state.embedder) {
      state.embedding.active = false;
    }
    if (state.embedder) state.vectors = state.store.loadVectors();

    // Deepsearch probe (deepsearch design §9 row 1): enabled + unreachable/empty model at
    // boot = the capability stays 404'd with the reason recorded. One round trip, own
    // timeout, never retried into a stall.
    if (state.deepsearch.enabled) {
      const client = createLlmClient(config, { log });
      const probe = await probeLlm(config, client, {
        timeoutMs: 10000,
        log,
      });
      // egress gate BEFORE any LLM traffic (deepsearch design §10.3, fail fast)
      assertEgressPolicy(config);
      state.deepsearch.llm = client;
      state.deepsearch.available = probe.ok;
      state.deepsearch.reason = probe.ok ? null : `llm-unavailable@boot: ${probe.reason}`;
      if (!probe.ok) state.deepsearch.llm = null;
    }
    // job DB (WI-DS5): a disposable cache NEXT TO kb.sqlite — the query process still
    // never writes kb.sqlite itself. Relative paths resolve against the index root.
    const jobsDbPath = path.isAbsolute(String(config.deepsearch.jobs.db))
      ? String(config.deepsearch.jobs.db)
      : path.join(indexRoot, String(config.deepsearch.jobs.db).replace(/^index-data\//, ''));
    state.jobDb = JobDb.open(jobsDbPath);
    state.jobManager = new JobManager(
      state.deepsearchGate,
      {
        runEngine: async (input, kernelDeps) =>
          (
            await runDeepsearchEngine(input, {
              ...kernelDeps,
              // job-mode preset dial: same materialization as the sync endpoint
              config: withDeepsearchPreset(
                kernelDeps.config,
                input.preset ?? null,
                input.options ?? null,
              ),
            })
          ).state,
        startLanggraphRun,
        buildDeps: () => ({
          store: state.store,
          embedder: state.embedder,
          config: state.config,
          llm: state.deepsearch.llm,
          vectors: state.vectors,
          llmGate: {
            acquire: (opts) => state.llmSemaphore.acquire(opts),
            release: () => {
              state.llmSemaphore.release();
            },
          },
        }),
      },
      log,
      state.jobDb,
    );
    const interrupted = state.jobManager.recoverFromDb();
    if (interrupted)
      log(`deepsearch: ${interrupted} active job(s) marked interrupted after restart`);
    return state;
  }

  close() {
    // stop deepsearch jobs first: their kernels touch the store, which closes below
    if (this.jobManager) {
      this.jobManager.cancelAll();
    }
    for (const db of [this.store, ...this.supersededStores, ...this.libraryStores.values()]) {
      try {
        db?.close();
      } catch {
        /* idempotent */
      }
    }
    this.supersededStores = [];
    this.libraryStores.clear();
    if (this.jobDb) {
      this.jobDb.close();
      this.jobDb = null; // idempotent close (tests close twice)
    }
    if (this.registryDb) {
      try {
        this.registryDb.close();
      } catch {
        /* idempotent */
      }
      this.registryDb = null;
    }
    if (this.koStore) {
      try {
        this.koStore.close();
      } catch {
        /* idempotent */
      }
      this.koStore = null;
    }
  }

  async freshness() {
    const store = this.store;
    if (!store) throw new Error('index not built');
    const docs = store.listDocs();
    const indexed = new Set(docs.map((d) => d.target));
    const seen = new Set();
    const stale = [];
    if (!this.walkCache || Date.now() - this.walkCache.at > WALK_CACHE_MS) {
      const walked = [];
      for await (const { dir, state } of walkDocs(resolveCorpus(this.config, this.root))) {
        walked.push(String(state.target || dir));
      }
      this.walkCache = { at: Date.now(), walked };
    }
    for (const target of this.walkCache.walked) {
      seen.add(target);
      if (!indexed.has(target)) stale.push(target);
    }
    const missing = docs.map((d) => d.target).filter((t) => !seen.has(t));
    return {
      indexed: docs.length,
      // a count, not the walk list itself — the console renders this as "indexed/walked"
      walked: this.walkCache.walked.length,
      stale,
      missing,
      last_index_at: store.getMeta('last_index_at'),
    };
  }

  // Reload the index artifacts after an external run changed them. Both the read-only
  // store handle and the in-process vector map are reloaded: the vectors are loaded once
  // at startup, so without this a freshly indexed chunk stays invisible to the vector
  // channel until the service restarts.
  reloadIndex({ tokenizer }: { tokenizer: string }) {
    const next = openReadOnly(this.dbPath, tokenizer);
    // Swap the reference BEFORE touching the old handle. Closing it here would abort a
    // search that happens to be mid-flight on it, and reloadIndex runs from the reindex
    // job's completion callback — i.e. at an arbitrary point relative to traffic. The old
    // handle is parked and closed at shutdown; for a rename-based rebuild its inode is
    // unlinked but stays valid while open, so parking costs nothing but one descriptor.
    if (this.store) this.supersededStores.push(this.store);
    this.store = next;
    // Vectors are only worth loading when the query side can actually embed: with the
    // channel degraded, a 70 MB load buys nothing.
    this.vectors = this.embedder ? next.loadVectors() : null;
    this.walkCache = null;
    return { vectors: next.vectorCount(), docs: next.docCount() };
  }
}

function resolveCorpus(config: any, root: string): string {
  const c = String(config.corpus || 'analyzed');
  return path.isAbsolute(c) ? c : path.resolve(root, c);
}

// Aggregate shape the console renders as CSS bars — computed here so the page stays a thin
// client with no query language of its own. Bounded (top 12 orgs) to keep the payload small.
function buildDistribution(store: any) {
  const byOrg = store.db
    .prepare(
      `SELECT CASE WHEN instr(doc,'/')>0 THEN substr(doc,1,instr(doc,'/')-1) ELSE doc END AS org,
            COUNT(DISTINCT doc) AS docs, COUNT(*) AS chunks
     FROM chunks GROUP BY org ORDER BY chunks DESC LIMIT 12`,
    )
    .all();
  const byClass = store.db
    .prepare(
      `SELECT class, COUNT(*) AS chunks, COUNT(DISTINCT doc) AS docs FROM chunks GROUP BY class ORDER BY class`,
    )
    .all();
  const byKind = store.db
    .prepare('SELECT kind, COUNT(*) AS chunks FROM chunks GROUP BY kind ORDER BY kind')
    .all();
  return {
    byOrg,
    byClass: byClass.map((r: any) => ({
      class: r.class ?? 'unclassified',
      docs: r.docs,
      chunks: r.chunks,
    })),
    byKind: byKind.map((r: any) => ({ kind: r.kind, chunks: r.chunks })),
  };
}

// In-process request counters (ServiceState already tracks these; previously nothing
// exposed them, so latency regressions were invisible from the console).
function serviceStats(state: any) {
  const lat = [...state.recentLatencies].sort((a, b) => a - b);
  const pct = (p: number) =>
    lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null;
  const endpoints: Record<string, { count: number; p50: number | null; p95: number | null }> = {};
  for (const [route, samples] of state.endpointLatencies ?? []) {
    const sorted = [...samples].sort((a: number, b: number) => a - b);
    endpoints[route] = {
      count: sorted.length,
      p50: sorted.length ? sorted[Math.floor(0.5 * sorted.length)] : null,
      p95: sorted.length
        ? sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))]
        : null,
    };
  }
  const scenarioIds = state.scenarioHits ? [...state.scenarioHits.keys()] : [];
  const scenarioTotal = scenarioIds.reduce(
    (sum: number, id: string) => sum + (state.scenarioHits.get(id) ?? 0),
    0,
  );
  return {
    uptime_s: Math.round((Date.now() - state.startedAt) / 1000),
    requests_served: state.requestsServed,
    latency: {
      samples: lat.length,
      p50: pct(0.5),
      p95: pct(0.95),
      last: lat.length ? lat[lat.length - 1] : null,
    },
    // per-endpoint rings (WI-O3): route-level p50/p95 for the capacity bar
    endpoints,
    // scenario observability summary (WI-S1 hook + WI-O3): the runner tags requests
    // with X-KQS-Scenario; per-id counts live in state.scenarioHits
    scenarios: {
      tagged_requests: scenarioTotal,
      distinct_ids: scenarioIds.length,
      last_id: state.lastScenarioId ?? null,
    },
    rss_mb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
    reindex: state.reindex ? state.reindex.summary() : null,
  };
}

// ---- reindex job (console write surface) ----
//
// Design §9.3 declared the console a strictly read-only surface, and that had a good
// reason: an operator-triggered write is a way to lose work. This endpoint exists because
// catching up an index that drifted from an ingested corpus otherwise meant shelling into
// the box, and the drift is routine (the S5 handoff indexes one doc at a time; a batch
// ingest leaves the rest behind). The safeguards that make it acceptable:
//   - explicit `confirm` — a stray click cannot start it
//   - single flight — a concurrent run is refused (409) rather than racing on the db file
//   - async — the request returns immediately; progress is polled, so the page never holds
//     an open connection for a run that can take tens of minutes
//   - bounded log ring — the child's stdout/stderr is captured, capped, and surfaced
//   - reload-on-success — the service reloads its own store + in-process vectors, so the
//     newly indexed chunks are searchable without a restart
//   - `force` (full rebuild) is a separate, slower, opt-in mode and is labelled as such
const REINDEX_LOG_LIMIT = 4000;

export function createReindexJob(
  state: any,
  {
    indexScript,
    cwd,
    log,
    args = [],
  }: { indexScript: string; cwd: string; log: (...m: string[]) => void; args?: string[] },
) {
  const job: {
    id: string | null;
    startedAt: number | null;
    finishedAt: number | null;
    status: string;
    mode: string | null;
    exitCode: number | null;
    lines: string[];
    child: any;
    summary(): any;
    push(line: any): void;
  } = {
    id: null,
    startedAt: null,
    finishedAt: null,
    status: 'idle', // idle | running | done | failed | cancelled
    mode: null,
    exitCode: null,
    lines: [],
    child: null,
    summary() {
      return {
        status: this.status,
        mode: this.mode,
        started_at: this.startedAt,
        finished_at: this.finishedAt,
        elapsed_ms: this.finishedAt
          ? this.finishedAt - (this.startedAt as number)
          : this.startedAt
            ? Date.now() - this.startedAt
            : null,
        exit_code: this.exitCode,
        line_count: this.lines.length,
      };
    },
    push(line: any) {
      this.lines.push(String(line).replace(/\s+$/, ''));
      if (this.lines.length > REINDEX_LOG_LIMIT)
        this.lines.splice(0, this.lines.length - REINDEX_LOG_LIMIT);
    },
  };
  state.reindex = job;

  function finish(status: string, exitCode: number | null) {
    job.status = status;
    job.exitCode = exitCode;
    job.finishedAt = Date.now();
    job.child = null;
    if (status === 'done') {
      try {
        const r = state.reloadIndex({ tokenizer: state.config.index['fts-tokenizer'] });
        log(`reindex: index reloaded (${r.docs} docs, ${r.vectors} vectors)`);
      } catch (e) {
        log(
          `reindex: reload failed (${(e as Error).message}); the service still serves the previous snapshot`,
        );
      }
    }
    state.reindex = job;
  }

  return {
    get job() {
      return job;
    },
    isRunning() {
      return job.status === 'running';
    },
    start({ force = false }: { force?: boolean } = {}) {
      if (job.status === 'running')
        return { ok: false, status: 409, error: 'a reindex is already running' };
      job.id = `reindex-${Date.now()}`;
      job.startedAt = Date.now();
      job.finishedAt = null;
      job.status = 'running';
      job.mode = force ? 'force' : 'incremental';
      job.exitCode = null;
      job.lines = [];
      const argv = [...args, ...(force ? ['--force'] : [])];
      log(`reindex: starting ${job.mode} — node ${indexScript} ${argv.join(' ')}`);
      // `args` lets the caller pin --root/--config. Without them the child inherits the
      // package defaults, which is right for the service and wrong for a test harness —
      // a test that forgets them silently rebuilds the real index.
      const child = spawn('node', [indexScript, ...argv], {
        cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      job.child = child;
      const onOut = (buf: any) =>
        buf
          .toString('utf8')
          .split('\n')
          .filter((l: string) => l !== '')
          .forEach((l: string) => {
            job.push(l);
          });
      child.stdout.on('data', onOut);
      child.stderr.on('data', onOut);
      child.on('error', (e: any) => {
        job.push(`spawn failed: ${e.message}`);
        finish('failed', -1);
      });
      child.on('close', (code) => {
        finish(code === 0 ? 'done' : 'failed', code ?? -1);
      });
      return { ok: true, job: job.summary() };
    },
    cancel() {
      if (job.status !== 'running' || !job.child)
        return { ok: false, error: 'no reindex is running' };
      job.child.kill('SIGKILL');
      job.push('cancelled by operator');
      finish('cancelled', null);
      return { ok: true, job: job.summary() };
    },
    tail(n: number = 200) {
      return { ...job.summary(), lines: job.lines.slice(-n) };
    },
  };
}

// Read-only handle: the service never writes the index (design S1 principle 2).
export function openReadOnly(dbPath: string, _tokenizer: string): Store {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  // busy_timeout on the READ path too. openStore() applies it via SCHEMA, but a read-only
  // handle never runs SCHEMA — and an incremental index.ts run (now reachable from the
  // analyzed-pipeline S5 handoff) writes the very file this process is reading. Without
  // the pragma, a reader that collides with that writer fails instantly with SQLITE_BUSY.
  // The journal mode stays DELETE (a WAL db would leave -wal/-shm sidecars that replay
  // stale frames over the fresh file after a rename-based atomic rebuild).
  try {
    db.exec('PRAGMA busy_timeout = 5000');
  } catch {
    /* older sqlite builds: fall through to the immediate-failure behaviour */
  }
  return new Store(db);
}

// ---- request handling ----

function send(res: any, status: number, payload: any, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

// ---- canonical /r/{operationName} RPC (the Java-compatible wire contract) ----
//
// Legacy /search, /v1/*, MCP and the console adapter all project onto these operations.
// One envelope (ApiResponse), one error taxonomy (nop ErrorCode names), one @selection
// projector. Keeping it here avoids a circular import with parseSearchRequest / runDeepsearch.

const RPC_ERRORS = Object.freeze({
  invalidParameter: 'nop.err.kq.search.invalid-parameter',
  invalidSelection: 'nop.err.kq.search.invalid-selection',
  indexNotReady: 'nop.err.kq.index.not-ready',
  authRequired: 'nop.err.kq.auth.required',
  permissionDenied: 'nop.err.kq.auth.permission-denied',
  notFound: 'nop.err.kq.doc.not-found',
  ambiguousKey: 'nop.err.kq.traceability.ambiguous-key',
  llmUnavailable: 'nop.err.kq.analysis.llm-unavailable',
  internal: 'nop.err.kq.internal',
  routeMultiLibrary: 'nop.err.kq.route.multi-library',
  policyDenied: 'nop.err.kq.policy.denied',
  policyApprovalRequired: 'nop.err.kq.policy.approval-required',
  // nop-auth codes (NopAuthErrors / AuthCoreErrors / AuthApiErrors)
  sessionExpired: AUTH_ERRORS.sessionExpired,
  noPermission: AUTH_ERRORS.noPermission,
  loginCheckFail: AUTH_ERRORS.loginCheckFail,
  loginWithUnknownUser: AUTH_ERRORS.loginWithUnknownUser,
  loginCheckFailTooManyTimes: AUTH_ERRORS.loginCheckFailTooManyTimes,
  userNotAllowLogin: AUTH_ERRORS.userNotAllowLogin,
  invalidLoginRequest: AUTH_ERRORS.invalidLoginRequest,
  passwordNotMatch: AUTH_ERRORS.passwordNotMatch,
  passwordLengthTooShort: PASSWORD_LENGTH_ERROR,
  // KMS canonical extensions where nop-auth defines no code
  userNotFound: KMS_ERRORS.userNotFound,
  registryNotConfigured: KMS_ERRORS.registryNotConfigured,
  libraryNotFound: KMS_ERRORS.libraryNotFound,
});

/** Store handle for a library that must exist: a named library whose index is
 *  missing is an explicit not-ready error, never a silent fallback to the default store. */
function requireStore(state: any, libraryId: string): Store {
  const store = state.storeFor(libraryId) as Store | null;
  if (!store)
    throw new RpcError(RPC_ERRORS.indexNotReady, `index not ready for library '${libraryId}'`);
  return store;
}

function rpcHttpStatus(code: string): number {
  if (
    code === RPC_ERRORS.invalidParameter ||
    code === RPC_ERRORS.invalidSelection ||
    code === RPC_ERRORS.routeMultiLibrary ||
    code === RPC_ERRORS.invalidLoginRequest ||
    code === RPC_ERRORS.passwordNotMatch ||
    code === RPC_ERRORS.passwordLengthTooShort
  )
    return 400;
  if (
    code === RPC_ERRORS.authRequired ||
    code === RPC_ERRORS.sessionExpired ||
    code === RPC_ERRORS.loginCheckFail ||
    code === RPC_ERRORS.loginWithUnknownUser ||
    code === RPC_ERRORS.loginCheckFailTooManyTimes ||
    code === RPC_ERRORS.userNotAllowLogin
  )
    return 401;
  if (
    code === RPC_ERRORS.permissionDenied ||
    code === RPC_ERRORS.noPermission ||
    code === RPC_ERRORS.policyDenied ||
    code === RPC_ERRORS.policyApprovalRequired
  )
    return 403;
  if (
    code === RPC_ERRORS.notFound ||
    code === RPC_ERRORS.userNotFound ||
    code === RPC_ERRORS.libraryNotFound
  )
    return 404;
  // T1 ambiguous logical key (requirements-traceability design §2.2(5)): a conflict is
  // never a client syntax mistake — it is a state the caller must resolve (409).
  if (code === RPC_ERRORS.ambiguousKey) return 409;
  if (
    code === RPC_ERRORS.indexNotReady ||
    code === RPC_ERRORS.llmUnavailable ||
    code === RPC_ERRORS.registryNotConfigured
  )
    return 503;
  // Only an unexpected defect may surface as 500; every registered business code is a
  // client-visible failure with a 4xx status, never an accidental internal error.
  if (code === RPC_ERRORS.internal) return 500;
  return 400;
}

// Exported (WI12): the MCP face translates the canonical invalid-parameter /
// invalid-selection errors onto JSON-RPC -32602 by rethrowing the same class.
export class RpcError extends Error {
  code: string;
  detail?: unknown;
  constructor(code: string, message: string, detail?: unknown) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

function rpcError(res: any, code: string, msg: string, detail?: unknown): void {
  send(res, rpcHttpStatus(code), {
    status: -1,
    code,
    msg,
    ...(detail === undefined ? {} : { errors: detail }),
  });
}

function rpcOk(res: any, data: unknown): void {
  send(res, 200, { status: 0, data });
}

// Telemetry is strictly observational: a full disk or a bad root must never alter a
// response envelope or fail a request. Every emit is guarded and reports to stderr only.
type EventEmitInput = Omit<TelemetryEvent, 'id' | 'ts' | 'library'>;

function emitTelemetryEvent(state: any, library: string, input: EventEmitInput): void {
  try {
    state.telemetry?.writer(library).appendEvent(input);
  } catch (e) {
    stderrLine(
      `telemetry: event write failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`,
    );
  }
}

function emitTelemetryCost(state: any, row: TelemetryCost): void {
  try {
    state.telemetry?.writer(row.library).appendCost(row);
  } catch (e) {
    stderrLine(
      `telemetry: cost write failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`,
    );
  }
}

function readTelemetrySafely(
  state: any,
  library: string,
  kind: 'events' | 'cost',
  query: { limit: number; since?: string; outcome?: TelemetryOutcome },
): { records: unknown[]; total: number } {
  try {
    return state.telemetry?.read(library, kind, query) ?? { records: [], total: 0 };
  } catch (e) {
    stderrLine(
      `telemetry: read failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`,
    );
    return { records: [], total: 0 };
  }
}

/** LlmCompletion exposes chars only; tokens = ceil(chars / 4) for both directions. */
function llmCost(
  traceId: string,
  library: string,
  stage: string,
  model: string,
  completion: { promptChars: number; outputChars: number; ms: number },
): TelemetryCost {
  return {
    traceId,
    library,
    stage,
    model,
    inputTokens: tokensFromChars(completion.promptChars),
    outputTokens: tokensFromChars(completion.outputChars),
    ms: Math.max(0, Math.round(completion.ms) || 0),
    outcome: 'ok',
  };
}

/** Parse a nop-style @selection: `field,other{inner,deep{leaf}}`.
 *  Exported (WI12) so the MCP face reuses the same parser as the canonical /r/ face —
 *  export-only edit, the WI8 wire surface is untouched. */
export function parseSelection(raw: unknown): Record<string, any> | null {
  if (raw == null || raw === '' || raw === '*') return null;
  if (typeof raw !== 'string')
    throw new RpcError(RPC_ERRORS.invalidSelection, '@selection must be a string');
  const parts: string[] = [];
  let depth = 0;
  let buf = '';
  for (const ch of raw) {
    if (ch === '{') depth += 1;
    if (ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      if (buf.trim()) parts.push(buf.trim());
      buf = '';
    } else buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  const tree: Record<string, any> = {};
  for (const part of parts) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\{(.*)\})?$/.exec(part);
    if (!m) throw new RpcError(RPC_ERRORS.invalidSelection, `Invalid @selection part: ${part}`);
    tree[m[1]] = m[2] ? parseSelection(m[2]) : null;
  }
  return tree;
}

/** Project the DTO graph. Unknown fields fail closed instead of being silently dropped.
 *  Exported (WI12) for the MCP face, which applies the identical projection. */
export function applySelection(value: any, tree: Record<string, any> | null): any {
  if (!tree) return value;
  if (Array.isArray(value)) return value.map((v) => applySelection(v, tree));
  if (value == null || typeof value !== 'object') return value;
  const out: Record<string, any> = {};
  for (const [key, child] of Object.entries(tree)) {
    if (!(key in value))
      throw new RpcError(RPC_ERRORS.invalidSelection, `Unknown selection field: ${key}`);
    out[key] = applySelection(value[key], child);
  }
  return out;
}

const rpcDocDirCache = new Map<string, string | null>();

/** Resolve a document target to its authoritative workdir.
 *  The directory name may differ from state.target (e.g. --target overrides the stem), so
 *  the direct path is only a fast path; the walk over state.yaml is the authority. */
async function rpcDocDir(state: any, doc: string, lib: LibraryRecord): Promise<string | null> {
  if (!doc || doc.includes('..') || doc.startsWith('/')) return null;
  const corpus = corpusPathFor(lib, state.root);
  // The library id is part of the key: identical doc targets in two libraries must
  // never share a cached workdir.
  const key = `${lib.id}|${corpus}|${doc}`;
  if (rpcDocDirCache.has(key)) return rpcDocDirCache.get(key) ?? null;
  const direct = path.join(corpus, ...doc.split('/'));
  if (existsSync(path.join(direct, 'state.yaml'))) {
    rpcDocDirCache.set(key, direct);
    return direct;
  }
  for await (const { dir, state: st } of walkDocs(corpus)) {
    if (String(st.target || '') === doc) {
      rpcDocDirCache.set(key, dir);
      return dir;
    }
  }
  rpcDocDirCache.set(key, null);
  return null;
}

async function rpcChapterText(
  state: any,
  doc: string,
  chapterFile: string,
  lib: LibraryRecord,
): Promise<string | null> {
  const docDir = await rpcDocDir(state, doc, lib);
  if (
    !docDir ||
    chapterFile.includes('/') ||
    chapterFile.includes('..') ||
    !chapterFile.endsWith('.md')
  )
    return null;
  const file = path.join(docDir, 'split', 'chapters', chapterFile);
  if (!file.startsWith(path.join(docDir, 'split', 'chapters') + path.sep) || !existsSync(file))
    return null;
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** Hydrate one /search hit with the optional structural attributes from the design doc.
 *  Both the chunk row and the chapter workdir come from the SELECTED library. */
async function rpcHydrateHit(state: any, hit: any, store: Store, libraryId: string): Promise<any> {
  const lib = findLibrary(state.registry, libraryId);
  if (!lib) throw new LibraryError(`unknown library: ${libraryId}`);
  const src = hit.source || {};
  const row = store.chunkByTextHash(src.text_hash ?? '');
  const text = row?.text ?? '';
  const pageNumbers = [...text.matchAll(/<a id="pdf-page-(\d+)"><\/a>/g)].map((m) => Number(m[1]));
  const chapterText = await rpcChapterText(
    state,
    String(hit.doc || ''),
    String(hit.chapter_file || ''),
    lib,
  );
  const neighbors = row
    ? store.chunkNeighbors({
        doc: String(src.doc ?? hit.doc ?? ''),
        chapterFile: row.chapterFile,
        kind: row.kind,
        ord: row.ord,
        excludeId: row.id,
      })
    : [];
  // Every declared field is present (possibly null) so @selection can validate against it.
  return {
    ...hit,
    doc: hit.doc,
    library: libraryId,
    chapterFile: hit.chapter_file,
    kind: hit.kind,
    title: hit.title,
    score: hit.score,
    pages: hit.pages ?? [],
    pageNumbers,
    breadcrumb: hit.breadcrumb ?? [],
    class: hit.class ?? null,
    source: src,
    textSnippet: hit.text_snippet ?? '',
    summarySnippet: hit.summary_snippet ?? '',
    text,
    chapterText,
    summary: String(row?.summary ?? hit.summary_snippet ?? ''),
    keywords: row ? JSON.parse(row.keywords || '[]') : [],
    aiStatus: null,
    truncated: false,
    neighbors,
    images: [],
    graph: null,
    evidence: null,
    debug: hit.debug ?? null,
  };
}

/** Resolve the `library` argument of a store-touching canonical operation.
 *  Absent argument selects the registry default; an unknown id is a 400 parameter error;
 *  a registered library whose index file is missing is 503 index-not-ready. */
function rpcLibrary(state: any, query: any, body: any): LibraryRecord {
  const lib = resolveLibraryArg(state.registry, query.library ?? body.library);
  if (!state.storeFor(lib.id))
    throw new RpcError(RPC_ERRORS.indexNotReady, `index not ready for library: ${lib.id}`);
  return lib;
}

/** Optional diagnostic override of the CURRENT inputs. It never writes the store; it lets a
 *  caller (and the drift-matrix tests) ask "what would the verdict be if input X changed?".
 *  Accepted shapes: `{inputs:{...}}`, `{currentInputs:{...}}`, a JSON string, or flat keys. */
function injectedInputs(body: any, query: any): Partial<CompileInputs> {
  const out: Record<string, string> = {};
  const take = (src: any) => {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return;
    for (const name of INPUT_NAMES) {
      if (src[name] !== undefined && src[name] !== null) out[name] = String(src[name]);
    }
  };
  const raw = body.inputs ?? body.currentInputs ?? query.inputs ?? query.currentInputs;
  if (raw != null && raw !== '') {
    let parsed: any = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        throw new RpcError(
          RPC_ERRORS.invalidParameter,
          `inputs must be valid JSON: ${(e as Error).message}`,
        );
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new RpcError(RPC_ERRORS.invalidParameter, 'inputs must be a mapping');
    take(parsed);
  }
  take(body);
  take(query);
  return out;
}

/** Curated concept map merged with the selected library's published graph (WI15).
 *  Omitting `library` keeps the library-exempt global behavior; a named library is
 *  resolved through the registry so a forged id fails with the nop invalid-parameter
 *  code rather than widening into another library's edges. */
function rpcGraph(state: any, query: any, body: any): LoadedGraph | null {
  const curated = loadConfigGraph(state.config);
  if (!curated) return null;
  const arg = query.library ?? body.library;
  if (arg === undefined || arg === null || arg === '') return curated;
  const lib = resolveLibraryArg(state.registry, String(arg));
  return loadLibraryGraph(curated, lib.id, corpusPathFor(lib, state.root));
}

/** Claim bean shared by `__claims` and the `chain.claim` of `__lineage`. */
function lineageClaimBean(claim: ClaimRecord) {
  return {
    id: claim.id,
    claimKey: claim.claimKey,
    statement: claim.statement,
    evidence: claim.evidence,
    status: claim.status,
    label: claim.label,
    source: claim.source,
    compileKey: claim.compileKey,
  };
}

/**
 * WI13: resolve claim -> evidence URI -> page span strictly inside ONE library corpus.
 * The caller supplies a claimKey or a uri from a prior __claims/__synthesize response;
 * there is no answerId lookup and no standalone answer store. The resolver never guesses
 * a neighboring page or another library. Missing and stale are explicit object rows.
 */
function resolveLineage(
  claims: ClaimRecord[],
  corpusRoot: string,
  claimKey: string,
  uri: string,
): { chains: any[]; missing: any[]; stale: any[] } {
  const chains: any[] = [];
  const missing: any[] = [];
  const stale: any[] = [];
  const selected = claims.filter(
    (c) =>
      (!claimKey || c.claimKey === claimKey) && (!uri || c.evidence.some((e) => e.uri === uri)),
  );
  if (!selected.length) {
    missing.push({ claimKey, uri, reason: 'claim-not-found' });
    return { chains, missing, stale };
  }
  for (const claim of selected) {
    const items = uri ? claim.evidence.filter((e) => e.uri === uri) : claim.evidence;
    for (const item of items) {
      const resolved = resolveEvidenceUri(item.uri, corpusRoot, { textHash: item.textHash });
      const hashDrift =
        resolved.status === 'unresolved' && /textHash mismatch/.test(resolved.reason);
      if (claim.status === 'stale' || hashDrift) {
        stale.push({ claimKey: claim.claimKey, uri: item.uri, status: 'stale' });
        continue;
      }
      if (resolved.status === 'unresolved') {
        missing.push({ claimKey: claim.claimKey, uri: item.uri, reason: resolved.reason });
        continue;
      }
      chains.push({
        claim: lineageClaimBean(claim),
        uri: item.uri,
        page: resolved.page,
        span: { start: resolved.start, end: resolved.end },
        text: resolved.text,
        status: 'resolved',
      });
    }
  }
  return { chains, missing, stale };
}

async function serveRpc(state: any, req: any, res: any, url: URL): Promise<void> {
  const operation = url.pathname.slice('/r/'.length).replace(/\/+$/, '');
  // W3C-compatible trace context. No OTel SDK dependency: the ids are generated here,
  // returned in the optional `debug` DTO, and written to every structured log line so a
  // Java implementation can emit the same traceparent for the same request.
  const traceId = randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  const traceparent = `00-${traceId}-${spanId}-01`;
  const rpcStarted = Date.now();
  // One completion event per /r/ request, emitted exactly once at the dispatch boundary.
  // Library-exempt operations keep the registry default; store-touching ones set it via
  // libFor() before they answer.
  let selectedLibrary = String(state.registry?.defaultLibrary ?? 'default');
  let telemetryEmitted = false;
  const emitCompletion = (outcome: TelemetryOutcome, code?: string): void => {
    if (telemetryEmitted) return;
    telemetryEmitted = true;
    emitTelemetryEvent(state, selectedLibrary, {
      traceId,
      spanId,
      operation,
      stage: 'dispatch',
      event: 'completion',
      outcome,
      detail: code ? { code } : {},
    });
  };
  const ok = (data: unknown): void => {
    rpcOk(res, data);
    emitCompletion('ok');
  };
  const fail = (code: string, msg: string, detail?: unknown): void => {
    rpcError(res, code, msg, detail);
    emitCompletion('error', code);
  };
  // WI8: the pre-dispatch gate cannot see the `library` argument, so the resource
  // check runs here, after body/query parsing and resolveLibraryArg (inside rpcLibrary).
  // Principal keys: userId (identity), userName (YAML `readers`) and deptId (YAML
  // `departments`); the gate records all three for every auth source.
  const policyIdentity = () => ({
    user: state.authedUserName
      ? String(state.authedUserName)
      : state.authedIdentity
        ? String(state.authedIdentity)
        : null,
    departments: Array.isArray(state.authedDepartments) ? state.authedDepartments : [],
  });
  const policyScopes = () => (Array.isArray(state.authedScopes) ? state.authedScopes : []);
  // Token-level project allowlist (registry tokens only; empty = unrestricted).
  const isProjectAllowed = (lib: LibraryRecord): boolean =>
    projectAllowed(
      state.authedIdentity || policyScopes().length || (state.authedProjects ?? []).length
        ? { scopes: policyScopes(), projects: state.authedProjects ?? [] }
        : null,
      lib.id,
    );
  const libraryRowFor = (lib: LibraryRecord) =>
    state.registryDb ? state.registryDb.getLibrarySync(lib.id) : null;
  const memberRowFor = (lib: LibraryRecord) =>
    state.registryDb && state.authedUserId
      ? state.registryDb.getMemberSync(lib.id, state.authedUserId)
      : null;
  /** Membership verdict once a NopKmsLibrary row exists; otherwise the YAML policy. */
  const accessVerdict = (lib: LibraryRecord): AccessVerdict => {
    const libraryRow = libraryRowFor(lib);
    if (!libraryRow)
      return checkVisibility(state.registry, lib.id, operation, policyIdentity(), policyScopes());
    return libraryAccessVerdict({
      libraryId: lib.id,
      userId: state.authedUserId ?? null,
      userName: state.authedUserName ?? null,
      deptIds: Array.isArray(state.authedDepartments) ? state.authedDepartments : [],
      scopes: policyScopes(),
      libraryRow,
      memberRow: memberRowFor(lib),
      yamlEntry: lib,
    });
  };
  const isVisible = (lib: LibraryRecord): boolean =>
    isProjectAllowed(lib) && accessVerdict(lib) === 'allow';
  const enforceVisibility = (lib: LibraryRecord): void => {
    if (!isProjectAllowed(lib))
      throw new RpcError(
        RPC_ERRORS.policyDenied,
        `library '${lib.id}' is not in the token's project allowlist`,
      );
    const libraryRow = libraryRowFor(lib);
    const verdict = accessVerdict(lib);
    if (verdict === 'allow') return;
    if (libraryRow) {
      // NopKms-backed libraries report the nop-auth code (design §Library Access
      // Resolution); require-approval additionally records one stable-key workitem.
      if (verdict === 'deny')
        throw new RpcError(RPC_ERRORS.noPermission, `library '${lib.id}' denied for ${operation}`);
      let workitemKey: string | null = null;
      try {
        workitemKey = recordLibraryApprovalWorkitem(
          lib.id,
          libraryRow.corpusPath,
          operation,
          policyIdentity(),
        );
      } catch (e) {
        stderrLine(
          `policy: approval workitem write failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`,
        );
      }
      throw new RpcError(
        RPC_ERRORS.noPermission,
        `library '${lib.id}' requires approval`,
        workitemKey ? { workitemKey } : undefined,
      );
    }
    if (verdict === 'deny')
      throw new RpcError(RPC_ERRORS.policyDenied, `library '${lib.id}' denied for ${operation}`);
    let workitemKey: string | null = null;
    try {
      workitemKey = recordApprovalWorkitem(
        state.registry,
        lib.id,
        operation,
        policyIdentity(),
        state.root,
      );
    } catch (e) {
      stderrLine(
        `policy: approval workitem write failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`,
      );
    }
    throw new RpcError(
      RPC_ERRORS.policyApprovalRequired,
      `library '${lib.id}' requires approval`,
      workitemKey ? { workitemKey } : undefined,
    );
  };
  const libFor = (q: any, b: any): LibraryRecord => {
    const lib = rpcLibrary(state, q, b);
    enforceVisibility(lib);
    selectedLibrary = lib.id;
    return lib;
  };
  /** Named library for graph operations: enforces the same verdict before loading. */
  const namedLibrary = (q: any, b: any): LibraryRecord | null => {
    const arg = q.library ?? b.library;
    if (arg === undefined || arg === null || arg === '') return null;
    const lib = resolveLibraryArg(state.registry, String(arg));
    enforceVisibility(lib);
    selectedLibrary = lib.id;
    return lib;
  };
  try {
    const body: any = req.method === 'POST' ? await readJsonBody(req) : {};
    const query: any = Object.fromEntries(url.searchParams.entries());
    const rawSelection = body['@selection'] ?? query['@selection'] ?? null;
    delete body['@selection'];
    delete query['@selection'];
    const selection = parseSelection(rawSelection);
    const wantDebug =
      body.debug === true ||
      String(query.debug) === 'true' ||
      !!(selection && 'debug' in selection);
    const project = (data: unknown) => {
      state.log(
        `rpc: ${operation} trace=${traceId} span=${spanId} done in ${Date.now() - rpcStarted}ms`,
      );
      return applySelection(
        wantDebug
          ? {
              ...(data as Record<string, unknown>),
              debug: {
                traceId,
                spanId,
                traceparent,
                operation,
                durationMs: Date.now() - rpcStarted,
              },
            }
          : data,
        selection,
      );
    };
    state.log(`rpc: ${operation} trace=${traceId} span=${spanId} start`);
    // Accounts (nop-auth shape) and NopKms registry operations.
    const registryOps = (): RegistryOps => {
      if (!state.registryDb)
        throw new RpcError(
          KMS_ERRORS.registryNotConfigured,
          'registry database is not configured (server.registry-db)',
          { param: 'server.registry-db' },
        );
      return new RegistryOps(state.registryDb, state.config, { registry: state.registry });
    };
    const caller = (): CallerContext => ({
      userId: state.authedUserId ?? null,
      sessionId: state.authedSessionId ?? null,
      scopes: policyScopes(),
    });
    const arg = (name: string): any => body[name] ?? query[name];
    const jsonArg = (name: string): any => {
      const raw = arg(name);
      if (raw === undefined || raw === null || raw === '') return undefined;
      if (typeof raw !== 'string') return raw;
      try {
        return JSON.parse(raw);
      } catch {
        throw new RpcError(RPC_ERRORS.invalidParameter, `${name} must be valid JSON`, {
          param: name,
        });
      }
    };
    if (
      operation.startsWith('LoginApi__') ||
      operation.startsWith('NopAuthUser__') ||
      operation.startsWith('NopAuthUserRole__') ||
      operation.startsWith('NopKmsLibrary__') ||
      operation.startsWith('NopKmsLibraryMember__') ||
      operation.startsWith('NopKmsApiToken__')
    ) {
      const ops = registryOps();
      if (operation === 'LoginApi__login') {
        ok(
          project(
            await ops.login(
              { ...query, ...body },
              { loginAddr: req.socket?.remoteAddress ?? null },
            ),
          ),
        );
        return;
      }
      if (operation === 'LoginApi__logout') {
        ok(project(await ops.logout(arg('accessToken'))));
        return;
      }
      if (operation === 'LoginApi__refreshToken') {
        ok(project(await ops.refreshToken(arg('refreshToken'))));
        return;
      }
      if (operation === 'LoginApi__getLoginUserInfo') {
        ok(project(await ops.getLoginUserInfo(arg('accessToken'))));
        return;
      }
      if (operation === 'NopAuthUser__findPage') {
        const pageQuery = jsonArg('query') ?? {
          limit: arg('limit'),
          offset: arg('offset'),
          filter: jsonArg('filter'),
          orderBy: arg('orderBy'),
        };
        ok(project(await ops.findPage(pageQuery, caller())));
        return;
      }
      if (operation === 'NopAuthUser__get') {
        ok(project(await ops.get(arg('id'), caller())));
        return;
      }
      if (operation === 'NopAuthUser__save') {
        ok(project(await ops.save(jsonArg('data'), caller())));
        return;
      }
      if (operation === 'NopAuthUser__update') {
        ok(project(await ops.update(arg('id'), jsonArg('data'), caller())));
        return;
      }
      if (operation === 'NopAuthUser__delete') {
        ok(project(await ops.delete(arg('id'), caller())));
        return;
      }
      if (operation === 'NopAuthUser__changeSelfPassword') {
        ok(project(await ops.changeSelfPassword(arg('oldPassword'), arg('newPassword'), caller())));
        return;
      }
      if (operation === 'NopAuthUser__resetUserPassword') {
        ok(project(await ops.resetUserPassword(arg('userId'), arg('password'), caller())));
        return;
      }
      if (operation === 'NopAuthUserRole__save') {
        ok(project(await ops.saveUserRole(arg('userId'), arg('roleId'), caller())));
        return;
      }
      if (operation === 'NopAuthUserRole__delete') {
        ok(project(await ops.deleteUserRole(arg('userId'), arg('roleId'), caller())));
        return;
      }
      // ---- NopKms registry operations (design §NopKms Library Entities) ----
      if (operation === 'NopKmsLibrary__findPage') {
        const pageQuery = jsonArg('query') ?? {
          limit: arg('limit'),
          offset: arg('offset'),
          filter: jsonArg('filter'),
          orderBy: arg('orderBy'),
        };
        ok(project(await ops.findKmsLibraryPage(pageQuery, caller())));
        return;
      }
      if (operation === 'NopKmsLibrary__get') {
        ok(project(await ops.getKmsLibrary(arg('id'), caller())));
        return;
      }
      if (operation === 'NopKmsLibrary__save') {
        ok(project(await ops.saveKmsLibrary(jsonArg('data'), caller())));
        return;
      }
      if (operation === 'NopKmsLibrary__update') {
        ok(project(await ops.updateKmsLibrary(arg('id'), jsonArg('data'), caller())));
        return;
      }
      if (operation === 'NopKmsLibrary__delete') {
        ok(project(await ops.deleteKmsLibrary(arg('id'), caller())));
        return;
      }
      if (operation === 'NopKmsLibrary__importFromYaml') {
        ok(project(await ops.importLibraries(caller())));
        return;
      }
      if (operation === 'NopKmsLibraryMember__save') {
        ok(
          project(
            await ops.saveKmsLibraryMember(
              arg('libraryId'),
              arg('userId'),
              arg('accessLevel'),
              caller(),
            ),
          ),
        );
        return;
      }
      if (operation === 'NopKmsLibraryMember__delete') {
        ok(project(await ops.deleteKmsLibraryMember(arg('libraryId'), arg('userId'), caller())));
        return;
      }
      if (operation === 'NopKmsApiToken__findPage') {
        const pageQuery = jsonArg('query') ?? {
          limit: arg('limit'),
          offset: arg('offset'),
          filter: jsonArg('filter'),
          orderBy: arg('orderBy'),
        };
        ok(project(await ops.findKmsApiTokenPage(pageQuery, caller())));
        return;
      }
      if (operation === 'NopKmsApiToken__mint') {
        ok(
          project(
            await ops.mintKmsApiToken(
              arg('label'),
              arg('userId'),
              jsonArg('roleIds'),
              arg('expireAt'),
              caller(),
            ),
          ),
        );
        return;
      }
      if (operation === 'NopKmsApiToken__revoke') {
        ok(project(await ops.revokeKmsApiToken(arg('tokenId'), caller())));
        return;
      }
      throw new RpcError(RPC_ERRORS.invalidParameter, `unknown operation: ${operation}`);
    }
    if (operation === 'KnowledgeQueryApi__libraries') {
      const reg = state.registry;
      // Effective access: a NopKmsLibrary row owns the default verdict; the YAML
      // readers/departments keep applying until the migration retires them.
      const effectiveAccess = (lib: LibraryRecord) => {
        const row = libraryRowFor(lib);
        if (!row) return lib.access;
        return {
          default: row.accessDefault,
          ...(Array.isArray(lib.access.readers) ? { readers: lib.access.readers } : {}),
          ...(Array.isArray(lib.access.departments) ? { departments: lib.access.departments } : {}),
        };
      };
      const data = {
        default: reg.defaultLibrary,
        libraries: visibleLibraries(reg)
          .filter(isVisible)
          .map((lib: LibraryRecord) => ({
            id: lib.id,
            name: lib.name,
            description: lib.description ?? null,
            profile: lib.profile,
            access: effectiveAccess(lib),
            indexReady: !!state.storeFor(lib.id),
          })),
      };
      ok(project(data));
      return;
    }
    if (operation === 'KnowledgeQueryApi__route') {
      // Library-exempt by contract: `library` is never read, accepted or required here.
      // Multi-subdomain refusal comes only from the question text via the router verdict.
      const question = String(body.q ?? body.question ?? query.q ?? query.question ?? '').trim();
      if (!question) throw new RpcError(RPC_ERRORS.invalidParameter, 'q is required');
      const candidates = visibleLibraries(state.registry).filter(isVisible);
      const decision = decide(question, candidates, state.routeDecider ?? null);
      const unsupported = decision.scope === 'unsupported';
      const dto = {
        library: decision.library,
        scope: decision.scope,
        reason: decision.reason,
        method: decision.method,
        latencyMs: decision.latencyMs,
        indexCallsSaved: decision.indexCallsSaved,
      };
      // Compute the projection before marking telemetry emitted: a bad @selection still
      // gets the ordinary dispatch failure event.
      const projected = unsupported ? null : project(dto);
      const eventLibrary =
        decision.library && candidates.some((lib) => lib.id === decision.library)
          ? decision.library
          : String(state.registry?.defaultLibrary ?? 'default');
      // Exactly ONE event for this operation, at stage `route` (WI5 writer). The generic
      // dispatch completion is suppressed below; no query/document text is recorded.
      emitTelemetryEvent(state, eventLibrary, {
        traceId,
        spanId,
        operation,
        stage: 'route',
        event: 'decision',
        outcome: unsupported ? 'error' : 'ok',
        detail: {
          scope: decision.scope,
          latencyMs: decision.latencyMs,
          indexCallsSaved: decision.indexCallsSaved,
          ...(unsupported ? { code: RPC_ERRORS.routeMultiLibrary } : {}),
        },
      });
      telemetryEmitted = true;
      if (unsupported) {
        fail(RPC_ERRORS.routeMultiLibrary, 'question spans more than one subdomain');
        return;
      }
      ok(projected);
      return;
    }
    if (operation === 'KnowledgeQueryApi__search') {
      const lib = libFor(query, body);
      const store = requireStore(state, lib.id);
      const opts = parseSearchRequest(query, body, state.config);
      const result = await search(store, state.embedder, state.config, opts, {
        vectors: state.vectors || undefined,
        log: state.log,
        llm: state.deepsearch?.llm || null,
      });
      const r: any = result;
      const data = {
        results: await Promise.all(
          (r.results || []).map((h: any) => rpcHydrateHit(state, h, store, lib.id)),
        ),
        total: r.total,
        returned: r.returned ?? (r.results || []).length,
        degraded: r.degraded,
        rerankMode: r.rerankMode ?? null,
        timings: r.timings ?? null,
        guidance: r.guidance ?? null,
        understanding: r.understanding ?? null,
        bilingual: r.bilingual ?? null,
        conceptMap: r.conceptMap ?? null,
        deep: r.deep ?? null,
      };
      ok(project(data));
      return;
    }
    if (operation === 'KnowledgeQueryApi__readChapter') {
      const lib = libFor(query, body);
      const doc = String(query.doc ?? body.doc ?? '');
      const file = String(query.file ?? body.file ?? '');
      if (!doc || !file)
        throw new RpcError(RPC_ERRORS.invalidParameter, 'doc and file are required');
      const text = await rpcChapterText(state, doc, file, lib);
      if (text == null) throw new RpcError(RPC_ERRORS.notFound, `chapter not found: ${file}`);
      ok(project({ doc, chapterFile: file, title: null, summary: null, pages: null, text }));
      return;
    }
    if (operation === 'KnowledgeQueryApi__stats') {
      const lib = libFor(query, body);
      const store = requireStore(state, lib.id);
      const chunks = store.chunkCount();
      const docs = store.docCount();
      ok(project({ chunks, docs, indexReady: true, health: { ok: true } }));
      return;
    }
    if (operation === 'KnowledgeQueryApi__compileStatus') {
      const lib = libFor(query, body);
      const store = requireStore(state, lib.id);
      const corpus = corpusPathFor(lib, state.root);
      const current = { ...(await computeCompileInputs(state.config, corpus, PACKAGE_ROOT)) };
      Object.assign(current, injectedInputs(body, query));
      const status = compileStatus(store, current, corpus);
      const include = String(body.include ?? query.include ?? '');
      const wantsChapterDiff =
        include
          .split(',')
          .map((s) => s.trim())
          .includes('chapterDiff') || !!(selection && 'chapterDiff' in selection);
      const data: any = {
        library: lib.id,
        ...status,
        ...(wantsChapterDiff ? { chapterDiff: await chapterHashDiff(store, corpus) } : {}),
      };
      ok(project(data));
      return;
    }
    if (operation === 'KnowledgeQueryApi__claims') {
      // Library-scoped like every other data operation: claims.yaml lives at the library
      // corpus root, never at the repo root or another library's workdir. A missing file
      // is an empty list, not an error (same rule as telemetry ledgers).
      const lib = resolveLibraryArg(state.registry, query.library ?? body.library);
      enforceVisibility(lib);
      selectedLibrary = lib.id;
      const claims = loadClaims(corpusPathFor(lib, state.root));
      ok(
        project({
          library: lib.id,
          claims: claims.map((c) => ({
            id: c.id,
            claimKey: c.claimKey,
            statement: c.statement,
            evidence: c.evidence,
            status: c.status,
            label: c.label,
            source: c.source,
            compileKey: c.compileKey,
          })),
          total: claims.length,
        }),
      );
      return;
    }
    if (operation === 'KnowledgeQueryApi__lineage') {
      // Library-scoped like __claims: spans come from that library's analyzed corpus
      // root, so an index is not required. A required claimKey OR uri selects the chain;
      // answerId is deliberately absent (no standalone answer store in v1).
      const lib = resolveLibraryArg(state.registry, query.library ?? body.library);
      enforceVisibility(lib);
      selectedLibrary = lib.id;
      const claimKey = String(body.claimKey ?? query.claimKey ?? '').trim();
      const uri = String(body.uri ?? query.uri ?? '').trim();
      if (!claimKey && !uri)
        throw new RpcError(RPC_ERRORS.invalidParameter, 'claimKey or uri is required');
      const corpus = corpusPathFor(lib, state.root);
      const resolved = resolveLineage(loadClaims(corpus), corpus, claimKey, uri);
      ok(project({ library: lib.id, ...resolved }));
      return;
    }
    if (
      operation === 'KnowledgeWikiApi__pages' ||
      operation === 'KnowledgeWikiApi__page' ||
      operation === 'KnowledgeWikiApi__wikiStatus'
    ) {
      // Wiki artifacts are corpus files, not index rows. Like __claims they need no
      // ready index, but they are library-scoped and visibility-enforced like every
      // other data operation: a forged library id cannot widen the corpus root.
      const lib = resolveLibraryArg(state.registry, query.library ?? body.library);
      enforceVisibility(lib);
      selectedLibrary = lib.id;
      const corpus = corpusPathFor(lib, state.root);
      if (operation === 'KnowledgeWikiApi__pages') {
        const target = String(body.target ?? query.target ?? '') || undefined;
        const pages = loadWikiPages(corpus, { target });
        ok(project({ library: lib.id, pages, total: pages.length }));
        return;
      }
      if (operation === 'KnowledgeWikiApi__wikiStatus') {
        ok(project({ library: lib.id, ...wikiStatus(corpus, state.storeFor(lib.id)) }));
        return;
      }
      const key = String(body.key ?? query.key ?? '');
      const pagePath = String(body.page ?? query.page ?? '');
      const target = String(body.target ?? query.target ?? '');
      if (!key && (!pagePath || !target))
        throw new RpcError(RPC_ERRORS.invalidParameter, 'key or target+page is required');
      const found = key ? lookupWikiKey(corpus, key) : lookupWikiPage(corpus, target, pagePath);
      if (found.status !== 'ok') {
        const where = `${found.target}/${found.page}`;
        throw new RpcError(
          RPC_ERRORS.notFound,
          found.status === 'unpublished'
            ? `wiki page is not published: ${where} (${found.reason})`
            : `wiki page not found: ${where}`,
          { reason: found.reason, status: found.status },
        );
      }
      ok(project({ library: lib.id, page: found.page }));
      return;
    }
    if (
      operation === 'KnowledgeQueryApi__traceability' ||
      operation === 'KnowledgeQueryApi__traceabilityGaps' ||
      operation === 'KnowledgeQueryApi__symbolTrace'
    ) {
      // WI8 coverage questions over the knowledge-object store. These read the ko store,
      // NOT the FTS index, so like __claims they need no ready index; an absent store is
      // the honest-empty case, never a 503. Flat args only; @selection projects the
      // envelope like every other operation.
      if (operation === 'KnowledgeQueryApi__traceability') {
        // T1: exactly one of requirementId / requirementKey (validation inside the
        // shared query core); the frozen by-id lookup stays the requirementId path.
        const requirementId = body.requirementId ?? query.requirementId;
        const requirementKey = body.requirementKey ?? query.requirementKey;
        const hasId = requirementId !== undefined && String(requirementId).trim() !== '';
        const hasKey = requirementKey !== undefined && String(requirementKey).trim() !== '';
        if (!hasId && !hasKey)
          throw new RpcError(
            RPC_ERRORS.invalidParameter,
            'requirementId or requirementKey is required',
            { field: 'requirementId/requirementKey' },
          );
        try {
          ok(
            project(
              await traceabilityRequirementQueryData(state, {
                ...(hasId ? { requirementId: String(requirementId) } : {}),
                ...(hasKey ? { requirementKey: String(requirementKey) } : {}),
              }),
            ),
          );
        } catch (e) {
          if (e instanceof TraceabilityRequirementNotFound)
            throw new RpcError(
              RPC_ERRORS.notFound,
              `requirement not found: ${e.message}`,
            );
          throw e;
        }
        return;
      }
      if (operation === 'KnowledgeQueryApi__traceabilityGaps') {
        const kind = validateGapKind(body.kind ?? query.kind);
        ok(project(await traceabilityGapsData(state, kind)));
        return;
      }
      const ref = String(body.ref ?? query.ref ?? '').trim();
      if (!ref)
        throw new RpcError(RPC_ERRORS.invalidParameter, 'ref is required', { field: 'ref' });
      ok(project(await symbolTraceData(state, ref)));
      return;
    }
    if (operation === 'KnowledgeQueryApi__impactAnalysis') {
      // T4: canonical request { refs: string[], depth?: integer }. The array is passed
      // through verbatim — no comma splitting. On the GET face the repeated
      // `refs=<percent-encoded ref>` query parameters carry the array (design §5.5
      // wire protocol), which Object.fromEntries would collapse; getAll reads them all.
      const refs = body.refs ?? url.searchParams.getAll('refs');
      const depth = body.depth ?? query.depth;
      ok(project(await impactAnalysisData(state, { refs, depth })));
      return;
    }
    if (operation === 'KnowledgeQueryApi__modelChecks') {
      // M-K6: check-result retrieval over the knowledge-object store — by tool, by
      // result status (§8 four-state or MC severity, verbatim), and/or by anchored
      // model. Reads the ko store, not the FTS index, so like __traceability it needs
      // no ready index; an absent store / un-ingested tool / unknown status is the
      // honest empty envelope. Flat args only; @selection projects normally.
      ok(project(modelChecksData(state, parseModelCheckArgs(query, body))));
      return;
    }
    if (operation === 'KnowledgeQueryApi__derivedKnowledge') {
      // M3-WI9: read-only retrieval over `derived-knowledge` objects, filtered by
      // epistemic class, channel, kind, subject and/or scope. Same store-backed
      // contract as __modelChecks: no ready index needed, an absent store is the
      // honest empty envelope, and unknown filter values are the honest empty set.
      // Judgment entries are returned with actor/rationale and are never rewritten.
      ok(project(derivedKnowledgeData(state, parseDerivedKnowledgeArgs(query, body))));
      return;
    }
    if (operation === 'KnowledgeQueryApi__graphNeighbors') {
      namedLibrary(query, body);
      const g = rpcGraph(state, query, body);
      const id = String(query.id ?? body.id ?? '');
      if (!g) throw new RpcError(RPC_ERRORS.notFound, 'concept map not available');
      const found = graphNeighbors(g, id, {
        depth: Number(query.depth ?? 1),
        limit: Number(query.limit ?? 20),
        kinds: query.kinds ? String(query.kinds).split(',') : undefined,
      } as any);
      ok(project(found ?? { nodes: [], edges: [], truncated: false }));
      return;
    }
    if (operation === 'KnowledgeQueryApi__graphPath') {
      namedLibrary(query, body);
      const g = rpcGraph(state, query, body);
      if (!g) throw new RpcError(RPC_ERRORS.notFound, 'concept map not available');
      ok(
        project(
          graphPath(
            g,
            String(query.from ?? body.from ?? ''),
            String(query.to ?? body.to ?? ''),
            Number(query.maxHops ?? 4),
            Number(query.limit ?? 5),
          ),
        ),
      );
      return;
    }
    if (operation === 'KnowledgeQueryApi__domain') {
      const kind = String(query.kind ?? body.kind ?? 'glossary');
      const domain = state.config.domain ?? {};
      let data: any = null;
      if (kind === 'glossary' && domain.glossary?.enabled) {
        data = {
          terms: loadGlossary(resolveGlossaryPath(String(domain.glossary.path || '')))?.terms ?? [],
        };
      } else if (kind === 'terms' && domain.bilingual?.enabled) {
        data = {
          terms:
            loadBilingual(resolveGlossaryPath(String(domain.bilingual.path || '')))?.pairs ?? [],
        };
      } else if (kind === 'concepts' && domain.conceptMap?.enabled) {
        const cm = loadConceptMap(resolveGlossaryPath(String(domain.conceptMap.path || '')));
        data = { concepts: cm ? [...cm.neighbors.keys()] : [] };
      }
      if (!data) throw new RpcError(RPC_ERRORS.notFound, `domain artifact unavailable: ${kind}`);
      ok(project(data));
      return;
    }
    if (operation === 'KnowledgeQueryApi__synthesize') {
      const lib = libFor(query, body);
      const store = requireStore(state, lib.id);
      const question = String(query.q ?? body.q ?? '');
      if (!question) throw new RpcError(RPC_ERRORS.invalidParameter, 'q is required');
      const mode = String(body.mode ?? query.mode ?? 'compact');
      if (!['compact', 'refine', 'tree'].includes(mode))
        throw new RpcError(RPC_ERRORS.invalidParameter, `unknown synthesis mode: ${mode}`);
      const llm = state.deepsearch?.llm;
      if (!llm) throw new RpcError(RPC_ERRORS.llmUnavailable, 'analysis LLM unavailable');
      const limit = Math.min(100, Math.max(1, Number(body.limit ?? query.limit ?? 5)));
      const sourceMode = String(body.source ?? query.source ?? 'text');
      if (!['text', 'chapterText'].includes(sourceMode))
        throw new RpcError(RPC_ERRORS.invalidParameter, `unknown source: ${sourceMode}`);
      const opts = parseSearchRequest(query, body, state.config);
      opts.limit = limit;
      const result: any = await search(store, state.embedder, state.config, opts, {
        vectors: state.vectors || undefined,
        log: state.log,
        llm: llm,
      });
      const hits = await Promise.all(
        (result.results || []).map((h: any) => rpcHydrateHit(state, h, store, lib.id)),
      );
      const evidence = hits
        .map((h: any, i: number) => ({
          n: i + 1,
          doc: String(h.doc || ''),
          chapter: String(h.chapterFile || ''),
          pages: Array.isArray(h.pageNumbers) ? h.pageNumbers : [],
          title: String(h.title || ''),
          fullText: String(h[sourceMode] || h.text || ''),
        }))
        .filter((e: any) => e.fullText.trim());
      const maxInputChars = Number(state.config.deepsearch?.budget?.['max-input-chars'] || 120000);
      const maxTokens = Math.min(
        2048,
        Number(state.config.deepsearch?.budget?.['max-output-chars'] || 2048),
      );
      const startedAt = Date.now();
      let answer = '';
      let calls = 0;
      const controller = new AbortController();
      res.on('close', () => {
        controller.abort();
      });
      // Every actual LLM call gets one cost row, derived from LlmCompletion char counts.
      const countedComplete = async (messages: any[], opts: any) => {
        const out = await llm.complete(messages, opts);
        emitTelemetryCost(state, llmCost(traceId, lib.id, 'synthesize', llm.model, out));
        return out;
      };
      const complete = async (messages: any[]) => {
        calls += 1;
        const out = await countedComplete(messages, {
          maxTokens,
          temperature: 0.2,
          signal: controller.signal,
        });
        const text = String(out.text || '').trim();
        // synthesizeMessages asks for a JSON {answer,citations} envelope; surface the
        // answer text as a plain string so Java clients get the same DTO without a
        // model-specific unwrapping step.
        const extract = (raw: string): string | null => {
          const json = /\{[\s\S]*\}/.exec(raw);
          if (json) {
            try {
              const parsed = JSON.parse(json[0]);
              if (typeof parsed.answer === 'string' && parsed.answer.trim())
                return parsed.answer.trim();
            } catch {
              /* fall through to markers */
            }
          }
          const marker = /(?:^|\n)(?:final answer|answer)\s*:\s*([\s\S]+)$/i.exec(raw);
          if (marker && marker[1].trim()) return marker[1].trim();
          return null;
        };
        const parsed = extract(text);
        if (parsed) return parsed;
        // One corrective retry: some local models leak reasoning/chatter instead of the
        // requested JSON. A strict follow-up recovers the answer without a new component.
        calls += 1;
        const strict = messages.map((m: any) =>
          m.role === 'system'
            ? {
                role: 'system',
                content:
                  'Answer in at most two sentences using only the evidence. Output the answer text only — no analysis, no JSON, no preamble.',
              }
            : m,
        );
        const retry = await countedComplete(strict, {
          maxTokens: Math.min(512, maxTokens),
          temperature: 0,
          signal: controller.signal,
        });
        const recovered = extract(String(retry.text || '').trim());
        return recovered || String(retry.text || '').trim();
      };
      if (mode === 'compact') {
        if (evidence.length) {
          const { messages } = synthesizeMessages({ question, evidence }, { maxInputChars });
          answer = await complete(messages);
        }
      } else if (mode === 'refine') {
        for (const e of evidence.slice(0, 6)) {
          const block = `[${e.n}] doc=${e.doc} chapter=${e.chapter} pages=${e.pages.join(',')}\n${e.fullText.slice(0, 6000)}`;
          const messages = answer
            ? [
                {
                  role: 'system',
                  content:
                    'Refine the answer using the new evidence. Keep only supported claims. Cite as [n]. Return the full refined answer.',
                },
                {
                  role: 'user',
                  content: `Question: ${question}\n\nCurrent answer:\n${answer}\n\nNew evidence:\n${block}`,
                },
              ]
            : [
                {
                  role: 'system',
                  content:
                    'Answer the question using ONLY the evidence. Cite claims as [n]. If absent say NOT IN CONTEXT.',
                },
                { role: 'user', content: `Question: ${question}\n\nEvidence:\n${block}` },
              ];
          answer = await complete(messages);
        }
      } else {
        // tree: summarize each evidence item, then synthesize from the summaries
        const summaries = [];
        for (const e of evidence.slice(0, 8)) {
          const text = await complete([
            {
              role: 'system',
              content:
                'Summarize the evidence for the question in <=300 chars. Keep numbers and identifiers verbatim.',
            },
            {
              role: 'user',
              content: `Question: ${question}\nEvidence [${e.n}] ${e.doc}/${e.chapter}:\n${e.fullText.slice(0, 6000)}`,
            },
          ]);
          summaries.push({ ...e, fullText: text });
        }
        if (summaries.length) {
          const { messages } = synthesizeMessages(
            { question, evidence: summaries },
            { maxInputChars },
          );
          answer = await complete(messages);
        }
      }
      // citation validation: a cited [n] must exist in the evidence actually used
      const used = new Set((answer.match(/\[(\d+)\]/g) || []).map((m) => Number(m.slice(1, -1))));
      const valid = new Set(evidence.map((e) => e.n));
      const unsupported = [...used].filter((n) => !valid.has(n)).map((n) => `[${n}]`);
      if (calls === 0) {
        // No evidence / no LLM needed: still emit an explicit zero-cost row.
        emitTelemetryCost(state, {
          traceId,
          library: lib.id,
          stage: 'synthesize',
          model: 'deterministic',
          inputTokens: 0,
          outputTokens: 0,
          ms: Date.now() - startedAt,
          outcome: 'ok',
        });
      }
      ok(
        project({
          question,
          answer,
          mode,
          model: llm.model,
          calls,
          citations: evidence
            .filter((e) => used.has(e.n))
            .map((e) => ({
              n: e.n,
              doc: e.doc,
              chapterFile: e.chapter,
              pages: e.pages,
            })),
          unsupported,
          evidence: evidence.map((e) => ({
            n: e.n,
            doc: e.doc,
            chapterFile: e.chapter,
            pages: e.pages,
            text: e.fullText,
          })),
          degraded: {
            noEvidence: evidence.length === 0,
            uncited: used.size === 0,
            unsupported: unsupported.length > 0,
          },
          timings: { totalMs: Date.now() - startedAt },
        }),
      );
      return;
    }
    if (operation === 'KnowledgeQueryApi__evaluate') {
      const lib = libFor(query, body);
      const store = requireStore(state, lib.id);
      const casesIn = Array.isArray(body.cases) ? body.cases : null;
      if (!casesIn || !casesIn.length)
        throw new RpcError(RPC_ERRORS.invalidParameter, 'cases must be a non-empty array');
      const limit = Math.min(50, Math.max(1, Number(body.limit ?? 10)));
      const k = Math.min(limit, Math.max(1, Number(body.k ?? limit)));
      const casesOut = [];
      for (const c of casesIn) {
        const q = String(c.q || '');
        if (!q) continue;
        const raw: any = await search(
          store,
          state.embedder,
          state.config,
          parseSearchRequest({ q, limit: String(limit) }, {}, state.config),
          {
            vectors: state.vectors || undefined,
            log: state.log,
            llm: state.deepsearch?.llm || null,
          },
        );
        const hits = await Promise.all(
          (raw.results || []).map((h: any) => rpcHydrateHit(state, h, store, lib.id)),
        );
        const goldPages: number[] = Array.isArray(c.gold) ? c.gold.map(Number) : [];
        const anchors: string[] = Array.isArray(c.anchors) ? c.anchors.map(String) : [];
        const ranked: RankedItem[] = hits.map((h: any, i: number) => ({
          id: String(h.source?.text_hash || i),
          score: h.score,
        }));
        const relevant = (item: RankedItem) => {
          const hit = hits.find((h: any) => String(h.source?.text_hash) === item.id);
          if (!hit) return false;
          if (goldPages.length) {
            const pages: number[] =
              Array.isArray(hit.pageNumbers) && hit.pageNumbers.length
                ? hit.pageNumbers
                : Array.isArray(hit.pages)
                  ? hit.pages
                  : [];
            return goldPages.some(
              (p) => pages.includes(p) || (pages.length === 2 && p >= pages[0] && p <= pages[1]),
            );
          }
          if (anchors.length) {
            const blob = String(hit.text || '').replace(/\s+/g, ' ');
            return anchors.some((a) => blob.includes(a.replace(/\s+/g, ' ')));
          }
          return false;
        };
        // Several chunks may carry the same gold page; count distinct relevant hits so
        // recall/AP stay in [0,1] instead of exceeding 1 on duplicate matches.
        const relevantCount = ranked.filter((r) => relevant(r)).length;
        const totalRelevant = Math.max(goldPages.length || anchors.length || 1, relevantCount);
        const metrics = evaluateRanking(ranked, relevant, totalRelevant, k);
        casesOut.push({
          q,
          metrics,
          answer_anchor_coverage: answerAnchorCoverage(
            hits.slice(0, k).map((h: any) => String(h.text || '')),
            anchors,
          ),
          hits: hits.slice(0, k).map((h: any) => ({
            id: String(h.source?.text_hash || ''),
            chapterFile: h.chapterFile,
            pageNumbers: h.pageNumbers,
            score: h.score,
          })),
        });
      }
      const keys = ['hit_rate', 'mrr', 'precision', 'recall', 'ap', 'ndcg'];
      const aggregate: Record<string, number> = {};
      for (const key of keys)
        aggregate[key] = casesOut.reduce((s, c) => s + c.metrics[key], 0) / casesOut.length;
      aggregate.answer_anchor_coverage =
        casesOut.reduce((s, c) => s + c.answer_anchor_coverage, 0) / casesOut.length;
      ok(project({ cases: casesOut, aggregate, k }));
      return;
    }
    if (operation === 'KnowledgeQueryApi__deepsearch') {
      const lib = libFor(query, body);
      const store = requireStore(state, lib.id);
      const parsed = parseDeepsearchRequest(body);
      const baseLlm = state.deepsearch?.llm ?? null;
      let llmCalls = 0;
      const countedLlm: LlmClient | null = baseLlm
        ? {
            model: baseLlm.model,
            timeoutMs: baseLlm.timeoutMs,
            complete: async (messages, opts) => {
              const out = await baseLlm.complete(messages, opts);
              llmCalls += 1;
              emitTelemetryCost(state, llmCost(traceId, lib.id, 'deepsearch', baseLlm.model, out));
              return out;
            },
          }
        : null;
      const result = await runDeepsearch(
        state,
        parsed,
        new AbortController().signal,
        true,
        store,
        countedLlm,
      );
      if (llmCalls === 0) {
        // Deterministic completion must be visible as an explicit zero-cost row.
        emitTelemetryCost(state, {
          traceId,
          library: lib.id,
          stage: 'deepsearch',
          model: 'deterministic',
          inputTokens: 0,
          outputTokens: 0,
          ms: 0,
          outcome: 'ok',
        });
      }
      ok(project(result));
      return;
    }
    if (operation === 'KnowledgeQueryApi__events' || operation === 'KnowledgeQueryApi__cost') {
      const lib = resolveLibraryArg(state.registry, query.library ?? body.library);
      enforceVisibility(lib);
      selectedLibrary = lib.id;
      const kind = operation.endsWith('__events') ? 'events' : 'cost';
      const limit = Math.min(1000, Math.max(1, Number(body.limit ?? query.limit ?? 100) || 100));
      const sinceRaw = body.since ?? query.since;
      const outcomeRaw = body.outcome ?? query.outcome;
      let outcome: TelemetryOutcome | undefined;
      if (outcomeRaw !== undefined && outcomeRaw !== '') {
        if (outcomeRaw !== 'ok' && outcomeRaw !== 'error')
          throw new RpcError(RPC_ERRORS.invalidParameter, 'outcome must be ok|error');
        outcome = outcomeRaw as TelemetryOutcome;
      }
      const ledger = readTelemetrySafely(state, lib.id, kind, {
        limit,
        since: sinceRaw === undefined ? undefined : String(sinceRaw),
        outcome,
      });
      ok(project({ library: lib.id, records: ledger.records, total: ledger.total }));
      return;
    }
    if (operation === 'KnowledgeQueryApi__reindex') {
      throw new RpcError(RPC_ERRORS.notFound, 'use POST /admin/reindex for index mutation');
    }
    throw new RpcError(RPC_ERRORS.invalidParameter, `unknown operation: ${operation}`);
  } catch (e) {
    if (e instanceof RpcError) {
      fail(e.code, e.message, e.detail);
      return;
    }
    if (e instanceof RegistryError) {
      fail(e.code, e.message, e.detail);
      return;
    }
    if (e instanceof LibraryError) {
      fail(e.code, e.message, { param: e.param });
      return;
    }
    if (e instanceof FilterError) {
      fail(RPC_ERRORS.invalidParameter, e.message);
      return;
    }
    state.log(
      `rpc: 500 on ${operation} trace=${traceId} span=${spanId}: ${(e as Error).stack || String(e)}`,
    );
    fail(RPC_ERRORS.internal, 'internal error');
  } finally {
    // Covers a throw before any ok/fail (e.g. an invalid JSON body). ok()/fail() set the
    // flag first, so a normal completion is never double-counted.
    emitCompletion('error', RPC_ERRORS.internal);
  }
}

function flatFilterFromQuery(params: any): any {
  const conds = [];
  for (const field of ['class', 'org', 'system', 'kind', 'doc', 'chapter']) {
    if (params[field]) conds.push({ field, operator: '=', value: params[field] });
  }
  if (!conds.length) return null;
  if (conds.length === 1) return conds[0];
  return { operator: 'AND', conditions: conds };
}

// Request-level override whitelist (design §9.4, frozen 2026-10-15): every entry is
// per-request only; a request without them produces a byte-compatible default response.
function buildOverrides(query: any, body: any, config: any): Record<string, any> | undefined {
  const overrides: Record<string, any> = {};
  const intParam = (raw: any, name: string, bodyValue: any) => {
    const v = bodyValue ?? raw;
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new FilterError(`${name} must be a positive integer`);
    return n;
  };
  const rrfK = intParam(query['rrf-k'], 'rrf-k', body['rrf-k']);
  if (rrfK !== undefined) overrides['rrf-k'] = rrfK;
  const factor = intParam(query['candidate-factor'], 'candidate-factor', body['candidate-factor']);
  if (factor !== undefined) overrides['candidate-factor'] = factor;

  const lambdaRaw = body['mmr-lambda'] ?? query['mmr-lambda'];
  if (lambdaRaw !== undefined) {
    const n = Number(lambdaRaw);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new FilterError('mmr-lambda must be in [0,1]');
    overrides['mmr-lambda'] = n;
  }

  const weightsRaw = body.weights ?? query.weights;
  if (weightsRaw !== undefined) {
    let w = weightsRaw;
    if (typeof w === 'string') {
      try {
        w = JSON.parse(w);
      } catch {
        throw new FilterError('weights must be valid JSON');
      }
    }
    if (typeof w !== 'object' || w === null || Array.isArray(w))
      throw new FilterError('weights must be an object');
    for (const [side, v] of Object.entries(w)) {
      if (!['text', 'vector'].includes(side))
        throw new FilterError(`weights.${side} is not a channel`);
      if (typeof v !== 'number' || !(v >= 0))
        throw new FilterError(`weights.${side} must be a non-negative number`);
    }
    overrides.weights = w;
  }

  // channels: body object {text,vector} or GET comma list "text,vector"
  const channelsRaw = body.channels ?? query.channels;
  if (channelsRaw !== undefined) {
    let channels = channelsRaw;
    if (typeof channels === 'string') {
      const parts = channels
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        if (!['text', 'vector'].includes(p))
          throw new FilterError(`channels '${p}' is not text|vector`);
      }
      channels = { text: parts.includes('text'), vector: parts.includes('vector') };
    }
    if (typeof channels !== 'object' || channels === null || Array.isArray(channels))
      throw new FilterError('channels must be an object');
    for (const key of Object.keys(channels)) {
      if (!['text', 'vector'].includes(key))
        throw new FilterError(`channels.${key} is not a channel`);
      if (typeof channels[key] !== 'boolean')
        throw new FilterError(`channels.${key} must be a boolean`);
    }
    overrides.channels = channels;
  }

  if (body.rerank !== undefined) {
    if (typeof body.rerank !== 'boolean') throw new FilterError('rerank must be a boolean');
    overrides.rerank = body.rerank;
  }
  // kinds (deepsearch design §2): explicit request wins over every default. Asking for
  // structure while domain.structure.enabled=false is a hard 400 (no silent empty result).
  const kindsRaw = body.kinds ?? query.kinds;
  if (kindsRaw !== undefined) {
    const kinds = Array.isArray(kindsRaw)
      ? kindsRaw.map(String)
      : String(kindsRaw)
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
    if (!kinds.length) throw new FilterError('kinds must be a non-empty list');
    for (const k of kinds) {
      if (!CHUNK_KINDS.includes(k as (typeof CHUNK_KINDS)[number]))
        throw new FilterError(`kinds '${k}' is not ${CHUNK_KINDS.join('|')}`);
    }
    if (kinds.includes('structure') && !config?.domain?.structure?.enabled) {
      throw new FilterError(
        'kinds "structure" requires domain.structure.enabled=true (no structure chunks are indexed)',
      );
    }
    overrides.kinds = kinds;
  }
  return Object.keys(overrides).length ? overrides : undefined;
}

// deepsearch request-level tuning (design S10). `deep` accepts the same shapes the console
// sends: a boolean toggle, a JSON string, or a partial override object. Unknown keys and
// out-of-range values are rejected like every other whitelist entry, and a request without
// `deep` never enters this path — plain hybrid search stays byte-compatible.
const DEEP_INT = ['seed-k', 'max-terms', 'max-expansions', 'neighbors'];
const DEEP_NUM01 = ['seed-min-score'];
const DEEP_MODES = ['titles', 'snippets'];

function parseDeep(raw: any): boolean | Record<string, any> {
  if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
  if (raw === false || raw === 'false' || raw === 0 || raw === '0' || raw === null) return false;
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new FilterError('deep must be a boolean or valid JSON');
    }
  }
  if (value === true) return true;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FilterError('deep must be a boolean or an object');
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (DEEP_INT.includes(k)) {
      const n = Number(v);
      if (!Number.isInteger(n) || n < (k === 'neighbors' ? 0 : 1)) {
        throw new FilterError(`deep.${k} must be an integer >= ${k === 'neighbors' ? 0 : 1}`);
      }
      out[k] = n;
    } else if (DEEP_NUM01.includes(k)) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1)
        throw new FilterError(`deep.${k} must be in [0,1]`);
      out[k] = n;
    } else if (k === 'expansion') {
      if (!DEEP_MODES.includes(String(v)))
        throw new FilterError(`deep.expansion must be one of ${DEEP_MODES.join('|')}`);
      out[k] = String(v);
    } else if (k === 'weights') {
      if (typeof v !== 'object' || v === null || Array.isArray(v))
        throw new FilterError('deep.weights must be an object');
      for (const [side, w] of Object.entries(v)) {
        if (!['seed', 'expansion'].includes(side))
          throw new FilterError(`deep.weights.${side} is not a pass`);
        if (typeof w !== 'number' || !(w >= 0))
          throw new FilterError(`deep.weights.${side} must be a non-negative number`);
      }
      out.weights = v;
    } else {
      throw new FilterError(`deep.${k} is not a supported deepsearch parameter`);
    }
  }
  return out;
}

export function parseSearchRequest(query: any, body: any = {}, config: any = null): any {
  const q = String(body.q ?? query.q ?? '').trim();
  if (!q) throw new FilterError('q is required');
  const limitRaw = body.limit ?? query.limit;
  const limit = limitRaw !== undefined ? Number(limitRaw) : 8;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new FilterError('limit must be an integer 1-100');

  let filter = flatFilterFromQuery(query);
  if (body.filter) {
    const merged = filter ? { operator: 'AND', conditions: [filter, body.filter] } : body.filter;
    filter = merged;
  } else if (query.filter) {
    let parsed;
    try {
      parsed = JSON.parse(String(query.filter));
    } catch {
      throw new FilterError('filter query parameter must be valid JSON');
    }
    filter = filter ? { operator: 'AND', conditions: [filter, parsed] } : parsed;
  }

  const debug = Boolean(body.debug ?? query.debug);
  const overrides = buildOverrides(query, body, config);
  const opts: any = { q, limit, filter: filter || undefined, debug };
  // per-request channel overrides flow through the whitelist below
  if (overrides?.channels) opts.channels = overrides.channels;
  if (overrides) opts.overrides = overrides;
  const deepRaw = body.deep ?? query.deep;
  if (deepRaw !== undefined) {
    const deep = parseDeep(deepRaw);
    // `deep=false` is the explicit opt-out; absent means "config default (off)"
    if (deep !== false) opts.deep = deep;
  }
  return opts;
}

// ---- deepsearch endpoints (deepsearch design §7) ----
//
// Availability gate FIRST: disabled (default) or probed-unreachable at boot -> 404 with
// the recorded reason. Decision ledger #1: a disabled deepsearch must not expose a
// capability surface, not even an error taxonomy. Job routes (WI-DS4) share the slot
// gate with the synchronous endpoint; resume waits for WI-DS5 as an explicit 501.

export function parseDeepsearchRequest(body: any): {
  question: string;
  filter: unknown;
  options: DeepsearchRequestOptions;
  preset: 'quick' | 'standard' | 'deep' | null;
} {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new FilterError('request body must be a JSON object');
  const question = String(body.q ?? body.question ?? '').trim();
  if (!question) throw new FilterError('q is required');
  if (question.length > 2000) throw new FilterError('q must be <= 2000 chars');
  const filter = body.filter ?? null;
  if (filter !== null && (typeof filter !== 'object' || Array.isArray(filter)))
    throw new FilterError('filter must be an object');
  const preset = body.preset === undefined || body.preset === null ? null : body.preset;
  if (preset !== null && !isPreset(preset))
    throw new FilterError(`preset must be quick|standard|deep, got ${JSON.stringify(body.preset)}`);
  const options = body.options ?? {};
  if (typeof options !== 'object' || options === null || Array.isArray(options))
    throw new FilterError('options must be an object');
  for (const key of Object.keys(options)) {
    if (!['max_rounds', 'max_llm_calls', 'wall_clock_ms', 'clarify'].includes(key))
      throw new FilterError(`options.${key} is not supported`);
  }
  for (const [key, min, max] of [
    ['max_rounds', 1, 10],
    ['max_llm_calls', 1, 64],
    ['wall_clock_ms', 1000, 3600000],
  ] as const) {
    if (options[key] !== undefined) {
      const n = Number(options[key]);
      if (!Number.isInteger(n) || n < min || n > max)
        throw new FilterError(`options.${key} must be an integer ${min}-${max}`);
    }
  }
  if (options.clarify !== undefined && typeof options.clarify !== 'boolean')
    throw new FilterError('options.clarify must be a boolean');
  return { question, filter, options, preset };
}

async function serveDeepsearch(state: any, req: any, res: any, url: any, v1 = false) {
  if (!state.deepsearch.available) {
    send(res, 404, { error: 'deepsearch not available', reason: state.deepsearch.reason });
    return;
  }
  if (url.pathname === '/deepsearch/jobs' && req.method === 'POST') {
    if (!state.store) {
      send(res, 503, { error: 'index not built; run index.ts first' });
      return;
    }
    const body = await readJsonBody(req);
    const parsed = parseDeepsearchRequest(body);
    const out = await state.jobManager.admit(
      { q: parsed.question, filter: parsed.filter, options: parsed.options, preset: parsed.preset },
      () => ({
        store: state.store,
        embedder: state.embedder,
        config: state.config,
        llm: state.deepsearch.llm,
        vectors: state.vectors,
        llmGate: {
          acquire: (opts: { signal?: AbortSignal; timeoutMs?: number }) =>
            state.llmSemaphore.acquire(opts),
          release: () => {
            state.llmSemaphore.release();
          },
        },
      }),
    );
    if ('retryAfter' in out) {
      send(
        res,
        429,
        { error: 'deepsearch slot overflow', retryAfter: out.retryAfter },
        { 'retry-after': String(out.retryAfter) },
      );
      return;
    }
    // the literal admission status: 202 Accepted means queued
    send(
      res,
      202,
      { id: out.job.id, status: 'queued' },
      { location: `/deepsearch/jobs/${out.job.id}` },
    );
    return;
  }
  if (url.pathname.startsWith('/deepsearch/jobs/')) {
    const parts = url.pathname.split('/').filter(Boolean); // [deepsearch, jobs, id, sub?]
    const job = state.jobManager.get(decodeURIComponent(parts[2] || ''));
    if (!job) {
      send(res, 404, { error: 'no such job' });
      return;
    }
    const sub = parts[3];
    if (!sub && req.method === 'GET') {
      send(res, 200, jobSummary(job));
      return;
    }
    if (sub === 'events' && req.method === 'GET') {
      send(res, 200, { id: job.id, count: job.events.length, events: job.events });
      return;
    }
    if (!sub && req.method === 'DELETE') {
      const out = state.jobManager.cancel(job.id);
      send(res, 200, { id: job.id, status: out.status, error: out.error ?? null });
      return;
    }
    if (sub === 'resume' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const clarification = String(body.clarification ?? '').trim();
      if (!clarification) {
        send(res, 400, { error: 'clarification is required: {clarification: string}' });
        return;
      }
      if (job.status === 'clarify') {
        const out = state.jobManager.resumeClarify(job.id, clarification);
        if (!out.ok) {
          send(res, 409, { error: out.error, status: out.status });
          return;
        }
        send(res, 202, { id: job.id, status: out.status });
        return;
      }
      // interrupted job: replay from START against the SAME index snapshot (design §8)
      const jobRow = state.jobDb ? state.jobDb.getJob(job.id) : null;
      const buildId = jobRow ? jobRow.index_build_id : null;
      if (buildId) {
        const current = deriveIndexBuildId(state.store);
        if (current !== buildId) {
          send(res, 409, {
            error: `index snapshot changed since this job ran (${buildId} -> ${current}); re-ask instead`,
          });
          return;
        }
      }
      const out = state.jobManager.resumeInterrupted(job.id);
      if (!out.ok) {
        send(res, 409, { error: out.error, status: out.status });
        return;
      }
      send(res, 202, { id: job.id, status: out.status });
      return;
    }
    send(res, 404, { error: `no route: ${req.method} ${url.pathname}` });
    return;
  }
  if (url.pathname === '/deepsearch/jobs' && req.method === 'GET') {
    send(res, 200, {
      usage: 'POST /deepsearch/jobs to enqueue; GET /deepsearch/jobs/{id} to poll.',
      jobs: state.jobManager.stats,
    });
    return;
  }
  if (url.pathname !== '/deepsearch' || req.method !== 'POST') {
    send(res, 404, { error: `no route: ${req.method} ${url.pathname}` });
    return;
  }
  if (!state.store) {
    send(res, 503, { error: 'index not built; run index.ts first' });
    return;
  }
  const body = await readJsonBody(req);
  const parsed = parseDeepsearchRequest(body);
  if (parsed.options.clarify === true) {
    // decision ledger #2: clarification interrupts need the job surface (suspend/resume);
    // the synchronous endpoint cannot park a request mid-graph
    send(res, 400, { error: 'options.clarify requires job mode (POST /deepsearch/jobs)' });
    return;
  }
  // sync runs pass the same slot gate as jobs; overflow is a 429, never a queue wait
  const entry = await state.deepsearchGate.acquire();
  if (!entry.ok) {
    const retryAfter = entry.retryAfter ?? 5;
    send(res, 429, { error: 'deepsearch slot overflow' }, { 'retry-after': String(retryAfter) });
    return;
  }
  const controller = new AbortController();
  res.on('close', () => {
    controller.abort(); // a gone client stops paying for LLM calls
  });
  try {
    const result = await runDeepsearch(state, parsed, controller.signal, v1);
    send(res, 200, {
      usage:
        'Deep retrieval answer with per-claim citation verification. unsupported[] lists assertions the evidence could not back.',
      ...result,
    });
  } catch (e) {
    if (e instanceof FilterError) {
      send(res, 400, { error: e.message });
      return;
    }
    if ((e as any)?.kind === 'aborted' || controller.signal.aborted) {
      send(res, 499, { error: 'client closed the request' });
      return;
    }
    throw e;
  } finally {
    entry.release?.();
  }
}

function jobSummary(job: {
  id: string;
  status: string;
  q: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  events: { at: number; event: string; payload: Record<string, unknown> }[];
  result: Record<string, unknown> | null;
  error: string | null;
}) {
  const result = job.result as { round?: number; aspects?: unknown[]; stats?: unknown } | null;
  return {
    id: job.id,
    status: job.status,
    q: job.q,
    created_at: job.createdAt,
    started_at: job.startedAt,
    finished_at: job.finishedAt,
    round: result?.round ?? null,
    aspects: result?.aspects ?? [],
    stats: result?.stats ?? null,
    eventCount: job.events.length,
    events: job.events,
    result: job.result,
    error: job.error,
  };
}

// Engine dispatch (WI-DS3): runDeepsearch picks the configured engine and names the one
// that actually ran. Langgraph wiring failures fall back to sequential inside the engine.
export async function runDeepsearch(
  state: any,
  parsed: any,
  signal: AbortSignal,
  includeCoverage = false,
  store: Store | null = null,
  llmOverride: LlmClient | null = null,
) {
  const { state: result, engine } = await runDeepsearchEngine(
    { question: parsed.question, filter: parsed.filter, options: parsed.options },
    {
      store: store ?? state.store,
      embedder: state.embedder,
      // preset dial (deployment design §2.4): materialized per request into a config
      // clone — explicit options already won inside withDeepsearchPreset
      config: withDeepsearchPreset(state.config, parsed.preset ?? null, parsed.options ?? null),
      llm: llmOverride ?? state.deepsearch.llm,
      vectors: state.vectors || undefined,
      signal,
      log: state.log,
    },
  );
  state.suspiciousEvidence += result.flags.filter(
    (f: { kind: string }) => f.kind === 'suspicious-evidence',
  ).length;
  const projection = stateProjection(
    result,
    // legacy POST /deepsearch stays byte-frozen (roadmap invariant 1): the new field is
    // a /v1-face addition, so the route decides, the config switch only narrows /v1
    includeCoverage && state.config.deepsearch?.['coverage-ledger'] !== false,
  );
  return { ...projection, deepsearch: { engine } };
}

// WI-E1: /v1 path prefix -> required token scope. Unlisted /v1 paths (openapi.json)
// need only a valid token; the legacy tree keeps token-only semantics (compat).
function requiredRpcScope(operation: string): string | null {
  // Accounts: explicit BizObj-prefixed matches, never a broad suffix.
  if (operation.startsWith('LoginApi__')) return null; // public set, handled by the gate
  // NopKms library/member/token management is admin-only (design §NopKms Library Entities).
  if (
    operation.startsWith('NopKmsLibrary__') ||
    operation.startsWith('NopKmsLibraryMember__') ||
    operation.startsWith('NopKmsApiToken__')
  )
    return 'admin';
  if (
    operation === 'NopAuthUser__save' ||
    operation === 'NopAuthUser__update' ||
    operation === 'NopAuthUser__delete' ||
    operation === 'NopAuthUser__findPage' ||
    operation === 'NopAuthUser__resetUserPassword' ||
    operation === 'NopAuthUserRole__save' ||
    operation === 'NopAuthUserRole__delete'
  )
    return 'admin';
  // In-operation self/admin checks instead of a blanket scope.
  if (operation === 'NopAuthUser__get' || operation === 'NopAuthUser__changeSelfPassword')
    return null;
  if (
    operation.endsWith('__search') ||
    operation.endsWith('__readChapter') ||
    operation.endsWith('__stats') ||
    operation.endsWith('__evaluate') ||
    operation.endsWith('__libraries') ||
    operation.endsWith('__compileStatus') ||
    operation.endsWith('__events') ||
    operation.endsWith('__cost') ||
    operation.endsWith('__claims') ||
    operation.endsWith('__lineage') ||
    operation.endsWith('__route') ||
    operation.endsWith('__pages') ||
    operation.endsWith('__page') ||
    operation.endsWith('__wikiStatus') ||
    operation.endsWith('__traceability') ||
    operation.endsWith('__traceabilityGaps') ||
    operation.endsWith('__symbolTrace') ||
    operation.endsWith('__impactAnalysis') ||
    operation.endsWith('__modelChecks') ||
    operation.endsWith('__derivedKnowledge')
  )
    return 'search';
  if (operation.endsWith('__deepsearch') || operation.endsWith('__synthesize')) return 'deepsearch';
  if (operation.includes('__graph')) return 'graph';
  if (operation.endsWith('__domain')) return 'domain';
  if (operation.endsWith('__reindex')) return 'admin';
  return null;
}

function requiredScope(pathname: string): string | null {
  if (pathname.startsWith('/v1/search')) return 'search';
  if (pathname.startsWith('/v1/deepsearch')) return 'deepsearch';
  if (pathname.startsWith('/v1/graph')) return 'graph';
  if (pathname.startsWith('/v1/traceability/')) return 'search';
  if (pathname.startsWith('/v1/model/')) return 'search';
  if (pathname.startsWith('/v1/knowledge/')) return 'search';
  if (pathname.startsWith('/v1/domain')) return 'domain';
  if (pathname === '/v1/stats' || pathname === '/v1/chapter') return 'search';
  return null;
}

export function createRequestHandler(
  state: any,
  {
    baselinePath = null,
    reindexRunner = null,
  }: { baselinePath?: string | null; reindexRunner?: any } = {},
) {
  if (reindexRunner) state.reindexRunner = reindexRunner;
  async function handleLegacy(req: any, res: any, url: any, t0: number, scenarioId = '') {
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname.startsWith('/assets/'))) {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const file = path.join(ASSETS_DIR, rel);
        // no traversal: the resolved path must stay inside the assets dir
        if (!file.startsWith(ASSETS_DIR + path.sep) || !existsSync(file)) {
          if (url.pathname === '/' && !existsSync(path.join(ASSETS_DIR, 'index.html'))) {
            send(res, 503, {
              error:
                'console bundle not built - run `pnpm --filter knowledge-query-web build` ' +
                '(tools/knowledge-query/web)',
            });
            return;
          }
          send(res, 404, { error: `no asset: ${url.pathname}` });
          return;
        }
        const body = await readFsFile(file);
        const type = MIME[path.extname(file)] || 'application/octet-stream';
        res.writeHead(200, { 'content-type': type, 'content-length': body.length });
        return res.end(body);
      }
      if (url.pathname === '/health') {
        // domain layer status (WI-DM3): enabled + loaded so a deployment can tell
        // "configured but file missing/broken" from "intentionally off"
        const glCfg = state.config?.domain?.glossary;
        const glossary = glCfg?.enabled
          ? loadGlossary(resolveGlossaryPath(String(glCfg.path || '')))
          : null;
        send(res, 200, {
          ok: true,
          uptime_s: Math.round((Date.now() - state.startedAt) / 1000),
          index: { path: state.dbPath, present: Boolean(state.store) },
          // WI8 knowledge-object store: a configuration + presence fact, not an error —
          // absent store = the traceability operations answer honest empty envelopes.
          knowledgeObjects: (() => {
            const ko = state.koStoreFor();
            return { configured: state.koConfigured, present: Boolean(ko) };
          })(),
          // A degraded embedding channel is a configuration fact, not an error: the service
          // is up and answering from FTS5. Report it here so a deployment can assert on it.
          embedding: state.embedding,
          domain: {
            glossary: {
              enabled: Boolean(glCfg?.enabled),
              loaded: Boolean(glossary),
              terms: glossary?.terms.length ?? 0,
            },
            structure: { enabled: Boolean(state.config?.domain?.structure?.enabled) },
          },
          deepsearch: {
            enabled: state.deepsearch.enabled,
            engine: state.deepsearch.engine,
            model: state.deepsearch.model,
            key_present: state.deepsearch.key_present,
            remote_allowed: state.deepsearch.remote_allowed,
            available: state.deepsearch.available,
            reason: state.deepsearch.reason,
          },
          config: sanitizedConfig(state.config),
        });
        return;
      }
      if (url.pathname === '/stats') {
        if (!state.store) {
          send(res, 503, { error: 'index not built; run index.ts first' });
          return;
        }
        const freshness = await state.freshness();
        const store = state.store;
        const byKind = store.db.prepare('SELECT kind, COUNT(*) n FROM chunks GROUP BY kind').all();
        const kindMap = Object.fromEntries(byKind.map((r: any) => [r.kind, r.n]));
        const chunkTotal = store.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n;
        const vectorTotal = store.vectorCount();
        const pending = store.pendingEmbedCount();
        let bytes = null;
        try {
          bytes = statSync(state.dbPath).size;
        } catch {
          /* index file vanished */
        }
        send(res, 200, {
          index: { path: state.dbPath, docs: freshness.indexed, chunk_count: chunkTotal },
          chunks: {
            text: kindMap.text || 0,
            image_text: kindMap['image-text'] || 0,
            structure: kindMap.structure || 0,
            total: chunkTotal,
          },
          // domain layer artifact counts (design §7 兼容性; read-only, zero LLM)
          domain: {
            glossary_terms: (() => {
              const c = state.config?.domain?.glossary;
              if (!c?.enabled) return 0;
              return loadGlossary(resolveGlossaryPath(String(c.path || '')))?.terms.length ?? 0;
            })(),
          },
          // coverage is the number that decides whether the vector channel can answer at
          // all: a chunk without a vector is invisible to it (silently, not as an error)
          coverage: {
            chunks: chunkTotal,
            vectors: vectorTotal,
            pending,
            pct: chunkTotal ? Math.round((vectorTotal / chunkTotal) * 1000) / 10 : 0,
          },
          vectors: { count: vectorTotal, dims: store.distinctDims() },
          // Vectors can be present and still unusable: with the query-side endpoint down the
          // channel is off. Coverage alone would look healthy, so report both.
          embedding: state.embedding,
          deepsearch: state.deepsearch.enabled
            ? {
                enabled: true,
                engine: state.deepsearch.engine,
                jobs: state.jobManager?.stats ?? null,
                llm: {
                  capacity: state.llmSemaphore.capacity,
                  inFlight: state.llmSemaphore.inFlight,
                  pending: state.llmSemaphore.pending,
                  peak: state.llmSemaphore.peak,
                },
                gate: state.deepsearchGate.stats,
                suspicious_evidence:
                  state.suspiciousEvidence + (state.jobManager?.stats.suspiciousEvidence ?? 0),
              }
            : { enabled: false },
          distribution: buildDistribution(store),
          service: serviceStats(state),
          index_bytes: bytes,
          build: {
            last_index_at: store.getMeta('last_index_at'),
            last_build_ms: store.getMeta('last_build_ms')
              ? Number(store.getMeta('last_build_ms'))
              : null,
            fts_tokenizer: store.getMeta('fts_tokenizer'),
            embed_model: store.getMeta('embed_model') || null,
            embed_dim: store.getMeta('embed_dim') ? Number(store.getMeta('embed_dim')) : null,
            last_embed_at: store.getMeta('last_embed_at') || null,
          },
          freshness,
        });
        return;
      }
      if (url.pathname === '/search' && (req.method === 'GET' || req.method === 'POST')) {
        if (!state.store) {
          send(res, 503, { error: 'index not built; run index.ts first' });
          return;
        }
        let body: any = {};
        if (req.method === 'POST') {
          body = await readJsonBody(req);
        }
        const query = Object.fromEntries(url.searchParams.entries());
        const opts = parseSearchRequest(query, body, state.config);
        const result = await search(state.store, state.embedder, state.config, opts, {
          vectors: state.vectors || undefined,
          log: state.log,
          llm: state.deepsearch?.llm || null,
        });
        state.requestsServed += 1;
        state.recentLatencies.push(Date.now() - t0);
        if (state.recentLatencies.length > 50) state.recentLatencies.shift();
        send(res, 200, { usage: USAGE.search, ...result });
        return;
      }
      if (url.pathname === '/chapter' && req.method === 'GET') {
        await serveChapter(state, url.searchParams, res);
        return;
      }
      if (url.pathname === '/doc-structure' && req.method === 'GET') {
        await serveDocStructure(state, url.searchParams, res);
        return;
      }
      if (url.pathname === '/api' && req.method === 'GET') {
        send(res, 200, apiCatalog());
        return;
      }
      if (url.pathname === '/openapi.json' && req.method === 'GET') {
        // Service discovery (convention): OpenAPI 3.1 projected from the operation
        // registry; always public and read-only, served even without an index.
        send(res, 200, buildProjectedOpenApi(OPERATIONS));
        return;
      }
      if (url.pathname === '/docs' && req.method === 'GET') {
        send(res, 200, serveDocList(state, url.searchParams));
        return;
      }
      // bilingual terms (WI-DM4): read-only, zero-LLM; region/kind whitelisted filters
      if (url.pathname === '/domain/terms' && req.method === 'GET') {
        const bCfg = state.config?.domain?.bilingual;
        const enabled = Boolean(bCfg?.enabled);
        const bl = enabled ? loadBilingual(resolveGlossaryPath(String(bCfg.path || ''))) : null;
        const region = url.searchParams.get('region');
        const kind = url.searchParams.get('kind');
        const q = url.searchParams.get('q');
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 50)));
        const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
        let pairs = bl?.pairs ?? [];
        const total = pairs.length;
        if (region) pairs = pairs.filter((p) => p.region === region);
        if (kind) pairs = pairs.filter((p) => p.kind === kind);
        if (q) {
          const needle = normalizeKey(q);
          pairs = pairs.filter(
            (p) =>
              normalizeKey(p.en).includes(needle) || normalizeKey(p['zh-Hans']).includes(needle),
          );
        }
        const page = pairs.slice(offset, offset + limit);
        send(res, 200, {
          enabled,
          total,
          filtered: pairs.length,
          offset,
          returned: page.length,
          pairs: page,
        });
        return;
      }
      // concept map (WI-DM5): term lookup + 1-hop adjacency, read-only, zero-LLM
      if (url.pathname === '/domain/concepts' && req.method === 'GET') {
        const cCfg = state.config?.domain?.conceptMap;
        const enabled = Boolean(cCfg?.enabled);
        const cm = enabled ? loadConceptMap(resolveGlossaryPath(String(cCfg.path || ''))) : null;
        const term = url.searchParams.get('term');
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 20)));
        const ids = cm ? [...cm.neighbors.keys()].sort() : [];
        if (!term) {
          send(res, 200, {
            enabled,
            terms: ids.length,
            sample: ids.slice(0, limit),
            note: 'pass ?term=<glossary-id> for the 1-hop adjacency of one term',
          });
          return;
        }
        const key = term.replace(/^term:/, '');
        const neighbors = cm?.neighbors.get(key) ?? [];
        send(res, 200, {
          enabled,
          term: key,
          degree: neighbors.length,
          neighbors: neighbors.slice(0, limit),
        });
        return;
      }
      // domain glossary (WI-DM3): read-only, zero-LLM, whitelisted params (design §7);
      // a missing/disabled artifact is 200 with enabled=false + empty list, not an error
      if (url.pathname === '/domain/glossary' && req.method === 'GET') {
        const glCfg = state.config?.domain?.glossary;
        const enabled = Boolean(glCfg?.enabled);
        const g = enabled ? loadGlossary(resolveGlossaryPath(String(glCfg.path || ''))) : null;
        const category = url.searchParams.get('category');
        const q = url.searchParams.get('q');
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 50)));
        const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
        let terms = g?.terms ?? [];
        const total = terms.length;
        if (category) terms = terms.filter((t) => t.category === category);
        if (q) {
          const needle = normalizeKey(q);
          terms = terms.filter((t) =>
            [t.en, t['zh-Hans'], ...t.variants].some((s) => normalizeKey(s).includes(needle)),
          );
        }
        const page = terms.slice(offset, offset + limit);
        send(res, 200, {
          enabled,
          total,
          filtered: terms.length,
          offset,
          returned: page.length,
          terms: page,
        });
        return;
      }
      if (url.pathname.startsWith('/docs/') && req.method === 'GET') {
        const target = decodeURIComponent(url.pathname.slice('/docs/'.length)).replace(/^\/+/, '');
        const params = new URLSearchParams(url.searchParams);
        if (!params.get('doc')) params.set('doc', target);
        await serveDocStructure(state, params, res);
        return;
      }
      if (url.pathname === '/baseline' && req.method === 'GET') {
        if (!baselinePath || !existsSync(baselinePath)) {
          send(res, 503, {
            error: 'baseline fixture not available outside the repository checkout',
          });
          return;
        }
        // Parsed here, not in the page. The fixture carries nested expectation blocks
        // (expect.top_doc / expect.live / expect.degraded) which a line-oriented client
        // parser silently mis-reads — it reported "(未冻结)" for the cross-lingual
        // sentinels and marked them FAIL while the server-side run passed them.
        const raw = await readFsFile(baselinePath, 'utf8');
        const parsed = createRequire(import.meta.url)('js-yaml').load(raw);
        send(res, 200, { queries: parsed?.queries || [] });
        return;
      }
      if (url.pathname === '/admin/reindex' && (req.method === 'POST' || req.method === 'DELETE')) {
        if (!state.reindexRunner) {
          send(res, 501, { error: 'reindex is not available on this server' });
          return;
        }
        if (req.method === 'DELETE') {
          const out = state.reindexRunner.cancel();
          if (!out.ok) {
            send(res, 409, { error: out.error });
            return;
          }
          send(res, 200, out.job);
          return;
        }
        const body = await readJsonBody(req);
        if (body.confirm !== true) {
          send(res, 400, {
            error:
              'set {confirm:true} to start a reindex (an incremental run; add force:true for a full rebuild)',
          });
          return;
        }
        if (body.force !== undefined && typeof body.force !== 'boolean') {
          send(res, 400, { error: 'force must be a boolean' });
          return;
        }
        const out = state.reindexRunner.start({ force: body.force === true });
        if (!out.ok) {
          send(res, out.status, { error: out.error });
          return;
        }
        send(res, 202, out.job);
        return;
      }
      if (url.pathname === '/admin/reindex' && req.method === 'GET') {
        if (!state.reindexRunner) {
          send(res, 501, { error: 'reindex is not available on this server' });
          return;
        }
        send(res, 200, state.reindexRunner.tail(Number(url.searchParams.get('tail')) || 200));
        return;
      }
      if (url.pathname.startsWith('/deepsearch')) {
        await serveDeepsearch(state, req, res, url);
        return;
      }
      send(res, 404, { error: `no route: ${req.method} ${url.pathname}` });
      return;
    } catch (e) {
      if (e instanceof FilterError) {
        send(res, 400, { error: e.message });
        return;
      }
      state.log(
        `http: 500 on ${req.method} ${url.pathname}${scenarioId ? ` (scenario ${scenarioId})` : ''}: ${(e as Error).stack || String(e)}`,
      );
      send(res, 500, { error: 'internal error' });
      return;
    }
  }
  return async function handler(req: any, res: any) {
    const t0 = Date.now();
    const url = new URL(req.url, 'http://localhost');
    const scenarioId = String(req.headers['x-kqs-scenario'] || '');
    if (scenarioId) {
      state.noteScenario(scenarioId);
      state.lastScenarioId = scenarioId;
    }
    // in-flight counter for the graceful-shutdown drain (WI-O1): 'close' fires when the
    // response completes OR the connection drops, so the count settles either way
    state.activeRequests = (state.activeRequests ?? 0) + 1;
    res.on('close', () => {
      state.activeRequests = Math.max(0, (state.activeRequests ?? 1) - 1);
      // structured request log + per-endpoint ring (WI-O3)
      const ms = Date.now() - t0;
      // job ids (ds-mxxxxxx-N, ~13 chars with non-hex letters) defeated the 16+ hex mask, so
      // every deepsearch poll added a fresh latency-ring key (audit P3-3) — fold the segment.
      const routeKey = `${req.method} ${url.pathname
        .replace(/\b[a-f0-9-]{16,}\b/gi, ':id')
        .replace(/\/deepsearch\/jobs\/[^/]+/g, '/deepsearch/jobs/:jobId')}`;
      if (!state.endpointLatencies) state.endpointLatencies = new Map();
      let ring = state.endpointLatencies.get(routeKey);
      if (!ring) {
        ring = [];
        state.endpointLatencies.set(routeKey, ring);
      }
      if (ring.length >= 100) ring.shift();
      ring.push(ms);
      state.log(
        `req: ${req.method} ${url.pathname} ${res.statusCode} ${ms}ms scenario=${scenarioId || '-'}`,
      );
    });
    // ---- WI-O2 gate order: CORS preflight -> bearer auth -> rate limit -> dispatch ----
    // All three are OFF by default (no token, no cors-origins, buckets at design
    // capacity): the default path behaves exactly as before, so the frozen legacy
    // responses stay byte-compatible.
    const cors = corsHeadersFor(
      req.headers.origin ? String(req.headers.origin) : null,
      Array.isArray(state.config.server['cors-origins']) ? state.config.server['cors-origins'] : [],
    );
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    if (req.method === 'OPTIONS') {
      res.writeHead(cors['access-control-allow-origin'] ? 204 : 403);
      res.end();
      return;
    }
    let identity = String(req.socket?.remoteAddress || 'unknown');
    // WI8: policy inputs are per-request; reset so a previous bearer cannot leak into a
    // later unauthenticated request (the /r/ gate uses these inside serveRpc).
    state.authedIdentity = null;
    state.authedUserName = null;
    state.authedScopes = [];
    state.authedDepartments = [];
    state.authedProjects = [];
    state.authedSessionId = null;
    state.authedUserId = null;
    // Pre-dispatch 401/403 bypass serveRpc, so they emit their own single completion
    // event with the stable auth error code (never the message or the token).
    const emitAuthCompletion = (code: string): void => {
      if (!url.pathname.startsWith('/r/')) return;
      emitTelemetryEvent(state, String(state.registry?.defaultLibrary ?? 'default'), {
        traceId: randomBytes(16).toString('hex'),
        spanId: randomBytes(8).toString('hex'),
        operation: url.pathname.slice('/r/'.length).replace(/\/+$/, ''),
        stage: 'auth',
        event: 'completion',
        outcome: 'error',
        detail: { code },
      });
    };
    const configuredToken = state.config.server['auth-token'];
    const authToken = typeof configuredToken === 'string' ? configuredToken.trim() : '';
    const tokenEntries = Array.isArray(state.config.server['auth-tokens'])
      ? state.config.server['auth-tokens']
      : [];
    const rpcOperation = url.pathname.startsWith('/r/')
      ? url.pathname.slice('/r/'.length).replace(/\/+$/, '')
      : '';
    // Nop's publicAccess set: login/logout/refreshToken/getLoginUserInfo validate their
    // own token argument; /health and /assets stay open as before.
    const publicRpc = PUBLIC_RPC_OPERATIONS.has(rpcOperation);
    if (
      (authToken || tokenEntries.length || state.registryDb) &&
      url.pathname !== '/health' &&
      !url.pathname.startsWith('/assets') &&
      !isPublicDiscoveryPath(url.pathname) &&
      !publicRpc
    ) {
      const bearer = bearerFrom(req.headers, url);
      // WI-E1: scoped tokens (server.auth-tokens) take precedence; the env/single token
      // keeps full access (compat). Path -> scope applies to the /v1 contract face only.
      // Constant-time compare (2026-10-19 audit P3-1): === leaks prefix-match length.
      const constEq = (a: string | null, b: string | null) => {
        if (a == null || b == null) return false;
        const ab = Buffer.from(a, 'utf8');
        const bb = Buffer.from(b, 'utf8');
        return ab.length === bb.length && timingSafeEqual(ab, bb);
      };
      const entry: any = tokenEntries.find((e: any) => constEq(String(e.token ?? ''), bearer));
      const legacyTokenOk = !!authToken && constEq(authToken, bearer);
      // NopAuthSession access tokens are the second-to-last source: valid only while the
      // session is not logged out/expired and its user is active. NopKmsApiToken machine
      // tokens are the last: hashed, unexpired, unrevoked, and a user-owned token also
      // enforces the owner's account state.
      let sessionAuth: ResolvedSession | null = null;
      let machineAuth: ResolvedApiToken | null = null;
      if (!entry && !legacyTokenOk && state.registryDb) {
        const ops = new RegistryOps(state.registryDb, state.config);
        sessionAuth = await ops.resolveSession(bearer);
        if (!sessionAuth) machineAuth = await ops.resolveApiToken(bearer);
      }
      if (!entry && !legacyTokenOk && !sessionAuth && !machineAuth) {
        if (url.pathname.startsWith('/r/')) {
          emitAuthCompletion(RPC_ERRORS.sessionExpired);
          rpcError(res, RPC_ERRORS.sessionExpired, 'missing or invalid bearer token');
        } else {
          emitAuthCompletion(RPC_ERRORS.authRequired);
          if (url.pathname.startsWith('/v1/')) {
            sendV1Error(res, 401, 'auth-required', 'missing or invalid bearer token');
          } else {
            send(res, 401, { error: 'missing or invalid bearer token' });
          }
        }
        return;
      }
      const scopes = sessionAuth
        ? sessionAuth.scopes
        : machineAuth
          ? scopesForRoles(machineAuth.roleIds)
          : entry
            ? ((entry.scopes as string[] | undefined) ?? [])
            : [];
      if (
        (entry || sessionAuth || machineAuth) &&
        (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/r/'))
      ) {
        const required = url.pathname.startsWith('/r/')
          ? requiredRpcScope(rpcOperation)
          : requiredScope(url.pathname);
        if (required && !scopes.map(String).includes(required)) {
          if (url.pathname.startsWith('/r/')) {
            emitAuthCompletion(RPC_ERRORS.noPermission);
            rpcError(res, RPC_ERRORS.noPermission, `token lacks the '${required}' scope`, {
              scope: required,
            });
          } else {
            emitAuthCompletion(RPC_ERRORS.permissionDenied);
            sendV1Error(res, 403, 'permission-denied', `token lacks the '${required}' scope`, {
              scope: required,
            });
          }
          return;
        }
      }
      identity = sessionAuth
        ? sessionAuth.userId
        : machineAuth
          ? (machineAuth.userId ?? machineAuth.tokenId)
          : bearer || identity;
      state.authedIdentity = sessionAuth
        ? sessionAuth.userId
        : machineAuth
          ? (machineAuth.userId ?? machineAuth.tokenId)
          : bearer || identity;
      state.authedUserName = sessionAuth?.userName ?? machineAuth?.userName ?? null;
      state.authedScopes = scopes.map(String);
      state.authedDepartments = entry
        ? [...(Array.isArray(entry.departments) ? entry.departments : [])].map(String)
        : sessionAuth
          ? sessionAuth.deptId
            ? [sessionAuth.deptId]
            : []
          : machineAuth?.deptId
            ? [machineAuth.deptId]
            : [];
      state.authedProjects = entry
        ? [...(Array.isArray(entry.projects) ? entry.projects : [])].map(String)
        : [];
      state.authedSessionId = sessionAuth?.sessionId ?? null;
      state.authedUserId = sessionAuth?.userId ?? machineAuth?.userId ?? null;
    }
    if (
      url.pathname === '/search' ||
      url.pathname === '/v1/search' ||
      url.pathname.startsWith('/deepsearch') ||
      url.pathname.startsWith('/v1/deepsearch')
    ) {
      if (!state.rateLimiter) {
        const rl = state.config.server['rate-limit'] ?? {};
        state.rateLimiter = new RateLimiter(
          Number(rl['search-per-minute']) || 60,
          Number(rl['deepsearch-per-minute']) || 10,
        );
      }
      const kind = url.pathname.includes('deepsearch') ? 'deepsearch' : 'search';

      const verdict = state.rateLimiter.take(kind, identity);
      if (!verdict.ok) {
        const headers = { 'retry-after': String(verdict.retryAfterSeconds) };
        if (url.pathname.startsWith('/v1')) {
          sendV1Error(res, 429, 'rate-limited', 'rate limit exceeded', undefined, headers);
        } else {
          send(res, 429, { error: 'rate limit exceeded' }, headers);
        }
        return;
      }
    }
    // WI-E2: HTTP MCP (JSON-RPC over POST) — same handler as stdio, opt-in via
    // server.mcp-http; a notification gets 204, a parse error the -32700 reply.
    if (url.pathname === '/mcp' && req.method === 'POST' && state.config.server['mcp-http']) {
      const raw = await new Promise<string>((resolve, reject) => {
        let size = 0;
        const chunks: any[] = [];
        req.on('data', (c: any) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            reject(new Error('body too large'));
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        req.on('end', () => {
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
        req.on('error', reject);
      });
      if (!state.mcpHandler) {
        state.mcpHandler = createMcpHandler({ getState: () => state, log: state.log });
      }
      let message: any;
      try {
        message = JSON.parse(raw);
      } catch {
        send(res, 200, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'parse error' },
        });
        return;
      }
      try {
        const reply = await state.mcpHandler(message);
        if (reply === null) {
          res.writeHead(204);
          res.end();
        } else {
          send(res, 200, reply);
        }
      } catch {
        send(res, 200, {
          jsonrpc: '2.0',
          id: message?.id ?? null,
          error: { code: -32603, message: 'internal error' },
        });
      }
      return;
    }
    // Canonical operation surface (Java-compatible). /r/ routes share the auth gate above
    // and return the ApiResponse envelope; legacy and /v1 remain byte-frozen adapters.
    if (url.pathname.startsWith('/r/')) {
      await serveRpc(state, req, res, url);
      return;
    }
    // /v1 is the additive deployment contract (design §2): new fields, error taxonomy,
    // guidance. The legacy tree below it stays byte-frozen (roadmap invariant 1).
    if (url.pathname.startsWith('/v1/')) {
      await serveV1(state, { legacy: handleLegacy }, req, res, url, t0, scenarioId);
      return;
    }
    await handleLegacy(req, res, url, t0, scenarioId);
  };
}

// ---- /v1 dispatch (deployment design §2.1) ----
//
// /v1/search is bespoke (it augments results with the deterministic guidance block).
// Everything else delegates to the legacy handler through an error-envelope proxy, so
// the response contract differs only where the design says it must. /v1/deepsearch calls
// serveDeepsearch DIRECTLY (not through the legacy handler): a thrown LlmError must reach
// classifyThrown and surface as 503 llm-unavailable instead of the legacy 500 — the
// fix for the ledger #11-#15 reds.

function makeV1ErrorProxy(res: any) {
  let pending: { status: number; headers: any } | null = null;
  return {
    on: res.on.bind(res),
    writeHead(status: number, headers: any) {
      pending = { status, headers };
      return res;
    },
    end(body?: any) {
      if (!pending) {
        res.end(body);
        return;
      }
      let out = body;
      const headers = { ...pending.headers };
      if (pending.status >= 400 && typeof body === 'string') {
        try {
          const parsed = JSON.parse(body);
          if (parsed && typeof parsed.error === 'string') {
            const code =
              pending.status === 429 ? 'capacity' : codeForStatus(pending.status, 'internal-error');
            const envelope = {
              error: {
                code,
                message: parsed.error,
                ...(parsed.reason !== undefined ? { detail: { reason: parsed.reason } } : {}),
              },
            };
            out = JSON.stringify(envelope);
            headers['content-length'] = String(Buffer.byteLength(out));
          }
        } catch {
          /* non-JSON error body: pass through untouched */
        }
      }
      res.writeHead(pending.status, headers);
      res.end(out);
    },
  };
}

async function serveV1(
  state: any,
  handlers: {
    legacy: (req: any, res: any, url: any, t0: number, scenarioId?: string) => Promise<void>;
  },
  req: any,
  res: any,
  url: any,
  t0: number,
  scenarioId = '',
) {
  const sub = url.pathname.slice('/v1'.length) || '/';
  try {
    if (sub === '/openapi.json' && req.method === 'GET') {
      // FROZEN LEGACY SURFACE: hand-built OpenAPI 3.0 document, served byte-stable.
      // Successor discovery contract: GET /openapi.json (openapi-projected.ts,
      // OpenAPI 3.1 projected from the operation registry). Deprecation marking of
      // this route is WI3 scope, not here.
      send(res, 200, buildOpenApiDocument());
      return;
    }
    if (sub === '/capabilities' && req.method === 'GET') {
      // Service discovery (convention): pure registry projection; must serve even
      // when the index is missing, so no store access here.
      send(res, 200, buildCapabilities(OPERATIONS, state));
      return;
    }
    if (sub === '/search' && (req.method === 'GET' || req.method === 'POST')) {
      if (!state.store) {
        sendV1Error(res, 503, 'index-not-ready', 'index not built; run index.ts first');
        return;
      }
      let body: any = {};
      if (req.method === 'POST') body = await readJsonBody(req);
      const query = Object.fromEntries(url.searchParams.entries());
      const opts = parseSearchRequest(query, body, state.config);
      const result = await search(state.store, state.embedder, state.config, opts, {
        vectors: state.vectors || undefined,
        log: state.log,
        llm: state.deepsearch?.llm || null,
      });
      state.requestsServed += 1;
      state.recentLatencies.push(Date.now() - t0);
      if (state.recentLatencies.length > 50) state.recentLatencies.shift();
      // corpus-external honesty (deployment design §3, WI-S2) rides inside guidance via
      // buildGuidance: a corpus_external flag + honest note, never result suppression —
      // weak-scored hits are often the right document on this corpus (category-code lookup case).
      const guidance = buildGuidance(opts.q, result.results, query, state.config);
      send(res, 200, { usage: USAGE.search, ...result, guidance });
      return;
    }
    if (sub === '/deepsearch/stream' && req.method === 'POST') {
      await serveDeepsearchStream(state, req, res);
      return;
    }
    if (sub === '/deepsearch' || sub.startsWith('/deepsearch/')) {
      const subUrl = new URL(`${sub}${url.search}`, 'http://localhost');
      await serveDeepsearch(state, req, makeV1ErrorProxy(res), subUrl, true);
      return;
    }
    if (sub === '/graph/neighbors' && req.method === 'GET') {
      serveGraphNeighbors(state, url.searchParams, res);
      return;
    }
    if (sub === '/graph/path' && req.method === 'GET') {
      serveGraphPath(state, url.searchParams, res);
      return;
    }
    // WI8 compatibility adapters: forward-only over the same internals the canonical
    // /r/ operations call (design §3). A vfs: anchor ref may contain '/', so the path
    // parameters stay percent-encoded end to end and are decoded exactly once here.
    if (sub === '/traceability/gaps' && req.method === 'GET') {
      serveTraceabilityGapsAdapter(state, url.searchParams, res);
      return;
    }
    // T1 requirementKey query path (design §2.2(5)): exactly one of requirementId /
    // requirementKey; 409 on an ambiguous key, 400 parameter errors, 404 unknown.
    if (sub === '/traceability/requirement' && req.method === 'GET') {
      serveTraceabilityRequirementQueryAdapter(state, url.searchParams, res);
      return;
    }
    if (sub.startsWith('/traceability/requirement/') && req.method === 'GET') {
      serveTraceabilityRequirementAdapter(
        state,
        decodeURIComponent(sub.slice('/traceability/requirement/'.length)),
        res,
      );
      return;
    }
    if (sub.startsWith('/traceability/symbol/') && req.method === 'GET') {
      serveTraceabilitySymbolAdapter(
        state,
        decodeURIComponent(sub.slice('/traceability/symbol/'.length)),
        res,
      );
      return;
    }
    // T4 impact adapter (design §5.5 wire protocol): repeated `refs=<percent-encoded
    // ref>` query parameters (URLSearchParams decodes each ref exactly once) + optional
    // `depth`; parameter errors 400, everything else the honest envelope.
    if (sub === '/traceability/impact' && req.method === 'GET') {
      serveTraceabilityImpactAdapter(state, url.searchParams, res);
      return;
    }
    // M-K6 compatibility adapter over the same internals as the canonical
    // KnowledgeQueryApi__modelChecks operation (flat query args).
    if (sub === '/model/checks' && req.method === 'GET') {
      serveModelChecksAdapter(state, url.searchParams, res);
      return;
    }
    // M3-WI9 compatibility adapter over the same internals as the canonical
    // KnowledgeQueryApi__derivedKnowledge operation (flat query args).
    if (sub === '/knowledge/derived' && req.method === 'GET') {
      serveDerivedKnowledgeAdapter(state, url.searchParams, res);
      return;
    }
    const legacyGet = sub === '/stats' || sub === '/chapter' || sub.startsWith('/domain/');
    if (legacyGet && req.method !== 'GET') {
      sendV1Error(res, 404, 'not-found', `no route: ${req.method} ${url.pathname}`);
      return;
    }
    if (legacyGet) {
      const subUrl = new URL(`${sub}${url.search}`, 'http://localhost');
      await handlers.legacy(req, makeV1ErrorProxy(res), subUrl, t0, scenarioId);
      return;
    }
    sendV1Error(res, 404, 'not-found', `no route: ${req.method} ${url.pathname}`);
  } catch (e) {
    const c = classifyThrown(e);
    if (c.status === 500) {
      state.log(`http: 500 on ${req.method} ${url.pathname}: ${(e as Error).stack || String(e)}`);
    }
    sendV1Error(res, c.status, c.code, c.message);
  }
}

// ---- /v1/deepsearch/stream (improvement design §4; WI-S1) ----
// SSE over the job pipeline: same admission gate + redaction + audit as POST /deepsearch,
// but events stream as they happen and the terminal `done` carries the full projection.
// Client disconnect cancels the job (soft budget stop, same semantics as sync 499).
async function serveDeepsearchStream(state: any, req: any, res: any) {
  if (!state.deepsearch.available) {
    sendV1Error(res, 503, 'llm-unavailable', state.deepsearch.reason || 'deepsearch not available');
    return;
  }
  if (!state.store) {
    sendV1Error(res, 503, 'index-not-ready', 'index not built; run index.ts first');
    return;
  }
  const body = await readJsonBody(req);
  const parsed = parseDeepsearchRequest(body);
  if (parsed.options.clarify === true) {
    sendV1Error(
      res,
      400,
      'invalid-parameter',
      'options.clarify requires job mode (POST /deepsearch/jobs)',
    );
    return;
  }
  const out = await state.jobManager.admit(
    { q: parsed.question, filter: parsed.filter, options: parsed.options, preset: parsed.preset },
    () => ({
      store: state.store,
      embedder: state.embedder,
      config: state.config,
      llm: state.deepsearch.llm,
      vectors: state.vectors,
    }),
  );
  if ('retryAfter' in out) {
    sendV1Error(res, 429, 'capacity', 'deepsearch slot overflow', undefined, {
      'retry-after': String(out.retryAfter),
    });
    return;
  }
  const job = out.job;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  const write = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
  };
  write('status', { id: job.id, status: 'queued' });
  let closed = false;
  const heartbeat = setInterval(() => {
    if (!closed) res.write(': keep-alive\n\n');
  }, 15_000);
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    res.end();
  };
  // client disconnect: res `close` is the reliable signal (req `close` does not fire on
  // undici aborts — verified by probe); this is the soft-budget-stop path
  res.on('close', () => {
    if (!closed) {
      // soft budget stop: a gone client must not keep paying for LLM calls
      state.jobManager.cancel(job.id);
      finish();
    }
  });
  const unsubscribe = state.jobManager.subscribe(
    job.id,
    (e: { event: string; payload: Record<string, unknown>; at: number }) => {
      if (closed) return;
      if (e.event === 'settled') {
        // authoritative terminal: status + result are projected by the time this fires
        const current = state.jobManager.get(job.id);
        const status = current?.status ?? 'done';
        write('synthesis', {
          round: (current?.result as { round?: number } | null)?.round ?? null,
        });
        if (status === 'error') {
          write('error', { id: job.id, status, error: current?.error ?? null });
        } else {
          write('done', { id: job.id, status, ...(current?.result ?? {}) });
        }
        unsubscribe();
        finish();
        return;
      }
      // the kernel's own done event is progress-only;  owns the terminal frame
      if (e.event === 'done') return;
      write(e.event, e.payload);
    },
  );
}

// ---- /v1/graph (improvement design §2; WI-G1) ----
// Deterministic, zero-LLM graph queries over the domain concept map. A missing or
// disabled artifact is 503 index-not-ready (domain-layer degradation, deepsearch §9).

function loadStateGraph(state: any): LoadedGraph | null {
  return loadConfigGraph(state.config);
}

function serveGraphNeighbors(state: any, params: URLSearchParams, res: any) {
  const loaded = loadStateGraph(state);
  if (!loaded) {
    sendV1Error(res, 503, 'index-not-ready', 'concept map not available');
    return;
  }
  const rawId = params.get('id');
  if (!rawId) {
    sendV1Error(res, 400, 'invalid-parameter', 'id query parameter is required');
    return;
  }
  const depth = params.has('depth') ? Number(params.get('depth')) : 1;
  if (!Number.isInteger(depth) || depth < 1 || depth > 3) {
    sendV1Error(res, 400, 'invalid-parameter', 'depth must be an integer 1-3', {
      field: 'depth',
    });
    return;
  }
  let kinds: Set<string> | null = null;
  const kindsRaw = params.get('kinds');
  if (kindsRaw) {
    kinds = new Set(
      kindsRaw
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    );
    const unknown = [...kinds].filter((k) => !(EDGE_KINDS as readonly string[]).includes(k));
    if (unknown.length) {
      sendV1Error(res, 400, 'invalid-parameter', `unknown edge kinds: ${unknown.join(',')}`, {
        field: 'kinds',
        allowed: [...EDGE_KINDS],
      });
      return;
    }
  }
  const limit = params.has('limit') ? Number(params.get('limit')) : 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    sendV1Error(res, 400, 'invalid-parameter', 'limit must be an integer 1-100', {
      field: 'limit',
    });
    return;
  }
  const id = resolveNodeId(loaded, rawId);
  if (!id) {
    sendV1Error(res, 404, 'not-found', `node not found: ${rawId}`);
    return;
  }
  const result = graphNeighbors(loaded, id, { depth, kinds, limit });
  send(res, 200, { usage: USAGE.graph, ...result });
}

function serveGraphPath(state: any, params: URLSearchParams, res: any) {
  const loaded = loadStateGraph(state);
  if (!loaded) {
    sendV1Error(res, 503, 'index-not-ready', 'concept map not available');
    return;
  }
  const fromRaw = params.get('from');
  const toRaw = params.get('to');
  if (!fromRaw || !toRaw) {
    sendV1Error(res, 400, 'invalid-parameter', 'from and to query parameters are required');
    return;
  }
  const maxHops = params.has('max-hops') ? Number(params.get('max-hops')) : 3;
  if (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > 4) {
    sendV1Error(res, 400, 'invalid-parameter', 'max-hops must be an integer 1-4', {
      field: 'max-hops',
    });
    return;
  }
  const limit = params.has('limit') ? Number(params.get('limit')) : 1;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5) {
    sendV1Error(res, 400, 'invalid-parameter', 'limit must be an integer 1-5', { field: 'limit' });
    return;
  }
  const from = resolveNodeId(loaded, fromRaw);
  const to = resolveNodeId(loaded, toRaw);
  if (!from || !to) {
    sendV1Error(res, 404, 'not-found', `node not found: ${!from ? fromRaw : toRaw}`);
    return;
  }
  const result = graphPath(loaded, from, to, maxHops, limit);
  send(res, 200, { usage: USAGE.graph, ...result });
}

// ---- WI8 traceability query internals (design §3) ----
//
// The canonical /r/ operations and the /v1/traceability/* adapters call THESE helpers —
// the adapters own only path/query parsing and error translation, never derivation
// logic (plan invariant: "no independent derivation logic"). All of them wrap the WI7
// `traceabilityChain` exports; no logic moves into or out of `traceability.ts`.

/** Unknown requirement id — traceabilityChain's single error case, translated once at
 *  the transport boundary: /r/ → RpcError(notFound), /v1 → 404 not-found, MCP (WI12) →
 *  tool error. Exported so every transport face catches the same class. */
export class TraceabilityRequirementNotFound extends Error {}

export async function traceabilityRequirementData(
  state: any,
  requirementId: string,
): Promise<TraceabilityChainResult> {
  const ko = state.koStoreFor();
  // Absent store: the requirement cannot exist anywhere, so the id is truly unknown —
  // the ONE honest error case, not a fabricated empty chain.
  if (!ko || !ko.get(requirementId)) throw new TraceabilityRequirementNotFound(requirementId);
  return traceabilityChain(ko, requirementId);
}

// ---- T1 requirementKey query core (requirements-traceability design §2.2(5)) ----
//
// `KnowledgeQueryApi__traceability` accepts EXACTLY ONE of requirementId (the frozen
// by-version lookup above) or requirementKey (resolved through the shared T1 resolver in
// traceability.ts). Errors are canonical: invalid-parameter (both/neither, or a
// syntactically invalid key), doc.not-found (no candidate; a non-accepted record adds
// `errors.state: "no-accepted-version"`), and the registered ambiguous-key conflict code
// carrying `errors.candidates[]` (UTF-8 sorted) + `errors.reason`.
export const AMBIGUOUS_KEY_ERROR = RPC_ERRORS.ambiguousKey;

export interface TraceabilityRequirementQuery {
  requirementId?: string;
  requirementKey?: string;
}

export async function traceabilityRequirementQueryData(
  state: any,
  params: TraceabilityRequirementQuery,
): Promise<TraceabilityChainResult> {
  const id = params.requirementId?.trim();
  const key = params.requirementKey?.trim();
  if ((id !== undefined && id !== '' && key !== undefined && key !== '') || !id && !key)
    throw new RpcError(RPC_ERRORS.invalidParameter, 'exactly one of requirementId or requirementKey is required', {
      field: 'requirementId/requirementKey',
    });
  if (!koStorePresent(state)) throw new TraceabilityRequirementNotFound(id ?? key!);
  const ko = state.koStoreFor();
  if (id) return traceabilityRequirementData(state, id);
  // validate the key syntax up front (design: "其他参数错误沿用既有约定") — a `vfs:...`
  // string is syntactically valid and resolves as no-candidate/not-found downstream
  try {
    validateLogicalKey(key!);
  } catch {
    throw new RpcError(RPC_ERRORS.invalidParameter, `invalid requirementKey: ${key}`, {
      field: 'requirementKey',
    });
  }
  const resolution = resolveRequirementVersion(ko, key!);
  if (resolution.state === 'logical-key-conflict')
    throw new RpcError(
      RPC_ERRORS.ambiguousKey,
      `requirementKey '${key}' is ambiguous: ${resolution.reason}`,
      { candidates: resolution.candidates, reason: resolution.reason },
    );
  if (resolution.state === 'resolved')
    return traceabilityChain(ko, resolution.requirementId!);
  const nonAccepted = ko
    .list({ type: 'requirement' })
    .some((o: KnowledgeObject) => o.logicalKey === key);
  throw new RpcError(
    RPC_ERRORS.notFound,
    nonAccepted ? `no accepted version for requirementKey: ${key}` : `requirementKey not found: ${key}`,
    nonAccepted ? { state: 'no-accepted-version' } : undefined,
  );
}

/** Present-and-openable ko store check shared by the T1 query paths. */
function koStorePresent(state: any): boolean {
  const ko = state.koStoreFor();
  return ko != null;
}


/** Validate the flat optional `kind` against the WI7 closed union. `stale-anchor`
 *  (design §3's wording) is deliberately not accepted; the union is the contract. */
function validateGapKind(raw: unknown): TraceabilityGapKind | null {
  const kind = textValue(raw).trim();
  if (!kind) return null;
  if (!(TRACEABILITY_GAP_KINDS as readonly string[]).includes(kind))
    throw new RpcError(RPC_ERRORS.invalidParameter, `unknown gap kind: ${kind}`, {
      field: 'kind',
      allowed: [...TRACEABILITY_GAP_KINDS],
    });
  return kind as TraceabilityGapKind;
}

export interface TraceabilityRequirementRow {
  requirementId: string;
  /** present exactly when the row represents a keyed group's accepted vertex (T1) */
  requirementKey?: string;
  versionState: string;
  coverage: { implemented: boolean; verified: boolean };
  gaps: TraceabilityGapType[];
  fingerprintState: string;
  /** T3 (requirements-traceability design §5.3(5)): derived by this WI — see
   *  traceability.confirmation.state for the full derivation inputs */
  reviewState: string;
  /** equals `confirmation.state` of the row's requirement (T3 §5.3(5)) */
  confirmationState: string;
}

export interface TraceabilityKeyConflict {
  logicalKey: string;
  candidateIds: string[];
  reason: 'multiple-accepted-vertices' | 'supersedes-cycle';
}

export interface TraceabilityUnresolvedKey {
  logicalKey: string;
  state: 'no-accepted-version';
  objectIds: string[];
}

export async function traceabilityGapsData(
  state: any,
  kind: TraceabilityGapKind | null,
): Promise<{
  requirements: TraceabilityRequirementRow[];
  total: number;
  kinds: readonly string[];
  conflicts: TraceabilityKeyConflict[];
  unresolvedKeys: TraceabilityUnresolvedKey[];
}> {
  const ko = state.koStoreFor();
  const requirements: TraceabilityRequirementRow[] = [];
  const conflicts: TraceabilityKeyConflict[] = [];
  const unresolvedKeys: TraceabilityUnresolvedKey[] = [];
  if (ko) {
    const all = ko.list({ type: 'requirement' });
    // T1 rowset (requirements-traceability design §2.2(6)): keyed groups collapse to
    // their uniquely resolved accepted vertex (one row); conflict groups and
    // no-accepted-version keys surface in the dedicated top-level channels, never as a
    // tiebroken row; key-less requirements keep the baseline one-row-per-object shape;
    // accepted historical (non-current) versions are excluded from the rowset.
    const keyed = new Map<string, typeof all>();
    const unkeyed: typeof all = [];
    for (const obj of all) {
      if (obj.logicalKey) {
        const group = keyed.get(obj.logicalKey) ?? [];
        group.push(obj);
        keyed.set(obj.logicalKey, group);
      } else unkeyed.push(obj);
    }
    const rowFor = async (
      obj: (typeof all)[number],
      requirementKey?: string,
    ): Promise<TraceabilityRequirementRow | null> => {
      const chain = await traceabilityChain(ko, obj.id);
      const gaps = kind ? chain.gaps.filter((g) => g.kind === kind) : chain.gaps;
      if (kind && !gaps.length) return null; // kind-filtered report: only matching rows
      return {
        requirementId: obj.id,
        ...(requirementKey !== undefined ? { requirementKey } : {}),
        versionState: chain.versionState,
        coverage: chain.coverage,
        gaps,
        fingerprintState: chain.fingerprintState,
        reviewState: chain.reviewState,
        confirmationState: chain.confirmation.state,
      };
    };
    for (const [logicalKey, group] of [...keyed.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const resolution = resolveRequirementVersion(ko, logicalKey);
      if (resolution.state === 'resolved') {
        const vertex = group.find((o: KnowledgeObject) => o.id === resolution.requirementId)!;
        const row = await rowFor(vertex, logicalKey);
        if (row) requirements.push(row);
      } else if (resolution.state === 'logical-key-conflict') {
        conflicts.push({
          logicalKey,
          candidateIds: resolution.candidates!,
          reason: resolution.reason!,
        });
      } else if (resolution.state === 'no-accepted-version') {
        unresolvedKeys.push({
          logicalKey,
          state: 'no-accepted-version',
          objectIds: group.map((o: KnowledgeObject) => o.id).sort(),
        });
      }
      // state 'not-found' cannot occur for a group read from the store
    }
    for (const obj of unkeyed) {
      const row = await rowFor(obj);
      if (row) requirements.push(row);
    }
  }
  requirements.sort((a, b) => (a.requirementId < b.requirementId ? -1 : 1));
  conflicts.sort((a, b) => (a.logicalKey < b.logicalKey ? -1 : 1));
  unresolvedKeys.sort((a, b) => (a.logicalKey < b.logicalKey ? -1 : 1));
  return {
    requirements,
    total: requirements.length,
    kinds: [...TRACEABILITY_GAP_KINDS],
    conflicts,
    unresolvedKeys,
  };
}

export async function symbolTraceData(
  state: any,
  ref: string,
  opts: {
    nopCodeResolver?: NopCodeResolver | null;
    resourcePathResolver?: ResourcePathResolver | null;
  } = {},
): Promise<{
  ref: string;
  objects: unknown[];
  total: number;
  fingerprintState: string;
  gaps: TraceabilityGapType[];
}> {
  const ko = state.koStoreFor();
  const resolver = opts.nopCodeResolver ?? null;
  const resourcePathResolver = opts.resourcePathResolver ?? null;
  const objects: Record<string, unknown>[] = [];
  const gaps: TraceabilityGapType[] = [];
  const storedAnchorStates: string[] = [];
  if (ko) {
    // incoming typed links that point at the ref (resolved or not — both are facts)
    for (const src of ko.list({ linkTarget: ref })) {
      for (const link of src.links) {
        if (link.to !== ref) continue;
        objects.push({
          id: src.id,
          type: src.type,
          title: src.title,
          leg: link.type,
          direction: 'incoming',
          resolved: link.resolved,
          ...(link.evidence ? { evidence: link.evidence } : {}),
        });
      }
    }
    // stored anchors carrying the ref (the anchor-side reverse lookup). T8: resolved
    // through the same pair of seams as traceabilityChain — a stored anchor is never
    // unconditionally `resolved: true` anymore; `vfs:` anchors are no longer silently
    // mapped onto the nop-code leg.
    for (const src of ko.listByAnchorRef(ref)) {
      const anchorResult = await ko.resolveAnchors(src.id, { resolver, resourcePathResolver });
      const resolution = anchorResult.resolutions.find((r: { ref: string }) => r.ref === ref);
      if (!resolution) continue;
      const anchorLeg = `${resolution.kind}-anchor` as `${AnchorKind}-anchor`;
      objects.push({
        id: src.id,
        type: src.type,
        title: src.title,
        leg: anchorLeg,
        direction: 'stored-anchor',
        resolved: resolution.status !== 'unresolved',
        anchorKind: resolution.kind,
        anchorStatus: resolution.status,
        reason: resolution.reason,
      });
      storedAnchorStates.push(resolution.fingerprintState);
      if (resolution.status === 'unresolved') {
        gaps.push({
          kind: 'unresolved-link',
          leg: anchorLeg,
          expectedTarget: anchorLeg,
          reason: resolution.reason,
          ref,
        });
      } else if (resolution.status === 'degraded') {
        gaps.push({
          kind: 'degraded-anchor',
          leg: anchorLeg,
          expectedTarget: anchorLeg,
          reason: resolution.reason,
          ref,
        });
      }
      // stale produces no gap, but anchorStatus + the aggregated fingerprintState
      // report it honestly.
    }
  }
  // Aggregate over the REAL stored-anchor resolutions (`stale > matched > absent`,
  // WI6/T8 semantics); no stored anchor for this ref → the honest `absent`.
  return {
    ref,
    objects,
    total: objects.length,
    fingerprintState: aggregateFingerprintState(storedAnchorStates as any),
    gaps,
  };
}

function sendTraceabilityV1Error(res: any, e: unknown): void {
  // Thin translation of the canonical error onto the /v1 taxonomy — same mapping rule
  // as serveGraphNeighbors (400 invalid-parameter with {field,allowed}, 404 not-found).
  // T1: the ambiguous-key conflict maps to HTTP 409 with the full registered nop code.
  if (e instanceof TraceabilityRequirementNotFound) {
    sendV1Error(res, 404, 'not-found', `requirement not found: ${e.message}`);
    return;
  }
  if (e instanceof RpcError && e.code === RPC_ERRORS.ambiguousKey) {
    sendV1Error(res, 409, RPC_ERRORS.ambiguousKey, e.message, e.detail);
    return;
  }
  if (e instanceof RpcError) {
    sendV1Error(
      res,
      rpcHttpStatus(e.code),
      e.code === RPC_ERRORS.notFound ? 'not-found' : 'invalid-parameter',
      e.message,
      e.detail,
    );
    return;
  }
  sendV1Error(res, 500, 'internal-error', 'internal error');
}

/** T1 `/v1/traceability/requirement` GET query adapter (design §2.2(5)): query params
 *  `requirementId?`/`requirementKey?`, exactly one; conflict → 409, parameter errors →
 *  400, unknown/no-accepted → 404. The frozen `/{id}` adapter above stays untouched. */
function serveTraceabilityRequirementQueryAdapter(
  state: any,
  params: URLSearchParams,
  res: any,
): void {
  traceabilityRequirementQueryData(state, {
    ...(params.get('requirementId') !== null ? { requirementId: params.get('requirementId')! } : {}),
    ...(params.get('requirementKey') !== null ? { requirementKey: params.get('requirementKey')! } : {}),
  }).then(
    (data) => {
      send(res, 200, { usage: USAGE.traceability, ...data });
    },
    (e: unknown) => {
      sendTraceabilityV1Error(res, e);
    },
  );
}

function serveTraceabilityRequirementAdapter(state: any, id: string, res: any): void {
  if (!id.trim()) {
    sendV1Error(res, 400, 'invalid-parameter', 'requirement id path parameter is required', {
      field: 'requirementId',
    });
    return;
  }
  traceabilityRequirementData(state, id.trim()).then(
    (data) => {
      send(res, 200, { usage: USAGE.traceability, ...data });
    },
    (e: unknown) => {
      sendTraceabilityV1Error(res, e);
    },
  );
}

function serveTraceabilityGapsAdapter(state: any, params: URLSearchParams, res: any): void {
  try {
    const kind = validateGapKind(params.get('kind'));
    traceabilityGapsData(state, kind).then(
      (data) => {
        send(res, 200, { usage: USAGE.traceability, ...data });
      },
      (e: unknown) => {
        sendTraceabilityV1Error(res, e);
      },
    );
  } catch (e) {
    sendTraceabilityV1Error(res, e);
  }
}

function serveTraceabilitySymbolAdapter(state: any, ref: string, res: any): void {
  if (!ref.trim()) {
    sendV1Error(res, 400, 'invalid-parameter', 'ref path parameter is required', { field: 'ref' });
    return;
  }
  symbolTraceData(state, ref.trim()).then((data) => {
    send(res, 200, { usage: USAGE.traceability, ...data });
  });
}

// ---- T4 impact analysis (requirements-traceability design §5.5) -----------------
//
// Thin wrapper over `impactAnalysisFor` shared by the canonical /r/ operation, the
// /v1/traceability/impact adapter and the MCP tool — the derivation never moves into a
// transport face. Parameter errors translate to the registered
// `nop.err.kq.search.invalid-parameter` code with the offending `field`.

export interface ImpactAnalysisRequest {
  refs: unknown;
  depth?: unknown;
}

export async function impactAnalysisData(
  state: any,
  params: ImpactAnalysisRequest,
  opts: {
    nopCodeResolver?: NopCodeResolver | null;
    resourcePathResolver?: ResourcePathResolver | null;
  } = {},
) {
  try {
    return await impactAnalysisFor(state.koStoreFor(), params, {
      resolver: opts.nopCodeResolver ?? null,
      resourcePathResolver: opts.resourcePathResolver ?? null,
    });
  } catch (e) {
    if (e instanceof ImpactParameterError)
      throw new RpcError(RPC_ERRORS.invalidParameter, e.message, { field: e.field });
    throw e;
  }
}

/** T4 `/v1/traceability/impact` GET adapter: repeated `refs` query params (explode
 *  form — each ref independently percent-encoded, decoded exactly once by
 *  URLSearchParams) + optional `depth`. Parameter errors → 400, honest envelope → 200. */
function serveTraceabilityImpactAdapter(state: any, params: URLSearchParams, res: any): void {
  impactAnalysisData(state, { refs: params.getAll('refs'), depth: params.get('depth') ?? undefined }).then(
    (data) => {
      send(res, 200, { usage: USAGE.traceability, ...data });
    },
    (e: unknown) => {
      sendTraceabilityV1Error(res, e);
    },
  );
}

// ---- M-K6 model checks (canonical + /v1 adapter internals) ----
//
// Derivation lives in src/check-results.ts; the transport faces only parse flat filters
// (tool/status/model). An absent ko store, an un-ingested tool, or a status nothing holds
// is the honest empty envelope (checks: [], total: 0), never an error (contract:
// docs/design/model-check-ingestion.md — no enum gate on `status` at query time).

export function parseModelCheckArgs(query: any, body: any): ModelCheckFilters {
  const pick = (k: string) => {
    const v = body?.[k] ?? query?.[k];
    const s = v === undefined || v === null ? '' : String(v).trim();
    return s === '' ? undefined : s;
  };
  const filters: ModelCheckFilters = {};
  const tool = pick('tool');
  const status = pick('status');
  const model = pick('model');
  if (tool) filters.tool = tool;
  if (status) filters.status = status;
  if (model) filters.model = model;
  return filters;
}

export function modelChecksData(state: any, filters: ModelCheckFilters = {}) {
  return modelChecksFor(state.koStoreFor(), filters);
}

function serveModelChecksAdapter(state: any, params: URLSearchParams, res: any): void {
  const q: Record<string, string> = {};
  for (const [k, v] of params) q[k] = v;
  send(res, 200, {
    usage: USAGE.modelChecks,
    ...modelChecksData(state, parseModelCheckArgs(q, null)),
  });
}

// ---- M3-WI9 derived knowledge (canonical + /v1 adapter internals) ----
//
// Derivation lives in src/derived-knowledge.ts; the transport faces only parse flat
// filters (epistemic/channel/kind/subject/scope). An absent ko store is the honest empty
// envelope, never an error (contract: docs/design/knowledge-surface-epistemics.md §5).

export function parseDerivedKnowledgeArgs(query: any, body: any): DerivedKnowledgeFilters {
  const pick = (k: string) => {
    const v = body?.[k] ?? query?.[k];
    const s = v === undefined || v === null ? '' : String(v).trim();
    return s === '' ? undefined : s;
  };
  const filters: DerivedKnowledgeFilters = {};
  const epistemic = pick('epistemic');
  const channel = pick('channel');
  const kind = pick('kind');
  const subject = pick('subject');
  const scope = pick('scope');
  if (epistemic) filters.epistemic = epistemic;
  if (channel) filters.channel = channel;
  if (kind) filters.kind = kind;
  if (subject) filters.subject = subject;
  if (scope) filters.scope = scope;
  return filters;
}

export function derivedKnowledgeData(state: any, filters: DerivedKnowledgeFilters = {}) {
  return derivedKnowledgeFor(state.koStoreFor(), filters);
}

function serveDerivedKnowledgeAdapter(state: any, params: URLSearchParams, res: any): void {
  const q: Record<string, string> = {};
  for (const [k, v] of params) q[k] = v;
  send(res, 200, {
    usage: USAGE.derivedKnowledge,
    ...derivedKnowledgeData(state, parseDerivedKnowledgeArgs(q, null)),
  });
}

// sanitized effective-config summary for the console service card (§9.2): adapter/model
// and tuning parameters only — endpoints are never echoed.
function sanitizedConfig(config: any) {
  return {
    corpus: config.corpus,
    fts_tokenizer: config.index?.['fts-tokenizer'],
    max_chunk_chars: config.index?.['max-chunk-chars'],
    embedding: { adapter: config.embedding?.adapter, model: config.embedding?.model || null },
    search: {
      rrf_k: config.search?.['rrf-k'],
      weights: config.search?.weights,
      candidate_factor: config.search?.['candidate-factor'],
      mmr_lambda: config.search?.['mmr-lambda'],
      rerank_adapter: config.search?.rerank?.adapter,
    },
  };
}

// read-only chapter text (§9.4): walk-contract gate (S5 done) + the file must live in
// the doc's split/chapters/ (no traversal).
async function serveChapter(state: any, params: any, res: any) {
  const doc = String(params.get('doc') || '');
  const file = String(params.get('file') || '');
  if (!doc || !file) {
    send(res, 400, { error: 'doc and file query parameters are required' });
    return;
  }
  // doc-level traversal guard, same contract as serveDocStructure: the file-level check
  // alone is defense-in-depth theater — path.join normalizes '..' by APPLYING it, so
  // doc='../..' escapes the corpus before the startsWith check runs (2026-10-19 audit P2-1).
  if (doc.includes('..')) {
    send(res, 400, { error: 'doc must not contain ..' });
    return;
  }
  if (file.includes('/') || file.includes('..') || !file.endsWith('.md')) {
    send(res, 403, { error: 'file must be a chapter file name' });
    return;
  }
  const corpus = resolveCorpus(state.config, state.root);
  const docDir = path.join(corpus, ...doc.split('/'));
  const stateYaml = await readState(docDir);
  if (!stateYaml || !isS5Done(stateYaml)) {
    send(res, 404, { error: `doc not found or not ready: ${doc}` });
    return;
  }
  const filePath = path.join(docDir, 'split', 'chapters', file);
  if (
    !filePath.startsWith(path.join(docDir, 'split', 'chapters') + path.sep) ||
    !existsSync(filePath)
  ) {
    send(res, 404, { error: `chapter not found: ${file}` });
    return;
  }
  const text = await readFsFile(filePath, 'utf8');
  let title = null;
  let summary = null;
  let pages = null;
  try {
    const yamlText = await readFsFile(filePath.replace(/\.md$/, '.yaml'), 'utf8');
    const yaml = createRequire(import.meta.url)('js-yaml');
    const side = yaml.load(yamlText);
    title = side?.title ?? null;
    summary = side?.summary ?? null;
    pages = side?.source?.pages ?? null;
  } catch {
    /* sidecar optional */
  }
  send(res, 200, {
    usage: USAGE.chapter,
    doc,
    chapter_file: file,
    title,
    summary,
    pages,
    chars: text.length,
    text,
  });
}

// read-only document structure (breadcrumb navigation): S5-done gate, then the chapter
// list from the analyzed/ sidecars (source of truth, same contract face as /chapter)
// joined with per-chapter index coverage from the store.
async function serveDocStructure(state: any, params: any, res: any) {
  const doc = String(params.get('doc') || '');
  if (!doc || doc.includes('..')) {
    send(res, 400, { error: 'doc query parameter is required' });
    return;
  }
  const corpus = resolveCorpus(state.config, state.root);
  const docDir = path.join(corpus, ...doc.split('/'));
  const stateYaml = await readState(docDir);
  if (!stateYaml || !isS5Done(stateYaml)) {
    send(res, 404, { error: `doc not found or not ready: ${doc}` });
    return;
  }

  const chDir = path.join(docDir, 'split', 'chapters');
  const yaml = createRequire(import.meta.url)('js-yaml');
  const chapters: any[] = [];
  if (existsSync(chDir)) {
    const { readdir } = await import('node:fs/promises');
    const files = (await readdir(chDir)).filter((f) => f.endsWith('.yaml')).sort();
    for (const sidecarFile of files) {
      try {
        const side = yaml.load(await readFsFile(path.join(chDir, sidecarFile), 'utf8'));
        if (!side) continue;
        const images = Array.isArray(side.images) ? side.images : [];
        chapters.push({
          file: String(side.file || sidecarFile.replace(/\.yaml$/, '.md')),
          seq: Number(side.seq) || null,
          title: String(side.title || ''),
          summary: String(side.summary || ''),
          pages: side.source?.pages ?? null,
          keywords: Array.isArray(side.keywords) ? side.keywords.map(String) : [],
          converted_images: images.filter((i: any) => i?.action === 'converted').length,
          truncated: Boolean(side.truncated),
        });
      } catch {
        /* unreadable sidecar: skip chapter */
      }
    }
  }

  // index coverage side (store is opened read-only by the service)
  const indexed = state.store ? Boolean(state.store.getDoc(doc)) : false;
  const byChapter = new Map();
  if (indexed) {
    for (const row of state.store.db
      .prepare(
        'SELECT chapter_file, kind, COUNT(*) n FROM chunks WHERE doc = ? GROUP BY chapter_file, kind',
      )
      .all(doc)) {
      const cur = byChapter.get(row.chapter_file) || { chunks: 0, image_text: 0 };
      cur.chunks += row.n;
      if (row.kind === 'image-text') cur.image_text += row.n;
      byChapter.set(row.chapter_file, cur);
    }
  }
  for (const ch of chapters) {
    const cov = byChapter.get(ch.file);
    ch.chunks = cov ? cov.chunks : indexed ? 0 : null;
    ch.image_text_chunks = cov ? cov.image_text : indexed ? 0 : null;
  }

  let docClass = null;
  try {
    const c = yaml.load(await readFsFile(path.join(docDir, 'classify.yaml'), 'utf8'));
    docClass = c?.['doc-class'] ?? null;
  } catch {
    /* classify optional */
  }

  send(res, 200, {
    usage: USAGE.docStructure,
    doc,
    class: docClass,
    indexed,
    chapter_count: chapters.length,
    chapters,
  });
}

// GET /docs — list indexed documents with light filters (org/system/class/q + paging).
// Source of truth is the docs table (what is searchable); org/system are the 1st/2nd
// target path segments. Bounded response: summaries are NOT included here — the chapter
// map endpoint (/docs/{target}) is where per-chapter summaries live.
function serveDocList(state: any, params: URLSearchParams) {
  if (!state.store) throw new FilterError('index not built; run index.ts first');
  const limitRaw = Number(params.get('limit') ?? 100);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.trunc(limitRaw))) : 100;
  const offsetRaw = Number(params.get('offset') ?? 0);
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.trunc(offsetRaw) : 0;
  const org = params.get('org');
  const system = params.get('system');
  const cls = params.get('class');
  if (cls && !['A', 'B', 'C', 'D', 'E'].includes(cls)) {
    throw new FilterError(`class must be A|B|C|D|E, got ${cls}`);
  }
  const q = params.get('q');

  let rows = state.store.listDocs() as Array<{
    target: string;
    class: string | null;
    chunk_count: number | null;
    indexed_at: number | null;
  }>;
  const match = (t: string, clsVal: string | null): boolean => {
    if (org && !(t === org || t.startsWith(`${org}/`))) return false;
    if (system) {
      const segs = t.split('/');
      if (!(segs[1] === system || t.includes(`/${system}/`))) return false;
    }
    if (cls && clsVal !== cls) return false;
    if (q && !t.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  };
  rows = rows.filter((r) => match(r.target, r.class));
  const total = rows.length;
  const docs = rows.slice(offset, offset + limit).map((r) => {
    const segs = r.target.split('/');
    return {
      target: r.target,
      org: segs[0] ?? null,
      system: segs[1] ?? null,
      class: r.class,
      chunks: r.chunk_count,
      indexed_at: r.indexed_at,
    };
  });
  return { usage: USAGE.docs, total, limit, offset, docs };
}

function readJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: any[] = [];
    req.on('data', (c: any) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new FilterError('request body exceeds 1MB'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new FilterError('request body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

export async function startHttpServer(
  state: any,
  {
    port,
    host = '127.0.0.1',
    baselinePath = null,
    reindexRunner = null,
  }: { port: number; host?: string; baselinePath?: string | null; reindexRunner?: any },
) {
  const handler = createRequestHandler(state, { baselinePath, reindexRunner });
  const server = createServer((req, res) => {
    // handler covers its routes' own try/catch, but any escape (e.g. the /mcp body-read
    // promise rejecting when a client aborts mid-upload) must not become an
    // unhandledRejection — Node's default since 15 is to crash the process, which turns
    // one aborted request into full-service DoS (2026-10-19 audit P2-2).
    void handler(req, res).catch((err: unknown) => {
      try {
        state.log?.(
          `http: request handler escaped: ${err instanceof Error ? err.message : String(err)}`,
        );
      } catch {
        /* logging must not throw */
      }
      try {
        if (!res.headersSent) send(res, 500, { error: 'internal error' });
        else res.destroy();
      } catch {
        /* socket already gone */
      }
    });
  });
  await new Promise((resolve) => server.listen(port, host, resolve as () => void));
  return server;
}
