// tests/image-triage.test.mjs — the image-triage contract (offline, fake vision only).
//
// Covers the closed class set, the layered disposition table, the confidence
// floor, every deterministic fallback (and their precedence), the invalid
// answer path, the review workitem and full-file determinism.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dump as dumpYaml } from 'js-yaml';

import {
  ASSET_ACTIONS,
  DISPOSITION_FIELDS,
  assetIdFromLocator,
  dispositionOf,
  emptyDisposition,
} from '../src/core/asset-registry.mjs';
import { ConfigError } from '../src/config.mjs';
import { ProviderError } from '../src/core/providers.mjs';
import {
  BASE_DISPOSITION,
  CLASSES,
  DISPOSITION_ACTIONS,
  DISPOSITIONS,
  FALLBACK_CONFIDENCE,
  SMALL_ASSET_BYTES,
  TRIAGE_REASONS,
  TRIAGE_WORKITEM_GENERATOR,
  confidenceFloor,
  dispositionFor,
  fallbackFor,
  originOf,
  triageAsset,
  triageRegistry,
  workitemEntry,
} from '../src/core/image-triage.mjs';

const BIG = SMALL_ASSET_BYTES;
const yamlOf = (value) => dumpYaml(value, { lineWidth: -1, noRefs: true });

function makeEntry({ seed = 'a', file = 'media/a.png', bytes = BIG, seq = 1, assetRef = null } = {}) {
  return {
    assetId: assetIdFromLocator(`doc:test/${seed}`),
    shortId: null,
    file,
    aliases: [],
    origin: null,
    bytes,
    sha256: null,
    format: 'png',
    role: 'image',
    page: null,
    refs: 1,
    seq,
    'asset-ref': assetRef,
    classification: null,
    action: null,
    converted: null,
    verification: { status: 'verified', confidence: null, notes: '' },
  };
}

function makeRegistry(entries) {
  return {
    doc: 'doc',
    source: 'sample.pdf',
    'source-format': 'pdf',
    images: entries,
    discarded: [],
    stats: {},
  };
}

const answer = (text) => async () => ({ text });
const classify = (cls, confidence = 0.9) => answer(`classification: ${cls}\nconfidence: ${confidence}\nrationale: ${cls}`);
const providerFails = () => async () => { throw new ProviderError('conn', 'vision endpoint down'); };

// --- contract constants ---------------------------------------------------

test('the class set is closed and every class has exactly one base disposition', () => {
  assert.deepEqual(CLASSES, ['diagram', 'table', 'form', 'flow', 'photo', 'logo', 'decorative', 'unknown']);
  assert.equal(new Set(CLASSES).size, CLASSES.length);
  assert.deepEqual(Object.keys(BASE_DISPOSITION).sort(), [...CLASSES].sort());
  for (const cls of CLASSES) assert.ok(DISPOSITIONS.includes(BASE_DISPOSITION[cls]), cls);
  assert.deepEqual(BASE_DISPOSITION, {
    diagram: 'convert', table: 'convert', form: 'convert', flow: 'convert',
    photo: 'keep', logo: 'remove', decorative: 'remove', unknown: 'review',
  });
  assert.deepEqual(DISPOSITION_ACTIONS, { convert: 'converted', keep: 'kept', remove: 'removed', review: 'review' });
  assert.ok(ASSET_ACTIONS.includes('review'), 'the review action is in the registry closed set');
  assert.ok(DISPOSITION_FIELDS.includes('review'), 'the review counter is in the disposition closed set');
  assert.equal(emptyDisposition().review, 0);
});

test('the floor defaults to 0.5 and the fallback confidences are fixed', () => {
  assert.equal(confidenceFloor({}), 0.5);
  assert.equal(confidenceFloor({ images: {} }), 0.5);
  assert.equal(confidenceFloor({ images: { confidence_floor: 0.7 } }), 0.7);
  assert.deepEqual(FALLBACK_CONFIDENCE, { svg: 0.4, emf: 0.2, wmf: 0.2, small: 0.3, default: 0.1 });
  assert.equal(TRIAGE_REASONS.length, new Set(TRIAGE_REASONS).size);
  assert.deepEqual([...TRIAGE_REASONS].sort(), [
    'dangling-mismatch', 'dangling-ref', 'default-fallback', 'emf-fallback', 'empty-output',
    'export-failed', 'expression-failed', 'invalid-answer', 'low-confidence', 'mermaid-invalid',
    'provider-error', 'provider-unavailable', 'registry-problem', 'small-fallback', 'svg-fallback',
    'textify-failed', 'undispositioned', 'unknown-class', 'unsupported-ref', 'unsupported-type',
  ]);
});

