// tests/image-expression.test.mjs — the expression contract: ASCII/HTML validators,
// the single fallback synthesizers and the decision tree Mermaid > ASCII > HTML > image.
// Offline: fake vision seams only, no model endpoint.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  ASCII_MAX_COLUMNS,
  ASCII_MAX_LINES,
  ASCII_PROBLEMS,
  EXPRESSION_ORDER,
  EXPRESSION_STEPS,
  HTML_TABLE_PROBLEMS,
  MAX_TABLE_BYTES,
  MAX_TABLE_CELLS,
  MAX_CELL_CHARS,
  chooseExpression,
  expressionMarkdown,
  normalizeAscii,
  synthesizeAscii,
  synthesizeHtmlTable,
  validateAscii,
  validateHtmlTable,
} from '../src/core/image-expression.mjs';
import { PACKAGE_ROOT } from '../src/config.mjs';
import { loadPrompt } from '../src/core/prompts.mjs';
import { ProviderError } from '../src/core/providers.mjs';

const PROMPTS_DIR = path.join(PACKAGE_ROOT, 'prompts');
const ASCII_PROMPT = await loadPrompt(PROMPTS_DIR, 's4-image-ascii');
const HTML_PROMPT = await loadPrompt(PROMPTS_DIR, 's4-image-html-table');

const VALID_TABLE = '<table><thead><tr><th>Name</th><th>Qty</th></tr></thead><tbody><tr><td>bolt</td><td>4</td></tr></tbody></table>';

const VALID_BOX = [
  '┌───────────┐',
  '│ READY     │',
  '├───────────┤',
  '│ > run     │',
  '└───────────┘',
].join('\n');

const CONTEXT = {
  assetId: `asset-${'a'.repeat(64)}`,
  file: 'media/screen.png',
  format: 'png',
  assetKind: 'flow',
  text: 'a terminal screenshot',
};

/** A scriptable vision seam: the script returns text or an Error to throw. */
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

/** An asset entry with only the fields the tree reads. */
function makeAsset(overrides = {}) {
  return {
    assetId: `asset-${'a'.repeat(64)}`,
    file: 'media/screen.png',
    classification: 'flow',
    action: 'converted',
    ...overrides,
  };
}

// --- ASCII validator ------------------------------------------------------

test('ASCII: a box drawing passes and records lines/columns', () => {
  const result = validateAscii(VALID_BOX);
  assert.equal(result.ok, true);
  assert.equal(result.reason, null);
  assert.equal(result.lines, 5);
  assert.equal(result.columns, 13);
});

test('ASCII: the column bound is enforced on a real string, not just the constant', () => {
  const atLimit = `┌${'─'.repeat(ASCII_MAX_COLUMNS - 2)}┐\n└${'─'.repeat(ASCII_MAX_COLUMNS - 2)}┘`;
  assert.equal(validateAscii(atLimit).ok, true, 'exactly the limit passes');
  assert.equal(Math.max(...atLimit.split('\n').map((line) => [...line].length)), ASCII_MAX_COLUMNS);
  const overLimit = `┌${'─'.repeat(ASCII_MAX_COLUMNS - 1)}┐\n└${'─'.repeat(ASCII_MAX_COLUMNS - 1)}┘`;
  const result = validateAscii(overLimit);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'too-wide');
  assert.match(result.detail, /line 1: 121 columns/);
});

test('ASCII: the line bound is enforced on a real string', () => {
  const line = '│──│';
  assert.equal(validateAscii(Array(ASCII_MAX_LINES).fill(line).join('\n')).ok, true, 'exactly the limit passes');
  const result = validateAscii(Array(ASCII_MAX_LINES + 1).fill(line).join('\n'));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'too-many-lines');
});

// A compact sample of the allowed box set for the charset test.
const ASCII_BOX_SAMPLE = '─│┌┐└┘├┤┬┴┼━┃┏┓┗┛┣┫┳┻╋';

test('ASCII: the charset bound rejects non-printable and non-box characters', () => {
  for (const bad of ['é', '\t', '中', '\u0007']) {
    const result = validateAscii(`┌──┐\n│${bad} │\n└──┘`);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.reason, 'bad-character', JSON.stringify(bad));
  }
  // Printable ASCII and every box character are allowed.
  const all = `┌─┐\n│${ASCII_BOX_SAMPLE}│\n└─┘`;
  assert.equal(validateAscii(all).ok, true);
});

