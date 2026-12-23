// tests/structure-reconstruct.test.mjs — the shared AI outline reconstruction contract:
// flat detection per family (exclusion first), the page-model-parameterized validator,
// markdown section sampling and the outline.ai.yaml preparation (gating, quarantine,
// degradation). Fake providers only: no model endpoint, no PDF tooling.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import { OUTLINE_AI_SOURCES, outlineFromMarkdown } from '../src/core/conversion-workdir.mjs';
import {
  FLAT_MIN_ENTRIES,
  PAGE_HINTS,
  RECONSTRUCT_OUTLINE_SOURCE,
  RECONSTRUCT_REASONS,
  STRUCTURE_SOURCES,
  aiOutlineDocument,
  flatMinEntries,
  isFlatSource,
  markdownSectionsText,
  prepareAiOutline,
  readAiOutline,
  reconstructOutlineFromMarkdown,
  structureSourceAllowsReconstruction,
  untilReachesS1,
  validateReconstructedEntries,
} from '../src/core/structure-reconstruct.mjs';

const AI_ANSWER = '```yaml\nentries:\n  - title: Introduction\n    depth: 1\n  - title: Usage\n    depth: 2\n```';

function makeConfig({ structure = {}, ...rest } = {}) {
  return {
    models: { classifier: {}, arbiter: {} },
    images: {},
    pipeline: { structure: { source: 'auto', ...structure }, ...rest },
  };
}

function outlineDoc(entries) {
  return {
    target: 'md',
    source: 'source.md',
    'outline-source': 'markdown-headings',
    'total-pages': 0,
    'page-model': 'none',
    entries,
    stats: {
      entries: entries.length,
      'max-depth': entries.reduce((max, entry) => Math.max(max, entry.depth), 0),
      'unresolved-pages': entries.length,
    },
  };
}

/** One workdir with canonical full.md + outline.yaml (S0 already done). */
async function makeWorkdir(t, {
  format = 'md',
  markdown = '# Only\n\nbody\n',
  entries = null,
  config = makeConfig(),
  providers = null,
} = {}) {
  const ctx = await makeCtx({
    providers: providers ?? fakeProviders({ replies: { complete: AI_ANSWER } }),
    config,
    input: `source.${format}`,
  });
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), markdown, 'utf8');
  await writeYamlFile(path.join(ctx.outDir, 'outline.yaml'), outlineDoc(entries ?? outlineFromMarkdown(markdown, { target: 'md', source: 'source.md' }).entries));
  return ctx;
}

const at = (ctx, ...segments) => path.join(ctx.outDir, ...segments);

// --- contract constants ----------------------------------------------------

test('the reconstruction contract constants are pinned', () => {
  assert.equal(FLAT_MIN_ENTRIES, 3);
  assert.equal(RECONSTRUCT_OUTLINE_SOURCE, 'ai-reconstruct-markdown');
  assert.deepEqual(OUTLINE_AI_SOURCES, [RECONSTRUCT_OUTLINE_SOURCE]);
  assert.deepEqual(PAGE_HINTS, {
    pdf: 'page numbers are authoritative; order by page',
    none: 'no page numbers; list sections in document order',
  });
  assert.deepEqual(STRUCTURE_SOURCES, ['outline', 'auto', 'toc-regex', 'ai-reconstruct']);
  assert.equal(new Set(RECONSTRUCT_REASONS).size, RECONSTRUCT_REASONS.length, 'no duplicate reason');
  for (const reason of ['reconstructed', 'provider-error', 'empty-answer', 'malformed-answer', 'invalid-ai-outline-quarantined']) {
    assert.ok(RECONSTRUCT_REASONS.includes(reason), reason);
  }
});

// --- flat detection --------------------------------------------------------

