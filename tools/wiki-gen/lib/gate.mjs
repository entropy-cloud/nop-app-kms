// lib/gate.mjs — deterministic G4 gate. Combines the WI1 structural findings,
// WI2 evidence verification and density warnings into one stable finding set.
// Warnings never escalate. On error findings it writes an ordered rework queue
// and exits 2. No implicit retry, no model call, no network call.

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkWiki, DENSITY_CODE, FINDING_CODES, isBlockingFinding } from './check.mjs';
import { verifyClaims } from './claims.mjs';
import { readPlan } from './state.mjs';
import { stringifyYaml } from './yaml.mjs';

export const REWORK_FILE = path.join('workitems', 'wiki-rework.yaml');
export { DENSITY_CODE } from './check.mjs';
export const DENSITY_MIN_WORDS = 40;
export const GATE_FINDING_CODES = Object.freeze({ ...FINDING_CODES, density: DENSITY_CODE });

function compare(a, b) {
  for (const field of ['page', 'key', 'code', 'severity', 'message']) {
    if (a[field] < b[field]) return -1;
    if (a[field] > b[field]) return 1;
  }
  return 0;
}

function normalizeFinding(finding) {
  return {
    page: typeof finding.page === 'string' && finding.page ? finding.page : '(wiki)',
    key: typeof finding.key === 'string' ? finding.key : '',
    code: typeof finding.code === 'string' && finding.code ? finding.code : 'WG000',
    severity: finding.severity === 'error' ? 'error' : 'warning',
    message: typeof finding.message === 'string' ? finding.message : '',
  };
}

function wordCount(text) {
  return String(text).split(/\s+/).filter((token) => /\w/.test(token)).length;
}

function anchorCount(text) {
  return [...String(text).matchAll(/analyzed:\/\/|repo:\/\//g)].length;
}

/** Density warning: a substantial page with no resolvable evidence anchor. */
export async function densityFindings(wikiDir, { pagePrefix = '' } = {}) {
  let plan;
  try {
    plan = await readPlan(wikiDir);
  } catch {
    return [];
  }
  const findings = [];
  for (const page of plan.pages) {
    const file = path.join(wikiDir, pagePrefix, ...String(page.path).split('/'));
    let content;
    try {
      content = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    const words = wordCount(content);
    if (words >= DENSITY_MIN_WORDS && anchorCount(content) === 0) {
      findings.push({
        code: DENSITY_CODE,
        severity: 'warning',
        page: page.path,
        key: 'density',
        message: `page has ${words} words but no evidence anchor`,
      });
    }
  }
  return findings;
}

/** Atomic, page-then-key ordered rework queue; clean runs clear a stale queue. */
export async function writeReworkQueue(wikiDir, reworkQueue) {
  const file = path.join(wikiDir, REWORK_FILE);
  if (!reworkQueue.length) {
    await rm(file, { force: true });
    return file;
  }
  const ordered = reworkQueue.slice().sort(compare).map(({ page, key, code, severity }) => ({
    page, key, code, severity,
  }));
  await mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), '.wiki-rework.yaml.tmp');
  await writeFile(temp, `${stringifyYaml({ rework: ordered })}\n`, 'utf8');
  await rename(temp, file);
  return file;
}

async function emptyEvidenceResult(error) {
  if (error?.code !== 'ENOENT' || !/claims\.yaml/.test(String(error.message))) throw error;
  return { results: [], findings: [], reworkQueue: [], exitCode: 0 };
}

/**
 * Run the combined gate over a wiki directory. `pagePrefix` selects which page
 * set is inspected: '' for published pages (the `check` verb) or 'under_review'
 * for generated drafts. Evidence results are folded into the returned object;
 * no second status surface is written.
 */
export async function runGate({ wikiDir, corpusRoot, repoRoot, pagePrefix = '' } = {}) {
  if (!wikiDir) throw new Error('runGate: wikiDir is required');
  const structural = await checkWiki(wikiDir, { pagePrefix });
  let evidence;
  try {
    evidence = await verifyClaims({ wikiDir, corpusRoot, repoRoot });
  } catch (error) {
    evidence = await emptyEvidenceResult(error);
  }
  const density = await densityFindings(wikiDir, { pagePrefix });
  const findings = [...structural.findings, ...evidence.findings, ...density]
    .map(normalizeFinding)
    .sort(compare);
  // 阻塞面与退出码只由 isBlockingFinding 驱动（proved ∧ error 或登记的 judged 例外）。
  const blocking = findings.filter(isBlockingFinding);
  const reworkQueue = blocking.map(({ page, key, code, severity }) => ({ page, key, code, severity }));
  const exitCode = blocking.length ? 2 : 0;
  await writeReworkQueue(wikiDir, reworkQueue);
  return {
    findings,
    evidence: evidence.results,
    density,
    reworkQueue,
    exitCode,
    scope: pagePrefix || 'pages',
  };
}

export function formatGateReport(result) {
  const lines = [];
  for (const finding of result.findings) {
    lines.push(`[${finding.severity}] ${finding.code} ${finding.page} ${finding.key}: ${finding.message}`);
  }
  for (const claim of result.evidence ?? []) {
    lines.push(`[evidence] ${claim.claimKey} ${claim.page} ${claim.outcome}`);
  }
  lines.push(`rework-queue: ${JSON.stringify(result.reworkQueue)}`);
  return lines.join('\n');
}
