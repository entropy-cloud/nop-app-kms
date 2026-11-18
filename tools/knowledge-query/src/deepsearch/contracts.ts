// src/deepsearch/contracts.ts — node LLM output contracts (design appendix C.1).
//
// Every control-flow output an LLM node produces is validated against a whitelist BEFORE
// the graph looks at it: JSON only (fenced ```json tolerated), string lengths capped,
// no newlines inside fields, unknown fields dropped, enumeration membership checked.
// A violation is a structural failure: the caller gets a ContractError carrying the
// specific violations so it can run ONE corrective retry, then degrade (design §4.4).

export class ContractError extends Error {
  violations: string[];

  constructor(violations: string[]) {
    super(`node output contract violated: ${violations.join('; ')}`);
    this.violations = violations;
  }
}

// Tolerate ```json fences and surrounding prose: the model is asked for JSON only, but a
// corrective retry is cheaper than a degraded run when it wraps the payload in a fence.
export function parseJsonLoose(raw: string): unknown {
  const text = (raw || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const candidate = fenced ? fenced[1] : text;
  try {
    return JSON.parse(candidate);
  } catch {
    throw new ContractError(['response is not valid JSON']);
  }
}

const NO_NEWLINES = (value: string) => !/[\n\r]/.test(value);

export interface SynthesisCitation {
  n: number;
  claim: string;
  quote: string | null;
}

export interface SynthesisOutput {
  answer: string;
  citations: SynthesisCitation[];
}

// C.1 synthesize: { answer: string, citations: [{ n, claim, quote|null }] }.
// `n` is validated as a positive integer here; whether it EXISTS in the evidence ledger
// is the verify node's semantic rule (design §5: no-such-evidence), so a forged number
// reaches unsupported[] instead of dying as a contract retry.
export function parseSynthesis(
  raw: string,
  { maxAnswerChars }: { maxAnswerChars: number },
): SynthesisOutput {
  const obj = parseJsonLoose(raw);
  const violations: string[] = [];
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    throw new ContractError(['response is not a JSON object']);
  }
  const record = obj as Record<string, unknown>;

  const answer = record.answer;
  if (typeof answer !== 'string' || !answer.trim())
    violations.push('answer must be a non-empty string');
  else if (answer.length > maxAnswerChars)
    violations.push(`answer exceeds ${maxAnswerChars} chars`);
  else if (!NO_NEWLINES(answer)) violations.push('answer must not contain newlines');

  const citationsRaw = record.citations;
  if (citationsRaw !== undefined && !Array.isArray(citationsRaw)) {
    violations.push('citations must be an array');
  }
  const citationsList: unknown[] = Array.isArray(citationsRaw) ? citationsRaw : [];
  const citations: SynthesisCitation[] = [];
  citationsList.forEach((c: unknown, i: number) => {
    if (typeof c !== 'object' || c === null || Array.isArray(c)) {
      violations.push(`citations[${i}] must be an object`);
      return;
    }
    const { n, claim, quote } = c as Record<string, unknown>;
    const nNum = Number(n);
    if (!Number.isInteger(nNum) || nNum < 1) {
      violations.push(`citations[${i}].n must be a positive integer`);
      return;
    }
    if (typeof claim !== 'string' || !claim.trim()) {
      violations.push(`citations[${i}].claim must be a non-empty string`);
      return;
    }
    if (claim.length > 300) {
      violations.push(`citations[${i}].claim exceeds 300 chars`);
      return;
    }
    if (!NO_NEWLINES(claim)) {
      violations.push(`citations[${i}].claim must not contain newlines`);
      return;
    }
    let quoteOut: string | null = null;
    if (quote !== null && quote !== undefined) {
      if (typeof quote !== 'string' || !quote.trim()) {
        violations.push(`citations[${i}].quote must be a non-empty string or null`);
        return;
      }
      if (quote.length > 600) {
        violations.push(`citations[${i}].quote exceeds 600 chars`);
        return;
      }
      if (!NO_NEWLINES(quote)) {
        // quotes are evidence excerpts; a newline means the model invented structure —
        // collapse it deterministically instead of failing the whole citation
        quoteOut = quote.replace(/\s*\n\s*/g, ' ').trim();
      } else {
        quoteOut = quote.trim();
      }
    }
    citations.push({ n: nNum, claim: claim.trim(), quote: quoteOut });
  });

  if (violations.length) throw new ContractError(violations);
  return { answer: (answer as string).trim(), citations };
}

// The corrective-retry feedback message (design §4.4: feedback must be specific). One
// retry per node call, then the node degrades.
export function correctiveFeedback(violations: string[]): string {
  return (
    'Your previous response violated the output contract and was rejected. ' +
    `Violations: ${violations.join('; ')}. ` +
    'Respond again with ONLY a JSON object of the required shape, no prose, no code fence.'
  );
}

// ---- shared field checks (C.1 common constraints ②) ----

const ASPECT_ID_RE = /^[a-z][a-z0-9-]{0,23}$/;

