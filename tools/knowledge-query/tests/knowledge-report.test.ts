// tests/knowledge-report.test.ts — M3-WI8 Phase 1: knowledge-report-v1 defensive
// subset validation, per-channel projection (epistemic/channel kept in the body),
// lossless JSON-valued body lines, set-field normalization, and put() idempotence.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openKnowledgeStore } from '../src/knowledge-store.ts';
import {
  CHANNEL_EPISTEMIC,
  EPISTEMIC_CLASSES,
  KNOWLEDGE_REPORT_SCHEMA,
  REPORT_CHANNELS,
  canonicalEntry,
  knowledgeEntryInput,
  parseKnowledgeReport,
} from '../src/knowledge-report.ts';

const CHECK = {
  id: 'P1',
  subject: 'state-machines/demo.fsm.xml',
  verdict: 'FAIL',
  message: 'terminal state unreachable: [A, B]\nsecond line',
  epistemic: 'proved',
  approx: 'exact',
  polarity: 'reach',
  witness: 'initial -> ... -> terminal',
  assumptions: ['graph model: every <state> is reachable from the initial state'],
  scope: 'control',
};

const FACT = {
  id: 'fact-0000000000000001',
  kind: 'coverage',
  subject: 'state-machines/demo.fsm.xml',
  epistemic: 'measured',
  value: { states: 6, order: [3, 1, 3] },
  provenance: 'fsm-check P1 census',
  derivedFrom: ['P1', 'artifact:model', 'P1'],
  state: 'present',
  unit: 'states',
  scope: 'control',
};

const SIGNAL = {
  id: 'signal-0000000000000001',
  kind: 'risk-rank',
  subject: 'state-machines/demo.fsm.xml',
  epistemic: 'heuristic',
  score: 0.8,
  confidence: 0.6,
  reason: 'P1 reachability failure ranks above average risk',
  provenance: 'fsm-check P1',
  suggests: ['review:P1'],
};

const JUDGMENT = {
  id: 'judgment-0000000000000001',
  question: 'Is the P1 reachability failure a real defect?',
  verdict: 'accept',
  epistemic: 'judged',
  actor: 'human:maintainer',
  rationale: 'the witness replays to a terminal state with no outgoing transition',
  inputs: ['fact-0000000000000001'],
  observedAt: '2026-12-21T04:02:00Z',
};

function validReport(
  channels: Partial<Record<(typeof REPORT_CHANNELS)[number], unknown[]>> = {},
): Record<string, unknown> {
  return {
    schema: KNOWLEDGE_REPORT_SCHEMA,
    domain: 'demo',
    checks: [],
    facts: [],
    signals: [],
    judgments: [],
    ...channels,
    summary: {
      checks: { applicable: 0, pass: 0, fail: 0, notApplicable: 0, vacuous: 0 },
      facts: 0,
      signals: 0,
      judgments: 0,
    },
  };
}

function entryOf(channel: (typeof REPORT_CHANNELS)[number], raw: Record<string, unknown>) {
  const parsed = parseKnowledgeReport(validReport({ [channel]: [raw] }));
  assert.ok(parsed.ok);
  const [entry] = parsed.entries;
  if (!entry.ok) throw new Error(`unexpected rejection: ${entry.reason}`);
  return entry.entry;
}

function bodyField(body: string, key: string): string {
  const line = body.split('\n').find((l) => l.startsWith(`${key}: `));
  assert.ok(line, `body has no '${key}:' line:\n${body}`);
  return JSON.parse(line.slice(key.length + 2));
}

void test('constants pin the §4 vocabulary and the channel→class binding', () => {
  assert.equal(KNOWLEDGE_REPORT_SCHEMA, 'knowledge-report-v1');
  assert.deepEqual([...EPISTEMIC_CLASSES], ['proved', 'measured', 'heuristic', 'judged']);
  assert.deepEqual([...REPORT_CHANNELS], ['checks', 'facts', 'signals', 'judgments']);
  assert.deepEqual(CHANNEL_EPISTEMIC, {
    checks: 'proved',
    facts: 'measured',
    signals: 'heuristic',
    judgments: 'judged',
  });
});

void test('valid check/fact/signal/judgment entries project with epistemic + channel preserved', () => {
  const cases = [
    ['checks', CHECK],
    ['facts', FACT],
    ['signals', SIGNAL],
    ['judgments', JUDGMENT],
  ] as const;
  for (const [channel, raw] of cases) {
    const entry = entryOf(channel, raw);
    const input = knowledgeEntryInput(entry, channel, {
      capturedAt: '2026-12-21T00:00:00Z',
      domain: 'demo',
    });
    assert.equal(input.type, 'derived-knowledge');
    assert.equal(input.status, 'accepted');
    assert.deepEqual(input.anchors, []);
    assert.deepEqual(input.links, []);
    assert.equal(input.provenance.sourcePath, 'knowledge-report:demo');
    assert.equal(input.provenance.capturedAt, '2026-12-21T00:00:00Z');
    assert.equal(input.provenance.producer, 'kms:knowledge-report-ingest');
    // the class is object content, not a folded-away field (§5: never re-class on ingest)
    assert.equal(bodyField(input.body, 'epistemic'), raw.epistemic);
    assert.equal(bodyField(input.body, 'channel'), channel);
    assert.equal(bodyField(input.body, 'source-format'), KNOWLEDGE_REPORT_SCHEMA);
  }
});

