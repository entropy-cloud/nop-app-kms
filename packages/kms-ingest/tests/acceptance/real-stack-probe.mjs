#!/usr/bin/env node
// tests/acceptance/real-stack-probe.mjs — the real-stack acceptance probe.
//
// This is NOT part of the default suite (the suite glob is *.test.mjs) and it is
// guarded again by PDF_PIPELINE_ACCEPTANCE=1: it starts the real server, runs the
// real ingest CLI and takes minutes. It never touches the real analyzed/ corpus
// or the real query index: every analyzed root is a temp directory and the index
// handoff is a stub that only records its argv.
//
// Modes:
//   --mode halt     a generated 3-page outline PDF through the service to the
//                   designed S1 halt (class E): failed/pipeline-halt/exit 2,
//                   preserved workdir, /result 409.
//   --mode mineru   the 286-page tcp-ip manual through S0-S2 with MinerU, then an
//                   opt-in publication whose index handoff is the stub.
//
// Usage:
//   PDF_PIPELINE_ACCEPTANCE=1 node packages/kms-ingest/tests/acceptance/real-stack-probe.mjs --mode halt
//   PDF_PIPELINE_ACCEPTANCE=1 node packages/kms-ingest/tests/acceptance/real-stack-probe.mjs \
//     --mode mineru --source /Volumes/data/projects/coblab-tal/docs/input/source-spec-tal/tcp-ip-programming-manual.pdf
//
// One JSON evidence object is printed on stdout; progress goes to stderr.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { buildPdf } from '../../../../tools/ingest-pipeline/tests/helpers/build-pdf.mjs';
import { PACKAGE_ROOT, REPO_ROOT } from '../../src/config.mjs';

const FAKE_DEADLINE_MS = 25 * 60 * 1000;
const WAIT_TIMEOUT_SEC = 120;

function log(message) {
  process.stderr.write(`[real-stack-probe] ${message}\n`);
}

function assert(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// --- server -----------------------------------------------------------------

function startServer({ root, configPath, env }) {
  const child = spawn(
    process.execPath,
    [
      path.join(PACKAGE_ROOT, 'server.mjs'),
      'serve',
      '--port',
      '0',
      '--data-root',
      path.join(root, 'data'),
      '--config',
      configPath,
    ],
    { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], env },
  );
  const lines = [];
  let buffer = '';
  let resolveStarted;
  let rejectStarted;
  const started = new Promise((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });
  started.catch(() => {});

  const timer = setTimeout(() => {
    rejectStarted(new Error(`server.started not seen; stderr:\n${lines.join('\n')}`));
  }, 20000);
  timer.unref?.();

  const onData = (chunk) => {
    buffer += chunk.toString();
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      lines.push(line);
      try {
        const parsed = JSON.parse(line);
        if (parsed?.event === 'server.started') {
          clearTimeout(timer);
          resolveStarted(parsed);
        }
      } catch {
        // not a JSON log line
      }
    }
  };
  child.stderr.on('data', onData);
  child.stdout.on('data', onData);
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  exited.then(({ code }) => {
    rejectStarted(new Error(`server exited ${code} before start; stderr:\n${lines.join('\n')}`));
  });

  return { child, lines, started, exited };
}

async function stopServer(handle) {
  if (!handle || handle.child.exitCode !== null) return;
  handle.child.kill('SIGTERM');
  const timeout = sleep(15000).then(() => 'timeout');
  const outcome = await Promise.race([handle.exited, timeout]);
  if (outcome === 'timeout') {
    handle.child.kill('SIGKILL');
    await handle.exited;
  }
}

// --- HTTP -------------------------------------------------------------------

async function requestJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body = null;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    body = null;
  }
  return { response, body };
}

async function uploadPdf(base, pdfPath, query) {
  const bytes = await readFile(pdfPath);
  const { response, body } = await requestJson(`${base}/v1/jobs${query}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/pdf',
      'x-filename': path.basename(pdfPath),
    },
    body: bytes,
  });
  assert(response.status === 202, `upload accepted (got ${response.status}: ${JSON.stringify(body)})`);
  return body.data.job;
}

async function getJob(base, id) {
  const { response, body } = await requestJson(`${base}/v1/jobs/${id}`);
  assert(response.status === 200, `job readable (got ${response.status})`);
  return body.data.job;
}

async function waitJob(base, id, predicate, { deadlineMs, label, intervalMs = 2000 }) {
  const deadline = Date.now() + deadlineMs;
  let job = null;
  while (Date.now() < deadline) {
    job = await getJob(base, id);
    if (predicate(job)) return job;
    if (job.status === 'failed' || job.status === 'cancelled') return job;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(job)}`);
}

// --- mode: halt -------------------------------------------------------------

// Pinned input: the exact buildPdf call the halt evidence was recorded with.
// The model's S1 vote is a real decision; if it ever stops halting, the probe
// fails loudly instead of pretending.
function haltPdf() {
  return buildPdf({
    pages: [
      { text: 'Chapter 1\nOverview\nThis document describes a small system.' },
      { text: 'Chapter 2\nDetails\nMore details follow.' },
      { text: 'Chapter 3\nAppendix\nClosing notes.' },
    ],
    outline: [
      { title: 'Chapter 1 Overview', page: 1, depth: 1 },
      { title: 'Chapter 2 Details', page: 2, depth: 1 },
      { title: 'Chapter 3 Appendix', page: 3, depth: 1 },
    ],
  });
}

