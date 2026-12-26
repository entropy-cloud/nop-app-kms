// src/openapi.mjs — pure OpenAPI 3.1 projection of the same route registry.
// Merge precedence: a route-declared response overrides the standard response for
// that status (description and content types), while error statuses always keep the
// shared ErrorEnvelope schema reference.

import { ERROR_CODES } from './errors.mjs';
import { SERVICE_DESCRIPTION } from './version.mjs';

const STANDARD_ERROR_STATUSES = ['400', '404', '405', '500', '503'];
const SCOPED_ERROR_STATUSES = ['401', '403'];

const ERROR_DESCRIPTIONS = {
  400: 'Bad request or invalid parameter',
  401: 'Missing or invalid credentials',
  403: 'Insufficient scope',
  404: 'Not found',
  405: 'Method not allowed',
  500: 'Internal error',
  503: 'Service unavailable',
};

const ERROR_ENVELOPE_REF = '#/components/schemas/ErrorEnvelope';

function errorResponse(status) {
  return {
    description: ERROR_DESCRIPTIONS[status] ?? 'Error',
    content: { 'application/json': { schema: { $ref: ERROR_ENVELOPE_REF } } },
  };
}

function operationResponses(route) {
  const responses = {
    200: {
      description: 'Success',
      content: { 'application/json': { schema: { type: 'object' } } },
    },
  };
  for (const status of STANDARD_ERROR_STATUSES) responses[status] = errorResponse(status);
  if (route.scope) {
    for (const status of SCOPED_ERROR_STATUSES) responses[status] = errorResponse(status);
  }
  for (const [status, declared] of Object.entries(route.responses ?? {})) {
    const contentTypes = declared.contentTypes?.length
      ? declared.contentTypes
      : ['application/json'];
    const schema =
      Number(status) >= 400
        ? { $ref: ERROR_ENVELOPE_REF }
        : (declared.schema ?? { type: 'object' });
    const response = {
      description: declared.description ?? responses[status]?.description ?? 'Response',
      content: Object.fromEntries(contentTypes.map((type) => [type, { schema }])),
    };
    if (declared.headers && Object.keys(declared.headers).length) {
      response.headers = Object.fromEntries(
        Object.entries(declared.headers).map(([name, meta]) => [
          name,
          {
            description: meta?.description ?? '',
            schema: meta?.schema ?? { type: 'string' },
          },
        ]),
      );
    }
    responses[status] = response;
  }
  return responses;
}

function pathParameters(pattern) {
  return [...String(pattern).matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

function operationParameters(route) {
  const parameters = pathParameters(route.path);
  for (const [kind, names] of [
    ['query', route.query],
    ['header', route.headers],
  ]) {
    for (const name of Array.isArray(names) ? names : []) {
      const parameter = { name, in: kind, required: false, schema: { type: 'string' } };
      const description = route.paramDocs?.[name];
      if (typeof description === 'string') parameter.description = description;
      parameters.push(parameter);
    }
  }
  return parameters;
}

function requestSchema(route, contentType) {
  // The route registry owns per-content-type request schemas; the fallback
  // keeps a raw PDF binary and any other body structured.
  const declared = route?.requestSchemas?.[contentType];
  if (declared) return declared;
  return contentType === 'application/pdf'
    ? { type: 'string', format: 'binary' }
    : { type: 'object' };
}

function components() {
  return {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer' },
      apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    },
    schemas: {
      ErrorEnvelope: {
        type: 'object',
        required: ['ok', 'error', 'requestId'],
        properties: {
          ok: { const: false },
          error: { $ref: '#/components/schemas/Error' },
          requestId: { type: 'string' },
        },
      },
      Error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', enum: [...ERROR_CODES] },
          message: { type: 'string' },
          details: { type: 'object', additionalProperties: true },
        },
      },
      Health: {
        type: 'object',
        description:
          'Health object carried in the /health success envelope and in the 503 error details.health field',
        properties: {
          ok: { type: 'boolean' },
          service: { type: 'string' },
          version: { type: 'string' },
          uptimeMs: { type: 'integer' },
          queue: { type: 'object' },
          workers: { type: 'object' },
          storage: { type: 'object' },
          pipeline: { type: 'object' },
          auth: { type: 'object' },
          reasons: { type: 'array', items: { type: 'string' } },
        },
      },
      Capabilities: {
        type: 'object',
        description: 'Document returned by GET /v1/capabilities',
        properties: {
          service: { type: 'string' },
          version: { type: 'string' },
          apiVersion: { type: 'string' },
          description: { type: 'string' },
          auth: { type: 'object' },
          contentTypes: { type: 'object' },
          limits: { type: 'object' },
          formats: {
            type: 'array',
            items: {
              type: 'object',
              description:
                'One registered intake format: {format, extensions, contentTypes, maxUploadBytes}',
            },
          },
          jobStates: { type: 'array', items: { type: 'string' } },
          pipeline: { type: 'object' },
          endpoints: { type: 'array', items: { type: 'object' } },
          links: { type: 'object' },
        },
      },
    },
  };
}

export function buildOpenApi({ registry, config, version }) {
  const paths = {};
  for (const route of registry) {
    const item = (paths[route.path] ??= {});
    const operation = {
      operationId: route.operationId,
      summary: route.summary,
      // The registry's usage/example are the single source; `x-example` is the
      // OpenAPI extension form of the executable request example.
      description: route.usage,
      'x-example': route.example,
      tags: [...(route.tags ?? [])],
      security: route.scope ? [{ bearerAuth: [] }, { apiKeyAuth: [] }] : [],
      responses: operationResponses(route),
    };
    const parameters = operationParameters(route);
    if (parameters.length) operation.parameters = parameters;
    if (route.requestContentTypes?.length) {
      operation.requestBody = {
        required: true,
        content: Object.fromEntries(
          route.requestContentTypes.map((type) => [type, { schema: requestSchema(route, type) }]),
        ),
      };
    }
    item[route.method.toLowerCase()] = operation;
  }

  const tagNames = [...new Set(registry.flatMap((route) => route.tags ?? []))];

  return {
    openapi: '3.1.0',
    info: {
      title: 'PDF Pipeline Service',
      version,
      description: SERVICE_DESCRIPTION,
    },
    servers: [{ url: '/' }],
    tags: tagNames.map((name) => ({
      name,
      description: name === 'discovery' ? 'Service discovery endpoints' : name,
    })),
    paths,
    components: components(),
  };
}
