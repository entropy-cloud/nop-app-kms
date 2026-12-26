// src/openapi-projected.ts — OpenAPI 3.1 projection of the operation registry
// (api-catalog.ts), served at GET /openapi.json. Same one-registry-many-projections
// rule as pdf-pipeline's openapi.mjs: usage -> operation description, the executable
// example -> the machine-readable `x-example` extension, error responses reference
// the closed error-code schema (aligned with the frozen legacy openapi.ts taxonomy).
// Zero dependencies: a hand-written builder, no swagger toolkit (S0 red line).

import { OPERATIONS, type OperationEntry } from './api-catalog.ts';

// Closed error-code set — kept identical to src/openapi.ts (the frozen legacy /v1
// contract) so both discovery documents describe one error taxonomy.
const ERROR_CODES = [
  'invalid-parameter',
  'auth-required',
  'not-found',
  'index-mismatch',
  'rate-limited',
  'capacity',
  'index-not-ready',
  'llm-unavailable',
  'internal-error',
] as const;

const STANDARD_ERROR_STATUSES = ['400', '404', '405', '500', '503'];
const SCOPED_ERROR_STATUSES = ['401', '403'];

const ERROR_DESCRIPTIONS: Record<string, string> = {
  '400': 'Bad request or invalid parameter',
  '401': 'Missing or invalid credentials',
  '403': 'Token lacks the required scope',
  '404': 'Not found',
  '405': 'Method not allowed',
  '500': 'Internal error',
  '503': 'Service unavailable (index not ready, LLM unavailable)',
};

function errorSchema() {
  return {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', enum: [...ERROR_CODES] },
          message: { type: 'string' },
          detail: {},
        },
      },
    },
  };
}

const ERROR_ENVELOPE_REF = '#/components/schemas/ErrorEnvelope';

function errorResponse(status: string) {
  return {
    description: ERROR_DESCRIPTIONS[status] ?? 'Error',
    content: { 'application/json': { schema: { $ref: ERROR_ENVELOPE_REF } } },
  };
}

function pathParameters(opPath: string) {
  return [...String(opPath).matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

function operationResponses(op: OperationEntry) {
  const responses: Record<string, unknown> = {
    '200': {
      description: 'Success',
      content:
        op.returns === 'text/event-stream'
          ? { 'text/event-stream': { schema: { type: 'string' } } }
          : {
              'application/json': {
                schema: { type: 'object', description: op.returns ?? undefined },
              },
            },
    },
  };
  for (const status of STANDARD_ERROR_STATUSES) responses[status] = errorResponse(status);
  if (op.scope) for (const status of SCOPED_ERROR_STATUSES) responses[status] = errorResponse(status);
  return responses;
}

function operationParameters(op: OperationEntry, method: string) {
  const parameters: Record<string, unknown>[] = pathParameters(op.path);
  if (method === 'GET' && op.params) {
    for (const [name, description] of Object.entries(op.params)) {
      if (name.includes(',')) continue; // flat-filter group key, not a single parameter
      parameters.push({
        name,
        in: 'query',
        required: false,
        schema: { type: 'string' },
        description,
      });
    }
  }
  return parameters;
}

function tagFor(op: OperationEntry): string {
  if (op.path.startsWith('/r/')) return 'canonical-rpc';
  if (op.path.startsWith('/v1')) return 'v1';
  return 'legacy';
}

export function buildProjectedOpenApi(registry: OperationEntry[] = OPERATIONS) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of registry) {
    const item = (paths[op.path] ??= {});
    for (const method of op.methods) {
      const operation: Record<string, unknown> = {
        operationId: op.methods.length > 1 ? `${op.id}:${method.toLowerCase()}` : op.id,
        summary: op.summary,
        // the registry's usage/example are the single source; `x-example` is the
        // OpenAPI extension form of the executable request example
        description: op.usage,
        'x-example': { ...op.example },
        tags: [tagFor(op)],
        security: op.scope ? [{ bearerAuth: [] }] : [],
        responses: operationResponses(op),
      };
      const parameters = operationParameters(op, method);
      if (parameters.length) operation.parameters = parameters;
      if (method !== 'GET' && op.path !== '/openapi.json') {
        operation.requestBody = {
          required: method === 'POST',
          content: { 'application/json': { schema: { type: 'object' } } },
        };
      }
      item[method.toLowerCase()] = operation;
    }
  }
  const tags = [...new Set(registry.flatMap((op) => [tagFor(op)]))];
  return {
    openapi: '3.1.0',
    info: {
      title: 'knowledge-query',
      version: '0.2.0',
      description:
        'Projected from the single operation registry (src/api-catalog.ts). The bespoke ' +
        'GET /api catalog and the frozen legacy GET /v1/openapi.json document describe ' +
        'the same operations; this document is the successor discovery contract.',
    },
    servers: [{ url: '/' }],
    tags: tags.map((name) => ({
      name,
      description:
        name === 'canonical-rpc'
          ? 'Canonical /r/{BizObj}__{method} operations (ApiResponse envelope, @selection)'
          : name === 'v1'
            ? 'Versioned REST surface'
            : 'Frozen legacy unversioned routes (byte-compatible)',
    })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
      },
      schemas: {
        ErrorEnvelope: errorSchema(),
      },
    },
  };
}
