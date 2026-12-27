// src/capability-projection.ts — M6-WI19 controlled single-seam execution of the
// `capability-catalog-mcp-v1` projection table (api-catalog.ts).
//
// One operation table projects onto canonical `/r/NopKmsAnalysisApi__*`, MCP
// read-only tools and the React `capabilities` view. The CLI backends are the
// actual deterministic computation: this module only validates closed argument
// keys, spawns them with a bounded spawnSync (30s), reads a private temporary
// report under `_tmp/`, deletes it, and returns the fixed three-key envelope
// `{schema, runId, data}` without rewriting the underlying report categories or
// closed report keys. No analyzed/ writes, no network, no LLM.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAPABILITY_CATALOG_MCP_V1,
  type CapabilityProjectionRow,
} from './api-catalog.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TIMEOUT_MS = 30_000;
export const CAPABILITY_RPC_ERRORS = Object.freeze({
  invalidParameter: 'nop.err.kq.search.invalid-parameter',
  internal: 'nop.err.kq.internal',
});

/** Own error class: avoids a circular import with http.ts (which owns RpcError).
 *  http.ts / mcp.ts translate `.code` onto the registered RpcError taxonomy. */
export class CapabilityProjectionError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const CAPABILITY_CATALOG_KEYS = Object.freeze([
  'id',
  'rpc',
  'mcpTool',
  'cli',
  'scope',
  'responseSchema',
  'direction',
  'epistemic',
  'args',
] as const);

export const CAPABILITY_DIRECTIONS = Object.freeze(['in', 'out', 'both'] as const);
export const CAPABILITY_EPISTEMIC = Object.freeze(['proved', 'measured', 'heuristic', 'judged'] as const);
export const CAPABILITY_RESPONSE_KEYS = Object.freeze(['schema', 'runId', 'data'] as const);
export const CAPABILITY_TIMEOUT_MS = TIMEOUT_MS;
export { CAPABILITY_CATALOG_MCP_V1 };
export type { CapabilityProjectionRow };

const BY_ID = new Map(CAPABILITY_CATALOG_MCP_V1.map((row) => [row.id, row]));
const BY_RPC = new Map(CAPABILITY_CATALOG_MCP_V1.map((row) => [row.rpc, row]));
const BY_TOOL = new Map(CAPABILITY_CATALOG_MCP_V1.map((row) => [row.mcpTool, row]));

/** Some catalog args are boolean flags; all others carry one string value. */
const BOOLEAN_ARGS = new Set(['json', 'offline']);

export function capabilityRowBy(selector: string): CapabilityProjectionRow | null {
  return BY_ID.get(selector) ?? BY_RPC.get(selector) ?? BY_TOOL.get(selector) ?? null;
}

/** Build the argv tail from the closed registered `args` keys only.
 *  `--out` / `out` are owned by the seam and never admitted from a caller. */
export function capabilityArgsToCliArgs(
  row: CapabilityProjectionRow,
  input: Record<string, unknown> = {},
): string[] {
  const allowed = new Set(row.args);
  const out: string[] = [];
  for (const [key, raw] of Object.entries(input)) {
    if (key === 'out' || key === '--out' || !allowed.has(key)) {
      throw new CapabilityProjectionError(
        CAPABILITY_RPC_ERRORS.invalidParameter,
        `unregistered capability argument '${key}' for ${row.id}`,
      );
    }
    if (raw === undefined || raw === null || raw === '') continue;
    const flag = `--${key}`;
    if (BOOLEAN_ARGS.has(key)) {
      if (raw === true || raw === 'true' || raw === 1 || raw === '1') out.push(flag);
      else if (raw === false || raw === 'false' || raw === 0 || raw === '0') continue;
      else {
        throw new CapabilityProjectionError(
          CAPABILITY_RPC_ERRORS.invalidParameter,
          `boolean argument '${key}' expected for ${row.id}`,
        );
      }
      continue;
    }
    const value = typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean'
      ? String(raw)
      : '';
    if (!value) {
      throw new CapabilityProjectionError(
        CAPABILITY_RPC_ERRORS.invalidParameter,
        `argument '${key}' must be a scalar for ${row.id}`,
      );
    }
    if (value.startsWith('-')) {
      throw new CapabilityProjectionError(
        CAPABILITY_RPC_ERRORS.invalidParameter,
        `argument '${key}' must not start with '-'`,
      );
    }
    // Path-like arguments stay inside the repository root; analyzed/ is readable
    // (the CLI backends consume it read-only) but never written by this seam.
    if (
      [
        'root',
        'erp',
        'input',
        'trace',
        'denominator',
        'model',
        'shadows',
        'layouts',
        'change',
        'graph',
        'derived',
      ].includes(key)
    ) {
      const resolved = path.resolve(REPO_ROOT, value);
      if (resolved !== REPO_ROOT && !resolved.startsWith(REPO_ROOT + path.sep)) {
        throw new CapabilityProjectionError(
          CAPABILITY_RPC_ERRORS.invalidParameter,
          `argument '${key}' escapes the repository root`,
        );
      }
    }
    out.push(flag, value);
  }
  return out;
}