test('the disposition table layers config over the base; an overlap is a ConfigError', () => {
  assert.equal(dispositionFor('table', {}), 'convert');
  assert.equal(dispositionFor('diagram', { images: { convert_classes: ['diagram'] } }), 'convert');
  assert.equal(dispositionFor('photo', { images: { remove_classes: ['photo'] } }), 'remove');
  assert.equal(dispositionFor('table', { images: { convert_classes: ['diagram'] } }), 'convert', 'base entries survive');
  assert.throws(
    () => dispositionFor('logo', { images: { convert_classes: ['logo'], remove_classes: ['logo'] } }),
    (error) => error instanceof ConfigError
      && error.message === 'images.convert_classes and remove_classes overlap: logo',
  );
});

test('origin is the extension of file or asset-ref, whichever exists', () => {
  assert.equal(originOf({ file: 'media/a.PNG' }), 'png');
  assert.equal(originOf({ file: null, 'asset-ref': 'images/assets/img-001.svg' }), 'svg');
  assert.equal(originOf({}), 'unknown');
});

// --- every class ----------------------------------------------------------

for (const cls of CLASSES) {
  test(`class ${cls}: base disposition applies and is recorded`, async () => {
    const entry = makeEntry({ seed: cls });
    const registry = makeRegistry([entry]);
    const { workitem, summary } = await triageRegistry({
      registry,
      launched: [entry.assetId],
      vision: classify(cls),
      config: {},
    });
    const disposition = BASE_DISPOSITION[cls];
    assert.equal(entry.classification, cls);
    assert.equal(entry.action, DISPOSITION_ACTIONS[disposition]);
    assert.equal(summary.byClass[cls], 1);
    assert.equal(summary.byAction[DISPOSITION_ACTIONS[disposition]], 1);
    if (disposition === 'review') {
      assert.equal(entry.verification.status, 'unclassified');
      assert.equal(workitem.entries.length, 1);
      assert.equal(workitem.entries[0].reason, 'unknown-class');
      assert.equal(workitem.entries[0].kind, 'triage');
      assert.equal(workitem.generatedBy, TRIAGE_WORKITEM_GENERATOR);
    } else {
      assert.equal(workitem, null);
    }
    if (disposition === 'remove') {
      assert.deepEqual(registry.discarded.map((item) => item.assetId), [entry.assetId]);
    } else {
      assert.deepEqual(registry.discarded, []);
    }
  });
}

test('a pipeline reason is recorded with kind pipeline; an unknown reason throws', () => {
  const item = workitemEntry({ assetId: 'asset-' + 'a'.repeat(64), file: 'images/assets/img-001.png', reason: 'mermaid-invalid', kind: 'pipeline' });
  assert.deepEqual(item, {
    assetId: `asset-${'a'.repeat(64)}`,
    file: 'images/assets/img-001.png',
    guess: null,
    confidence: null,
    reason: 'mermaid-invalid',
    kind: 'pipeline',
  });
  assert.equal(workitemEntry({ assetId: 'asset-' + 'a'.repeat(64), file: 'x', reason: 'provider-error' }).kind, 'triage');
  assert.throws(() => workitemEntry({ assetId: 'a', file: 'x', reason: 'not-a-reason' }), /unknown triage reason/);
});

// --- confidence floor -----------------------------------------------------

test('a below-floor answer keeps its classification but is never applied', async () => {
  const entry = makeEntry({ seed: 'floor', file: 'media/floor.png' });
  const registry = makeRegistry([entry]);
  const { workitem, summary } = await triageRegistry({
    registry,
    launched: [entry.assetId],
    vision: classify('table', 0.3),
    config: {},
  });

  assert.equal(entry.classification, 'table', 'the guessed class is kept');
  assert.equal(entry.action, 'review');
  assert.equal(entry.verification.status, 'unclassified');
  assert.equal(entry.verification.confidence, 0.3);
  const counted = dispositionOf(registry);
  assert.equal(counted.unclassified, 0, 'classification exists, so the unclassified counter stays 0');
  assert.equal(counted.review, 1, 'the review counter records it instead');
  assert.equal(counted.byClass.table, 1);
  assert.equal(summary.review, 1);
  assert.equal(workitem.entries[0].reason, 'low-confidence');
  assert.equal(workitem.entries[0].guess, 'table');
  assert.equal(workitem.entries[0].confidence, 0.3);
});

// --- invalid answers ------------------------------------------------------

