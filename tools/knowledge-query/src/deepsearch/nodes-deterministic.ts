// src/deepsearch/nodes-deterministic.ts — the zero-LLM nodes (design §3): retrieve,
// expand-evidence, verify and finalize. Split from nodes.ts (700-line gate); routing and
// the LLM nodes stay in nodes.ts.

import { retrievalLimit, runQueries } from './retrieve.ts';
import { scanEvidence } from './injection.ts';
import { verifyCitations } from './verify.ts';
import { type DeepsearchState, type Evidence } from './state.ts';
import { loadConceptMap, loadGlossary, resolveGlossaryPath, understandQuery } from '../glossary.ts';
import { resolveObjectAnchors } from '../code-anchor.ts';
import { expiryHalt, type KernelDeps, type NodePartial } from './kernel.ts';

// WI6: cap on objects anchored per node execution — the wall-clock budget below is the
// real bound; this keeps a pathological ledger from minting thousands of seam calls.
const MAX_ANCHOR_OBJECTS = 8;

/** Candidate ko ids from the ledger: object evidence docs are targeted `ko/<type>/<id>`. */
export function anchorCandidateIds(state: { evidence: { doc: string }[] }): string[] {
  const ids: string[] = [];
  for (const e of state.evidence) {
    if (!e.doc.startsWith('ko/')) continue;
    const id = e.doc.split('/').pop() || '';
    if (/^ko_[0-9a-f]{32}$/.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// ---- cross-code-graph (deterministic; WI6, design §3) ----
// Position: after retrieve, before verify (the retrieval loop folds through assess between
// them, so every round's evidence crosses the anchor bridge before the synthesis tail and
// its verify node run). Budget: checks the LLM/wall-clock budget BEFORE its work and
// yields cleanly when exhausted; zero LLM calls of its own. Gaps returned by the anchor
// resolution are attached to the state VERBATIM (code_graph_gaps) — never swallowed.
export async function crossCodeGraphNode(
  state: DeepsearchState,
  deps: KernelDeps,
): Promise<NodePartial> {
  if (state.haltReason) return {};
  // budget before: an exhausted llm/wall-clock budget skips the node without failing
  // the chain (nothing downstream depends on it)
  if (
    Date.now() >
    state.stats.startedAt + Number(deps.config.deepsearch.budget['wall-clock-ms'] || 120000)
  )
    return {};
  if (state.stats.llmCalls >= Number(deps.config.deepsearch.budget['max-llm-calls'])) return {};
  const objectStore = deps.objectStore ?? null;
  if (!objectStore) return {};
  const koIds = anchorCandidateIds(state).slice(0, MAX_ANCHOR_OBJECTS);
  if (!koIds.length) return {};

  const gaps: { ref: string; reason: string }[] = [];
  let degradedAbsent = false;
  let anyAnchorResolution = false;
  for (const koId of koIds) {
    if (
      Date.now() >
      state.stats.startedAt + Number(deps.config.deepsearch.budget['wall-clock-ms'] || 120000)
    )
      break;
    const result = await resolveObjectAnchors(koId, {
      objectStore,
      resolver: deps.codeAnchorResolver ?? null,
    });
    for (const resolution of result.resolutions) {
      if (resolution.kind === 'code-symbol' || resolution.ref.startsWith('nop-code:'))
        anyAnchorResolution = true;
      if (resolution.status === 'degraded' && resolution.fingerprintState === 'absent')
        degradedAbsent = true;
      // gaps pass through VERBATIM: the reason text from the resolution is the gap
      // reason byte-for-byte (never summarized away, design §3)
      if (resolution.status === 'unresolved')
        gaps.push({ ref: resolution.ref, reason: resolution.reason });
    }
    for (const u of result.unresolved) {
      if (!gaps.some((g) => g.reason === u.reason)) gaps.push({ ref: koId, reason: u.reason });
    }
  }
  if (!anyAnchorResolution && !gaps.length) return {};
  const partial: NodePartial = { codeGraphGaps: gaps };
  if (degradedAbsent) {
    // absent mode is visible, not silent: one degraded marker per node execution
    partial.degraded = ['code-graph-absent'];
    deps.emit?.('flags', {
      kind: 'code-graph-absent',
      detail: 'nop-code resolver absent; anchors resolved in degraded absent fingerprint mode',
    });
  }
  // budget after: a wall-clock overrun mid-node still keeps what was gathered, reported
  // as a soft budget stop (the synthesis tail follows, design §9)
  if (
    Date.now() >
    state.stats.startedAt + Number(deps.config.deepsearch.budget['wall-clock-ms'] || 120000)
  )
    partial.haltReason = 'budget';
  return partial;
}

// ---- retrieve (deterministic) ----
export async function retrieveNode(state: DeepsearchState, deps: KernelDeps): Promise<NodePartial> {
  if (state.haltReason) return {};
  const round = state.round + 1;
  const queries = state.nextQueries.length
    ? state.nextQueries
    : [{ aspect: '', q: state.question }];
  const limit = retrievalLimit(deps.config, round);
  const outcome = await runQueries(queries, {
    store: deps.store,
    embedder: deps.embedder,
    config: deps.config,
    filter: state.filter,
    limit,
    round,
    vectors: deps.vectors,
    log: deps.log,
    signal: deps.signal,
  });
  deps.emit?.('queries', { round, queries: outcome.records });

  // evidence cap: keep the ledger within budget.max-evidence. Entries are pre-deduped and
  // numbered here so the shared reducer folds them without renumbering (the citation
  // numbers the nodes emit are final).
  const maxEvidence = Number(deps.config.deepsearch.budget['max-evidence']) || 12;
  const existingKeys = new Set(state.evidence.map((e) => `${e.chunkId}:${e.textHash}`));
  const room = Math.max(0, maxEvidence - state.evidence.length);
  const newEvidence = [];
  for (const e of outcome.newEvidence) {
    if (newEvidence.length >= room) break;
    if (existingKeys.has(`${e.chunkId}:${e.textHash}`)) continue;
    existingKeys.add(`${e.chunkId}:${e.textHash}`);
    newEvidence.push({ ...e, n: state.evidence.length + newEvidence.length + 1 });
  }
  const added = newEvidence.length;

  const zeroRounds = added === 0 ? state.zeroRounds + 1 : 0;
  const partial: NodePartial = {
    round,
    queries: outcome.records,
    evidence: newEvidence,
    candidates: outcome.candidates,
    nextQueries: [],
    roundAdded: added,
    zeroRounds,
  };
  if (zeroRounds >= 2) partial.haltReason = 'unanswerable';
  // prompt-injection tripwires (design §11): flag instruction-shaped evidence, never drop it
  const suspicious = scanEvidence(
    newEvidence.map((e) => ({ doc: e.doc, chapter: e.chapter, fullText: e.fullText })),
  );
  if (suspicious.length) {
    partial.flags = suspicious.map((hit) => ({
      kind: 'suspicious-evidence',
      detail: `${hit.pattern} @ ${hit.doc} ${hit.chapter}`.slice(0, 300),
    }));
    for (const hit of suspicious) {
      deps.emit?.('flags', {
        kind: 'suspicious-evidence',
        detail: `${hit.pattern} @ ${hit.doc} ${hit.chapter}`,
      });
    }
  }
  deps.emit?.('evidence', {
    added,
    total: state.evidence.length + added,
    top: newEvidence
      .slice(0, 3)
      .map((e) => ({ n: e.n, doc: e.doc, chapter: e.chapter, pages: e.pages })),
  });
  return partial;
}

// ---- expand-evidence (deterministic; v1 reads whole neighbouring chunks, never pages) ----
export function expandEvidenceNode(state: DeepsearchState, deps: KernelDeps): NodePartial {
  if (!deps.config.deepsearch.retrieval['full-chapter-when-cut']) return {};
  const neighbors = Number(deps.config.deepsearch.retrieval.neighbors) || 0;
  if (!neighbors) return {};
  const maxEvidence = Number(deps.config.deepsearch.budget['max-evidence']) || 12;
  const room = Math.max(0, maxEvidence - state.evidence.length);
  if (!room) return {};
  const sibling = deps.store.db.prepare(
    'SELECT id, doc, chapter_file, kind, ord, title, text, text_hash, pages FROM chunks WHERE doc = ? AND chapter_file = ? AND kind = ? AND ord BETWEEN ? AND ?',
  );
  type Row = {
    id: number;
    doc: string;
    chapter_file: string;
    kind: string;
    ord: number;
    title: string | null;
    text: string;
    text_hash: string;
    pages: string;
  };
  const seen = new Set(state.evidence.map((e) => `${e.chunkId}:${e.textHash}`));
  const extra: Omit<Evidence, 'n'>[] = [];
  for (const e of state.evidence) {
    for (const row of sibling.all(
      e.doc,
      e.chapter,
      'text',
      e.ord - neighbors,
      e.ord + neighbors,
    ) as Row[]) {
      if (seen.has(`${row.id}:${row.text_hash}`)) continue;
      seen.add(`${row.id}:${row.text_hash}`);
      extra.push({
        chunkId: row.id,
        doc: row.doc,
        chapter: row.chapter_file,
        ord: row.ord || 0,
        kind: row.kind || 'text',
        title: row.title || '',
        pages: JSON.parse(row.pages || '[]'),
        textHash: row.text_hash || '',
        snippet: (row.text || '').slice(0, 320),
        fullText: row.text || '',
        via: 'expand-evidence',
      });
      if (extra.length >= room) break;
    }
    if (extra.length >= room) break;
  }
  if (!extra.length) return {};
  return { evidence: extra };
}

// ---- verify (deterministic) ----
export function verifyNode(state: DeepsearchState, deps: KernelDeps): NodePartial {
  const verified = verifyCitations(state);
  const stats = { ...state.stats };
  // WI-DM7 concept-consistency hint: terms the ANSWER introduces that appear in no
  // evidence AND have no concept-map neighbour among the evidence terms are drift
  // candidates. Informational flag only — never changes the citation verdicts.
  const flags = [];
  const cmCfg = deps.config.domain?.conceptMap;
  if (cmCfg?.enabled && state.answer && state.evidence.length) {
    const glCfg = deps.config.domain?.glossary;
    const g = glCfg?.enabled ? loadGlossary(resolveGlossaryPath(String(glCfg.path || ''))) : null;
    const cm = loadConceptMap(resolveGlossaryPath(String(cmCfg.path || '')));
    if (g && cm && cm.neighbors.size) {
      const termsOf = (text: string) =>
        new Set(understandQuery(g, text, 50).terms.map((t) => t.canonical));
      const evTerms = new Set<string>();
      for (const e of state.evidence)
        for (const t of termsOf(e.fullText || e.snippet)) evTerms.add(t);
      const ansOnly = [...termsOf(state.answer)].filter((t) => !evTerms.has(t));
      const drift = ansOnly.filter(
        (t) => !(cm.neighbors.get(t) || []).some((nb) => evTerms.has(nb)),
      );
      if (drift.length) {
        flags.push({
          kind: 'concept-consistency',
          detail: `answer introduces terms with no evidence and no graph-adjacent evidence term: ${drift.join(', ')}`,
        });
      }
    }
  }
  const reworkLimit = Number(deps.config.deepsearch.synthesis['rework-on-unsupported']) || 0;
  const needsRework =
    verified.unsupported.length > 0 &&
    state.reworkUsed < reworkLimit &&
    stats.llmCalls < Number(deps.config.deepsearch.budget['max-llm-calls']) &&
    !expiryHalt(state, deps);
  if (needsRework) {
    return {
      stats,
      citations: [],
      answer: null,
      unsupported: verified.unsupported,
      reworkUsed: state.reworkUsed + 1,
    };
  }
  return {
    stats,
    ...(flags.length ? { flags } : {}),
    citations: verified.citations,
    unsupported: verified.unsupported,
  };
}

// ---- finalize (deterministic; every engine routes here to close the run) ----
export function finalizeNode(state: DeepsearchState, deps: KernelDeps): NodePartial {
  const stopReason = state.haltReason ?? 'complete';
  const degraded = [...state.degraded];
  if (
    stopReason === 'complete' &&
    state.unsupported.length &&
    deps.config.deepsearch.synthesis['require-citations']
  ) {
    degraded.push('partial-citations');
  }
  deps.emit?.('answer', {
    answer: state.answer,
    citations: state.citations,
    unsupported: state.unsupported,
    degraded,
  });
  return { stats: { ...state.stats, stopReason }, degraded };
}
