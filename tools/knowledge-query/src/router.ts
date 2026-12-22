// src/router.ts — WI7 front-door routing decision (improvement design §2).
//
// The decision step runs BEFORE retrieval and never touches a store: it scores the
// question against each registered subdomain's descriptive metadata and returns one of
// four verdicts. A provider can be injected (the local StartLux decision endpoint is a
// later adapter); when it is absent or throws, the deterministic scorer is the fallback.
// No query text or document text is carried into telemetry — only the closed enums and
// the two numeric measurement fields below survive redaction.

import { textValue } from './config.ts';
import type { LibraryFeatures } from './library.ts';

export type RouteScope = 'in-scope' | 'needs-retrieval' | 'out-of-scope' | 'unsupported';
export type RouteMethod = 'decision' | 'fallback';

export interface RouteDecision {
  library: string | null;
  scope: RouteScope;
  /** short deterministic explanation (no question/document text) */
  reason: string;
  method: RouteMethod;
  /** wall-clock cost of the decision itself, in ms */
  latencyMs: number;
  /** 1 when the decision avoided a retrieval call, 0 otherwise */
  indexCallsSaved: number;
}

/** Structurally compatible with a registry LibraryRecord; no store or filesystem access. */
export interface RouterLibrary {
  id: string;
  name: string;
  description?: string;
  profile?: string;
  features?: LibraryFeatures;
}

export type DecisionProvider = (
  question: string,
  libraries: readonly RouterLibrary[],
) => Partial<RouteDecision> | null | undefined;

const STOPWORDS = new Set(
  [
    'a',
    'an',
    'the',
    'and',
    'or',
    'but',
    'if',
    'then',
    'than',
    'that',
    'this',
    'these',
    'those',
    'is',
    'are',
    'was',
    'were',
    'be',
    'been',
    'being',
    'do',
    'does',
    'did',
    'i',
    'you',
    'we',
    'they',
    'it',
    'he',
    'she',
    'my',
    'our',
    'your',
    'their',
    'what',
    'which',
    'who',
    'whom',
    'when',
    'where',
    'why',
    'how',
    'can',
    'could',
    'should',
    'would',
    'may',
    'might',
    'will',
    'just',
    'about',
    'into',
    'for',
    'from',
    'with',
    'without',
    'of',
    'on',
    'in',
    'at',
    'to',
    'by',
    'as',
    'over',
    'under',
    'up',
    'down',
    'out',
    'off',
    'again',
    'more',
    'most',
    'some',
    'any',
    'all',
    'no',
    'not',
    'nor',
    'so',
    'such',
    'own',
    'same',
    'other',
    'another',
    'there',
    'here',
    'now',
    'also',
    'please',
    'tell',
    'ask',
    'give',
    'find',
    'show',
    'search',
    'look',
    'question',
    'help',
    'me',
    'us',
    'them',
    'its',
    'have',
    'has',
    'had',
    'get',
    'got',
    'one',
    'two',
    'three',
    'much',
    'many',
    'only',
    'very',
    'well',
  ].map((w) => normalize(w)),
);

// Registry boilerplate would otherwise match every question ("Default library",
// "analyzed-pipeline-v1", "frozen index contract", ...). These tokens are excluded from
// the scoring vocabulary so the rule stays falsifiable.
const GENERIC_TOKENS = new Set(
  [
    'default',
    'library',
    'libraries',
    'analyzed',
    'pipeline',
    'v1',
    'built',
    'service',
    'corpus',
    'knowledge',
    'base',
    'kb',
    'index',
    'single',
    'frozen',
    'contract',
    'shipped',
    'file',
    'filesystem',
    'provider',
    'path',
    'version',
    'record',
  ].map((w) => normalize(w)),
);

const ROUTE_SCOPES = new Set<RouteScope>([
  'in-scope',
  'needs-retrieval',
  'out-of-scope',
  'unsupported',
]);

function normalize(raw: string): string {
  const word = raw.toLowerCase();
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Lowercase word tokens, stopwords dropped, light singular normalization. */
export function tokenize(text: unknown): string[] {
  return textValue(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .map(normalize)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t) && !GENERIC_TOKENS.has(t));
}