async function runHalt({ root, env }) {
  const pdfPath = path.join(root, 'halt-outline.pdf');
  const bytes = haltPdf();
  await writeFile(pdfPath, bytes);
  const configPath = path.join(root, 'service-halt.json');
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        limits: { minFreeBytes: 1 },
        pipeline: { ingestCli: 'tools/ingest-pipeline/cli.mjs' },
        workers: { concurrency: 1 },
      },
      null,
      2,
    )}\n`,
  );

  const handle = startServer({ root, configPath, env });
  const startedAt = Date.now();
  try {
    const info = await handle.started;
    const base = `http://127.0.0.1:${info.port}`;
    const job = await uploadPdf(base, pdfPath, '?until=S1');
    const waited = await waitJob(base, job.id, (current) => current.status === 'failed', {
      deadlineMs: 5 * 60 * 1000,
      label: 'the designed halt',
      intervalMs: 1000,
    });
    const durationMs = Date.now() - startedAt;

    assert(waited.status === 'failed', `halt status failed (got ${waited.status})`);
    assert(waited.error?.reason === 'pipeline-halt', `halt reason pipeline-halt (got ${waited.error?.reason})`);
    assert(waited.error?.exitCode === 2, `halt exit code 2 (got ${waited.error?.exitCode})`);
    assert(
      Array.isArray(waited.error?.details?.workitems) && waited.error.details.workitems.length > 0,
      'halt carries non-empty workitems',
    );

    const workdir = path.join(root, 'data', 'jobs', job.id, 'work', 'halt-outline');
    assert(existsSync(path.join(workdir, 'state.yaml')), 'the halted workdir keeps its state.yaml');
    for (const workitem of waited.error.details.workitems) {
      assert(existsSync(path.join(workdir, 'workitems', workitem)), `workitem preserved: ${workitem}`);
    }

    const result = await requestJson(`${base}/v1/jobs/${job.id}/result`);
    assert(result.response.status === 409, `halted /result is 409 (got ${result.response.status})`);
    assert(result.body?.error?.code === 'result-unavailable', 'halted /result code result-unavailable');

    return {
      mode: 'halt',
      input: {
        file: 'halt-outline.pdf',
        bytes: bytes.length,
        sha256: sha256(bytes),
        pages: 3,
        outlineEntries: 3,
      },
      jobId: job.id,
      status: waited.status,
      reason: waited.error.reason,
      exitCode: waited.error.exitCode,
      workitems: waited.error.details.workitems,
      resultHttpStatus: result.response.status,
      resultErrorCode: result.body?.error?.code,
      durationMs,
      deadlineMs: 5 * 60 * 1000,
    };
  } finally {
    await stopServer(handle);
  }
}

// --- mode: mineru -----------------------------------------------------------

