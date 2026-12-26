// src/deepsearch/jobs.ts — taskified deepsearch runs (design §7/§8): an in-process job
// registry with the §3 event vocabulary, slot-gate admission, AbortController
// cancellation, and (WI-DS5) write-through persistence into the job DB plus the two
// resume paths:
//   clarify resume   — the process-local langgraph thread continues via Command({resume});
//                      works only while the process lives (decision ledger #7).
//   restart replay   — an 'interrupted' job replays from START: deterministic nodes
//                      re-run, LLM calls are answered from the (node, round, callIndex,
//                      promptSha256) journal at zero cost.
// The engine runner / deps factory / langgraph-run factory are injected: this module
// stays ignorant of store/embedder wiring (the HTTP layer owns those handles).

import type { DeepsearchState } from './state.ts';
import type { LlmJournal, LlmJournalRecord } from './kernel.ts';
import type { KernelDeps } from './nodes.ts';
import type { JobGate } from './concurrency.ts';
import type { DeepsearchInput } from './sequential.ts';
import type { LanggraphRun } from './graph.ts';
import path from 'node:path';
import { deriveIndexBuildId, type JobDb } from './jobdb.ts';
import { coverageGaps } from './state.ts';
import { redact } from '../log.ts';
import { writeFileSync, mkdirSync } from 'node:fs';

export type JobStatus =
  'queued' | 'running' | 'clarify' | 'done' | 'error' | 'cancelled' | 'interrupted';

export interface JobEvent {
  at: number;
  event: string;
  payload: Record<string, unknown>;
}

const EVENT_RING_LIMIT = 500; // design §7: GET /events keeps the last 500

export interface DeepsearchJob {
  id: string;
  status: JobStatus;
  q: string;
  filter: unknown;
  options: DeepsearchInput['options'];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  events: JobEvent[];
  result: Record<string, unknown> | null;
  error: string | null;
  indexBuildId: string | null;
  controller: AbortController;
}

export interface JobRunnerDeps {
  store: any;
  embedder: any;
  config: any;
  llm: unknown;
  vectors?: Map<number, Float32Array> | null;
  llmGate?: KernelDeps['llmGate'];
}

export interface RunFactories {
  runEngine: (input: DeepsearchInput, deps: KernelDeps) => Promise<DeepsearchState>;
  // clarify runs need the PROCESS-LOCAL langgraph thread (interrupt/Command resume)
  startLanggraphRun: (input: DeepsearchInput, deps: KernelDeps) => LanggraphRun;
  buildDeps: (job: DeepsearchJob) => JobRunnerDeps;
  // audit trail dir for decisions/deepsearch-<id>.yaml (§10.4); null disables
  decisionsDir?: string | null;
  // secret values redacted from events + audit files (the configured api-key)
  secrets?: string[];
}

export class JobManager {
  private jobs = new Map<string, DeepsearchJob>();
  private seq = 0;
  private readonly gate: JobGate;
  private readonly factories: RunFactories;
  private readonly log: (...m: string[]) => void;
  private readonly jobDb: JobDb | null;
  private readonly clarifyHandles = new Map<string, LanggraphRun>();
  private suspiciousEvidence = 0;
  // per-job per-(node,round) attempt counter. MUST be keyed by job id: with
  // `max-jobs: 2` two jobs interleave calls on the same node:round, and a manager-wide
  // counter gives job A indexes 1,3,5… — replay then looks up 2 and misses, re-sending
  // LLM calls (including in-flight-unknown ones the journal exists to never repeat)
  // (2026-10-19 audit P2-3).
  private callCounters = new Map<string, Map<string, number>>();
  /** terminal jobs kept for late polls (audit P3-3 eviction) */
  private static MAX_SETTLED_JOBS = 100;

  private readonly decisionsDir: string | null;
  private readonly secrets: string[];

  constructor(
    gate: JobGate,
    factories: RunFactories,
    log: (...m: string[]) => void = () => {},
    jobDb: JobDb | null = null,
  ) {
    this.gate = gate;
    this.factories = factories;
    this.log = log;
    this.jobDb = jobDb;
    this.decisionsDir = factories.decisionsDir ?? null;
    this.secrets = factories.secrets ?? [];
  }

