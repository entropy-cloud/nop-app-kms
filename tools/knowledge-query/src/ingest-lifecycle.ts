// src/ingest-lifecycle.ts — WI2 CLI entry: one invocation = one capture batch of
// lifecycle artifacts into the knowledge-object store (contract: src/producers.ts header
// and docs/design/nop-platform-knowledge-governance-design.md §2.2).
//
// Usage: node src/ingest-lifecycle.ts --source requirement|plans|test-results|decisions|all
//        [--path <root>] [--db <path>] [--blob-root <dir>] [--help]
//
// Prints an honest batch envelope (capturedAt, source, minted, deduped, skipped with
// reasons, object refs) as JSON on stdout. Exit codes: 0 clean capture, 1 usage/config
// error, 2 every requested source was skipped (nothing was read at all). No daemon, no
// timers: re-running over unchanged inputs mints zero objects (content-hash dedup).

import path from 'node:path';
import { ConfigError } from './config.ts';
import { isEntrypoint, parseArgs, runMain } from './cli.ts';
import { stdoutLine } from './log.ts';
import { openKnowledgeStore } from './knowledge-store.ts';
import {
  CAPTURE_SOURCES,
  captureBatch,
  defaultRepoRoot,
  type CaptureEnvelope,
  type CaptureSource,
} from './producers.ts';

const USAGE = `Usage: node src/ingest-lifecycle.ts --source <family> [options]

Capture lifecycle artifacts into the knowledge-object store (one invocation = one batch).

  --source <family>  requirement | plans | test-results | decisions | all (required)
  --path <root>      override the source root for the selected family
                     (requirement / decisions / test-results; ignored for plans/all)
  --db <path>        knowledge-object SQLite file (default: index-data/knowledge-objects.sqlite)
  --blob-root <dir>  blob store root (default: <db dir>/blobs)
  --repo-root <dir>  repo root for the in-repo families (tooling/test override)
  --help             print this usage`;

export function printEnvelope(env: CaptureEnvelope): void {
  stdoutLine(JSON.stringify(env, null, 2));
}

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  if (args.help) {
    stdoutLine(USAGE);
    return 0;
  }
  const source = args.source;
  if (typeof source !== 'string' || source === '') throw new ConfigError(USAGE);
  if (!CAPTURE_SOURCES.includes(source as CaptureSource))
    throw new ConfigError(
      `unknown source family '${source}' (expected one of ${CAPTURE_SOURCES.join(', ')})\n\n${USAGE}`,
    );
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
    const env = captureBatch(source as CaptureSource, {
      store,
      // `--repo-root` is a tooling/test override; production default is the checkout root
      repoRoot: typeof args['repo-root'] === 'string' ? args['repo-root'] : undefined,
      requirementRoot:
        source === 'requirement' && typeof args.path === 'string' ? args.path : undefined,
      decisionsRoot:
        source === 'decisions' && typeof args.path === 'string' ? args.path : undefined,
      testResultsRoot:
        (source === 'test-results' || source === 'all') && typeof args.path === 'string'
          ? args.path
          : undefined,
    });
    printEnvelope(env);
    // exit 2 only when nothing at all was read: every requested family skipped
    if (env.minted === 0 && env.deduped === 0 && env.skipped.length > 0) return 2;
    return 0;
  } finally {
    store.close();
  }
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => Promise.resolve(main(process.argv.slice(2))));
}
