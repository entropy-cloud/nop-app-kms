// tests/registry.test.ts — project registry, hashed/expiring tokens and the Hono
// admin sub-app (design: docs/design/project-registry-and-access-design.md).
// Uses a temporary SQLite file per test; no network and no real socket.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RegistryDb, hashToken } from '../src/registry-db.ts';
import { createAdminApi } from '../src/admin-api.ts';
import { projectAllowed, resolveRequestAuth } from '../src/access.ts';

function tempRegistry(t: TestContext): RegistryDb {
  const dir = mkdtempSync(path.join(tmpdir(), 'kms-registry-'));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); });
  return new RegistryDb(path.join(dir, 'registry.sqlite'));
}

void test('projects: one root derives corpus/index/telemetry and the row round-trips', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => { registry.close(); });
  const project: any = await registry.upsertProject({
    id: 'card-networks',
    root: '/data/projects/card-networks/',
  });
  assert.equal(project.corpusPath, '/data/projects/card-networks/corpus');
  assert.equal(project.indexPath, '/data/projects/card-networks/index/kb.sqlite');
  assert.equal(project.telemetryPath, '/data/projects/card-networks/telemetry');
  assert.deepEqual(
    (await registry.listProjects()).map((p: any) => p.id),
    ['card-networks'],
  );
  const updated: any = await registry.upsertProject({ id: 'card-networks', name: 'Cards', root: '/data/x' });
  assert.equal(updated.name, 'Cards');
  assert.equal((await registry.listProjects()).length, 1, 'upsert, not duplicate');
  await assert.rejects(() => registry.upsertProject({ id: 'bad id', root: '/x' }), /project id/);
  await assert.rejects(() => registry.upsertProject({ id: 'ok' } as any), /root is required/);
  assert.equal(await registry.getProject('missing'), null);
});

void test('tokens: mint returns plaintext once and only the sha256 hash is stored', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => { registry.close(); });
  const { id, token } = await registry.mintToken({ label: 'laptop', scopes: ['search'] });
  assert.match(token, /^kms_[A-Za-z0-9_-]+$/);
  const audit = new DatabaseSync(registry.file, { readOnly: true });
  t.after(() => { audit.close(); });
  const row = audit.prepare('SELECT token_hash FROM api_tokens WHERE id = ?').get(id) as {
    token_hash: string;
  };
  assert.equal(row.token_hash, createHash('sha256').update(token).digest('hex'));
  assert.equal(row.token_hash, hashToken(token));
  assert.notEqual(row.token_hash, token);
  const dump = audit.prepare('SELECT * FROM api_tokens').all();
  assert.ok(!JSON.stringify(dump).includes(token), 'plaintext never persisted');
  assert.ok(!JSON.stringify(await registry.listTokens()).includes(token), 'plaintext never listed');
});

void test('tokens: valid resolves; expired, revoked and unknown all reject', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => { registry.close(); });
  const clock = Date.now();
  const valid = await registry.mintToken({
    scopes: ['search', 'graph'],
    projects: ['card-networks'],
    ttlSeconds: 60,
  });
  const resolved = await registry.resolveToken(valid.token, clock);
  assert.ok(resolved);
  assert.deepEqual(resolved.scopes, ['search', 'graph']);
  assert.deepEqual(resolved.projects, ['card-networks']);
  assert.equal(await registry.resolveToken(valid.token, clock + 61_000), null, 'expired');

  const expired = await registry.mintToken({ expiresAt: clock - 1 });
  assert.equal(await registry.resolveToken(expired.token, clock), null, 'already expired');

  const revoked = await registry.mintToken({ scopes: ['search'] });
  assert.equal(await registry.revokeToken(revoked.id), true);
  assert.equal(await registry.resolveToken(revoked.token, clock), null, 'revoked');
  assert.equal(await registry.revokeToken('tok_missing'), false);

  assert.equal(await registry.resolveToken('kms_not-a-real-token', clock), null, 'unknown');
  assert.equal(await registry.resolveToken('', clock), null);
});