  get stats() {
    let running = 0;
    let done = 0;
    for (const j of this.jobs.values()) {
      if (j.status === 'running' || j.status === 'queued' || j.status === 'clarify') running += 1;
      else done += 1;
    }
    return {
      ...this.gate.stats,
      jobsRunning: running,
      jobsDone: done,
      jobsKnown: this.jobs.size,
      suspiciousEvidence: this.suspiciousEvidence,
    };
  }

  get(id: string): DeepsearchJob | null {
    return this.jobs.get(id) ?? null;
  }

  // Boot recovery (WI-DS5): nothing survives a restart except the DB rows. Anything not
  // terminal becomes 'interrupted' — clarify threads are gone (MemorySaver is in-process)
  // and resuming them replays from START.
  recoverFromDb(): number {
    if (!this.jobDb) return 0;
    const ids = this.jobDb.activeJobIds();
    for (const id of ids) this.jobDb.setStatus(id, 'interrupted');
    return ids.length;
  }

  private persist(job: DeepsearchJob): void {
    if (!this.jobDb) return;
    this.jobDb.saveJob({
      id: job.id,
      status: job.status,
      q: job.q,
      filter: job.filter,
      options: job.options,
      round: (job.result as { round?: number } | null)?.round ?? 0,
      indexBuildId: job.indexBuildId,
      events: job.events,
      result: job.result,
    });
  }

  // SSE push surface (WI-S1): listeners receive the same redacted events the ring keeps.
  // Returns an unsubscribe; terminal events clear the listener set automatically.
  subscribe(id: string, fn: (e: JobEvent) => void): () => void {
    const set = this.listeners.get(id) ?? new Set();
    set.add(fn);
    this.listeners.set(id, set);
    return () => {
      set.delete(fn);
      if (!set.size) this.listeners.delete(id);
    };
  }

  private listeners = new Map<string, Set<(e: JobEvent) => void>>();

  private emit(job: DeepsearchJob, event: string, payload: Record<string, unknown>): void {
    // events ride the redaction boundary too (§10.2: job 事件过同一 redactor)
    const redacted = JSON.parse(redact(JSON.stringify(payload), this.secrets)) as Record<
      string,
      unknown
    >;
    const entry: JobEvent = { at: Date.now(), event, payload: redacted };
    job.events.push(entry);
    const set = this.listeners.get(job.id);
    if (set) {
      for (const fn of set) {
        try {
          fn(entry);
        } catch {
          /* a dead stream must never break the job */
        }
      }
    }
    if (event === 'flags' && redacted.kind === 'suspicious-evidence') {
      this.suspiciousEvidence += 1;
    }
    if (job.events.length > EVENT_RING_LIMIT) {
      job.events.splice(0, job.events.length - EVENT_RING_LIMIT);
    }
  }

  private writeDecisionFile(job: DeepsearchJob): void {
    if (!this.decisionsDir) return;
    try {
      mkdirSync(this.decisionsDir, { recursive: true });
      const result = (job.result ?? {}) as Record<string, any>;
      const lines = [
        `# deepsearch decision record (design §10.4) - generated, redacted`,
        `id: ${job.id}`,
        `created_at: ${new Date(job.createdAt).toISOString()}`,
        `status: ${job.status}`,
        `question: ${JSON.stringify(redact(job.q, this.secrets))}`,
        `index_build_id: ${job.indexBuildId ?? 'null'}`,
        `engine_options: ${JSON.stringify(job.options ?? {})}`,
        `queries:`,
      ];
      const stats = result.stats ?? {};
      lines.push(`budget: ${JSON.stringify(stats)}`);
      lines.push(`evidence:`);
      for (const e of (result.evidence ?? []) as any[]) {
        lines.push(
          `  - { n: ${e.n}, doc: ${JSON.stringify(e.doc)}, chapter: ${JSON.stringify(e.chapter)}, pages: ${JSON.stringify(e.pages ?? [])} }`,
        );
      }
      lines.push(`citations:`);
      for (const c of (result.citations ?? []) as any[]) {
        lines.push(`  - { n: ${c.n}, verdict: ${JSON.stringify(c.verdict ?? 'unverified')} }`);
      }
      lines.push(`unsupported:`);
      for (const c of (result.unsupported ?? []) as any[]) {
        lines.push(`  - { n: ${c.n}, verdict: ${JSON.stringify(c.verdict)} }`);
      }
      lines.push(`flags: ${JSON.stringify((result.flags ?? []).map((f: any) => f.kind))}`);
      lines.push(`degraded: ${JSON.stringify(result.degraded ?? [])}`);
      lines.push(`stop_reason: ${JSON.stringify(stats.stopReason ?? null)}`);
      // no api key, no full evidence text: snippets stay in the corpus, numbered here.
      // Synchronous on purpose: the terminal status is already observable, so the audit
      // record must be on disk in the same tick (async write left an observable window
      // where the file existed but was still empty — the deepsearch-security flake).
      const file = path.join(this.decisionsDir, `deepsearch-${job.id}.yaml`);
      writeFileSync(file, redact(lines.join('\n') + '\n', this.secrets));
    } catch {
      /* audit is best effort; never break the job terminal path */
    }
  }

