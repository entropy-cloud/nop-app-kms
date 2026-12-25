// tests/traceability-api.test.ts — WI8 canonical /r/ traceability operations over the
// WI7 chain API: exact operation names, flat bodies, the ApiResponse envelope (success
// data-only; failure code+msg with the optional `errors` detail key tolerated),
// @selection projection with unknown-field hard failure, scope gating on the /r/ face,
// the closed gap-kind union, and honest-empty answers on an absent ko store.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig, PACKAGE_ROOT } from '../src/config.ts';
import {
  KnowledgeObjectStore,
  type KnowledgeObject,
  type ObjectAnchor,
} from '../src/knowledge-objects.ts';
import { TRACEABILITY_GAP_KINDS } from '../src/traceability.ts';

const CAPTURED_AT = '2026-12-18T00:00:00.000Z';

async function buildFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-traceapi-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'org-b', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-b/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: JSON-CODE\npages: [47, 47]\nsummary: JSON-CODE definition\nkeywords: [json, register]\nsource: { pages: [47, 47] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  return { root, cfgPath };
}

function seed(
  store: KnowledgeObjectStore,
  input: {
    type: KnowledgeObject['type'];
    title: string;
    body?: string;
    anchors?: ObjectAnchor[];
    links?: { type: any; to: string; evidence?: string }[];
    acceptanceRefs?: { ref: string; verification: 'automated' | 'manual' }[];
  },
): KnowledgeObject {
  const result = store.put({
    type: input.type,
    title: input.title,
    status: 'draft',
    provenance: {
      sourcePath: `fixture://${input.type}/${input.title}`,
      contentHash: `hash-${input.type}-${input.title}`,
      capturedAt: CAPTURED_AT,
      producer: 'wi8-test-fixture',
    },
    body: input.body ?? `body of ${input.title}`,
    anchors: input.anchors,
    links: input.links,
    ...(input.acceptanceRefs ? { acceptanceRefs: input.acceptanceRefs } : {}),
  });
  return result.object;
}

/** Seed: R1 fully covered (anchor + implements + verifies), R2 untested (anchor + link,
 *  no test-result), R3 with an unresolved implements link. */
function seedStore(root: string): KnowledgeObjectStore {
  const store = new KnowledgeObjectStore(path.join(root, 'ko.sqlite'), path.join(root, 'ko-blobs'));
  const r1 = seed(store, {
    type: 'requirement',
    title: 'R1 order flow',
    anchors: [{ kind: 'code-symbol', ref: 'nop-code:svc:order', confidence: 'heuristic' }],
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
  });
  seed(store, {
    type: 'test-result',
    title: 'TR1 order tests',
    links: [{ type: 'verifies', to: r1.id }],
  });
  seed(store, {
    type: 'requirement',
    title: 'R2 no tests yet',
    links: [{ type: 'implements', to: 'nop-code:svc:billing' }],
  });
  seed(store, {
    type: 'requirement',
    title: 'R3 broken link',
    links: [{ type: 'implements', to: 'ko_' + 'a'.repeat(32) }],
  });
  return store;
}

async function startService(t: any, root: string, cfgPath: string, koDb: string | null) {
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  if (koDb) config['knowledge-objects'] = { db: koDb, 'blob-root': path.join(root, 'ko-blobs') };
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
  const addr = server.address() as { port: number } | null;
  return { state, base: `http://127.0.0.1:${addr!.port}` };
}

async function startSeededService(t: any) {
  const { root, cfgPath } = await buildFixture(t);
  const ko = seedStore(root);
  ko.close(); // the service opens its own handle (lazily, via koStoreFor)
  const svc = await startService(t, root, cfgPath, path.join(root, 'ko.sqlite'));
  return { root, ...svc };
}

const getJson = async (url: string): Promise<{ status: number; body: any }> => {
  const r = await fetch(url);
  return { status: r.status, body: await r.json() };
};

const rpc = async (base: string, op: string, payload: any, token?: string) => {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
};