void test('access: registry tokens resolve after config tokens; allowlist and admin override', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => { registry.close(); });
  const config = {
    server: {
      'auth-tokens': [
        { token: 'admin-tok', scopes: ['admin'], identity: 'ops' },
        { token: 'search-tok', scopes: ['search'] },
      ],
    },
  };
  const minted = await registry.mintToken({ owner: 'alice', scopes: ['search'], projects: ['a'] });

  assert.equal((await resolveRequestAuth(config, registry, 'admin-tok'))?.identity, 'ops');
  assert.equal(await resolveRequestAuth(config, registry, 'nope'), null);
  const auth = await resolveRequestAuth(config, registry, minted.token);
  if (!auth) throw new Error('expected registry auth');
  assert.equal(auth.source, 'registry-token');
  assert.equal(auth.identity, 'alice');
  assert.deepEqual(auth.projects, ['a']);

  assert.equal(projectAllowed({ scopes: ['search'], projects: ['a'] }, 'a'), true);
  assert.equal(projectAllowed({ scopes: ['search'], projects: ['a'] }, 'b'), false);
  assert.equal(projectAllowed({ scopes: ['admin'], projects: ['a'] }, 'b'), true);
  assert.equal(projectAllowed({ scopes: ['search'], projects: [] }, 'b'), true);
  assert.equal(projectAllowed(null, 'b'), true);

  const expired = await registry.mintToken({ expiresAt: Date.now() - 1000 });
  assert.equal(await resolveRequestAuth(config, registry, expired.token), null);
});

void test('admin api: bearer gate, project create, token mint/list/revoke through Hono', async (t) => {
  const registry = tempRegistry(t);
  t.after(() => { registry.close(); });
  const config = {
    server: {
      'auth-tokens': [
        { token: 'admin-tok', scopes: ['admin'] },
        { token: 'search-tok', scopes: ['search'] },
      ],
    },
  };
  const app = createAdminApi({ config, registry });
  const authed = (token: string, extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${token}`,
    ...extra,
  });

  assert.equal((await app.request('/admin/api/projects')).status, 401);
  assert.equal((await app.request('/admin/api/projects', { headers: authed('search-tok') })).status, 403);

  const created = await app.request('/admin/api/projects', {
    method: 'POST',
    headers: authed('admin-tok', { 'content-type': 'application/json' }),
    body: JSON.stringify({ id: 'card-networks', root: '/data/projects/card-networks' }),
  });
  assert.equal(created.status, 201);

  const list = await app.request('/admin/api/projects', { headers: authed('admin-tok') });
  assert.equal(list.status, 200);
  assert.match(await list.text(), /card-networks/);

  const invalid = await app.request('/admin/api/projects', {
    method: 'POST',
    headers: authed('admin-tok', { 'content-type': 'application/json' }),
    body: JSON.stringify({ id: 'no-root' }),
  });
  assert.equal(invalid.status, 400);

  const minted = await app.request('/admin/api/tokens', {
    method: 'POST',
    headers: authed('admin-tok', { 'content-type': 'application/json' }),
    body: JSON.stringify({ label: 'ci', scopes: ['search'], projects: ['card-networks'], ttlSeconds: 3600 }),
  });
  assert.equal(minted.status, 201);
  const mintedBody = (await minted.json());
  assert.match(mintedBody.token.token, /^kms_/);

  const tokens = await app.request('/admin/api/tokens', { headers: authed('admin-tok') });
  const tokensText = await tokens.text();
  assert.ok(!tokensText.includes(mintedBody.token.token), 'plaintext not listed');
  assert.match(tokensText, new RegExp(mintedBody.token.id));

  const revoked = await app.request(`/admin/api/tokens/${mintedBody.token.id}`, {
    method: 'DELETE',
    headers: authed('admin-tok'),
  });
  assert.equal(revoked.status, 200);
  assert.equal(await registry.resolveToken(mintedBody.token.token), null);
  assert.equal(
    (await app.request('/admin/api/tokens/tok_missing', { method: 'DELETE', headers: authed('admin-tok') }))
      .status,
    404,
  );
});
