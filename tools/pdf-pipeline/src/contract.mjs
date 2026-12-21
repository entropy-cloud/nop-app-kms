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
