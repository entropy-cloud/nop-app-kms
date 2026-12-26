// tests/lineage.test.ts — WI13 `__lineage`: claimKey/uri selectors, span resolution,
// explicit missing/stale object shapes, library scoping, @selection and auth failures.
// Fixture bytes follow the pinned WI9 contract: body = untrimmed text after the page
// anchor's </a> up to the next anchor; chars=a-b are offsets into that body; textHash is
// the full 64-hex sha256 of the whole body.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

const FULL_MD = [
  'Fee schedule preamble.',
  '',
  '<a id="pdf-page-13"></a>',
  'Alpha body 0123456789.',
  'Second line of alpha.',
  '',
  '<a id="pdf-page-14"></a>',
  'Beta body 9876543210.',
  '',
].join('\n');
const BODY13 = '\nAlpha body 0123456789.\nSecond line of alpha.\n\n';
const BODY14 = '\nBeta body 9876543210.\n';
const URI13 = 'analyzed://alpha-doc/pdf-page-13#chars=12-22';
const URI14 = 'analyzed://alpha-doc/pdf-page-14#chars=1-10';
const URI99 = 'analyzed://alpha-doc/pdf-page-99#chars=0-1';
const hash = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex');

function fixture(t: any): string {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-lineage-'));
  const configPath = path.join(root, 'config.yaml');
  const registryPath = path.join(root, 'libraries.yaml');
  const alpha = path.join(root, 'alpha-corpus');
  const beta = path.join(root, 'beta-corpus');
  mkdirSync(path.join(alpha, 'alpha-doc', 'conversion'), { recursive: true });
  mkdirSync(beta, { recursive: true });
  writeFileSync(path.join(alpha, 'alpha-doc', 'conversion', 'full.md'), FULL_MD);
  writeFileSync(
    path.join(alpha, 'claims.yaml'),
    JSON.stringify(
      {
        claims: [
          {
            id: 'c-sync',
            claimKey: 'sync-window',
            statement: 'sync window fact',
            evidence: [{ uri: URI13, quote: '0123456789', textHash: hash(BODY13) }],
            status: 'confirmed',
            label: 'EXTRACTED',
            source: 'alpha-doc/chapter.md',
            compileKey: 'cp-1',
          },
          {
            id: 'c-dual',
            claimKey: 'dual',
            statement: 'two-span fact',
            evidence: [
              { uri: URI13, quote: '0123456789', textHash: hash(BODY13) },
              { uri: URI14, quote: 'Beta body', textHash: hash(BODY14) },
            ],
            status: 'confirmed',
            label: 'EXTRACTED',
            source: 'alpha-doc/chapter.md',
            compileKey: 'cp-2',
          },
          {
            id: 'c-missing',
            claimKey: 'missing-anchor',
            statement: 'unresolvable fact',
            evidence: [{ uri: URI99, quote: 'nothing' }],
            status: 'confirmed',
            label: 'EXTRACTED',
            source: 'alpha-doc/chapter.md',
            compileKey: 'cp-3',
          },
          {
            id: 'c-stale',
            claimKey: 'stale-status',
            statement: 'withdrawn fact',
            evidence: [{ uri: URI14, quote: 'Beta body', textHash: hash(BODY14) }],
            status: 'stale',
            label: 'EXTRACTED',
            source: 'alpha-doc/chapter.md',
            compileKey: 'cp-4',
          },
          {
            id: 'c-drift',
            claimKey: 'hash-drift',
            statement: 'changed fact',
            evidence: [{ uri: URI13, quote: '0123456789', textHash: '0'.repeat(64) }],
            status: 'confirmed',
            label: 'EXTRACTED',
            source: 'alpha-doc/chapter.md',
            compileKey: 'cp-5',
          },
        ],
      },
      null,
      2,
    ),
  );
  writeFileSync(
    configPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      `libraries: ${registryPath}`,
      'server:',
      '  auth-tokens:',
      '    - token: lineage-search',
      '      scopes: [search]',
      '    - token: lineage-graph',
      '      scopes: [graph]',
    ].join('\n'),
  );
  writeFileSync(
    registryPath,
    [
      'version: 1',
      'defaultLibrary: alpha',
      'libraries:',
      '  - id: alpha',
      '    name: Alpha',
      '    storage: { provider: filesystem, location: alpha-corpus }',
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/alpha/kb.sqlite }',
      '  - id: beta',
      '    name: Beta',
      '    storage: { provider: filesystem, location: beta-corpus }',
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      '    index: { path: index-data/beta/kb.sqlite }',
    ].join('\n'),
  );
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

async function serve(t: any): Promise<string> {
  const root = fixture(t);
  const config = await loadConfig({ userConfig: path.join(root, 'config.yaml') });
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  return `http://127.0.0.1:${(server.address() as any).port}`;
}