test('an answer outside the class set is unknown + invalid-answer, never a neighbour', async () => {
  for (const text of [
    'classification: chart\nconfidence: 0.9',
    'classification: TABLE\nconfidence: 0.9',
    'not: [valid',
    'just a sentence',
    '',
  ]) {
    const entry = makeEntry({ seed: 'invalid' });
    const registry = makeRegistry([entry]);
    const { workitem } = await triageRegistry({
      registry,
      launched: [entry.assetId],
      vision: answer(text),
      config: {},
    });
    assert.equal(entry.classification, 'unknown', JSON.stringify(text));
    assert.equal(entry.action, 'review');
    assert.equal(entry.verification.status, 'unclassified');
    assert.equal(entry.verification.confidence, 0, 'an invalid answer records confidence 0');
    assert.equal(entry.verification.notes, 'invalid-answer');
    assert.equal(workitem.entries[0].reason, 'invalid-answer');
  }
});

test('a malformed vision payload follows the invalid-answer path instead of throwing', async () => {
  const entry = makeEntry({ seed: 'payload' });
  const registry = makeRegistry([entry]);
  const result = await triageRegistry({
    registry,
    launched: [entry.assetId],
    vision: async () => ({ text: null }),
    config: {},
  });
  assert.equal(entry.classification, 'unknown');
  assert.equal(result.workitem.entries[0].reason, 'invalid-answer');
});

// --- provider failure and deterministic fallbacks -------------------------

test('a provider error records the fallback and a review entry', async () => {
  const entry = makeEntry({ seed: 'down', file: 'media/down.svg', bytes: BIG });
  const registry = makeRegistry([entry]);
  const { workitem, summary } = await triageRegistry({
    registry,
    launched: [entry.assetId],
    vision: providerFails(),
    config: {},
  });

  assert.equal(entry.classification, 'diagram');
  assert.equal(entry.verification.status, 'unclassified');
  assert.equal(entry.verification.confidence, 0.4);
  assert.equal(entry.verification.notes, 'fallback: svg-fallback');
  assert.equal(entry.action, 'converted', 'diagram is a convert class since WI14');
  assert.equal(summary.fallback, 1);
  assert.equal(summary.review, 1);
  assert.equal(workitem.entries[0].reason, 'provider-error', 'the workitem records the provider cause');
  assert.equal(workitem.entries[0].guess, 'diagram');
});

test('an unavailable provider records provider-unavailable', async () => {
  const entry = makeEntry({ seed: 'unavailable' });
  const registry = makeRegistry([entry]);
  const { workitem } = await triageRegistry({ registry, launched: [entry.assetId], vision: undefined, config: {} });
  assert.equal(entry.classification, 'unknown');
  assert.equal(entry.verification.notes, 'fallback: default-fallback');
  assert.equal(workitem.entries[0].reason, 'provider-unavailable');
});

test('fallback precedence: svg > emf/wmf > small bytes > default', () => {
  const origin = { bytes: 10 };
  assert.deepEqual(fallbackFor({ ...origin, file: 'media/x.svg' }), { class: 'diagram', confidence: 0.4, rule: 'svg' });
  assert.deepEqual(fallbackFor({ ...origin, file: 'media/x.emf' }), { class: 'unknown', confidence: 0.2, rule: 'emf' });
  assert.deepEqual(fallbackFor({ ...origin, file: 'media/x.wmf' }), { class: 'unknown', confidence: 0.2, rule: 'emf' });
  assert.deepEqual(fallbackFor({ ...origin, file: 'media/x.png' }), { class: 'decorative', confidence: 0.3, rule: 'small' });
  assert.deepEqual(fallbackFor({ file: 'media/x.png', bytes: BIG }), { class: 'unknown', confidence: 0.1, rule: 'default' });
  // Null/non-finite bytes never match the size rule.
  for (const bytes of [null, undefined, NaN, Infinity, '10']) {
    assert.deepEqual(fallbackFor({ file: 'media/x.png', bytes }), { class: 'unknown', confidence: 0.1, rule: 'default' }, String(bytes));
  }
});

test('a fallback that is applied still gets a review entry, counted in summary.review', async () => {
  const entry = makeEntry({ seed: 'small', file: 'media/small.png', bytes: 10 });
  const registry = makeRegistry([entry]);
  const { workitem, summary } = await triageRegistry({
    registry,
    launched: [entry.assetId],
    vision: providerFails(),
    config: {},
  });
  assert.equal(entry.classification, 'decorative');
  assert.equal(entry.action, 'removed', 'the deterministic rule is applied');
  assert.equal(dispositionOf(registry).review, 0, 'the disposition counter counts action review only');
  assert.equal(summary.review, 1, 'the triage summary counts the workitem entry');
  assert.equal(workitem.entries[0].reason, 'provider-error');
});

// --- config overrides -----------------------------------------------------

