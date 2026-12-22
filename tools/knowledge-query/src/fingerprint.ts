// src/fingerprint.ts — compile fingerprint + chapter hash diff (design §4, WI3/WI4).
//
// The disposable index records a fingerprint over the inputs that decide whether a
// subdomain's chunks need rebuilding. Embedding model/dimension pins stay in their own
// index_meta keys; this module tracks every OTHER input: corpus chapter hashes + state
// content versions, pipeline id, split config, ingest prompts, and query config.
//
// All hashes are sha256 over stable JSON / sorted text, so the same inputs always produce
// the same fingerprint across processes. Chapter sidecars are read only; no artifact is
// written by the diff path (the analyzed/ workdir remains the source of truth).

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { walkDocs, PIPELINE_ID } from './walk.ts';
import { isPlainObject } from './config.ts';
import type { Store } from './store.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load(text: string): unknown };

/** Fixed key order: the fingerprint must not depend on insertion order of the caller. */
export const INPUT_NAMES = [
  'sourceHash',
  'pipelineVersion',
  'splitConfigHash',
  'promptHashes',
  'configSubsetHash',
] as const;

export type InputName = (typeof INPUT_NAMES)[number];

export interface CompileInputs {
  sourceHash: string;
  pipelineVersion: string;
  splitConfigHash: string;
  promptHashes: string;
  configSubsetHash: string;
}

export interface ChapterChange {
  doc: string;
  chapter: string;
  old: string;
  new: string;
}

export interface ChapterAddition {
  doc: string;
  chapter: string;
  new: string;
}

export interface ChapterRemoval {
  doc: string;
  chapter: string;
  old: string;
}

export interface ChapterDiff {
  changed: ChapterChange[];
  added: ChapterAddition[];
  removed: ChapterRemoval[];
}

export type CompileVerdict = 'unchanged' | 'changed' | 'drift' | 'incomplete';

export interface CompileStatus {
  buildId: string | null;
  fingerprint: string;
  verdict: CompileVerdict;
  inputs: { stored: CompileInputs | null; current: CompileInputs };
  drift: string[];
}

// ---- stable hashing primitives ----

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** JSON with recursively sorted object keys (arrays keep their order). */
export function stableJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v).sort()) out[key] = norm((v as Record<string, unknown>)[key]);
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

/** The fingerprint itself: fixed key order, never the caller's object order. */
export function compileFingerprint(inputs: CompileInputs): string {
  return sha256(
    JSON.stringify({
      sourceHash: inputs.sourceHash,
      pipelineVersion: inputs.pipelineVersion,
      splitConfigHash: inputs.splitConfigHash,
      promptHashes: inputs.promptHashes,
      configSubsetHash: inputs.configSubsetHash,
    }),
  );
}

// ---- corpus reading (shared by sourceHash and chapterHashMap) ----

function docTarget(corpusRoot: string, dir: string, state: Record<string, any>): string {
  const fromState = String(state.target || '').trim();
  if (fromState) return fromState.split(path.sep).join('/');
  return path.relative(corpusRoot, dir).split(path.sep).join('/');
}

function stateVersion(state: Record<string, any>): string {
  const raw = state.content_version ?? state['content-version'] ?? state.version ?? '';
  return raw == null ? '' : String(raw);
}

/** Read a chapter sidecar's sha256. The ingest stage writes it under `source.sha256`;
 *  older sidecars sometimes put it at the top level, so accept both. */
function sidecarHash(file: string): string {
  try {
    const parsed = yaml.load(readFileSync(file, 'utf8')) as Record<string, any> | null;
    const raw = parsed?.source?.sha256 ?? parsed?.sha256 ?? '';
    return raw == null ? '' : String(raw).trim();
  } catch {
    return '';
  }
}

interface CorpusSources {
  /** `<target>/<chapterFile>` -> sidecar sha256 */
  chapterHashes: Record<string, string>;
  /** sorted `<target>|<content version>` entries */
  stateVersions: string[];
}

