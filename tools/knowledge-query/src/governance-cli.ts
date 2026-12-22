// src/governance-cli.ts — WI3 CLI entry over src/governance.ts: status transitions and
// drift detection (contract: docs/design/nop-platform-knowledge-governance-design.md §4).
//
// Usage:
//   node src/governance-cli.ts transition --id <koId> --to <status> --reason <text>
//        [--from <status>] [--successor <koId>] [--db <path>] [--blob-root <dir>] [--help]
//   node src/governance-cli.ts check-drift [--fingerprint <hex>] [--db <path>]
//        [--blob-root <dir>] [--help]
//
// `transition` prints the resulting object id, status, record id and (on supersede) the
// back-link as JSON. Exit 0 on success; a rejected transition (illegal per the table,
// `from` mismatch, missing reason/successor) is a usage error → exit 1, nothing written.
//
// `check-drift` prints a JSON drift envelope (findings, minted/deduped, byKind) and
// exits 0 when clean OR when only degraded-mode `absent-fingerprint` findings exist —
// absent fingerprints are degraded-mode visibility (design §2.3, expected until the
// nop-entropy deep-analysis WI10 fingerprint source lands), not violations. Exit 1 is
// reserved for actionable findings (`stale-anchor` / `broken-link`). Consumers wiring
// this into CI must filter finding kinds explicitly if they want different semantics.

import path from 'node:path';
import { ConfigError } from './config.ts';
import { stdoutLine } from './log.ts';
import { isEntrypoint, parseArgs, runMain } from './cli.ts';
import { KNOWLEDGE_OBJECT_STATUSES, type ObjectStatus } from './knowledge-objects.ts';
import { openKnowledgeStore, type KnowledgeStore } from './knowledge-store.ts';
import { checkDrift, transitionObject, type DriftEnvelope } from './governance.ts';
import { defaultRepoRoot } from './producers.ts';

const USAGE = `Usage:
  node src/governance-cli.ts transition --id <koId> --to <status> --reason <text>
       [--from <status>] [--successor <koId>] [--db <path>] [--blob-root <dir>]
  node src/governance-cli.ts check-drift [--fingerprint <hex>] [--db <path>] [--blob-root <dir>]

Status transitions validate against the explicit allowed-transition table and append one
decision-type record per call; → superseded additionally requires --successor and writes
the supersedes back-link. check-drift mints analysis-finding objects; exit 0 when clean
or degraded-mode-only (absent-fingerprint), exit 1 on stale-anchor/broken-link findings.`;

interface TransitionCliResult {
  koId: string;
  status: ObjectStatus;
  recordId: string;
  recordCreated: boolean;
  backLink?: { to: string; resolved: boolean; created: boolean };
}

interface DriftCliResult extends DriftEnvelope {
  exitCode: number;
}

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  if (args.help) {
    stdoutLine(USAGE);
    return 0;
  }
  const command = args._[0];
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
  const store = openKnowledgeStore(db, blobRoot);
  try {
    if (command === 'transition') return runTransition(store, args);
    if (command === 'check-drift') return runCheckDrift(store, args);
    const label = typeof command === 'string' ? command : '(none)';
    throw new ConfigError(`unknown command '${label}'\n\n${USAGE}`);
  } finally {
    store.close();
  }
}

function requireText(args: Record<string, unknown>, flag: string, usageHint: string): string {
  const value = args[flag];
  if (typeof value !== 'string' || value.trim() === '')
    throw new ConfigError(`missing required --${flag} (${usageHint})\n\n${USAGE}`);
  return value;
}

function runTransition(store: KnowledgeStore, args: Record<string, unknown>): number {
  const koId = requireText(args, 'id', 'the knowledge object to transition');
  const to = requireText(args, 'to', `target status: ${KNOWLEDGE_OBJECT_STATUSES.join(' | ')}`);
  const reason = requireText(args, 'reason', 'required on every transition');
  if (!KNOWLEDGE_OBJECT_STATUSES.includes(to as ObjectStatus))
    throw new ConfigError(
      `unknown target status '${to}' (expected one of ${KNOWLEDGE_OBJECT_STATUSES.join(', ')})\n\n${USAGE}`,
    );
  const successorId = typeof args.successor === 'string' ? args.successor : undefined;
  const object = store.get(koId);
  if (!object) throw new ConfigError(`knowledge object not found: ${koId}\n\n${USAGE}`);
  const from = typeof args.from === 'string' ? args.from : object.status;
  if (to === 'superseded' && !successorId)
    throw new ConfigError(
      '--successor <koId> is required for a → superseded transition\n\n' + USAGE,
    );
  const result = transitionObject(store, {
    koId,
    from: from as ObjectStatus,
    to: to as ObjectStatus,
    reason,
    successorId,
  });
  const out: TransitionCliResult = {
    koId: result.object.id,
    status: result.object.status,
    recordId: result.record.recordId,
    recordCreated: result.recordCreated,
    ...(result.backLink ? { backLink: result.backLink } : {}),
  };
  stdoutLine(JSON.stringify(out, null, 2));
  return 0;
}

function runCheckDrift(store: KnowledgeStore, args: Record<string, unknown>): number {
  const fingerprint =
    typeof args.fingerprint === 'string' && args.fingerprint !== '' ? args.fingerprint : undefined;
  const env = checkDrift(store, { currentFingerprint: fingerprint });
  const exitCode = env.actionable.length > 0 ? 1 : 0;
  const out: DriftCliResult = { ...env, exitCode };
  stdoutLine(JSON.stringify(out, null, 2));
  return exitCode;
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => Promise.resolve(main(process.argv.slice(2))));
}
