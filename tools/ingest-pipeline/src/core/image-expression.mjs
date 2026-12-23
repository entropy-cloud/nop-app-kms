// src/core/image-expression.mjs — the one expression contract for a triaged image:
// the decision tree Mermaid > ASCII > inline HTML > kept image, the two fallback
// validators and the markdown replacement rule.
//
// The tree is keyed on the WI13 disposition action, never on the class name:
//   convert -> try mermaid, ascii, html in order, then keep the image
//   kept    -> the image only (no synthesis)
//   removed -> no expression at all (the reference is removed)
//   review  -> the image, with the triage layer's own review item
//
// Every step that runs is recorded as one attempt `{step, ok, reason}` whose
// reason is a member of EXPRESSION_STEPS. The first valid expression wins and
// stops the tree; only a fully failed chain returns `reason: 'expression-failed'`
// (S4 then keeps the image and raises one review item).
//
// Artifacts are `.mmd` (`kind: mermaid`), `.txt` (`kind: ascii`) and `.html`
// (`kind: html-table`). A kept image writes no artifact and `converted` stays
// null. The source image link lives in the markdown replacement, never inside
// the artifact: `.mmd` stays exactly the parsed payload, and the ASCII text is
// the artifact itself.
//
// ASCII is a monospace box drawing: bounded lines/columns, printable ASCII plus
// the box-drawing set, and enough box-drawing characters that plain prose cannot
// pass. Inline HTML is a strict table subset: one table root, an allow-listed
// tag set, allow-listed cell attributes, balanced tags and bounded cells/size.

import { isProviderError } from './providers.mjs';
import { renderSegments } from './prompts.mjs';

// --- Decision tree --------------------------------------------------------

/** The one expression order; every convert-class asset walks it. */
export const EXPRESSION_ORDER = Object.freeze(['mermaid', 'ascii', 'html', 'image']);

/** Attempt reasons (closed set). One per step outcome. */
export const EXPRESSION_STEPS = Object.freeze([
  'mermaid-ok',
  'mermaid-failed',
  'ascii-ok',
  'ascii-failed',
  'html-ok',
  'html-failed',
  'image-kept',
]);

/** Artifact kind and extension per expression step (image has none). */
export const EXPRESSION_ARTIFACTS = Object.freeze({
  mermaid: Object.freeze({ kind: 'mermaid', ext: 'mmd' }),
  ascii: Object.freeze({ kind: 'ascii', ext: 'txt' }),
  html: Object.freeze({ kind: 'html-table', ext: 'html' }),
});

/** Mermaid type labels a table/form expression accepts (a wrong diagram loses). */
export const TABLE_MERMAID_TYPES = Object.freeze(['er', 'class']);

// --- ASCII validator ------------------------------------------------------

/** Hard bounds for one ASCII expression. */
export const ASCII_MAX_LINES = 500;
export const ASCII_MAX_COLUMNS = 120;
/** At least two lines and four characters must be box drawing (not prose). */
export const ASCII_MIN_BOX_LINES = 2;
export const ASCII_MIN_BOX_CHARS = 4;

/** Box-drawing characters accepted besides printable ASCII. */
export const ASCII_BOX_CHARS = Object.freeze([
  '─', '│', '┌', '┐', '└', '┘', '├', '┤', '┬', '┴', '┼',
  '━', '┃', '┏', '┓', '┗', '┛', '┣', '┫', '┳', '┻', '╋',
]);

/** ASCII rejection reasons (closed set). */
export const ASCII_PROBLEMS = Object.freeze([
  'too-few-lines', 'too-many-lines', 'too-wide', 'bad-character', 'not-a-diagram',
]);

const BOX_SET = new Set(ASCII_BOX_CHARS);

/**
 * Normalize model output to the artifact text: LF endings, trailing whitespace
 * removed per line, leading/trailing blank lines dropped, indentation kept.
 */
export function normalizeAscii(text) {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/u, ''));
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  // An optional text fence is transport, not drawing (same rule as Mermaid).
  if (lines.length >= 2 && /^```(?:text|ascii|txt)?$/i.test(lines[0].trim()) && lines[lines.length - 1].trim() === '```') {
    lines.shift();
    lines.pop();
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
  }
  return lines.join('\n');
}

/**
 * Validate one ASCII expression.
 * Returns `{ok, reason, detail, lines, columns}`; `reason` is null when ok and a
 * member of ASCII_PROBLEMS otherwise.
 */