test('ASCII: plain prose and a single box line are not a diagram', () => {
  assert.equal(validateAscii('hello world\nthis is prose').reason, 'not-a-diagram');
  assert.equal(validateAscii('┌───┐\nplain text\nmore text').reason, 'not-a-diagram');
  assert.equal(validateAscii('┌───┐').reason, 'too-few-lines');
  assert.equal(validateAscii('').reason, 'too-few-lines');
});

test('ASCII: normalization keeps indentation and drops trailing blanks', () => {
  assert.equal(normalizeAscii('\n  ┌─┐  \r\n  │x│\r\n  └─┘\n\n'), '  ┌─┐\n  │x│\n  └─┘');
});

test('the ASCII problem set is closed and unique', () => {
  assert.deepEqual([...ASCII_PROBLEMS].sort(), ['bad-character', 'not-a-diagram', 'too-few-lines', 'too-many-lines', 'too-wide']);
});

// --- ASCII synthesis ------------------------------------------------------

test('synthesizeAscii: a valid box drawing is the artifact text and the prompt gets its variables', async () => {
  const vision = fakeVision(() => `\`\`\`text\n${VALID_BOX}\n\`\`\``);
  const result = await synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: {} });
  assert.equal(result.ok, true);
  assert.equal(result.reason, null);
  assert.equal(result.text, VALID_BOX, 'the optional text fence is stripped, the drawing is the artifact text');
  const call = vision.calls[0];
  assert.match(call.userData, /Image kind: flow/);
  assert.match(call.userData, /Max columns: 120/);
  assert.match(call.userData, /a terminal screenshot/);
});

test('synthesizeAscii: the prompt carries exactly the three data variables', () => {
  const names = [...ASCII_PROMPT.userData.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g)].map((match) => match[1]).sort();
  assert.deepEqual(names, ['asset_kind', 'context_text', 'max_columns']);
});

test('synthesizeAscii: a too-wide line is invalid-ascii with the width detail', async () => {
  const vision = fakeVision(() => `┌${'─'.repeat(ASCII_MAX_COLUMNS)}┐\n└${'─'.repeat(ASCII_MAX_COLUMNS)}┘`);
  const result = await synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: {} });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-ascii');
  assert.equal(result.detail.reason, 'too-wide');
});

test('synthesizeAscii: a bad character is invalid-ascii', async () => {
  const vision = fakeVision(() => '┌──┐\n│é │\n└──┘');
  const result = await synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: {} });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-ascii');
  assert.equal(result.detail.reason, 'bad-character');
});

test('synthesizeAscii: a one-line answer is invalid-ascii', async () => {
  const vision = fakeVision(() => '┌──┐');
  const result = await synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: {} });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-ascii');
  assert.equal(result.detail.reason, 'too-few-lines');
});

test('synthesizeAscii: a provider error is recorded, never thrown', async () => {
  const vision = fakeVision(() => new ProviderError('conn', 'vision endpoint down'));
  const result = await synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: {} });
  assert.deepEqual(result, { ok: false, text: '', reason: 'provider-error' });
});

test('synthesizeAscii: an empty answer is empty-output', async () => {
  for (const answer of ['', '   \n  ', null]) {
    const vision = fakeVision(() => answer);
    const result = await synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: {} });
    assert.equal(result.ok, false, String(answer));
    assert.equal(result.reason, 'empty-output', String(answer));
  }
});

test('synthesizeAscii: the column cap is a config seam bounded by the contract', async () => {
  const vision = fakeVision(() => VALID_BOX);
  await synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: { maxColumns: 80 } });
  assert.match(vision.calls[0].userData, /Max columns: 80/);
  for (const maxColumns of [0, ASCII_MAX_COLUMNS + 1, 12.5, '80']) {
    await assert.rejects(
      synthesizeAscii({ context: CONTEXT, vision, prompt: ASCII_PROMPT, config: { maxColumns } }),
      RangeError,
      String(maxColumns),
    );
  }
});

// --- Inline HTML table validator -----------------------------------------

test('HTML: a plain table with cells passes and records rows/cells', () => {
  const result = validateHtmlTable(VALID_TABLE);
  assert.equal(result.ok, true);
  assert.equal(result.reason, null);
  assert.equal(result.rows, 2);
  assert.equal(result.cells, 4);
  assert.equal(validateHtmlTable('<table><tr><td colspan="2" rowspan="3" class="num">x</td></tr></table>').ok, true);
});

test('HTML: a non-table root is rejected', () => {
  for (const html of ['<pre>x</pre>', '<div><table><tr><td>x</td></tr></table></div>', 'plain text']) {
    const result = validateHtmlTable(html);
    assert.equal(result.ok, false, html);
    assert.equal(result.reason, 'not-table-root', html);
  }
});

