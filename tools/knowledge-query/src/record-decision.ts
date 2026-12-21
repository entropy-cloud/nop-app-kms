// src/record-decision.ts — M3-WI10 CLI entry over src/decision-records.ts: record an AI
// ruling, list decision records for human review, or review one through the governance
// transition table (contract: docs/design/knowledge-surface-epistemics.md §5).
//
// Pinned CLI contract (decisions recorded here per repo convention):
//
// - Action selection: `--review` and `--transition` are the explicit action markers and
//   cannot be combined (usage error, exit 2). With neither marker the record action
//   runs; its flags are validated independently (a missing flag is exit 1, not 2).
// - Path defaults follow the other knowledge-query CLIs: `--repo-root` defaults to the
//   module-relative repo root (three levels up from src), `--db` to
//   `<repo-root>/tools/knowledge-query/index-data/knowledge-objects.sqlite`, and
//   `--blob-root` to `<db dir>/blobs`.
// - stdout is one JSON envelope `{schema, action, ...}` with `schema` always
//   `decision-record-v1` and `action` one of `record | review | transition`; the
//   action-specific key is `objectId`+`created` (record), `review` (review) or
//   `transition` (transition, `{recordId, koId, from, to, reason, capturedAt}`).
// - `--initial-status` is creation-only: `put()` short-circuits on an existing content
//   id and never mutates status, so it only applies when the record is first minted.
// - The transition action reads the current status from the store (no caller-declared
//   `from`), passes `--successor` through for `--to superseded`, and never rewrites the
//   decision body.
// - Exit codes: 0 success/--help, 1 parameter or runtime error (missing flag, unknown
//   ko id, illegal transition, unopenable DB), 2 action-selection usage error.
//   Diagnostics go to stderr with the `[record-decision]` prefix.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint, parseArgs, runMain, type CliArgs } from './cli.ts';
import {
  DECISION_RECORD_FORMAT,
  decisionReviewFor,
  recordDecision,
  reviewDecision,
} from './decision-records.ts';
import { KNOWLEDGE_OBJECT_STATUSES, type ObjectStatus } from './knowledge-objects.ts';
import { openKnowledgeStore } from './knowledge-store.ts';
import { stderrLine } from './log.ts';

const USAGE = `Usage:
  node src/record-decision.ts --question <s> --verdict <s> --actor <s> --rationale <s>
       --observed-at <iso> [--consumed <ko_id[,ko_id...]>] [--initial-status <draft|accepted>]
  node src/record-decision.ts --review [--review-status <s>] [--review-actor <s>]
  node src/record-decision.ts --transition <ko_id> --to <status> --actor <s> --rationale <s>
       [--successor <ko_id>]

Common options:
  --db <path>        knowledge-object SQLite file
                     (default: tools/knowledge-query/index-data/knowledge-objects.sqlite
                     under --repo-root)
  --blob-root <dir>  blob store root (default: <db dir>/blobs)
  --repo-root <dir>  repo root for relative defaults (tooling/test override)
  --help             print this usage

Action selection: --review and --transition are the explicit markers and cannot be
combined; with neither, the record action runs.

  record      Write one decision record: the ruling plus a verbatim epistemic/channel
              snapshot of every --consumed ko id (a missing target stays resolved:false
              with a null class) and one derived-from link each. --initial-status is
              CREATION-ONLY: put() short-circuits on an existing content id and never
              mutates status, so re-recording the same content keeps the first status.
  review      Read-only list of decision records (namespace decision-record:<actor>)
              with their inputs and class snapshots; filters are exact-match.
  transition  Human review through the governance transition table. The current status
              is read from the store, --successor is required for --to superseded, and
              the review appends a governance decision record with reason
              "<actor>: <rationale>". The decision body is never rewritten.

stdout is a JSON envelope {schema:'decision-record-v1', action, ...} with action one of
record | review | transition. Exit codes: 0 success/--help, 1 parameter or runtime
error (missing flag, unknown ko id, illegal transition, unopenable DB), 2 action-
selection usage error. Diagnostics go to stderr with the [record-decision] prefix.`;

type Action = 'record' | 'review' | 'transition';

/** A usage error in action selection (exit 2, unlike parameter errors which exit 1). */
class UsageError extends Error {}

function defaultRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

function requireText(args: CliArgs, flag: string): string {
  const value = args[flag];
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`missing required --${flag} (see --help)`);
  return value;
}

function optionalText(args: CliArgs, flag: string): string | undefined {
  const value = args[flag];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`--${flag} requires a non-empty value`);
  return value;
}

function selectAction(args: CliArgs): Action {
  if (args.review && args.transition !== undefined)
    throw new UsageError('--review and --transition cannot be combined (choose one action)');
  if (args.transition !== undefined) return 'transition';
  if (args.review) return 'review';
  return 'record';
}