void test('titles are channel-specific: checks carry no kind, judgments no subject', () => {
  const check = knowledgeEntryInput(entryOf('checks', CHECK), 'checks', {
    capturedAt: 't',
    domain: 'demo',
  });
  assert.equal(check.title, 'checks :: P1 :: state-machines/demo.fsm.xml');
  const fact = knowledgeEntryInput(entryOf('facts', FACT), 'facts', {
    capturedAt: 't',
    domain: 'demo',
  });
  assert.equal(fact.title, 'facts :: coverage :: state-machines/demo.fsm.xml');
  const signal = knowledgeEntryInput(entryOf('signals', SIGNAL), 'signals', {
    capturedAt: 't',
    domain: 'demo',
  });
  assert.equal(signal.title, 'signals :: risk-rank :: state-machines/demo.fsm.xml');
  const judgment = knowledgeEntryInput(entryOf('judgments', JUDGMENT), 'judgments', {
    capturedAt: 't',
    domain: 'demo',
  });
  assert.equal(
    judgment.title,
    'judgments :: Is the P1 reachability failure a real defect? :: human:maintainer',
  );
});

void test('body lines are lossless JSON: free text, commas, colons and newlines round-trip', () => {
  const input = knowledgeEntryInput(entryOf('checks', CHECK), 'checks', {
    capturedAt: 't',
    domain: 'demo',
  });
  assert.equal(bodyField(input.body, 'message'), CHECK.message);
  assert.equal(bodyField(input.body, 'witness'), CHECK.witness);
  assert.deepEqual(bodyField(input.body, 'assumptions'), CHECK.assumptions);
  assert.equal(bodyField(input.body, 'verdict'), 'FAIL');
  // every line follows the single `<key>: <JSON>` rule
  for (const line of input.body.split('\n')) {
    const at = line.indexOf(': ');
    assert.ok(at > 0, `line without ': ' separator: ${line}`);
    assert.doesNotThrow(() => JSON.parse(line.slice(at + 2)), `not JSON: ${line}`);
  }
});

void test('only set-typed arrays are deduped/sorted; assumptions and value arrays keep order', () => {
  const fact = entryOf('facts', FACT);
  const input = knowledgeEntryInput(fact, 'facts', { capturedAt: 't', domain: 'demo' });
  assert.deepEqual(bodyField(input.body, 'derivedFrom'), ['P1', 'artifact:model']);
  assert.deepEqual(bodyField(input.body, 'value'), FACT.value); // [3,1,3] is the measurement
  const check = knowledgeEntryInput(entryOf('checks', CHECK), 'checks', {
    capturedAt: 't',
    domain: 'demo',
  });
  assert.deepEqual(bodyField(check.body, 'assumptions'), CHECK.assumptions); // declaration order
});

void test('value: null and score: 0 are required values, not missing ones (presence, not truthiness)', () => {
  const absent = { ...FACT, value: null, state: 'absent' };
  const zero = { ...SIGNAL, score: 0, confidence: 0 };
  const fact = entryOf('facts', absent);
  const signal = entryOf('signals', zero);
  const factInput = knowledgeEntryInput(fact, 'facts', { capturedAt: 't', domain: 'demo' });
  const signalInput = knowledgeEntryInput(signal, 'signals', { capturedAt: 't', domain: 'demo' });
  assert.equal(bodyField(factInput.body, 'value'), null);
  assert.equal(bodyField(factInput.body, 'state'), 'absent');
  assert.equal(bodyField(signalInput.body, 'score'), 0);
  assert.equal(bodyField(signalInput.body, 'confidence'), 0);
});

void test('report-level failures return {ok:false, reason}: schema, channel, summary', () => {
  const badSchema = parseKnowledgeReport({ ...validReport(), schema: 'check-report-v1' });
  assert.ok(!badSchema.ok);
  assert.match(badSchema.reason, /schema must be 'knowledge-report-v1'/);

  const noChannel: Record<string, unknown> = validReport();
  delete noChannel.signals;
  const missingChannel = parseKnowledgeReport(noChannel);
  assert.ok(!missingChannel.ok);
  assert.match(missingChannel.reason, /channel 'signals' must be an array/);

  const noSummary: Record<string, unknown> = validReport();
  delete noSummary.summary;
  const missingSummary = parseKnowledgeReport(noSummary);
  assert.ok(!missingSummary.ok);
  assert.match(missingSummary.reason, /summary/);

  assert.ok(!parseKnowledgeReport([]).ok);
  assert.ok(!parseKnowledgeReport('nope').ok);
});