void test('traceability returns the WI7 honest envelope through the canonical operation', async (t) => {
  const { base, state } = await startSeededService(t);
  const ko = state.koStoreFor();
  assert.ok(ko, 'service opened its own ko store handle');
  const req1 = ko.list({ type: 'requirement' }).find((o) => o.title === 'R1 order flow')!;
  const res = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementId: req1.id });
  assert.equal(res.status, 200);
  // exact ApiResponse shape: status + data only on success
  assert.deepEqual(Object.keys(res.body).sort(), ['data', 'status']);
  assert.equal(res.body.status, 0);
  const d = res.body.data;
  assert.deepEqual(Object.keys(d).sort(), [
    'chain',
    'confirmation',
    'coverage',
    'fingerprintState',
    'gaps',
    'requirementId',
    'reviewState',
    'verification',
    'versionState',
  ]);
  // T2 (requirements-traceability §5.2): the canonical face carries the verification
  // field — the seeded legacy TR1 verifier maps to {outcome:'unknown', acs:[],
  // rawEvidence: bodyHash}, and outcomes count over tests[]
  const tr1 = ko.list({ type: 'test-result' }).find((o: any) => o.title === 'TR1 order tests')!;
  assert.deepEqual(d.verification, {
    tests: [{ objectId: tr1.id, outcome: 'unknown', acs: [], rawEvidence: tr1.bodyHash }],
    outcomes: { passed: 0, failed: 0, skipped: 0, unknown: 1 },
  });
  // key-less fixtures are honestly unversioned
  assert.equal(d.versionState, 'unversioned');
  assert.equal(d.requirementId, req1.id);
  assert.deepEqual(d.coverage, { implemented: true, verified: true });
  // shipped absent mode: the anchors resolve degraded, so degraded-anchor gaps are the
  // honest report — coverage stays true (the references exist) but is never "complete"
  assert.equal(d.gaps.length, 2);
  assert.ok(d.gaps.every((g: any) => g.kind === 'degraded-anchor'));
  assert.equal(d.fingerprintState, 'absent'); // shipped no-resolver mode, never matched
  const implementsLeg = d.chain.find((l: any) => l.leg === 'implements');
  assert.equal(implementsLeg.resolved, true);
  assert.equal(implementsLeg.anchor.status, 'degraded');
  const verifiesLeg = d.chain.find((l: any) => l.leg === 'verifies');
  assert.equal(verifiesLeg.direction, 'incoming');
  // T7: every leg carries evidenceRefs (always present, [] when no evidence); the
  // legacy `evidence` projection stays absent for evidence-free legs
  for (const leg of d.chain) {
    assert.ok(Array.isArray(leg.evidenceRefs), 'evidenceRefs is always present');
    if (leg.evidenceRefs.length === 0) assert.equal(leg.evidence, undefined);
    else assert.equal(leg.evidence, leg.evidenceRefs[0]);
  }
  // absent-mode anchor gaps carry the truthful absent reason
  const degraded = d.chain.filter((l: any) => l.leg === 'code-symbol-anchor');
  assert.ok(degraded.length >= 1);
});

