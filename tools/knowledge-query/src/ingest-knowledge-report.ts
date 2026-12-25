// src/ingest-knowledge-report.ts — M3-WI8 CLI entry: ingest knowledge-report-v1
// documents into the knowledge-object store as type `derived-knowledge` (contract:
// docs/design/model-check-ingestion.md "knowledge-report ingestion"; the projection and
// its Decisions live in src/knowledge-report.ts).
//
// Usage: node src/ingest-knowledge-report.ts --report <file[,file...]> [--domain <name>]
//               [--db <path>] [--blob-root <dir>] [--repo-root <dir>]
//               [--captured-at <iso>] [--help]
//
// Two stages: every input is read and report-level validated FIRST (JSON readable,
// schema constant, four channel arrays, summary present); any failure exits 1 with zero
// writes. Only then are entries projected one by one, with invalid entries collected in
// the envelope's `skipped` list (never a hard error, never silently dropped).
//
// The stdout envelope is honest about counts: per input file (accepted/skipped per
// channel) and per channel globally (accepted/minted/deduped/skipped), plus totals.
// Exit codes: 0 clean run (an empty report is an honest pass), 1 usage/config error.
// Re-running over unchanged reports mints zero objects (content-hash dedup in
// KnowledgeObjectStore.put), because `capturedAt` is provenance only and the identity
// hash is entry content.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint, parseArgs, runMain } from './cli.ts';
import { deriveDerivedKnowledgeRefs } from './derived-refs.ts';
import { openKnowledgeStore } from './knowledge-store.ts';
import { stderrLine, stdoutLine } from './log.ts';
import {
  knowledgeEntryInput,
  parseKnowledgeReport,
  type ParsedReportEntry,
  type ReportChannel,
} from './knowledge-report.ts';

const USAGE = `Usage: node src/ingest-knowledge-report.ts [options] [report.json ...]

Ingest knowledge-report-v1 entries (M3-WI8) into the knowledge-object store as
type \`derived-knowledge\` (contract: docs/design/model-check-ingestion.md).

  --report <file[,file...]>  comma-separated knowledge-report-v1 JSON files.
                             parseArgs is last-wins, so repeating the flag does
                             NOT accumulate; pass extra files positionally.
  --domain <name>            override the report's own \`domain\` for the logical
                             sourcePath \`knowledge-report:<domain>\`
                             (default: the report's domain; a report without
                             one requires this flag)
  --db <path>                knowledge-object SQLite file
                             (default: tools/knowledge-query/index-data/knowledge-objects.sqlite
                             under --repo-root)
  --blob-root <dir>          blob store root (default: <db dir>/blobs)
  --repo-root <dir>          repo root for relative defaults (tooling/test override)
  --captured-at <iso>        fixed provenance capturedAt (default: now); never part
                             of the object id
  --help                     print this usage`;

/** Default repo root: three levels up from this module (tools/knowledge-query/src). */
function defaultRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

interface ChannelTotals {
  accepted: number;
  minted: number;
  deduped: number;
  skipped: number;
}

interface FileChannelTotals {
  accepted: number;
  skipped: number;
}

interface SkippedEntry {
  file: string;
  channel: ReportChannel;
  id: string | null;
  reason: string;
}

interface LoadedReport {
  file: string;
  domain: string;
  entries: ParsedReportEntry[];
}

function emptyChannelTotals(): Record<ReportChannel, ChannelTotals> {
  return {
    checks: { accepted: 0, minted: 0, deduped: 0, skipped: 0 },
    facts: { accepted: 0, minted: 0, deduped: 0, skipped: 0 },
    signals: { accepted: 0, minted: 0, deduped: 0, skipped: 0 },
    judgments: { accepted: 0, minted: 0, deduped: 0, skipped: 0 },
  };
}

function emptyFileChannelTotals(): Record<ReportChannel, FileChannelTotals> {
  return {
    checks: { accepted: 0, skipped: 0 },
    facts: { accepted: 0, skipped: 0 },
    signals: { accepted: 0, skipped: 0 },
    judgments: { accepted: 0, skipped: 0 },
  };
}

/** Report files: comma-separated `--report` values plus positional arguments. */
function reportFiles(args: Record<string, unknown> & { _: string[] }): string[] {
  const files: string[] = [];
  const reportArg = args.report;
  if (typeof reportArg === 'string' && reportArg !== '')
    for (const file of reportArg.split(',')) if (file !== '') files.push(file);
  for (const file of args._) if (file !== '') files.push(file);
  return files;
}