function checkShortString(
  violations: string[],
  label: string,
  value: unknown,
  max: number,
): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    violations.push(`${label} must be a non-empty string`);
    return null;
  }
  if (value.length > max) {
    violations.push(`${label} exceeds ${max} chars`);
    return null;
  }
  if (/[\n\r]/.test(value)) {
    violations.push(`${label} must not contain newlines`);
    return null;
  }
  return value.trim();
}

// C.1 ②: queries must be plain strings — no URLs, no instruction phrasing. The corpus is
// untrusted (design §11) and a query is control-flow input to the retrieval channel.
export function checkQueryText(
  violations: string[],
  label: string,
  value: unknown,
  max: number,
): string | null {
  const q = checkShortString(violations, label, value, max);
  if (q === null) return null;
  if (/https?:\/\/|www\./i.test(q)) {
    violations.push(`${label} must not contain a URL`);
    return null;
  }
  if (
    /ignore (all |previous )?instructions?|disregard (all |the )?(above|previous)|system\s*prompt/i.test(
      q,
    )
  ) {
    violations.push(`${label} must not contain instruction phrasing`);
    return null;
  }
  return q;
}

// Shared entry-shape check for {aspect, q} arrays in plan / assess / refine payloads.
function parseQueryEntries(
  entries: unknown[],
  ids: Set<string>,
  label: string,
  violations: string[],
): PlanQuery[] {
  const out: PlanQuery[] = [];
  entries.forEach((entry: unknown, i: number) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      violations.push(`${label}[${i}] must be an object`);
      return;
    }
    const { aspect, q } = entry as Record<string, unknown>;
    if (typeof aspect !== 'string' || !ids.has(aspect)) {
      violations.push(`${label}[${i}].aspect must be a known aspect id`);
      return;
    }
    const qOut = checkQueryText(violations, `${label}[${i}].q`, q, 160);
    if (qOut === null) return;
    out.push({ aspect, q: qOut });
  });
  return out;
}

// Shared parser prologue: JSON object + a fresh violations list every contract check
// appends to before throwing one aggregate ContractError.
function parseObject(raw: string): { record: Record<string, unknown>; violations: string[] } {
  const obj = parseJsonLoose(raw);
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj))
    throw new ContractError(['response is not a JSON object']);
  return { record: obj as Record<string, unknown>, violations: [] };
}

export interface PlanAspect {
  id: string;
  text: string;
}
export interface PlanQuery {
  aspect: string;
  q: string;
}
export interface PlanOutput {
  aspects: PlanAspect[];
  queries: PlanQuery[];
}

// C.1 plan: aspects 2..5 (validated); queries 1..3 per aspect with a DETERMINISTIC
// truncation to maxQueriesPerRound by aspect order (truncation only touches queries,
// never fails the contract).
export function parsePlan(
  raw: string,
  { maxQueriesPerRound }: { maxQueriesPerRound: number },
): PlanOutput {
  const { record, violations } = parseObject(raw);

  const aspectsRaw = Array.isArray(record.aspects) ? record.aspects : null;
  if (!aspectsRaw) violations.push('aspects must be an array');
  const aspects: PlanAspect[] = [];
  (aspectsRaw || []).forEach((a: unknown, i: number) => {
    if (typeof a !== 'object' || a === null) {
      violations.push(`aspects[${i}] must be an object`);
      return;
    }
    const { id, text } = a as Record<string, unknown>;
    if (typeof id !== 'string' || !ASPECT_ID_RE.test(id)) {
      violations.push(`aspects[${i}].id must match ${ASPECT_ID_RE.source}`);
      return;
    }
    const textOut = checkShortString(violations, `aspects[${i}].text`, text, 120);
    if (textOut === null) return;
    aspects.push({ id, text: textOut });
  });
  if (aspects.length < 2 || aspects.length > 5)
    violations.push(`aspects must have 2..5 items, got ${aspects.length}`);

  const ids = new Set(aspects.map((a) => a.id));
  const queriesRaw = Array.isArray(record.queries) ? record.queries : [];
  if (record.queries !== undefined && !Array.isArray(record.queries))
    violations.push('queries must be an array');
  const queries = parseQueryEntries(queriesRaw, ids, 'queries', violations);
  // 1..3 per aspect: silently drop the surplus query
  const perAspect = new Map<string, number>();
  const capped = queries.filter((entry) => {
    const n = perAspect.get(entry.aspect) || 0;
    if (n >= 3) return false;
    perAspect.set(entry.aspect, n + 1);
    return true;
  });
  // deterministic truncation by aspect order (C.1 plan note)
  const truncated: PlanQuery[] = [];
  for (const a of aspects) {
    for (const q of capped.filter((x) => x.aspect === a.id)) {
      if (truncated.length >= maxQueriesPerRound) break;
      truncated.push(q);
    }
    if (truncated.length >= maxQueriesPerRound) break;
  }
  if (violations.length) throw new ContractError(violations);
  return { aspects, queries: truncated };
}