async function rpc(base: string, payload: any, token = 'lineage-search') {
  const r = await fetch(`${base}/r/KnowledgeQueryApi__lineage`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
}

void test('__lineage claimKey selector resolves the pinned page span', async (t) => {
  const base = await serve(t);
  const res = await rpc(base, {
    library: 'alpha',
    claimKey: 'sync-window',
    '@selection':
      'library,chains{claim{claimKey,status},uri,page,span{start,end},text,status},missing,stale',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 0);
  assert.deepEqual(Object.keys(res.body.data).sort(), ['chains', 'library', 'missing', 'stale']);
  assert.equal(res.body.data.library, 'alpha');
  assert.equal(res.body.data.chains.length, 1);
  const chain = res.body.data.chains[0];
  assert.deepEqual(Object.keys(chain).sort(), ['claim', 'page', 'span', 'status', 'text', 'uri']);
  assert.deepEqual(chain.claim, { claimKey: 'sync-window', status: 'confirmed' });
  assert.equal(chain.uri, URI13);
  assert.equal(chain.page, 13);
  assert.deepEqual(chain.span, { start: 12, end: 22 });
  assert.equal(chain.text, '0123456789');
  assert.equal(chain.status, 'resolved');
  assert.deepEqual(res.body.data.missing, []);
  assert.deepEqual(res.body.data.stale, []);
});

void test('__lineage uri selector resolves only the matching evidence item', async (t) => {
  const base = await serve(t);
  const res = await rpc(base, { library: 'alpha', uri: URI14 });
  assert.equal(res.body.status, 0);
  assert.equal(res.body.data.chains.length, 1);
  assert.equal(res.body.data.chains[0].uri, URI14);
  assert.equal(res.body.data.chains[0].text, 'Beta body');
  assert.equal(res.body.data.chains[0].claim.claimKey, 'dual');
  // A separately stale claim on the same URI is reported, never chained.
  assert.deepEqual(res.body.data.stale, [
    { claimKey: 'stale-status', uri: URI14, status: 'stale' },
  ]);
});

void test('__lineage missing and stale rows are explicit objects with stable shapes', async (t) => {
  const base = await serve(t);
  const missing = await rpc(base, { library: 'alpha', claimKey: 'missing-anchor' });
  assert.equal(missing.body.status, 0);
  assert.deepEqual(missing.body.data.chains, []);
  assert.equal(missing.body.data.missing.length, 1);
  assert.deepEqual(Object.keys(missing.body.data.missing[0]).sort(), ['claimKey', 'reason', 'uri']);
  assert.equal(missing.body.data.missing[0].claimKey, 'missing-anchor');
  assert.equal(missing.body.data.missing[0].uri, URI99);
  assert.match(missing.body.data.missing[0].reason, /pdf-page-99/);

  for (const key of ['stale-status', 'hash-drift']) {
    const stale = await rpc(base, { library: 'alpha', claimKey: key });
    assert.equal(stale.body.status, 0);
    assert.deepEqual(stale.body.data.chains, []);
    assert.equal(stale.body.data.missing.length, 0);
    assert.equal(stale.body.data.stale.length, 1);
    assert.deepEqual(Object.keys(stale.body.data.stale[0]).sort(), ['claimKey', 'status', 'uri']);
    assert.equal(stale.body.data.stale[0].claimKey, key);
    assert.equal(stale.body.data.stale[0].status, 'stale');
  }
  const unknown = await rpc(base, { library: 'alpha', claimKey: 'nope' });
  assert.deepEqual(unknown.body.data.missing, [
    { claimKey: 'nope', uri: '', reason: 'claim-not-found' },
  ]);
});

void test('__lineage never guesses a neighboring page on an unresolved URI', async (t) => {
  const base = await serve(t);
  const res = await rpc(base, { library: 'alpha', uri: URI99 });
  assert.equal(res.body.status, 0);
  assert.deepEqual(res.body.data.chains, []);
  assert.equal(res.body.data.missing.length, 1);
  assert.match(res.body.data.missing[0].reason, /missing anchor: pdf-page-99/);
});

void test('__lineage is library-scoped: another library has neither the claim nor the span', async (t) => {
  const base = await serve(t);
  const wrongClaim = await rpc(base, { library: 'beta', claimKey: 'sync-window' });
  assert.equal(wrongClaim.body.status, 0);
  assert.equal(wrongClaim.body.data.library, 'beta');
  assert.deepEqual(wrongClaim.body.data.chains, []);
  assert.deepEqual(wrongClaim.body.data.missing, [
    { claimKey: 'sync-window', uri: '', reason: 'claim-not-found' },
  ]);

  const wrongUri = await rpc(base, { library: 'beta', uri: URI13 });
  assert.deepEqual(wrongUri.body.data.chains, []);
  assert.deepEqual(wrongUri.body.data.missing, [
    { claimKey: '', uri: URI13, reason: 'claim-not-found' },
  ]);
});

void test('__lineage requires a selector and rejects @selection and scope failures', async (t) => {
  const base = await serve(t);
  for (const payload of [{ library: 'alpha' }, { library: 'alpha', answerId: 'a-1' }]) {
    const res = await rpc(base, payload);
    assert.equal(res.status, 400);
    assert.equal(res.body.status, -1);
    assert.equal(res.body.code, 'nop.err.kq.search.invalid-parameter');
    assert.match(res.body.msg, /claimKey or uri/);
  }
  const badSelection = await rpc(base, {
    library: 'alpha',
    claimKey: 'sync-window',
    '@selection': 'chains{bogus}',
  });
  assert.equal(badSelection.status, 400);
  assert.equal(badSelection.body.code, 'nop.err.kq.search.invalid-selection');

  const denied = await rpc(base, { library: 'alpha', claimKey: 'sync-window' }, 'lineage-graph');
  assert.equal(denied.status, 403);
  const unknown = await rpc(base, { library: 'not-registered', claimKey: 'sync-window' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'nop.err.kq.search.invalid-parameter');
});