  // Admission through the slot gate. Returns the created job, or the 429 retry-after.
  async admit(input: {
    q: string;
    filter?: unknown;
    options?: DeepsearchInput['options'];
  }): Promise<{ job: DeepsearchJob } | { retryAfter: number }> {
    const entry = await this.gate.acquire();
    if (!entry.ok || !entry.release) return { retryAfter: entry.retryAfter ?? 5 };
    const releaseSlot: () => void = entry.release;
    this.seq += 1;
    const job: DeepsearchJob = {
      id: `ds-${Date.now().toString(36)}-${this.seq}`,
      status: 'queued',
      q: input.q,
      filter: input.filter ?? null,
      options: input.options ?? {},
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      events: [],
      result: null,
      error: null,
      indexBuildId: null,
      controller: new AbortController(),
    };
    this.jobs.set(job.id, job);
    // run asynchronously — deferred to a MACOTASK so the 202 response (and any immediate
    // poll) still observes 'queued' before the runner flips the job to 'running'
    setTimeout(() => {
      void this.run(job, releaseSlot);
    }, 0);
    return { job };
  }

  private nextCallIndex(jobId: string, node: string, round: number): number {
    let perJob = this.callCounters.get(jobId);
    if (!perJob) {
      perJob = new Map();
      this.callCounters.set(jobId, perJob);
    }
    const key = `${node}:${round}`;
    const n = (perJob.get(key) || 0) + 1;
    perJob.set(key, n);
    return n;
  }

  private buildKernelDeps(job: DeepsearchJob, journalMode: 'record' | 'replay'): KernelDeps {
    const deps = this.factories.buildDeps(job);
    return {
      store: deps.store,
      embedder: deps.embedder,
      config: deps.config,
      llm: deps.llm as KernelDeps['llm'],
      vectors: deps.vectors ?? null,
      llmGate: deps.llmGate,
      signal: job.controller.signal,
      log: this.log,
      emit: (event, payload) => {
        this.emit(job, event, payload);
        this.persist(job);
      },
      options: job.options,
      llmJournal: this.jobDb
        ? (() => {
            const db = this.jobDb;
            return {
              mode: journalMode,
              nextIndex: (node: string, round: number) => this.nextCallIndex(job.id, node, round),
              lookup: (node: string, round: number, callIndex: number) =>
                db.lookupLlmCall(job.id, node, round, callIndex),
              record: (rec: LlmJournalRecord) => {
                db.appendLlmCall({ jobId: job.id, model: null, ...rec });
              },
            } satisfies LlmJournal;
          })()
        : undefined,
    };
  }

  private projectResult(job: DeepsearchJob, state: DeepsearchState, coverageLedger = true): void {
    job.result = {
      question: state.question,
      round: state.round,
      aspects: state.aspects.map((a) => ({ id: a.id, text: a.text, covered: a.covered })),
      // WI-D1: coverage_gaps rides the same deterministic computation as the sync path
      ...(coverageLedger
        ? (() => {
            const gaps = coverageGaps(state);
            return gaps.length ? { coverage_gaps: gaps } : {};
          })()
        : {}),
      evidence: state.evidence.map((e) => ({
        n: e.n,
        doc: e.doc,
        chapter: e.chapter,
        pages: e.pages,
      })),
      answer: state.answer,
      citations: state.citations,
      unsupported: state.unsupported,
      stats: state.stats,
      flags: state.flags,
      degraded: state.degraded,
      reason: state.reason,
    };
  }

