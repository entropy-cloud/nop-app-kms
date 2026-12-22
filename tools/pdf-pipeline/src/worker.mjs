// src/worker.mjs — one claimed job, one ingest child, one terminal record.
//
// The worker owns the child process (argv, environment, log capture, stage
// progress, timeout and cancel escalation) and classifies its exit. The store
// stays the only record writer: the worker reports through finish/updateProgress.
// The scheduler that claims jobs and the HTTP runner are M1-WI4.

import { spawn } from 'node:child_process';
import { open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { REPO_ROOT, resolveRepoPath } from './config.mjs';
import { sourceStem } from './formats.mjs';
import { isConverterProvenance } from './job.mjs';
import { readConverterMeta } from './meta-yaml.mjs';
import { packageJob } from './packager.mjs';
import { createLineSplitter, createProgressParser } from './progress.mjs';

const MAX_TAIL_LINES = 50;

function toPosix(value) {
  return value.split(path.sep).join('/');
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function listWorkitems(workdir) {
  const base = path.join(workdir, 'workitems');
  const found = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) found.push(toPosix(path.relative(base, full)));
    }
  }
  await walk(base);
  return found.sort();
}

// Converter provenance from the packaged workdir. Missing, malformed or
// unreadable meta.yaml is null; it can never change the job's status.
async function readConverter(workdir) {
  let text;
  try {
    text = await readFile(path.join(workdir, 'conversion', 'meta.yaml'), 'utf8');
  } catch {
    return null;
  }
  const parsed = readConverterMeta(text);
  return isConverterProvenance(parsed) ? parsed : null;
}

