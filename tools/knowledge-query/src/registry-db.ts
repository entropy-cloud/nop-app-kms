// src/registry-db.ts — SQLite-backed project/user/token registry.
// (design: docs/design/project-registry-and-access-design.md)
//
// Storage is the built-in node:sqlite DatabaseSync; queries go through Drizzle's
// sqlite-proxy dialect over that single connection (no native addon). The proxy
// driver is asynchronous, so the repository methods are async. Tokens are stored
// as SHA-256 hashes only: the plaintext is returned once at mint time. A token is
// valid only while not revoked and not expired.

import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { apiTokens, projects, tokenProjects, users } from './registry-schema.ts';

export const TOKEN_PREFIX = 'kms_';

export interface RegistryToken {
  id: string;
  identity: string;
  scopes: string[];
  departments: string[];
  /** project allowlist; empty = no token-level restriction */
  projects: string[];
  expiresAt: number | null;
}

export interface MintTokenInput {
  label?: string;
  owner?: string;
  scopes?: string[];
  departments?: string[];
  projects?: string[];
  /** absolute epoch ms; wins over ttlSeconds */
  expiresAt?: number | null;
  ttlSeconds?: number | null;
}

export interface ProjectInput {
  id: string;
  name?: string;
  description?: string;
  root: string;
  corpusPath?: string;
  indexPath?: string;
  telemetryPath?: string;
  profile?: string;
  accessDefault?: string;
}

const DDL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  root TEXT NOT NULL,
  corpus_path TEXT NOT NULL,
  index_path TEXT NOT NULL,
  telemetry_path TEXT,
  profile TEXT NOT NULL DEFAULT 'default',
  access_default TEXT NOT NULL DEFAULT 'allow',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  departments TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  label TEXT,
  owner TEXT,
  scopes TEXT NOT NULL DEFAULT '[]',
  departments TEXT NOT NULL DEFAULT '[]',
  expires_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS api_tokens_token_hash_uq ON api_tokens (token_hash);
