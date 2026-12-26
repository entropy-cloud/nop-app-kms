// src/capabilities.mjs — pure projection of the route registry into the agent
// discovery document. No filesystem, no clock.

import { maxUploadBytesFor, untilOptions } from './config.mjs';
import { AUTH_SCHEMES, AUTH_SCOPES, JOB_STATES } from './contract.mjs';
import { FORMATS } from './formats.mjs';
import { projectDependencies } from './health.mjs';
import { SERVICE_DESCRIPTION, SERVICE_NAME } from './version.mjs';

function unique(values) {
  return [...new Set(values)];
}

// Binary intake content types: only the /f/upload route carries uploads; the
// canonical JSON mutation routes declare application/json bodies and are not
// upload surface.
export function requestContentTypes(registry) {
  return unique(
    registry
      .filter((route) => route.path === '/f/upload')
      .flatMap((route) => route.requestContentTypes ?? []),
  );
}

export function responseContentTypes(registry) {
  return unique(
    registry.flatMap((route) =>
      Object.values(route.responses ?? {}).flatMap((response) => response.contentTypes ?? []),
    ),
  );
}

export function buildCapabilities({ registry, config, version, dependencies = null }) {
  // Advisory startup probe: status and counts only, never command output or a
  // path. `probe` tells a client whether the summary was actually collected.
  const dependencySummary = projectDependencies(dependencies);
  return {
    service: SERVICE_NAME,
    version,
    apiVersion: 'v1',
    description: SERVICE_DESCRIPTION,
    auth: {
      required: Boolean(config.auth?.required),
      schemes: [...AUTH_SCHEMES],
      scopes: [...AUTH_SCOPES],
    },
    contentTypes: {
      upload: requestContentTypes(registry),
      response: responseContentTypes(registry),
    },
    limits: {
      maxUploadBytes: config.limits.maxUploadBytes,
      maxQueueDepth: config.limits.maxQueueDepth,
      maxJobDurationMs: config.limits.maxJobDurationMs,
      concurrency: config.workers.concurrency,
      retentionMs: config.limits.retentionMs,
      maxBatchFiles: config.limits.maxBatchFiles,
      maxBatchBytes: config.limits.maxBatchBytes,
    },
    // The one registry, with the effective per-format limit resolved from
    // config: an agent discovers every accepted document format here.
    formats: FORMATS.map((entry) => ({
      format: entry.format,
      extensions: [...entry.extensions],
      contentTypes: [...entry.contentTypes],
      maxUploadBytes: maxUploadBytesFor(config, entry.format),
    })),
    jobStates: [...JOB_STATES],
    pipeline: {
      stages: [...config.pipeline.stages],
      options: { until: untilOptions(config) },
    },
    dependencies: {
      probe: Boolean(config.dependencies?.probe),
      status: dependencySummary.status,
      counts: dependencySummary.counts,
    },
    endpoints: registry.map((route) => ({
      method: route.method,
      path: route.path,
      scope: route.scope ?? null,
      summary: route.summary,
      usage: route.usage,
      example: route.example,
    })),
    links: { openapi: '/openapi.json', health: '/health' },
  };
}