void test('@selection projects the envelope and unknown fields hard-fail per operation', async (t) => {
  const { base, state } = await startSeededService(t);
  const ko = state.koStoreFor()!;
  const req1 = ko.list({ type: 'requirement' }).find((o) => o.title === 'R1 order flow')!;
  const sel = await fetch(
    `${base}/r/KnowledgeQueryApi__traceability?requirementId=${req1.id}&@selection=requirementId,coverage{implemented,verified}`,
    { method: 'POST' },
  );
  const selBody = await sel.json();
  assert.equal(selBody.status, 0);
  assert.deepEqual(Object.keys(selBody.data).sort(), ['coverage', 'requirementId']);
  assert.deepEqual(Object.keys(selBody.data.coverage).sort(), ['implemented', 'verified']);
  const bad = await rpc(base, 'KnowledgeQueryApi__traceability', {
    requirementId: req1.id,
    '@selection': 'bogus',
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.status, -1);
  assert.equal(bad.body.code, 'nop.err.kq.search.invalid-selection');
  assert.match(bad.body.msg, /bogus/);
});

void test('traceability failure modes are typed: missing arg and unknown requirement id', async (t) => {
  const { base } = await startSeededService(t);
  const missing = await rpc(base, 'KnowledgeQueryApi__traceability', {});
  assert.equal(missing.status, 400);
  assert.equal(missing.body.status, -1);
  assert.equal(missing.body.code, 'nop.err.kq.search.invalid-parameter');
  assert.match(missing.body.msg, /requirementId or requirementKey is required/);
  assert.equal(missing.body.errors.field, 'requirementId/requirementKey');
  // both together is the same exclusive-or parameter error
  const both = await rpc(base, 'KnowledgeQueryApi__traceability', {
    requirementId: 'ko_' + '0'.repeat(32),
    requirementKey: 'acme:x',
  });
  assert.equal(both.status, 400);
  assert.equal(both.body.code, 'nop.err.kq.search.invalid-parameter');
  assert.equal(both.body.errors.field, 'requirementId/requirementKey');
  const unknown = await rpc(base, 'KnowledgeQueryApi__traceability', {
    requirementId: 'ko_' + '0'.repeat(32),
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, 'nop.err.kq.doc.not-found');
  // failure envelope: status:-1 + code + msg; data absent
  assert.equal(unknown.body.data, undefined);
  assert.ok(unknown.body.msg.length > 0);
});

// T6 (requirements-traceability §2.3): the declared acceptance denominator is echoed
// additively on the canonical face; a requirement without a sidecar carries no field.
void test('acceptanceRefs echo: declared denominator surfaces, absence stays absent', async (t) => {
  const { base, state } = await startSeededService(t);
  const ko = state.koStoreFor()!;
  // seed the denominator-carrying requirement through the live service store so the
  // pre-existing fixture counts in the other tests stay untouched
  const declared = seed(ko as unknown as KnowledgeObjectStore, {
    type: 'requirement',
    title: 'R4 declared denominator',
    links: [{ type: 'implements', to: 'nop-code:svc:order' }],
    acceptanceRefs: [
      { ref: 'acme:ac-2', verification: 'manual' },
      { ref: 'acme:ac-1', verification: 'automated' },
    ],
  });
  const res = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementId: declared.id });
  assert.equal(res.status, 200);
  const d = res.body.data;
  assert.deepEqual(d.acceptanceRefs, [
    { ref: 'acme:ac-1', verification: 'automated' },
    { ref: 'acme:ac-2', verification: 'manual' },
  ]);
  assert.deepEqual(Object.keys(d).sort(), [
    'acceptanceRefs',
    'chain',
    'confirmation',
    'coverage',
    'fingerprintState',
    'gaps',
    'requirementId',
    'reviewState',
    'verification',
    'versionState',
  ]);
  const bare = ko.list({ type: 'requirement' }).find((o) => o.title === 'R1 order flow')!;
  const bareRes = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementId: bare.id });
  assert.equal('acceptanceRefs' in bareRes.body.data, false);
});

void test('traceabilityGaps reports every requirement and filters by the closed kind union', async (t) => {
  const { base } = await startSeededService(t);
  const all = await rpc(base, 'KnowledgeQueryApi__traceabilityGaps', {});
  assert.equal(all.status, 200);
  assert.equal(all.body.status, 0);
  assert.deepEqual(Object.keys(all.body.data).sort(), [
    'conflicts',
    'kinds',
    'requirements',
    'total',
    'unresolvedKeys',
  ]);
  assert.deepEqual(all.body.data.conflicts, []);
  assert.deepEqual(all.body.data.unresolvedKeys, []);
  assert.deepEqual(all.body.data.kinds, [...TRACEABILITY_GAP_KINDS]);
  assert.equal(all.body.data.total, 3);
  assert.equal(all.body.data.requirements.length, 3);
  for (const row of all.body.data.requirements) {
    assert.deepEqual(Object.keys(row).sort(), [
      'confirmationState',
      'coverage',
      'fingerprintState',
      'gaps',
      'requirementId',
      'reviewState',
      'versionState',
    ]);
    assert.equal(row.versionState, 'unversioned');
    assert.equal(row.reviewState, 'unconfirmed');
    assert.equal(row.confirmationState, 'unconfirmed');
    assert.ok(Array.isArray(row.gaps)); // gaps always present, possibly empty
  }
  const r2 = all.body.data.requirements.find((r: any) => r.coverage.verified === false);
  assert.ok(r2, 'the untested requirement is visible via coverage.verified=false');
  assert.ok(r2.gaps.some((g: any) => g.kind === 'untested'));
  const untested = await rpc(base, 'KnowledgeQueryApi__traceabilityGaps', { kind: 'untested' });
  assert.equal(untested.body.data.total, 2); // R2 + R3 (R3's broken link leaves it untested too)
  assert.ok(
    untested.body.data.requirements.every((r: any) =>
      r.gaps.every((g: any) => g.kind === 'untested'),
    ),
  );
  const unimplemented = await rpc(base, 'KnowledgeQueryApi__traceabilityGaps', {
    kind: 'unimplemented',
  });
  assert.equal(unimplemented.body.data.total, 1); // R3's unresolved implements leg
});

