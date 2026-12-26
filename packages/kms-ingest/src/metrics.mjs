// src/metrics.mjs — one in-process metrics registry and the JSON snapshot.
//
// There is no label map: dynamic names are expanded from two fixed templates
// with validated values, so cardinality is bounded by construction:
//   http.status.<3-digit code>
//   http.operation.<operationId from the route registry>
// The router is the only caller of http.operation.* and takes the id from the
// registry; the lexical rule here bounds the shape at the registry boundary.
//
// Job/queue/worker values in the snapshot come from the live store/runner
// authorities; counters only cover events not otherwise derivable.

const COUNTER_NAMES = Object.freeze([
  'http.requests',
  'http.errors',
  'uploads.accepted',
  'uploads.bytes',
  'uploads.rejected',
  'downloads.count',
  'downloads.bytes',
  'pipeline.runs',
  'pipeline.succeeded',
  'pipeline.failed',
  'pipeline.cancelled',
  'pipeline.timeout',
  'pipeline.halt',
  'retention.sweeps',
  'retention.purged',
  'retention.failed',
  'auth.rejected',
]);

const OBSERVATION_NAMES = Object.freeze(['http.durationMs']);

const STATUS_RE = /^http\.status\.(\d{3})$/;
const OPERATION_RE = /^http\.operation\.([A-Za-z][A-Za-z0-9_-]*)$/;

const COUNTERS = new Set(COUNTER_NAMES);
const OBSERVATIONS = new Set(OBSERVATION_NAMES);

// Counter|observation kind, or null when the name is not registered.
function kindOf(name) {
  if (typeof name !== 'string' || name === '') return null;
  if (COUNTERS.has(name)) return 'counter';
  if (OBSERVATIONS.has(name)) return 'observation';
  if (STATUS_RE.test(name)) return 'counter';
  if (OPERATION_RE.test(name)) return 'counter';
  return null;
}

function assertValue(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`metric value must be a finite non-negative number, got ${JSON.stringify(value)}`);
  }
}

export function createMetrics({ startedAt, now = Date.now } = {}) {
  if (!Number.isFinite(Number(startedAt))) {
    throw new TypeError('createMetrics requires a finite startedAt (milliseconds)');
  }
  const origin = Number(startedAt);
  const clock = typeof now === 'function' ? now : () => now;

  const counters = new Map();
  const observations = new Map();

  function counter(name) {
    return counters.get(name) ?? 0;
  }

  function inc(name, value = 1) {
    const kind = kindOf(name);
    if (kind === null) throw new TypeError(`unknown metric: ${JSON.stringify(name)}`);
    if (kind !== 'counter') throw new TypeError(`${name} is an observation; use observe()`);
    assertValue(value);
    counters.set(name, counter(name) + value);
  }

  function observe(name, value) {
    const kind = kindOf(name);
    if (kind === null) throw new TypeError(`unknown metric: ${JSON.stringify(name)}`);
    if (kind !== 'observation') throw new TypeError(`${name} is a counter; use inc()`);
    assertValue(value);
    const entry = observations.get(name) ?? { count: 0, sum: 0, max: 0 };
    entry.count += 1;
    entry.sum += value;
    entry.max = Math.max(entry.max, value);
    observations.set(name, entry);
  }

  function snapshot({ store = null, runner = null, config = null, callbacks = null } = {}) {
    const at = Number(clock());
    const uptimeMs = Number.isFinite(at) ? Math.max(0, at - origin) : 0;

    const byStatus = {};
    const byOperation = {};
    for (const [name, value] of counters) {
      const status = STATUS_RE.exec(name);
      if (status) {
        byStatus[status[1]] = value;
        continue;
      }
      const operation = OPERATION_RE.exec(name);
      if (operation) byOperation[operation[1]] = value;
    }

    const duration = observations.get('http.durationMs') ?? { count: 0, sum: 0, max: 0 };
    const summary = store?.summary?.() ?? {};
    const runnerStatus =
      runner?.status?.() ?? { paused: false, total: config?.workers?.concurrency ?? 1, busy: 0 };
    const oldestQueuedAt = store?.oldestQueuedAt?.() ?? null;
    const oldestMs = oldestQueuedAt === null ? NaN : Date.parse(oldestQueuedAt);

    return {
      uptimeMs,
      http: {
        requests: counter('http.requests'),
        errors: counter('http.errors'),
        byStatus,
        byOperation,
        durationMs: { count: duration.count, sum: duration.sum, max: duration.max },
      },
      jobs: summary,
      queue: {
        paused: Boolean(runnerStatus.paused),
        oldestQueuedAgeMs: Number.isFinite(oldestMs) ? Math.max(0, at - oldestMs) : null,
      },
      workers: {
        total: Number(runnerStatus.total ?? 0),
        busy: Number(runnerStatus.busy ?? 0),
      },
      uploads: {
        accepted: counter('uploads.accepted'),
        bytes: counter('uploads.bytes'),
        rejected: counter('uploads.rejected'),
      },
      downloads: { count: counter('downloads.count'), bytes: counter('downloads.bytes') },
      pipeline: {
        runs: counter('pipeline.runs'),
        succeeded: counter('pipeline.succeeded'),
        failed: counter('pipeline.failed'),
        cancelled: counter('pipeline.cancelled'),
        timeout: counter('pipeline.timeout'),
        halt: counter('pipeline.halt'),
      },
      retention: {
        sweeps: counter('retention.sweeps'),
        purged: counter('retention.purged'),
        failed: counter('retention.failed'),
      },
      callbacks: {
        pending: Number(callbacks?.pending ?? 0),
        delivered: Number(callbacks?.delivered ?? 0),
        failed: Number(callbacks?.failed ?? 0),
        inFlight: Number(callbacks?.inFlight ?? 0),
      },
      auth: { enabled: Boolean(config?.auth?.required), rejected: counter('auth.rejected') },
    };
  }

  function reset() {
    counters.clear();
    observations.clear();
  }

  return { inc, observe, snapshot, reset };
}
