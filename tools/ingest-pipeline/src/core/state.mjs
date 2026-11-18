// src/core/state.mjs — state machine: stage enums, order legality, persistence.
//
// Semantics mirror tools/lib/analyzed-state.mjs (repo authority) but as an independent
// copy so the package can be extracted to its own repository without repo imports.

import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

export class StateError extends Error {}

export const STAGES = [
  'S0-structure-source',
  'S1-classify',
  'S2-convert',
  'S3-split',
  'S4-images',
  'S5-fidelity-review',
  'S6-acceptance',
  'S7-extract',
];

export const STATUSES = ['pending', 'running', 'done', 'failed', 'skipped'];

export function shortStage(name) {
  const i = STAGES.findIndex((s) => s === name || s.startsWith(`${name}-`));
  return i < 0 ? null : STAGES[i];
}

// Legality: a stage marked done/skipped must not have any earlier stage pending/running/failed.
export function checkOrder(stages) {
  const issues = [];
  for (let i = 1; i < STAGES.length; i++) {
    const prev = stages[STAGES[i - 1]]?.status;
    const cur = stages[STAGES[i]]?.status;
    if ((cur === 'done' || cur === 'skipped') && ['pending', 'running', 'failed'].includes(prev)) {
      issues.push(`${STAGES[i]}=${cur} but ${STAGES[i - 1]}=${prev}`);
    }
  }
  return issues;
}

export function initialState({ target, source }) {
  const stages = {};
  for (const s of STAGES) stages[s] = { status: 'pending' };
  return {
    target,
    pipeline: 'analyzed-pipeline-v1',
    source,
    created: new Date().toISOString(),
    stages,
  };
}

export function stateFile(outDir) {
  return path.join(outDir, 'state.yaml');
}

export async function readState(outDir) {
  const p = stateFile(outDir);
  if (!existsSync(p)) return null;
  const state = yaml.load(await readFile(p, 'utf8'));
  if (!state || !state.stages) throw new StateError(`${p}: missing stages section`);
  for (const s of STAGES) {
    if (!state.stages[s]) throw new StateError(`${p}: missing stage ${s}`);
    if (!STATUSES.includes(state.stages[s].status)) {
      throw new StateError(`${p}: stage ${s} bad status ${state.stages[s].status}`);
    }
  }
  return state;
}

export async function writeState(outDir, state) {
  await mkdir(outDir, { recursive: true });
  state.generated_at = new Date().toISOString();
  const issues = checkOrder(state.stages);
  if (issues.length) throw new StateError(`illegal stage order: ${issues.join('; ')}`);
  await writeFile(stateFile(outDir), yaml.dump(state, { lineWidth: -1, noRefs: true }), 'utf8');
  return state;
}

export function stageStatus(state, stage) {
  const st = state.stages[stage];
  if (!st) throw new StateError(`unknown stage ${stage}`);
  return st.status;
}

// Rerun semantics (design §9): rerunning an upstream stage resets every downstream
// stage to pending; previously progressed stages keep a reset-from note for audit.
export function resetDownstream(state, stage) {
  const idx = STAGES.indexOf(stage);
  if (idx < 0) throw new StateError(`unknown stage ${stage}`);
  for (let i = idx + 1; i < STAGES.length; i++) {
    const s = STAGES[i];
    const prev = state.stages[s];
    const note = prev.status === 'pending' ? undefined : `${stage}->${prev.status}`;
    state.stages[s] = note ? { status: 'pending', 'reset-from': note } : { status: 'pending' };
  }
  return state;
}

export function markRunning(state, stage) {
  resetDownstream(state, stage);
  state.stages[stage] = { ...state.stages[stage], status: 'running', at: new Date().toISOString() };
  delete state.stages[stage]['reset-from'];
  return state;
}

export function markDone(state, stage, extra = {}) {
  const next = { ...state.stages[stage], ...extra, status: 'done', at: new Date().toISOString() };
  delete next.error; // a stale failure note from a previous attempt must not survive 'done'
  state.stages[stage] = next;
  return state;
}

export function markFailed(state, stage, error) {
  state.stages[stage] = {
    ...state.stages[stage],
    status: 'failed',
    error: String(error).split('\n')[0],
    at: new Date().toISOString(),
  };
  return state;
}

export function markSkipped(state, stage, reason = '') {
  state.stages[stage] = { ...state.stages[stage], status: 'skipped', reason, at: new Date().toISOString() };
  return state;
}

// First stage that is not done/skipped, in stage order.
export function nextPendingStage(state) {
  for (const s of STAGES) {
    const st = state.stages[s];
    if (st.status !== 'done' && st.status !== 'skipped') return s;
  }
  return null;
}
