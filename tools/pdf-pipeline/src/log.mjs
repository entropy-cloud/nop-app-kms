// src/log.mjs — machine-readable JSON logs on stderr, one object per line, with
// optional daily file append and redaction of configured secrets.
//
// Method signatures (one shape for every level): logger.<level>(fields) where
// `fields` is an object merged into the line (or a string, logged as `message`),
// and logger.event(name, fields) as the sugar for an event-named info line.

import { appendFileSync, mkdirSync } from 'node:fs';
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
} = {}) {
  const threshold = LEVEL_WEIGHT[level] ?? LEVEL_WEIGHT.info;
  // longest first: a secret that contains another secret is still fully redacted
  const secretValues = [...new Set((Array.isArray(secrets) ? secrets : [secrets]).filter(
    (secret) => typeof secret === 'string' && secret.length > 0,
  ))].sort((a, b) => b.length - a.length);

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
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, `pdf-pipeline.log-${line.ts.slice(0, 10)}`), text);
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
