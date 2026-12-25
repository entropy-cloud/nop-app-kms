// src/producers.ts — WI2 producer adapters: ingest lifecycle artifacts into the WI1
// knowledge-object store (contract: docs/design/nop-platform-knowledge-governance-design.md
// §2.2 producer-adapter table).
//
// Module contract (documented here per repo convention; architecture surface documented
// with the CLI in docs/architecture/knowledge-query.md):
//
// - `captureBatch(source, opts)` runs ONE capture pass over one source family
//   (`requirement | plans | test-results | decisions | all`) and returns an honest batch
//   envelope `{ capturedAt, source, minted, deduped, skipped[], objects[] }`. `minted`
//   counts objects created by this run; `deduped` counts identical objects that already
//   existed — the count comes EXPLICITLY from `KnowledgeObjectStore.put()` returning
//   `created=false`, never inferred (review note on the plan: dedup must be observable,
//   not assumed). `skipped` lists sources that could not be read, with reasons — a
//   skipped source is reported, never faked with empty-content objects.
//
// - Capture-batch Decision (plan Phase 1): ONE CLI invocation = ONE capture batch. All
//   objects from a single invocation share one `capturedAt` (ISO-8601). There is no
//   merge window, daemon or timer: re-capture idempotence over unchanged inputs is
//   provided by content-hash dedup alone. Because `capturedAt` is excluded from
//   `canonicalIdentity`, the shared timestamp never mints phantom versions; bodies of
//   derived objects (workitem/governance-state) deliberately embed checkbox STATE only —
//   no timestamps — so an unchanged roadmap re-derives the identical ids.
//
// - Every adapter fills `ObjectProvenance` truthfully: real source path (repo-relative
//   when inside the repo root, absolute otherwise — stable across runs so dedup holds),
//   `sha256Hex` of the artifact bytes, the shared batch `capturedAt`, and
//   `producer = 'wi2-adapter/<family>'`. All writes go through the existing
//   `knowledge-objects.ts` write path (`store.put`) — no direct SQL here.
//
// - All ingested objects land as `status: 'draft'` with truthful provenance; lifecycle
//   transitions and drift detection are WI3 and are intentionally absent here.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from './blobs.ts';
import { LogicalKeyError, validateLogicalKey } from './knowledge-objects.ts';
import {
  type ObjectProvenance,
  type ObjectType,
  type PutObjectResult,
} from './knowledge-objects.ts';
import type { KnowledgeStore } from './knowledge-store.ts';

/** Default repo root: three levels up from this module (tools/knowledge-query/src). */
export function defaultRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

export const CAPTURE_SOURCES = [
  'requirement',
  'plans',
  'test-results',
  'decisions',
  'all',
] as const;
export type CaptureSource = (typeof CAPTURE_SOURCES)[number];

export interface SkippedSource {
  source: CaptureSource;
  /** honest reason, e.g. `source-root-absent` — never silently dropped */
  reason: string;
  /** the root that was missing / unreadable, when applicable */
  path?: string;
}

export interface CapturedObjectRef {
  id: string;
  type: ObjectType;
  title: string;
  sourcePath: string;
  /** true when this run created the object; false = deduped (put returned created=false) */
  created: boolean;
}

export interface CaptureEnvelope {
  /** shared batch timestamp — one CLI invocation = one capture batch */
  capturedAt: string;
  source: CaptureSource;
  minted: number;
  deduped: number;
  skipped: SkippedSource[];
  objects: CapturedObjectRef[];
}

export interface CaptureBatchOptions {
  store: KnowledgeStore;
  /** repo root for the in-repo families (plans/roadmaps, test-results); defaults to this checkout */
  repoRoot?: string;
  /** override the external nop-entropy requirements root */
  requirementRoot?: string;
  /** override the decision/ADR root (default `<repoRoot>/docs/decisions`) */
  decisionsRoot?: string;
  /** override the test-results tree root (default `<repoRoot>/test-results`) */
  testResultsRoot?: string;
  /** fixed batch timestamp (tests); default now */
  capturedAt?: string;
}