  private async run(job: DeepsearchJob, releaseSlot: () => void): Promise<void> {
    job.status = 'running';
    job.startedAt = Date.now();
    const kernelDeps = this.buildKernelDeps(job, 'record');
    job.indexBuildId = deriveIndexBuildId(kernelDeps.store);
    const clarifyRequested = job.options?.clarify === true;
    const engine = String(kernelDeps.config?.deepsearch?.engine || 'sequential');
    const useClarifyThread = clarifyRequested && engine === 'langgraph';
    this.persist(job);
    try {
      let state: DeepsearchState;
      if (useClarifyThread) {
        const handle = this.factories.startLanggraphRun(
          { question: job.q, filter: job.filter, options: job.options },
          kernelDeps,
        );
        this.clarifyHandles.set(job.id, handle);
        const out = await handle.done;
        if ((out as { __interrupt__?: unknown }).__interrupt__) {
          // the graph suspended inside clarify(): the job parks until POST .../resume.
          // The handle STAYS in clarifyHandles — resuming needs the same MemorySaver.
          job.status = 'clarify';
          job.finishedAt = null;
          this.persist(job);
          return;
        }
        state = out;
        this.clarifyHandles.delete(job.id);
      } else {
        state = await this.factories.runEngine(
          { question: job.q, filter: job.filter, options: job.options },
          kernelDeps,
        );
      }
      if (job.controller.signal.aborted) {
        // the abort landed between nodes (kernel halted with stopReason=cancelled): the
        // DELETE surface still owes the job the 'cancelled' terminal status
        job.status = 'cancelled';
        this.emit(job, 'cancelled', { stopReason: 'cancelled' });
        return;
      }
      this.projectResult(job, state, kernelDeps.config.deepsearch?.['coverage-ledger'] !== false);
      job.status = 'done';
      this.writeDecisionFile(job);
      // the kernel's own `done` event fires before the projection lands, so stream
      // subscribers get `settled` here — the authoritative terminal with result visible
      this.emit(job, 'settled', { status: 'done' });
    } catch (e) {
      const aborted = job.controller.signal.aborted || (e as { kind?: string }).kind === 'aborted';
      if (aborted) {
        job.status = 'cancelled';
        this.emit(job, 'cancelled', { stopReason: 'cancelled' });
      } else {
        job.status = 'error';
        job.error = String((e as Error).message || e).slice(0, 300);
        this.emit(job, 'error', { error: job.error });
      }
      this.writeDecisionFile(job);
      this.emit(job, 'settled', { status: job.status });
      this.clarifyHandles.delete(job.id);
      this.log(`deepsearch job ${job.id}: ${job.status}${job.error ? ` (${job.error})` : ''}`);
    } finally {
      job.finishedAt = Date.now();
      this.persist(job);
      releaseSlot();
      this.evictSettled();
    }
  }

