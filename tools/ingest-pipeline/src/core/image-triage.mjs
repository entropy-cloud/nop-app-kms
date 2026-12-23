// src/core/image-triage.mjs — the one image-triage contract: closed class set,
// layered disposition table, confidence floor, deterministic fallbacks and the
// review workitem.
//
// Triage turns one registry entry plus a vision answer into a recorded outcome:
//
//   {assetId, class, confidence, action, status, notes, review?}
//
// `class` is always one of CLASSES (the closed set); an answer outside it is
// `unknown`, never coerced into a neighbour. `action` is a member of
// ASSET_ACTIONS (asset-registry.mjs); `status`/`confidence`/`notes` are the
// verification record written back to the entry. `review` is the workitem
// reason when the outcome needs a human/agent decision.
//
// Disposition is layered: BASE_DISPOSITION first, then images.convert_classes /
// images.remove_classes (config wins). A class in both lists is a ConfigError.
// The floor gates model answers only: a below-floor guess keeps its class but is
// never applied silently. A provider failure applies a deterministic fallback
// (svg -> diagram, emf|wmf -> unknown, small -> decorative, else unknown) and
// always records a review entry.
//
// Fallback reasons live in verification.notes as `fallback: <rule>-fallback`;
// the workitem reason records the provider cause (provider-error /
// provider-unavailable). A provider's raw message is never echoed.

import { createRequire } from 'node:module';

import { ASSET_ACTIONS, AssetRegistryError, formatOf } from './asset-registry.mjs';
import {
  ConfigError,
  IMAGE_CONFIDENCE_FLOOR_DEFAULT,
  imageDispositionConfig,
} from '../config.mjs';
import { isProviderError } from './providers.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

/** Closed image class set. A new class is a contract change. */
export const CLASSES = Object.freeze([
  'diagram', 'table', 'form', 'flow', 'photo', 'logo', 'decorative', 'unknown',
]);

/** Base disposition per class, before the images.*_classes overrides. */
export const BASE_DISPOSITION = Object.freeze({
  diagram: 'convert',
  table: 'convert',
  form: 'convert',
  flow: 'convert',
  photo: 'keep',
  logo: 'remove',
  decorative: 'remove',
  unknown: 'review',
});

/** Disposition vocabulary (a class maps to exactly one of these). */
export const DISPOSITIONS = Object.freeze(['convert', 'keep', 'remove', 'review']);

/** Disposition -> recorded entry action. */
export const DISPOSITION_ACTIONS = Object.freeze({
  convert: 'converted',
  keep: 'kept',
  remove: 'removed',
  review: 'review',
});

/** Fixed confidence per fallback rule (never a model value). */
export const FALLBACK_CONFIDENCE = Object.freeze({ svg: 0.4, emf: 0.2, wmf: 0.2, small: 0.3, default: 0.1 });

/** A finite byte count below this is a "small" asset. */
export const SMALL_ASSET_BYTES = 2048;

/** Workitem reason vocabulary (closed set). */
export const TRIAGE_REASONS = Object.freeze([
  'provider-error',
  'provider-unavailable',
  'invalid-answer',
  'low-confidence',
  'unknown-class',
  'svg-fallback',
  'emf-fallback',
  'small-fallback',
  'default-fallback',
  'export-failed',
  'textify-failed',
  'mermaid-invalid',
  'unsupported-type',
  'empty-output',
  'expression-failed',
  // Quality-gate reasons (image-quality.mjs): the same one queue, not a second one.
  'dangling-ref',
  'dangling-mismatch',
  'undispositioned',
  'registry-problem',
  'unsupported-ref',
]);

/** Aggregate review workitem id and generator recorded in its body. */
export const TRIAGE_WORKITEM_ID = 'S4-image-review';
export const TRIAGE_WORKITEM_GENERATOR = 'S4-image-triage';

const FENCE_YAML_RE = /```yaml\s*\n([\s\S]*?)```/;

/** Resolved confidence floor: images.confidence_floor, default 0.5. */
export function confidenceFloor(config) {
  const raw = config?.images?.confidence_floor;
  if (raw === undefined || raw === null) return IMAGE_CONFIDENCE_FLOOR_DEFAULT;
  const value = Number(raw);
  return Number.isFinite(value) ? value : IMAGE_CONFIDENCE_FLOOR_DEFAULT;
}

/**
 * Disposition for one class with the layered config applied.
 * Throws ConfigError when a class is both converted and removed.
 */
