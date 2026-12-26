// tests/crossrefs.test.ts — WI14/WI15 deterministic cross-reference fixture, publication,
// library-scoped navigation and the seed-budget invariant.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.ts';
import {
  buildCrossrefIndex,
  extractCrossrefs,
  proposedYaml,
  invalidYaml,
  writeProposedArtifacts,
  publishProposals,
  type CrossrefDoc,
  type CrossrefProposal,
} from '../src/crossrefs.ts';
import {
  EDGE_KINDS,
  filterEdgesForLibrary,
  graphNeighbors,
  graphPath,
  graphSeedDocs,
  loadFullGraph,
  loadLibraryGraph,
  loadPublishedGraph,
  mergeGraphs,
  resetGraphCache,
  type GraphEdge,
} from '../src/graph.ts';

const DOC = 'org-a/core-doc';

/** Labeled corpus: each marker has a known target, so precision/recall are measurable. */
const FIXTURE: CrossrefDoc[] = [
  {
    docTarget: DOC,
    chapterFile: '001-overview.md',
    text:
      '## 1 Overview\nThis document describes the fee model. SEE section 3.2 for escalation rates.\n' +
      'Refer to CHAPTER 5 for the roster. APPENDIX A lists the codes.\n',
  },
  {
    docTarget: DOC,
    chapterFile: '003-fees.md',
    text: '## 3.2 Fee escalation\nSee section 4.1 for the cap. (3.2) is the base rule.\n',
  },
  {
    docTarget: DOC,
    chapterFile: '004-caps.md',
    text: '## 4.1 Cap\nREFER TO section 3.2 when the cap is hit.\n',
  },
  {
    docTarget: DOC,
    chapterFile: '005-roster.md',
    text: '## CHAPTER 5 Roster\nSee Appendix A for codes. SECTION 3.2 defines the base.\n',
  },
  {
    docTarget: DOC,
    chapterFile: '006-appendix.md',
    text: '## APPENDIX A Codes\nSee section 4.1 for the cap table.\n',
  },
];

const node = (suffix: string) => `${DOC}#${suffix}`;
const edgeKey = (e: { from: string; to: string; kind: string }) => `${e.from}|${e.to}|${e.kind}`;

/** The eight ground-truth cross-references in FIXTURE (self-references excluded). */
const LABELED = new Set([
  edgeKey({ from: node('001-overview'), to: node('chapter-5'), kind: 'relates-to' }),
  edgeKey({ from: node('001-overview'), to: node('section-3.2'), kind: 'relates-to' }),
  edgeKey({ from: node('appendix-a'), to: node('001-overview'), kind: 'parent-of' }),
  edgeKey({ from: node('section-3.2'), to: node('section-4.1'), kind: 'relates-to' }),
  edgeKey({ from: node('section-4.1'), to: node('section-3.2'), kind: 'relates-to' }),
  edgeKey({ from: node('chapter-5'), to: node('appendix-a'), kind: 'relates-to' }),
  edgeKey({ from: node('section-3.2'), to: node('chapter-5'), kind: 'parent-of' }),
  edgeKey({ from: node('appendix-a'), to: node('section-4.1'), kind: 'relates-to' }),
]);

function extractFixture(): {
  index: ReturnType<typeof buildCrossrefIndex>;
  all: CrossrefProposal[];
} {
  const index = buildCrossrefIndex(FIXTURE);
  const all: CrossrefProposal[] = [];
  for (const doc of FIXTURE)
    all.push(
      ...extractCrossrefs(doc.text, doc.docTarget, { index, chapterFile: doc.chapterFile })
        .proposals,
    );
  return { index, all };
}