test('isFlatSource excludes spreadsheet and presentation before counting', () => {
  for (const format of ['xlsx', 'xls', 'ods', 'pptx', 'odp', 'ppt']) {
    assert.equal(isFlatSource({ format, entries: [], config: makeConfig() }), false, `${format} is never flat`);
    assert.equal(
      isFlatSource({ format, entries: [], config: makeConfig({ structure: { 'flat-min-entries': 99 } }) }),
      false,
      `${format} stays non-flat even under a huge threshold`,
    );
  }
  for (const format of ['docx', 'doc', 'odt', 'rtf', 'md']) {
    assert.equal(isFlatSource({ format, entries: [], config: makeConfig() }), true, format);
    assert.equal(isFlatSource({ format, entries: [{}, {}], config: makeConfig() }), true, `${format} under 3`);
    assert.equal(isFlatSource({ format, entries: [{}, {}, {}], config: makeConfig() }), false, `${format} at 3`);
  }
  assert.equal(isFlatSource({ format: 'pdf', entries: [] }), false, 'a PDF has no markdown reconstruction');
  assert.equal(isFlatSource({ format: 'html', entries: [] }), false, 'the refused html has no family');
});

test('flatMinEntries reads the config threshold and falls back on junk', () => {
  assert.equal(flatMinEntries({}), FLAT_MIN_ENTRIES);
  assert.equal(flatMinEntries(makeConfig({ structure: { 'flat-min-entries': 5 } })), 5);
  assert.equal(flatMinEntries(makeConfig({ structure: { 'flat-min-entries': 'nope' } })), FLAT_MIN_ENTRIES);
  assert.equal(isFlatSource({ format: 'md', entries: [{}, {}], config: makeConfig({ structure: { 'flat-min-entries': 2 } }) }), false);
});

test('structureSourceAllowsReconstruction is total over the enum', () => {
  assert.deepEqual(STRUCTURE_SOURCES.map(structureSourceAllowsReconstruction), [false, true, false, true]);
  assert.equal(structureSourceAllowsReconstruction('unknown-value'), false, 'an unknown value behaves like the outline default');
  assert.equal(structureSourceAllowsReconstruction(), false);
});

test('untilReachesS1 accepts short and full stage names, null is a full run', () => {
  assert.equal(untilReachesS1(null), true);
  assert.equal(untilReachesS1(undefined), true);
  assert.equal(untilReachesS1('S0'), false);
  assert.equal(untilReachesS1('S0-structure-source'), false);
  assert.equal(untilReachesS1('S1'), true);
  assert.equal(untilReachesS1('S1-classify'), true);
  assert.equal(untilReachesS1('S3'), true);
});

// --- sampling --------------------------------------------------------------

test('markdownSectionsText windows the head as labelled section blocks', () => {
  const text = `${'a'.repeat(10)}${'b'.repeat(10)}${'c'.repeat(10)}`;
  assert.equal(
    markdownSectionsText(text, { sections: 3, charsPerSection: 10 }),
    '--- section 1 ---\naaaaaaaaaa\n\n--- section 2 ---\nbbbbbbbbbb\n\n--- section 3 ---\ncccccccccc',
  );
  assert.equal(markdownSectionsText('short', { sections: 5, charsPerSection: 100 }), '--- section 1 ---\nshort');
  assert.equal(markdownSectionsText(text, { sections: 0 }), '');
  assert.equal(markdownSectionsText('', { sections: 3, charsPerSection: 10 }), '');
  const windowed = markdownSectionsText(text, { sections: 2, charsPerSection: 10 });
  assert.equal(windowed.includes('ccc'), false, 'the bytes past the window are never sent');
});

// --- validator -------------------------------------------------------------

test('page mode pdf keeps S0 behavior: page clamp/sort, depth clamp, title+page dedupe', () => {
  const raw = [
    { title: 'Beta', depth: 1, page: 3 },
    { title: 'Alpha', depth: 2, page: 1 },
    { title: 'Alpha', depth: 2, page: 1 },
    { title: 'No Page', depth: 1 },
    { title: 'Late', depth: 99, page: 99 },
    { title: 'xy', depth: 1, page: 1 },
  ];
  assert.deepEqual(
    validateReconstructedEntries(raw, { pageMode: 'pdf', pageCount: 10 }).map((entry) => [entry.title, entry.depth, entry.page]),
    [['Alpha', 2, 1], ['Beta', 1, 3], ['Late', 6, 10]],
  );
});

