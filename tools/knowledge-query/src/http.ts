// src/http.ts — REST surface: /search, /health, /stats, /chapter, /doc-structure,
// /baseline, plus the opt-in /admin/reindex control (see createReindexJob for why the
// console gained a write path and what guards it).
// Plain node:http, no framework (S0 zero-heavy-deps red line). The query process opens the
// index read-only: search never writes, and a reindex run happens in a child process that
// is reloaded into this one on success (freshness walk caches 60s in-process).

import { DatabaseSync } from 'node:sqlite';
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { readFile as readFsFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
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
  resolveNodeId,
  EDGE_KINDS,
  type LoadedGraph,
} from './graph.ts';
import { createEmbedder, probeEmbedder } from './embed.ts';
import { CHUNK_KINDS } from './kinds.ts';
import { walkDocs, readState, isS5Done } from './walk.ts';
import { apiCatalog, USAGE } from './api-catalog.ts';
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
import { buildOpenApiDocument } from './openapi.ts';
import { bearerFrom, corsHeadersFor, RateLimiter } from './auth.ts';
import { createMcpHandler } from './mcp.ts';

const MAX_BODY_BYTES = 1024 * 1024;
const WALK_CACHE_MS = 60_000;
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
    for (const db of [this.store, ...this.supersededStores]) {
      try {
        db?.close();
      } catch {
        /* idempotent */
      }
    }
    this.supersededStores = [];
    if (this.jobDb) {
      this.jobDb.close();
      this.jobDb = null; // idempotent close (tests close twice)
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
) {
  const { state: result, engine } = await runDeepsearchEngine(
    { question: parsed.question, filter: parsed.filter, options: parsed.options },
    {
      store: state.store,
      embedder: state.embedder,
      // preset dial (deployment design §2.4): materialized per request into a config
      // clone — explicit options already won inside withDeepsearchPreset
      config: withDeepsearchPreset(state.config, parsed.preset ?? null, parsed.options ?? null),
      llm: state.deepsearch.llm,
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
function requiredScope(pathname: string): string | null {
  if (pathname.startsWith('/v1/search')) return 'search';
  if (pathname.startsWith('/v1/deepsearch')) return 'deepsearch';
  if (pathname.startsWith('/v1/graph')) return 'graph';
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
    const configuredToken = state.config.server['auth-token'];
    const authToken = typeof configuredToken === 'string' ? configuredToken.trim() : '';
    const tokenEntries = Array.isArray(state.config.server['auth-tokens'])
      ? state.config.server['auth-tokens']
      : [];
    if (
      (authToken || tokenEntries.length) &&
      url.pathname !== '/health' &&
      !url.pathname.startsWith('/assets')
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
      const entry = tokenEntries.find((e: any) => constEq(String(e.token ?? ''), bearer));
      if (!entry && !(authToken && constEq(authToken, bearer))) {
        if (url.pathname.startsWith('/v1/')) {
          sendV1Error(res, 401, 'auth-required', 'missing or invalid bearer token');
        } else {
          send(res, 401, { error: 'missing or invalid bearer token' });
        }
        return;
      }
      if (entry && url.pathname.startsWith('/v1/')) {
        const required = requiredScope(url.pathname);
        if (required && !(entry.scopes as string[]).includes(required)) {
          sendV1Error(res, 403, 'permission-denied', `token lacks the '${required}' scope`, {
            scope: required,
          });
          return;
        }
      }
      identity = bearer || identity;
      state.authedIdentity = bearer || identity;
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
      send(res, 200, buildOpenApiDocument());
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