void test('unknown gap kind is invalidParameter carrying the allowed closed union', async (t) => {
  const { base } = await startSeededService(t);
  const res = await rpc(base, 'KnowledgeQueryApi__traceabilityGaps', { kind: 'stale-anchor' });
  assert.equal(res.status, 400);
  assert.equal(res.body.status, -1);
  assert.equal(res.body.code, 'nop.err.kq.search.invalid-parameter');
  // rpcError may carry the optional `errors` detail key on detail-carrying failures
  assert.equal(res.body.errors.field, 'kind');
  assert.deepEqual(res.body.errors.allowed, [...TRACEABILITY_GAP_KINDS]);
  assert.ok(!res.body.errors.allowed.includes('stale-anchor'));
});

void test('symbolTrace reverse-reports linking and anchoring objects; empty is a 200 answer', async (t) => {
  const { base, state } = await startSeededService(t);
  const ko = state.koStoreFor()!;
  const req1 = ko.list({ type: 'requirement' }).find((o) => o.title === 'R1 order flow')!;
  const ref = 'nop-code:svc:order';
  const res = await rpc(base, 'KnowledgeQueryApi__symbolTrace', { ref });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.data).sort(), [
    'fingerprintState',
    'gaps',
    'objects',
    'ref',
    'total',
  ]);
  assert.equal(res.body.data.ref, ref);
  // R1 carries BOTH a stored anchor and an implements link to this ref — two honest legs
  assert.equal(res.body.data.total, 2);
  const anchorHit = res.body.data.objects.find((o: any) => o.leg === 'code-symbol-anchor');
  const linkHit = res.body.data.objects.find((o: any) => o.leg === 'implements');
  assert.ok(anchorHit && linkHit);
  assert.deepEqual(Object.keys(anchorHit).sort(), [
    'anchorKind',
    'anchorStatus',
    'direction',
    'id',
    'leg',
    'reason',
    'resolved',
    'title',
    'type',
  ]);
  // T8: the stored anchor is resolved through the NopCodeResolver seam — shipped
  // absent mode reports degraded truthfully (not an unconditional resolved:true)
  assert.equal(anchorHit.id, req1.id);
  assert.equal(anchorHit.direction, 'stored-anchor');
  assert.equal(anchorHit.type, 'requirement');
  assert.equal(anchorHit.resolved, true); // degraded ≠ unresolved
  assert.equal(anchorHit.anchorKind, 'code-symbol');
  assert.equal(anchorHit.anchorStatus, 'degraded');
  assert.ok(anchorHit.reason.length > 0);
  // T8: gaps is ALWAYS present — the degraded stored anchor reports a degraded-anchor gap
  assert.equal(res.body.data.gaps.length, 1);
  assert.equal(res.body.data.gaps[0].kind, 'degraded-anchor');
  assert.equal(res.body.data.gaps[0].leg, 'code-symbol-anchor');
  assert.equal(res.body.data.gaps[0].ref, ref);
  assert.equal(res.body.data.fingerprintState, 'absent');
  // a ko id as ref: the verifies link points at it (reverse direction, no fabrication)
  const byId = await rpc(base, 'KnowledgeQueryApi__symbolTrace', { ref: req1.id });
  assert.equal(byId.body.data.total, 1);
  assert.equal(byId.body.data.objects[0].leg, 'verifies');
  assert.equal(byId.body.data.objects[0].type, 'test-result');
  // a ref nothing references: empty objects array, HTTP-successful — never a 404
  const none = await rpc(base, 'KnowledgeQueryApi__symbolTrace', { ref: 'nop-code:never-stored' });
  assert.equal(none.status, 200);
  assert.deepEqual(none.body.data.objects, []);
  assert.equal(none.body.data.total, 0);
  // T8: gaps is present even on the honest-empty answer
  assert.deepEqual(none.body.data.gaps, []);
  const missing = await rpc(base, 'KnowledgeQueryApi__symbolTrace', {});
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'nop.err.kq.search.invalid-parameter');
});

