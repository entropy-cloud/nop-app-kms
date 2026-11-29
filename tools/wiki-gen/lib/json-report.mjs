// lib/json-report.mjs — stable structured output and the read-only status
// projection. The envelope always leads with `verb`, `ok`, `exitCode` so an
// agent can branch on codes without parsing prose; every verb keeps its exact
// text output when --json is absent (the CLI owns that choice).

import path from 'node:path';
import { TRUST_STATES } from './schema.mjs';
import { readWikiState } from './state.mjs';

/** `{verb, ok, exitCode, ...}` with fixed key order and no caller override. */
export function jsonEnvelope(verb, payload = {}) {
  const { verb: _verb, ok: _ok, exitCode: _exitCode, ...rest } = payload ?? {};
  const exitCode = Number.isInteger(payload?.exitCode) ? payload.exitCode : (payload?.ok === false ? 2 : 0);
  const ok = payload?.ok === undefined ? exitCode === 0 : Boolean(payload.ok);
  return { verb, ok, exitCode, ...rest };
}

/** Sorted, unique finding codes — the stable branch surface for agents. */
export function codesFor(findings) {
  return [...new Set(
    (Array.isArray(findings) ? findings : [])
      .map((finding) => finding?.code)
      .filter((code) => typeof code === 'string' && code),
  )].sort();
}

function uniqueSorted(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value))].sort();
}

/**
 * Project the single wiki-state.yaml surface: version, source kernel, compile
 * key, per-page trust/version/run, trust distribution, and the affected-page
 * count from per-page compile-key drift or stale/conflict trust.
 */
export async function buildStatus(wikiDir) {
  if (!wikiDir) throw new Error('buildStatus: wikiDir is required');
  const state = await readWikiState(path.resolve(wikiDir));
  const records = Array.isArray(state.pages) ? state.pages : [];
  const pages = records.map((record) => ({
    path: record.path,
    trust: record.trust,
    version: record.pageVersion,
    run: record.completedRunId,
    completedBy: record.completedBy,
  }));
  const trust = Object.fromEntries(TRUST_STATES.map((stateName) => [stateName, 0]));
  for (const page of pages) trust[page.trust] = (trust[page.trust] ?? 0) + 1;

  const affectedPages = records
    .filter((record, index) => (
      (typeof record.compileKey === 'string' && record.compileKey !== state.compileKey)
      || pages[index].trust === 'stale'
      || pages[index].trust === 'conflict'
    ))
    .map((record) => record.path)
    .sort();
  const lineage = Array.isArray(state.lineage) ? state.lineage : [];
  return {
    version: state.version,
    sourceKernel: state.sourceKernel,
    compileKey: state.compileKey,
    pages,
    trust,
    run: {
      completedRunIds: uniqueSorted(pages.map((page) => page.run)),
      publishRunIds: uniqueSorted(lineage.map((entry) => entry?.publishRunId)),
    },
    affectedCount: affectedPages.length,
    affectedPages,
  };
}

export function formatStatusReport(status) {
  const lines = [
    `status: version=${status.version} compileKey=${status.compileKey} sourceKernel=${status.sourceKernel} pages=${status.pages.length} affected=${status.affectedCount}`,
  ];
  for (const page of status.pages) {
    lines.push(`${page.path} trust=${page.trust} version=${page.version} run=${page.run}`);
  }
  return lines.join('\n');
}