export function dispositionFor(className, config) {
  const { convert, remove } = imageDispositionConfig(config?.images ?? {});
  const table = { ...BASE_DISPOSITION };
  for (const cls of convert) table[cls] = 'convert';
  for (const cls of remove) table[cls] = 'remove';
  return table[className] ?? 'review';
}

/** Origin is the extension of `file` or `asset-ref`, whichever exists. */
export function originOf(entry) {
  const ref = entry?.file ?? entry?.['asset-ref'] ?? '';
  return formatOf(ref);
}

/**
 * Deterministic fallback for a provider failure. Precedence: svg, emf|wmf,
 * small bytes, default; overlaps resolve by that order. Null/non-finite bytes
 * never match the size rule.
 */
export function fallbackFor(entry) {
  const origin = originOf(entry);
  if (origin === 'svg') return { class: 'diagram', confidence: FALLBACK_CONFIDENCE.svg, rule: 'svg' };
  if (origin === 'emf' || origin === 'wmf') return { class: 'unknown', confidence: FALLBACK_CONFIDENCE.emf, rule: 'emf' };
  if (typeof entry?.bytes === 'number' && Number.isFinite(entry.bytes) && entry.bytes < SMALL_ASSET_BYTES) {
    return { class: 'decorative', confidence: FALLBACK_CONFIDENCE.small, rule: 'small' };
  }
  return { class: 'unknown', confidence: FALLBACK_CONFIDENCE.default, rule: 'default' };
}

/**
 * Parse a vision completion as YAML (a ```yaml fence is tolerated).
 * Returns the parsed value or throws; callers treat any failure as an invalid
 * answer, never as a provider error.
 */
export function parseVisionPayload(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = trimmed.match(FENCE_YAML_RE);
  const raw = fenced ? fenced[1] : trimmed.replace(/^```ya?ml\s*\n?/, '').replace(/```\s*$/, '');
  return yaml.load(raw);
}

function invalidOutcome(assetId) {
  return {
    assetId,
    class: 'unknown',
    confidence: 0,
    action: 'review',
    status: 'unclassified',
    notes: 'invalid-answer',
    review: { reason: 'invalid-answer' },
  };
}

function fallbackOutcome(entry, reason, config) {
  const fallback = fallbackFor(entry);
  const action = DISPOSITION_ACTIONS[dispositionFor(fallback.class, config)];
  return {
    assetId: entry.assetId,
    class: fallback.class,
    confidence: fallback.confidence,
    action,
    status: 'unclassified',
    notes: `fallback: ${fallback.rule}-fallback`,
    review: { reason },
  };
}