async function collectCorpus(corpusRoot: string): Promise<CorpusSources> {
  const chapterHashes: Record<string, string> = {};
  const stateVersions: string[] = [];
  for await (const { dir, state } of walkDocs(corpusRoot)) {
    const target = docTarget(corpusRoot, dir, state);
    stateVersions.push(`${target}|${stateVersion(state)}`);
    const chaptersDir = path.join(dir, 'split', 'chapters');
    let files: string[] = [];
    try {
      files = readdirSync(chaptersDir)
        .filter((f) => f.endsWith('.yaml'))
        .sort();
    } catch {
      // a doc without sidecars still contributes its state version
    }
    for (const sidecar of files) {
      const chapter = sidecar.replace(/\.yaml$/, '.md');
      const hash = sidecarHash(path.join(chaptersDir, sidecar));
      if (hash) chapterHashes[`${target}/${chapter}`] = hash;
    }
  }
  return { chapterHashes, stateVersions: stateVersions.sort() };
}

/** `{ "<target>/<chapterFile>": "<sha256>" }` from live sidecars. */
export async function chapterHashMap(corpusRoot: string): Promise<Record<string, string>> {
  return (await collectCorpus(corpusRoot)).chapterHashes;
}

/** Stable aggregate over document targets, chapter sidecars and state versions. */
export async function computeSourceHash(corpusRoot: string): Promise<string> {
  const { chapterHashes, stateVersions } = await collectCorpus(corpusRoot);
  const entries = [
    ...Object.entries(chapterHashes).map(([key, hash]) => `${key}|${hash}`),
    ...stateVersions.map((entry) => `state|${entry}`),
  ].sort();
  return sha256(entries.join('\n'));
}

// ---- the other four inputs ----

export function computePipelineVersion(): string {
  return PIPELINE_ID;
}

export function computeSplitConfigHash(config: any): string {
  return sha256(
    stableJson({
      'max-chunk-chars': config?.index?.['max-chunk-chars'] ?? null,
      'chunk-overlap': config?.index?.['chunk-overlap'] ?? null,
      'fts-tokenizer': config?.index?.['fts-tokenizer'] ?? null,
    }),
  );
}

/** sha256 over sorted ingest prompt files; '' when the prompt directory is absent. */
export function computePromptHashes(packageRoot: string): string {
  const dir = path.join(packageRoot, '..', 'ingest-pipeline', 'prompts');
  if (!existsSync(dir)) return '';
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .sort();
  } catch {
    return '';
  }
  if (!files.length) return '';
  const h = createHash('sha256');
  for (const file of files) {
    h.update(file, 'utf8');
    h.update('\0', 'utf8');
    h.update(readFileSync(path.join(dir, file), 'utf8'), 'utf8');
    h.update('\0', 'utf8');
  }
  return h.digest('hex');
}

/** Query-relevant config subset. Embedding model/dimension pins are intentionally absent:
 *  they have their own drift handling in index_meta. */
export function computeConfigSubsetHash(config: any): string {
  return sha256(
    stableJson({
      corpus: config?.corpus ?? 'analyzed',
      libraries: config?.libraries ?? null,
      search: {
        'rrf-k': config?.search?.['rrf-k'] ?? null,
        weights: config?.search?.weights ?? null,
        'candidate-factor': config?.search?.['candidate-factor'] ?? null,
        rerank: config?.search?.rerank ?? null,
        'mmr-lambda': config?.search?.['mmr-lambda'] ?? null,
        queryUnderstanding: config?.search?.queryUnderstanding ?? null,
        deep: config?.search?.deep ?? null,
      },
      domain: {
        structure: config?.domain?.structure ?? null,
        glossary: config?.domain?.glossary ?? null,
        bilingual: config?.domain?.bilingual ?? null,
        conceptMap: config?.domain?.conceptMap ?? null,
        tables: config?.domain?.tables ?? null,
      },
    }),
  );
}

export async function computeCompileInputs(
  config: any,
  corpusRoot: string,
  packageRoot: string,
): Promise<CompileInputs> {
  return {
    sourceHash: await computeSourceHash(corpusRoot),
    pipelineVersion: computePipelineVersion(),
    splitConfigHash: computeSplitConfigHash(config),
    promptHashes: computePromptHashes(packageRoot),
    configSubsetHash: computeConfigSubsetHash(config),
  };
}

// ---- recording / comparison ----

