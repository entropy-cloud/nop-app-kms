// src/crossrefs.ts — WI14/WI15 deterministic cross-reference extraction and publication.
//
// Design §5: chapter bodies contain SEE / REFER TO / CHAPTER / APPENDIX and explicit
// section numbers. Extraction is zero-LLM and maps onto the EXISTING EDGE_KINDS only:
//   SEE | REFER TO                 -> relates-to
//   CHAPTER | APPENDIX | section N -> parent-of (referenced node -> referencing section)
// No relation registry, no new kinds, no guessing: a target is emitted only when it
// resolves uniquely against the corpus-derived target index. Unresolved/ambiguous
// references are parked as invalid edges under decisions/.
//
// Both writers (graph-proposed.yaml, graph-published.yaml) serialize fixed-order arrays
// with js-yaml's dump(lineWidth:-1, noRefs:true) so re-runs are byte-identical.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EDGE_KINDS, type GraphEdge } from './graph.ts';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as {
  load(text: string): unknown;
  dump(value: unknown, opts?: Record<string, unknown>): string;
};

export type CrossrefKind = 'relates-to' | 'parent-of';

/** The fixed mapping; a proposal can never introduce a new edge kind. */
export const CROSSREF_KINDS: readonly CrossrefKind[] = ['relates-to', 'parent-of'];

export const CROSSREF_RULES = Object.freeze({
  see: 'see-relates-to',
  referTo: 'refer-to-relates-to',
  chapter: 'chapter-parent-of',
  appendix: 'appendix-parent-of',
  section: 'section-number-parent-of',
});

export interface CrossrefProposal {
  from: string;
  to: string;
  kind: CrossrefKind;
  evidence: string;
  /** extraction rule name (one of CROSSREF_RULES) */
  confidence: string;
  weight?: number;
  /** library owning the target; a value != the publishing library is cross-library */
  targetLibrary?: string;
}

export interface InvalidCrossref {
  from: string;
  to: string;
  raw: string;
  kind: CrossrefKind;
  evidence: string;
  confidence: string;
  reason: 'unresolved' | 'ambiguous' | 'invalid-kind' | 'self-loop';
}

export interface CrossrefExtraction {
  proposals: CrossrefProposal[];
  invalid: InvalidCrossref[];
}

export interface CrossrefIndexEntry {
  id: string;
  aliases: string[];
  library?: string;
}

/** alias (normalized) -> entries. Multiple distinct ids mean "ambiguous", never a guess. */
export type CrossrefIndex = Map<string, CrossrefIndexEntry[]>;

export interface CrossrefDoc {
  docTarget: string;
  chapterFile: string;
  text: string;
  library?: string;
}

export interface ExtractOptions {
  /** corpus-wide target index; when omitted, headings of this chapter define the index */
  index?: CrossrefIndex;
  chapterFile?: string;
  /** library of the referencing document (stamped on proposals for publication checks) */
  library?: string;
}

// ---- deterministic node ids -------------------------------------------------

