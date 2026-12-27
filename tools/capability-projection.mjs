#!/usr/bin/env node
// tools/capability-projection.mjs — M6-WI19 catalog summary / contract checker.
//
//   node tools/capability-projection.mjs --list
//   node tools/capability-projection.mjs --check --catalog <api-catalog.ts> [--out <path>]
//
// Exit codes: 2 usage / closed-key error / --out out of bounds; 1 check failure; 0 pass.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const DEFAULT_CATALOG = 'packages/kms-search/src/api-catalog.ts';
const MCP_SOURCE = path.join(REPO, 'packages/kms-search/src/mcp.ts');

export const CAPABILITY_ORDER = Object.freeze([
  'capability_denominator',
  'capability_coverage',
  'semantic_validate',
  'semantic_prove',
  'semantic_analyze_change',
  'field_certificate',
  'field_channel_negation',
  'runtime_differential',
  'quantity_obligations',
  'derived_family',
  'unified_change_plan',
  'draft_validate',
]);
export const CATALOG_CLOSED_KEYS = Object.freeze([
  'id',
  'rpc',
  'mcpTool',
  'cli',
  'scope',
  'responseSchema',
  'direction',
  'epistemic',
  'args',
]);
const DIRECTIONS = new Set(['in', 'out', 'both']);
const EPISTEMIC = new Set(['proved', 'measured', 'heuristic', 'judged']);
export const FIRST_17_TOOLS = Object.freeze([
  'search',
  'deepsearch',
  'domain',
  'chapter',
  'stats',
  'wiki_page',
  'wiki_claims',
  'wiki_status',
  'traceability_requirement',
  'traceability_gaps',
  'symbol_trace',
  'impact_analysis',
  'model_checks',
  'derived_knowledge',
  'graph_neighbors',
  'graph_path',
  'field_impact',
]);
export const FROZEN_FIXTURES = Object.freeze([
  { path: 'packages/kms-search/tests/fixtures/conformance-cases.yaml', sha: '201a0b01' },
  { path: 'packages/kms-search/tests/fixtures/canonical-parity.json', sha: 'b9982371' },
  { path: 'packages/kms-search/tests/fixtures/traceability-tool-schemas.json', sha: '7bdac50b' },
]);

export class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = { mode: null, catalog: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list' || a === '--check') {
      if (opts.mode) throw new UsageError('usage: choose exactly one of --list or --check');
      opts.mode = a.slice(2);
    } else if (a === '--catalog' || a === '--out') {
      const value = argv[++i];
      if (!value) throw new UsageError(`missing value for ${a}`);
      opts[a.slice(2)] = value;
    } else throw new UsageError(`unknown argument: ${a}`);
  }
  if (!opts.mode) throw new UsageError('usage: node tools/capability-projection.mjs --list | --check --catalog <api-catalog.ts> [--out <path>]');
  if (opts.mode === 'check' && !opts.catalog) {
    throw new UsageError('usage: --check requires --catalog <api-catalog.ts>');
  }
  if (opts.mode === 'list' && !opts.catalog) opts.catalog = DEFAULT_CATALOG;
  if (opts.mode === 'list' && (opts.catalog !== DEFAULT_CATALOG || opts.out)) {
    throw new UsageError('usage: --list takes no --catalog or --out');
  }
  if (opts.out) assertOutPath(opts.out);
  return opts;
}

export function assertOutPath(out) {
  const resolved = path.resolve(REPO, out);
  const segments = resolved.split(path.sep).filter(Boolean);
  if (segments.includes('analyzed')) {
    throw new UsageError(`--out refuses protected data plane analyzed/: ${out}`);
  }
  if (resolved !== REPO && !resolved.startsWith(REPO + path.sep)) {
    throw new UsageError(`--out must stay inside the repository: ${out}`);
  }
  return resolved;
}

export async function loadCatalog(catalogPath) {
  const abs = path.resolve(REPO, catalogPath);
  if (!abs.startsWith(REPO + path.sep)) throw new UsageError(`--catalog escapes repository: ${catalogPath}`);
  const mod = await import(pathToFileURL(abs).href);
  if (!mod.CAPABILITY_CATALOG_MCP_V1) throw new UsageError(`catalog not exported from ${catalogPath}`);
  return mod.CAPABILITY_CATALOG_MCP_V1;
}