  // Terminal jobs (with up to 500 events + full result payload each) used to live in
  // this.jobs forever (2026-10-19 audit P3-3). Keep the most recent MAX_SETTLED for
  // late polls; older state remains queryable via the job db.
  private evictSettled(): void {
    const settled = [...this.jobs.values()]
      .filter((j) => ['done', 'error', 'cancelled'].includes(j.status))
      .sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0));
    while (settled.length > JobManager.MAX_SETTLED_JOBS) {
      const oldest = settled.shift();
      if (!oldest) break;
      this.jobs.delete(oldest.id);
      this.callCounters.delete(oldest.id);
    }
  }

  // Clarify resume: continues the suspended langgraph thread (process-local only).
  resumeClarify(
    id: string,
    clarification: string,
  ): { ok: boolean; status?: JobStatus; error?: string } {
    const job = this.jobs.get(id);
    if (!job) return { ok: false, error: 'no such job' };
    if (job.status !== 'clarify') {
      return { ok: false, status: job.status, error: 'job is not waiting for clarification' };
    }
    const handle = this.clarifyHandles.get(id);
    if (!handle) return { ok: false, error: 'clarify thread lost (restart?) — job is interrupted' };
    void handle
      .resume(clarification)
      .then((state) => {
        this.projectResult(job, state);
        job.status = 'done';
        job.finishedAt = Date.now();
        this.persist(job);
        this.writeDecisionFile(job);
      })
      .catch((e: unknown) => {
        job.status = 'error';
        job.error = String((e as Error).message || e).slice(0, 300);
        job.finishedAt = Date.now();
        this.persist(job);
      });
    job.status = 'running';
    this.persist(job);
    return { ok: true, status: 'running' };
  }

  // Restart replay (design §8): the job re-runs from START — deterministic nodes re-run,
  // LLM calls are answered from the journal. The replay keeps the ORIGINAL id so the
  // llm_calls keys line up; it is refused (error state) when the index snapshot changed.
  resumeInterrupted(id: string): { ok: boolean; status?: JobStatus; error?: string } {
    const row = this.jobDb?.getJob(id);
    if (!row) return { ok: false, error: 'no such job' };
    if (row.status !== 'interrupted') {
      return { ok: false, status: row.status as JobStatus, error: 'job is not interrupted' };
    }
    const existing = this.jobs.get(id);
    let job = existing;
    if (!job) {
      job = {
        id,
        status: 'queued',
        q: row.q,
        filter: null,
        options: {},
        createdAt: Date.now(),
        startedAt: null,
        finishedAt: null,
        events: [],
        result: null,
        error: null,
        indexBuildId: row.index_build_id,
        controller: new AbortController(),
      };
      this.jobs.set(id, job);
    } else {
      job.status = 'queued';
      job.error = null;
    }
    this.persist(job);
    // slot gate applies to replays like any other run
    setTimeout(() => {
      void this.gate.acquire().then((entry) => {
        if (!entry.ok || !entry.release) {
          job.status = 'interrupted';
          this.persist(job);
          return;
        }
        const releaseReplaySlot: () => void = entry.release;
        const kernelDeps = this.buildKernelDeps(job, 'replay');
        // the replay is only honest against the SAME index snapshot (design §8)
        const currentBuildId = deriveIndexBuildId(kernelDeps.store);
        if (job.indexBuildId && currentBuildId !== job.indexBuildId) {
          job.status = 'error';
          job.error = `index changed since the job ran (${job.indexBuildId} -> ${currentBuildId}); re-ask instead`;
          this.persist(job);
          releaseReplaySlot();
          return;
        }
        job.status = 'running';
        job.startedAt = Date.now();
        this.persist(job);
        this.factories
          .runEngine({ question: job.q, filter: job.filter, options: job.options }, kernelDeps)
          .then((state) => {
            if (job.controller.signal.aborted) {
              job.status = 'cancelled';
              return;
            }
            this.projectResult(
              job,
              state,
              kernelDeps.config.deepsearch?.['coverage-ledger'] !== false,
            );
            job.status = 'done';
          })
          .catch((e: unknown) => {
            job.status = 'error';
            job.error = String((e as Error).message || e).slice(0, 300);
          })
          .finally(() => {
            job.finishedAt = Date.now();
            this.persist(job);
            releaseReplaySlot();
          });
      });
    }, 0);
    return { ok: true, status: 'queued' };
  }

  // Shutdown helper: abort every non-terminal job (ServiceState.close).
  cancelAll(): void {
    for (const id of [...this.jobs.keys()]) {
      const job = this.jobs.get(id);
      if (
        job &&
        job.status !== 'done' &&
        job.status !== 'error' &&
        job.status !== 'cancelled' &&
        job.status !== 'interrupted'
      ) {
        job.controller.abort();
      }
    }
  }

  // Idempotent cancel: a finished job keeps its terminal status; a running one aborts.
  cancel(id: string): { ok: boolean; status?: JobStatus; error?: string } {
    const job = this.jobs.get(id);
    if (!job) {
      const row = this.jobDb?.getJob(id);
      if (row) return { ok: true, status: row.status as JobStatus };
      return { ok: false, error: 'no such job' };
    }
    if (
      job.status === 'done' ||
      job.status === 'error' ||
      job.status === 'cancelled' ||
      job.status === 'interrupted'
    ) {
      return { ok: true, status: job.status };
    }
    job.controller.abort();
    return { ok: true, status: job.status };
  }
}
