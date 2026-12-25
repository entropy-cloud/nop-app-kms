// src/ingest-confirmations.ts — T3 (requirements-traceability design §5.3(6)) CLI: the
// ONE restricted write channel for `confirmation-v1` records. Standalone entrypoint per
// the record-decision.ts / ingest-*.ts precedent; src/cli.ts is reused ONLY as the
// parseArgs/isEntrypoint/runMain utility library — this tool is not wired into
// src/cli.ts and adds no command there.
//
// WRITE-ONLY by contract: the tool validates, ingests, and reports per-record
// acceptance/rejection. It provides NO query and NO derivation output — confirmation
// state is derived by the query faces (KnowledgeQueryApi__traceability,
// /v1/traceability/*, MCP) reading the stored objects; the canonical/MCP query surface
// offers no confirmation write operation at all (§7 权限矩阵: AI/查询面不得写入人类确认).
//
// Trust boundary (§5.3(6), recorded here verbatim per plan Exit Criteria): KMS does NOT
// authenticate human identity. The `actor` and `attestation` fields are trusted on the
// strength of the source review process / CI credentials that produced them. An agent
// with local shell access that forges a trusted producer identity can still write —
// this is a documented residual risk and a process violation, made visible through
// provenance/attestation trails and query output; KMS claims NO cryptographic
// tamper-proofing. The producer allowlist is operator configuration (--allow); an empty
// or absent allowlist rejects EVERY record (honest default).
//
// Input: a JSON file (via --input, or `-` for stdin) holding a bare array of
// confirmation records or `{ "records": [...] }`. Each record carries exactly the
// §5.3(1) fields; `supersedes` names the prior confirmation ko id when re-confirming.
// Rejected records are reported individually with their closed-set `reason`
// (docs/architecture/api-response-conventions.md) and never partially written.
//
// stdout: one JSON envelope {schema:'confirmation-v1', producer, accepted, rejected,
// results:[...]}. Exit codes: 0 every record accepted (dedupe included), 1 any
// rejection / parameter / runtime error. Diagnostics go to stderr with the
// [ingest-confirmations] prefix.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint, parseArgs, runMain, type CliArgs } from './cli.ts';
import { CONFIRMATION_FORMAT, ingestConfirmations } from './confirmations.ts';
import { openKnowledgeStore } from './knowledge-store.ts';
import { stderrLine } from './log.ts';

const USAGE = `Usage:
  node src/ingest-confirmations.ts --input <records.json> --producer <id>
       [--allow <producer1,producer2,...>] [--db <path>] [--blob-root <dir>]
       [--repo-root <dir>] [--help]

Restricted confirmation-v1 ingestion channel (requirements-traceability design §5.3).
Writes ONLY confirmation-v1 decision objects; provides NO query or derivation output.

  --input <path>    JSON file with a bare array of confirmation records or
                    {"records":[...]} ('-' reads stdin)
  --producer <id>   trusted confirmation producer identifier (provenance.producer)
  --allow <list>    comma-separated trusted producer allowlist (operator config).
                    DEFAULT (absent/empty): every record is rejected with reason
                    producer-not-allowed — the honest default.

Record fields (closed set): logicalKey (null when the target has none),
targetObjectId (ko_<32hex>), targetContentHash, acRefs (["*"] or concrete refs),
verdict (confirm|reject|revoke), actor ("human:<id>"), rationale, observedAt (ISO 8601),
evidence[] (required when covering a manual acceptanceRef), attestation
(<pipeline>:<runId>:<sha256>, whose sha256 must exist in the blob store), optional
supersedes (ko id of the superseded confirmation record).

TRUST BOUNDARY: KMS does not authenticate humans. actor/attestation authenticity is
guaranteed upstream by the source review process / CI credentials; an agent holding a
local shell that forges a trusted producer credential can still write — a documented
residual risk made visible via provenance/attestation, not cryptographically prevented.

stdout is a JSON envelope {schema:'confirmation-v1', producer, accepted, rejected,
results:[{index, ok, reason?, message?, objectId?, created?}]}. Exit codes: 0 all
accepted, 1 any rejection or parameter/runtime error. Diagnostics go to stderr with
the [ingest-confirmations] prefix.`;

function defaultRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

class UsageError extends Error {}

function requireText(args: CliArgs, flag: string): string {
  const value = args[flag];
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`missing required --${flag} (see --help)`);
  return value;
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

function readRecords(source: string): unknown {
  const text = source === '-' ? readFileSync(0, 'utf8') : readFileSync(path.resolve(source), 'utf8');
  const parsed = JSON.parse(text) as unknown;
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as any).records))
    return (parsed as any).records;
  throw new Error(
    'input must be a JSON array of confirmation records or {"records":[...]}',
  );
}

/** Exit-code contract: 0 all records accepted, 1 any rejection/parameter/runtime error. */
export function main(argv: string[]): number {
  const args = parseArgs(argv, []);
  if (args.help) {
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: record-decision.ts)
    console.log(USAGE);
    return 0;
  }
  try {
    const producer = requireText(args, 'producer');
    const input = requireText(args, 'input');
    const allowRaw = typeof args.allow === 'string' ? args.allow : '';
    const allowlist = allowRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const records = readRecords(input);
    const dbPath = resolveDbPath(args);
    const blobRoot = resolveBlobRoot(args, dbPath);
    const store = openKnowledgeStore(dbPath, blobRoot);
    let result;
    try {
      result = ingestConfirmations(store, { producer, allowlist, records });
    } finally {
      store.close();
    }
    // eslint-disable-next-line no-console -- CLI stdout envelope (parity: record-decision.ts)
    console.log(JSON.stringify({ schema: CONFIRMATION_FORMAT, ...result }, null, 2));
    return result.rejected > 0 ? 1 : 0;
  } catch (e) {
    stderrLine(`[ingest-confirmations] ${(e as Error).message}`);
    return e instanceof UsageError ? 2 : 1;
  }
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => Promise.resolve(main(process.argv.slice(2))), { errorExit: 1 });
}
