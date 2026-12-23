// src/core/mermaid.mjs — the one Mermaid contract: closed diagram-type set,
// validator, synthesis with one repair retry and the recorded reason set.
//
// Validation is real parsing, not a structural check: `mermaid.parse(code)` runs
// the selected parser (`mermaid` 13.0.0, MIT, DOM-free in Node). The closed set is
// enforced here first, because the parser also understands diagram types this
// pipeline does not support.
//
// The validator never throws on model output: it returns
// `{ok, type, errors: [{line, message}]}`. `code` in the synthesis result is the
// exact normalized payload that was parsed (fence stripped, one diagram, trimmed)
// and is the only text ever written to a `.mmd` artifact.
//
// Synthesis is at most two attempts: the initial answer plus one repair that
// carries the parser errors back. A provider error stops immediately; the second
// attempt's own outcome wins, except a second invalid diagram which is recorded
// as `invalid-after-repair`.

import mermaid from 'mermaid';

import { ConfigError } from '../config.mjs';
import { isProviderError } from './providers.mjs';
import { renderSegments } from './prompts.mjs';

/** Closed diagram-type set (a new type is a contract change). */
export const MERMAID_TYPES = Object.freeze([
  'flowchart',
  'sequenceDiagram',
  'classDiagram',
  'erDiagram',
  'stateDiagram-v2',
  'mindmap',
]);

/** Accepted first-line aliases; every other keyword is unsupported. */
export const MERMAID_TYPE_ALIASES = Object.freeze({
  graph: 'flowchart',
  stateDiagram: 'stateDiagram-v2',
});

/** Short reporting label per canonical type (used in results and tests). */
export const MERMAID_TYPE_LABELS = Object.freeze({
  flowchart: 'flowchart',
  sequenceDiagram: 'sequence',
  classDiagram: 'class',
  erDiagram: 'er',
  'stateDiagram-v2': 'state',
  mindmap: 'mindmap',
});

/** Diagram header with an optional direction, for second-diagram detection. */
const HEADER_RE = /^([A-Za-z][A-Za-z0-9-]*)(?:\s+(TD|TB|BT|RL|LR))?$/;
const HEADER_KEYWORDS = new Set([...MERMAID_TYPES, ...Object.keys(MERMAID_TYPE_ALIASES)]);

/** Synthesis reasons (closed set); S4 maps each to its own review reason. */
export const SYNTHESIS_REASONS = Object.freeze([
  'invalid-after-repair',
  'provider-error',
  'unsupported-type',
  'empty-output',
]);

/** S4 workitem reason per synthesis reason. */
export const MERMAID_REVIEW_REASONS = Object.freeze({
  'invalid-after-repair': 'mermaid-invalid',
  'provider-error': 'provider-error',
  'unsupported-type': 'unsupported-type',
  'empty-output': 'empty-output',
});

/** The retry policy is fixed: initial attempt + exactly one repair. */
export const SYNTHESIS_MAX_ATTEMPTS = 2;

/**
 * Strip an optional ```mermaid / ```flow fence and normalize line endings.
 * The result is the exact payload every later step (and the `.mmd` artifact)
 * uses. A fence without its closing line is left untouched.
 */