function modelOutcome(entry, completion, { floor, config }) {
  const assetId = entry.assetId;
  const text = typeof completion === 'string' ? completion : completion?.text;
  if (typeof text !== 'string') return invalidOutcome(assetId);
  let parsed;
  try {
    parsed = parseVisionPayload(text);
  } catch {
    return invalidOutcome(assetId);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return invalidOutcome(assetId);
  const className = parsed.classification;
  if (!CLASSES.includes(className)) return invalidOutcome(assetId);
  const rawConfidence = Number(parsed.confidence);
  const confidence = Number.isFinite(rawConfidence) ? rawConfidence : 0;
  const rationale = typeof parsed.rationale === 'string' ? parsed.rationale.slice(0, 300) : '';

  if (confidence < floor) {
    // The guess is recorded (classification exists) but never applied.
    return {
      assetId,
      class: className,
      confidence,
      action: 'review',
      status: 'unclassified',
      notes: `low-confidence: ${className} ${confidence.toFixed(2)}`,
      review: { reason: 'low-confidence' },
    };
  }
  const action = DISPOSITION_ACTIONS[dispositionFor(className, config)];
  if (action === 'review') {
    return {
      assetId,
      class: className,
      confidence,
      action,
      status: 'unclassified',
      notes: rationale || `unknown-class: ${className}`,
      review: { reason: 'unknown-class' },
    };
  }
  const status = action === 'removed' ? 'removed' : action === 'converted' ? 'classified' : 'kept';
  return { assetId, class: className, confidence, action, status, notes: rationale, review: null };
}

/**
 * Triage one registry entry.
 *
 * `vision` is `async (entry) => completion` (`{text}` or a string); it is the
 * caller's prompt/transport seam. A ProviderError from it records the
 * deterministic fallback; any other error is a structural failure and
 * propagates. A malformed payload is an invalid answer, never a throw.
 */
export async function triageAsset({ entry, vision, config } = {}) {
  if (entry === null || typeof entry !== 'object' || typeof entry.assetId !== 'string' || entry.assetId === '') {
    throw new AssetRegistryError('registry-invalid', 'triage needs a registry entry with an assetId', { detail: 'entry' });
  }
  // Fail fast on an overlapping disposition config before any vision call.
  imageDispositionConfig(config?.images ?? {});
  if (typeof vision !== 'function') return fallbackOutcome(entry, 'provider-unavailable', config);
  let completion;
  try {
    completion = await vision(entry);
  } catch (error) {
    if (isProviderError(error)) return fallbackOutcome(entry, 'provider-error', config);
    throw error;
  }
  return modelOutcome(entry, completion, { floor: confidenceFloor(config), config });
}

function compareWorkitemEntries(left, right) {
  for (const key of ['assetId', 'kind', 'reason']) {
    const a = String(left?.[key] ?? '');
    const b = String(right?.[key] ?? '');
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

/** Sort workitem entries by (assetId, kind, reason) without mutating the input. */
export function sortWorkitemEntries(entries) {
  return [...(entries ?? [])].sort(compareWorkitemEntries);
}

/** The aggregate workitem body, or null when there is nothing to review. */
export function triageWorkitem(entries) {
  const sorted = sortWorkitemEntries(entries);
  if (!sorted.length) return null;
  return { generatedBy: TRIAGE_WORKITEM_GENERATOR, entries: sorted };
}

/** One workitem entry; `kind` is 'triage' (this module) or 'pipeline' (S4). */
export function workitemEntry({ assetId, file, guess = null, confidence = null, reason, kind = 'triage' }) {
  if (!TRIAGE_REASONS.includes(reason)) throw new Error(`unknown triage reason ${reason}`);
  return { assetId, file, guess, confidence, reason, kind };
}

/**
 * Triage every launched entry of a registry.
 *
 * `launched` is an array of asset ids (duplicates deduped, processed in
 * assetId order); only those entries are touched. An id missing from the
 * registry is registry-invalid (not a provider error). Returns
 * `{registry, workitem|null, summary: {byClass, byAction, fallback, review}}`.
 */
export async function triageRegistry({ registry, launched = [], vision, config } = {}) {
  if (registry === null || typeof registry !== 'object' || !Array.isArray(registry.images)) {
    throw new AssetRegistryError('registry-invalid', 'triage needs a registry with an images array', { detail: 'registry' });
  }
  const ids = [...new Set((launched ?? []).map(String))].sort();
  const byId = new Map(registry.images.map((entry) => [entry.assetId, entry]));
  for (const id of ids) {
    if (!byId.has(id)) {
      throw new AssetRegistryError('registry-invalid', `launched asset ${id} is not in the registry`, { detail: id });
    }
  }

  const byClass = Object.fromEntries(CLASSES.map((cls) => [cls, 0]));
  const byAction = Object.fromEntries(ASSET_ACTIONS.map((action) => [action, 0]));
  const entries = [];
  let fallback = 0;
  let review = 0;

  for (const id of ids) {
    const entry = byId.get(id);
    const result = await triageAsset({ entry, vision, config });
    entry.classification = result.class;
    entry.action = result.action;
    entry.converted = null; // S4 writes the artifact (or leaves it null)
    entry.verification = { status: result.status, confidence: result.confidence, notes: result.notes };
    if (result.action === 'removed') {
      if (!Array.isArray(registry.discarded)) registry.discarded = [];
      if (!registry.discarded.some((item) => item?.assetId === entry.assetId)) {
        registry.discarded.push({
          assetId: entry.assetId,
          seq: entry.seq ?? null,
          file: entry.file,
          classification: result.class,
        });
      }
    }
    byClass[result.class] += 1;
    byAction[result.action] += 1;
    if (result.notes.startsWith('fallback: ')) fallback += 1;
    if (result.review) {
      review += 1;
      entries.push(workitemEntry({
        assetId: entry.assetId,
        file: entry['asset-ref'] ?? entry.file,
        guess: result.class,
        confidence: result.confidence,
        reason: result.review.reason,
      }));
    }
  }

  return {
    registry,
    workitem: triageWorkitem(entries),
    summary: { byClass, byAction, fallback, review },
  };
}
