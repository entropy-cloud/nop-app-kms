// src/events.mjs — the per-job event trail reader and the SSE projection.
//
// events.jsonl is append-only evidence written best-effort by the store; it is
// never an authority over job status. The reader re-validates every line and
// skips a corrupt one with a warning instead of failing the stream, so one bad
// line can never break a replay or a follow.

import { open, readFile } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';

// Closed set of event types after which no further event can be appended for
// the same delivery sequence.
export const TERMINAL_EVENT_TYPES = Object.freeze([
  'job.succeeded',
  'job.failed',
  'job.cancelled',
  'job.expired',
]);

// Exact SSE frames. `formatSse` covers ordinary events; these three are the
// stream lifecycle frames and are asserted byte-for-byte by the tests.
export const SSE_HEARTBEAT_FRAME = ': heartbeat\n\n';
export const SSE_END_FRAME = 'event: end\ndata: {"reason":"terminal"}\n\n';
export const SSE_TIMEOUT_FRAME = 'event: timeout\ndata: {"reason":"timeout"}\n\n';

export function isTerminalEvent(type) {
  return TERMINAL_EVENT_TYPES.includes(type);
}

export function formatSse(event) {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function formatNdjson(event) {
  return `${JSON.stringify(event)}\n`;
}

function isIsoTimestamp(value) {
  if (typeof value !== 'string') return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

// One line -> { event } or { reason }. `jobId`, when given, binds the line to
// the job the route serves; a line for another job is evidence of a copy, not
// of this job's history.
export function parseEventLine(line, { jobId = null } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { reason: 'not-json' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { reason: 'not-an-object' };
  }
  if (!Number.isInteger(parsed.seq) || parsed.seq < 0) return { reason: 'bad-seq' };
  if (!isIsoTimestamp(parsed.ts)) return { reason: 'bad-ts' };
  if (typeof parsed.type !== 'string' || parsed.type === '') return { reason: 'bad-type' };
  if (typeof parsed.jobId !== 'string' || parsed.jobId === '') return { reason: 'bad-job-id' };
  if (jobId !== null && parsed.jobId !== jobId) return { reason: 'job-id-mismatch' };
  return {
    event: {
      seq: parsed.seq,
      ts: parsed.ts,
      type: parsed.type,
      jobId: parsed.jobId,
      data: parsed.data ?? null,
    },
  };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Async generator over one job's event file.
//
//   final: true  (snapshot) reads the file once. A last line without a trailing
//                newline is a complete event and is emitted.
//   final: false (follow)   tails the file forever, buffering a partial line
//                until its newline arrives. ENOENT is not an error: the file
//                may appear later. The generator returns after a terminal event.
//
// `onPoll` is the stream lifecycle seam: it runs once per poll iteration and
// returning 'end' stops the generator (the SSE handler writes heartbeat and
// timeout frames there). `sleep` is injectable for a deterministic clock.
export async function* readEvents(
  eventPath,
  {
    since = -1,
    final = true,
    jobId = null,
    log = null,
    pollMs = 500,
    sleep = defaultSleep,
    onPoll = null,
  } = {},
) {
  if (!Number.isInteger(since) || since < -1) {
    throw new TypeError(`readEvents requires an integer since >= -1, got ${JSON.stringify(since)}`);
  }
  const warn = (reason, line) =>
    log?.warn?.({ event: 'events.line-skipped', path: eventPath, line, reason });

  if (final) {
    let text;
    try {
      text = await readFile(eventPath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    let number = 0;
    for (const line of lines) {
      number += 1;
      if (line.trim() === '') continue;
      const outcome = parseEventLine(line, { jobId });
      if (!outcome.event) {
        warn(outcome.reason, number);
        continue;
      }
      if (outcome.event.seq > since) yield outcome.event;
    }
    return;
  }

  // Follow mode: byte position + a UTF-8 decoder so a multi-byte character split
  // across two reads is not corrupted, and a line buffer so a partial line is
  // never parsed.
  const decoder = new StringDecoder('utf8');
  let position = 0;
  let pending = '';
  let terminalSeen = false;
  for (;;) {
    if (onPoll !== null) {
      const directive = await onPoll();
      if (directive === 'end') return;
    }

    let handle = null;
    try {
      handle = await open(eventPath, 'r');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (handle !== null) {
      try {
        const info = await handle.stat();
        if (info.size > position) {
          const length = info.size - position;
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await handle.read(buffer, 0, length, position);
          position += bytesRead;
          pending += decoder.write(buffer.subarray(0, bytesRead));
        }
      } finally {
        await handle.close();
      }
    }

    if (pending !== '') {
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        const outcome = parseEventLine(line, { jobId });
        if (!outcome.event) {
          warn(outcome.reason, line.length);
          continue;
        }
        if (outcome.event.seq > since) yield outcome.event;
        if (isTerminalEvent(outcome.event.type)) terminalSeen = true;
      }
    }

    if (terminalSeen) return;
    await sleep(pollMs);
  }
}