test('HTML: a tag outside the allow-list is rejected', () => {
  for (const html of [
    '<table><tr><td><div>x</div></td></tr></table>',
    '<table><tr><td><script>alert(1)</script></td></tr></table>',
    '<table><tr><td><style>td{color:red}</style></td></tr></table>',
    '<table><tr><td><table><tr><td>x</td></tr></table></td></tr></table>',
  ]) {
    const result = validateHtmlTable(html);
    assert.equal(result.ok, false, html);
    assert.equal(result.reason, 'disallowed-tag', html);
  }
});

test('HTML: unbalanced tags are rejected', () => {
  for (const html of [
    '<table><tr><td>x</td></tr>',
    '<table><tr><td>x</tr></table>',
    '<table></td><tr><td>x</td></tr></table>',
    '<table><tr><td>x</td></tr></table></table>',
  ]) {
    const result = validateHtmlTable(html);
    assert.equal(result.ok, false, html);
    assert.equal(result.reason, 'unbalanced', html);
  }
});

test('HTML: style and on* attributes are rejected; only cell attributes are allowed', () => {
  for (const html of [
    '<table><tr><td style="color:red">x</td></tr></table>',
    '<table><tr><td onclick="steal()">x</td></tr></table>',
    '<table class="wide"><tr><td>x</td></tr></table>',
    '<table><tr><th onmouseover="x">h</th></tr></table>',
  ]) {
    const result = validateHtmlTable(html);
    assert.equal(result.ok, false, html);
    assert.equal(result.reason, 'disallowed-attribute', html);
  }
});

test('HTML: a table without a row is rejected', () => {
  assert.equal(validateHtmlTable('<table><tbody></tbody></table>').reason, 'no-rows');
  assert.equal(validateHtmlTable('').reason, 'empty');
});

test('HTML: the cell, per-cell and total-size caps are enforced', () => {
  const manyCells = `<table>${'<tr><td>x</td></tr>'.repeat(MAX_TABLE_CELLS + 1)}</table>`;
  const cells = validateHtmlTable(manyCells);
  assert.equal(cells.ok, false);
  assert.equal(cells.reason, 'too-many-cells');

  const bigCell = `<table><tr><td>${'a'.repeat(MAX_CELL_CHARS + 1)}</td></tr></table>`;
  const cell = validateHtmlTable(bigCell);
  assert.equal(cell.ok, false);
  assert.equal(cell.reason, 'cell-too-large');

  const huge = `<table><tr><td>${'a'.repeat(MAX_TABLE_BYTES)}</td></tr></table>`;
  const size = validateHtmlTable(huge);
  assert.equal(size.ok, false);
  assert.equal(size.reason, 'too-large');

  // Non-vacuity: one under each cap still passes.
  assert.equal(validateHtmlTable(`<table><tr><td>${'a'.repeat(MAX_CELL_CHARS)}</td></tr></table>`).ok, true);
});

test('the HTML problem set is closed and unique', () => {
  assert.equal(HTML_TABLE_PROBLEMS.length, new Set(HTML_TABLE_PROBLEMS).size);
  assert.deepEqual([...HTML_TABLE_PROBLEMS].sort(), [
    'cell-too-large', 'disallowed-attribute', 'disallowed-tag', 'empty', 'malformed',
    'no-rows', 'not-table-root', 'too-large', 'too-many-cells', 'unbalanced',
  ]);
});

// --- HTML table synthesis -------------------------------------------------

test('synthesizeHtmlTable: a valid table is returned and the prompt gets its variables', async () => {
  const vision = fakeVision(() => `  ${VALID_TABLE}  `);
  const result = await synthesizeHtmlTable({ context: CONTEXT, vision, prompt: HTML_PROMPT, config: {} });
  assert.equal(result.ok, true);
  assert.equal(result.reason, null);
  assert.equal(result.html, VALID_TABLE);
  const call = vision.calls[0];
  assert.match(call.userData, /Image kind: flow/);
  assert.match(call.userData, /a terminal screenshot/);
  assert.deepEqual(
    [...HTML_PROMPT.userData.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g)].map((match) => match[1]).sort(),
    ['asset_kind', 'context_text'],
  );
});

