// src/deepsearch/jobdb.ts — the deepsearch job database (design §8, appendix C.3).
//
// A SEPARATE SQLite file (deepsearch.jobs.db): the query process opens kb.sqlite
// READ-ONLY and never writes it — a long-lived write handle would keep writing to the
// unlinked inode after a rename-based atomic rebuild. The job DB is a disposable cache:
// deleting it only loses job history, never retrieval correctness, and it is never
// backed up or migrated (a new machine starts empty).
//
// llm_calls is the replay journal: the replay key is (job_id, node, round, call_index,
// prompt_sha256) where the hash is taken over the FULL rendered prompt (including
// free-text feedback from earlier rounds — design §8: that text really entered the
// prompt, so hashing the same rendered string yields the same key and the replay is
// sound). status='in-flight-unknown' marks a call whose fate could not be observed
// (remote endpoint + timeout): replay must NOT resend it.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const JOB_DB_SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER,
  updated_at INTEGER,
  q TEXT NOT NULL,
  filter_json TEXT,
  options_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','running','clarify','done','error','cancelled','interrupted')),
  round INTEGER DEFAULT 0,
  node TEXT,
  stop_reason TEXT,
  index_build_id TEXT,
  state_json TEXT,
  result_json TEXT,
  stats_json TEXT,
  flags_json TEXT,
  events_json TEXT
);
CREATE TABLE IF NOT EXISTS llm_calls (
  job_id TEXT NOT NULL,
  node TEXT NOT NULL,
  round INTEGER NOT NULL,
  call_index INTEGER NOT NULL,
  prompt_sha256 TEXT NOT NULL,
  model TEXT,
  request_id TEXT,
  status TEXT NOT NULL,
  response TEXT,
  error TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  PRIMARY KEY (job_id, node, round, call_index)
);
`;

export interface LlmCallRecord {
  jobId: string;
  node: string;
  round: number;
  callIndex: number;
  promptSha256: string;
  model: string | null;
  status: 'ok' | 'error' | 'in-flight-unknown';
  response: string | null;
  error: string | null;
  startedAt: number;
  endedAt: number;
}

export class JobDb {
  private db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  static open(dbPath: string): JobDb {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(SCHEMA);
    return new JobDb(db);
  }

  close(): void {
    this.db.close();
  }

  saveJob(job: {
    id: string;
    status: string;
    q: string;
    filter: unknown;
    options: unknown;
    round: number;
    indexBuildId: string | null;
    events: unknown[];
    result: unknown;
    now?: number;
  }): void {
    const now = job.now ?? Date.now();
    this.db
      .prepare(
        `INSERT INTO jobs(id, schema_version, created_at, updated_at, q, filter_json, options_json,
         status, round, index_build_id, result_json, events_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, status=excluded.status,
           round=excluded.round, index_build_id=excluded.index_build_id,
           result_json=excluded.result_json, events_json=excluded.events_json`,
      )
      .run(
        job.id,
        JOB_DB_SCHEMA_VERSION,
        now,
        now,
        job.q,
        JSON.stringify(job.filter ?? null),
        JSON.stringify(job.options ?? {}),
        job.status,
        job.round,
        job.indexBuildId,
        job.result === undefined ? null : JSON.stringify(job.result),
        JSON.stringify(job.events),
      );
  }

  setStatus(jobId: string, status: string, now = Date.now()): void {
    this.db
      .prepare('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now, jobId);
  }

  getJob(id: string): {
    id: string;
    status: string;
    q: string;
    index_build_id: string | null;
    events_json: string;
  } | null {
    const row = this.db
      .prepare('SELECT id, status, q, index_build_id, events_json FROM jobs WHERE id = ?')
      .get(id) as
      | undefined
      | {
          id: string;
          status: string;
          q: string;
          index_build_id: string | null;
          events_json: string;
        };
    return row ?? null;
  }

  // Active jobs at boot: a restart cannot keep a langgraph thread alive, so anything not
  // terminal becomes 'interrupted' (decision ledger #7: clarify interrupts do not survive
  // a restart — resuming one replays from START).
  activeJobIds(): string[] {
    return (
      this.db
        .prepare("SELECT id FROM jobs WHERE status IN ('queued','running','clarify')")
        .all() as unknown as { id: string }[]
    ).map((r) => r.id);
  }

  appendLlmCall(rec: LlmCallRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO llm_calls(job_id, node, round, call_index, prompt_sha256, model,
         request_id, status, response, error, started_at, ended_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        rec.jobId,
        rec.node,
        rec.round,
        rec.callIndex,
        rec.promptSha256,
        rec.model,
        null,
        rec.status,
        rec.response,
        rec.error,
        rec.startedAt,
        rec.endedAt,
      );
  }

  // The journal hit: a recorded response for this exact call site + prompt. `null` means
  // "never ran" (replay re-executes it) or "in-flight-unknown" (replay must not resend —
  // distinguishable via lookupStatus).
  lookupLlmCall(
    jobId: string,
    node: string,
    round: number,
    callIndex: number,
  ): { promptSha256: string; status: string; response: string | null } | null {
    const row = this.db
      .prepare(
        'SELECT prompt_sha256, status, response FROM llm_calls WHERE job_id = ? AND node = ? AND round = ? AND call_index = ?',
      )
      .get(jobId, node, round, callIndex) as
      undefined | { prompt_sha256: string; status: string; response: string | null };
    if (!row) return null;
    return { promptSha256: row.prompt_sha256, status: row.status, response: row.response };
  }

  llmCallCount(jobId: string): number {
    return (
      this.db.prepare('SELECT COUNT(*) AS n FROM llm_calls WHERE job_id = ?').get(jobId) as {
        n: number;
      }
    ).n;
  }
}

// index_build_id (design §8): derived from the index snapshot identity — last_build_ms +
// doc_count from kb.sqlite's index_meta. A --force rebuild changes both, invalidating
// every recorded chunkId; jobs whose id no longer matches are refused at resume (409).
export function deriveIndexBuildId(store: {
  getMeta(key: string): string | null;
  docCount(): number;
}): string {
  const lastBuildMs = store.getMeta('last_build_ms') || '0';
  return `${lastBuildMs}:${store.docCount()}`;
}
