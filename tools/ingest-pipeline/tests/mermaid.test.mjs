// tests/mermaid.test.mjs — the Mermaid contract: closed type set, real parsing
// validator (fence/empty/multi-diagram/CRLF), and synthesis with one repair retry.
// Offline: the parser is local and the vision provider is a fake.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  MERMAID_TYPES,
  MERMAID_TYPE_ALIASES,
  MERMAID_TYPE_LABELS,
  MERMAID_REVIEW_REASONS,
  SYNTHESIS_REASONS,
  detectMermaidType,
  normalizeMermaidCode,
  normalizeMermaidType,
  synthesizeMermaid,
  validateMermaid,
} from '../src/core/mermaid.mjs';
import { ConfigError, PACKAGE_ROOT } from '../src/config.mjs';
import { loadPrompt } from '../src/core/prompts.mjs';
import { ProviderError } from '../src/core/providers.mjs';

// One valid sample per required type.
const VALID = {
  flowchart: 'flowchart TD\n  A[Start] --> B{Decision}\n  B -->|yes| C[End]',
  sequenceDiagram: 'sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi',
  classDiagram: 'classDiagram\n  class Animal {\n    +String name\n    +eat()\n  }\n  Animal <|-- Dog',
  erDiagram: 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE-ITEM : contains',
  'stateDiagram-v2': 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Running: start\n  Running --> [*]',
  mindmap: 'mindmap\n  root((mindmap))\n    Origins\n      Long history\n    Research\n      On effectiveness',
};

// One body-level invalid sample per type: the first line is a valid type
// header and the body is broken, so a structural first-line check cannot pass.
const INVALID = {
  flowchart: 'flowchart TD\n  A --> B\n  B --> ',
  sequenceDiagram: 'sequenceDiagram\n  Alice->>Bob: Hello\n  Bob->>: missing target',
  classDiagram: 'classDiagram\n  class Animal {\n    +String name\n  }\n  Animal <|-- ',
  erDiagram: 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ : broken',
  'stateDiagram-v2': 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> : broken',
  mindmap: 'mindmap\n  root((mindmap))\n    A[',
};

test('the type set is the closed six and aliases only map graph and stateDiagram', () => {
  assert.deepEqual([...MERMAID_TYPES], [
    'flowchart', 'sequenceDiagram', 'classDiagram', 'erDiagram', 'stateDiagram-v2', 'mindmap',
  ]);
  assert.deepEqual(MERMAID_TYPE_ALIASES, { graph: 'flowchart', stateDiagram: 'stateDiagram-v2' });
  assert.deepEqual(MERMAID_TYPE_LABELS, {
    flowchart: 'flowchart', sequenceDiagram: 'sequence', classDiagram: 'class', erDiagram: 'er', 'stateDiagram-v2': 'state', mindmap: 'mindmap',
  });
  assert.equal(normalizeMermaidType('graph'), 'flowchart');
  assert.equal(normalizeMermaidType('stateDiagram'), 'stateDiagram-v2');
  assert.equal(normalizeMermaidType('gantt'), null);
});

test('every required type has a valid sample that parses', async () => {
  for (const type of MERMAID_TYPES) {
    const result = await validateMermaid(VALID[type]);
    assert.equal(result.ok, true, type);
    assert.deepEqual(result.errors, [], type);
    assert.equal(result.type, MERMAID_TYPE_LABELS[type], type);
  }
});

test('every required type has a body-level invalid sample rejected after line 1', async () => {
  for (const type of MERMAID_TYPES) {
    const sample = INVALID[type];
    // Non-vacuity: the first line alone is a supported header.
    const detected = detectMermaidType(sample);
    assert.equal(detected.supported, true, `${type} first line`);
    assert.equal(detected.canonical, type, `${type} first line`);
    const result = await validateMermaid(sample);
    assert.equal(result.ok, false, type);
    assert.equal(result.type, MERMAID_TYPE_LABELS[type], type);
    assert.ok(result.errors.length >= 1, type);
    assert.equal(typeof result.errors[0].message, 'string');
    assert.ok(result.errors[0].line > 1, `${type}: the parser reports the broken body line, got ${result.errors[0].line}`);
  }
});

test('an empty string is rejected without throwing', async () => {
  for (const value of ['', '   \n\t ', null, undefined]) {
    const result = await validateMermaid(value);
    assert.equal(result.ok, false, String(value));
    assert.equal(result.type, null);
    assert.equal(result.errors[0].line, 1);
  }
});

test('an optional mermaid or flow fence is stripped before validation', async () => {
  const code = 'flowchart TD\n  A --> B';
  assert.equal(normalizeMermaidCode(`\`\`\`mermaid\n${code}\n\`\`\``), code);
  assert.equal(normalizeMermaidCode(`\`\`\`flow\n${code}\n\`\`\``), code);
  assert.equal(normalizeMermaidCode(`\`\`\`mermaid\n${code}\n\`\`\`\n`), code);
  assert.equal((await validateMermaid(`\`\`\`mermaid\n${code}\n\`\`\``)).ok, true);
  assert.equal((await validateMermaid('```mermaid\n\n```')).ok, false, 'an empty fenced block is still empty');
  // A fence without its closing line is not silently half-stripped.
  assert.equal(normalizeMermaidCode('```mermaid\nflowchart TD\n  A --> B'), '```mermaid\nflowchart TD\n  A --> B');
});