async function writeIndexStub(root) {
  const argvFile = path.join(root, 'index-argv.json');
  const stub = path.join(root, 'index-stub.mjs');
  await writeFile(
    stub,
    [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));`,
      '',
    ].join('\n'),
  );
  return { stub, argvFile };
}

async function writeIngestProfile(root) {
  const profilePath = path.join(root, 'ingest-real-manual.yaml');
  await writeFile(
    profilePath,
    [
      '# acceptance probe config: class-A ruling for the TCP/IP manual + no ingest-side',
      '# retrieval handoff (the service publication is the single index authority).',
      'models:',
      '  classifier:',
      '    overrides:',
      '      - match: "tcp-ip-programming-manual"',
      '        class: A',
      '        reason: |',
      '          acceptance probe: HPE NonStop TCP/IP Programming Manual (875230-003) is a',
      '          programming/reference manual for the Guardian Sockets library - doc class A.',
      '          The ruling mirrors analyzed/tcp-ip-programming-manual/classify.yaml',
      '          (agent ruling 2026-12-07, rm23-WI5 source batch).',
      'retrieval:',
      '  index: false',
      '',
    ].join('\n'),
  );
  return profilePath;
}

async function runMineru({ root, env, source }) {
  assert(existsSync(source), `source PDF exists: ${source}`);
  const analyzedRoot = path.join(root, 'analyzed');
  const profilePath = await writeIngestProfile(root);
  const { stub, argvFile } = await writeIndexStub(root);
  const configPath = path.join(root, 'service-mineru.json');
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        limits: { minFreeBytes: 1, maxJobDurationMs: 1800000 },
        pipeline: {
          ingestCli: 'tools/ingest-pipeline/cli.mjs',
          profiles: { 'real-manual': profilePath },
        },
        publish: {
          enabled: true,
          analyzedRoot,
          onConflict: 'fail',
          index: {
            enabled: true,
            command: [
              process.execPath,
              stub,
              '--target',
              '{target}',
              '--corpus',
              '{analyzedRoot}',
              '--path',
              '{analyzedPath}',
            ],
            timeoutMs: 120000,
            routeTimeoutMs: 20000,
          },
        },
        workers: { concurrency: 1 },
      },
      null,
      2,
    )}\n`,
  );

  const handle = startServer({ root, configPath, env });
  const startedAt = Date.now();
  try {
    const info = await handle.started;
    const base = `http://127.0.0.1:${info.port}`;
    const job = await uploadPdf(base, source, '?profile=real-manual&until=S2');
    log(`job ${job.id} accepted; waiting for S0-S2 + publication (about 9 minutes)`);

    const waited = await waitJob(
      base,
      job.id,
      (current) =>
        current.status === 'succeeded' && (current.result?.published ?? null) !== null,
      { deadlineMs: FAKE_DEADLINE_MS, label: 'succeeded with a publication', intervalMs: 5000 },
    );
    const durationMs = Date.now() - startedAt;

    assert(waited.status === 'succeeded', `job succeeded (got ${waited.status}: ${JSON.stringify(waited.error)})`);
    assert(waited.result?.published?.status === 'succeeded', 'publication succeeded');
    assert(waited.result?.published?.index?.status === 'succeeded', 'index handoff succeeded');

    // The temp analyzed copy, never the real corpus.
    const publishedTarget = waited.result.published.target;
    const publishedDir = path.join(analyzedRoot, publishedTarget);
    assert(existsSync(path.join(publishedDir, 'state.yaml')), 'the published copy carries state.yaml');
    assert(existsSync(path.join(publishedDir, 'conversion', 'full.md')), 'the published copy carries conversion/full.md');
    assert(publishedDir.startsWith(analyzedRoot), 'the published copy is under the temp analyzed root');

    // The index stub received the temp corpus, not the real index.
    const argv = JSON.parse(await readFile(argvFile, 'utf8'));
    assert(argv.includes(analyzedRoot), `index argv carries the temp analyzed root: ${argv.join(' ')}`);
    assert(argv.includes('--target') && argv[argv.indexOf('--target') + 1] === publishedTarget, 'index argv target');
    assert(argv.includes(publishedDir), 'index argv carries the published path');

    // ZIP inspection: valid archive, the converted document and the state.
    const zipPath = path.join(root, 'result.zip');
    const response = await fetch(`${base}/v1/jobs/${job.id}/result`);
    assert(response.status === 200, `result download is 200 (got ${response.status})`);
    await writeFile(zipPath, Buffer.from(await response.arrayBuffer()));

    const list = spawnSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
    assert(list.status === 0, `unzip lists the archive: ${list.stderr}`);
    const entries = String(list.stdout).split('\n').filter((line) => line !== '');
    assert(entries.includes('state.yaml'), 'the ZIP carries state.yaml');
    assert(entries.includes('conversion/full.md'), 'the ZIP carries conversion/full.md');

    const tested = spawnSync('unzip', ['-t', zipPath], { encoding: 'utf8' });
    assert(tested.status === 0, `unzip -t passes: ${tested.stdout}`);

    const converted = spawnSync('unzip', ['-p', zipPath, 'conversion/full.md'], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    assert(converted.status === 0, 'conversion/full.md readable from the ZIP');
    const pageAnchors = (converted.stdout.match(/id="pdf-page-\d+"/g) ?? []).length;
    assert(pageAnchors === 286, `conversion/full.md carries 286 page anchors (got ${pageAnchors})`);

    return {
      mode: 'mineru',
      source,
      jobId: job.id,
      status: waited.status,
      published: waited.result.published,
      pageAnchors,
      zipEntries: entries.length,
      indexArgv: argv,
      durationMs,
      deadlineMs: FAKE_DEADLINE_MS,
    };
  } finally {
    await stopServer(handle);
  }
}

// --- entry ------------------------------------------------------------------

async function main() {
  const { values } = parseArgs({
    allowPositionals: false,
    options: {
      mode: { type: 'string' },
      source: { type: 'string' },
      'work-root': { type: 'string' },
      keep: { type: 'boolean', default: false },
    },
  });

  if (process.env.PDF_PIPELINE_ACCEPTANCE !== '1') {
    log('skipped: set PDF_PIPELINE_ACCEPTANCE=1 to run the real-stack probe');
    return 0;
  }
  const mode = values.mode;
  assert(mode === 'halt' || mode === 'mineru', '--mode must be halt or mineru');

  const root =
    values['work-root'] ?? (await mkdtemp(path.join(tmpdir(), `pdf-pipeline-acceptance-${mode}-`)));
  await mkdir(root, { recursive: true });
  log(`work root: ${root}`);

  const env = { ...process.env };
  let evidence;
  try {
    if (mode === 'halt') {
      evidence = await runHalt({ root, env });
    } else {
      assert(typeof values.source === 'string', '--source is required for --mode mineru');
      evidence = await runMineru({ root, env, source: path.resolve(values.source) });
    }
  } finally {
    if (!values.keep) await rm(root, { recursive: true, force: true });
    else log(`kept work root: ${root}`);
  }
  process.stdout.write(`${JSON.stringify(evidence)}\n`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`[real-stack-probe] FAILED: ${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
