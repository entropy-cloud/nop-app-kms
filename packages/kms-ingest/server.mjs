#!/usr/bin/env node
// server.mjs — the service entry point: `serve` and `check-config`.
//
// Precedence: built-in defaults < JSON config file < environment < CLI flags.

import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { createAuthGate } from './src/auth.mjs';
import { createCallbackDispatcher } from './src/callbacks.mjs';
import { ConfigError, loadConfig, resolveCallbackSecret } from './src/config.mjs';
import { FORMATS } from './src/formats.mjs';
import { createDiskGuard, createRateLimiter } from './src/guards.mjs';
import { createDependencyProbe, probeHealth } from './src/health.mjs';
import { createFileRegistry } from './src/files.mjs';
import { createJobsService } from './src/jobs.mjs';
import { startServer } from './src/lifecycle.mjs';
import { createLogger } from './src/log.mjs';
import { createMetrics } from './src/metrics.mjs';
import { createPublisher } from './src/publish.mjs';
import { buildRoutes } from './src/routes.mjs';
import { createRetentionSweeper } from './src/retention.mjs';
import { createRunner } from './src/runner.mjs';
import { DataRootLockedError, JobStore } from './src/store.mjs';
import { VERSION } from './src/version.mjs';
import { createWorker } from './src/worker.mjs';

const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', '::1', 'localhost']);

export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.includes(String(host ?? ''));
}

// The dependency probe is one child process; DOC_PIPELINE_FORMATS is written
// from the service format registry so the probe's MinerU policy and intake
// cannot drift (a consistency test pins env.example to the same value).
export function dependencyProbeEnv(env = process.env) {
  return { ...env, DOC_PIPELINE_FORMATS: FORMATS.map((entry) => entry.format).join(',') };
}

const USAGE = `Usage: node server.mjs <command> [options]

Commands:
  serve          Start the HTTP service
  check-config   Print the resolved configuration and exit

Options:
  --config <path>      User JSON config file (relative paths resolve at the repo root)
  --host <addr>        Bind address (default 127.0.0.1)
  --port <n>           Bind port; 0 picks an ephemeral port (default 8130)
  --data-root <path>   Job/result data root (default pipeline-data)
  --ingest-cli <path>  Ingest pipeline entry point
  --workers <n>        Worker concurrency, 1..8 (default 1)
  --log-level <level>  debug | info | warn | error (default info)
  --log-dir <path>     Optional rotating log directory
  --help               Show this help
  --version            Show the service version

Precedence: defaults < config file < environment < CLI flags.

Exit codes:
  0  clean shutdown (SIGINT/SIGTERM)
  1  startup or bind failure
  2  invalid configuration, bad usage, or a data root held by another server
`;

function parse(argv) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      config: { type: 'string' },
      host: { type: 'string' },
      port: { type: 'string' },
      'data-root': { type: 'string' },
      'ingest-cli': { type: 'string' },
      workers: { type: 'string' },
      'log-level': { type: 'string' },
      'log-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  });
}

function reportInvalidConfig(error) {
  process.stderr.write(`pdf-pipeline: invalid-config at ${error.field}: ${error.message}\n`);
  return 2;
}

// Resolve the gate before the logger exists: the logger is built from the
// gate's resolved secrets so token values are redacted from every line.
function resolveGate(config) {
  return createAuthGate({ config, env: process.env });
}