void test('T8 symbolTrace: stored vfs anchor reports unresolved honestly with an unresolved-link gap', async (t) => {
  const { base, state } = await startSeededService(t);
  const ko = state.koStoreFor()!;
  seed(ko as KnowledgeObjectStore, {
    type: 'requirement',
    title: 'R4 vfs anchored',
    anchors: [{ kind: 'resource-path', ref: 'vfs:/a/b/view.xml', confidence: 'heuristic' }],
  });
  const res = await rpc(base, 'KnowledgeQueryApi__symbolTrace', { ref: 'vfs:/a/b/view.xml' });
  assert.equal(res.status, 200);
  const anchorHit = res.body.data.objects.find((o: any) => o.leg === 'resource-path-anchor');
  assert.ok(anchorHit, 'the vfs anchor is no longer silently skipped or nop-code-mapped');
  assert.equal(anchorHit.resolved, false); // no resolver configured → honest unresolved
  assert.equal(anchorHit.anchorKind, 'resource-path');
  assert.equal(anchorHit.anchorStatus, 'unresolved');
  assert.equal(res.body.data.fingerprintState, 'absent');
  assert.equal(res.body.data.gaps.length, 1);
  assert.equal(res.body.data.gaps[0].kind, 'unresolved-link');
  assert.equal(res.body.data.gaps[0].leg, 'resource-path-anchor');
  assert.equal(res.body.data.gaps[0].expectedTarget, 'resource-path-anchor');
  assert.equal(res.body.data.gaps[0].ref, 'vfs:/a/b/view.xml');
});

void test('no-scope token gets nop.err.kq.auth.no-permission on the /r/ face', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  // a scoped token WITHOUT the search scope: the /r/ traceability operations require it
  (config as any).server['auth-tokens'] = [{ token: 'graph-only-tok', scopes: ['graph'] }];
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
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  const res = await rpc(base, 'KnowledgeQueryApi__traceabilityGaps', {}, 'graph-only-tok');
  assert.equal(res.status, 403);
  assert.equal(res.body.status, -1);
  assert.equal(res.body.code, 'nop.err.auth.no-permission');
});

void test('absent ko store answers honest empty envelopes, never a 500', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  // explicit disable (knowledge-objects.db: null): configured=false, present=false
  config['knowledge-objects'] = { db: null };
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
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  const health = await (await fetch(`${base}/health`)).json();
  assert.deepEqual(health.knowledgeObjects, { configured: false, present: false });
  const gaps = await rpc(base, 'KnowledgeQueryApi__traceabilityGaps', {});
  assert.equal(gaps.status, 200);
  assert.deepEqual(gaps.body.data, {
    requirements: [],
    total: 0,
    kinds: [...TRACEABILITY_GAP_KINDS],
    conflicts: [],
    unresolvedKeys: [],
  });
  const symbols = await rpc(base, 'KnowledgeQueryApi__symbolTrace', { ref: 'nop-code:x' });
  assert.equal(symbols.status, 200);
  assert.deepEqual(symbols.body.data.objects, []);
  // a truly unknown id stays the one error case even without a store
  const chain = await rpc(base, 'KnowledgeQueryApi__traceability', {
    requirementId: 'ko_' + '0'.repeat(32),
  });
  assert.equal(chain.status, 404);
  assert.equal(chain.body.code, 'nop.err.kq.doc.not-found');
});

void test('unconfigured service reports configured:false and the CLI-default db presence', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { base } = await startService(t, root, cfgPath, null);
  const health = await (await fetch(`${base}/health`)).json();
  // No knowledge-objects section: the WI2/WI11 CLI default location decides `present`
  // (resolved against the package root), never a fabricated store or a 500.
  const defaultDb = path.join(PACKAGE_ROOT, 'index-data', 'knowledge-objects.sqlite');
  assert.deepEqual(health.knowledgeObjects, {
    configured: false,
    present: existsSync(defaultDb),
  });
});

void test('configured-but-absent db reports {configured:true, present:false} at /health', async (t) => {
  const { root, cfgPath } = await buildFixture(t);
  const { base } = await startService(t, root, cfgPath, path.join(root, 'missing.sqlite'));
  const health = await (await fetch(`${base}/health`)).json();
  assert.deepEqual(health.knowledgeObjects, { configured: true, present: false });
});

// ---- T1 requirementKey query surfaces (requirements-traceability design §2.2(5)) ----

async function startKeyedService(t: any) {
  const { root, cfgPath } = await buildFixture(t);
  const store = new KnowledgeObjectStore(path.join(root, 'ko.sqlite'), path.join(root, 'ko-blobs'));
  const seeded = (title: string, logicalKey: string | undefined, status: any, links?: any[]) =>
    store
      .put({
        type: 'requirement',
        title,
        status,
        provenance: {
          sourcePath: `fixture://t1/${title}`,
          contentHash: `hash-${title}`,
          capturedAt: CAPTURED_AT,
          producer: 't1-api-test-fixture',
        },
        body: `body of ${title}`,
        ...(logicalKey ? { logicalKey } : {}),
        links,
      })
      .object;
  // seed order matters: the prior version exists first, then the current head supersedes it
  const prior = seeded('K1 keyed prior', 'acme:one', 'accepted');
  const current = seeded('K1 keyed current', 'acme:one', 'accepted', [
    { type: 'supersedes', to: prior.id },
  ]);
  seeded('K2 draft only', 'acme:draft', 'draft');
  const ambA = seeded('K3 amb a', 'acme:amb', 'accepted');
  const ambB = seeded('K3 amb b', 'acme:amb', 'accepted');
  store.close();
  const svc = await startService(t, root, cfgPath, path.join(root, 'ko.sqlite'));
  return { root, ...svc, current, ambA, ambB };
}