export function validateAscii(input) {
  const text = normalizeAscii(input);
  const fail = (reason, detail, extra = {}) => ({ ok: false, reason, detail, lines: extra.lines ?? null, columns: extra.columns ?? null });
  const lines = text === '' ? [] : text.split('\n');
  if (lines.length < 2) return fail('too-few-lines', `${lines.length} line(s)`);
  if (lines.length > ASCII_MAX_LINES) return fail('too-many-lines', `${lines.length} lines`, { lines: lines.length });
  let columns = 0;
  let boxLines = 0;
  let boxChars = 0;
  for (const [index, line] of lines.entries()) {
    const chars = [...line];
    columns = Math.max(columns, chars.length);
    if (chars.length > ASCII_MAX_COLUMNS) {
      return fail('too-wide', `line ${index + 1}: ${chars.length} columns`, { lines: lines.length, columns: chars.length });
    }
    let hasBox = false;
    for (const char of chars) {
      const code = char.codePointAt(0);
      const printable = code >= 0x20 && code <= 0x7e;
      if (!printable && !BOX_SET.has(char)) {
        return fail('bad-character', `line ${index + 1}: ${JSON.stringify(char)}`, { lines: lines.length, columns });
      }
      if (BOX_SET.has(char)) {
        hasBox = true;
        boxChars += 1;
      }
    }
    if (hasBox) boxLines += 1;
  }
  if (boxLines < ASCII_MIN_BOX_LINES || boxChars < ASCII_MIN_BOX_CHARS) {
    return fail('not-a-diagram', `${boxLines} box line(s), ${boxChars} box char(s)`, { lines: lines.length, columns });
  }
  return { ok: true, reason: null, detail: null, lines: lines.length, columns };
}

// --- Inline HTML table validator -----------------------------------------

/** Hard bounds for one inline HTML table expression. */
export const MAX_TABLE_CELLS = 5000;
export const MAX_CELL_CHARS = 10000;
export const MAX_TABLE_BYTES = 1048576;

/** Allow-listed tags for the inline HTML table subset. */
export const HTML_TABLE_TAGS = Object.freeze([
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
]);

/** Allow-listed attributes, only on th/td cells (never style or on*). */
export const HTML_TABLE_ATTRIBUTES = Object.freeze(['colspan', 'rowspan', 'class']);

/** HTML rejection reasons (closed set). */
export const HTML_TABLE_PROBLEMS = Object.freeze([
  'empty', 'too-large', 'not-table-root', 'disallowed-tag', 'unbalanced',
  'disallowed-attribute', 'no-rows', 'too-many-cells', 'cell-too-large', 'malformed',
]);

// One start/end tag: name plus attributes that may contain quoted `>`/`<`.
const TAG_TOKEN = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?)(\/?)>/;