function run(argv: string[]): number {
  const args = parseArgs(argv);
  if (args.help) {
    stdoutLine(USAGE);
    return 0;
  }
  const repoRoot =
    typeof args['repo-root'] === 'string' && args['repo-root'] !== ''
      ? path.resolve(args['repo-root'])
      : defaultRepoRoot();
  const files = reportFiles(args);
  if (files.length === 0)
    throw new Error(
      'nothing to ingest: pass --report <file[,file...]> or report files as positional arguments',
    );
  const domainOverride = typeof args.domain === 'string' && args.domain !== '' ? args.domain : null;
  const capturedAt =
    typeof args['captured-at'] === 'string' && args['captured-at'] !== ''
      ? args['captured-at']
      : new Date().toISOString();
  const dbPath =
    typeof args.db === 'string' && args.db !== ''
      ? path.resolve(args.db)
      : path.join(repoRoot, 'tools', 'knowledge-query', 'index-data', 'knowledge-objects.sqlite');
  const blobRoot =
    typeof args['blob-root'] === 'string' && args['blob-root'] !== ''
      ? path.resolve(args['blob-root'])
      : path.join(path.dirname(dbPath), 'blobs');

  // Stage 1: read + report-level validation of EVERY input before any write. A failure
  // here exits 1 with zero writes (not even the store is opened).
  const reports: LoadedReport[] = [];
  for (const file of files) {
    if (!existsSync(file)) throw new Error(`${file}: file not found`);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      throw new Error(`${file}: ${(e as Error).message}`);
    }
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch (e) {
      throw new Error(`${file}: malformed JSON: ${(e as Error).message}`);
    }
    const parsed = parseKnowledgeReport(doc);
    if (!parsed.ok) throw new Error(`${file}: ${parsed.reason}`);
    const domain = domainOverride ?? parsed.domain;
    if (domain === null) throw new Error(`${file}: report has no domain; pass --domain <name>`);
    reports.push({ file, domain, entries: parsed.entries });
  }

  // Stage 2: project + write entries. Invalid entries are skipped with a stable reason;
  // they never abort the run.
  const db = openKnowledgeStore(dbPath, blobRoot);
  const channels = emptyChannelTotals();
  const skipped: SkippedEntry[] = [];
  const inputs: {
    file: string;
    domain: string;
    accepted: number;
    skipped: number;
    channels: Record<ReportChannel, FileChannelTotals>;
  }[] = [];
  let accepted = 0;
  let minted = 0;
  let deduped = 0;
  try {
    for (const report of reports) {
      const fileChannels = emptyFileChannelTotals();
      let fileAccepted = 0;
      let fileSkipped = 0;
      for (const entry of report.entries) {
        if (!entry.ok) {
          fileChannels[entry.channel].skipped++;
          channels[entry.channel].skipped++;
          fileSkipped++;
          skipped.push({
            file: report.file,
            channel: entry.channel,
            id: entry.id,
            reason: entry.reason,
          });
          continue;
        }
        const { object, created } = db.put(
          knowledgeEntryInput(entry.entry, entry.channel, { capturedAt, domain: report.domain }),
        );
        // T5 (requirements-traceability design §6.1): exact-reference derivation runs on
        // the created AND the deduped path — a re-ingest re-executes token resolution so
        // late-arriving targets clear stale unresolvedRefs rows and gain the now-
        // resolvable links/anchors. Resolution failures are data (unresolvedRefs rows),
        // never a link and never an ingest failure.
        deriveDerivedKnowledgeRefs(db, object.id, entry.entry, entry.channel);
        fileChannels[entry.channel].accepted++;
        channels[entry.channel].accepted++;
        fileAccepted++;
        accepted++;
        if (created) {
          minted++;
          channels[entry.channel].minted++;
        } else {
          deduped++;
          channels[entry.channel].deduped++;
        }
      }
      inputs.push({
        file: report.file,
        domain: report.domain,
        accepted: fileAccepted,
        skipped: fileSkipped,
        channels: fileChannels,
      });
    }
  } finally {
    db.close();
  }

  const envelope = {
    schema: 'knowledge-ingest-v1',
    inputs,
    channels,
    totals: { accepted, minted, deduped, skipped: skipped.length },
    skipped,
  };
  stdoutLine(JSON.stringify(envelope, null, 2));
  return 0;
}

/** Exit-code contract: 0 clean run (empty report included), 1 usage/config error. */
export function main(argv: string[]): number {
  try {
    return run(argv);
  } catch (e) {
    stderrLine(`[ingest-knowledge-report] ${(e as Error).message}`);
    return 1;
  }
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => Promise.resolve(main(process.argv.slice(2))), { errorExit: 1 });
}