test('two diagrams in one string are rejected at the second header', async () => {
  const result = await validateMermaid('flowchart TD\n  A --> B\n\nsequenceDiagram\n  Alice->>Bob: Hi');
  assert.equal(result.ok, false);
  assert.equal(result.type, 'flowchart');
  assert.equal(result.errors[0].line, 4);
  assert.match(result.errors[0].message, /multiple diagrams/);
  // A header with a direction is the same shape.
  assert.equal((await validateMermaid('flowchart TD\n  A --> B\n\nmindmap')).ok, false);
});

test('an unknown first-line type is unsupported, not parsed', async () => {
  const result = await validateMermaid('gantt\n  title A');
  assert.equal(result.ok, false);
  assert.equal(result.type, 'gantt');
  assert.equal(result.errors[0].line, 1);
  assert.match(result.errors[0].message, /unsupported diagram type: gantt/);
});

test('CRLF input and the two aliases validate like their canonical forms', async () => {
  const crlf = await validateMermaid('flowchart TD\r\n  A --> B\r\n');
  assert.equal(crlf.ok, true);
  assert.equal(crlf.type, 'flowchart');
  const graph = await validateMermaid('graph LR\n  A --> B');
  assert.equal(graph.ok, true);
  assert.equal(graph.type, 'flowchart');
  const state = await validateMermaid('stateDiagram\n  [*] --> A');
  assert.equal(state.ok, true);
  assert.equal(state.type, 'state');
});

// --- synthesis with one repair retry -------------------------------------

const PROMPTS_DIR = path.join(PACKAGE_ROOT, 'prompts');
const PROMPTS = {
  synthesize: await loadPrompt(PROMPTS_DIR, 's4-mermaid-synthesize'),
  repair: await loadPrompt(PROMPTS_DIR, 's4-mermaid-repair'),
};
const CONTEXT = {
  assetId: `asset-${'a'.repeat(64)}`,
  file: 'media/diagram.png',
  format: 'png',
  assetKind: 'flow',
  text: 'surrounding document text',
};
const CONFIG = { maxAttempts: 2, diagramTypeHint: 'flowchart' };

/** A scriptable vision seam: the script returns a text answer or an Error to throw. */
function fakeVision(script) {
  const calls = [];
  return {
    calls,
    async complete(call) {
      calls.push(call);
      const reply = script(call, calls.length);
      if (reply instanceof Error) throw reply;
      return { text: reply };
    },
  };
}

const isRepairCall = (call) => call.userData.includes('Previous code:');

test('a valid first answer is never repaired: exactly one provider call', async () => {
  const vision = fakeVision(() => VALID.flowchart);
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });

  assert.deepEqual(result, {
    ok: true, code: VALID.flowchart, type: 'flowchart', attempts: 1, errors: [], reason: null,
  });
  assert.equal(vision.calls.length, 1);
  assert.equal(vision.calls.some(isRepairCall), false, 'the repair prompt is never rendered');
  const call = vision.calls[0];
  assert.deepEqual(Object.keys(call).sort(), ['name', 'system', 'userData', 'userPrefix']);
  assert.match(call.userData, /surrounding document text/);
  assert.match(call.userData, /Image kind: flow/);
  assert.match(call.userData, /Diagram type hint: flowchart/);
});

test('an invalid first answer gets one repair carrying the parser errors', async () => {
  const vision = fakeVision((call, n) => (n === 1 ? INVALID.flowchart : VALID.flowchart));
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });

  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.equal(result.code, VALID.flowchart);
  assert.equal(vision.calls.length, 2);
  const repair = vision.calls[1];
  assert.equal(isRepairCall(repair), true);
  assert.match(repair.userData, /flowchart TD/);
  assert.match(repair.userData, /line 3: Expected a node id/);
  assert.match(repair.userData, /Diagram type hint: flowchart/);
});

test('every type repairs from its body-level invalid sample', async () => {
  for (const type of MERMAID_TYPES) {
    const vision = fakeVision((call, n) => (n === 1 ? INVALID[type] : VALID[type]));
    const result = await synthesizeMermaid({
      context: { ...CONTEXT, assetKind: type },
      vision,
      prompts: PROMPTS,
      config: { maxAttempts: 2, diagramTypeHint: null },
    });
    assert.equal(result.ok, true, type);
    assert.equal(result.attempts, 2, type);
    assert.equal(vision.calls.length, 2, type);
    assert.equal(vision.calls[0].userData.includes('Previous code:'), false, type);
  }
});

test('invalid twice records invalid-after-repair with the parser errors and no code', async () => {
  const vision = fakeVision(() => INVALID.flowchart);
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });

  assert.equal(result.ok, false);
  assert.equal(result.code, null);
  assert.equal(result.reason, 'invalid-after-repair');
  assert.equal(result.attempts, 2);
  assert.equal(result.type, 'flowchart');
  assert.ok(result.errors.length >= 1);
  assert.ok(result.errors[0].line > 1);
  assert.equal(MERMAID_REVIEW_REASONS[result.reason], 'mermaid-invalid');
});