/** Parse an attribute string into `[{name, value}]`; null on malformed input. */
function parseAttributes(raw) {
  const attrs = [];
  let index = 0;
  while (index < raw.length) {
    while (index < raw.length && /\s/.test(raw[index])) index += 1;
    if (index >= raw.length) break;
    const name = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*/.exec(raw.slice(index));
    if (!name) return null;
    index += name[0].length;
    while (index < raw.length && /\s/.test(raw[index])) index += 1;
    if (raw[index] !== '=') {
      attrs.push({ name: name[0].toLowerCase(), value: null });
      continue;
    }
    index += 1;
    while (index < raw.length && /\s/.test(raw[index])) index += 1;
    const quote = raw[index];
    if (quote === '"' || quote === "'") {
      const end = raw.indexOf(quote, index + 1);
      if (end < 0) return null;
      attrs.push({ name: name[0].toLowerCase(), value: raw.slice(index + 1, end) });
      index = end + 1;
    } else {
      const value = /^[^\s"'=<>`]+/.exec(raw.slice(index));
      if (!value) return null;
      attrs.push({ name: name[0].toLowerCase(), value: value[0] });
      index += value[0].length;
    }
  }
  return attrs;
}

/**
 * Validate one inline HTML table.
 * Returns `{ok, reason, detail, rows, cells}`; `reason` is null when ok and a
 * member of HTML_TABLE_PROBLEMS otherwise.
 */
export function validateHtmlTable(input) {
  const html = String(input ?? '').trim();
  const fail = (reason, detail, extra = {}) => ({ ok: false, reason, detail, rows: extra.rows ?? null, cells: extra.cells ?? null });
  if (html === '') return fail('empty', 'no html');
  if (Buffer.byteLength(html, 'utf8') > MAX_TABLE_BYTES) {
    return fail('too-large', `${Buffer.byteLength(html, 'utf8')} bytes`);
  }

  const stack = []; // {name, cell, chars}
  let index = 0;
  let rootSeen = false;
  let rows = 0;
  let cells = 0;

  while (index < html.length) {
    if (html[index] !== '<') {
      const next = html.indexOf('<', index);
      const text = html.slice(index, next < 0 ? html.length : next);
      index = next < 0 ? html.length : next;
      if (stack.length === 0) {
        if (text.trim() !== '') return fail('not-table-root', 'text outside the root table', { rows, cells });
        continue;
      }
      const chars = [...text].length;
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].cell) {
          stack[i].chars += chars;
          break;
        }
      }
      continue;
    }

    const match = TAG_TOKEN.exec(html.slice(index));
    if (!match) return fail('malformed', `unparsable tag at offset ${index}`, { rows, cells });
    const [raw, closing, rawName, rawAttrs, slash] = match;
    const name = rawName.toLowerCase();
    index += raw.length;
    if (!rootSeen && !closing && name !== 'table') return fail('not-table-root', `root is <${name}>`, { rows, cells });
    if (!HTML_TABLE_TAGS.includes(name)) return fail('disallowed-tag', `<${name}>`, { rows, cells });

    if (closing) {
      if (stack.length === 0) return fail('unbalanced', `unexpected </${name}>`, { rows, cells });
      const open = stack.pop();
      if (open.name !== name) return fail('unbalanced', `</${name}> closes <${open.name}>`, { rows, cells });
      if (open.cell && open.chars > MAX_CELL_CHARS) {
        return fail('cell-too-large', `${open.chars} characters in one cell`, { rows, cells });
      }
      continue;
    }

    if (!rootSeen) {
      rootSeen = true;
    } else if (stack.length === 0) {
      return fail('not-table-root', 'content after the root table', { rows, cells });
    } else if (name === 'table') {
      return fail('disallowed-tag', 'nested table', { rows, cells });
    }

    const attrs = String(rawAttrs ?? '');
    const trailingSlash = slash === '/' || /\/\s*$/.test(attrs);
    const parsed = parseAttributes(trailingSlash ? attrs.replace(/\/\s*$/, '') : attrs);
    if (parsed === null) return fail('malformed', `attribute syntax in <${name}>`, { rows, cells });
    for (const attr of parsed) {
      const allowed = (name === 'th' || name === 'td') && HTML_TABLE_ATTRIBUTES.includes(attr.name);
      if (!allowed) return fail('disallowed-attribute', `${attr.name} on <${name}>`, { rows, cells });
    }

    if (name === 'tr') rows += 1;
    if (name === 'th' || name === 'td') {
      if (stack.some((open) => open.cell)) return fail('disallowed-tag', 'nested cell', { rows, cells });
      cells += 1;
      if (cells > MAX_TABLE_CELLS) return fail('too-many-cells', `${cells} cells`, { rows, cells });
    }
    if (trailingSlash) continue;
    stack.push({ name, cell: name === 'th' || name === 'td', chars: 0 });
  }

  if (stack.length) return fail('unbalanced', `unclosed <${stack[stack.length - 1].name}>`, { rows, cells });
  if (!rootSeen) return fail('not-table-root', 'no table element', { rows, cells });
  if (rows === 0) return fail('no-rows', 'the table has no tr', { rows, cells });
  return { ok: true, reason: null, detail: null, rows, cells };
}

// --- Synthesis ------------------------------------------------------------

/** Closed reason set for the ASCII synthesizer. */
export const ASCII_SYNTHESIS_REASONS = Object.freeze(['provider-error', 'empty-output', 'invalid-ascii']);

/** Closed reason set for the inline HTML table synthesizer. */
export const HTML_TABLE_SYNTHESIS_REASONS = Object.freeze(['provider-error', 'empty-output', 'invalid-html']);

function visionCallOf(prompt, variables) {
  const rendered = renderSegments(prompt, variables);
  return {
    name: rendered.name,
    system: rendered.system,
    userPrefix: rendered.userPrefix,
    userData: rendered.userData,
  };
}

/**
 * Synthesize one ASCII box drawing from an image context (single attempt).
 *
 * `context` is `{assetId, file, format, assetKind, text?}`; `vision` is
 * `{complete(call) -> {text}}` and the caller's closure attaches the source
 * image as `images`; `prompt` is the loaded `s4-image-ascii` prompt; `config` is
 * `{maxColumns}` (bounded by ASCII_MAX_COLUMNS).
 *
 * Returns `{ok, text, reason}`; a provider error is recorded, never thrown.
 */