const PRODUCER: Record<Exclude<CaptureSource, 'all'>, string> = {
  requirement: 'wi2-adapter/requirement',
  plans: 'wi2-adapter/plans',
  'test-results': 'wi2-adapter/test-results',
  decisions: 'wi2-adapter/decisions',
};

// ---- small filesystem / text helpers ------------------------------------------

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) visit(p);
      else out.push(p);
    }
  };
  visit(root);
  return out;
}

function isMarkdown(p: string): boolean {
  return p.endsWith('.md');
}

/** Repo-relative when inside `repoRoot` (stable across machines for the same checkout),
 *  absolute otherwise. Never a computed guess: rooted at the real file path. */
function stableSourcePath(file: string, repoRoot: string): string {
  const rel = path.relative(repoRoot, file);
  return rel.startsWith('..') ? file : rel.split(path.sep).join('/');
}

export interface Frontmatter {
  data: Record<string, string | undefined>;
  body: string;
}

/** WI7 enrichment anchor (Decision, plan Phase 2): a plan/workitem object anchors at
 *  its OWN repo source path (`vfs:<repo-relative path>`, heuristic, no fingerprint).
 *  Rejected alternatives (per the Decision): minting `nop-code:` anchors from heuristics
 *  (no authority — the WI6 `NopCodeResolver` seam stays the only resolution path) and
 *  leaving producers anchor-free entirely (the chain's anchor leg would be untestable
 *  against real minted objects). `vfs:` refs point at repo paths without existence
 *  validation; a dead path is a gap finding downstream, not a crash. Requirement
 *  objects stay anchor-free (their external sources provide no refs — fabricating refs
 *  would violate the honest envelope). */
function resourcePathAnchor(ref: string): {
  kind: 'resource-path';
  ref: string;
  confidence: 'heuristic';
} {
  return { kind: 'resource-path', ref: `vfs:${ref}`, confidence: 'heuristic' };
}

/** Minimal frontmatter reader shared by the requirement/plan/decision adapters.
 *  Returns null when the document has no frontmatter; a file that OPENS a `---` fence
 *  but never closes it (or contains a non `key: value` line inside the fence) is a
 *  malformed artifact: a rejected capture, never a silent fallback. */