test('a provider error is recorded, never thrown, and stops before the repair', async () => {
  const vision = fakeVision(() => new ProviderError('conn', 'vision endpoint down'));
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });

  assert.equal(result.ok, false);
  assert.equal(result.code, null);
  assert.equal(result.reason, 'provider-error');
  assert.equal(result.attempts, 1);
  assert.equal(vision.calls.length, 1);
  assert.equal(MERMAID_REVIEW_REASONS[result.reason], 'provider-error');
});

test('the second attempt outcome wins over the first (repair provider error)', async () => {
  const vision = fakeVision((call, n) => (n === 1 ? INVALID.flowchart : new ProviderError('timeout', 'timed out')));
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });
  assert.equal(result.reason, 'provider-error');
  assert.equal(result.attempts, 2);
});

test('unsupported-type is recorded with no code and mapped to its S4 review reason', async () => {
  const vision = fakeVision(() => 'gantt\n  title A');
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });

  assert.equal(result.ok, false);
  assert.equal(result.code, null);
  assert.equal(result.reason, 'unsupported-type');
  assert.equal(result.attempts, 2);
  assert.equal(MERMAID_REVIEW_REASONS[result.reason], 'unsupported-type');
  // The same first-attempt reason still gets its one repair.
  const repaired = fakeVision((call, n) => (n === 1 ? 'gantt\n  title A' : VALID.flowchart));
  const ok = await synthesizeMermaid({ context: CONTEXT, vision: repaired, prompts: PROMPTS, config: CONFIG });
  assert.equal(ok.ok, true);
  assert.equal(ok.attempts, 2);
});

test('empty-output is recorded with no code and mapped to its S4 review reason', async () => {
  const vision = fakeVision(() => '   \n ');
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });

  assert.equal(result.ok, false);
  assert.equal(result.code, null);
  assert.equal(result.reason, 'empty-output');
  assert.equal(result.attempts, 2);
  assert.equal(MERMAID_REVIEW_REASONS[result.reason], 'empty-output');
  const repaired = fakeVision((call, n) => (n === 1 ? '' : VALID.flowchart));
  const ok = await synthesizeMermaid({ context: CONTEXT, vision: repaired, prompts: PROMPTS, config: CONFIG });
  assert.equal(ok.ok, true);
  assert.equal(ok.attempts, 2);
});

test('the reason set is closed and every reason maps to one review reason', () => {
  assert.deepEqual([...SYNTHESIS_REASONS].sort(), [
    'empty-output', 'invalid-after-repair', 'provider-error', 'unsupported-type',
  ]);
  assert.deepEqual(Object.keys(MERMAID_REVIEW_REASONS).sort(), [...SYNTHESIS_REASONS].sort());
  assert.deepEqual(Object.values(MERMAID_REVIEW_REASONS).sort(), [
    'empty-output', 'mermaid-invalid', 'provider-error', 'unsupported-type',
  ]);
});

test('a node id equal to a type keyword is not read as a second diagram', async () => {
  const code = 'flowchart TD\n  A --> B\n\n  sequenceDiagram --> C';
  const result = await validateMermaid(code);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('configuration cannot widen the retry policy: maxAttempts must be 2', async () => {
  const vision = fakeVision(() => VALID.flowchart);
  for (const maxAttempts of [1, 3, 0, undefined, '2']) {
    await assert.rejects(
      synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: { maxAttempts } }),
      (error) => error instanceof ConfigError && /config-invalid/.test(error.message),
      String(maxAttempts),
    );
  }
  assert.equal(vision.calls.length, 0, 'an invalid config is rejected before any provider call');
});

test('the diagram type hint is passed through to both prompts', async () => {
  const vision = fakeVision((call, n) => (n === 1 ? INVALID.flowchart : VALID.mindmap));
  await synthesizeMermaid({
    context: CONTEXT, vision, prompts: PROMPTS, config: { maxAttempts: 2, diagramTypeHint: 'mindmap' },
  });
  assert.match(vision.calls[0].userData, /Diagram type hint: mindmap/);
  assert.match(vision.calls[1].userData, /Diagram type hint: mindmap/);
  const noHint = fakeVision(() => VALID.flowchart);
  await synthesizeMermaid({ context: CONTEXT, vision: noHint, prompts: PROMPTS, config: { maxAttempts: 2 } });
  assert.match(noHint.calls[0].userData, /Diagram type hint: \(none\)/);
});

test('the synthesized payload is the exact normalized code written to the artifact', async () => {
  const vision = fakeVision(() => `\`\`\`mermaid\n  ${VALID.flowchart}  \n\`\`\``);
  const result = await synthesizeMermaid({ context: CONTEXT, vision, prompts: PROMPTS, config: CONFIG });
  assert.equal(result.ok, true);
  assert.equal(result.code, VALID.flowchart, 'fence stripped and trimmed');
  assert.ok(result.code.startsWith('flowchart'), 'the payload starts with the type keyword');
});