export function validateCatalog(catalog) {
  const problems = [];
  if (!Array.isArray(catalog)) return ['catalog is not an array'];
  if (catalog.length !== CAPABILITY_ORDER.length) {
    problems.push(`expected ${CAPABILITY_ORDER.length} rows, got ${catalog.length}`);
  }
  if (!Object.isFrozen(catalog)) problems.push('catalog must be frozen');
  for (let i = 0; i < catalog.length; i++) {
    const row = catalog[i];
    const label = `row ${i}`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      problems.push(`${label} is not an object`);
      continue;
    }
    const keys = Object.keys(row);
    if (JSON.stringify(keys) !== JSON.stringify(CATALOG_CLOSED_KEYS)) {
      problems.push(`${label} closed keys mismatch: ${keys.join(',')}`);
    }
    if (!Object.isFrozen(row)) problems.push(`${label} must be frozen`);
    const expectedId = CAPABILITY_ORDER[i];
    if (row.id !== expectedId) problems.push(`${label} id expected ${expectedId}, got ${row.id}`);
    if (row.mcpTool !== row.id) problems.push(`${label} mcpTool must equal id`);
    const pascal = String(row.id ?? '')
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join('');
    if (row.rpc !== `NopKmsAnalysisApi__${pascal}`) {
      problems.push(`${label} rpc expected NopKmsAnalysisApi__${pascal}, got ${row.rpc}`);
    }
    if (row.scope !== 'search') problems.push(`${label} scope must be search`);
    if (typeof row.cli !== 'string' || !/^node tools\/[a-z0-9/._-]+\.mjs/.test(row.cli)) {
      problems.push(`${label} cli is not a registered tools/*.mjs command`);
    }
    if (typeof row.responseSchema !== 'string' || !row.responseSchema.endsWith('-v1')) {
      problems.push(`${label} responseSchema invalid: ${row.responseSchema}`);
    }
    if (!DIRECTIONS.has(row.direction)) problems.push(`${label} direction invalid: ${row.direction}`);
    if (!EPISTEMIC.has(row.epistemic)) problems.push(`${label} epistemic invalid: ${row.epistemic}`);
    if (
      !Array.isArray(row.args) ||
      !Object.isFrozen(row.args) ||
      row.args.length === 0 ||
      !row.args.every((a) => typeof a === 'string' && /^[a-z][a-z0-9_-]*$/.test(a) && a !== 'out') ||
      new Set(row.args).size !== row.args.length
    ) {
      problems.push(`${label} args invalid or not closed`);
    }
  }
  return problems;
}

export async function validateMcpPositions(catalog) {
  const { createMcpHandler } = await import(pathToFileURL(MCP_SOURCE).href);
  const handle = createMcpHandler({ getState: () => ({}) });
  const list = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const names = list.result.tools.map((t) => t.name);
  const problems = [];
  if (names.length !== FIRST_17_TOOLS.length + CAPABILITY_ORDER.length) {
    problems.push(`MCP expected ${FIRST_17_TOOLS.length + CAPABILITY_ORDER.length} tools, got ${names.length}`);
  }
  if (JSON.stringify(names.slice(0, FIRST_17_TOOLS.length)) !== JSON.stringify(FIRST_17_TOOLS)) {
    problems.push('first 17 MCP tool positions changed');
  }
  const appended = names.slice(FIRST_17_TOOLS.length);
  const expected = catalog.map((row) => row.mcpTool);
  if (JSON.stringify(appended) !== JSON.stringify(expected)) {
    problems.push(`appended MCP tools mismatch: ${appended.join(',')}`);
  }
  return { problems, count: names.length, first17: names.slice(0, 17), appended };
}

export function validateFrozenFixtures() {
  const problems = [];
  const facts = [];
  for (const { path: rel, sha } of FROZEN_FIXTURES) {
    const bytes = readFileSync(path.join(REPO, rel));
    const digest = createHash('sha256').update(bytes).digest('hex');
    const head = spawnSync('git', ['show', `HEAD:${rel}`], { cwd: REPO, maxBuffer: 32 * 1024 * 1024 });
    if (head.status !== 0) {
      problems.push(`${rel}: git show HEAD failed`);
      continue;
    }
    if (!bytes.equals(head.stdout)) problems.push(`${rel}: bytes differ from HEAD`);
    if (!digest.startsWith(sha)) problems.push(`${rel}: sha256 prefix expected ${sha}, got ${digest.slice(0, 8)}`);
    facts.push({ path: rel, sha256: digest, prefix: digest.slice(0, 8), headIdentical: bytes.equals(head.stdout) });
  }
  const diff = spawnSync('git', ['diff', '--exit-code', 'HEAD', '--', ...FROZEN_FIXTURES.map((f) => f.path)], {
    cwd: REPO,
    encoding: 'utf8',
  });
  if (diff.status !== 0) problems.push(`frozen fixtures git diff exit=${diff.status}`);
  return { problems, fixtures: facts };
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return 2;
  }
  let catalog;
  try {
    catalog = await loadCatalog(opts.catalog);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return 2;
  }
  const catalogProblems = validateCatalog(catalog);
  if (opts.mode === 'list') {
    if (catalogProblems.length) {
      process.stderr.write(`catalog invalid: ${catalogProblems.join('; ')}\n`);
      return 2;
    }
    for (const row of catalog) {
      process.stdout.write(
        `${row.id} ${row.rpc} ${row.responseSchema} direction=${row.direction} epistemic=${row.epistemic} ${row.cli}\n`,
      );
    }
    return 0;
  }
  const problems = [...catalogProblems];
  let mcp = { problems: [], count: 0, first17: [], appended: [] };
  let frozen = { problems: [], fixtures: [] };
  try {
    mcp = await validateMcpPositions(catalog);
  } catch (e) {
    problems.push(`MCP position check failed: ${e.message}`);
  }
  try {
    frozen = validateFrozenFixtures();
  } catch (e) {
    problems.push(`frozen fixture check failed: ${e.message}`);
  }
  problems.push(...mcp.problems, ...frozen.problems);
  const result = {
    ok: problems.length === 0,
    catalog: opts.catalog,
    rows: catalog.length,
    mcpTools: mcp.count,
    first17Unchanged: mcp.problems.length === 0,
    fixtures: frozen.fixtures,
    problems,
  };
  if (opts.out) {
    const resolved = assertOutPath(opts.out);
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(resolved, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }
  if (problems.length) {
    process.stderr.write(`capability-projection check FAILED: ${problems.join('; ')}\n`);
    return 1;
  }
  process.stdout.write(
    `capability-projection OK rows=${catalog.length} mcpTools=${mcp.count} fixtures=3 sha256=201a0b01,b9982371,7bdac50b\n`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