export function normalizeMermaidCode(code) {
  const text = String(code ?? '').replace(/\r\n?/g, '\n').trim();
  const lines = text.split('\n');
  if (lines.length < 2) return text;
  if (!/^```(?:mermaid|flow)\s*$/.test(lines[0].trim())) return text;
  let last = lines.length - 1;
  while (last > 0 && lines[last].trim() === '') last -= 1;
  if (lines[last].trim() !== '```') return text;
  const inner = lines.slice(1, last).join('\n').trim();
  return inner;
}

/** Canonical type for a first-line keyword, or null when outside the closed set. */
export function normalizeMermaidType(keyword) {
  const raw = String(keyword ?? '');
  const canonical = MERMAID_TYPE_ALIASES[raw] ?? raw;
  return MERMAID_TYPES.includes(canonical) ? canonical : null;
}

/**
 * First non-empty line of the payload: `{keyword, canonical, type, supported, line}`.
 * `type` is the short label when supported, the raw keyword when not, null when empty.
 */
export function detectMermaidType(code) {
  const payload = normalizeMermaidCode(code);
  const lines = payload === '' ? [] : payload.split('\n');
  const index = lines.findIndex((line) => line.trim() !== '');
  if (index < 0) return { keyword: null, canonical: null, type: null, supported: false, line: 1 };
  const keyword = lines[index].trim().split(/\s+/)[0];
  const canonical = normalizeMermaidType(keyword);
  return {
    keyword,
    canonical,
    type: canonical === null ? keyword : MERMAID_TYPE_LABELS[canonical],
    supported: canonical !== null,
    line: index + 1,
  };
}

/** Zero-based index of a header-shaped line that starts a second diagram, or -1. */
function secondDiagramLine(lines, firstIndex) {
  for (let i = firstIndex + 1; i < lines.length; i += 1) {
    if (lines[i].trim() !== '') continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j += 1;
    if (j >= lines.length) break;
    const match = HEADER_RE.exec(lines[j].trim());
    if (match && HEADER_KEYWORDS.has(match[1])) return j;
    i = j - 1;
  }
  return -1;
}

/**
 * Error line: the parser's own location when available, else the first line of a
 * quoted code excerpt in the message, else an `at line N` phrase, else 1.
 */
export function parserErrorLine(error) {
  if (Number.isInteger(error?.line) && error.line > 0) return error.line;
  const message = String(error?.message ?? '');
  const excerpt = /^(\d+) \|/m.exec(message);
  if (excerpt) return Number(excerpt[1]);
  const phrase = /line (\d+)/i.exec(message);
  if (phrase) return Number(phrase[1]);
  return 1;
}

/** One bounded message line from a parser error. */
export function parserErrorMessage(error) {
  const short = typeof error?.shortMessage === 'string' ? error.shortMessage.trim() : '';
  const raw = short !== '' ? short : String(error?.message ?? 'mermaid parse error').trim().split('\n')[0];
  return raw.slice(0, 300);
}

/**
 * Validate one Mermaid payload.
 *
 * Returns `{ok: true, type: <label>, errors: []}` or
 * `{ok: false, type, errors: [{line, message}]}`; it never throws on model output.
 * Zero diagrams and several diagrams in one string are rejected before parsing.
 */
export async function validateMermaid(code) {
  const payload = normalizeMermaidCode(code);
  if (payload === '') {
    return { ok: false, type: null, errors: [{ line: 1, message: 'empty input: no diagram' }] };
  }
  const detected = detectMermaidType(payload);
  if (!detected.supported) {
    return {
      ok: false,
      type: detected.keyword,
      errors: [{ line: detected.line, message: `unsupported diagram type: ${detected.keyword}` }],
    };
  }
  const lines = payload.split('\n');
  const second = secondDiagramLine(lines, detected.line - 1);
  if (second >= 0) {
    return {
      ok: false,
      type: detected.type,
      errors: [{ line: second + 1, message: 'multiple diagrams: a second diagram header follows the first' }],
    };
  }
  try {
    await mermaid.parse(payload);
  } catch (error) {
    return {
      ok: false,
      type: detected.type,
      errors: [{ line: parserErrorLine(error), message: parserErrorMessage(error) }],
    };
  }
  return { ok: true, type: detected.type, errors: [] };
}

function synthesisFailure(reason, attempts, { type = null, errors = [] } = {}) {
  return { ok: false, code: null, type, attempts, errors, reason };
}

function renderErrors(errors) {
  if (!errors.length) return 'the diagram did not validate';
  return errors.map((error) => `line ${error.line}: ${error.message}`).join('\n');
}

/**
 * The provider call for one prompt: `{name, system, userPrefix, userData}`.
 * `name` is transport metadata for the prefix-cache guard; the provider itself
 * only receives system / user-prefix / user-data (and the caller's images).
 */
function callOf(prompt, variables) {
  const rendered = renderSegments(prompt, variables);
  return {
    name: rendered.name,
    system: rendered.system,
    userPrefix: rendered.userPrefix,
    userData: rendered.userData,
  };
}

/**
 * First-attempt outcome: null means the answer is valid, otherwise the reason a
 * repair is needed (`empty-output`, `unsupported-type` or `invalid`).
 */
function firstOutcome(text, validation) {
  if (text === '') return 'empty-output';
  if (!detectMermaidType(text).supported) return 'unsupported-type';
  if (!validation.ok) return 'invalid';
  return null;
}

/**
 * Synthesize one Mermaid diagram from an image context.
 *
 * `context` is `{assetId, file, format, assetKind, text?}`; `vision` is
 * `{complete(call) -> {text}}` where `call` is `{name, system, userPrefix, userData}`
 * (`name` is prefix-guard metadata, not sent to the provider) and the caller's
 * closure attaches the source image; `prompts` is `{synthesize, repair}`
 * (loaded three-segment prompt objects); `config` is `{maxAttempts: 2, diagramTypeHint}`.
 *
 * Returns `{ok, code, type, attempts, errors, reason}`. A provider error is recorded,
 * never thrown; `config.maxAttempts` other than 2 is a ConfigError.
 */
export async function synthesizeMermaid({ context = {}, vision, prompts, config = {} } = {}) {
  if (config?.maxAttempts !== SYNTHESIS_MAX_ATTEMPTS) {
    throw new ConfigError(`config-invalid: mermaid maxAttempts must be ${SYNTHESIS_MAX_ATTEMPTS}, got ${config?.maxAttempts}`);
  }
  if (!vision || typeof vision.complete !== 'function') {
    throw new TypeError('mermaid synthesis needs vision.complete(call)');
  }
  if (!prompts?.synthesize || !prompts?.repair) {
    throw new TypeError('mermaid synthesis needs the synthesize and repair prompts');
  }
  const diagramTypeHint = config.diagramTypeHint ?? null;
  const hint = diagramTypeHint ?? '(none)';

  const synthesizeVars = {
    asset_id: context.assetId ?? '',
    asset_file: context.file ?? '',
    asset_format: context.format ?? '',
    asset_kind: context.assetKind ?? '',
    context_text: context.text ?? '',
    diagram_type_hint: hint,
  };

  let attempts = 0;
  let completion;
  try {
    attempts += 1;
    completion = await vision.complete(callOf(prompts.synthesize, synthesizeVars));
  } catch (error) {
    if (isProviderError(error)) return synthesisFailure('provider-error', attempts);
    throw error;
  }
  let text = normalizeMermaidCode(completion?.text);
  let validation = text === '' ? { ok: false, type: null, errors: [] } : await validateMermaid(text);
  const reason = firstOutcome(text, validation);
  if (reason === null) {
    return { ok: true, code: text, type: validation.type, attempts, errors: [], reason: null };
  }

  const repairVars = {
    previous_code: text === '' ? '(empty answer)' : text,
    parse_errors: reason === 'invalid'
      ? renderErrors(validation.errors)
      : reason === 'unsupported-type'
        ? `unsupported diagram type: ${detectMermaidType(text).keyword}`
        : 'the answer was empty',
    diagram_type_hint: hint,
  };
  try {
    attempts += 1;
    completion = await vision.complete(callOf(prompts.repair, repairVars));
  } catch (error) {
    if (isProviderError(error)) return synthesisFailure('provider-error', attempts);
    throw error;
  }
  text = normalizeMermaidCode(completion?.text);
  if (text === '') return synthesisFailure('empty-output', attempts);
  validation = await validateMermaid(text);
  if (validation.ok) {
    return { ok: true, code: text, type: validation.type, attempts, errors: [], reason: null };
  }
  if (!detectMermaidType(text).supported) {
    return synthesisFailure('unsupported-type', attempts, { type: detectMermaidType(text).keyword });
  }
  return synthesisFailure('invalid-after-repair', attempts, { type: validation.type, errors: validation.errors });
}