void test('entry-level failures are data ({ok:false, reason}), never thrown', () => {
  const parsed = parseKnowledgeReport(
    validReport({
      facts: [
        { ...FACT, epistemic: 'heuristic' }, // class does not match channel
        { ...FACT, id: '' }, // empty id
        { ...FACT, subject: '' }, // empty subject
        { ...FACT, value: undefined, state: 'absent' }, // required value missing
        { ...FACT, derivedFrom: undefined }, // §4.2 required set field missing
        { ...FACT, provenance: undefined }, // §4.2 required field missing
        FACT, // the only valid one
      ],
      signals: [
        { ...SIGNAL, suggests: undefined },
        { ...SIGNAL, score: '0.8' },
      ],
    }),
  );
  assert.ok(parsed.ok);
  const [a, b, c, d, e, f, good, g, h] = parsed.entries;
  assert.ok(!a.ok);
  assert.match(a.reason, /does not match channel 'facts'/);
  assert.equal(a.id, FACT.id);
  assert.ok(!b.ok);
  assert.ok(!c.ok);
  assert.ok(!d.ok);
  assert.match(d.reason, /missing required field 'value'/);
  assert.ok(!e.ok);
  assert.match(e.reason, /missing required field 'derivedFrom'/);
  assert.ok(!f.ok);
  assert.match(f.reason, /missing required field 'provenance'/);
  assert.ok(good.ok);
  assert.ok(!g.ok);
  assert.match(g.reason, /missing required field 'suggests'/);
  assert.ok(!h.ok);
  assert.match(h.reason, /'score' must be a finite number/);
});

void test('unknown epistemic class is rejected with the closed-set reason', () => {
  const parsed = parseKnowledgeReport(
    validReport({ judgments: [{ ...JUDGMENT, epistemic: 'assumed' }] }),
  );
  assert.ok(parsed.ok);
  const [entry] = parsed.entries;
  assert.ok(!entry.ok);
  assert.match(entry.reason, /is not one of proved, measured, heuristic, judged/);
});

void test('entry without a domain needs one at projection time (report domain is the fallback)', () => {
  const noDomain: Record<string, unknown> = validReport({ facts: [FACT] });
  delete noDomain.domain;
  const parsed = parseKnowledgeReport(noDomain);
  assert.ok(parsed.ok);
  assert.equal(parsed.domain, null);
  const entry = parsed.entries[0];
  if (!entry.ok) throw new Error('unreachable');
  assert.throws(
    () => knowledgeEntryInput(entry.entry, 'facts', { capturedAt: 't', domain: '' }),
    /domain must be a non-empty string/,
  );
  const input = knowledgeEntryInput(entry.entry, 'facts', {
    capturedAt: 't',
    domain: 'explicit',
  });
  assert.equal(input.provenance.sourcePath, 'knowledge-report:explicit');
});

void test('put() dedupes: same entry twice is created:false; capturedAt never changes the id', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi8-kr-'));
  const store = openKnowledgeStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
  const entry = entryOf('facts', FACT);
  const first = store.put(
    knowledgeEntryInput(entry, 'facts', { capturedAt: '2026-12-21T00:00:00Z', domain: 'demo' }),
  );
  const second = store.put(
    knowledgeEntryInput(entry, 'facts', { capturedAt: '2026-12-22T09:30:00Z', domain: 'demo' }),
  );
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.object.id, first.object.id);
  assert.equal(second.object.provenance.capturedAt, '2026-12-21T00:00:00Z'); // first write wins
  store.close();
});

void test('different epistemic is different content: fact (measured) and signal (heuristic) both mint', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi8-kr2-'));
  const store = openKnowledgeStore(path.join(dir, 'ko.sqlite'), path.join(dir, 'blobs'));
  const shared = {
    id: 'x',
    subject: 's',
    kind: 'k',
    value: 1,
    score: 1,
    confidence: 1,
    reason: 'r',
    provenance: 'p',
    derivedFrom: [],
    suggests: [],
  };
  const fact = store.put(
    knowledgeEntryInput({ ...shared, epistemic: 'measured' }, 'facts', {
      capturedAt: 't',
      domain: 'demo',
    }),
  );
  const signal = store.put(
    knowledgeEntryInput({ ...shared, epistemic: 'heuristic' }, 'signals', {
      capturedAt: 't',
      domain: 'demo',
    }),
  );
  assert.equal(fact.created, true);
  assert.equal(signal.created, true);
  assert.notEqual(fact.object.id, signal.object.id);
  assert.notEqual(
    canonicalEntry({ ...shared, epistemic: 'measured' }),
    canonicalEntry({ ...shared, epistemic: 'heuristic' }),
  );
  store.close();
});

void test('canonicalEntry is key-order independent (content hash input)', () => {
  const a = { id: 'x', kind: 'k', value: { b: 1, a: [2, 1] } };
  const b = { value: { a: [2, 1], b: 1 }, kind: 'k', id: 'x' };
  assert.equal(canonicalEntry(a), canonicalEntry(b));
  assert.notEqual(canonicalEntry(a), canonicalEntry({ ...a, value: { b: 1, a: [1, 2] } }));
});