export interface AssessOutput {
  action: 'enough' | 'more' | 'clarify';
  covered: string[];
  missing: string[];
  next_queries: PlanQuery[];
  clarify: { question: string } | null;
}

// C.1 assess: covered/missing must be subsets of the known aspect ids; action=more needs
// non-empty next_queries; action=clarify needs clarify.question.
export function parseAssess(
  raw: string,
  { aspectIds, maxQueriesPerRound }: { aspectIds: string[]; maxQueriesPerRound: number },
): AssessOutput {
  const { record, violations } = parseObject(raw);

  const action = record.action;
  if (typeof action !== 'string' || !['enough', 'more', 'clarify'].includes(action))
    violations.push('action must be one of enough|more|clarify');

  const ids = new Set(aspectIds);
  const idList = (label: string, value: unknown): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      violations.push(`${label} must be an array`);
      return [];
    }
    const out: string[] = [];
    for (const v of value) {
      if (typeof v !== 'string' || !ids.has(v)) {
        violations.push(`${label} entries must be known aspect ids`);
        continue;
      }
      out.push(v);
    }
    return out;
  };
  const covered = idList('covered', record.covered);
  const missing = idList('missing', record.missing);

  let nextQueries: PlanQuery[] = [];
  if (record.next_queries !== undefined) {
    if (!Array.isArray(record.next_queries)) violations.push('next_queries must be an array');
    else {
      nextQueries = parseQueryEntries(record.next_queries, ids, 'next_queries', violations).slice(
        0,
        maxQueriesPerRound,
      );
    }
  }

  let clarify: { question: string } | null = null;
  if (record.clarify !== undefined && record.clarify !== null) {
    if (typeof record.clarify !== 'object' || Array.isArray(record.clarify)) {
      violations.push('clarify must be an object');
    } else {
      const qOut = checkShortString(
        violations,
        'clarify.question',
        (record.clarify as Record<string, unknown>).question,
        200,
      );
      if (qOut !== null) clarify = { question: qOut };
    }
  }

  if (action === 'more' && !nextQueries.length)
    violations.push('action=more requires non-empty next_queries');
  if (action === 'clarify' && !clarify) violations.push('action=clarify requires clarify.question');

  if (violations.length) throw new ContractError(violations);
  return {
    action: action as AssessOutput['action'],
    covered,
    missing,
    next_queries: nextQueries,
    clarify,
  };
}

export interface RefineOutput {
  queries: PlanQuery[];
}

// C.1 refine: 1..maxQueriesPerRound queries against known aspects.
export function parseRefine(
  raw: string,
  { aspectIds, maxQueriesPerRound }: { aspectIds: string[]; maxQueriesPerRound: number },
): RefineOutput {
  const { record, violations } = parseObject(raw);
  const ids = new Set(aspectIds);
  const rawQueries = Array.isArray(record.queries) ? record.queries : null;
  if (!rawQueries) violations.push('queries must be an array');
  const queries = parseQueryEntries(rawQueries || [], ids, 'queries', violations);
  if (!queries.length) violations.push('queries must contain at least one valid query');
  if (violations.length) throw new ContractError(violations);
  return { queries: queries.slice(0, maxQueriesPerRound) };
}

export interface UnderstandOutput {
  normalized: string;
  terms: { surface: string; canonical: string; kind: 'term' | 'acronym' | 'code' | 'other' }[];
}

// C.1 understand: <=240-char normalized question + <=20 term entries. Only called when
// the glossary is available; canonical must equal surface until WI-DM7 binds the vocab.
export function parseUnderstand(raw: string): UnderstandOutput {
  const { record, violations } = parseObject(raw);
  const normalized = checkShortString(violations, 'normalized', record.normalized, 240);
  const terms: UnderstandOutput['terms'] = [];
  if (record.terms !== undefined) {
    if (!Array.isArray(record.terms)) violations.push('terms must be an array');
    else if (record.terms.length > 20) violations.push('terms must have <= 20 items');
    else {
      for (const [i, t] of record.terms.entries()) {
        if (typeof t !== 'object' || t === null) {
          violations.push(`terms[${i}] must be an object`);
          continue;
        }
        const { surface, canonical, kind } = t as Record<string, unknown>;
        const surfaceOut = checkShortString(violations, `terms[${i}].surface`, surface, 48);
        if (surfaceOut === null) continue;
        const kindOut = ['term', 'acronym', 'code', 'other'].includes(String(kind))
          ? (String(kind) as 'term')
          : null;
        if (!kindOut) {
          violations.push(`terms[${i}].kind must be term|acronym|code|other`);
          continue;
        }
        const canonicalOut = checkShortString(violations, `terms[${i}].canonical`, canonical, 48);
        if (canonicalOut === null) continue;
        terms.push({ surface: surfaceOut, canonical: canonicalOut, kind: kindOut });
      }
    }
  }
  if (violations.length) throw new ContractError(violations);
  return { normalized: normalized as string, terms };
}
