#!/usr/bin/env node
// server.ts — query service CLI (design S2/S4):
//   serve  start the REST service (GET/POST /search, /health, /stats, /chapter,
//          /doc-structure, /baseline, /admin/reindex, /v1/*). The index is opened
//          read-only; a reindex run launched from /admin/reindex executes index.ts in a
//          child process and reloads this process's store + in-process vectors on success,
//          so the newly indexed chunks are searchable without a restart.
//   mcp    run the stdio MCP server exposing the same retrieval (WI-4b; explicit
//          opt-in — config server.mcp stays false by default).
//
// serve-mode shutdown is graceful (WI-O1 runbook): SIGTERM/SIGINT stops new connections,
// in-flight requests drain (capped at 10s), then handles close and the process exits 0.

import path from 'node:path';
import { loadConfig, REPO_ROOT, PACKAGE_ROOT, resolvePath } from './src/config.ts';
import { parseArgs, isEntrypoint, runMain } from './src/cli.ts';
import { ServiceState, startHttpServer, createReindexJob } from './src/http.ts';
import { RegistryDb } from './src/registry-db.ts';
import { createAdminApi } from './src/admin-api.ts';
import { runMcpStdio } from './src/mcp.ts';
import { makeStderrLog, makeRotatingLog } from './src/log.ts';

const USAGE = `server.ts — serve the knowledge-query retrieval interface

Usage:
  node server.ts serve [--root <repo-root>] [--config <config.yaml>] [--port <n>]
  node server.ts mcp   [--root <repo-root>] [--config <config.yaml>]
  node server.ts --help

Subcommands:
  serve    REST service: /search, /health, /stats, /chapter, /doc-structure, /baseline,
          /admin/reindex, /v1/* (index read-only; reindex runs in a child process)
  mcp      MCP stdio server: JSON-RPC over stdin/stdout (search/deepsearch/domain/chapter/stats)

Options:
  --root     repo root (default: ${REPO_ROOT})
  --config   user config yaml, deep-merged over config.default.yaml
  --port     override config server.port

Environment:
  KQS_LOG_DIR   when set, serve logs are appended to <dir>/server.log-<YYYY-MM-DD>
                (daily rotation, redacted); stderr always mirrors every line.
`;

async function commonSetup(args: Record<string, any>) {
  const root = path.resolve(String(args.root || REPO_ROOT));
  const config = await loadConfig(args.config ? { userConfig: path.resolve(args.config) } : {});
  if (args.port) config.server.port = Number(args.port);
  const indexRoot = resolvePath(config.index.root, PACKAGE_ROOT);
  return { root, config, indexRoot };
}

export async function main(argv: string[] = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const sub = args._[0];
  if (sub !== 'serve' && sub !== 'mcp') {
    process.stdout.write(USAGE);
    return 1;
  }
  const { root, config, indexRoot } = await commonSetup(args);
  // single redacting sink: every stderr line (incl. the HTTP 500 stack and MCP loop)
  // passes through redact() with the configured api-key value as an explicit secret
  const apiKey: string = config.deepsearch.provider['api-key'] || '';
  const logDir = process.env.KQS_LOG_DIR
    ? resolvePath(process.env.KQS_LOG_DIR, root)
    : config.server['log-dir']
      ? resolvePath(config.server['log-dir'], root)
      : null;
  const log = logDir
    ? makeRotatingLog('server', [apiKey], { dir: logDir })
    : makeStderrLog('server', [apiKey]);
  const state = await ServiceState.open({ config, root, indexRoot, log });
  if (!state.store) log(`warn: index not found at ${indexRoot}/kb.sqlite — run index.ts first`);
  // Optional SQLite project/token registry + Hono admin surface (feature off by default).
  if (config.server['registry-db']) {
    const registryFile = resolvePath(config.server['registry-db'], PACKAGE_ROOT);
    state.registryDb = new RegistryDb(registryFile);
    state.adminApp = createAdminApi({ config, registry: state.registryDb });
    log(`registry: ${registryFile} (admin API at /admin/api/*)`);
  }

  if (sub === 'serve') {
    const baselinePath = path.join(PACKAGE_ROOT, 'tests', 'fixtures', 'queries.yaml');
    // the console's rebuild button drives this; the job runs index.ts as a child
    const reindexRunner = createReindexJob(state, {
      indexScript: path.join(PACKAGE_ROOT, 'index.ts'),
      cwd: root,
      log: makeStderrLog('server', [apiKey]),
    });
    const server = await startHttpServer(state, {
      port: config.server.port,
      host: config.server.bind || '127.0.0.1',
      baselinePath,
      reindexRunner,
    });
    const bound = (server.address() as { port: number } | null)?.port ?? config.server.port;
    log(`serve: listening on http://127.0.0.1:${bound} (index: ${state.dbPath})`);
    const shutdown = (signal: string) => {
      // graceful drain (WI-O1): stop accepting, let in-flight requests finish (capped),
      // then release handles. A second signal force-exits immediately.
      if ((state as any).shuttingDown) {
        log('shutdown: second signal — exiting now');
        process.exit(0);
      }
      (state as any).shuttingDown = true;
      log(`shutdown: ${signal} received — draining in-flight requests (cap 10s)`);
      const finish = () => {
        try {
          state.close();
        } catch {
          /* idempotent */
        }
        process.exit(0);
      };
      {
        server.closeIdleConnections();
      }
      server.close(() => finish());
      const started = Date.now();
      const timer = setInterval(() => {
        const remaining = (state as any).activeRequests ?? 0;
        if (remaining <= 0 || Date.now() - started > 10_000) {
          clearInterval(timer);
          finish();
        }
      }, 100);
    };
    process.on('SIGINT', () => {
      shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
      shutdown('SIGTERM');
    });
    return undefined; // keep the process alive
  }

  // mcp: stdio loop
  log(`mcp: stdio server ready (index: ${state.dbPath})`);
  runMcpStdio({ getState: () => state, log });
  return undefined; // keep the process alive until stdin closes
}

if (isEntrypoint(import.meta.url)) {
  runMain(() => main());
}
