// src/ingest-check-results.ts — M-K6 CLI entry: consume check-tool output artifacts
// (erp `--report` JSON projections and/or the main consistency-report.json MC findings)
// and write them into the knowledge-object store as type `model-check-result` (contract:
// docs/design/model-check-ingestion.md; src/check-results.ts header owns the Decisions).
//
// Usage: node src/ingest-check-results.ts [--report <file>] [--findings <file>]
//               [--tool <name>] [--mc-tool <name>] [--db <path>] [--blob-root <dir>]
//               [--repo-root <dir>]
//
// Prints an honest ingest envelope (per-input accepted totals, skipped rows with reasons,
// minted, deduped, object ids) as JSON on stdout. Exit codes: 0 clean run (an empty input
// is an honest pass; the erp tool's exit=1-with-FAIL baseline is irrelevant here — the
// report artifact is the input), 1 usage/config error (missing artifact etc.).
// Re-running over unchanged artifacts mints zero objects (content-hash dedup via
// KnowledgeObjectStore.put).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, isEntrypoint, runMain } from './cli.ts';
import { stdoutLine } from './log.ts';
import { openKnowledgeStore } from './knowledge-store.ts';
import {
  DEFAULT_MC_TOOL,
  DEFAULT_REPORT_TOOL,
  checkReportObjectInput,
  loadCheckReport,
  loadConsistencyFindings,
  mcFindingObjectInput,
} from './check-results.ts';

const USAGE = `Usage: node src/ingest-check-results.ts [options]

Ingest model-check results (M-K6) into the knowledge-object store.

  --report <file>      check-tool --report JSON projection
                       (default: analyzed/erp-orm/check-reports/state-machine-proofs.json,
                        resolved against --repo-root; pass an empty string to skip)
  --findings <file>    MC findings JSON (main consistency-report.json; the findings
                       container is a keyed object {MC-01: [...], ...})
                       (default: analyzed/erp-model/consistency-report.json; empty = skip)
  --tool <name>        producer name for --report objects
                       (default: ${DEFAULT_REPORT_TOOL})
  --mc-tool <name>     producer name for --findings objects
                       (default: ${DEFAULT_MC_TOOL})
  --db <path>          knowledge-object SQLite file
                       (default: index-data/knowledge-objects.sqlite under --repo-root)
  --blob-root <dir>    blob store root (default: <db dir>/blobs)
  --repo-root <dir>    repo root for relative defaults (tooling/test override)
  --help               print this usage`;

/** Default repo root: three levels up from this module (tools/knowledge-query/src). */
function defaultRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  if (args.help) {
    stdoutLine(USAGE);
    return 0;
  }
  const repoRoot =
    typeof args['repo-root'] === 'string' && args['repo-root'] !== ''
      ? path.resolve(args['repo-root'])
      : defaultRepoRoot();
  const opt = (name: string, fallback: string): string | null => {
    const v = args[name];
    if (v === undefined) return path.join(repoRoot, fallback);
    return typeof v === 'string' && v !== '' ? path.resolve(v) : null;
  };
  const reportFile = opt(
    'report',
    path.join('analyzed', 'erp-orm', 'check-reports', 'state-machine-proofs.json'),
  );
  const findingsFile = opt(
    'findings',
    path.join('analyzed', 'erp-model', 'consistency-report.json'),
  );
  if (!reportFile && !findingsFile)
    throw new Error(
      'nothing to ingest: pass --report and/or --findings (empty values skip an input)',
    );
  const tool = typeof args.tool === 'string' && args.tool !== '' ? args.tool : DEFAULT_REPORT_TOOL;
  const mcTool =
    typeof args['mc-tool'] === 'string' && args['mc-tool'] !== ''
      ? args['mc-tool']
      : DEFAULT_MC_TOOL;
  const dbPath =
    typeof args.db === 'string' && args.db !== ''
      ? path.resolve(args.db)
      : path.join(repoRoot, 'tools', 'knowledge-query', 'index-data', 'knowledge-objects.sqlite');
  const blobRoot =
    typeof args['blob-root'] === 'string' && args['blob-root'] !== ''
      ? path.resolve(args['blob-root'])
      : path.join(path.dirname(dbPath), 'blobs');

  const db = openKnowledgeStore(dbPath, blobRoot);
  let minted = 0;
  let deduped = 0;
  const objects: { id: string; model: string; status: string }[] = [];
  const inputs: Record<string, unknown> = {};
  try {
    if (reportFile) {
      const report = loadCheckReport(reportFile);
      let accepted = 0;
      for (const model of report.models)
        for (const check of model.checks) {
          const { object, created } = db.put(checkReportObjectInput(model, check, tool));
          if (created) minted++;
          else deduped++;
          accepted++;
          objects.push({ id: object.id, model: model.bean, status: check.status });
        }
      inputs.report = {
        file: reportFile,
        contentHash: report.contentHash,
        // report-level metadata lives here only — never in an object (Decision 1)
        generatedMarker: report.generatedMarker,
        modelsInArtifact: report.models.length,
        accepted,
        skipped: report.skipped,
      };
    }
    if (findingsFile) {
      const findings = loadConsistencyFindings(findingsFile);
      for (const finding of findings.findings) {
        const { object, created } = db.put(mcFindingObjectInput(finding, mcTool));
        if (created) minted++;
        else deduped++;
        objects.push({
          id: object.id,
          // anchored model face: first backlink entity, else the check id (honest)
          model: finding.backlinks.find((b) => b.entity)?.entity ?? finding.check,
          status: finding.severity,
        });
      }
      inputs.findings = {
        file: findingsFile,
        contentHash: findings.contentHash,
        // report-level metadata lives here only — never in an object (Decision 1)
        generatedAt: findings.generatedAt,
        accepted: findings.findings.length,
        skipped: findings.skipped,
      };
    }
  } finally {
    db.close();
  }
  const envelope = {
    capturedAt: new Date().toISOString(),
    inputs,
    minted,
    deduped,
    objects,
  };
  stdoutLine(JSON.stringify(envelope, null, 2));
  return 0;
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => Promise.resolve(main(process.argv.slice(2))), { errorExit: 1 });
}
