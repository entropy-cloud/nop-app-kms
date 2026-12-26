// src/routes.mjs — the one route registry. Routing, capabilities and OpenAPI all
// project from this array; handlers live on the entries and are stripped by both
// projections.

import { buildCapabilities } from './capabilities.mjs';
import { sendError, sendFile, sendJson, sendText } from './envelope.mjs';
import { errorFor } from './errors.mjs';
import { uploadContentTypes } from './formats.mjs';
import { buildOpenApi } from './openapi.mjs';
import { SERVICE_DESCRIPTION, SERVICE_NAME, VERSION } from './version.mjs';

const jsonResponse = (description) => ({ description, contentTypes: ['application/json'] });
const textResponse = (description) => ({
  description,
  contentTypes: ['text/plain'],
  schema: { type: 'string' },
});
const binaryResponse = (description, contentTypes, schema = { type: 'string', format: 'binary' }) => ({
  description,
  contentTypes,
  schema,
});

const locationHeader = {
  description: 'Canonical path of the job resource',
  schema: { type: 'string' },
};

const attachmentHeader = {
  description: 'Attachment filename of the grouped ZIP',
  schema: { type: 'string' },
};

const contentShaHeader = {
  description: 'SHA-256 of the response body',
  schema: { type: 'string' },
};

const RESULT_FILE_CONTENT_TYPES = [
  'text/markdown',
  'application/json',
  'image/png',
  'image/jpeg',
  'application/octet-stream',
];

