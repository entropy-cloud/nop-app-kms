// src/governance-feed.ts — WI11 governance automation feed: captures roadmap/workitem
// health from `tools/plan-status.mjs --roadmap <path> --json` into the WI1 knowledge-
// object store as `type=governance-state` objects (contract:
// docs/design/nop-platform-knowledge-governance-design.md §2.2 WI11 row + §7 risk 2).
//
// This module is deliberately a SIBLING of src/governance.ts / src/governance-cli.ts and
// does not modify them: those are WI3's delivered lifecycle-transition/drift surfaces,
// and WI11 only adds feed ingestion (plan review record, finding 1).
//
// Decisions recorded here (plan Phase 2 Decision items):
//
// 1. Capture merge window — MERGE_WINDOW_MS = 5 minutes (the example value named by
//    design §7 risk 2 for checkbox capture storms). The feed keeps a small state file
//    (index-data/governance-feed-state.json, disposable: losing it costs one dedup
//    re-read, never data) recording the last successful capture per roadmap. When a
//    capture is requested within the window after the last one, the spawn is skipped
//    entirely and the envelope honestly reports skipped='merge-window'. `--force`
//    bypasses the window. Even outside the window, an unchanged payload still dedups
//    through content-hash identity in store.put() (created=false) — the window collapses
//    invocation frequency; dedup guarantees idempotence. No daemon, no timers: the feed
//    is invocable only (scheduling is an adjudicated out-of-scope successor, plan
//    Deferred section).
//
// 2. Honest error path — if plan-status.mjs exits nonzero or emits unparseable JSON,
//    the feed NEVER returns an empty-success object. It mints a `governance-state`
//    object titled `<roadmap> (capture-error)` whose body records the error kind, exit
//    code / parse failure and stderr tail (no timestamps — dedup holds for identical
//    failures), plus a `derived-from` link to nothing is avoided: the error object
//    carries provenance pointing at the roadmap path with the hash of the raw stdout
//    bytes, so repeated identical failures dedup instead of minting storm objects.
//    The CLI surfaces the failure with exit code 2 while still printing the envelope.
//
// 3. Producer identity — `plan-status-feed` (provenance.producer), sourcePath is the
//    roadmap repo-relative path, contentHash is sha256 over the tool's raw stdout
//    bytes, capturedAt is the shared batch timestamp (excluded from canonicalIdentity,
//    so the body can stay timestamp-free and dedup-stable like the WI2 adapters).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ConfigError } from './config.ts';
import { isEntrypoint, parseArgs, runMain } from './cli.ts';
import { sha256Hex } from './blobs.ts';
import type { ObjectProvenance, PutObjectResult } from './knowledge-objects.ts';
import { openKnowledgeStore, type KnowledgeStore } from './knowledge-store.ts';
import { defaultRepoRoot } from './producers.ts';

export const FEED_PRODUCER = 'plan-status-feed';

/** Merge window for checkbox capture storms (design §7 risk 2 example value). */
export const MERGE_WINDOW_MS = 5 * 60 * 1000;

/** Machine-readable result of `plan-status.mjs --roadmap <p> --json` (tools/plan-status.mjs header). */
export interface RoadmapStatusJson {
  mode: 'roadmap';
  roadmap: string;
  done: number;
  total: number;
  percent: number;
  allComplete: boolean;
  remaining: string[];
}

export interface FeedCaptureError {
  kind: 'nonzero-exit' | 'unparseable-json';
  /** plan-status.mjs exit code, when it exited nonzero */
  exitCode?: number;
  message: string;
  /** tail of stderr / stdout kept for diagnosis (bounded, no timestamps) */
  detail: string;
}

export interface FeedEnvelope {
  /** shared batch timestamp */
  capturedAt: string;
  /** repo-relative roadmap path fed through plan-status.mjs */
  roadmap: string;
  /** true when a governance-state object was read and stored (minted or deduped) */
  ok: boolean;
  minted: number;
  deduped: number;
  objectId?: string;
  /** 'merge-window' when the invocation was collapsed into the open window */
  skipped: 'merge-window' | null;
  /** present only on the honest error path (ok=false); never an empty success */
  error?: FeedCaptureError;
}