test('page mode none keeps document order, nulls every page and dedupes by title', () => {
  const raw = [
    { title: 'Beta', depth: 2 },
    { title: 'Alpha', depth: 9, page: 7 },
    { title: 'beta', depth: 1 },
    { title: 'A', depth: 1 },
  ];
  assert.deepEqual(validateReconstructedEntries(raw, { pageMode: 'none' }), [
    { title: 'Beta', depth: 2, page: null },
    { title: 'Alpha', depth: 6, page: null },
  ]);
  assert.throws(() => validateReconstructedEntries([], { pageMode: 'pages' }), /unknown page mode/);
});

// --- markdown reconstruction ----------------------------------------------

test('reconstructOutlineFromMarkdown samples labelled sections and returns page-less entries', async (t) => {
  const calls = [];
  const providers = fakeProviders({
    replies: { complete: AI_ANSWER },
    onCall: (name, call) => calls.push({ name, call }),
  });
  const ctx = await makeWorkdir(t, { providers, markdown: '# Only\n\nbody\n' });

  const result = await reconstructOutlineFromMarkdown({ ctx, md: '# Only\n\nbody\n' });

  assert.equal(result.source, RECONSTRUCT_OUTLINE_SOURCE);
  assert.equal(result.reason, 'reconstructed');
  assert.deepEqual(result.entries, [
    { title: 'Introduction', depth: 1, page: null },
    { title: 'Usage', depth: 2, page: null },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'summarizer.complete');
  assert.match(calls[0].call.userData, /--- section 1 ---/);
  assert.match(calls[0].call.userData, /Page hint: no page numbers; list sections in document order/);
});

test('reconstructOutlineFromMarkdown degrades on a malformed, empty or failed answer', async (t) => {
  const cases = [
    ['malformed scalar', 'I cannot see any structure.', null, 'malformed-answer'],
    ['missing entries', 'title: Introduction', null, 'malformed-answer'],
    ['empty entries', 'entries: []', null, 'empty-answer'],
    ['provider error', null, new Error('endpoint down'), 'provider-error'],
  ];
  for (const [label, reply, failure, reason] of cases) {
    const providers = fakeProviders({
      replies: { complete: reply ?? AI_ANSWER },
      throwOn: failure ? { complete: failure } : null,
    });
    const ctx = await makeWorkdir(t, { providers });
    const result = await reconstructOutlineFromMarkdown({ ctx, md: '# Only\n\nbody\n' });
    assert.equal(result.reason, reason, label);
    assert.deepEqual(result.entries, [], label);
    assert.equal(result.source, RECONSTRUCT_OUTLINE_SOURCE, label);
  }
});

test('reconstructOutlineFromMarkdown dedupes and clamps the model answer', async (t) => {
  const ctx = await makeWorkdir(t, {
    providers: fakeProviders({
      replies: {
        complete: [
          'entries:',
          '  - {title: Repeated, depth: 9}',
          '  - {title: repeated, depth: 1}',
          '  - {title: Deep, depth: 0}',
          '  - {title: "  Trimmed  ", depth: 3}',
        ].join('\n'),
      },
    }),
  });
  const result = await reconstructOutlineFromMarkdown({ ctx, md: '# Only\n' });
  assert.deepEqual(result.entries, [
    { title: 'Repeated', depth: 6, page: null },
    { title: 'Deep', depth: 1, page: null },
    { title: 'Trimmed', depth: 3, page: null },
  ]);
});

// --- outline.ai.yaml preparation -----------------------------------------

test('prepareAiOutline reconstructs a flat prose source into outline.ai.yaml', async (t) => {
  const ctx = await makeWorkdir(t, { markdown: '# Only\n\nbody\n' });

  const result = await prepareAiOutline({ ctx, format: 'md', until: null });

  assert.equal(result.status, 'reconstructed');
  const ai = await readYamlFile(at(ctx, 'outline.ai.yaml'));
  assert.equal(ai['outline-source'], RECONSTRUCT_OUTLINE_SOURCE);
  assert.equal(ai['total-pages'], 0);
  assert.equal(ai['page-model'], 'none');
  assert.equal(ai.source, 'source.md');
  assert.equal(ai.stats['unresolved-pages'], ai.entries.length);
  const decision = await readYamlFile(at(ctx, 'decisions', 'structure-reconstruct.yaml'));
  assert.equal(decision.id, 'structure-reconstruct');
  assert.equal(decision.detail.action, 'reconstruct');
  assert.equal(decision.detail.reason, 'reconstructed');
  assert.equal(decision.detail.flat, true);
  assert.equal(decision.detail.until, null);
});

test('prepareAiOutline skips a non-flat source, a pre-S1 run and a pinned outline source', async (t) => {
  const cases = [
    ['non-flat', { entries: [{ title: 'a', depth: 1 }, { title: 'b', depth: 1 }, { title: 'c', depth: 1 }] }, null, 'not-flat'],
    ['until S0', {}, 'S0', 'until-before-s1'],
    ['source outline', { config: makeConfig({ structure: { source: 'outline' } }) }, null, 'structure-source-outline'],
    ['source toc-regex', { config: makeConfig({ structure: { source: 'toc-regex' } }) }, null, 'structure-source-outline'],
  ];
  for (const [label, options, until, reason] of cases) {
    const calls = [];
    const ctx = await makeWorkdir(t, {
      ...options,
      providers: fakeProviders({ replies: { complete: AI_ANSWER }, onCall: () => calls.push(label) }),
    });
    const result = await prepareAiOutline({ ctx, format: 'md', until });
    assert.equal(result.status, 'skipped', label);
    assert.equal(calls.length, 0, `${label}: no model call`);
    assert.equal(existsSync(at(ctx, 'outline.ai.yaml')), false, label);
    const decision = await readYamlFile(at(ctx, 'decisions', 'structure-reconstruct.yaml'));
    assert.equal(decision.detail.reason, reason, label);
  }
});

test('prepareAiOutline keeps a valid outline.ai.yaml without calling the model', async (t) => {
  const calls = [];
  const ctx = await makeWorkdir(t, {
    providers: fakeProviders({ replies: { complete: AI_ANSWER }, onCall: () => calls.push('call') }),
  });
  await writeYamlFile(at(ctx, 'outline.ai.yaml'), aiOutlineDocument({
    entries: [{ title: 'Kept', depth: 1, page: null }],
    source: 'source.md',
  }));

  const result = await prepareAiOutline({ ctx, format: 'md' });

  assert.equal(result.status, 'present');
  assert.equal(calls.length, 0);
  assert.equal((await readAiOutline(ctx.outDir)).status, 'valid');
  const decision = await readYamlFile(at(ctx, 'decisions', 'structure-reconstruct.yaml'));
  assert.equal(decision.detail.reason, 'ai-outline-valid');
});

test('prepareAiOutline quarantines an invalid outline.ai.yaml and never writes an empty AI outline', async (t) => {
  const ctx = await makeWorkdir(t, {
    providers: fakeProviders({ replies: { complete: 'entries: []' } }),
  });
  await writeFile(at(ctx, 'outline.ai.yaml'), 'entries: not-a-list\nstats: nope\n', 'utf8');

  const quarantined = await prepareAiOutline({ ctx, format: 'md' });
  assert.equal(quarantined.status, 'quarantined');
  assert.equal(await readFile(at(ctx, 'outline.ai.yaml.invalid'), 'utf8'), 'entries: not-a-list\nstats: nope\n');
  assert.equal(existsSync(at(ctx, 'outline.ai.yaml')), false);

  // The next run reconstructs, and an empty answer still writes no AI outline.
  const degraded = await prepareAiOutline({ ctx, format: 'md' });
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.reason, 'empty-answer');
  assert.equal(existsSync(at(ctx, 'outline.ai.yaml')), false);
  const decision = await readYamlFile(at(ctx, 'decisions', 'structure-reconstruct.yaml'));
  assert.equal(decision.detail.reason, 'empty-answer');
});