/** Write the four index_meta keys on every index build (incremental and atomic rebuild). */
export async function recordCompileFingerprint(
  store: Store,
  config: any,
  corpusRoot: string,
  packageRoot: string,
): Promise<{
  fingerprint: string;
  buildId: string;
  inputs: CompileInputs;
  chapterHashes: Record<string, string>;
}> {
  const inputs = await computeCompileInputs(config, corpusRoot, packageRoot);
  const chapterHashes = await chapterHashMap(corpusRoot);
  const fingerprint = compileFingerprint(inputs);
  const buildId = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  store.setMeta('compile_fingerprint', fingerprint);
  store.setMeta('compile_inputs', stableJson(inputs));
  store.setMeta('compile_build_id', buildId);
  store.setMeta('chapter_hashes', stableJson(chapterHashes));
  return { fingerprint, buildId, inputs, chapterHashes };
}

function readStoredInputs(raw: string | null): CompileInputs | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    if (!INPUT_NAMES.every((name) => typeof parsed[name] === 'string')) return null;
    return Object.fromEntries(
      INPUT_NAMES.map((name) => [name, String(parsed[name])]),
    ) as unknown as CompileInputs;
  } catch {
    return null;
  }
}

function splitKey(key: string): { doc: string; chapter: string } {
  const at = key.lastIndexOf('/');
  return at < 0 ? { doc: '', chapter: key } : { doc: key.slice(0, at), chapter: key.slice(at + 1) };
}

/** Compare recorded chapter hashes with live sidecars. Read-only; writes no artifact. */
export async function chapterHashDiff(store: Store, corpusRoot: string): Promise<ChapterDiff> {
  let stored: Record<string, string> = {};
  try {
    const raw = store.getMeta('chapter_hashes');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        stored = parsed as Record<string, string>;
    }
  } catch {
    stored = {};
  }
  const live = await chapterHashMap(corpusRoot);
  const changed: ChapterChange[] = [];
  const added: ChapterAddition[] = [];
  const removed: ChapterRemoval[] = [];
  for (const key of [...new Set([...Object.keys(stored), ...Object.keys(live)])].sort()) {
    const { doc, chapter } = splitKey(key);
    const old: string | undefined = Object.hasOwn(stored, key) ? stored[key] : undefined;
    const next: string | undefined = Object.hasOwn(live, key) ? live[key] : undefined;
    if (old === undefined) {
      if (next !== undefined) added.push({ doc, chapter, new: next });
      continue;
    }
    if (next === undefined) {
      removed.push({ doc, chapter, old });
      continue;
    }
    if (old !== next) changed.push({ doc, chapter, old, new: next });
  }
  const byKey = (a: { doc: string; chapter: string }, b: { doc: string; chapter: string }) =>
    `${a.doc}/${a.chapter}`.localeCompare(`${b.doc}/${b.chapter}`);
  changed.sort(byKey);
  added.sort(byKey);
  removed.sort(byKey);
  return { changed, added, removed };
}

/**
 * Compare stored metadata with the current inputs.
 * - no drift                 -> unchanged
 * - exactly one named input  -> changed
 * - two or more (or a fingerprint/inputs inconsistency) -> drift
 * - missing metadata         -> incomplete (not an exception)
 */
export function compileStatus(
  store: Store,
  currentInputs: CompileInputs,
  _corpusRoot?: string,
): CompileStatus {
  const fingerprint = compileFingerprint(currentInputs);
  const storedFingerprint = store.getMeta('compile_fingerprint');
  const buildId = store.getMeta('compile_build_id');
  const stored = readStoredInputs(store.getMeta('compile_inputs'));
  if (!storedFingerprint || !buildId || !stored) {
    return {
      buildId: buildId ?? null,
      fingerprint,
      verdict: 'incomplete',
      inputs: { stored, current: currentInputs },
      drift: [],
    };
  }
  const drift: string[] = INPUT_NAMES.filter((name) => stored[name] !== currentInputs[name]);
  let verdict: CompileVerdict;
  if (!drift.length && storedFingerprint === fingerprint) verdict = 'unchanged';
  else if (drift.length === 1) verdict = 'changed';
  else if (drift.length > 1) verdict = 'drift';
  else {
    // inputs agree but the recorded fingerprint does not: the meta row is inconsistent
    verdict = 'drift';
    drift.push('fingerprint');
  }
  return {
    buildId,
    fingerprint,
    verdict,
    inputs: { stored, current: currentInputs },
    drift: [...drift],
  };
}