void test('requirementKey resolves to the accepted version and echoes the key', async (t) => {
  const { base, current } = await startKeyedService(t);
  const res = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementKey: 'acme:one' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.requirementId, current.id);
  assert.equal(res.body.data.requirementKey, 'acme:one');
  assert.equal(res.body.data.versionState, 'current');
});

void test('draft-only key is a 404 with errors.state no-accepted-version; unknown key is a plain 404', async (t) => {
  const { base } = await startKeyedService(t);
  const draft = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementKey: 'acme:draft' });
  assert.equal(draft.status, 404);
  assert.equal(draft.body.code, 'nop.err.kq.doc.not-found');
  assert.equal(draft.body.errors.state, 'no-accepted-version');
  const unknown = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementKey: 'acme:never' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, 'nop.err.kq.doc.not-found');
  assert.equal(unknown.body.errors, undefined);
  // vfs: path#section is never accepted as a logical key — no candidates, plain 404
  const vfs = await rpc(base, 'KnowledgeQueryApi__traceability', {
    requirementKey: 'vfs:/docs/r.md#sec',
  });
  assert.equal(vfs.status, 404);
  assert.equal(vfs.body.errors, undefined);
  // a syntactically invalid key is a parameter error
  const bad = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementKey: 'BAD:x y' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errors.field, 'requirementKey');
});

void test('ambiguous key is nop.err.kq.traceability.ambiguous-key with sorted candidates and reason', async (t) => {
  const { base, ambA, ambB } = await startKeyedService(t);
  const canonical = await rpc(base, 'KnowledgeQueryApi__traceability', { requirementKey: 'acme:amb' });
  assert.equal(canonical.status, 409);
  assert.equal(canonical.body.code, 'nop.err.kq.traceability.ambiguous-key');
  assert.deepEqual(canonical.body.errors.candidates, [ambA.id, ambB.id].sort());
  assert.equal(canonical.body.errors.reason, 'multiple-accepted-vertices');
  // the /v1 query adapter maps the same conflict to HTTP 409 + the full registered code
  const v1 = await getJson(
    `${base}/v1/traceability/requirement?requirementKey=${encodeURIComponent('acme:amb')}`,
  );
  assert.equal(v1.status, 409);
  assert.equal(v1.body.error.code, 'nop.err.kq.traceability.ambiguous-key');
  assert.deepEqual(v1.body.error.detail.candidates, [ambA.id, ambB.id].sort());
  assert.equal(v1.body.error.detail.reason, 'multiple-accepted-vertices');
  // /v1 happy path and draft-only path
  const ok1 = await getJson(
    `${base}/v1/traceability/requirement?requirementKey=${encodeURIComponent('acme:one')}`,
  );
  assert.equal(ok1.status, 200);
  assert.equal(ok1.body.requirementKey, 'acme:one');
  assert.equal(ok1.body.versionState, 'current');
  const draftV1 = await getJson(
    `${base}/v1/traceability/requirement?requirementKey=${encodeURIComponent('acme:draft')}`,
  );
  assert.equal(draftV1.status, 404);
  assert.equal(draftV1.body.error.code, 'not-found');
  // both/neither parameters are a 400 on /v1
  const both = await getJson(
    `${base}/v1/traceability/requirement?requirementKey=acme%3Aone&requirementId=${ambA.id}`,
  );
  assert.equal(both.status, 400);
  assert.equal(both.body.error.code, 'invalid-parameter');
  const neither = await getJson(`${base}/v1/traceability/requirement`);
  assert.equal(neither.status, 400);
  // the frozen /{id} adapter keeps working unchanged
  const frozen = await getJson(`${base}/v1/traceability/requirement/${ambA.id}`);
  assert.equal(frozen.status, 200);
  assert.equal(frozen.body.requirementId, ambA.id);
  assert.equal(frozen.body.versionState, 'conflict');
});
