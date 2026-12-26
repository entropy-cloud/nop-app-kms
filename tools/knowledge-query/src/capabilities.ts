// src/capabilities.ts — pure projection of the operation registry (api-catalog.ts)
// into the service-discovery capability document (docs/architecture/
// service-discovery-convention.md §Capability Document Shape). No filesystem, no
// clock; degraded dependency status never blocks discovery — the projection reads
// only already-resolved state fields.

import { API_VERSION, OPERATIONS, type OperationEntry } from './api-catalog.ts';

const SERVICE_NAME = 'knowledge-query';
const SERVICE_DESCRIPTION =
  'standalone retrieval service over the analyzed/ layout: SQLite FTS5 + vector ' +
  'dual-channel search, deep search, structure graph, traceability and knowledge objects';

export interface CapabilityEndpoint {
  method: string;
  path: string;
  scope: string | null;
  summary: string;
  usage: string;
  example: OperationEntry['example'];
  params?: Record<string, string>;
}

export interface CapabilitiesDoc {
  service: string;
  version: string;
  apiVersion: string;
  description: string;
  auth: { required: boolean; schemes: string[]; scopes: string[] };
  limits: Record<string, never>;
  endpoints: CapabilityEndpoint[];
  links: Record<string, string>;
}

export function buildCapabilities(
  registry: OperationEntry[] = OPERATIONS,
  state: any = null,
): CapabilitiesDoc {
  const scopes = [...new Set(registry.flatMap((op) => (op.scope ? [op.scope] : [])))];
  // Mirror the auth gate (http.ts): auth is "on" when any token source is configured.
  const server = state?.config?.server ?? {};
  const authRequired = Boolean(
    (typeof server['auth-token'] === 'string' && server['auth-token'].trim()) ||
      (Array.isArray(server['auth-tokens']) && server['auth-tokens'].length > 0) ||
      Boolean(state?.registryDb),
  );
  return {
    service: SERVICE_NAME,
    version: API_VERSION,
    apiVersion: 'v1',
    description: SERVICE_DESCRIPTION,
    auth: {
      required: authRequired,
      schemes: ['bearer'],
      scopes,
    },
    limits: {},
    endpoints: registry.flatMap((op) =>
      op.methods.map((method) => ({
        method,
        path: op.path,
        scope: op.scope ?? null,
        summary: op.summary,
        usage: op.usage,
        example: { ...op.example },
        ...(op.params ? { params: { ...op.params } } : {}),
      })),
    ),
    links: { health: '/health', openapi: '/openapi.json', api: '/api' },
  };
}
