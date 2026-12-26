#!/usr/bin/env node
// cli.mjs — the local KMS CLI (M2-WI2 Phase 6, AC8): `ingest`, `search`, `index`.
//
// Business Rules (requirement §Business Rules): the local CLI and the HTTP
// canonical face share the SAME core functions — no server is started here.
//   ingest  -> packages/kms-ingest jobs.createJob intake + runner + waitForJob
//   search  -> packages/kms-search ServiceState.open + src/search.ts search()
//   index   -> packages/kms-search index.ts main (the indexer itself)

import { mkdtempSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadConfig as loadIngestConfig } from '../kms-ingest/src/config.mjs';
import { createIngestRuntime } from '../kms-ingest/server.mjs';
import { FORMATS, formatOfFilename } from '../kms-ingest/src/formats.mjs';

const searchConfigMod = await import('../kms-search/src/config.ts');
const searchHttp = await import('../kms-search/src/http.ts');
const searchMod = await import('../kms-search/src/search.ts');

const USAGE = `kms — local CLI (no server started)

Usage:
  kms ingest <file...> [options]    submit document(s) to the pipeline and wait
  kms search <query> [options]      run one retrieval against a local index
  kms index [options]               (re)build the retrieval index

Options (ingest):
  --data-root <dir>   ingest data root (default: a temp root for one-shot runs)
  --until <S0..S6>    stop after this pipeline stage
  --timeout <sec>     wait deadline (default 300)

Options (search):
  --index-root <dir>  search index root (default: packages/kms-search/index-data)
  --corpus <dir>      analyzed corpus root (default: repo root analyzed/)
  --limit <n>         max hits (default 8)

Options (index):
  --root <dir>        corpus root passed to the indexer
  --config <yaml>     indexer config
`;

function argValue(argv, name, fallback = undefined) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : fallback;
}

const VALUE_FLAGS = ['--until', '--timeout', '--data-root', '--ingest-cli', '--corpus', '--index-root', '--limit', '--root', '--config'];

function positionals(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (VALUE_FLAGS.includes(argv[i])) i += 1;
    else if (!argv[i].startsWith('--')) out.push(argv[i]);
  }
  return out;
}

async function ingestCmd(argv) {
  const files = positionals(argv);
  if (!files.length) {
    process.stderr.write('kms ingest: at least one file is required\n');
    return 2;
  }
  for (const file of files) statSync(file);
  const dataRoot =
    argValue(argv, '--data-root') ??
    mkdtemp('kms-cli-ingest-');
  const until = argValue(argv, '--until');
  const timeoutSec = Number(argValue(argv, '--timeout', 300));

  const loaded = loadIngestConfig({
    argv: { 'data-root': dataRoot, 'ingest-cli': argValue(argv, '--ingest-cli') ?? undefined },
  });
  const config = loaded.config;
  const log = {
    debug() {}, info() {}, warn() {}, error() {},
    event(name, fields = {}) { process.stderr.write(`kms: ${name} ${JSON.stringify(fields)}\n`); },
  };
  const runtime = await createIngestRuntime({ config, log, now: Date.now });
  await runtime.start();
  try {
    const jobIds = [];
    for (const file of files) {
      const bytes = readFileSync(file);
      const url = new URL(
        `http://localhost/f/upload?${new URLSearchParams({
          ...(until ? { until } : {}),
          filename: file.split('/').pop(),
        })}`,
      );
      const outcome = await runtime.jobs.createJob({
        req: {
          headers: {
            'content-type':
              FORMATS.find((entry) =>
                entry.extensions.includes(file.toLowerCase().split('.').pop() ?? ''),
              )?.contentTypes?.[0] ?? 'application/octet-stream',
            'x-filename': file.split('/').pop(),
            'content-length': String(bytes.length),
          },
          [Symbol.asyncIterator]: async function* () {
            yield bytes;
          },
        },
        url,
        query: Object.fromEntries(url.searchParams),
        requestId: `cli_${Date.now().toString(36)}`,
      });
      if (outcome.kind === 'batch') jobIds.push(...outcome.jobs.map((j) => j.id));
      else jobIds.push(outcome.job.id);
    }
    for (const id of jobIds) {
      const waited = await runtime.jobs.waitForJob({ params: { id }, query: { timeout: String(Math.min(timeoutSec, 120)) } });
      let job = waited.job;
      const deadline = Date.now() + timeoutSec * 1000;
      while (!['succeeded', 'failed', 'cancelled', 'expired'].includes(job.status) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
        job = await runtime.jobs.getJob({ params: { id } });
      }
      process.stdout.write(
        `${JSON.stringify({ jobId: id, status: job.status, error: job.error, result: job.result ? { workdir: job.result.workdir, zip: job.result.zip } : null })}\n`,
      );
      if (job.status !== 'succeeded') return 1;
    }
    return 0;
  } finally {
    await runtime.stop();
  }
}

function mkdtemp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function searchCmd(argv) {
  const positional = positionals(argv);
  const query = positional.join(' ').trim();
  if (!query) {
    process.stderr.write('kms search: a query is required\n');
    return 2;
  }
  const root = searchConfigMod.REPO_ROOT;
  const config = await searchConfigMod.loadConfig({});
  if (argv.includes('--corpus')) config.corpus = argValue(argv, '--corpus');
  const indexRoot = argValue(argv, '--index-root');
  const limit = Number(argValue(argv, '--limit', 8));
  const resolvedIndexRoot = indexRoot
    ? resolve(indexRoot)
    : searchConfigMod.resolvePath(config.index.root, searchConfigMod.PACKAGE_ROOT);
  const state = await searchHttp.ServiceState.open({
    config,
    root,
    indexRoot: resolvedIndexRoot,
    log: () => {},
  });
  try {
    if (!state.store) {
      process.stderr.write(`kms search: no index at ${resolvedIndexRoot} — run \`kms index\` first\n`);
      return 1;
    }
    const result = await searchMod.search(state.store, state.embedder, state.config, {
      q: query,
      limit,
    });
    process.stdout.write(
      `${JSON.stringify(
        {
          q: query,
          total: result.total,
          results: (result.results ?? []).map((hit) => ({
            doc: hit.doc,
            chapterFile: hit.chapterFile,
            score: hit.score,
            textSnippet: hit.textSnippet,
          })),
        },
        null,
        2,
      )}\n`,
    );
    return result.total > 0 ? 0 : 1;
  } finally {
    state.close();
  }
}

async function indexCmd(argv) {
  const { main: indexMain } = await import('../kms-search/index.ts');
  const args = [];
  const root = argValue(argv, '--root');
  const config = argValue(argv, '--config');
  if (root) args.push('--root', root);
  if (config) args.push('--config', config);
  args.push('--json');
  return indexMain(args);
}

export async function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(USAGE);
    return command ? 0 : 2;
  }
  if (command === 'ingest') return ingestCmd(argv.slice(1));
  if (command === 'search') return searchCmd(argv.slice(1));
  if (command === 'index') return indexCmd(argv.slice(1));
  process.stderr.write(`kms: unknown command: ${command}\n\n${USAGE}`);
  return 2;
}


function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}
// realpath comparison: symlinked path components (/tmp -> /private/tmp) must
// not silently skip main in a copied/deployed tree (M2-WI3 deploy drill).
if (isMainModule()) {
  const code = await main();
  if (Number.isInteger(code)) process.exitCode = code;
}
