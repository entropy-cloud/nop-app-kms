// src/deepsearch/concurrency.ts — the deepsearch gates (design §6): zero-dependency
// primitives enforcing the two cross-request limits.
//
//   JobGate      — deepsearch SLOTS (deepsearch.concurrency.max-jobs). reject mode
//                  answers 429 + Retry-After; queue mode parks requests in a bounded
//                  FIFO (a full queue is a 429, never unbounded memory).
//   Semaphore    — GLOBAL in-flight LLM calls (deepsearch.concurrency.max-llm-calls),
//                  acquired at SINGLE-CALL granularity (a job never owns k permits), so
//                  the in-flight peak is bounded by the capacity itself regardless of
//                  how many jobs run — no max-jobs multiplication (design §6 防饥饿).
//                  Acquisition is FIFO with a timeout; a timed-out waiter surfaces as a
//                  budget stop for its job (return what we have, never a 500).

export class Semaphore {
  private readonly limit: number;
  private inFlightCount = 0;
  private waiters: (() => void)[] = [];
  peak = 0;

  constructor(limit: number) {
    this.limit = Math.max(1, Math.floor(limit));
  }

  get capacity(): number {
    return this.limit;
  }

  get inFlight(): number {
    return this.inFlightCount;
  }

  get pending(): number {
    return this.waiters.length;
  }

  // Resolves true when the permit is held (release() MUST follow); false on timeout or
  // abort — the caller then stops without ever having held a permit.
  async acquire({
    signal,
    timeoutMs,
  }: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<boolean> {
    if (this.inFlightCount < this.limit && !this.waiters.length) {
      this.take();
      return true;
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const waiter = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        this.take();
        resolve(true);
      };
      const giveUp = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve(false);
      };
      const onAbort = () => {
        giveUp();
      };
      const timer = setTimeout(giveUp, Math.max(1, timeoutMs || 30000));
      if (typeof timer.unref === 'function') timer.unref();
      if (signal) {
        if (signal.aborted) {
          giveUp();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(waiter);
    });
  }

  release(): void {
    this.inFlightCount = Math.max(0, this.inFlightCount - 1);
    const next = this.waiters.shift();
    if (next) next();
  }

  private take(): void {
    this.inFlightCount += 1;
    this.peak = Math.max(this.peak, this.inFlightCount);
  }
}

export interface JobGateConfig {
  maxJobs: number;
  onOverflow: 'reject' | 'queue';
  queueDepth: number;
  retryAfterSeconds: number;
}

export interface GateEntry {
  ok: boolean;
  retryAfter?: number;
  release?: () => void;
}

// Slot gate for deepsearch runs. acquire() either hands back a release fn or a 429
// retry-after hint; queue mode parks the caller FIFO-bounded instead of refusing.
export class JobGate {
  private readonly cfg: JobGateConfig;
  private active = 0;
  private queue: (() => void)[] = [];

  constructor(cfg: JobGateConfig) {
    this.cfg = {
      maxJobs: Math.max(1, cfg.maxJobs),
      onOverflow: cfg.onOverflow,
      queueDepth: Math.max(1, cfg.queueDepth),
      retryAfterSeconds: Math.max(1, cfg.retryAfterSeconds),
    };
  }

  get stats() {
    return { active: this.active, queued: this.queue.length, maxJobs: this.cfg.maxJobs };
  }

  async acquire({ signal }: { signal?: AbortSignal } = {}): Promise<GateEntry> {
    if (this.active < this.cfg.maxJobs && !this.queue.length) {
      this.active += 1;
      return {
        ok: true,
        release: () => {
          this.releaseOne();
        },
      };
    }
    if (this.cfg.onOverflow === 'reject') {
      return { ok: false, retryAfter: this.cfg.retryAfterSeconds };
    }
    if (this.queue.length >= this.cfg.queueDepth) {
      return { ok: false, retryAfter: this.cfg.retryAfterSeconds };
    }
    return new Promise<GateEntry>((resolve) => {
      let settled = false;
      const enter = () => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        this.active += 1;
        resolve({
          ok: true,
          release: () => {
            this.releaseOne();
          },
        });
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = this.queue.indexOf(enter);
        if (idx >= 0) this.queue.splice(idx, 1);
        resolve({ ok: false, retryAfter: this.cfg.retryAfterSeconds });
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.queue.push(enter);
    });
  }

  private releaseOne(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}