export function createWorker({
  store,
  config,
  log,
  now = Date.now,
  spawnImpl = spawn,
  packager = packageJob,
  publisher = null,
} = {}) {
  if (!store) throw new TypeError('createWorker requires the job store');
  if (!config) throw new TypeError('createWorker requires the service config');

  const clock = typeof now === 'function' ? now : () => now;
  const stages = config.pipeline.stages;
  const parser = createProgressParser({ stages });
  const pollMs = config.workers.pollMs;
  const killGraceMs = config.workers.killGraceMs;
  const maxDurationMs = config.limits.maxJobDurationMs;
  const ingestCli = resolveRepoPath(config.pipeline.ingestCli);

  async function run(job, { signal } = {}) {
    const paths = await store.jobPaths(job);
    const expectedWorkdir = path.join(paths.outputRoot, sourceStem(job.input.filename));

    function summarize(record, { durationMs, signalName, workdir }) {
      return {
        outcome: record.status === 'succeeded' ? 'succeeded' : record.error.reason,
        status: record.status,
        exitCode: record.exitCode,
        signal: signalName ?? null,
        durationMs,
        workdir,
        result: record.result,
        error: record.error,
      };
    }

    // The first check is the input file: a stale missingInput record leaves the
    // queue with an auditable failure instead of an eternal queued job.
    if (!(await pathExists(paths.inputPath))) {
      const error = {
        reason: 'invalid-input',
        message: 'Input file is missing',
        exitCode: null,
        details: { path: paths.inputPath },
      };
      const record = await store.finish(job.id, { status: 'failed', at: clock(), error });
      return summarize(record, { durationMs: 0, signalName: null, workdir: expectedWorkdir });
    }

    const argv = [
      ingestCli,
      '--input',
      paths.inputPath,
      '--output',
      paths.outputRoot,
      '--target',
      job.options.target,
    ];
    if (typeof job.options.until === 'string' && job.options.until !== '') {
      argv.push('--until', job.options.until);
    }
    // One index authority per service run: a named profile must carry its own
    // `retrieval.index: false`, and a default-profile run gets a service-owned
    // JSON overlay (JSON is valid YAML) that disables the ingest post-hook.
    // Only when publication owns the handoff; with it off the ingest config
    // keeps its own retrieval behavior unchanged.
    let configPath = null;
    if (job.options.profile !== 'default') {
      const profileConfig = config.pipeline.profiles?.[job.options.profile];
      if (typeof profileConfig === 'string' && profileConfig !== '') configPath = profileConfig;
    } else if (config.publish?.enabled) {
      configPath = path.join(paths.jobDir, 'service-overlay.json');
      await writeFile(configPath, `${JSON.stringify({ retrieval: { index: false } })}\n`);
    }
    if (configPath !== null) argv.push('--config', configPath);
    if (job.attempts > 1 && (await pathExists(path.join(expectedWorkdir, 'state.yaml')))) {
      argv.push('--resume');
    }

    // The ingest child never needs the service token or the callback signing
    // secret; every other operator variable is inherited unchanged.
    const childEnv = { ...process.env };
    delete childEnv.PDF_PIPELINE_TOKEN;
    delete childEnv.PDF_PIPELINE_TOKEN_PREVIOUS;
    delete childEnv[config.callbacks?.secretEnv ?? 'PDF_PIPELINE_CALLBACK_SECRET'];

    let child = null;
    let spawnError = null;
    try {
      child = spawnImpl(process.execPath, argv, {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: childEnv,
      });
    } catch (error) {
      spawnError = error;
    }
    // The duration clock starts immediately after spawn returns.
    const spawnAt = clock();

    // Exit listeners attach before any await: a spawn error is emitted on the
    // next tick and an unhandled 'error' event would crash the process.
    let exited = false;
    let exitPromise = null;
    if (child) {
      exitPromise = new Promise((resolve) => {
        let settled = false;
        const settle = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        child.once('error', (error) => {
          spawnError = error;
          settle({ code: null, signal: null });
        });
        child.once('close', (code, signalName) => {
          exited = true;
          settle({ code, signal: signalName });
        });
      });
    }

    let logHandle = null;
    try {
      logHandle = await open(paths.logPath, 'a');
    } catch (error) {
      log?.warn?.({ event: 'worker.log-open-failed', id: job.id, message: error.message });
    }

    let logChain = Promise.resolve();
    const tail = [];
    function appendLines(prefix, lines) {
      if (lines.length === 0) return;
      for (const line of lines) {
        tail.push(`[${prefix}] ${line}`);
        if (tail.length > MAX_TAIL_LINES) tail.splice(0, tail.length - MAX_TAIL_LINES);
      }
      if (!logHandle) return;
      const text = lines.map((line) => `[${prefix}] ${line}\n`).join('');
      logChain = logChain.then(() => logHandle.write(text)).catch((error) => {
        log?.warn?.({ event: 'worker.log-write-failed', id: job.id, message: error.message });
      });
    }

    let lastStageKey = null;
    let progressChain = Promise.resolve();
    function onStageLine(line) {
      const parsed = parser.parse(line);
      if (!parsed) return;
      const key = `${parsed.stageIndex}:${parsed.stage}`;
      if (key === lastStageKey) return;
      lastStageKey = key;
      progressChain = progressChain
        .then(() =>
          store.updateProgress(
            job.id,
            { stage: parsed.stage, stageIndex: parsed.stageIndex, totalStages: stages.length },
            { at: clock() },
          ),
        )
        .catch((error) => {
          // Progress is evidence, not authority: a failed write never kills the run.
          log?.warn?.({ event: 'worker.progress-failed', id: job.id, message: error.message });
        });
    }

    const outSplitter = createLineSplitter();
    const errSplitter = createLineSplitter();
    child?.stdout?.on('data', (chunk) => {
      for (const line of outSplitter.push(chunk)) {
        appendLines('out', [line]);
        onStageLine(line);
      }
    });
    child?.stderr?.on('data', (chunk) => {
      for (const line of errSplitter.push(chunk)) {
        appendLines('err', [line]);
        onStageLine(line);
      }
    });

    let timedOut = false;
    let cancelledBySignal = false;
    let terminateSent = false;
    let timeoutTimer = null;
    let killTimer = null;
    let pollTimer = null;
    let pollInFlight = Promise.resolve();

    function terminate() {
      if (terminateSent || exited) return;
      terminateSent = true;
      if (!child || typeof child.kill !== 'function') return;
      try {
        child.kill('SIGTERM');
      } catch (error) {
        log?.warn?.({ event: 'worker.terminate-failed', id: job.id, message: error.message });
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // The child is already gone; the close event is authoritative.
        }
      }, killGraceMs);
      killTimer.unref?.();
    }

    function poll() {
      pollInFlight = pollInFlight.then(async () => {
        try {
          const current = await store.get(job.id);
          if (current?.cancelRequested) terminate();
        } catch (error) {
          log?.warn?.({ event: 'worker.poll-failed', id: job.id, message: error.message });
        }
      });
    }

    const onAbort = () => {
      cancelledBySignal = true;
      terminate();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    if (child) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, maxDurationMs);
      timeoutTimer.unref?.();
      pollTimer = setInterval(poll, pollMs);
      pollTimer.unref?.();
    }
    const exit = exitPromise ? await exitPromise : { code: null, signal: null };
    const exitAt = clock();

    clearTimeout(timeoutTimer);
    clearInterval(pollTimer);
    clearTimeout(killTimer);
    if (signal) signal.removeEventListener('abort', onAbort);
    await pollInFlight;

    for (const line of outSplitter.flush()) {
      appendLines('out', [line]);
      onStageLine(line);
    }
    for (const line of errSplitter.flush()) appendLines('err', [line]);
    await logChain;
    await progressChain;
    await logHandle?.close().catch(() => {});

    // One final read: a cancel flag set just before exit must still be seen.
    let finalRecord = null;
    try {
      finalRecord = await store.get(job.id);
    } catch (error) {
      log?.warn?.({ event: 'worker.final-read-failed', id: job.id, message: error.message });
    }
    const flagCancelled = finalRecord?.cancelRequested === true;
    const actor = flagCancelled ? 'api' : 'worker';
    const durationMs = Math.max(0, exitAt - spawnAt);
    const at = clock();

    if (flagCancelled || cancelledBySignal) {
      const error = { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor } };
      const record = await store.finish(job.id, { status: 'cancelled', at, error });
      return summarize(record, { durationMs, signalName: exit.signal, workdir: expectedWorkdir });
    }

    if (timedOut) {
      const error = {
        reason: 'timeout',
        message: 'Job exceeded the maximum duration',
        exitCode: null,
        details: { maxJobDurationMs: maxDurationMs },
      };
      const record = await store.finish(job.id, { status: 'failed', at, exitCode: exit.code, error });
      return summarize(record, { durationMs, signalName: exit.signal, workdir: expectedWorkdir });
    }

    if (spawnError) {
      const error = {
        reason: 'invalid-input',
        message: 'Failed to start the ingest pipeline',
        exitCode: null,
        details: { code: spawnError.code ?? null, message: spawnError.message },
      };
      const record = await store.finish(job.id, { status: 'failed', at, error });
      return summarize(record, { durationMs, signalName: exit.signal, workdir: expectedWorkdir });
    }

    if (exit.code === 0) {
      // Provenance is read from the expected workdir BEFORE packaging and is
      // the single value for both the manifest and the record: the packaged
      // ZIP can never disagree with `result.converter`.
      const converter = await readConverter(expectedWorkdir);
      let packaged;
      try {
        packaged = await packager({ store, job, config, at, converter });
      } catch (error) {
        const packagingError = {
          reason: 'packaging-failed',
          message: 'Failed to package the job result',
          exitCode: null,
          details: {
            reason: error?.reason ?? error?.details?.reason ?? null,
            message: error?.message ?? String(error),
          },
        };
        const record = await store.finish(job.id, {
          status: 'failed',
          at,
          exitCode: null,
          error: packagingError,
        });
        return summarize(record, { durationMs, signalName: exit.signal, workdir: expectedWorkdir });
      }
      const result = {
        workdir: path.basename(packaged.workdir),
        zip: packaged.zip,
        files: packaged.files,
        converter,
        published: null,
      };
      const record = await store.finish(job.id, { status: 'succeeded', at, exitCode: 0, result });
      // Publication runs after the ZIP exists and before the slot is released.
      // `limits.maxJobDurationMs` bounds the child only; the handoff is bounded
      // by `publish.index.timeoutMs`, and its failure is recorded on the record,
      // never thrown at the runner.
      let published = record;
      if (publisher !== null && config.publish?.enabled) {
        try {
          published = await publisher.publish(record);
        } catch (error) {
          log?.warn?.({
            event: 'worker.publish-failed',
            id: job.id,
            reason: error?.reason ?? null,
            message: error?.message ?? String(error),
          });
        }
      }
      return summarize(published, { durationMs, signalName: exit.signal, workdir: packaged.workdir });
    }

    if (exit.code === 2) {
      const workitems = await listWorkitems(expectedWorkdir);
      const error = {
        reason: 'pipeline-halt',
        message: 'Pipeline halted for agent arbitration',
        exitCode: 2,
        details: { workitems },
      };
      const record = await store.finish(job.id, { status: 'failed', at, exitCode: 2, error });
      return summarize(record, { durationMs, signalName: exit.signal, workdir: expectedWorkdir });
    }

    if (exit.code !== null) {
      const error = {
        reason: 'pipeline-failed',
        message: `Pipeline exited with code ${exit.code}`,
        exitCode: exit.code,
        details: { code: exit.code, tail },
      };
      const record = await store.finish(job.id, { status: 'failed', at, exitCode: exit.code, error });
      return summarize(record, { durationMs, signalName: exit.signal, workdir: expectedWorkdir });
    }

    // A non-null code is handled above, so a null code here is a signal kill.
    const error = {
      reason: 'pipeline-failed',
      message: `Pipeline was terminated by ${exit.signal}`,
      exitCode: null,
      details: { signal: exit.signal, tail },
    };
    const record = await store.finish(job.id, { status: 'failed', at, exitCode: null, error });
    return summarize(record, { durationMs, signalName: exit.signal, workdir: expectedWorkdir });
  }

  return { run };
}