export async function synthesizeAscii({ context = {}, vision, prompt, config = {} } = {}) {
  if (!vision || typeof vision.complete !== 'function') {
    throw new TypeError('ASCII synthesis needs vision.complete(call)');
  }
  if (!prompt) throw new TypeError('ASCII synthesis needs the s4-image-ascii prompt');
  const maxColumns = config?.maxColumns ?? ASCII_MAX_COLUMNS;
  if (!Number.isInteger(maxColumns) || maxColumns < 1 || maxColumns > ASCII_MAX_COLUMNS) {
    throw new RangeError(`ASCII maxColumns must be an integer in 1..${ASCII_MAX_COLUMNS}, got ${maxColumns}`);
  }
  let completion;
  try {
    completion = await vision.complete(visionCallOf(prompt, {
      asset_kind: context.assetKind ?? '',
      context_text: context.text ?? '',
      max_columns: String(maxColumns),
    }));
  } catch (error) {
    if (isProviderError(error)) return { ok: false, text: '', reason: 'provider-error' };
    throw error;
  }
  const text = normalizeAscii(completion?.text);
  if (text === '') return { ok: false, text: '', reason: 'empty-output' };
  const validation = validateAscii(text);
  if (!validation.ok) return { ok: false, text, reason: 'invalid-ascii', detail: validation };
  return { ok: true, text, reason: null };
}

/**
 * Synthesize one inline HTML table from an image context (single attempt).
 *
 * Same seams as synthesizeAscii; `prompt` is the loaded `s4-image-html-table`.
 * Returns `{ok, html, reason}`; a provider error is recorded, never thrown.
 */
export async function synthesizeHtmlTable({ context = {}, vision, prompt, config = {} } = {}) {
  if (!vision || typeof vision.complete !== 'function') {
    throw new TypeError('HTML table synthesis needs vision.complete(call)');
  }
  if (!prompt) throw new TypeError('HTML table synthesis needs the s4-image-html-table prompt');
  // The config seam is accepted for symmetry with the other synthesizers; the
  // HTML bounds are contract constants, not tunables.
  void config;
  let completion;
  try {
    completion = await vision.complete(visionCallOf(prompt, {
      asset_kind: context.assetKind ?? '',
      context_text: context.text ?? '',
    }));
  } catch (error) {
    if (isProviderError(error)) return { ok: false, html: '', reason: 'provider-error' };
    throw error;
  }
  const html = String(completion?.text ?? '').trim();
  if (html === '') return { ok: false, html: '', reason: 'empty-output' };
  const validation = validateHtmlTable(html);
  if (!validation.ok) return { ok: false, html, reason: 'invalid-html', detail: validation };
  return { ok: true, html, reason: null };
}

// --- The tree -------------------------------------------------------------

const isTableForm = (classification) => classification === 'table' || classification === 'form';

function reasonOf(step, ok) {
  // Keeping the image is the only outcome of the last step, so its reason is
  // `image-kept` rather than the generic `image-ok`.
  if (step === 'image') return 'image-kept';
  return `${step}-${ok ? 'ok' : 'failed'}`;
}

function attempt(attempts, step, ok) {
  const reason = reasonOf(step, ok);
  if (!EXPRESSION_STEPS.includes(reason)) throw new Error(`unknown expression step reason ${reason}`);
  attempts.push({ step, ok, reason });
  return ok;
}

function artifactFor(step, assetId) {
  const spec = EXPRESSION_ARTIFACTS[step];
  return { kind: spec.kind, target: `images/converted/${assetId}.${spec.ext}` };
}

function expressed(step, text, assetId, attempts) {
  return {
    ok: true,
    kind: step,
    text,
    artifact: artifactFor(step, assetId),
    attempts,
    reason: null,
  };
}

function imageOutcome(attempts, { ok = true, reason = null } = {}) {
  return { ok, kind: 'image', text: null, artifact: null, attempts, reason };
}

async function mermaidStep(asset, synthesizeMermaid) {
  if (typeof synthesizeMermaid !== 'function') {
    throw new TypeError('chooseExpression needs synthesizeMermaid for convert classes');
  }
  const classification = asset?.classification;
  const diagramTypeHint = classification === 'flow'
    ? 'flowchart'
    : isTableForm(classification) ? 'erDiagram' : null;
  const result = await synthesizeMermaid({ asset, diagramTypeHint });
  if (!result || typeof result !== 'object' || !result.ok) {
    return { ok: false, text: null, reason: result?.reason ?? 'failed' };
  }
  if (isTableForm(classification) && !TABLE_MERMAID_TYPES.includes(result.type)) {
    // A valid but semantically wrong diagram must not win over the real table.
    return { ok: false, text: null, reason: 'wrong-diagram-type', type: result.type ?? null };
  }
  const text = typeof result.code === 'string' ? result.code : '';
  if (text === '') return { ok: false, text: null, reason: 'empty-output' };
  return { ok: true, text, reason: null };
}

