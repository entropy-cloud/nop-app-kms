// src/routes.mjs — the one route registry. Routing, capabilities and OpenAPI all
// project from this array; handlers live on the entries and are stripped by both
// projections.

import { buildCapabilities } from './capabilities.mjs';
import { sendError, sendJson } from './envelope.mjs';
import { errorFor } from './errors.mjs';
import { buildOpenApi } from './openapi.mjs';
import { SERVICE_DESCRIPTION, SERVICE_NAME, VERSION } from './version.mjs';

const jsonResponse = (description) => ({ description, contentTypes: ['application/json'] });

export function buildRoutes({ config, health, now = Date.now }) {
  // `health` is a function/closure, not a snapshot: the ingest CLI can disappear
  // after start and the next /health must observe that.
  const probeHealth = typeof health === 'function' ? health : () => health;
  const routes = [];

  routes.push({
    method: 'GET',
    path: '/',
    operationId: 'getServiceBanner',
    summary: 'Service banner and discovery links',
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    responses: { 200: jsonResponse('Service banner and discovery links') },
    handler: ({ res, requestId }) => {
      sendJson(
        res,
        200,
        {
          service: SERVICE_NAME,
          version: VERSION,
          description: SERVICE_DESCRIPTION,
          links: { health: '/health', capabilities: '/v1/capabilities', openapi: '/openapi.json' },
        },
        requestId,
      );
    },
  });

  routes.push({
    method: 'GET',
    path: '/health',
    operationId: 'getHealth',
    summary: 'Liveness and readiness summary',
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    responses: {
      200: jsonResponse('Service is ready'),
      503: jsonResponse('Service is not ready'),
    },
    handler: ({ res, requestId }) => {
      const current = probeHealth();
      if (current.ok) {
        sendJson(res, 200, current, requestId);
        return;
      }
      sendError(
        res,
        errorFor('service-unavailable', 'Service is not ready', {
          reasons: current.reasons,
          health: current,
        }),
        requestId,
      );
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/capabilities',
    operationId: 'getCapabilities',
    summary: 'Agent discovery: endpoints, limits, content types, states, stages',
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    responses: { 200: jsonResponse('Capabilities document') },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, buildCapabilities({ registry: routes, config, version: VERSION }), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/openapi.json',
    operationId: 'getOpenApi',
    summary: 'OpenAPI 3.1 document generated from the route registry',
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    responses: { 200: jsonResponse('OpenAPI document') },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, buildOpenApi({ registry: routes, config, version: VERSION }), requestId);
    },
  });

  return routes;
}