export interface CapabilityProjectionEnvelope {
  schema: string;
  runId: string;
  data: Record<string, unknown>;
}

/** Execute one catalog row through its real CLI backend.
 *  Returns the fixed `{schema, runId, data}` three-key envelope on success;
 *  every failure is an existing RpcError code (never an empty-success fake). */
export function runCapabilityProjection(
  selector: string,
  args: Record<string, unknown> = {},
): CapabilityProjectionEnvelope {
  const row = capabilityRowBy(selector);
  if (!row) {
    throw new CapabilityProjectionError(
      CAPABILITY_RPC_ERRORS.invalidParameter,
      `unknown capability: ${selector}`,
    );
  }
  const extra = capabilityArgsToCliArgs(row, args);
  const cliParts = row.cli.split(' ');
  const script = cliParts[1];
  if (cliParts[0] !== 'node' || !script || !script.startsWith('tools/')) {
    throw new CapabilityProjectionError(
      CAPABILITY_RPC_ERRORS.internal,
      `invalid catalog cli for ${row.id}`,
    );
  }
  const scriptPath = path.resolve(REPO_ROOT, script);
  if (!scriptPath.startsWith(REPO_ROOT + path.sep)) {
    throw new CapabilityProjectionError(
      CAPABILITY_RPC_ERRORS.internal,
      `cli escapes repository root for ${row.id}`,
    );
  }
  const tempDir = path.join(
    REPO_ROOT,
    '_tmp',
    'wi19',
    `cap-${process.pid}-${randomBytes(6).toString('hex')}`,
  );
  const reportPath = path.join(tempDir, 'report.json');
  try {
    mkdirSync(tempDir, { recursive: true });
    const command = [scriptPath, ...cliParts.slice(2), ...extra, '--out', reportPath];
    const result = spawnSync(process.execPath, command, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
      env: process.env,
    });
    if (result.error) {
      const code = (result.error as NodeJS.ErrnoException).code;
      const rpcCode =
        code === 'ETIMEDOUT' ? CAPABILITY_RPC_ERRORS.internal : CAPABILITY_RPC_ERRORS.invalidParameter;
      throw new CapabilityProjectionError(
        rpcCode,
        `capability ${row.id} failed (${code || 'spawn'}): ${result.error.message}`,
      );
    }
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout || '').trim().slice(0, 800);
      throw new CapabilityProjectionError(
        CAPABILITY_RPC_ERRORS.invalidParameter,
        `capability ${row.id} exited ${result.status}: ${detail || 'no diagnostic output'}`,
      );
    }
    let report: any;
    try {
      report = JSON.parse(readFileSync(reportPath, 'utf8'));
    } catch (e) {
      throw new CapabilityProjectionError(
        CAPABILITY_RPC_ERRORS.internal,
        `capability ${row.id} report unreadable: ${(e as Error).message}`,
      );
    }
    if (
      !report ||
      typeof report !== 'object' ||
      Array.isArray(report) ||
      report.schema !== row.responseSchema ||
      typeof report.runId !== 'string' ||
      report.runId === ''
    ) {
      throw new CapabilityProjectionError(
        CAPABILITY_RPC_ERRORS.internal,
        `capability ${row.id} report schema mismatch (expected ${row.responseSchema})`,
      );
    }
    return { schema: report.schema, runId: report.runId, data: report };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/** MCP read-only tool definition derived from one closed catalog row. */
export function capabilityMcpToolDefinition(row: CapabilityProjectionRow) {
  const properties: Record<string, unknown> = {};
  for (const key of row.args) {
    properties[key] = {
      type: BOOLEAN_ARGS.has(key) ? 'boolean' : 'string',
      description: `registered closed ${key} argument for ${row.cli}`,
    };
  }
  const required = row.args.filter((key) =>
    [
      'input',
      'trace',
      'model',
      'shadows',
      'layouts',
      'change',
      'pattern',
      'entity',
    ].includes(key),
  );
  return {
    name: row.mcpTool,
    description:
      `READ-ONLY projection of ${row.rpc} over ${row.cli} ` +
      `(${row.responseSchema}; direction=${row.direction}; epistemic=${row.epistemic}). ` +
      'Returns the fixed {schema,runId,data} envelope without rewriting report categories.',
    inputSchema: {
      type: 'object',
      properties,
      ...(required.length ? { required } : {}),
    },
  };
}
