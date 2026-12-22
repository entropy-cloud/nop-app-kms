// src/contract.mjs — the owner-doc closed sets. Declared here in WI1, enforced by
// later work items. This module imports nothing from routes/capabilities so all of
// them can import it without a cycle.

export const AUTH_SCHEMES = Object.freeze(['bearer', 'x-api-key']);

export const AUTH_SCOPES = Object.freeze(['jobs:read', 'jobs:write', 'queue:admin']);

export const JOB_STATES = Object.freeze([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'expired',
]);

// How a publication treats an existing analyzed target: refuse, or pick the
// first free suffixed name.
export const PUBLISH_CONFLICT_POLICIES = Object.freeze(['fail', 'suffix']);

// The closed, path-free vocabulary of `result.published`. Raw filesystem
// errors, stderr tails and paths never enter the record.
export const PUBLISH_ERRORS = Object.freeze([
  'target-exists',
  'copy-failed',
  'index-failed',
  'index-timeout',
  'index-spawn-failed',
  'publication-changed',
  'unknown',
]);

export const PUBLISH_STATUSES = Object.freeze(['succeeded', 'failed']);

export const PUBLISH_INDEX_STATUSES = Object.freeze(['skipped', 'succeeded', 'failed']);

// How the intake identified a job's format: both identity sources agreed, only
// the content type was registered, or only the filename extension was.
export const DETECTED_BY = Object.freeze([
  'content-type+extension',
  'content-type',
  'filename-extension',
]);