function resolveDbPath(args: CliArgs): string {
  const repoRoot =
    typeof args['repo-root'] === 'string' && args['repo-root'] !== ''
      ? path.resolve(args['repo-root'])
      : defaultRepoRoot();
  return typeof args.db === 'string' && args.db !== ''
    ? path.resolve(args.db)
    : path.join(repoRoot, 'tools', 'knowledge-query', 'index-data', 'knowledge-objects.sqlite');
}

function resolveBlobRoot(args: CliArgs, dbPath: string): string {
  return typeof args['blob-root'] === 'string' && args['blob-root'] !== ''
    ? path.resolve(args['blob-root'])
    : path.join(path.dirname(dbPath), 'blobs');
}

function runRecord(args: CliArgs, dbPath: string, blobRoot: string): number {
  const question = requireText(args, 'question');
  const verdict = requireText(args, 'verdict');
  const actor = requireText(args, 'actor');
  const rationale = requireText(args, 'rationale');
  const observedAt = requireText(args, 'observed-at');
  const consumedArg = optionalText(args, 'consumed');
  const consumed =
    consumedArg === undefined ? [] : consumedArg.split(',').filter((id) => id !== '');
  const initialStatus = optionalText(args, 'initial-status') ?? 'draft';
  if (initialStatus !== 'draft' && initialStatus !== 'accepted')
    throw new Error(`--initial-status must be draft or accepted (got '${initialStatus}')`);
  const store = openKnowledgeStore(dbPath, blobRoot);
  try {
    const { object, created } = recordDecision(store, {
      question,
      verdict,
      actor,
      rationale,
      observedAt,
      consumed,
      status: initialStatus,
    });
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: governance-cli.ts)
    console.log(
      JSON.stringify(
        {
          schema: DECISION_RECORD_FORMAT,
          action: 'record',
          objectId: object.id,
          created,
        },
        null,
        2,
      ),
    );
    return 0;
  } finally {
    store.close();
  }
}

function runReview(args: CliArgs, dbPath: string, blobRoot: string): number {
  const status = optionalText(args, 'review-status');
  const actor = optionalText(args, 'review-actor');
  const store = openKnowledgeStore(dbPath, blobRoot);
  try {
    const review = decisionReviewFor(store, {
      ...(status !== undefined ? { status } : {}),
      ...(actor !== undefined ? { actor } : {}),
    });
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: governance-cli.ts)
    console.log(
      JSON.stringify({ schema: DECISION_RECORD_FORMAT, action: 'review', review }, null, 2),
    );
    return 0;
  } finally {
    store.close();
  }
}

function runTransition(args: CliArgs, dbPath: string, blobRoot: string): number {
  const koId = requireText(args, 'transition');
  const to = requireText(args, 'to');
  if (!KNOWLEDGE_OBJECT_STATUSES.includes(to as ObjectStatus))
    throw new Error(
      `unknown target status '${to}' (expected one of ${KNOWLEDGE_OBJECT_STATUSES.join(', ')})`,
    );
  const actor = requireText(args, 'actor');
  const rationale = requireText(args, 'rationale');
  const successorId = optionalText(args, 'successor');
  const store = openKnowledgeStore(dbPath, blobRoot);
  try {
    const result = reviewDecision(store, {
      koId,
      to: to as ObjectStatus,
      actor,
      rationale,
      ...(successorId !== undefined ? { successorId } : {}),
    });
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: governance-cli.ts)
    console.log(
      JSON.stringify(
        {
          schema: DECISION_RECORD_FORMAT,
          action: 'transition',
          transition: {
            recordId: result.record.recordId,
            koId: result.object.id,
            from: result.record.from,
            to: result.record.to,
            reason: result.record.reason,
            capturedAt: result.record.capturedAt,
          },
        },
        null,
        2,
      ),
    );
    return 0;
  } finally {
    store.close();
  }
}

/** Exit-code contract: 0 success, 1 parameter/runtime error, 2 action-selection usage. */
export function main(argv: string[]): number {
  const args = parseArgs(argv, ['--review']);
  if (args.help) {
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: governance-cli.ts)
    console.log(USAGE);
    return 0;
  }
  try {
    const action = selectAction(args);
    const dbPath = resolveDbPath(args);
    const blobRoot = resolveBlobRoot(args, dbPath);
    if (action === 'record') return runRecord(args, dbPath, blobRoot);
    if (action === 'review') return runReview(args, dbPath, blobRoot);
    return runTransition(args, dbPath, blobRoot);
  } catch (e) {
    stderrLine(`[record-decision] ${(e as Error).message}`);
    return e instanceof UsageError ? 2 : 1;
  }
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => Promise.resolve(main(process.argv.slice(2))), { errorExit: 1 });
}
