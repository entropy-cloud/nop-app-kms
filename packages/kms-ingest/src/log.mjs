// src/log.mjs — machine-readable JSON logs on stderr, one object per line, with
// optional daily file append and redaction of configured secrets.
//
// Method signatures (one shape for every level): logger.<level>(fields) where
// `fields` is an object merged into the line (or a string, logged as `message`),
// and logger.event(name, fields) as the sugar for an event-named info line.

import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';

import { SERVICE_NAME, VERSION } from './version.mjs';

const LEVEL_WEIGHT = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40 });

const REDACT_KEY_RE = /token|authorization|secret|password/i;

// A token *id* names a credential, it is not one: the access log needs it to
// identify the principal. The value still goes through secret-value redaction.
const IDENTIFIER_KEYS = new Set(['tokenId']);

function redact(value, key, secrets) {
  if (key !== undefined && !IDENTIFIER_KEYS.has(key) && REDACT_KEY_RE.test(key)) {
    return '[redacted]';
  }
  if (typeof value === 'string') {
    let out = value;
    for (const secret of secrets) out = out.split(secret).join('[redacted]');
    return out;
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, undefined, secrets));
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out = {};
      for (const [childKey, child] of Object.entries(value)) {
        out[childKey] = redact(child, childKey, secrets);
      }
      return out;
    }
  }
  return value;
}

export function createLogger({
  level = 'info',
  dir = null,
  service = SERVICE_NAME,
  version = VERSION,
  now = Date.now,
  secrets = [],
  stderr = process.stderr,
  maxFileBytes = 64 * 1024 * 1024,
  retentionDays = 14,
} = {}) {
  const threshold = LEVEL_WEIGHT[level] ?? LEVEL_WEIGHT.info;
  // longest first: a secret that contains another secret is still fully redacted
  const secretValues = [...new Set((Array.isArray(secrets) ? secrets : [secrets]).filter(
    (secret) => typeof secret === 'string' && secret.length > 0,
  ))].sort((a, b) => b.length - a.length);

  // Day files are the rotation unit (one file per UTC day). A day that outgrows
  // `maxFileBytes` rolls to lossless part files (`<prefix>-<day>.part<N>`);
  // nothing is truncated. Day files (and their parts) older than
  // `retentionDays` are unlinked on startup and on every day roll, so the log
  // directory is bounded on both axes without external tooling.
  const prefix = `${service.toLowerCase()}.log-`;
  const DAY_FILE_RE = /^(.+)\.log-(\d{4}-\d{2}-\d{2})(?:\.part(\d+))?$/;
  let currentDay = '';
  let currentPart = 0;

  function pruneExpired(today) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    const cutoff = new Date(today);
    cutoff.setUTCDate(cutoff.getUTCDate() - retentionDays);
    const cutoffDay = cutoff.toISOString().slice(0, 10);
    for (const name of entries) {
      const match = DAY_FILE_RE.exec(name);
      if (!match || match[2] >= cutoffDay) continue;
      try {
        unlinkSync(path.join(dir, name));
      } catch {
        // best effort: a concurrent prune or a read-only fs must not break writes
      }
    }
  }

  function sinkPath(day) {
    const base = path.join(dir, `${prefix}${day}`);
    if (currentPart === 0) return base;
    return `${base}.part${currentPart}`;
  }

  function sinkFor(day) {
    if (day !== currentDay) {
      currentDay = day;
      currentPart = 0;
      pruneExpired(day);
    }
    let target = sinkPath(day);
    let size = 0;
    try {
      size = statSync(target).size;
    } catch {
      // first write of this (day, part): the file does not exist yet
    }
    if (size >= maxFileBytes) {
      currentPart += 1;
      target = sinkPath(day);
    }
    return target;
  }

  function write(levelName, fields) {
    if (LEVEL_WEIGHT[levelName] < threshold) return null;
    const input = typeof fields === 'string' ? { message: fields } : (fields ?? {});
    const { event = 'log', ...rest } = input;
    const line = {
      ts: new Date(Number(now())).toISOString(),
      level: levelName,
      service,
      version,
      event,
      ...redact(rest, undefined, secretValues),
    };
    const text = `${JSON.stringify(line)}\n`;
    stderr.write(text);
    if (dir) {
      try {
        mkdirSync(dir, { recursive: true });
        appendFileSync(sinkFor(line.ts.slice(0, 10)), text);
      } catch {
        // disk full / read-only fs: stderr still carries the line
      }
    }
    return line;
  }

  return {
    debug: (fields) => write('debug', fields),
    info: (fields) => write('info', fields),
    warn: (fields) => write('warn', fields),
    error: (fields) => write('error', fields),
    event: (name, fields = {}) => write('info', { event: name, ...fields }),
  };
}
