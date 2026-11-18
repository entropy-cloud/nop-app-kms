// src/log.ts — the single stderr sink with redaction (deepsearch design §10.2).
//
// Every stderr write in the service funnels through here so secrets (Authorization
// headers, Bearer tokens, api-key query parameters, configured secret VALUES) cannot
// leak through an unredacted backdoor: error stacks from the HTTP 500 handler, the store
// migration notices, CLI error printing and the MCP loop all print through these helpers.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, statSync } from 'node:fs';
import path from 'node:path';

const QUERY_SECRET_KEYS =
  /(^|[?&\s"'])(api[-_]?key|access[-_]?token|token|key|sig|signature)(=)[^&\s'"]+/gi;

const HEADER_PATTERNS: RegExp[] = [
  /(authorization["']?\s*[:=]\s*["']?)(bearer\s+)?[^\s'",}&]{6,}/gi,
  /(bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi,
  /(api[-_]?key["']?\s*[:=]\s*["']?)[^\s'",}&]{6,}/gi,
];

export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  out = out.replace(QUERY_SECRET_KEYS, '$1$2$3[REDACTED]');
  for (const re of HEADER_PATTERNS) out = out.replace(re, '$1[REDACTED]');
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      // split to survive a secret embedded in a longer token (e.g. inside a stack frame)
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

// Replacement for direct process.stderr.write calls. Never throws: a logging failure
// must not take down the request path it is trying to report about.
export function stderrLine(text: string, secrets: string[] = []): void {
  try {
    process.stderr.write(`${redact(text, secrets)}\n`);
  } catch {
    /* best effort */
  }
}

// The `log = (...m) => ...` factory used across the service; secrets come from config
// where a logger is built with config in hand (server.ts), plain elsewhere.
export function makeStderrLog(prefix: string, secrets: string[] = []): (...m: unknown[]) => void {
  return (...m: unknown[]) => {
    stderrLine(`${prefix}: ${m.map((x) => String(x)).join(' ')}`, secrets);
  };
}

// ---- rotating file sink (WI-O1) ----
//
// serve-mode deployments write server.log next to the index (deploy runbook §日志): one
// file per UTC day (server.log-YYYY-MM-DD), appended, redacted, flushed synchronously —
// the request path never awaits logging, and a rotation is just "next line, new file".
// stderr keeps mirroring every line: launchd/systemd capture it, and operators tailing
// the console lose nothing.
export interface RotatingLogOptions {
  dir: string;
  prefix?: string; // "server" -> server.log-YYYY-MM-DD
  secrets?: string[];
  maxFileBytes?: number; // hard cap per day-file; beyond it the file is truncated-rotated
}

export function makeRotatingLog(
  prefix: string,
  secrets: string[],
  options: RotatingLogOptions | null,
): (...m: unknown[]) => void {
  const stderr = makeStderrLog(prefix, secrets);
  if (!options) return stderr;
  const { dir, maxFileBytes = 64 * 1024 * 1024 } = options;
  let currentDay = '';
  let fd: number | null = null;
  let currentPath = '';
  const openFor = (day: string): number | null => {
    try {
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${options.prefix ?? 'server'}.log-${day}`);
      if (file !== currentPath) {
        if (fd !== null) closeSync(fd);
        currentPath = file;
        fd = openSync(file, 'a');
      }
      if (existsSync(file) && statSync(file).size > maxFileBytes) {
        // one-day files should never reach this; the cap keeps a runaway loop from
        // filling the disk between operator look-ins
        closeSync(fd as number);
        fd = openSync(file, 'w');
      }
      return fd;
    } catch {
      return null; // disk full, read-only fs: stderr still carries the line
    }
  };
  return (...m: unknown[]) => {
    const line = `${prefix}: ${m.map((x) => String(x)).join(' ')}`;
    stderrLine(line, secrets);
    try {
      const day = new Date().toISOString().slice(0, 10);
      if (day !== currentDay || fd === null) {
        if (fd !== null) closeSync(fd);
        currentDay = day;
        fd = openFor(day);
      }
      if (fd !== null) appendFileSync(fd, `${redact(line, secrets)}\n`);
    } catch {
      /* best effort: stderr already has it */
    }
  };
}