// One runtime builder shared by the standalone `serve` command and the unified
// kms-app host (M2-WI2): the wiring below is the only place store/runner/jobs/
// routes come together, so both entries run the same core. Startup failures and
// a held data-root lock throw (StartupError / DataRootLockedError); callers map
// them to their own exit codes.
export async function createIngestRuntime({
  config,
  log,
  env = process.env,
  now = Date.now,
  callbackSecret = null,
}) {
  const startedAt = Date.now();
  const metrics = createMetrics({ startedAt, now });
  const rateLimiter = createRateLimiter({
    limitPerMinute: config.limits.uploadRatePerMinute,
    burst: config.limits.uploadBurst,
    now,
  });
  const diskGuard = createDiskGuard({
    dataRoot: config.storage.dataRoot,
    minFreeBytes: config.limits.minFreeBytes,
    log,
  });

  const startup = probeHealth({ config, startedAt, now });
  if (!startup.ok) {
    // Fail fast before binding: a service that cannot work should not hold a port.
    const error = new Error('startup prerequisites are not met');
    error.name = 'StartupError';
    error.details = { reasons: startup.reasons, storage: startup.storage, pipeline: startup.pipeline };
    log.error({ event: 'server.failed', message: error.message, reasons: startup.reasons });
    throw error;
  }

  // Advisory and bounded: the record is projected into /health and
  // /v1/capabilities, and a failure never prevents serving.
  const dependencyRecord = await createDependencyProbe({
    config,
    env: dependencyProbeEnv(env),
  })();
  const dependencies = () => dependencyRecord;

  let store;
  try {
    store = await JobStore.open({ dataRoot: config.storage.dataRoot, now, log });
  } catch (error) {
    if (error instanceof DataRootLockedError) {
      log.error({
        event: 'server.lock-held',
        message: error.message,
        owner: error.details?.owner ?? null,
        reason: error.details?.reason ?? null,
      });
    }
    throw error;
  }

  // One publisher per server: the worker and the admin route share the
  // per-job mutex, so they serialize instead of copying twice.
  const publisher = createPublisher({ store, config, log, now });
  const worker = createWorker({ store, config, log, now, publisher });
  const dispatcher =
    callbackSecret === null
      ? null
      : createCallbackDispatcher({ store, config, log, secret: callbackSecret });
  // Declared before the runner: the settle hook reads it at call time, so the
  // dispatcher can be created after the runner without a TDZ hole.
  const runner = createRunner({
    store,
    config,
    log,
    now,
    worker,
    metrics,
    onSettled: () => dispatcher?.wake(),
  });
  const retention = createRetentionSweeper({
    store,
    intervalMs: config.limits.retentionSweepMs,
    log,
    now,
    metrics,
  });
  const health = () =>
    probeHealth({
      config,
      startedAt,
      now,
      summary: () => store.summary(),
      workerStatus: () => runner.status(),
      dependencies,
    });
  const jobs = createJobsService({
    store,
    config,
    log,
    now,
    notify: () => runner.wake(),
    runner,
    retention,
    metrics,
    rateLimiter,
    diskGuard,
    publisher,
    callbacks: () =>
      dispatcher?.status() ?? { pending: 0, delivered: 0, failed: 0, inFlight: 0 },
  });
  const files = createFileRegistry({ dataRoot: config.storage.dataRoot, now });
  const routes = buildRoutes({ config, health, jobs, files, now, log, dependencies });

  async function start() {
    await runner.start();
    dispatcher?.start();
    // One sweep after recovery, then the unref'ed interval.
    await retention.sweep();
    retention.start();
  }

  // Fixed order: runner, dispatcher, retention, store. Every component stops
  // before the store it reads is closed.
  async function stop() {
    await runner.stop().catch(() => {});
    await dispatcher?.stop().catch(() => {});
    retention.stop();
    await store.close().catch(() => {});
  }

  return {
    routes,
    health,
    jobs,
    files,
    store,
    runner,
    retention,
    metrics,
    dispatcher,
    start,
    stop,
    callbackSecret,
  };
}