export interface FeedOptions {
  store: KnowledgeStore;
  /** roadmap file to capture (absolute or relative to repoRoot) */
  roadmapPath: string;
  /** repo root holding tools/plan-status.mjs and the roadmap (tooling/test override) */
  repoRoot?: string;
  /** merge-window override (tests); default MERGE_WINDOW_MS */
  windowMs?: number;
  /** bypass the merge window */
  force?: boolean;
  /** shared batch timestamp (tests); default now */
  capturedAt?: string;
}

/** Repo-relative when inside repoRoot (stable for dedup), absolute otherwise. */
function stablePath(file: string, repoRoot: string): string {
  const rel = path.relative(repoRoot, file);
  return rel.startsWith('..') ? file : rel.split(path.sep).join('/');
}

function stateFile(repoRoot: string): string {
  return path.join(
    repoRoot,
    'tools',
    'knowledge-query',
    'index-data',
    'governance-feed-state.json',
  );
}

interface FeedState {
  [roadmapRel: string]: { capturedAt: string };
}

function readState(repoRoot: string): FeedState {
  const file = stateFile(repoRoot);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as FeedState;
  } catch {
    return {}; // a corrupted state file only re-opens the window, never lies
  }
}

function writeState(repoRoot: string, state: FeedState): void {
  const file = stateFile(repoRoot);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

function detailTail(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 400 ? `…${trimmed.slice(-400)}` : trimmed;
}

/** Run one capture: spawn plan-status.mjs --roadmap <path> --json, ingest the payload
 *  as a governance-state object (or the honest error object), honoring the merge
 *  window. One invocation = one capture batch (same pattern as the WI2 adapters). */
export function captureGovernanceState(opts: FeedOptions): FeedEnvelope {
  const repoRoot = opts.repoRoot ?? defaultRepoRoot();
  const roadmapAbs = path.isAbsolute(opts.roadmapPath)
    ? opts.roadmapPath
    : path.join(repoRoot, opts.roadmapPath);
  const roadmapRel = stablePath(roadmapAbs, repoRoot);
  const capturedAt = opts.capturedAt ?? new Date().toISOString();
  const windowMs = opts.windowMs ?? MERGE_WINDOW_MS;

  // merge window (Decision 1): a capture requested within the window after the last
  // successful capture of this roadmap is collapsed — no spawn, no put, honest skip.
  if (!opts.force && windowMs > 0) {
    const last = readState(repoRoot)[roadmapRel] as { capturedAt: string } | undefined;
    if (last) {
      const elapsed = Date.parse(capturedAt) - Date.parse(last.capturedAt);
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < windowMs) {
        return {
          capturedAt,
          roadmap: roadmapRel,
          ok: true,
          minted: 0,
          deduped: 0,
          skipped: 'merge-window',
        };
      }
    }
  }

  const planStatus = path.join(repoRoot, 'tools', 'plan-status.mjs');
  const run = spawnSync(process.execPath, [planStatus, '--roadmap', roadmapAbs, '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  const stdout: string = run.stdout;

  const putFeedObject = (input: {
    title: string;
    body: string;
    contentHash: string;
  }): PutObjectResult =>
    opts.store.put({
      type: 'governance-state',
      title: input.title,
      status: 'draft',
      provenance: {
        sourcePath: roadmapRel,
        contentHash: input.contentHash,
        capturedAt,
        producer: FEED_PRODUCER,
      } satisfies ObjectProvenance,
      body: input.body,
    });

  // honest error path (Decision 2): nonzero exit or unparseable JSON is recorded as an
  // object, never an empty-success envelope.
  const fail = (error: FeedCaptureError): FeedEnvelope => {
    const body = [
      `# governance-state capture error for ${roadmapRel}`,
      `kind: ${error.kind}`,
      error.exitCode !== undefined ? `exit code: ${error.exitCode}` : null,
      `detail:`,
      error.detail,
    ]
      .filter((l) => l !== null)
      .join('\n');
    const result = putFeedObject({
      title: `governance-state: ${roadmapRel} (capture-error)`,
      body,
      contentHash: sha256Hex(Buffer.from(stdout, 'utf8')),
    });
    return {
      capturedAt,
      roadmap: roadmapRel,
      ok: false,
      minted: result.created ? 1 : 0,
      deduped: result.created ? 0 : 1,
      objectId: result.object.id,
      skipped: null,
      error,
    };
  };

  // spawn failure also lands here (spawnSync reports status null, no throw)
  if (run.status !== 0) {
    return fail({
      kind: 'nonzero-exit',
      exitCode: run.status === null ? -1 : run.status,
      message: `plan-status.mjs exited ${run.status ?? '(no exit — spawn failure)'}${run.error ? `: ${String(run.error)}` : ''}`,
      detail: detailTail(run.stderr),
    });
  }
  let status: RoadmapStatusJson;
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      (parsed as { mode?: unknown }).mode !== 'roadmap'
    ) {
      throw new Error('payload is not a roadmap-mode plan-status JSON object');
    }
    status = parsed as RoadmapStatusJson;
  } catch (err) {
    return fail({
      kind: 'unparseable-json',
      message: `plan-status.mjs --json output did not parse as roadmap status: ${String(
        err instanceof Error ? err.message : err,
      )}`,
      detail: detailTail(stdout),
    });
  }

  // body carries checkbox STATE only — no timestamps — so unchanged payloads re-derive
  // identical object ids (content-addressed dedup, same as the WI2 adapters).
  const result = putFeedObject({
    title: `governance-state: ${roadmapRel}`,
    body: JSON.stringify(status, null, 2),
    contentHash: sha256Hex(Buffer.from(stdout, 'utf8')),
  });

  const state = readState(repoRoot);
  state[roadmapRel] = { capturedAt };
  writeState(repoRoot, state);

  return {
    capturedAt,
    roadmap: roadmapRel,
    ok: true,
    minted: result.created ? 1 : 0,
    deduped: result.created ? 0 : 1,
    objectId: result.object.id,
    skipped: null,
  };
}