function libraryTokens(lib: RouterLibrary): Set<string> {
  const outline =
    lib.features && typeof lib.features.outline === 'string' ? lib.features.outline : '';
  const profile = lib.profile && lib.profile !== 'default' ? lib.profile : '';
  return new Set(tokenize([lib.name, lib.description ?? '', profile, outline].join(' ')));
}

/** A subdomain with outline/profile metadata can answer from that summary (in-scope);
 *  otherwise retrieval is still required (needs-retrieval). */
function hasSummary(lib: RouterLibrary): boolean {
  const outline =
    lib.features && typeof lib.features.outline === 'string' ? lib.features.outline.trim() : '';
  return Boolean(outline || (lib.profile && lib.profile !== 'default'));
}

export interface DeterministicDecision {
  library: string | null;
  scope: RouteScope;
  reason: string;
}

/** Fixed, testable rule: count distinct library tokens present in the question.
 *  A winner needs top >= 2 AND a lead of at least 2 over the runner-up; two comparable
 *  winners (top == second >= 2) are unsupported; everything else defaults out-of-scope. */
export function deterministicDecision(
  question: string,
  libraries: readonly RouterLibrary[],
): DeterministicDecision {
  const questionTokens = new Set(tokenize(question));
  const scored = libraries
    .map((lib) => {
      let score = 0;
      for (const token of libraryTokens(lib)) if (questionTokens.has(token)) score += 1;
      return { lib, score };
    })
    .sort((a, b) => b.score - a.score || a.lib.id.localeCompare(b.lib.id));

  const top = scored[0]?.score ?? 0;
  const second = scored[1]?.score ?? 0;
  if (top >= 2 && top === second) {
    const ids = scored
      .filter((s) => s.score === top)
      .map((s) => s.lib.id)
      .join(',');
    return { library: null, scope: 'unsupported', reason: `comparable-winners:${ids}` };
  }
  if (top >= 2 && top >= second + 2) {
    const winner = scored[0].lib;
    return {
      library: winner.id,
      scope: hasSummary(winner) ? 'in-scope' : 'needs-retrieval',
      reason: `winner:${winner.id}:score:${top}:lead:${top - second}`,
    };
  }
  if (top === 0)
    return { library: null, scope: 'out-of-scope', reason: 'no-library-tokens-matched' };
  return { library: null, scope: 'out-of-scope', reason: `ambiguous-top:${top}:second:${second}` };
}

function msBetween(from: number, to: number): number {
  const delta = (to - from) * 1000;
  return Math.max(0, Math.round((Number.isFinite(delta) ? delta : 0) * 100) / 100);
}

/** Decide a route. A provider result is used only when it is a well-formed verdict;
 *  absence, a throw, or an invalid verdict falls back to the deterministic scorer. */
export function decide(
  question: string,
  libraries: readonly RouterLibrary[],
  provider: DecisionProvider | null | undefined = null,
  now: () => number = () => performance.now(),
): RouteDecision {
  const started = now();
  let base: DeterministicDecision | null = null;
  let method: RouteMethod = 'fallback';
  if (typeof provider === 'function') {
    try {
      const candidate = provider(question, libraries);
      if (
        candidate &&
        typeof candidate === 'object' &&
        ROUTE_SCOPES.has(candidate.scope as RouteScope)
      ) {
        const scope = candidate.scope as RouteScope;
        const library =
          candidate.library === null || candidate.library === undefined ? null : candidate.library;
        base = {
          library,
          scope,
          reason: typeof candidate.reason === 'string' ? candidate.reason : 'provider-decision',
        };
        method = 'decision';
      }
    } catch {
      // A failing decision provider degrades to the deterministic path — never to a
      // fifth state and never to an index call.
      base = null;
      method = 'fallback';
    }
  }
  const decision = base ?? deterministicDecision(question, libraries);
  const avoidsIndex = decision.scope === 'out-of-scope' || decision.scope === 'unsupported';
  return {
    library: decision.library,
    scope: decision.scope,
    reason: decision.reason,
    method,
    latencyMs: msBetween(started, now()),
    indexCallsSaved: avoidsIndex ? 1 : 0,
  };
}