export function sectionId(docTarget: string, n: string): string {
  return `${docTarget}#section-${n}`;
}
export function chapterId(docTarget: string, n: string): string {
  return `${docTarget}#chapter-${n}`;
}
export function appendixId(docTarget: string, letter: string): string {
  return `${docTarget}#appendix-${letter.toLowerCase()}`;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

interface TargetRef {
  /** canonical alias used for index lookup, e.g. "section 3.2" */
  alias: string;
  /** deterministic id derived from the doc target and the marker */
  id: string;
  /** end offset of the matched target inside the searched substring */
  end: number;
}

/** Parse a bounded reference tail into one canonical target. Returns null when the
 *  tail carries no explicit structural reference (never invent a target). */
function parseTarget(tail: string, docTarget: string): (TargetRef & { start: number }) | null {
  let m = /\b(?:section|sec\.?|§)\s*(\d+(?:\.\d+)+)\b/i.exec(tail);
  if (m) {
    const n = m[1];
    return {
      alias: `section ${n}`,
      id: sectionId(docTarget, n),
      start: m.index,
      end: m.index + m[0].length,
    };
  }
  m = /\b(?:chapter|ch\.?)\s*(\d+)\b/i.exec(tail);
  if (m) {
    const n = m[1];
    return {
      alias: `chapter ${n}`,
      id: chapterId(docTarget, n),
      start: m.index,
      end: m.index + m[0].length,
    };
  }
  m = /\b(?:appendix|app\.?)\s*([a-z])\b/i.exec(tail);
  if (m) {
    const l = m[1];
    return {
      alias: `appendix ${l.toLowerCase()}`,
      id: appendixId(docTarget, l),
      start: m.index,
      end: m.index + m[0].length,
    };
  }
  // bare dotted section number ("see 3.2", "(3.2)") — explicit, not a plain integer
  m = /\b(\d+(?:\.\d+)+)\b/.exec(tail);
  if (m) {
    const n = m[1];
    return {
      alias: `section ${n}`,
      id: sectionId(docTarget, n),
      start: m.index,
      end: m.index + m[0].length,
    };
  }
  return null;
}

function headingTarget(line: string, docTarget: string): (TargetRef & { start: number }) | null {
  return parseTarget(line.replace(/^#{1,6}\s*/, ''), docTarget);
}

/** Enumerate section/chapter/appendix headings across the supplied chapter bodies.
 *  The same alias in two different node ids is retained as ambiguity (not collapsed). */
export function buildCrossrefIndex(docs: CrossrefDoc[]): CrossrefIndex {
  const index: CrossrefIndex = new Map();
  for (const doc of docs) {
    for (const line of doc.text.split(/\r?\n/)) {
      if (!/^\s*#{1,6}\s/.test(line)) continue;
      const target = headingTarget(line, doc.docTarget);
      if (!target) continue;
      const id = target.id;
      const aliases = new Set<string>([target.alias]);
      if (target.alias.startsWith('section ')) aliases.add(target.alias.slice('section '.length));
      const entry: CrossrefIndexEntry = {
        id,
        aliases: [...aliases],
        ...(doc.library ? { library: doc.library } : {}),
      };
      for (const alias of aliases) {
        const key = norm(alias);
        const list = index.get(key) ?? [];
        if (!list.some((e) => e.id === id)) list.push(entry);
        index.set(key, list);
      }
    }
  }
  return index;
}

function resolveAlias(
  index: CrossrefIndex,
  alias: string,
): { entry: CrossrefIndexEntry | null; ambiguous: boolean } {
  const list = index.get(norm(alias)) ?? [];
  const distinct = [...new Map(list.map((e) => [e.id, e])).values()];
  if (distinct.length === 0) return { entry: null, ambiguous: false };
  if (distinct.length > 1) return { entry: null, ambiguous: true };
  return { entry: distinct[0], ambiguous: false };
}

/** Referencing node id: the chapter's own heading when it has one, otherwise a stable
 *  file-derived id. Never inferred from prose. */
function referencingNode(text: string, docTarget: string, chapterFile?: string): string {
  for (const line of text.split(/\r?\n/)) {
    if (!/^\s*#{1,6}\s/.test(line)) continue;
    const target = parseTarget(line.replace(/^#{1,6}\s*/, ''), docTarget);
    if (target) return target.id;
  }
  const stem = (chapterFile ?? 'body').replace(/\.md$/i, '');
  return `${docTarget}#${stem}`;
}

interface FoundRef {
  target: TargetRef;
  evidence: string;
  rule: string;
  kind: CrossrefKind;
  tail: string;
}

/** Collect marker references (SEE / REFER TO). Their spans are returned so standalone
 *  CHAPTER/APPENDIX/section rules can skip the same text and avoid double counting. */
function findMarkerRefs(
  text: string,
  docTarget: string,
): { refs: FoundRef[]; ranges: [number, number][] } {
  const refs: FoundRef[] = [];
  const ranges: [number, number][] = [];
  const re = /\b(see|refer\s+to)\b\s*:?\s*([^\n;]{0,120})/gi;
  for (const m of text.matchAll(re)) {
    const tail = m[2];
    // A period inside "3.2" is part of the number; only `. ` ends the clause.
    const sentenceEnd = tail.search(/\.\s/);
    const scoped = sentenceEnd >= 0 ? tail.slice(0, sentenceEnd) : tail;
    const target = parseTarget(scoped, docTarget);
    if (!target) continue;
    const prefixLen = m[0].length - tail.length;
    const evidence = m[0].slice(0, prefixLen + target.end).trim();
    const isReferTo = norm(m[1]) === 'refer to';
    refs.push({
      target,
      evidence,
      rule: isReferTo ? CROSSREF_RULES.referTo : CROSSREF_RULES.see,
      kind: 'relates-to',
      tail,
    });
    ranges.push([m.index, m.index + prefixLen + target.end]);
  }
  return { refs, ranges };
}

function findStandaloneRefs(
  text: string,
  docTarget: string,
  consumed: [number, number][],
): FoundRef[] {
  const refs: FoundRef[] = [];
  const overlaps = (start: number, end: number) => consumed.some(([a, b]) => start < b && end > a);
  const patterns: {
    re: RegExp;
    rule: string;
    kind: CrossrefKind;
    build: (m: RegExpExecArray) => TargetRef | null;
  }[] = [
    {
      re: /\b(chapter|ch\.?)\s*(\d+)\b/gi,
      rule: CROSSREF_RULES.chapter,
      kind: 'parent-of',
      build: (m) => {
        const n = m[2];
        return {
          alias: `chapter ${n}`,
          id: chapterId(docTarget, n),
          start: m.index,
          end: m.index + m[0].length,
        };
      },
    },
    {
      re: /\b(appendix|app\.?)\s*([a-z])\b/gi,
      rule: CROSSREF_RULES.appendix,
      kind: 'parent-of',
      build: (m) => {
        const l = m[2];
        return {
          alias: `appendix ${l.toLowerCase()}`,
          id: appendixId(docTarget, l),
          start: m.index,
          end: m.index + m[0].length,
        };
      },
    },
    {
      re: /\b(?:section|sec\.?|§)\s*(\d+(?:\.\d+)+)\b/gi,
      rule: CROSSREF_RULES.section,
      kind: 'parent-of',
      build: (m) => {
        const n = m[1];
        return {
          alias: `section ${n}`,
          id: sectionId(docTarget, n),
          start: m.index,
          end: m.index + m[0].length,
        };
      },
    },
    {
      // explicit containment by parentheses: "(3.2)" and "[4.1]"
      re: /[[(]\s*(\d+(?:\.\d+)+)\s*[)\]]/g,
      rule: CROSSREF_RULES.section,
      kind: 'parent-of',
      build: (m) => {
        const n = m[1];
        return {
          alias: `section ${n}`,
          id: sectionId(docTarget, n),
          start: m.index,
          end: m.index + m[0].length,
        };
      },
    },
  ];
  for (const { re, rule, kind, build } of patterns) {
    for (const m of text.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (overlaps(start, end)) continue;
      const target = build(m);
      if (!target) continue;
      refs.push({ target, evidence: m[0], rule, kind, tail: m[0] });
      consumed.push([start, end]);
    }
  }
  return refs;
}

/** Deterministic extraction over one chapter body.
 *
 *  Resolution is against `options.index` (normally buildCrossrefIndex over the whole
 *  document/library). With no index supplied, headings in this chapter are the index:
 *  a reference to a section not present in the supplied text is therefore "unresolved"
 *  and parked as an invalid edge — it is never fabricated. */
export function extractCrossrefs(
  chapterText: string,
  docTarget: string,
  options: ExtractOptions = {},
): CrossrefExtraction {
  const index =
    options.index ??
    buildCrossrefIndex([
      {
        docTarget,
        chapterFile: options.chapterFile ?? 'body',
        text: chapterText,
        library: options.library,
      },
    ]);
  const from = referencingNode(chapterText, docTarget, options.chapterFile);
  const { refs, ranges } = findMarkerRefs(chapterText, docTarget);
  const all = [...refs, ...findStandaloneRefs(chapterText, docTarget, ranges)];
  const proposals: CrossrefProposal[] = [];
  const invalid: InvalidCrossref[] = [];
  const seen = new Set<string>();
  for (const ref of all) {
    const resolved = resolveAlias(index, ref.target.alias);
    const edgeFrom = ref.kind === 'parent-of' ? ref.target.id : from;
    const edgeTo = ref.kind === 'parent-of' ? from : ref.target.id;
    const common = {
      from: edgeFrom,
      to: edgeTo,
      kind: ref.kind,
      evidence: ref.evidence,
      confidence: ref.rule,
    };
    if (resolved.ambiguous) {
      invalid.push({ ...common, raw: ref.target.alias, reason: 'ambiguous' });
      continue;
    }
    if (!resolved.entry) {
      invalid.push({ ...common, raw: ref.target.alias, reason: 'unresolved' });
      continue;
    }
    if (edgeFrom === edgeTo) {
      invalid.push({ ...common, raw: ref.target.alias, reason: 'self-loop' });
      continue;
    }
    const key = `${edgeFrom}\u0000${edgeTo}\u0000${ref.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    proposals.push({
      ...common,
      weight: 1,
      ...(resolved.entry.library ? { targetLibrary: resolved.entry.library } : {}),
    });
  }
  sortProposals(proposals);
  invalid.sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      a.evidence.localeCompare(b.evidence) ||
      a.reason.localeCompare(b.reason),
  );
  return { proposals, invalid };
}

function sortProposals(edges: CrossrefProposal[]): void {
  edges.sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      a.kind.localeCompare(b.kind) ||
      a.evidence.localeCompare(b.evidence),
  );
}

// ---- deterministic artifact writers ----------------------------------------

const DUMP = { lineWidth: -1, noRefs: true, sortKeys: false } as const;

function proposalRecord(e: CrossrefProposal): Record<string, unknown> {
  return {
    from: e.from,
    to: e.to,
    kind: e.kind,
    weight: e.weight ?? 1,
    evidence: e.evidence,
    confidence: e.confidence,
  };
}

export function proposedYaml(extraction: CrossrefExtraction): string {
  return yaml.dump({ edges: extraction.proposals.map(proposalRecord) }, DUMP);
}

export function invalidYaml(extraction: CrossrefExtraction, docTarget: string): string {
  return yaml.dump(
    {
      doc: docTarget,
      edges: extraction.invalid.map((i) => ({
        from: i.from,
        to: i.to,
        raw: i.raw,
        kind: i.kind,
        evidence: i.evidence,
        confidence: i.confidence,
        reason: i.reason,
      })),
    },
    DUMP,
  );
}

/** Write `<docDir>/graph-proposed.yaml` plus `<docDir>/decisions/graph-crossrefs.yaml`.
 *  Returns the relative artifact paths for callers that need to log them. */
export function writeProposedArtifacts(
  docDir: string,
  docTarget: string,
  extraction: CrossrefExtraction,
): { proposed: string; decisions: string } {
  mkdirSync(docDir, { recursive: true });
  writeFileSync(path.join(docDir, 'graph-proposed.yaml'), proposedYaml(extraction), 'utf8');
  const decisionDir = path.join(docDir, 'decisions');
  mkdirSync(decisionDir, { recursive: true });
  writeFileSync(
    path.join(decisionDir, 'graph-crossrefs.yaml'),
    invalidYaml(extraction, docTarget),
    'utf8',
  );
  return { proposed: 'graph-proposed.yaml', decisions: 'decisions/graph-crossrefs.yaml' };
}

// ---- publication ------------------------------------------------------------

export interface PublishOptions {
  library: string;
  libraryCorpusRoot: string;
  /** ids known to belong to other libraries; targets carrying these prefixes are dropped */
  otherLibraryIds?: string[];
}

export interface DroppedProposal {
  from: string;
  to: string;
  kind: string;
  reason: string;
}

export interface PublishResult {
  file: string;
  decisionsFile: string;
  published: number;
  dropped: DroppedProposal[];
  edges: GraphEdge[];
}

function isCrossLibrary(p: CrossrefProposal, opts: PublishOptions): string | null {
  if (p.targetLibrary && p.targetLibrary !== opts.library) {
    return `cross-library target ${p.to} belongs to ${p.targetLibrary}; v1 publishes only ${opts.library} edges`;
  }
  if (p.to.startsWith('library:')) {
    const owner = p.to.slice('library:'.length).split('/')[0];
    if (owner !== opts.library)
      return `cross-library target ${p.to} belongs to ${owner}; v1 publishes only ${opts.library} edges`;
  }
  for (const other of opts.otherLibraryIds ?? []) {
    if (!other || other === opts.library) continue;
    if (p.to === other || p.to.startsWith(`${other}/`) || p.to.includes(`/${other}/`))
      return `cross-library target ${p.to} belongs to ${other}; v1 publishes only ${opts.library} edges`;
  }
  return null;
}

function validate(p: CrossrefProposal): string | null {
  if (typeof p.from !== 'string' || !p.from) return 'missing from';
  if (typeof p.to !== 'string' || !p.to) return 'missing to';
  if (!CROSSREF_KINDS.includes(p.kind) || !EDGE_KINDS.some((k) => k === p.kind))
    return `unsupported kind: ${p.kind}`;
  if (typeof p.evidence !== 'string' || !p.evidence) return 'missing evidence';
  if (typeof p.confidence !== 'string' || !p.confidence) return 'missing confidence';
  if (p.from === p.to) return 'self-loop';
  return null;
}

/** Validate, deduplicate, tag and write `<libraryCorpusRoot>/graph-published.yaml`.
 *  Dropped proposals (cross-library or invalid) are recorded in
 *  `<libraryCorpusRoot>/decisions/graph-publication.yaml`; nothing is guessed. */
export function publishProposals(
  proposed: CrossrefProposal[] | CrossrefExtraction,
  opts: PublishOptions,
): PublishResult {
  const source = Array.isArray(proposed) ? proposed : proposed.proposals;
  if (!opts.library || !opts.libraryCorpusRoot)
    throw new Error('library and libraryCorpusRoot are required');
  const dropped: DroppedProposal[] = [];
  const byKey = new Map<string, GraphEdge>();
  for (const p of source) {
    const bad = validate(p);
    if (bad) {
      dropped.push({ from: p.from, to: p.to, kind: p.kind, reason: bad });
      continue;
    }
    const cross = isCrossLibrary(p, opts);
    if (cross) {
      dropped.push({ from: p.from, to: p.to, kind: p.kind, reason: cross });
      continue;
    }
    const edge: GraphEdge = {
      from: p.from,
      to: p.to,
      kind: p.kind,
      weight: p.weight ?? 1,
      evidence: p.evidence,
      confidence: p.confidence,
      library: opts.library,
    };
    const key = `${p.from}\u0000${p.to}\u0000${p.kind}\u0000${opts.library}`;
    const prev = byKey.get(key);
    if (!prev || (edge.evidence ?? '').localeCompare(prev.evidence ?? '') < 0) byKey.set(key, edge);
  }
  const edges = [...byKey.values()].sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      a.kind.localeCompare(b.kind) ||
      (a.library ?? '').localeCompare(b.library ?? '') ||
      (a.evidence ?? '').localeCompare(b.evidence ?? ''),
  );
  const nodeIds = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort((a, b) =>
    a.localeCompare(b),
  );
  mkdirSync(opts.libraryCorpusRoot, { recursive: true });
  const file = path.join(opts.libraryCorpusRoot, 'graph-published.yaml');
  writeFileSync(
    file,
    yaml.dump(
      {
        nodes: nodeIds.map((id) => ({ id, label: id, kind: 'section' })),
        edges: edges.map((e) => ({
          from: e.from,
          to: e.to,
          kind: e.kind,
          weight: e.weight ?? 1,
          evidence: e.evidence,
          confidence: e.confidence,
          library: e.library,
        })),
      },
      DUMP,
    ),
    'utf8',
  );
  const decisionDir = path.join(opts.libraryCorpusRoot, 'decisions');
  mkdirSync(decisionDir, { recursive: true });
  const decisionsFile = path.join(decisionDir, 'graph-publication.yaml');
  dropped.sort(
    (a, b) =>
      a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.reason.localeCompare(b.reason),
  );
  writeFileSync(
    decisionsFile,
    yaml.dump({ library: opts.library, published: edges.length, dropped }, DUMP),
    'utf8',
  );
  return {
    file,
    decisionsFile,
    published: edges.length,
    dropped,
    edges,
  };
}