const USAGE = `Usage: node src/governance-feed.ts capture --roadmap <roadmap.md> [options]

Capture roadmap/workitem health into a governance-state knowledge object via
tools/plan-status.mjs --roadmap <path> --json (one invocation = one capture batch).

  --roadmap <path>   roadmap file to capture (required; relative to repo root)
  --db <path>        knowledge-object SQLite file (default: index-data/knowledge-objects.sqlite)
  --blob-root <dir>  blob store root (default: <db dir>/blobs)
  --repo-root <dir>  repo root (tooling/test override)
  --window-ms <n>    merge-window override (default: 300000 = 5 minutes, design §7 risk 2)
  --force            bypass the merge window
  --help             print this usage

Exit codes: 0 clean capture or merge-window skip; 1 usage error; 2 capture error
(nonzero plan-status exit or unparseable JSON — an honest error object is still minted).`;

export async function main(argv: string[]): Promise<number> {
  // eslint-disable-line @typescript-eslint/require-await -- CLI signature parity with governance-cli.ts/ingest-lifecycle.ts (runMain expects a promise)
  const args = parseArgs(argv);
  if (args.help) {
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: ingest-lifecycle.ts)
    console.log(USAGE);
    return 0;
  }
  const command = args._[0];
  const roadmap = args.roadmap;
  if (command !== 'capture' || typeof roadmap !== 'string' || roadmap === '') {
    throw new ConfigError(USAGE);
  }
  const dbPath = typeof args.db === 'string' ? args.db : undefined;
  const db =
    dbPath ??
    path.join(
      defaultRepoRoot(),
      'tools',
      'knowledge-query',
      'index-data',
      'knowledge-objects.sqlite',
    );
  const blobRoot =
    typeof args['blob-root'] === 'string'
      ? args['blob-root']
      : path.join(path.dirname(db), 'blobs');
  const repoRoot = typeof args['repo-root'] === 'string' ? args['repo-root'] : undefined;
  const windowMs = typeof args['window-ms'] === 'string' ? Number(args['window-ms']) : undefined;
  if (windowMs !== undefined && (!Number.isFinite(windowMs) || windowMs < 0)) {
    throw new ConfigError(`invalid --window-ms '${String(args['window-ms'])}'`);
  }
  const store = openKnowledgeStore(db, blobRoot);
  try {
    const envelope = captureGovernanceState({
      store,
      roadmapPath: roadmap,
      repoRoot,
      windowMs,
      force: args.force === true,
    });
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: ingest-lifecycle.ts)
    console.log(JSON.stringify(envelope, null, 2));
    return envelope.ok ? 0 : 2;
  } finally {
    store.close();
  }
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)));
}