export function buildRoutes({
  config,
  health,
  jobs,
  now = Date.now,
  log = null,
  dependencies = () => null,
}) {
  // `health` is a function/closure, not a snapshot: the ingest CLI can disappear
  // after start and the next /health must observe that.
  const probeHealth = typeof health === 'function' ? health : () => health;
  const routes = [];

  routes.push({
    method: 'GET',
    path: '/',
    operationId: 'getServiceBanner',
    summary: 'Service banner and discovery links',
    usage: 'Start here: returns the service banner with links to health, capabilities and the OpenAPI document.',
    example: { method: 'GET', path: '/' },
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
    usage: 'Check readiness; returns the health object, or 503 with the failure reasons when the service is not ready.',
    example: { method: 'GET', path: '/health' },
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
    usage: 'Read the agent discovery document: endpoints with usage and examples, limits, formats, job states and pipeline stages.',
    example: { method: 'GET', path: '/v1/capabilities' },
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    responses: { 200: jsonResponse('Capabilities document') },
    handler: ({ res, requestId }) => {
      sendJson(
        res,
        200,
        buildCapabilities({
          registry: routes,
          config,
          version: VERSION,
          dependencies: dependencies(),
        }),
        requestId,
      );
    },
  });

  routes.push({
    method: 'GET',
    path: '/openapi.json',
    operationId: 'getOpenApi',
    summary: 'OpenAPI 3.1 document generated from the route registry',
    usage: 'Fetch the OpenAPI 3.1 document projected from the same registry, for standard toolchain integration.',
    example: { method: 'GET', path: '/openapi.json' },
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    responses: { 200: jsonResponse('OpenAPI document') },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, buildOpenApi({ registry: routes, config, version: VERSION }), requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/v1/jobs',
    operationId: 'createJob',
    summary: 'Upload a document and create a job',
    usage: 'Upload one or more documents and create ingestion job(s); returns 202 with the job or batch resource Location header.',
    example: {
      method: 'POST',
      path: '/v1/jobs?filename=sample.pdf',
      headers: { 'Content-Type': 'application/pdf' },
      body: '<raw application/pdf bytes>',
    },
    scope: 'jobs:write',
    tags: ['jobs'],
    // Every raw content type comes from the format registry; multipart is the
    // second intake shape this route owns.
    requestContentTypes: [...uploadContentTypes(), 'multipart/form-data'],
    requestSchemas: Object.fromEntries([
      ...uploadContentTypes().map((type) => [type, { type: 'string', format: 'binary' }]),
      [
        'multipart/form-data',
        {
          type: 'object',
          properties: {
            file: { type: 'array', items: { type: 'string', format: 'binary' } },
          },
        },
      ],
    ]),
    query: ['until', 'profile', 'target', 'priority', 'filename', 'callbackUrl'],
    headers: ['X-Filename', 'X-Priority', 'Idempotency-Key', 'X-Callback-Url'],
    paramDocs: {
      until: 'Stop after this pipeline stage (S0..S6); defaults to the configured default.',
      profile: 'Named pipeline config profile; defaults to default.',
      target: 'Workdir target id; defaults to the normalized source stem.',
      priority: 'Scheduling priority 0-9, higher first; defaults to 0.',
      filename: 'Original filename; the X-Filename header takes precedence.',
      callbackUrl:
        'Opt-in webhook URL for terminal events; its host must be allow-listed. The X-Callback-Url header is the fallback.',
      'X-Filename': 'Original filename; takes precedence over the filename query.',
      'X-Priority': 'Scheduling priority 0-9; the priority query takes precedence.',
      'Idempotency-Key': 'Opaque 8-128 character key; a replay returns the original job.',
      'X-Callback-Url': 'Callback URL; the callbackUrl query takes precedence.',
    },
    responses: {
      202: {
        ...jsonResponse('Job accepted'),
        headers: { Location: locationHeader },
      },
      200: {
        ...jsonResponse('Idempotent replay of an existing job'),
        headers: {
          Location: locationHeader,
          'Idempotent-Replayed': {
            description: 'True when this response replays an existing job',
            schema: { type: 'string' },
          },
        },
      },
      400: jsonResponse('Invalid parameter or document format'),
      409: jsonResponse('Job id conflict'),
      413: jsonResponse('Upload too large'),
      415: jsonResponse('Unsupported content type'),
    },
    handler: async ({ req, res, query, requestId, url }) => {
      const outcome = await jobs.createJob({ req, url, query, requestId });
      if (outcome.kind === 'batch') {
        const headers = { Location: `/v1/batches/${outcome.batch.id}` };
        if (outcome.replayed) headers['Idempotent-Replayed'] = 'true';
        sendJson(
          res,
          outcome.replayed ? 200 : 202,
          { batch: outcome.batch, jobs: outcome.jobs },
          requestId,
          headers,
        );
        return;
      }
      const { job, replayed } = outcome;
      const headers = { Location: `/v1/jobs/${job.id}` };
      if (replayed) headers['Idempotent-Replayed'] = 'true';
      sendJson(res, replayed ? 200 : 202, { job }, requestId, headers);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs',
    operationId: 'listJobs',
    summary: 'List jobs with filters and cursor paging',
    usage: 'List jobs with a status filter and cursor paging; returns one page of job records plus nextCursor.',
    example: { method: 'GET', path: '/v1/jobs?status=queued&limit=20' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['status', 'limit', 'cursor'],
    headers: [],
    paramDocs: {
      status: 'Only jobs in this state.',
      limit: 'Page size 1..100; defaults to 20.',
      cursor: 'Opaque cursor from a previous page (exclusive).',
    },
    responses: {
      200: jsonResponse('One page of jobs'),
    },
    handler: async ({ res, query, requestId }) => {
      sendJson(res, 200, await jobs.listJobs({ query }), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/deadletter',
    operationId: 'getDeadLetter',
    summary: 'Terminal failed and cancelled jobs with their retryability',
    usage: 'List terminal failed and cancelled jobs with their retryability; returns one page of dead-letter entries.',
    example: { method: 'GET', path: '/v1/deadletter?limit=20' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['limit', 'cursor'],
    headers: [],
    paramDocs: {
      limit: 'Page size 1..100; defaults to 20.',
      cursor: 'Opaque cursor from a previous page (exclusive).',
    },
    responses: {
      200: jsonResponse('One page of dead-letter entries'),
      400: jsonResponse('Invalid limit or cursor'),
    },
    handler: async ({ res, query, requestId }) => {
      sendJson(res, 200, await jobs.getDeadLetter({ query }), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs/{id}',
    operationId: 'getJob',
    summary: 'Read one job',
    usage: 'Read one job by id; returns the job resource with its state, stage progress and error details.',
    example: { method: 'GET', path: '/v1/jobs/job_20261226093000_a1b2c3d4' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: jsonResponse('The job resource'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
    },
    handler: async ({ res, params, requestId }) => {
      sendJson(res, 200, { job: await jobs.getJob({ params }) }, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs/{id}/wait',
    operationId: 'waitForJob',
    summary: 'Long-poll until the job is terminal or the timeout expires',
    usage: 'Long-poll one job until it is terminal or the timeout expires; returns the latest job plus timedOut.',
    example: { method: 'GET', path: '/v1/jobs/job_20261226093000_a1b2c3d4/wait?timeout=30' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['timeout'],
    headers: [],
    paramDocs: {
      timeout: 'Seconds to wait 1..120; defaults to 30. Returns the latest job on timeout.',
    },
    responses: {
      200: jsonResponse('The latest job resource and whether the wait timed out'),
      400: jsonResponse('Invalid job id or timeout'),
      404: jsonResponse('Job not found'),
    },
    handler: async ({ res, params, query, requestId }) => {
      sendJson(res, 200, await jobs.waitForJob({ params, query }), requestId);
    },
  });

  routes.push({
    method: 'DELETE',
    path: '/v1/jobs/{id}',
    operationId: 'cancelJob',
    summary: 'Cancel a queued job or request cancellation of a running job',
    usage: 'Cancel a queued job or request cancellation of a running one; returns 202 with the job.',
    example: { method: 'DELETE', path: '/v1/jobs/job_20261226093000_a1b2c3d4' },
    scope: 'jobs:write',
    tags: ['jobs'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      202: jsonResponse('The cancelled or cancel-requested job'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('Job is not active'),
    },
    handler: async ({ res, params, requestId }) => {
      sendJson(res, 202, { job: await jobs.cancelJob({ params, requestId }) }, requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/v1/jobs/{id}/retry',
    operationId: 'retryJob',
    summary: 'Requeue a failed or cancelled job',
    usage: 'Requeue a failed or cancelled job for another run; returns 202 with the requeued job.',
    example: { method: 'POST', path: '/v1/jobs/job_20261226093000_a1b2c3d4/retry' },
    scope: 'jobs:write',
    tags: ['jobs'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      202: jsonResponse('The requeued job'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('Job is not retryable'),
      503: jsonResponse('Queue is full'),
    },
    handler: async ({ res, params, requestId }) => {
      sendJson(res, 202, { job: await jobs.retryJob({ params }) }, requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/v1/jobs/{id}/publish',
    operationId: 'publishJob',
    summary: 'Publish a succeeded workdir or repair its index handoff',
    usage: 'Publish a succeeded workdir into the analyzed corpus or repair its index handoff; returns the job with the publication outcome.',
    example: { method: 'POST', path: '/v1/jobs/job_20261226093000_a1b2c3d4/publish' },
    scope: 'queue:admin',
    tags: ['jobs'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: jsonResponse('The job with its publication outcome'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('The job is not publishable in its current publication state'),
    },
    handler: async ({ res, params, requestId }) => {
      sendJson(res, 200, { job: await jobs.publishJob({ params }) }, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs/{id}/log',
    operationId: 'getJobLog',
    summary: 'Worker log tail (plain text)',
    usage: 'Fetch the worker log tail as plain text, to diagnose a failed or stuck job.',
    example: { method: 'GET', path: '/v1/jobs/job_20261226093000_a1b2c3d4/log?tail=200' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['tail'],
    headers: [],
    paramDocs: {
      tail: 'Number of trailing lines 1..2000; defaults to 200.',
    },
    responses: {
      200: textResponse('Worker log tail; empty when the worker has not written yet'),
      400: jsonResponse('Invalid job id or tail'),
      404: jsonResponse('Job not found'),
    },
    handler: async ({ res, params, query, requestId }) => {
      sendText(res, 200, await jobs.getLog({ params, query }), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs/{id}/events',
    operationId: 'getJobEvents',
    summary: 'Job event trail as NDJSON, or an SSE follow stream',
    usage: 'Read the job event trail as NDJSON, or follow live events as server-sent events with follow=1.',
    example: { method: 'GET', path: '/v1/jobs/job_20261226093000_a1b2c3d4/events?since=-1' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['since', 'follow'],
    headers: [],
    paramDocs: {
      since:
        'Only events with seq greater than this; -1 (the default) includes the first event (seq 0).',
      follow:
        '0 (default) returns the current trail as NDJSON; 1 follows new events as server-sent events.',
    },
    responses: {
      200: {
        description: 'The event trail: NDJSON by default, SSE when follow=1',
        contentTypes: ['application/x-ndjson', 'text/event-stream'],
        schema: { type: 'string' },
      },
      400: jsonResponse('Invalid job id, since or follow'),
      404: jsonResponse('Job not found'),
    },
    handler: async ({ req, res, params, query, requestId }) => {
      await jobs.getJobEvents({ req, res, params, query, requestId });
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs/{id}/result',
    operationId: 'getJobResult',
    summary: 'ZIP download of the finished workdir',
    usage: 'Download the finished workdir as a deterministic ZIP; 409 until the job succeeded.',
    example: { method: 'GET', path: '/v1/jobs/job_20261226093000_a1b2c3d4/result' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: binaryResponse('The packaged workdir ZIP', ['application/zip']),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('Job has no available result'),
    },
    handler: async ({ req, res, params, requestId }) => {
      const delivery = await jobs.getResult({ params, req });
      await sendFile(res, delivery.status, delivery.filePath, {
        contentType: delivery.contentType,
        headers: delivery.headers,
        method: delivery.method,
        requestId,
        log: log ?? undefined,
        onDone: delivery.onDone ?? null,
      });
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs/{id}/files',
    operationId: 'getJobFiles',
    summary: 'Result file manifest',
    usage: 'Read the result file manifest of a finished job before downloading individual files.',
    example: { method: 'GET', path: '/v1/jobs/job_20261226093000_a1b2c3d4/files' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: jsonResponse('The result manifest projected for clients'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('Job has no available result'),
    },
    handler: async ({ res, params, requestId }) => {
      sendJson(res, 200, await jobs.getFiles({ params }), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/jobs/{id}/files/{path}',
    catchAll: true,
    operationId: 'getJobFile',
    summary: 'One result file, path-confined',
    usage: 'Download one result file by its manifest path; the path stays confined to the job workdir.',
    example: { method: 'GET', path: '/v1/jobs/job_20261226093000_a1b2c3d4/files/result.md' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: binaryResponse('The requested result file', RESULT_FILE_CONTENT_TYPES),
      400: jsonResponse('Invalid job id or path'),
      404: jsonResponse('Job or file not found'),
      409: jsonResponse('Job has no available result or the file does not match the manifest'),
    },
    handler: async ({ req, res, params, requestId }) => {
      const delivery = await jobs.getFile({ params, req });
      await sendFile(res, delivery.status, delivery.filePath, {
        contentType: delivery.contentType,
        headers: delivery.headers,
        method: delivery.method,
        requestId,
        log: log ?? undefined,
      });
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/batches/{id}',
    operationId: 'getBatch',
    summary: 'Read one batch aggregate',
    usage: 'Read one batch aggregate with the states of its child jobs.',
    example: { method: 'GET', path: '/v1/batches/bat_20261226093000_a1b2c3d4' },
    scope: 'jobs:read',
    tags: ['batches'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: jsonResponse('The batch aggregate derived from its child jobs'),
      400: jsonResponse('Invalid batch id'),
      404: jsonResponse('Batch not found'),
      409: jsonResponse('Incomplete batch group'),
    },
    handler: async ({ res, params, requestId }) => {
      sendJson(res, 200, await jobs.getBatch({ params }), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/batches/{id}/wait',
    operationId: 'waitBatch',
    summary: 'Long-poll until every batch child is terminal or the timeout expires',
    usage: 'Long-poll one batch until every child job is terminal or the timeout expires; returns the latest aggregate plus timedOut.',
    example: { method: 'GET', path: '/v1/batches/bat_20261226093000_a1b2c3d4/wait?timeout=30' },
    scope: 'jobs:read',
    tags: ['batches'],
    requestContentTypes: [],
    query: ['timeout'],
    headers: [],
    paramDocs: {
      timeout: 'Seconds to wait 1..120; defaults to 30. Returns the latest aggregate on timeout.',
    },
    responses: {
      200: jsonResponse('The latest batch aggregate and whether the wait timed out'),
      400: jsonResponse('Invalid batch id or timeout'),
      404: jsonResponse('Batch not found'),
      409: jsonResponse('Incomplete batch group'),
    },
    handler: async ({ res, params, query, requestId }) => {
      sendJson(res, 200, await jobs.waitForBatch({ params, query }), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/batches/{id}/result',
    operationId: 'getBatchResult',
    summary: 'Grouped ZIP of the finished batch with its manifest',
    usage: 'Download the grouped batch ZIP with its manifest once every child job finished.',
    example: { method: 'GET', path: '/v1/batches/bat_20261226093000_a1b2c3d4/result' },
    scope: 'jobs:read',
    tags: ['batches'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: {
        ...binaryResponse('The grouped batch ZIP', ['application/zip']),
        headers: {
          'Content-Disposition': attachmentHeader,
          'X-Content-Sha256': contentShaHeader,
        },
      },
      400: jsonResponse('Invalid batch id'),
      404: jsonResponse('Batch not found'),
      409: jsonResponse('Batch result unavailable, or an incomplete batch group'),
    },
    handler: async ({ req, res, params, requestId }) => {
      const delivery = await jobs.getBatchResult({ params, req });
      await sendFile(res, delivery.status, delivery.filePath, {
        contentType: delivery.contentType,
        headers: delivery.headers,
        method: delivery.method,
        requestId,
        log: log ?? undefined,
        onDone: delivery.onDone ?? null,
      });
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/queue',
    operationId: 'getQueue',
    summary: 'Queue and worker summary',
    usage: 'Inspect queue depth, worker occupancy and the pause flag before scheduling more work.',
    example: { method: 'GET', path: '/v1/queue' },
    scope: 'jobs:read',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('Queue, worker and pause state') },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, jobs.getQueue(), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/v1/workers',
    operationId: 'getWorkers',
    summary: 'Worker slots and current assignments',
    usage: 'List the worker slots and their current job assignments.',
    example: { method: 'GET', path: '/v1/workers' },
    scope: 'jobs:read',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('Worker slot summary') },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, jobs.getWorkers(), requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/v1/queue/pause',
    operationId: 'pauseQueue',
    summary: 'Stop claiming new jobs',
    usage: 'Pause job claiming for maintenance; returns the paused state.',
    example: { method: 'POST', path: '/v1/queue/pause' },
    scope: 'queue:admin',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('The paused state') },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, jobs.pauseQueue(), requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/v1/queue/resume',
    operationId: 'resumeQueue',
    summary: 'Resume claiming jobs',
    usage: 'Resume job claiming after a pause; returns the paused state.',
    example: { method: 'POST', path: '/v1/queue/resume' },
    scope: 'queue:admin',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('The paused state') },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, jobs.resumeQueue(), requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/v1/admin/purge',
    operationId: 'purgeJobs',
    summary: 'Run one retention sweep',
    usage: 'Run one retention sweep now; returns the sweep result with expired and deleted counts.',
    example: { method: 'POST', path: '/v1/admin/purge' },
    scope: 'queue:admin',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('One sweep result') },
    handler: async ({ res, requestId }) => {
      sendJson(res, 200, await jobs.runPurge(), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/metrics',
    operationId: 'getMetrics',
    summary: 'JSON metrics snapshot',
    usage: 'Read the traffic, queue, worker, pipeline and retention metrics snapshot as JSON.',
    example: { method: 'GET', path: '/metrics' },
    scope: 'jobs:read',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: jsonResponse('Traffic, queue, worker, pipeline and retention snapshot'),
      401: jsonResponse('Missing or invalid credentials'),
      403: jsonResponse('Insufficient scope'),
    },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, jobs.getMetrics(), requestId);
    },
  });

  return routes;
}