test('config overrides convert and remove dispositions', async () => {
  const diagram = makeEntry({ seed: 'diagram', file: 'media/d.svg' });
  const config = { images: { convert_classes: ['diagram'], remove_classes: ['photo'], confidence_floor: 0.5 } };

  await triageRegistry({ registry: makeRegistry([diagram]), launched: [diagram.assetId], vision: classify('diagram'), config });
  assert.equal(diagram.action, 'converted');

  const photo = makeEntry({ seed: 'photo', file: 'media/p.png' });
  await triageRegistry({ registry: makeRegistry([photo]), launched: [photo.assetId], vision: classify('photo'), config });
  assert.equal(photo.action, 'removed');
});

// --- registry-level contract ---------------------------------------------

test('an empty launched set touches nothing and produces no workitem', async () => {
  const entry = makeEntry({ seed: 'untouched' });
  const registry = makeRegistry([entry]);
  const before = yamlOf(registry);
  const { workitem, summary } = await triageRegistry({ registry, launched: [], vision: classify('table'), config: {} });
  assert.equal(workitem, null);
  assert.deepEqual(summary, {
    byClass: Object.fromEntries(CLASSES.map((cls) => [cls, 0])),
    byAction: Object.fromEntries(ASSET_ACTIONS.map((action) => [action, 0])),
    fallback: 0,
    review: 0,
  });
  assert.equal(yamlOf(registry), before);
});

test('a launched id missing from the registry is registry-invalid; duplicates are deduped', async () => {
  const entry = makeEntry({ seed: 'dup' });
  const registry = makeRegistry([entry]);
  await assert.rejects(
    triageRegistry({ registry, launched: [entry.assetId, 'asset-' + 'f'.repeat(64)], vision: classify('table'), config: {} }),
    (error) => error.code === 'registry-invalid',
  );

  const calls = [];
  const vision = async () => { calls.push(1); return { text: 'classification: table\nconfidence: 0.9' }; };
  const { summary } = await triageRegistry({ registry, launched: [entry.assetId, entry.assetId], vision, config: {} });
  assert.equal(calls.length, 1, 'a duplicate id is triaged once');
  assert.equal(summary.byClass.table, 1);
});

test('a non-provider error from the vision seam propagates', async () => {
  const entry = makeEntry({ seed: 'boom' });
  await assert.rejects(
    triageAsset({ entry, vision: async () => { throw new Error('boom'); }, config: {} }),
    /boom/,
  );
});

test('triageAsset returns the recorded outcome shape', async () => {
  const entry = makeEntry({ seed: 'shape' });
  const result = await triageAsset({ entry, vision: classify('flow'), config: {} });
  assert.deepEqual(Object.keys(result).sort(), ['action', 'assetId', 'class', 'confidence', 'notes', 'review', 'status'].sort());
  assert.equal(result.assetId, entry.assetId);
  assert.equal(result.class, 'flow');
  assert.equal(result.action, 'converted');
  assert.equal(result.status, 'classified');
  assert.equal(result.review, null);
});

// --- determinism ----------------------------------------------------------

test('two runs produce byte-identical registry and workitem files', async () => {
  const build = () => makeRegistry([
    makeEntry({ seed: 'one', file: 'media/one.png', bytes: 10 }),
    makeEntry({ seed: 'two', file: 'media/two.svg', bytes: BIG, seq: 2 }),
    makeEntry({ seed: 'three', file: 'media/three.png', bytes: BIG, seq: 3 }),
    makeEntry({ seed: 'four', file: 'media/four.png', bytes: BIG, seq: 4 }),
  ]);
  const vision = async (entry) => {
    if (entry.file.endsWith('two.svg')) throw new ProviderError('timeout', 'timed out');
    if (entry.file.endsWith('three.png')) return { text: 'classification: table\nconfidence: 0.2' };
    if (entry.file.endsWith('four.png')) return { text: 'classification: mystery\nconfidence: 0.9' };
    return { text: 'classification: photo\nconfidence: 0.8' };
  };
  const runOnce = async () => {
    const registry = build();
    const result = await triageRegistry({ registry, launched: registry.images.map((entry) => entry.assetId), vision, config: {} });
    return { registry: yamlOf(registry), workitem: result.workitem === null ? null : yamlOf(result.workitem) };
  };

  const first = await runOnce();
  // Non-vacuity before equality: a null/empty result must not pass as deterministic.
  assert.equal(first.workitem === null, false);
  assert.ok(first.workitem.includes('entries:'), 'the workitem carries entries');
  assert.match(first.registry, /assetId:/);
  const second = await runOnce();
  assert.equal(second.registry, first.registry);
  assert.equal(second.workitem, first.workitem);
  assert.equal(first.registry.split('\n').filter((line) => line.includes('action:')).length, 4);
});
