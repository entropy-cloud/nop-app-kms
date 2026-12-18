// src/registry-schema.ts — Drizzle sqlite-core schema for the project registry
// (design: docs/design/project-registry-and-access-design.md §Registry Database).
//
// One row per registered project, one per identity, one per minted API token
// (hash only), and a per-token project allowlist. The DDL in registry-db.ts must
// mirror these definitions.

import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  root: text('root').notNull(),
  corpusPath: text('corpus_path').notNull(),
  indexPath: text('index_path').notNull(),
  telemetryPath: text('telemetry_path'),
  profile: text('profile').notNull().default('default'),
  accessDefault: text('access_default').notNull().default('allow'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  departments: text('departments').notNull().default('[]'),
  createdAt: integer('created_at').notNull(),
});

export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    label: text('label'),
    owner: text('owner'),
    scopes: text('scopes').notNull().default('[]'),
    departments: text('departments').notNull().default('[]'),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [uniqueIndex('api_tokens_token_hash_uq').on(t.tokenHash)],
);

export const tokenProjects = sqliteTable(
  'token_projects',
  {
    tokenId: text('token_id').notNull(),
    projectId: text('project_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tokenId, t.projectId] }),
    index('token_projects_project_idx').on(t.projectId),
  ],
);