async function serve(config) {
  let gate;
  let callbackSecret = null;
  try {
    gate = resolveGate(config);
    // Resolved before the logger exists so the value is redacted from every
    // line; enabled-without-secret exits 2 before bind.
    callbackSecret = resolveCallbackSecret(config);
  } catch (error) {
    if (error instanceof ConfigError) return reportInvalidConfig(error);
    throw error;
  }

  // Fail closed: a LAN bind without a required, resolvable token never starts.
  if (!isLoopbackHost(config.server.host)) {
    if (config.auth.required !== true || gate.tokenCount === 0) {
      process.stderr.write(
        `pdf-pipeline: invalid-config at auth.required: a non-loopback bind (${config.server.host}) requires auth.required and at least one resolved token\n`,
      );
      return 2;
    }
  }

  const log = createLogger({
    level: config.log.level,
    dir: config.log.dir,
    secrets: [...gate.secrets, ...(callbackSecret === null ? [] : [callbackSecret])],
  });
  const now = Date.now;

  let runtime;
  try {
    runtime = await createIngestRuntime({ config, log, now, callbackSecret });
  } catch (error) {
    if (error instanceof DataRootLockedError) return 2;
    if (error?.name === 'StartupError') return 1;
    throw error;
  }
  const { routes, metrics } = runtime;

  let running;
  try {
    running = await startServer({
      config,
      log,
      now,
      routes,
      authenticate: gate.authenticate,
      metrics,
    });
  } catch (error) {
    await runtime.stop();
    log.error({
      event: 'server.failed',
      message: error.message,
      code: error.details?.code ?? error.code ?? null,
    });
    return 1;
  }

  try {
    await runtime.start();
  } catch (error) {
    // A runner that cannot start means no job will ever run: close the HTTP
    // server and the store instead of serving a dead queue.
    log.error({ event: 'server.failed', message: error.message, code: error.code ?? null });
    await running.close().catch(() => {});
    await runtime.stop();
    return 1;
  }

  log.event('server.started', { host: config.server.host, port: running.port });

  return new Promise((resolve) => {
    let stopping = false;
    const shutdown = async (signal) => {
      if (stopping) {
        // Deliberately no store.close(): the lock is taken over as stale next start.
        log.event('server.forced', { signal });
        process.exit(signal === 'SIGINT' ? 130 : 143);
      }
      stopping = true;
      try {
        await running.close();
      } catch (error) {
        log.error({ event: 'server.close-failed', message: error.message });
      }
      try {
        await runtime.stop();
      } catch (error) {
        log.error({ event: 'server.stop-failed', message: error.message });
      }
      log.event('server.stopped', { signal });
      resolve(0);
    };
    process.on('SIGINT', () => {
      void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
      void shutdown('SIGTERM');
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parse(argv);
  } catch (error) {
    process.stderr.write(`pdf-pipeline: ${error.message}\n\n${USAGE}`);
    return 2;
  }

  const { values, positionals } = parsed;

  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  const command = positionals[0];
  if (!command) {
    process.stderr.write(`pdf-pipeline: missing command\n\n${USAGE}`);
    return 2;
  }
  if (command !== 'serve' && command !== 'check-config') {
    process.stderr.write(`pdf-pipeline: unknown command: ${command}\n\n${USAGE}`);
    return 2;
  }

  let loaded;
  try {
    loaded = loadConfig({
      configPath: values.config ?? null,
      argv: {
        host: values.host,
        port: values.port,
        'data-root': values['data-root'],
        'ingest-cli': values['ingest-cli'],
        workers: values.workers,
        'log-level': values['log-level'],
        'log-dir': values['log-dir'],
      },
    });
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`pdf-pipeline: invalid-config at ${error.field}: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`pdf-pipeline: ${error.message}\n`);
    return 2;
  }

  if (command === 'check-config') {
    // It binds nothing, so the bind rule does not apply, but the token schema
    // and the gate resolution are the same as at startup.
    let gate;
    try {
      gate = resolveGate(loaded.config);
    } catch (error) {
      if (error instanceof ConfigError) return reportInvalidConfig(error);
      throw error;
    }
    const callbacks = loaded.config.callbacks;
    const rawSecret = process.env[callbacks.secretEnv];
    const secretPresent = typeof rawSecret === 'string' && rawSecret.trim() !== '';
    process.stderr.write(
      `pdf-pipeline: auth required=${gate.required} tokens=${gate.tokenCount}\n`,
    );
    process.stderr.write(
      `pdf-pipeline: callbacks enabled=${callbacks.enabled} secretPresent=${secretPresent}\n`,
    );
    if (callbacks.enabled && !secretPresent) {
      return reportInvalidConfig(
        new ConfigError(
          'callbacks.secretEnv',
          `${callbacks.secretEnv} must be set when callbacks are enabled`,
        ),
      );
    }
    process.stdout.write(`${JSON.stringify(loaded.config, null, 2)}\n`);
    return 0;
  }

  return serve(loaded.config);
}


function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}
if (isMainModule()) {
  const code = await main();
  if (Number.isInteger(code)) process.exitCode = code;
}
