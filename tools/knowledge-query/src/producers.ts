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
import {
  AcceptanceRefsError,
  ACCEPTANCE_VERIFICATIONS,
  type AcceptanceRef,
  LogicalKeyError,
  validateLogicalKey,
} from './knowledge-objects.ts';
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
    /** T6 (requirements-traceability design §2.3): sidecar-declared acceptance
     *  denominator; undefined for sidecar-less documents (stored null). */
    acceptanceRefs?: AcceptanceRef[];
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
    ...(input.acceptanceRefs !== undefined ? { acceptanceRefs: input.acceptanceRefs } : {}),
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

/** T6 sidecar path (requirements-traceability design §2.3): `<doc>.acceptance.json`
 *  next to the requirement document, where `<doc>` is the filename with ONLY the last
 *  extension stripped — the same rule as the T1 logical-key sidecar. */
function acceptanceSidecarPath(file: string): string {
  return path.join(
    path.dirname(file),
    `${path.basename(file).replace(/\.[^.]+$/, '')}.acceptance.json`,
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

/** Skips the whole requirement document (nothing is written) with a reason from the
 *  closed T6 set. Reason mapping (plan Phase 1 Decision, following the T1 precedent):
 *  structural failures — unreadable file, illegal JSON, top-level key-set mismatch, or a
 *  malformed per-item shape (each entry must be an object with exactly the keys
 *  `ref`/`verification`) — map to `invalid-acceptance-sidecar`; content validation
 *  failures — empty array, non-string/empty ref, duplicate refs, out-of-union
 *  verification — map to `invalid-acceptance-refs`. */
class AcceptanceSidecarRejection extends Error {
  readonly reason: 'invalid-acceptance-sidecar' | 'invalid-acceptance-refs';
  constructor(reason: 'invalid-acceptance-sidecar' | 'invalid-acceptance-refs') {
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

/** Read + validate one acceptance sidecar. Returns the declared refs (UTF-8 sorted), or
 *  `undefined` when no sidecar exists (no denominator is stored, none is faked — design
 *  §2.3). The sidecar schema is `requirement-acceptance-v1`: an object with EXACTLY the
 *  top-level key `acceptanceRefs`, a non-empty array of `{ref, verification}` entries,
 *  refs non-empty and unique, `verification ∈ automated|manual`. */
function readAcceptanceSidecar(file: string): AcceptanceRef[] | undefined {
  const sidecarPath = acceptanceSidecarPath(file);
  if (!existsSync(sidecarPath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(sidecarPath, 'utf8'));
  } catch {
    throw new AcceptanceSidecarRejection('invalid-acceptance-sidecar');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new AcceptanceSidecarRejection('invalid-acceptance-sidecar');
  const keys = Object.keys(parsed as Record<string, unknown>);
  const raw = (parsed as Record<string, unknown>).acceptanceRefs;
  // closed top-level key set: exactly one key, `acceptanceRefs`
  if (keys.length !== 1 || keys[0] !== 'acceptanceRefs')
    throw new AcceptanceSidecarRejection('invalid-acceptance-sidecar');
  if (!Array.isArray(raw) || raw.length === 0)
    throw new AcceptanceSidecarRejection('invalid-acceptance-refs');
  const refs: AcceptanceRef[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item))
      throw new AcceptanceSidecarRejection('invalid-acceptance-sidecar');
    const itemKeys = Object.keys(item as Record<string, unknown>).sort();
    if (itemKeys.length !== 2 || itemKeys[0] !== 'ref' || itemKeys[1] !== 'verification')
      throw new AcceptanceSidecarRejection('invalid-acceptance-sidecar');
    const ref = (item as Record<string, unknown>).ref;
    const verification = (item as Record<string, unknown>).verification;
    if (typeof ref !== 'string' || ref.trim() === '')
      throw new AcceptanceSidecarRejection('invalid-acceptance-refs');
    if (!(ACCEPTANCE_VERIFICATIONS as readonly string[]).includes(verification as never))
      throw new AcceptanceSidecarRejection('invalid-acceptance-refs');
    if (refs.some((r) => r.ref === ref))
      throw new AcceptanceSidecarRejection('invalid-acceptance-refs');
    refs.push({ ref, verification: verification as AcceptanceRef['verification'] });
  }
  // persisted canonical order: deduped by the uniqueness check above, UTF-8 sorted
  return refs.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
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
    let acceptanceRefs: AcceptanceRef[] | undefined;
    try {
      logicalKey = readLogicalKeySidecar(file);
    } catch (e) {
      if (e instanceof SidecarRejection) {
        skipped.push({ source: 'requirement', reason: e.reason, path: file });
        continue;
      }
      throw e;
    }
    try {
      acceptanceRefs = readAcceptanceSidecar(file);
    } catch (e) {
      if (e instanceof AcceptanceSidecarRejection) {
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
        acceptanceRefs,
      });
    } catch (e) {
      if (e instanceof LogicalKeyError && e.code === 'logical-key-immutable') {
        skipped.push({ source: 'requirement', reason: 'logical-key-immutable', path: file });
        continue;
      }
      if (e instanceof AcceptanceRefsError) {
        skipped.push({ source: 'requirement', reason: 'acceptance-refs-immutable', path: file });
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
//
// T2 (requirements-traceability design §5.2): every file under the `test-results/` tree
// is captured as a `test-result-v1` NORMALIZED `test-result` object through the same
// `captureTestResults` entry (ingest-lifecycle `--source test-results`, no new CLI).
// The RAW file bytes go into the blob store and their blobRef is the body's
// `rawEvidence`; the body itself is the deterministic closed four-field format below.
// Identity is deterministic: `capturedAt` is excluded from canonical identity (WI1),
// `contentHash` covers `{sourcePath, outcome, acs, rawEvidence}` canonical JSON, so the
// same digest re-ingests as a dedupe no-op while an outcome/acs/raw-evidence change
// mints a new `ko_` version.

/** Closed outcome set of the T2 normalized object (design §5.2(1)). */
export const TEST_RESULT_OUTCOMES = ['passed', 'failed', 'skipped', 'unknown'] as const;
export type TestResultOutcome = (typeof TEST_RESULT_OUTCOMES)[number];

export const TEST_RESULT_FORMAT = 'test-result-v1';

/** Machine-readable outcome recognition (T2 Decision, plan Phase 1): ONLY closed
 *  machine-readable test-report shapes may decide the outcome — node:test JSON reporter
 *  files (a `stats` object with numeric passed/failed/skipped) and TAP streams. Every
 *  other file — free-text logs, unparseable JSON, unknown shapes — is explicitly
 *  `unknown`; outcome is NEVER guessed from prose. `acs[]` comes from the report's own
 *  declared `acs: string[]` field when present (machine-readable only), deduped and
 *  UTF-8 sorted; unknown/absent → `[]`. */
export function deriveTestResultOutcome(
  file: string,
  bytes: Uint8Array,
): { outcome: TestResultOutcome; acs: string[] } {
  const text = new TextDecoder().decode(bytes);
  // node:test JSON reporter: {"stats":{"tests":..,"passed":..,"failed":..,"skipped":..}}
  if (file.endsWith('.json')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const stats = (parsed as Record<string, unknown>).stats;
        if (stats && typeof stats === 'object' && !Array.isArray(stats)) {
          const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
          const passed = num((stats as Record<string, unknown>).passed);
          const failed = num((stats as Record<string, unknown>).failed);
          const skipped = num((stats as Record<string, unknown>).skipped);
          if (passed !== null || failed !== null || skipped !== null) {
            const outcome: TestResultOutcome =
              (failed ?? 0) > 0
                ? 'failed'
                : (passed ?? 0) > 0
                  ? 'passed'
                  : (skipped ?? 0) > 0
                    ? 'skipped'
                    : 'unknown';
            return { outcome, acs: normalizeAcs((parsed as Record<string, unknown>).acs) };
          }
        }
        // a JSON file with a machine-declared outcome but no recognizable stats
        const declared = (parsed as Record<string, unknown>).outcome;
        if (typeof declared === 'string' && (TEST_RESULT_OUTCOMES as readonly string[]).includes(declared))
          return { outcome: declared as TestResultOutcome, acs: normalizeAcs((parsed as Record<string, unknown>).acs) };
      }
    } catch {
      // unparseable JSON: fall through to unknown — never a guess
    }
  }
  // TAP stream: a `not ok` test point is a machine-readable failure
  if (/^TAP /m.test(text)) {
    const notOk = /^not ok /m.test(text);
    const ok = /^ok /m.test(text);
    if (notOk) return { outcome: 'failed', acs: [] };
    if (ok) return { outcome: 'passed', acs: [] };
  }
  return { outcome: 'unknown', acs: [] };
}

/** acs normalization: string[] only, deduped, UTF-8 sorted; anything else is not a
 *  machine-readable declaration and stays `[]` (never guessed). */
function normalizeAcs(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) return [];
  return [...new Set(value as string[])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Recursive canonical JSON (design §5.2(1)): object keys UTF-8 sorted, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export interface TestResultV1Body {
  'test-result-format': typeof TEST_RESULT_FORMAT;
  outcome: TestResultOutcome;
  acs: string[];
  rawEvidence: string;
}

/** Deterministic closed body: one `<key>: <JSON.stringify(value)>` line per field. */
function testResultV1Body(body: TestResultV1Body): string {
  return [
    `test-result-format: ${JSON.stringify(body['test-result-format'])}`,
    `outcome: ${JSON.stringify(body.outcome)}`,
    `acs: ${JSON.stringify(body.acs)}`,
    `rawEvidence: ${JSON.stringify(body.rawEvidence)}`,
  ].join('\n');
}

/** Parse a stored `test-result` body as `test-result-v1`; null = legacy object (no
 *  format line / non-conforming body). Values are JSON-encoded per the `<key>: <JSON>`
 *  deterministic line format. Consumed by the traceability verification face. */
export function parseTestResultV1(body: string): TestResultV1Body | null {
  const fields = new Map<string, unknown>();
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue; // tolerate a trailing newline only
    const idx = line.indexOf(': ');
    if (idx <= 0) return null;
    try {
      fields.set(line.slice(0, idx), JSON.parse(line.slice(idx + 2)) as unknown);
    } catch {
      return null;
    }
  }
  const format = fields.get('test-result-format');
  const outcome = fields.get('outcome');
  const rawEvidence = fields.get('rawEvidence');
  const acs = fields.get('acs');
  if (
    format !== TEST_RESULT_FORMAT ||
    typeof outcome !== 'string' ||
    !(TEST_RESULT_OUTCOMES as readonly string[]).includes(outcome) ||
    typeof rawEvidence !== 'string' ||
    !Array.isArray(acs) ||
    acs.some((v) => typeof v !== 'string')
  )
    return null;
  return {
    'test-result-format': TEST_RESULT_FORMAT,
    outcome: outcome as TestResultOutcome,
    acs: acs as string[],
    rawEvidence,
  };
}

/** `test-results/` tree (incl. e2e/scenario run logs) → `type=test-result` objects in
 *  the T2 `test-result-v1` normalized form (design §5.2(1)): raw bytes → blob evidence,
 *  deterministic closed body, `status: "accepted"`, deterministic identity
 *  `contentHash = sha256(canonicalJson({sourcePath, outcome, acs, rawEvidence}))`,
 *  `title = "test-result :: " + sourcePath + " :: " + outcome`. Same digest re-ingests
 *  as a dedupe no-op; an outcome/acs/raw-evidence change mints a new `ko_` version. */
export function captureTestResults(
  store: KnowledgeStore,
  opts: CaptureBatchOptions,
  root: string,
  capturedAt: string,
  tally: PutTally,
): SkippedSource | null {
  if (!existsSync(root))
    return { source: 'test-results', reason: 'source-root-absent', path: root };
  const repoRoot = opts.repoRoot ?? defaultRepoRoot();
  for (const file of walkFiles(root)) {
    const bytes = readFileSync(file);
    const rawEvidence = store.blobs.put(bytes).hash;
    const sourcePath = stableSourcePath(file, repoRoot);
    const { outcome, acs } = deriveTestResultOutcome(file, bytes);
    // closed-set validation: an out-of-union outcome is a rejected capture, never stored
    if (!(TEST_RESULT_OUTCOMES as readonly string[]).includes(outcome))
      throw new Error(
        `invalid test-result-v1 capture for ${sourcePath}: outcome '${outcome}' outside the closed set (${TEST_RESULT_OUTCOMES.join('|')})`,
      );
    const body = testResultV1Body({ 'test-result-format': TEST_RESULT_FORMAT, outcome, acs, rawEvidence });
    const result = store.put({
      type: 'test-result',
      title: `test-result :: ${sourcePath} :: ${outcome}`,
      status: 'accepted',
      provenance: {
        sourcePath,
        contentHash: sha256Hex(canonicalJson({ sourcePath, outcome, acs, rawEvidence })),
        capturedAt,
        producer: PRODUCER['test-results'],
      },
      body,
    });
    tally.refs.push({
      id: result.object.id,
      type: 'test-result',
      title: result.object.title,
      sourcePath: result.object.provenance.sourcePath,
      created: result.created,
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
