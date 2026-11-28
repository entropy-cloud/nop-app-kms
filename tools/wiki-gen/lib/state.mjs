// lib/state.mjs — wiki artifact I/O and deterministic compile-key derivation.
// The analyzed workdir remains the source of truth; these files are projections.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assertValidPlan, assertValidWikiState, ARTIFACT_VERSION } from './schema.mjs';
import { parseYaml, stringifyYaml } from './yaml.mjs';

export const PLAN_FILE = 'PLAN.yaml';
export const STATE_FILE = 'wiki-state.yaml';
export const PIPELINE_VERSION = 'wiki-gen-v1';

// Minimal, deterministic stand-in for the full design-time compile key: the
// gate only needs to compare the recorded key with the one derived from the
// captured source kernel under this pipeline version.
export function expectedCompileKey(sourceKernel) {
  return createHash('sha256').update(`${PIPELINE_VERSION}\n${sourceKernel}`).digest('hex');
}

export function createPageRecord({
  path: pagePath,
  inputs = [],
  fingerprints = {},
  pageVersion = 1,
  completedBy = 'unknown',
  completedRunId = 'unknown',
  trust = 'draft',
}) {
  return { path: pagePath, inputs, fingerprints, pageVersion, completedBy, completedRunId, trust };
}

export function emptyWikiState(sourceKernel, compileKey = expectedCompileKey(sourceKernel)) {
  return { version: ARTIFACT_VERSION, sourceKernel, compileKey, pages: [] };
}

export async function readPlan(dir) {
  const text = await readFile(path.join(dir, PLAN_FILE), 'utf8');
  return assertValidPlan(parseYaml(text));
}

export async function readWikiState(dir) {
  const text = await readFile(path.join(dir, STATE_FILE), 'utf8');
  return assertValidWikiState(parseYaml(text));
}

// Deterministic, byte-stable write via a temp file and atomic rename.
export async function writeWikiState(dir, state) {
  assertValidWikiState(state);
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, STATE_FILE);
  const temp = path.join(dir, `.${STATE_FILE}.tmp`);
  await writeFile(temp, `${stringifyYaml(state)}\n`, 'utf8');
  await rename(temp, target);
  return state;
}
