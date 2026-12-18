// src/access.ts — request authentication and project scoping shared by the HTTP
// gate, the admin API and tests (design: docs/design/project-registry-and-access-design.md
// §Identity, Tokens And Expiry / §Permission Resolution).
//
// Resolution order: legacy single token -> config scoped tokens -> registry tokens.
// The legacy token keeps full access for compatibility. Registry tokens may carry an
// expiry, a revocation marker and a per-token project allowlist; an empty allowlist
// means "no token-level restriction" (the registry access policy still applies).

import { timingSafeEqual } from 'node:crypto';
import type { RegistryDb } from './registry-db.ts';

export const ALL_SCOPES = ['search', 'deepsearch', 'graph', 'domain', 'admin'] as const;

export type AuthSource = 'legacy-token' | 'config-token' | 'registry-token';

export interface RequestAuth {
  identity: string;
  scopes: string[];
  departments: string[];
  /** project allowlist; empty = unrestricted */
  projects: string[];
  source: AuthSource;
}

export function constantTimeEqual(a: string | null, b: string | null): boolean {
  if (a == null || b == null) return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export async function resolveRequestAuth(
  config: any,
  registryDb: RegistryDb | null,
  bearer: string | null | undefined,
): Promise<RequestAuth | null> {
  if (!bearer) return null;
  const server = config?.server ?? {};
  const legacy = typeof server['auth-token'] === 'string' ? server['auth-token'].trim() : '';
  if (legacy && constantTimeEqual(legacy, bearer)) {
    return {
      identity: 'legacy-token',
      scopes: [...ALL_SCOPES],
      departments: [],
      projects: [],
      source: 'legacy-token',
    };
  }
  const entries = Array.isArray(server['auth-tokens']) ? server['auth-tokens'] : [];
  const entry = entries.find((e: any) => constantTimeEqual(String(e?.token ?? ''), bearer));
  if (entry) {
    return {
      identity: String(entry.identity ?? entry.name ?? 'config-token'),
      scopes: Array.isArray(entry.scopes) ? entry.scopes.map(String) : [],
      departments: Array.isArray(entry.departments) ? entry.departments.map(String) : [],
      projects: [],
      source: 'config-token',
    };
  }
  const token = registryDb ? await registryDb.resolveToken(bearer) : null;
  if (!token) return null;
  return {
    identity: token.identity,
    scopes: token.scopes,
    departments: token.departments,
    projects: token.projects,
    source: 'registry-token',
  };
}

/** Project-level allowlist check. Admin scope overrides; an empty list is unrestricted. */
export function projectAllowed(
  auth: Pick<RequestAuth, 'scopes' | 'projects'> | null,
  projectId: string,
): boolean {
  if (!auth) return true; // auth disabled
  if (auth.scopes.includes('admin')) return true;
  if (!auth.projects.length) return true;
  return auth.projects.includes(projectId);
}