CREATE TABLE IF NOT EXISTS token_projects (
  token_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  PRIMARY KEY (token_id, project_id)
);
CREATE INDEX IF NOT EXISTS token_projects_project_idx ON token_projects (project_id);
`;

export function hashToken(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

function parseList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

export class RegistryDb {
  readonly file: string;
  readonly handle: DatabaseSync;
  readonly db: ReturnType<typeof drizzle>;

  constructor(file: string) {
    this.file = file;
    mkdirSync(path.dirname(file), { recursive: true });
    this.handle = new DatabaseSync(file);
    this.handle.exec('PRAGMA journal_mode = WAL;');
    this.handle.exec(DDL);
    // sqlite-proxy returns rows as value arrays, exactly what Drizzle maps back to
    // typed objects. A missing `get` row is reported as null so Drizzle yields undefined.
    this.db = drizzle((sql, params, method) => {
      const stmt = this.handle.prepare(sql);
      stmt.setReturnArrays(true);
      const bound = params.map((p: unknown) => (p === undefined ? null : p)) as any[];
      if (method === 'run') {
        stmt.run(...bound);
        return Promise.resolve({ rows: [] });
      }
      if (method === 'get') {
        const row = stmt.get(...bound) as unknown[] | undefined;
        return Promise.resolve({ rows: (row ?? null) as any });
      }
      return Promise.resolve({ rows: stmt.all(...bound) as unknown as unknown[][] });
    });
  }

  close(): void {
    this.handle.close();
  }

  // ---- projects ----

  async upsertProject(input: ProjectInput): Promise<Record<string, unknown>> {
    if (!input.id || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(input.id))
      throw new Error('project id must match [A-Za-z0-9][A-Za-z0-9._-]*');
    if (!input.root || !input.root.trim()) throw new Error('project root is required');
    const root = input.root.replace(/\/+$/, '');
    const now = Date.now();
    const row = {
      id: input.id,
      name: input.name ?? input.id,
      description: input.description ?? null,
      root,
      corpusPath: input.corpusPath ?? path.join(root, 'corpus'),
      indexPath: input.indexPath ?? path.join(root, 'index', 'kb.sqlite'),
      telemetryPath: input.telemetryPath ?? path.join(root, 'telemetry'),
      profile: input.profile ?? 'default',
      accessDefault: input.accessDefault ?? 'allow',
      createdAt: now,
      updatedAt: now,
    };
    await this.db
      .insert(projects)
      .values(row)
      .onConflictDoUpdate({
        target: projects.id,
        set: {
          name: row.name,
          description: row.description,
          root: row.root,
          corpusPath: row.corpusPath,
          indexPath: row.indexPath,
          telemetryPath: row.telemetryPath,
          profile: row.profile,
          accessDefault: row.accessDefault,
          updatedAt: now,
        },
      });
    return (await this.getProject(row.id)) as Record<string, unknown>;
  }

  async getProject(id: string): Promise<Record<string, unknown> | null> {
    const row = await this.db.select().from(projects).where(eq(projects.id, id)).get();
    return (row as Record<string, unknown> | undefined) ?? null;
  }

  async listProjects(): Promise<Array<Record<string, unknown>>> {
    return (await this.db.select().from(projects).all());
  }

  // ---- users ----

  async createUser(input: {
    id: string;
    name?: string;
    departments?: string[];
  }): Promise<Record<string, unknown>> {
    if (!input.id || input.id !== input.id.trim()) throw new Error('user id is required');
    const row = {
      id: input.id,
      name: input.name ?? input.id,
      departments: JSON.stringify((input.departments ?? []).map(String)),
      createdAt: Date.now(),
    };
    await this.db
      .insert(users)
      .values(row)
      .onConflictDoUpdate({ target: users.id, set: { name: row.name, departments: row.departments } });
    return { ...row, departments: input.departments ?? [] };
  }

  async listUsers(): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.select().from(users).all();
    return rows.map((u: any) => ({ ...u, departments: parseList(u.departments) }));
  }

  // ---- tokens ----

  async mintToken(
    input: MintTokenInput = {},
  ): Promise<{ id: string; token: string; expiresAt: number | null }> {
    const plaintext = `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
    const now = Date.now();
    const expiresAt =
      input.expiresAt ?? (input.ttlSeconds ? now + input.ttlSeconds * 1000 : null);
    const id = `tok_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    await this.db.insert(apiTokens).values({
      id,
      tokenHash: hashToken(plaintext),
      label: input.label ?? null,
      owner: input.owner ?? null,
      scopes: JSON.stringify((input.scopes ?? []).map(String)),
      departments: JSON.stringify((input.departments ?? []).map(String)),
      expiresAt,
      revokedAt: null,
      createdAt: now,
      lastUsedAt: null,
    });
    for (const projectId of (input.projects ?? []).map(String)) {
      await this.db.insert(tokenProjects).values({ tokenId: id, projectId });
    }
    return { id, token: plaintext, expiresAt };
  }

  async revokeToken(id: string): Promise<boolean> {
    if (!(await this.getTokenMeta(id))) return false;
    await this.db.update(apiTokens).set({ revokedAt: Date.now() }).where(eq(apiTokens.id, id));
    return true;
  }

  async getTokenMeta(id: string): Promise<Record<string, unknown> | null> {
    const row = (await this.db
      .select({
        id: apiTokens.id,
        label: apiTokens.label,
        owner: apiTokens.owner,
        scopes: apiTokens.scopes,
        departments: apiTokens.departments,
        expiresAt: apiTokens.expiresAt,
        revokedAt: apiTokens.revokedAt,
        createdAt: apiTokens.createdAt,
        lastUsedAt: apiTokens.lastUsedAt,
      })
      .from(apiTokens)
      .where(eq(apiTokens.id, id))
      .get()) as any;
    return row
      ? { ...row, scopes: parseList(row.scopes), departments: parseList(row.departments) }
      : null;
  }

  async listTokens(): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db
      .select({
        id: apiTokens.id,
        label: apiTokens.label,
        owner: apiTokens.owner,
        scopes: apiTokens.scopes,
        departments: apiTokens.departments,
        expiresAt: apiTokens.expiresAt,
        revokedAt: apiTokens.revokedAt,
        createdAt: apiTokens.createdAt,
        lastUsedAt: apiTokens.lastUsedAt,
      })
      .from(apiTokens)
      .all();
    return rows.map((row: any) => ({
      ...row,
      scopes: parseList(row.scopes),
      departments: parseList(row.departments),
    }));
  }

  async tokenProjects(tokenId: string): Promise<string[]> {
    const rows = (await this.db
      .select({ projectId: tokenProjects.projectId })
      .from(tokenProjects)
      .where(eq(tokenProjects.tokenId, tokenId))
      .all()) as Array<{ projectId: string }>;
    return rows.map((r) => r.projectId);
  }

  /**
   * Resolve a bearer token to its access record. Unknown, revoked and expired tokens
   * all return null (the caller maps that to 401). last_used_at is best-effort.
   */
  async resolveToken(
    plaintext: string | null | undefined,
    now: number = Date.now(),
  ): Promise<RegistryToken | null> {
    if (!plaintext) return null;
    const row = (await this.db
      .select()
      .from(apiTokens)
      .where(and(eq(apiTokens.tokenHash, hashToken(plaintext)), isNull(apiTokens.revokedAt)))
      .get()) as any;
    if (!row) return null;
    if (row.expiresAt != null && Number(row.expiresAt) <= now) return null;
    try {
      await this.db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id));
    } catch {
      /* bookkeeping only */
    }
    return {
      id: String(row.id),
      identity: row.owner || row.label || row.id,
      scopes: parseList(row.scopes),
      departments: parseList(row.departments),
      projects: await this.tokenProjects(String(row.id)),
      expiresAt: row.expiresAt == null ? null : Number(row.expiresAt),
    };
  }
}