function tmp(t: any, prefix: string): string {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

/** Undirected adjacency stores both directions; collapse the duplicate reverse copy. */
const ALL_EDGES = (g: { adj: Map<string, GraphEdge[]> }): GraphEdge[] => [
  ...new Map(
    [...g.adj.values()]
      .flat()
      .map((e) => [`${e.from}|${e.to}|${e.kind}|${e.library ?? ''}`, e] as const),
  ).values(),
];

void test('labeled fixture pins precision >= 0.9 and recall >= 0.8 with no fabricated edges', () => {
  const { index, all } = extractFixture();
  const keys = all.map(edgeKey);
  const tp = keys.filter((k) => LABELED.has(k)).length;
  const precision = keys.length ? tp / keys.length : 0;
  const recall = tp / LABELED.size;
  assert.ok(precision >= 0.9, `precision ${precision} (${JSON.stringify(keys)})`);
  assert.ok(
    recall >= 0.8,
    `recall ${recall} (missing ${JSON.stringify([...LABELED].filter((k) => !keys.includes(k)))})`,
  );
  assert.equal(precision, 1, 'fixture has no false positives');
  assert.equal(recall, 1, 'fixture has no misses');
  for (const e of all) {
    assert.ok(EDGE_KINDS.includes(e.kind), 'no new edge kinds');
    assert.ok(['relates-to', 'parent-of'].includes(e.kind), 'fixed mapping only');
    assert.ok(e.evidence.length > 0, 'marker text is preserved in evidence');
    assert.ok(e.confidence.length > 0, 'confidence names the rule');
    // the referenced node is always an indexed heading id; the referencing node is
    // grounded in the chapter heading or its file stem — nothing guessed either way.
    const indexed = (id: string) =>
      [...index.values()].some((entries) => entries.some((entry) => entry.id === id));
    if (e.kind === 'relates-to') assert.ok(indexed(e.to), `fabricated target ${e.to}`);
    else assert.ok(indexed(e.from), `fabricated target ${e.from}`);
    assert.ok(
      indexed(e.to) ||
        FIXTURE.some((d) => e.to === `${d.docTarget}#${d.chapterFile.replace(/\.md$/, '')}`),
      `fabricated referencing node ${e.to}`,
    );
  }
  assert.ok(all.some((e) => e.evidence === 'SEE section 3.2' && e.confidence === 'see-relates-to'));
  assert.ok(
    all.some((e) => e.evidence === 'Refer to CHAPTER 5' && e.confidence === 'refer-to-relates-to'),
  );
  assert.ok(all.some((e) => e.evidence === 'APPENDIX A' && e.kind === 'parent-of'));
  assert.ok(all.some((e) => e.evidence === 'SECTION 3.2' && e.kind === 'parent-of'));
});

void test('unresolved and ambiguous targets are decisions, never edges; re-runs are byte-identical', (t) => {
  const root = tmp(t, 'kqs-xref-');
  const index = buildCrossrefIndex([
    ...FIXTURE,
    { docTarget: 'lib-a/other', chapterFile: '002.md', text: '## Appendix A Draft\nBody.\n' },
  ]);
  const text = '## 1 Overview\nSEE section 9.9 and APPENDIX A.\n';
  const extraction = extractCrossrefs(text, DOC, { index, chapterFile: '001-overview.md' });
  assert.equal(extraction.proposals.length, 0, 'no guessed target');
  assert.deepEqual(extraction.invalid.map((i) => i.reason).sort(), ['ambiguous', 'unresolved']);
  assert.ok(extraction.invalid.some((i) => i.evidence === 'SEE section 9.9'));
  assert.ok(extraction.invalid.some((i) => i.evidence === 'APPENDIX A'));

  const a = path.join(root, 'doc-a');
  const b = path.join(root, 'doc-b');
  const first = writeProposedArtifacts(a, DOC, extraction);
  const second = writeProposedArtifacts(b, DOC, extraction);
  assert.deepEqual(first, second);
  for (const rel of [first.proposed, first.decisions]) {
    assert.equal(
      readFileSync(path.join(a, rel), 'utf8'),
      readFileSync(path.join(b, rel), 'utf8'),
      `${rel} must be byte-identical on re-run`,
    );
  }
  assert.equal(readFileSync(path.join(a, first.proposed), 'utf8'), proposedYaml(extraction));
  assert.equal(readFileSync(path.join(a, first.decisions), 'utf8'), invalidYaml(extraction, DOC));
  const decisions = readFileSync(path.join(a, first.decisions), 'utf8');
  assert.match(decisions, /reason: unresolved/);
  assert.match(decisions, /reason: ambiguous/);

  // the valid fixture artifact also re-runs byte-identically
  const { all } = extractFixture();
  const valid = { proposals: all, invalid: [] };
  const x = path.join(root, 'valid-x');
  const y = path.join(root, 'valid-y');
  writeProposedArtifacts(x, DOC, valid);
  writeProposedArtifacts(y, DOC, valid);
  assert.equal(
    readFileSync(path.join(x, 'graph-proposed.yaml'), 'utf8'),
    readFileSync(path.join(y, 'graph-proposed.yaml'), 'utf8'),
  );
});

const CURATED = [
  'nodes:',
  "  - {id: 'term:0100', label: '0100', kind: term}",
  "  - {id: 'term:session-a', label: session-a, kind: term}",
  '  - {id: org-a/x/structure/message/m-0100, label: "Signal 0100", kind: structure-type}',
  '  - {id: org-a/x/structure/field/f-token, label: Token, kind: structure-type}',
  'edges:',
  "  - {from: 'term:0100', to: org-a/x/structure/message/m-0100, kind: uses-message, weight: 2}",
  "  - {from: 'term:0100', to: 'term:session-a', kind: co-occurs, weight: 150}",
].join('\n');

void test('publication writes tagged edges loadable by loadFullGraph; library filter hides other libraries', (t) => {
  const root = tmp(t, 'kqs-publish-');
  const corpusA = path.join(root, 'corpus-a');
  const corpusB = path.join(root, 'corpus-b');
  const curatedFile = path.join(root, 'concept-map.yaml');
  writeFileSync(curatedFile, CURATED);

  const { all } = extractFixture();
  const resultA = publishProposals(all, { library: 'lib-a', libraryCorpusRoot: corpusA });
  assert.equal(resultA.published, LABELED.size);
  assert.equal(resultA.dropped.length, 0);
  assert.equal(
    resultA.edges.every((e) => e.library === 'lib-a'),
    true,
  );

  // deterministic re-run: same bytes on disk
  const bytes = readFileSync(resultA.file);
  const decisionBytes = readFileSync(resultA.decisionsFile);
  publishProposals(all, { library: 'lib-a', libraryCorpusRoot: corpusA });
  assert.deepEqual(readFileSync(resultA.file), bytes);
  assert.deepEqual(readFileSync(resultA.decisionsFile), decisionBytes);

  resetGraphCache();
  const published = loadFullGraph(resultA.file);
  assert.ok(published, 'published file is a self-contained graph');
  assert.equal(published.nodes.size, 5);
  // every logical edge is stored in both directions with its library tag
  const rawEdges = [...published.adj.values()].flat();
  assert.equal(rawEdges.length, LABELED.size * 2);
  assert.equal(
    rawEdges.every((e) => e.library === 'lib-a'),
    true,
    'library tag survives loadFullGraph',
  );
  // reversed adjacency keeps the tag too
  const fromTarget = published.adj.get(node('chapter-5')) ?? [];
  assert.ok(fromTarget.length > 0);
  assert.equal(
    fromTarget.every((e) => e.library === 'lib-a'),
    true,
  );
  assert.deepEqual(loadPublishedGraph(corpusA)?.adj.size, published.adj.size);

  // another library's publication + a hand-tagged edge prove the filter both ways
  publishProposals(
    [
      {
        from: 'lib-b/foreign#section-1.1',
        to: 'lib-b/foreign#section-2.2',
        kind: 'parent-of',
        evidence: 'CHAPTER 2',
        confidence: 'chapter-parent-of',
      },
    ],
    { library: 'lib-b', libraryCorpusRoot: corpusB },
  );
  resetGraphCache();
  const curated = loadFullGraph(curatedFile)!;
  const merged = mergeGraphs(curated, loadPublishedGraph(corpusA), loadPublishedGraph(corpusB))!;
  const scopedA = filterEdgesForLibrary(merged, 'lib-a');
  const scopedEdges = ALL_EDGES(scopedA);
  assert.ok(
    scopedEdges.some((e) => e.library === 'lib-a'),
    'own published edges visible',
  );
  assert.ok(
    scopedEdges.some((e) => e.library === undefined),
    'untagged curated edges visible to all',
  );
  assert.equal(
    scopedEdges.some((e) => e.library === 'lib-b'),
    false,
    'other library hidden',
  );

  const libAGraph = loadLibraryGraph(curated, 'lib-a', corpusA)!;
  const nav = graphNeighbors(libAGraph, node('section-3.2'), { depth: 1, kinds: null, limit: 20 });
  assert.ok(nav, 'navigation helper surfaces a published section node');
  assert.equal(
    nav.nodes.some((n) => n.id === node('chapter-5')),
    true,
    'published relates-to edge is navigable',
  );
  const p = graphPath(libAGraph, node('section-3.2'), node('chapter-5'), 4, 1);
  assert.equal(p.found, true);
  assert.equal(p.hops, 1);
  assert.ok(['relates-to', 'parent-of'].includes(p.paths[0].edges[0].kind));
  assert.equal(p.paths[0].edges[0].library, 'lib-a');
});

void test('v1 drops cross-library proposals with a recorded decision reason', (t) => {
  const root = tmp(t, 'kqs-crosslib-');
  const foreign: CrossrefProposal = {
    from: node('section-3.2'),
    to: 'lib-b/foreign#section-1.1',
    kind: 'relates-to',
    evidence: 'SEE section 1.1',
    confidence: 'see-relates-to',
    targetLibrary: 'lib-b',
  };
  const local: CrossrefProposal = {
    from: node('section-3.2'),
    to: node('section-4.1'),
    kind: 'relates-to',
    evidence: 'See section 4.1',
    confidence: 'see-relates-to',
  };
  const result = publishProposals([foreign, local], {
    library: 'lib-a',
    libraryCorpusRoot: root,
    otherLibraryIds: ['lib-b'],
  });
  assert.equal(result.published, 1);
  assert.equal(result.dropped.length, 1);
  assert.match(result.dropped[0].reason, /cross-library/);
  assert.match(result.dropped[0].reason, /lib-b/);
  const decisions = readFileSync(result.decisionsFile, 'utf8');
  assert.match(decisions, /cross-library target/);
  assert.match(decisions, /lib-b/);
  const publishedText = readFileSync(result.file, 'utf8');
  assert.ok(!publishedText.includes('lib-b/foreign'), 'no cross-library edge published');
});

void test('graphSeedDocs is unchanged by publication: published kinds stay outside SEED_EDGE_KINDS', async (t) => {
  const root = tmp(t, 'kqs-seeds-');
  const corpusA = path.join(root, 'corpus-a');
  const curatedFile = path.join(root, 'concept-map.yaml');
  writeFileSync(curatedFile, CURATED);
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      'domain:',
      '  structure:',
      '    enabled: true',
      '  conceptMap:',
      '    enabled: true',
      `    path: ${curatedFile}`,
      '    neighbors: 1',
    ].join('\n'),
  );
  const config = await loadConfig({ userConfig: cfgPath });
  const q = '0100 session-a';
  const before = graphSeedDocs(config, q);
  assert.ok(before.includes('org-a/x/structure/message/m-0100'), JSON.stringify(before));

  const { all } = extractFixture();
  publishProposals(all, { library: 'lib-a', libraryCorpusRoot: corpusA });
  resetGraphCache();
  const merged = loadLibraryGraph(loadFullGraph(curatedFile), 'lib-a', corpusA);
  const after = graphSeedDocs(config, q, 2, merged);
  assert.deepEqual(after, before, 'published relates-to/parent-of never enter the seed budget');
});
