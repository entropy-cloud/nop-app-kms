// src/routes.mjs — the one route registry. Routing, capabilities and OpenAPI all
// project from this array; handlers live on the entries and are stripped by both
// projections.
//
// M2-WI2 canonical surface: every business operation is /r/NopKmsIngestApi__*
// with the ApiResponse envelope (docs/analysis/2026-12-26-unified-canonical-map.md
// §1); binary payloads ride the nop-file-mirrored /f/upload + /f/download/{fileId}
// pair. The legacy /v1/* REST surface is deleted with no aliases.

import { buildCapabilities } from './capabilities.mjs';
import { createFileRegistry } from './files.mjs';
import { sendApi, sendError, sendFile, sendJson, sendText } from './envelope.mjs';
import { errorFor } from './errors.mjs';
import { stat } from 'node:fs/promises';

import { applySelection } from './selection.mjs';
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

// nop-file download headers (RFC 6266/5987): ASCII fallback plus the encoded
// UTF-8 parameter, and the header exposed to browser clients.
function contentDispositionFor(fileName) {
  const ascii = String(fileName ?? 'download').replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(String(fileName ?? 'download'));
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const DOWNLOAD_HEADERS = { 'Access-Control-Expose-Headers': 'content-disposition' };

const RESULT_FILE_CONTENT_TYPES = [
  'text/markdown',
  'application/json',
  'image/png',
  'image/jpeg',
  'application/octet-stream',
];

// The JSON query routes accept `@selection` (conventions §4); POST mutations
// accept it as a body key the caller strips before the service sees the args.
const SELECTION_QUERY = ['@selection'];

function selected(res, status, data, query, requestId, headers = {}) {
  sendApi(res, status, applySelection(data, query?.['@selection']), requestId, headers);
}

export function buildRoutes({
  config,
  health,
  jobs,
  files,
  now = Date.now,
  log = null,
  dependencies = () => null,
}) {
  // `health` is a function/closure, not a snapshot: the ingest CLI can disappear
  // after start and the next /health must observe that.
  const probeHealth = typeof health === 'function' ? health : () => health;
  const fileRegistry = files ?? createFileRegistry({ dataRoot: config.storage.dataRoot, now });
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
          links: { health: '/health', capabilities: '/r/NopKmsIngestApi__capabilities', openapi: '/openapi.json' },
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
    path: '/r/NopKmsIngestApi__capabilities',
    operationId: 'getCapabilities',
    summary: 'Agent discovery: endpoints, limits, content types, states, stages',
    usage: 'Read the agent discovery document: endpoints with usage and examples, limits, formats, job states and pipeline stages.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__capabilities' },
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    responses: { 200: jsonResponse('Capabilities document') },
    handler: ({ res, requestId }) => {
      sendApi(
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

  // ---- binary intake: nop-file mirrored upload (NopKmsIngestApi__upload) ----
  routes.push({
    method: 'POST',
    path: '/f/upload',
    operationId: 'uploadDocument',
    summary: 'Upload one or more documents and create ingestion job(s)',
    usage:
      'nop-file upload: one or more named `file` parts (or a raw body with ?filename=) create job(s); ' +
      'returns ApiResponse{value:"/f/download/{fileId}", filename, jobId} for a single document or ' +
      '{batchId, jobIds, jobs} for a multi-file batch.',
    example: {
      method: 'POST',
      path: '/f/upload?filename=sample.pdf',
      headers: { 'Content-Type': 'application/pdf' },
      body: '<raw application/pdf bytes>',
    },
    scope: 'jobs:write',
    tags: ['jobs'],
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
    query: ['until', 'profile', 'target', 'priority', 'filename', 'callbackUrl', 'bizObjName', 'fieldName'],
    headers: ['X-Filename', 'X-Priority', 'Idempotency-Key', 'X-Callback-Url'],
    paramDocs: {
      until: 'Stop after this pipeline stage (S0..S6); defaults to the configured default.',
      profile: 'Named pipeline config profile; defaults to default.',
      target: 'Workdir target id; defaults to the normalized source stem.',
      priority: 'Scheduling priority 0-9, higher first; defaults to 0.',
      filename: 'Original filename; the X-Filename header takes precedence.',
      callbackUrl:
        'Opt-in webhook URL for terminal events; its host must be allow-listed. The X-Callback-Url header is the fallback.',
      bizObjName: 'Optional nop-file biz object name attached to the upload record.',
      fieldName: 'Optional nop-file field name attached to the upload record.',
      'X-Filename': 'Original filename; takes precedence over the filename query.',
      'X-Priority': 'Scheduling priority 0-9; the priority query takes precedence.',
      'Idempotency-Key': 'Opaque 8-128 character key; a replay returns the original job.',
      'X-Callback-Url': 'Callback URL; the callbackUrl query takes precedence.',
    },
    responses: {
      200: jsonResponse('ApiResponse with the job/batch anchor'),
      400: jsonResponse('Invalid parameter or document format'),
      409: jsonResponse('Job id conflict'),
      413: jsonResponse('Upload too large'),
      415: jsonResponse('Unsupported content type'),
    },
    handler: async ({ req, res, query, requestId, url }) => {
      const outcome = await jobs.createJob({ req, url, query, requestId });
      if (outcome.kind === 'batch') {
        selected(
          res,
          200,
          {
            value: null,
            filename: null,
            batchId: outcome.batch.id,
            batch: outcome.batch,
            jobIds: outcome.jobs.map((job) => job.id),
            jobs: outcome.jobs,
          },
          query,
          requestId,
        );
        return;
      }
      const { job, replayed } = outcome;
      // Mint the nop-style download link for the stored upload bytes.
      let value = null;
      try {
        const deliverables = await jobs.mintDeliverables({ params: { id: job.id } });
        const record = await fileRegistry.put({
          kind: deliverables.input.kind,
          ownerId: job.id,
          fileName: deliverables.input.fileName,
          mimeType: deliverables.input.mimeType,
          sha256: deliverables.input.sha256,
          bizObjName: query?.bizObjName ?? 'KmsIngestJob',
          fieldName: query?.fieldName ?? 'input',
        });
        value = `/f/download/${record.fileId}`;
      } catch {
        value = null; // the link is additive; job creation already succeeded
      }
      selected(
        res,
        200,
        { value, filename: job.input.filename, jobId: job.id, job },
        query,
        requestId,
      );
    },
  });

  // ---- binary delivery: nop-file mirrored download (NopKmsIngestApi__download) ----
  async function streamDownload({ res, req, params, requestId }) {
    const record = await fileRegistry.get(params?.fileId);
    if (!record) {
      throw errorFor('not-found', `File not found: ${params?.fileId}`, { fileId: params?.fileId });
    }
    const delivery = await resolveDownloadDelivery(record, req);
    // The nop content-disposition form wins over any legacy header the delivery
    // seam carries; the same key with different casing is dropped first.
    const deliveryHeaders = { ...(delivery.headers ?? {}) };
    for (const key of Object.keys(deliveryHeaders)) {
      if (key.toLowerCase() === 'content-disposition') delete deliveryHeaders[key];
    }
    await sendFile(res, delivery.status, delivery.filePath, {
      contentType: delivery.contentType,
      headers: {
        ...deliveryHeaders,
        ...DOWNLOAD_HEADERS,
        'content-disposition': contentDispositionFor(delivery.fileName ?? record.fileName),
      },
      method: delivery.method,
      requestId,
      log: log ?? undefined,
      onDone: delivery.onDone ?? null,
    });
  }

  async function resolveDownloadDelivery(record, req) {
    const method = req?.method === 'HEAD' ? 'HEAD' : 'GET';
    const descriptor = async () => {
      const deliverables = await jobs.mintDeliverables({ params: { id: record.ownerId } });
      if (record.kind === 'job-file') {
        const match = deliverables.files.find((file) => file.path === record.path);
        if (!match) {
          throw errorFor('not-found', `File not found: ${record.path}`, { path: record.path });
        }
        return match;
      }
      if (record.kind === 'job-result') {
        if (!deliverables.result) {
          throw errorFor('result-unavailable', 'Result is not available', { id: record.ownerId });
        }
        return deliverables.result;
      }
      if (record.kind === 'job-log') return deliverables.log;
      return deliverables.input;
    };

    if (record.kind === 'batch-result') {
      const delivery = await jobs.getBatchResult({ params: { id: record.ownerId }, req });
      return { ...delivery, fileName: record.fileName, method };
    }
    // Validated delivery seams: the jobs service owns the confinement and
    // cross-check state table for result/file deliveries, and its download
    // metrics hooks fire exactly once per served stream.
    if (record.kind === 'job-result') {
      const delivery = await jobs.getResult({ params: { id: record.ownerId }, req });
      return { ...delivery, method };
    }
    if (record.kind === 'job-file') {
      const delivery = await jobs.getFile({ params: { id: record.ownerId, path: record.path }, req });
      return { ...delivery, method };
    }
    const found = await descriptor();
    let info;
    try {
      info = await stat(found.filePath);
    } catch {
      throw errorFor('not-found', `File content is no longer available: ${record.fileName}`, {
        fileId: record.fileId,
      });
    }
    return {
      status: 200,
      filePath: found.filePath,
      contentType: found.mimeType ?? record.mimeType,
      fileName: found.fileName ?? record.fileName,
      method,
      headers: record.sha256 ? { 'X-Content-Sha256': record.sha256 } : {},
    };
  }

  const downloadEntry = (method) => ({
    method,
    path: '/f/download/{fileId}',
    operationId: method === 'POST' ? 'downloadDocumentPost' : 'downloadDocument',
    summary: 'Download one deliverable by file id (nop-file contract)',
    usage:
      'Resolve a {value} link from an upload or a JSON operation and stream the bytes with the nop ' +
      'content-disposition form (filename*=UTF-8\'\'), exposing the header to browser clients.',
    example: { method, path: '/f/download/01234567-89ab-cdef-0123-456789abcdef' },
    scope: 'jobs:read',
    tags: ['files'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: binaryResponse('The deliverable stream', ['application/octet-stream', 'application/zip', 'text/plain', 'application/pdf', ...RESULT_FILE_CONTENT_TYPES]),
      404: jsonResponse('Unknown fileId or the deliverable is gone'),
      409: jsonResponse('The deliverable is not available in the current state'),
    },
    handler: async ({ req, res, params, requestId }) => {
      await streamDownload({ res, req, params, requestId });
    },
  });
  routes.push(downloadEntry('GET'));
  routes.push(downloadEntry('POST'));

  // ---- canonical JSON operations ----
  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__findJobs',
    operationId: 'findJobs',
    summary: 'List jobs with filters and cursor paging',
    usage: 'List jobs with a status filter and cursor paging; returns one page of job records plus nextCursor.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__findJobs?status=queued&limit=20' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['status', 'limit', 'cursor', ...SELECTION_QUERY],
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
      selected(res, 200, await jobs.listJobs({ query }), query, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__deadLetter',
    operationId: 'deadLetter',
    summary: 'Terminal failed and cancelled jobs with their retryability',
    usage: 'List terminal failed and cancelled jobs with their retryability; returns one page of dead-letter entries.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__deadLetter?limit=20' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['limit', 'cursor', ...SELECTION_QUERY],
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
      selected(res, 200, await jobs.getDeadLetter({ query }), query, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__job',
    operationId: 'job',
    summary: 'Read one job',
    usage: 'Read one job by id; returns the job resource with its state, stage progress and error details.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__job?jobId=job_20261226093000_a1b2c3d4' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['jobId', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      jobId: 'The job id (required).',
    },
    responses: {
      200: jsonResponse('The job resource'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
    },
    handler: async ({ res, query, requestId }) => {
      const job = await jobs.getJob({ params: { id: query.jobId } });
      selected(res, 200, { job }, query, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__waitJob',
    operationId: 'waitJob',
    summary: 'Long-poll until the job is terminal or the timeout expires',
    usage: 'Long-poll one job until it is terminal or the timeout expires; returns the latest job plus timedOut.',
    example: {
      method: 'GET',
      path: '/r/NopKmsIngestApi__waitJob?jobId=job_20261226093000_a1b2c3d4&timeout=30',
    },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['jobId', 'timeout', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      jobId: 'The job id (required).',
      timeout: 'Seconds to wait 1..120; defaults to 30. Returns the latest job on timeout.',
    },
    responses: {
      200: jsonResponse('The latest job resource and whether the wait timed out'),
      400: jsonResponse('Invalid job id or timeout'),
      404: jsonResponse('Job not found'),
    },
    handler: async ({ res, query, requestId }) => {
      const outcome = await jobs.waitForJob({ params: { id: query.jobId }, query });
      selected(res, 200, outcome, query, requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/r/NopKmsIngestApi__cancelJob',
    operationId: 'cancelJob',
    summary: 'Cancel a queued job or request cancellation of a running job',
    usage: 'Cancel a queued job or request cancellation of a running one; returns the job.',
    example: {
      method: 'POST',
      path: '/r/NopKmsIngestApi__cancelJob',
      headers: { 'content-type': 'application/json' },
      body: { jobId: 'job_20261226093000_a1b2c3d4' },
    },
    scope: 'jobs:write',
    tags: ['jobs'],
    requestContentTypes: ['application/json'],
    query: ['jobId', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      jobId: 'The job id; the flat body key wins over the query parameter.',
    },
    responses: {
      200: jsonResponse('The cancelled or cancel-requested job'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('Job is not active'),
    },
    handler: async ({ req, res, query, requestId }) => {
      const body = await readJsonBody(req);
      const jobId = body?.jobId ?? query.jobId;
      const job = await jobs.cancelJob({ params: { id: jobId }, requestId });
      selected(res, 200, { job }, query, requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/r/NopKmsIngestApi__retryJob',
    operationId: 'retryJob',
    summary: 'Requeue a failed or cancelled job',
    usage: 'Requeue a failed or cancelled job for another run; returns the requeued job.',
    example: {
      method: 'POST',
      path: '/r/NopKmsIngestApi__retryJob',
      headers: { 'content-type': 'application/json' },
      body: { jobId: 'job_20261226093000_a1b2c3d4' },
    },
    scope: 'jobs:write',
    tags: ['jobs'],
    requestContentTypes: ['application/json'],
    query: ['jobId', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      jobId: 'The job id; the flat body key wins over the query parameter.',
    },
    responses: {
      200: jsonResponse('The requeued job'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('Job is not retryable'),
      503: jsonResponse('Queue is full'),
    },
    handler: async ({ req, res, query, requestId }) => {
      const body = await readJsonBody(req);
      const job = await jobs.retryJob({ params: { id: body?.jobId ?? query.jobId } });
      selected(res, 200, { job }, query, requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/r/NopKmsIngestApi__publishJob',
    operationId: 'publishJob',
    summary: 'Publish a succeeded workdir or repair its index handoff',
    usage: 'Publish a succeeded workdir into the analyzed corpus or repair its index handoff; returns the job with the publication outcome.',
    example: {
      method: 'POST',
      path: '/r/NopKmsIngestApi__publishJob',
      headers: { 'content-type': 'application/json' },
      body: { jobId: 'job_20261226093000_a1b2c3d4' },
    },
    scope: 'queue:admin',
    tags: ['jobs'],
    requestContentTypes: ['application/json'],
    query: ['jobId', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      jobId: 'The job id; the flat body key wins over the query parameter.',
    },
    responses: {
      200: jsonResponse('The job with its publication outcome'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('The job is not publishable in its current publication state'),
    },
    handler: async ({ req, res, query, requestId }) => {
      const body = await readJsonBody(req);
      const job = await jobs.publishJob({ params: { id: body?.jobId ?? query.jobId } });
      selected(res, 200, { job }, query, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__jobFiles',
    operationId: 'jobFiles',
    summary: 'Result file manifest with download links',
    usage:
      'Read the result manifest of a finished job; every deliverable carries {value:"/f/download/{fileId}", ' +
      'filename} and is downloaded through the nop-file face.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__jobFiles?jobId=job_20261226093000_a1b2c3d4' },
    scope: 'jobs:read',
    tags: ['files'],
    requestContentTypes: [],
    query: ['jobId', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      jobId: 'The job id (required).',
    },
    responses: {
      200: jsonResponse('The manifest projected for clients with download links'),
      400: jsonResponse('Invalid job id'),
      404: jsonResponse('Job not found'),
      409: jsonResponse('Job has no available result'),
    },
    handler: async ({ res, query, requestId }) => {
      let data;
      try {
        const manifest = await jobs.getFiles({ params: { id: query.jobId } });
        data = await withDownloadLinks(query.jobId, manifest);
      } catch (error) {
        // Terminal without a packaged result (failed/cancelled/expired): the
        // manifest face still exposes the input and worker-log downloads.
        if (error?.code !== 'result-unavailable') throw error;
        data = await withDownloadLinks(query.jobId, {
          jobId: query.jobId,
          files: [],
          total: 0,
          result: null,
        });
        data.result = null;
      }
      selected(res, 200, data, query, requestId);
    },
  });

  // Mint {value,filename} links for every deliverable of one job and attach
  // them to the manifest projection (map §1 #13: the JSON entry point).
  async function withDownloadLinks(jobId, manifest) {
    const deliverables = await jobs.mintDeliverables({ params: { id: jobId } });
    const mint = async (descriptor, fieldName) =>
      fileRegistry.put({
        kind: descriptor.kind,
        ownerId: jobId,
        fileName: descriptor.fileName,
        mimeType: descriptor.mimeType,
        path: descriptor.path ?? null,
        sha256: descriptor.sha256 ?? null,
        bizObjName: 'KmsIngestJob',
        fieldName,
      });
    const link = (record) => ({ value: `/f/download/${record.fileId}`, filename: record.fileName });
    const inputRecord = await mint(deliverables.input, 'input');
    const logRecord = await mint(deliverables.log, 'log');
    const out = {
      ...manifest,
      input: { ...manifest.input, ...link(inputRecord) },
      log: link(logRecord),
      files: [],
    };
    if (manifest.files) {
      for (const file of manifest.files) {
        const descriptor = deliverables.files.find((entry) => entry.path === file.path);
        if (!descriptor) continue;
        const record = await mint({ ...descriptor, path: file.path }, `file:${file.path}`);
        out.files.push({ ...file, ...link(record) });
      }
    }
    if (deliverables.result) {
      const record = await mint(deliverables.result, 'result');
      out.result = link(record);
    }
    return out;
  }

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__jobEvents',
    operationId: 'jobEvents',
    summary: 'Job event trail as NDJSON, or an SSE follow stream',
    usage: 'Read the job event trail as NDJSON, or follow live events as server-sent events with follow=1.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__jobEvents?jobId=job_20261226093000_a1b2c3d4&since=-1' },
    scope: 'jobs:read',
    tags: ['jobs'],
    requestContentTypes: [],
    query: ['jobId', 'since', 'follow'],
    headers: [],
    paramDocs: {
      jobId: 'The job id (required).',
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
    handler: async ({ req, res, query, requestId }) => {
      await jobs.getJobEvents({ req, res, params: { id: query.jobId }, query, requestId });
    },
  });

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__batch',
    operationId: 'batch',
    summary: 'Read one batch aggregate',
    usage: 'Read one batch aggregate with the states of its child jobs; a complete batch carries {value,filename} for its grouped ZIP.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__batch?batchId=bat_20261226093000_a1b2c3d4' },
    scope: 'jobs:read',
    tags: ['batches'],
    requestContentTypes: [],
    query: ['batchId', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      batchId: 'The batch id (required).',
    },
    responses: {
      200: jsonResponse('The batch aggregate derived from its child jobs'),
      400: jsonResponse('Invalid batch id'),
      404: jsonResponse('Batch not found'),
      409: jsonResponse('Incomplete batch group'),
    },
    handler: async ({ res, query, requestId }) => {
      const aggregate = await jobs.getBatch({ params: { id: query.batchId } });
      const data = await withBatchResultLink(query.batchId, aggregate);
      selected(res, 200, data, query, requestId);
    },
  });

  async function withBatchResultLink(batchId, aggregate) {
    const out = { ...aggregate };
    // The grouped ZIP is built per download; the aggregate only advertises the
    // link when the group is complete, and never builds the artifact here.
    // Any terminal group is downloadable (succeeded / partial / failed); an
    // incomplete group advertises no link.
    const batchStatus = aggregate?.batch?.status ?? aggregate?.status ?? null;
    const terminal = new Set(['succeeded', 'partial', 'failed']);
    if (!terminal.has(batchStatus)) {
      out.result = null;
      return out;
    }
    const fileName = `batch-${batchId.slice(-8)}.zip`;
    const record = await fileRegistry.put({
      kind: 'batch-result',
      ownerId: batchId,
      fileName,
      mimeType: 'application/zip',
      sha256: null,
      bizObjName: 'KmsIngestBatch',
      fieldName: 'batchResult',
    });
    out.result = { value: `/f/download/${record.fileId}`, filename: fileName };
    return out;
  }

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__waitBatch',
    operationId: 'waitBatch',
    summary: 'Long-poll until every batch child is terminal or the timeout expires',
    usage: 'Long-poll one batch until every child job is terminal or the timeout expires; returns the latest aggregate plus timedOut.',
    example: {
      method: 'GET',
      path: '/r/NopKmsIngestApi__waitBatch?batchId=bat_20261226093000_a1b2c3d4&timeout=30',
    },
    scope: 'jobs:read',
    tags: ['batches'],
    requestContentTypes: [],
    query: ['batchId', 'timeout', ...SELECTION_QUERY],
    headers: [],
    paramDocs: {
      batchId: 'The batch id (required).',
      timeout: 'Seconds to wait 1..120; defaults to 30. Returns the latest aggregate on timeout.',
    },
    responses: {
      200: jsonResponse('The latest batch aggregate and whether the wait timed out'),
      400: jsonResponse('Invalid batch id or timeout'),
      404: jsonResponse('Batch not found'),
      409: jsonResponse('Incomplete batch group'),
    },
    handler: async ({ res, query, requestId }) => {
      const outcome = await jobs.waitForBatch({ params: { id: query.batchId }, query });
      const aggregate = outcome.batch
        ? { batch: outcome.batch, jobs: outcome.jobs, timedOut: outcome.timedOut }
        : outcome;
      const data = await withBatchResultLink(query.batchId, aggregate);
      selected(res, 200, data, query, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__queue',
    operationId: 'queue',
    summary: 'Queue and worker summary',
    usage: 'Inspect queue depth, worker occupancy and the pause flag before scheduling more work.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__queue' },
    scope: 'jobs:read',
    tags: ['queue'],
    requestContentTypes: [],
    query: SELECTION_QUERY,
    headers: [],
    responses: { 200: jsonResponse('Queue, worker and pause state') },
    handler: async ({ res, query, requestId }) => {
      selected(res, 200, await jobs.getQueue(), query, requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/r/NopKmsIngestApi__workers',
    operationId: 'workers',
    summary: 'Worker slots and current assignments',
    usage: 'List the worker slots and their current job assignments.',
    example: { method: 'GET', path: '/r/NopKmsIngestApi__workers' },
    scope: 'jobs:read',
    tags: ['queue'],
    requestContentTypes: [],
    query: SELECTION_QUERY,
    headers: [],
    responses: { 200: jsonResponse('Worker slot summary') },
    handler: async ({ res, query, requestId }) => {
      selected(res, 200, await jobs.getWorkers(), query, requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/r/NopKmsIngestApi__pauseQueue',
    operationId: 'pauseQueue',
    summary: 'Stop claiming new jobs',
    usage: 'Pause job claiming for maintenance; returns the paused state.',
    example: { method: 'POST', path: '/r/NopKmsIngestApi__pauseQueue' },
    scope: 'queue:admin',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('The paused state') },
    handler: ({ res, requestId }) => {
      sendApi(res, 200, jobs.pauseQueue(), requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/r/NopKmsIngestApi__resumeQueue',
    operationId: 'resumeQueue',
    summary: 'Resume claiming jobs',
    usage: 'Resume job claiming after a pause; returns the paused state.',
    example: { method: 'POST', path: '/r/NopKmsIngestApi__resumeQueue' },
    scope: 'queue:admin',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('The paused state') },
    handler: ({ res, requestId }) => {
      sendApi(res, 200, jobs.resumeQueue(), requestId);
    },
  });

  routes.push({
    method: 'POST',
    path: '/r/NopKmsIngestApi__purgeJobs',
    operationId: 'purgeJobs',
    summary: 'Run one retention sweep',
    usage: 'Run one retention sweep now; returns the sweep result with expired and deleted counts.',
    example: { method: 'POST', path: '/r/NopKmsIngestApi__purgeJobs' },
    scope: 'queue:admin',
    tags: ['queue'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: { 200: jsonResponse('One sweep result') },
    handler: async ({ res, requestId }) => {
      sendApi(res, 200, await jobs.runPurge(), requestId);
    },
  });

  routes.push({
    method: 'GET',
    path: '/metrics',
    operationId: 'getMetrics',
    summary: 'JSON metrics snapshot',
    usage: 'Read the traffic, queue, worker, pipeline and retention metrics snapshot as JSON.',
    example: { method: 'GET', path: '/metrics' },
    scope: null,
    tags: ['discovery'],
    requestContentTypes: [],
    query: [],
    headers: [],
    responses: {
      200: jsonResponse('Traffic, queue, worker, pipeline and retention snapshot'),
    },
    handler: ({ res, requestId }) => {
      sendJson(res, 200, jobs.getMetrics(), requestId);
    },
  });

  return routes;
}

// Flat-body reader for POST mutations (conventions §2: parameters are top-level
// keys). An absent or non-JSON body is an empty argument object; oversized or
// malformed bodies are a 400, never a hang.
async function readJsonBody(req) {
  const type = String(req?.headers?.['content-type'] ?? '');
  if (req === null || req === undefined || !type.includes('application/json')) return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) {
      throw errorFor('invalid-parameter', 'Request body too large', { field: 'body' });
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw errorFor('invalid-parameter', 'Malformed JSON body', { field: 'body' });
  }
}
