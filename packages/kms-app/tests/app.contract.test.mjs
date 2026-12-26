// tests/app.contract.test.mjs — M2-WI2 Phase 2 unified-app contract suite.
// Covers: unauthenticated /health /metrics /openapi.json, 401 boundaries,
// one token reaching BOTH package faces, the Phase 5 openapi placeholder
// contract, and dual data-root init order / lock compatibility on temp dirs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataRootLockedError } from '../../kms-ingest/src/store.mjs';
import { createUnifiedApp } from '../server.mjs';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `kms-app-${label}-`));
}

async function withApp(options, fn) {
  const app = await createUnifiedApp({ port: 0, ...options });
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

test('unauthenticated faces answer 200 and everything else 401s without a token', async () => {
  const ingestRoot = tempRoot('ingest');
  const searchIndex = tempRoot('sindex');
  try {
    await withApp(
      {
        token: 'secret-token',
        ingestDataRoot: ingestRoot,
        searchIndexRoot: searchIndex,
      },
      async (app) => {
        for (const path of ['/health', '/metrics', '/openapi.json']) {
          const res = await fetch(`${app.url}${path}`);
          assert.equal(res.status, 200, `${path} is public`);
          assert.equal(res.headers.get('content-type')?.includes('application/json'), true);
        }
        for (const path of ['/r/NopKmsIngestApi__capabilities', '/r/NopKmsSearchApi__libraries', '/nope']) {
          const res = await fetch(`${app.url}${path}`);
          assert.equal(res.status, 401, `${path} requires a token`);
        }
      },
    );
  } finally {
    rmSync(ingestRoot, { recursive: true, force: true });
    rmSync(searchIndex, { recursive: true, force: true });
  }
});

test('a wrong token answers 401 and never reaches a package handler', async () => {
  const ingestRoot = tempRoot('ingest');
  const searchIndex = tempRoot('sindex');
  try {
    await withApp(
      { token: 'secret-token', ingestDataRoot: ingestRoot, searchIndexRoot: searchIndex },
      async (app) => {
        const wrong = await fetch(`${app.url}/r/NopKmsIngestApi__capabilities`, {
          headers: { authorization: 'Bearer wrong' },
        });
        assert.equal(wrong.status, 401);
        const body = await wrong.json();
        assert.match(body.error, /bearer token/i);
        const garbage = await fetch(`${app.url}/r/NopKmsSearchApi__libraries`, {
          headers: { authorization: 'Basic abc' },
        });
        assert.equal(garbage.status, 401);
      },
    );
  } finally {
    rmSync(ingestRoot, { recursive: true, force: true });
    rmSync(searchIndex, { recursive: true, force: true });
  }
});

test('the shared token reaches BOTH mounted packages (ingest + search canonical op)', async () => {
  const ingestRoot = tempRoot('ingest');
  const searchIndex = tempRoot('sindex');
  try {
    await withApp(
      { token: 'shared-token', ingestDataRoot: ingestRoot, searchIndexRoot: searchIndex },
      async (app) => {
        const caps = await fetch(`${app.url}/r/NopKmsIngestApi__capabilities`, {
          headers: { authorization: 'Bearer shared-token' },
        });
        assert.equal(caps.status, 200);
        const capsBody = await caps.json();
        assert.equal(typeof capsBody.data?.service, 'string');

        const libs = await fetch(`${app.url}/r/NopKmsSearchApi__libraries`, {
          headers: { authorization: 'Bearer shared-token' },
        });
        assert.equal(libs.status, 200);
        const libsBody = await libs.json();
        // canonical ApiResponse envelope from the search face
        assert.equal(libsBody.status, 0);
        assert.equal(libsBody.data.default, 'default');
      },
    );
  } finally {
    rmSync(ingestRoot, { recursive: true, force: true });
    rmSync(searchIndex, { recursive: true, force: true });
  }
});

test('/openapi.json serves the merged canonical document (Phase 5)', async () => {
  const ingestRoot = tempRoot('ingest');
  const searchIndex = tempRoot('sindex');
  try {
    await withApp(
      { token: 't', ingestDataRoot: ingestRoot, searchIndexRoot: searchIndex },
      async (app) => {
        const res = await fetch(`${app.url}/openapi.json`);
        assert.equal(res.status, 200);
        const doc = await res.json();
        assert.equal(doc.openapi, '3.1.0');
        const paths = Object.keys(doc.paths);
        // zero legacy remnants (map §4)
        for (const p of paths) {
          assert.equal(p.includes('/v1/'), false, `no legacy path: ${p}`);
          assert.equal(p.includes('KnowledgeQueryApi'), false, `no old BizObj: ${p}`);
          assert.equal(p.includes('KnowledgeWikiApi'), false, `no old BizObj: ${p}`);
        }
        assert.equal(paths.includes('/'), false, 'no ingest banner path in the merged doc');
        assert.equal(paths.includes('/openapi.json'), false, 'no self path in the merged doc');
      },
    );
  } finally {
    rmSync(ingestRoot, { recursive: true, force: true });
    rmSync(searchIndex, { recursive: true, force: true });
  }
});

test('dual data-root init order: ingest opens first and its lock excludes a second app instance', async () => {
  const ingestRoot = tempRoot('ingest');
  const searchIndex = tempRoot('sindex');
  try {
    await withApp(
      { token: 't', ingestDataRoot: ingestRoot, searchIndexRoot: searchIndex },
      async (app) => {
        assert.equal(app.ingestRuntime.store != null, true, 'ingest store opened first');
        // Init order is deterministic: the ingest data-root lock is held before
        // the search index is opened; a second app instance on the same root
        // must fail with the lock error instead of corrupting shared state.
        await assert.rejects(
          () =>
            createUnifiedApp({
              port: 0,
              token: 't',
              ingestDataRoot: ingestRoot,
              searchIndexRoot: searchIndex,
            }),
          (error) => error instanceof DataRootLockedError,
        );
        // the first app still serves after the rejected second instance
        const res = await fetch(`${app.url}/health`);
        assert.equal(res.status, 200);
      },
    );
  } finally {
    rmSync(ingestRoot, { recursive: true, force: true });
    rmSync(searchIndex, { recursive: true, force: true });
  }
});

test('without a token the app runs open (loopback dev semantics) and both faces still answer', async () => {
  const ingestRoot = tempRoot('ingest');
  const searchIndex = tempRoot('sindex');
  try {
    await withApp(
      { token: null, ingestDataRoot: ingestRoot, searchIndexRoot: searchIndex },
      async (app) => {
        const caps = await fetch(`${app.url}/r/NopKmsIngestApi__capabilities`);
        assert.equal(caps.status, 200);
        const libs = await fetch(`${app.url}/r/NopKmsSearchApi__libraries`);
        assert.equal(libs.status, 200);
      },
    );
  } finally {
    rmSync(ingestRoot, { recursive: true, force: true });
    rmSync(searchIndex, { recursive: true, force: true });
  }
});

test('a non-loopback bind without a token refuses to start (fail closed)', async () => {
  await assert.rejects(
    () => createUnifiedApp({ port: 0, host: '0.0.0.0', token: null }),
    (error) => error.name === 'ConfigError',
  );
});