test('synthesizeHtmlTable: provider error, empty answer and invalid table are recorded, never thrown', async () => {
  const provider = fakeVision(() => new ProviderError('timeout', 'timed out'));
  assert.deepEqual(
    await synthesizeHtmlTable({ context: CONTEXT, vision: provider, prompt: HTML_PROMPT, config: {} }),
    { ok: false, html: '', reason: 'provider-error' },
  );
  const empty = fakeVision(() => '   ');
  assert.equal((await synthesizeHtmlTable({ context: CONTEXT, vision: empty, prompt: HTML_PROMPT, config: {} })).reason, 'empty-output');
  const invalid = fakeVision(() => '<table><tr><td style="x">x</td></tr></table>');
  const result = await synthesizeHtmlTable({ context: CONTEXT, vision: invalid, prompt: HTML_PROMPT, config: {} });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-html');
  assert.equal(result.detail.reason, 'disallowed-attribute');
});

// --- Decision tree --------------------------------------------------------

/**
 * Recording synthesizer fakes. Each returns the scripted result; a script that
 * returns nothing falls back to a deterministic failure.
 */
function treeFakes({ mermaid, ascii, html } = {}) {
  const calls = [];
  const wrap = (step, script, fallback) => async (args) => {
    calls.push({ step, args });
    return script ? script(args, calls.length) : fallback;
  };
  return {
    calls,
    synthesizeMermaid: wrap('mermaid', mermaid, { ok: false, reason: 'invalid-after-repair' }),
    synthesizeAscii: wrap('ascii', ascii, { ok: false, reason: 'invalid-ascii' }),
    synthesizeHtmlTable: wrap('html', html, { ok: false, reason: 'invalid-html' }),
  };
}

const neverCalled = () => { throw new Error('this synthesizer must not be called'); };

test('the expression contract is one ordered tree and a closed attempt vocabulary', () => {
  assert.deepEqual(EXPRESSION_ORDER, ['mermaid', 'ascii', 'html', 'image']);
  assert.equal(EXPRESSION_STEPS.length, new Set(EXPRESSION_STEPS).size);
  assert.deepEqual([...EXPRESSION_STEPS].sort(), [
    'ascii-failed', 'ascii-ok', 'html-failed', 'html-ok', 'image-kept', 'mermaid-failed', 'mermaid-ok',
  ]);
});

test('tree: a valid Mermaid wins and the later synthesizers are never called', async () => {
  const fakes = treeFakes({
    mermaid: () => ({ ok: true, code: 'flowchart TD\n  A --> B', type: 'flowchart' }),
    ascii: neverCalled,
    html: neverCalled,
  });
  const outcome = await chooseExpression({ asset: makeAsset(), ...fakes });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, 'mermaid');
  assert.deepEqual(outcome.attempts, [{ step: 'mermaid', ok: true, reason: 'mermaid-ok' }]);
  assert.deepEqual(outcome.artifact, { kind: 'mermaid', target: `images/converted/${makeAsset().assetId}.mmd` });
  assert.deepEqual(fakes.calls.map((call) => call.step), ['mermaid']);
});

test('tree: a failed Mermaid falls through to a valid ASCII', async () => {
  const fakes = treeFakes({
    mermaid: () => ({ ok: false, reason: 'invalid-after-repair' }),
    ascii: () => ({ ok: true, text: VALID_BOX }),
    html: neverCalled,
  });
  const outcome = await chooseExpression({ asset: makeAsset(), ...fakes });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, 'ascii');
  assert.deepEqual(outcome.attempts.map((attempt) => attempt.reason), ['mermaid-failed', 'ascii-ok']);
  assert.deepEqual(outcome.artifact, { kind: 'ascii', target: `images/converted/${makeAsset().assetId}.txt` });
  const md = expressionMarkdown(outcome, 'media/screen.png');
  assert.match(md, /^```text\n/);
  assert.match(md, /\n```\n\n\[source image\]\(media\/screen\.png\)$/);
});

test('tree: a table asset tries Mermaid first with the ER hint and accepts an ER diagram', async () => {
  const fakes = treeFakes({
    mermaid: () => ({ ok: true, code: 'erDiagram\n  A ||--o{ B : has', type: 'er' }),
    ascii: neverCalled,
    html: neverCalled,
  });
  const outcome = await chooseExpression({ asset: makeAsset({ classification: 'table' }), ...fakes });
  assert.equal(outcome.kind, 'mermaid');
  assert.equal(fakes.calls[0].step, 'mermaid', 'Mermaid is attempted first for a table');
  assert.equal(fakes.calls[0].args.diagramTypeHint, 'erDiagram');
});

test('tree: a valid but wrong diagram type cannot win over a table or form', async () => {
  const wrong = [
    ['sequenceDiagram\n  A->>B: x', 'sequence'],
    ['flowchart TD\n  A --> B', 'flowchart'],
  ];
  for (const classification of ['table', 'form']) {
    for (const [code, type] of wrong) {
      const fakes = treeFakes({
        mermaid: () => ({ ok: true, code, type }),
        ascii: () => ({ ok: true, text: VALID_BOX }),
        html: neverCalled,
      });
      const outcome = await chooseExpression({ asset: makeAsset({ classification }), ...fakes });
      assert.equal(outcome.kind, 'ascii', `${classification} ${type}`);
      assert.deepEqual(outcome.attempts.map((attempt) => attempt.reason), ['mermaid-failed', 'ascii-ok']);
    }
  }
});