export function parseFrontmatter(text: string, sourcePath: string): Frontmatter | null {
  if (!text.startsWith('---')) return null;
  const end = text.indexOf('\n---', 3);
  if (end === -1)
    throw new Error(`malformed frontmatter in ${sourcePath}: unterminated '---' fence`);
  const block = text.slice(3, end).replace(/^\r?\n/, '');
  const data: Record<string, string> = {};
  for (const line of block.split('\n')) {
    if (line.trim() === '') continue;
    const idx = line.indexOf(':');
    if (idx <= 0)
      throw new Error(
        `malformed frontmatter in ${sourcePath}: expected 'key: value', got '${line}'`,
      );
    data[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  const rest = text.slice(end + 4).replace(/^\r?\n+/, '');
  return { data, body: rest };
}

/** title resolution: frontmatter `title` → first `# ` heading → file basename. */
export function resolveTitle(text: string, frontmatter: Frontmatter | null, file: string): string {
  const fmTitle = frontmatter?.data.title?.trim();
  if (fmTitle) return fmTitle;
  const heading = text.split('\n').find((l) => /^#\s+\S/.test(l));
  if (heading) return heading.replace(/^#\s+/, '').trim();
  return path.basename(file).replace(/\.[^.]+$/, '');
}

interface PutTally {
  refs: CapturedObjectRef[];
}

function putArtifact(
  store: KnowledgeStore,
  tally: PutTally,
  input: {
    type: ObjectType;
    title: string;
    body: string;
    file: string;
    repoRoot: string;
    contentHash: string;
    capturedAt: string;
    producer: string;
    /** WI7 enrichment: `vfs:` resource-path anchors for plan/workitem objects
     *  (their own repo source path); undefined for anchor-free families. */
    anchors?: { kind: 'resource-path'; ref: string; confidence: 'heuristic' }[];
    /** T1 (requirements-traceability design §2.2): sidecar-declared logical key;
     *  undefined for key-less documents (stored null). */
    logicalKey?: string;
  },
): PutObjectResult {
  const result = store.put({
    type: input.type,
    title: input.title,
    status: 'draft',
    provenance: {
      sourcePath: stableSourcePath(input.file, input.repoRoot),
      contentHash: input.contentHash,
      capturedAt: input.capturedAt,
      producer: input.producer,
    } satisfies ObjectProvenance,
    body: input.body,
    anchors: input.anchors,
    ...(input.logicalKey !== undefined ? { logicalKey: input.logicalKey } : {}),
  });
  // WI7 producer enrichment (Decision, plan Phase 2): `canonicalIdentity` does NOT
  // include anchors (WI1 header item 1), so re-capture of an already-stored object
  // derives the SAME ko id and `put()` returns the existing row WITHOUT its new
  // anchors — enrichment therefore lands through the explicit strictly-additive
  // `addAnchor` write path (WI7's declared knowledge-objects.ts accessor) whenever the
  // stored row lacks it. First-capture objects get the anchor from `put()` itself;
  // pre-enrichment rows gain it here. Dedup identity is untouched: same id either way.
  if (!result.created && input.anchors) {
    for (const anchor of input.anchors) {
      if (!result.object.anchors.some((a) => a.kind === anchor.kind && a.ref === anchor.ref))
        store.addAnchor(result.object.id, anchor);
    }
  }
  tally.refs.push({
    id: result.object.id,
    type: input.type,
    title: input.title,
    sourcePath: result.object.provenance.sourcePath,
    created: result.created,
  });
  return result;
}

function envelope(
  source: CaptureSource,
  capturedAt: string,
  tally: PutTally,
  skipped: SkippedSource[],
): CaptureEnvelope {
  const minted = tally.refs.filter((r) => r.created).length;
  return {
    capturedAt,
    source,
    minted,
    deduped: tally.refs.length - minted,
    skipped,
    objects: tally.refs,
  };
}

// ---- (a) requirements adapter --------------------------------------------------

/** T1 sidecar path (requirements-traceability design §2.2(3)): `<doc>.requirement.json`
 *  next to the requirement document, where `<doc>` is the filename with ONLY the last
 *  extension stripped. The sidecar is the single key source — never frontmatter, never
 *  body inference. */
function logicalKeySidecarPath(file: string): string {
  return path.join(
    path.dirname(file),
    `${path.basename(file).replace(/\.[^.]+$/, '')}.requirement.json`,
  );
}

/** Skips the whole document (nothing is written) with a reason from the closed T1 set:
 *  `invalid-logical-key-sidecar` (unreadable / illegal JSON / key-set mismatch) or
 *  `invalid-logical-key` (declared key fails the closed syntax). The third reason,
 *  `logical-key-immutable`, surfaces from the store write itself. */
class SidecarRejection extends Error {
  readonly reason: 'invalid-logical-key-sidecar' | 'invalid-logical-key';
  constructor(reason: 'invalid-logical-key-sidecar' | 'invalid-logical-key') {
    super(reason);
    this.reason = reason;
  }
}

/** Read + validate one requirement sidecar. Returns the declared key, or `undefined`
 *  when no sidecar exists (stored `logicalKey = null`, design §2.2(3)). */
function readLogicalKeySidecar(file: string): string | undefined {
  const sidecarPath = logicalKeySidecarPath(file);
  if (!existsSync(sidecarPath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(sidecarPath, 'utf8'));
  } catch {
    throw new SidecarRejection('invalid-logical-key-sidecar');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new SidecarRejection('invalid-logical-key-sidecar');
  const keys = Object.keys(parsed as Record<string, unknown>);
  const logicalKey = (parsed as Record<string, unknown>).logicalKey;
  // the sidecar schema is closed: exactly one key, `logicalKey`, a string value
  if (keys.length !== 1 || keys[0] !== 'logicalKey' || typeof logicalKey !== 'string')
    throw new SidecarRejection('invalid-logical-key-sidecar');
  try {
    validateLogicalKey(logicalKey);
  } catch {
    throw new SidecarRejection('invalid-logical-key');
  }
  return logicalKey;
}

/** T1 supersedes wiring (requirements-traceability design §2.2(3)): for a NEWLY minted
 *  keyed requirement, when the store holds exactly one accepted vertex for the same key
 *  and it is not the new object itself, chain the new draft to that head. No unique
 *  accepted vertex → no link; a dedup hit (created=false) never writes another link. */
function wireSupersedesHead(
  store: KnowledgeStore,
  created: boolean,
  id: string,
  logicalKey: string,
): void {
  if (!created) return;
  const heads = store
    .list({ type: 'requirement', status: 'accepted' })
    .filter((o) => o.logicalKey === logicalKey);
  if (heads.length === 1 && heads[0].id !== id)
    store.addLink(id, { type: 'supersedes', to: heads[0].id });
}

/** nop-entropy requirement docs → `type=requirement`. External, read-only root; absent
 *  root = honest skip, never a faked capture. T1: an invalid logical-key sidecar (or an
 *  immutable-key conflict with a stored object) skips THAT document only, reported in
 *  the batch envelope's `skipped` channel — the rest of the batch continues. Objects
 *  always land as honest `draft`; the accepted status comes only from the human
 *  governance transitions (design §2.2(4) accept path). */
export function captureRequirements(
  store: KnowledgeStore,
  opts: CaptureBatchOptions,
  root: string,
  capturedAt: string,
  tally: PutTally,
  skipped: SkippedSource[],
): void {
  if (!existsSync(root)) {
    skipped.push({ source: 'requirement', reason: 'source-root-absent', path: root });
    return;
  }
  for (const file of walkFiles(root).filter(isMarkdown)) {
    let logicalKey: string | undefined;
    try {
      logicalKey = readLogicalKeySidecar(file);
    } catch (e) {
      if (e instanceof SidecarRejection) {
        skipped.push({ source: 'requirement', reason: e.reason, path: file });
        continue;
      }
      throw e;
    }
    const bytes = readFileSync(file);
    const text = bytes.toString('utf8');
    const fm = parseFrontmatter(text, file);
    let put: ReturnType<typeof putArtifact>;
    try {
      put = putArtifact(store, tally, {
        type: 'requirement',
        title: resolveTitle(text, fm, file),
        body: text,
        file,
        repoRoot: opts.repoRoot ?? defaultRepoRoot(),
        contentHash: sha256Hex(bytes),
        capturedAt,
        producer: PRODUCER.requirement,
        logicalKey,
      });
    } catch (e) {
      if (e instanceof LogicalKeyError && e.code === 'logical-key-immutable') {
        skipped.push({ source: 'requirement', reason: 'logical-key-immutable', path: file });
        continue;
      }
      throw e;
    }
    if (put.object.logicalKey !== undefined)
      wireSupersedesHead(store, put.created, put.object.id, put.object.logicalKey);
  }
}

// ---- (b) plans / roadmaps adapter ----------------------------------------------

interface RoadmapItem {
  section: string;
  done: boolean;
  line: string;
  wiId: string;
  desc: string;
}

function parseRoadmapCheckboxes(text: string): { sections: string[]; items: RoadmapItem[] } {
  const sections: string[] = [];
  const items: RoadmapItem[] = [];
  let current = '(top)';
  for (const raw of text.split('\n')) {
    const secMatch = raw.match(/^###\s+(M\d+.*)$/);
    if (secMatch) {
      current = secMatch[1].trim();
      sections.push(current);
      continue;
    }
    const box = raw.match(/^- \[( |x)\]\s+(WI\d+)\s+(.*)$/);
    if (!box) continue;
    const desc = box[3].split('(')[0].trim();
    items.push({
      section: current,
      done: box[1] === 'x',
      line: raw.trimEnd(),
      wiId: box[2],
      desc: desc === '' ? box[2] : desc,
    });
  }
  return { sections, items };
}

function capturePlans(
  store: KnowledgeStore,
  opts: CaptureBatchOptions,
  repoRoot: string,
  capturedAt: string,
  tally: PutTally,
): void {
  // plan files: docs/plans/**/*-plan.md → type=plan (frontmatter fields stay in the
  // verbatim body; the title comes from the H1 / frontmatter)
  const plansDir = path.join(repoRoot, 'docs', 'plans');
  if (existsSync(plansDir)) {
    for (const file of walkFiles(plansDir).filter((p) => isMarkdown(p) && p.endsWith('-plan.md'))) {
      const bytes = readFileSync(file);
      const text = bytes.toString('utf8');
      const fm = parseFrontmatter(text, file);
      const rel = stableSourcePath(file, repoRoot);
      putArtifact(store, tally, {
        type: 'plan',
        title: resolveTitle(text, fm, file),
        body: text,
        file,
        repoRoot,
        contentHash: sha256Hex(bytes),
        capturedAt,
        producer: PRODUCER.plans,
        anchors: [resourcePathAnchor(rel)],
      });
    }
  }
  // roadmaps: docs/roadmaps/*.md → workitem per WI checkbox + one governance-state
  // snapshot per roadmap capture. Derived bodies carry checkbox STATE only — no
  // timestamps — so an unchanged roadmap re-derives identical ids (batch Decision).
  const roadmapsDir = path.join(repoRoot, 'docs', 'roadmaps');
  if (!existsSync(roadmapsDir)) return;
  for (const file of walkFiles(roadmapsDir).filter(isMarkdown)) {
    const bytes = readFileSync(file);
    const text = bytes.toString('utf8');
    const fileHash = sha256Hex(bytes);
    const rel = stableSourcePath(file, repoRoot);
    const { items } = parseRoadmapCheckboxes(text);
    for (const item of items) {
      putArtifact(store, tally, {
        type: 'workitem',
        title: `${item.wiId} ${item.desc}`,
        body: [
          `roadmap: ${rel}`,
          `section: ${item.section}`,
          `state: [${item.done ? 'x' : ' '}] at capture`,
          '',
          item.line,
        ].join('\n'),
        file,
        repoRoot,
        contentHash: sha256Hex(item.line),
        capturedAt,
        producer: PRODUCER.plans,
        anchors: [resourcePathAnchor(rel)],
      });
    }
    if (items.length > 0) {
      const snapshot = text
        .split('\n')
        .filter((l) => /^(- \[( |x)\]|###\s+M\d+)/.test(l))
        .join('\n');
      putArtifact(store, tally, {
        type: 'governance-state',
        title: `governance-state: ${rel}`,
        body: [
          `# governance-state snapshot for ${rel}`,
          `roadmap hash: ${fileHash}`,
          '',
          snapshot,
        ].join('\n'),
        file,
        repoRoot,
        contentHash: fileHash,
        capturedAt,
        producer: PRODUCER.plans,
      });
    }
  }
}

// ---- (c) test-results adapter --------------------------------------------------

/** `test-results/` tree (incl. e2e/scenario run logs) → `type=test-result`. */
export function captureTestResults(
  store: KnowledgeStore,
  opts: CaptureBatchOptions,
  root: string,
  capturedAt: string,
  tally: PutTally,
): SkippedSource | null {
  if (!existsSync(root))
    return { source: 'test-results', reason: 'source-root-absent', path: root };
  for (const file of walkFiles(root)) {
    const bytes = readFileSync(file);
    putArtifact(store, tally, {
      type: 'test-result',
      title: stableSourcePath(file, opts.repoRoot ?? defaultRepoRoot()),
      body: bytes.toString('utf8'),
      file,
      repoRoot: opts.repoRoot ?? defaultRepoRoot(),
      contentHash: sha256Hex(bytes),
      capturedAt,
      producer: PRODUCER['test-results'],
    });
  }
  return null;
}

// ---- (d) decisions adapter -----------------------------------------------------

/** ADR / decision records → `type=decision`. Default root `<repoRoot>/docs/decisions`;
 *  absent root = honest skip (this repo currently has no decisions/ directory). */
export function captureDecisions(
  store: KnowledgeStore,
  opts: CaptureBatchOptions,
  root: string,
  capturedAt: string,
  tally: PutTally,
): SkippedSource | null {
  if (!existsSync(root)) return { source: 'decisions', reason: 'source-root-absent', path: root };
  for (const file of walkFiles(root).filter(isMarkdown)) {
    const bytes = readFileSync(file);
    const text = bytes.toString('utf8');
    const fm = parseFrontmatter(text, file);
    putArtifact(store, tally, {
      type: 'decision',
      title: resolveTitle(text, fm, file),
      body: text,
      file,
      repoRoot: opts.repoRoot ?? defaultRepoRoot(),
      contentHash: sha256Hex(bytes),
      capturedAt,
      producer: PRODUCER.decisions,
    });
  }
  return null;
}

// ---- batch entry ----------------------------------------------------------------

/** Resolve the concrete root for one family from options (CLI `--path` passthrough). */
export function resolveSourceRoot(
  source: Exclude<CaptureSource, 'all'>,
  opts: CaptureBatchOptions,
): string {
  const repoRoot = opts.repoRoot ?? defaultRepoRoot();
  switch (source) {
    case 'requirement':
      return (
        opts.requirementRoot ??
        path.join(os.homedir(), 'app', 'nop-entropy', 'docs', 'requirements')
      );
    case 'decisions':
      return opts.decisionsRoot ?? path.join(repoRoot, 'docs', 'decisions');
    case 'test-results':
      return opts.testResultsRoot ?? path.join(repoRoot, 'test-results');
    case 'plans':
      return repoRoot;
  }
}

/** Run one capture batch over `source`. One invocation = one batch: a single shared
 *  `capturedAt` across every object minted (see header, Capture-batch Decision). */
export function captureBatch(source: CaptureSource, opts: CaptureBatchOptions): CaptureEnvelope {
  if (!CAPTURE_SOURCES.includes(source))
    throw new Error(
      `unknown source family '${source}' (expected one of ${CAPTURE_SOURCES.join(', ')})`,
    );
  const capturedAt = opts.capturedAt ?? new Date().toISOString();
  const repoRoot = opts.repoRoot ?? defaultRepoRoot();
  const tally: PutTally = { refs: [] };
  const skipped: SkippedSource[] = [];
  const families: Exclude<CaptureSource, 'all'>[] =
    source === 'all' ? ['requirement', 'plans', 'test-results', 'decisions'] : [source];
  for (const family of families) {
    if (family === 'plans') {
      capturePlans(opts.store, opts, repoRoot, capturedAt, tally);
      continue;
    }
    const root = resolveSourceRoot(family, opts);
    if (family === 'requirement')
      captureRequirements(opts.store, opts, root, capturedAt, tally, skipped);
    else {
      const skip =
        family === 'test-results'
          ? captureTestResults(opts.store, opts, root, capturedAt, tally)
          : captureDecisions(opts.store, opts, root, capturedAt, tally);
      if (skip) skipped.push(skip);
    }
  }
  return envelope(source, capturedAt, tally, skipped);
}