async function asciiStep(asset, synthesizeAscii) {
  if (typeof synthesizeAscii !== 'function') {
    throw new TypeError('chooseExpression needs synthesizeAscii for convert classes');
  }
  const result = await synthesizeAscii({ asset });
  if (!result || typeof result !== 'object' || !result.ok) {
    return { ok: false, text: null, reason: result?.reason ?? 'failed' };
  }
  const text = typeof result.text === 'string' ? result.text : '';
  const validation = validateAscii(text);
  if (!validation.ok) return { ok: false, text: null, reason: 'invalid-ascii' };
  return { ok: true, text, reason: null };
}

async function htmlStep(asset, synthesizeHtmlTable) {
  if (typeof synthesizeHtmlTable !== 'function') {
    throw new TypeError('chooseExpression needs synthesizeHtmlTable for convert classes');
  }
  const result = await synthesizeHtmlTable({ asset });
  if (!result || typeof result !== 'object' || !result.ok) {
    return { ok: false, text: null, reason: result?.reason ?? 'failed' };
  }
  const text = typeof result.html === 'string' ? result.html : '';
  const validation = validateHtmlTable(text);
  if (!validation.ok) return { ok: false, text: null, reason: 'invalid-html' };
  return { ok: true, text, reason: null };
}

/** Step name -> runner; the keys are exactly EXPRESSION_ORDER minus `image`. */
const STEP_RUNNERS = Object.freeze({
  mermaid: (asset, fns) => mermaidStep(asset, fns.synthesizeMermaid),
  ascii: (asset, fns) => asciiStep(asset, fns.synthesizeAscii),
  html: (asset, fns) => htmlStep(asset, fns.synthesizeHtmlTable),
});

/**
 * Choose one expression for a triaged asset.
 *
 * `asset` is the registry entry (its `action` selects the branch and its
 * `classification` picks the Mermaid hint/guard). `synthesizeMermaid`,
 * `synthesizeAscii` and `synthesizeHtmlTable` are the caller's bound
 * synthesizers: `synthesizeMermaid({asset, diagramTypeHint})`, `synthesizeAscii({asset})`
 * and `synthesizeHtmlTable({asset})`.
 *
 * Returns `{ok, kind, text, artifact, attempts, reason}`: the first valid result
 * in EXPRESSION_ORDER with every attempt recorded, or the kept image with
 * `reason: 'expression-failed'` when the whole chain failed.
 */
export async function chooseExpression({
  asset,
  synthesizeMermaid,
  synthesizeAscii,
  synthesizeHtmlTable,
} = {}) {
  if (asset === null || typeof asset !== 'object' || typeof asset.assetId !== 'string' || asset.assetId === '') {
    throw new TypeError('chooseExpression needs a registry entry with an assetId');
  }
  const attempts = [];
  const action = asset.action;
  if (action === 'removed') {
    // The reference is removed, so there is nothing to express.
    return { ok: true, kind: null, text: null, artifact: null, attempts, reason: null };
  }
  if (action !== 'converted') {
    // kept (photo) and review (unknown): the image itself is the expression;
    // a review already carries its triage workitem.
    attempt(attempts, 'image', true);
    return imageOutcome(attempts);
  }

  const fns = { synthesizeMermaid, synthesizeAscii, synthesizeHtmlTable };
  for (const step of EXPRESSION_ORDER.filter((name) => name !== 'image')) {
    const result = await STEP_RUNNERS[step](asset, fns);
    if (attempt(attempts, step, Boolean(result?.ok))) {
      return expressed(step, result.text, asset.assetId, attempts);
    }
  }
  attempt(attempts, 'image', true);
  return imageOutcome(attempts, { ok: false, reason: 'expression-failed' });
}

/**
 * The markdown replacement for one expression outcome: a fence around the
 * artifact (mermaid/text) or the raw inline HTML, each followed by the source
 * image link; a kept image is just its link and a removed one is empty.
 */
export function expressionMarkdown(outcome, ref) {
  const link = `[source image](${ref})`;
  switch (outcome?.kind) {
    case 'mermaid':
      return `\`\`\`mermaid\n${outcome.text}\n\`\`\`\n\n${link}`;
    case 'ascii':
      return `\`\`\`text\n${outcome.text}\n\`\`\`\n\n${link}`;
    case 'html':
      return `${outcome.text}\n\n${link}`;
    case 'image':
      return `![](${ref})`;
    default:
      return '';
  }
}
