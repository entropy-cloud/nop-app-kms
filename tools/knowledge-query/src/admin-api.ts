// src/admin-api.ts — Hono admin sub-app for the project registry and API tokens.
// (design: docs/design/project-registry-and-access-design.md)
//
// Mounted by the existing node:http server under /admin/api/* via
// @hono/node-server's getRequestListener, so the retrieval server is not rewritten.
// Every route requires an admin-scoped bearer token resolved by access.ts.

import { Hono } from 'hono';
import { resolveRequestAuth, type RequestAuth } from './access.ts';
import type { RegistryDb } from './registry-db.ts';

type AdminEnv = { Variables: { auth: RequestAuth } };

function bearerFromHeader(header: string | undefined): string | null {
  if (!header) return null;
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

export interface AdminApiOptions {
  config: any;
  registry: RegistryDb;
}

export function createAdminApi({ config, registry }: AdminApiOptions): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.use('/admin/api/*', async (c, next) => {
    const bearer = bearerFromHeader(c.req.header('authorization')) ?? c.req.query('token') ?? null;
    const auth = await resolveRequestAuth(config, registry, bearer);
    if (!auth) return c.json({ error: 'missing or invalid bearer token' }, 401);
    if (!auth.scopes.includes('admin')) return c.json({ error: 'admin scope required' }, 403);
    c.set('auth', auth);
    await next();
  });

  app.get('/admin/api/projects', async (c) => c.json({ projects: await registry.listProjects() }));

  app.get('/admin/api/projects/:id', async (c) => {
    const project = await registry.getProject(c.req.param('id'));
    return project ? c.json({ project }) : c.json({ error: 'unknown project' }, 404);
  });

  app.post('/admin/api/projects', async (c) => {
    const body = (await c.req.json().catch(() => null)) as any;
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body required' }, 400);
    if (typeof body.id !== 'string' || !body.id.trim()) return c.json({ error: 'id is required' }, 400);
    if (typeof body.root !== 'string' || !body.root.trim())
      return c.json({ error: 'root is required' }, 400);
    try {
      return c.json({ project: await registry.upsertProject(body) }, 201);
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400);
    }
  });

  app.get('/admin/api/users', async (c) => c.json({ users: await registry.listUsers() }));

  app.post('/admin/api/users', async (c) => {
    const body = (await c.req.json().catch(() => null)) as any;
    if (!body || typeof body !== 'object') return c.json({ error: 'JSON body required' }, 400);
    if (typeof body.id !== 'string' || !body.id.trim()) return c.json({ error: 'id is required' }, 400);
    return c.json({ user: await registry.createUser(body) }, 201);
  });

  app.get('/admin/api/tokens', async (c) => c.json({ tokens: await registry.listTokens() }));

  app.post('/admin/api/tokens', async (c) => {
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as any;
    if (typeof body !== 'object') return c.json({ error: 'JSON body required' }, 400);
    for (const key of ['scopes', 'departments', 'projects']) {
      if (
        body[key] !== undefined &&
        (!Array.isArray(body[key]) || !body[key].every((v: unknown) => typeof v === 'string'))
      ) {
        return c.json({ error: `${key} must be an array of strings` }, 400);
      }
    }
    if (
      body.ttlSeconds !== undefined &&
      !(Number.isFinite(Number(body.ttlSeconds)) && Number(body.ttlSeconds) > 0)
    ) {
      return c.json({ error: 'ttlSeconds must be a positive number' }, 400);
    }
    // Plaintext is returned exactly once; it is never persisted or listed again.
    return c.json({ token: await registry.mintToken(body) }, 201);
  });

  app.delete('/admin/api/tokens/:id', async (c) => {
    const revoked = await registry.revokeToken(c.req.param('id'));
    return revoked ? c.json({ revoked: true }) : c.json({ error: 'unknown token' }, 404);
  });

  return app;
}