test('tree: all expressions failing keeps the image with the source link and one expression-failed reason', async () => {
  const fakes = treeFakes({
    mermaid: () => ({ ok: false, reason: 'provider-error' }),
    ascii: () => ({ ok: true, text: 'plain prose' }),
    html: () => ({ ok: false, reason: 'invalid-html' }),
  });
  const outcome = await chooseExpression({ asset: makeAsset(), ...fakes });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.kind, 'image');
  assert.equal(outcome.artifact, null);
  assert.equal(outcome.reason, 'expression-failed');
  assert.deepEqual(outcome.attempts, [
    { step: 'mermaid', ok: false, reason: 'mermaid-failed' },
    { step: 'ascii', ok: false, reason: 'ascii-failed' },
    { step: 'html', ok: false, reason: 'html-failed' },
    { step: 'image', ok: true, reason: 'image-kept' },
  ]);
  assert.ok(outcome.attempts.every((attempt) => EXPRESSION_STEPS.includes(attempt.reason)));
  assert.equal(expressionMarkdown(outcome, 'media/screen.png'), '![](media/screen.png)');
});

test('tree: a photo is the image only and synthesis is never called', async () => {
  const fakes = treeFakes({ mermaid: neverCalled, ascii: neverCalled, html: neverCalled });
  const outcome = await chooseExpression({ asset: makeAsset({ classification: 'photo', action: 'kept' }), ...fakes });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, 'image');
  assert.equal(outcome.artifact, null);
  assert.deepEqual(outcome.attempts, [{ step: 'image', ok: true, reason: 'image-kept' }]);
  assert.deepEqual(fakes.calls, []);
});

test('tree: an unknown-class review keeps the image (the triage item is separate) and a removed logo has no expression', async () => {
  const review = await chooseExpression({
    asset: makeAsset({ classification: 'unknown', action: 'review' }),
    synthesizeMermaid: neverCalled,
    synthesizeAscii: neverCalled,
    synthesizeHtmlTable: neverCalled,
  });
  assert.equal(review.kind, 'image');
  assert.equal(review.reason, null);
  assert.equal(expressionMarkdown(review, 'media/logo.png'), '![](media/logo.png)');

  const removed = await chooseExpression({
    asset: makeAsset({ classification: 'logo', action: 'removed' }),
    synthesizeMermaid: neverCalled,
    synthesizeAscii: neverCalled,
    synthesizeHtmlTable: neverCalled,
  });
  assert.equal(removed.kind, null);
  assert.deepEqual(removed.attempts, []);
  assert.equal(expressionMarkdown(removed, 'media/logo.png'), '');
});

test('tree: inline HTML is inserted raw with the source link after it', async () => {
  const fakes = treeFakes({
    mermaid: () => ({ ok: false, reason: 'invalid-after-repair' }),
    ascii: () => ({ ok: false, reason: 'invalid-ascii' }),
    html: () => ({ ok: true, html: VALID_TABLE }),
  });
  const outcome = await chooseExpression({ asset: makeAsset({ classification: 'table' }), ...fakes });
  assert.equal(outcome.kind, 'html');
  assert.equal(outcome.text, VALID_TABLE);
  assert.deepEqual(outcome.artifact, { kind: 'html-table', target: `images/converted/${makeAsset().assetId}.html` });
  const md = expressionMarkdown(outcome, 'media/screen.png');
  assert.equal(md, `${VALID_TABLE}\n\n[source image](media/screen.png)`);
  assert.equal(md.startsWith('<table>'), true, 'the table stays raw so it renders');
});

test('tree: the Mermaid flow/diagram hint is passed and the asset id is required', async () => {
  const seen = [];
  const fakes = treeFakes({ mermaid: (args) => { seen.push(args.diagramTypeHint); return { ok: true, code: 'flowchart TD\n  A --> B', type: 'flowchart' }; } });
  await chooseExpression({ asset: makeAsset({ classification: 'flow' }), ...fakes });
  await chooseExpression({ asset: makeAsset({ classification: 'diagram' }), ...fakes });
  assert.deepEqual(seen, ['flowchart', null]);
  await assert.rejects(chooseExpression({ asset: { classification: 'flow' } }), TypeError);
});
