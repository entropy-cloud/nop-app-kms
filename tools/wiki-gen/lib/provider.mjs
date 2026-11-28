// lib/provider.mjs — narrative provider seam for G3. A provider writes prose
// only: it receives evidence records that the renderer has already resolved
// through the WI2 adapters and returns lead/sections/diagrams. It never writes
// provenance, trust stamps, indexes or state, and it makes no network call by
// default. Inject any object with `provide({ page, evidence })` to replace the
// deterministic implementation used by tests and local generation.

export const DEFAULT_PROVIDER_ID = 'deterministic-local';

/** Title derived from a locked page path (fallback for plan entries without one). */
export function pageTitle(page) {
  if (page && typeof page.title === 'string' && page.title.trim()) return page.title.trim();
  const raw = page && typeof page.path === 'string' ? page.path : '';
  const stem = raw.split('/').pop()?.replace(/\.md$/i, '') ?? 'untitled';
  const words = stem.split(/[-_]+/).filter(Boolean);
  return words.length ? words.map((word) => word[0].toUpperCase() + word.slice(1)).join(' ') : 'Untitled';
}

// A quote is a verbatim excerpt of resolved evidence, never a paraphrase.
// Truncation is on a sentence boundary only so matchEvidence can still locate it.
function excerpt(text, limit = 220) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const sentence = /^.*?[.!?](?=\s|$)/.exec(clean)?.[0] ?? clean;
  return (sentence.length > limit ? sentence.slice(0, limit).trimEnd() : sentence).trim();
}

/**
 * Deterministic, offline provider. It uses at most one statement per evidence
 * anchor, in the order the renderer resolved them, so output is byte-stable and
 * never dependent on a model endpoint.
 */
export function createDeterministicProvider(options = {}) {
  const id = typeof options.id === 'string' && options.id ? options.id : DEFAULT_PROVIDER_ID;
  const detailLimit = Number.isInteger(options.detailLimit) ? options.detailLimit : 1;

  return {
    id,
    async provide({ page, evidence = [] } = {}) {
      const usable = (Array.isArray(evidence) ? evidence : []).filter((entry) => (
        entry
        && entry.summary !== true
        && typeof entry.uri === 'string'
        && entry.uri
        && typeof entry.text === 'string'
        && entry.text.trim()
      ));
      const statement = (entry) => ({ uri: entry.uri, quote: excerpt(entry.text) });
      const sections = [];
      if (usable[0]) sections.push({ title: 'Overview', statements: [statement(usable[0])] });
      if (usable[1]) {
        sections.push({
          title: 'Details',
          statements: usable.slice(1, 1 + detailLimit).map(statement),
        });
      }
      const count = usable.length;
      return {
        lead: `${pageTitle(page)} is a generated draft grounded in ${count} located evidence anchor${count === 1 ? '' : 's'}.`,
        sections,
        diagrams: [],
      };
    },
  };
}

/** Validate a provider result before it reaches the renderer. */
export function assertNarrative(narrative) {
  if (!narrative || typeof narrative !== 'object' || Array.isArray(narrative)) {
    throw new TypeError('provider: narrative must be an object');
  }
  if (typeof narrative.lead !== 'string') throw new TypeError('provider: lead must be a string');
  if (!Array.isArray(narrative.sections)) throw new TypeError('provider: sections must be a list');
  narrative.sections.forEach((section, index) => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) {
      throw new TypeError(`provider: sections[${index}] must be an object`);
    }
    if (typeof section.title !== 'string' || !section.title.trim()) {
      throw new TypeError(`provider: sections[${index}].title is required`);
    }
    if (!Array.isArray(section.statements)) {
      throw new TypeError(`provider: sections[${index}].statements must be a list`);
    }
    section.statements.forEach((statement, at) => {
      if (!statement || typeof statement !== 'object' || Array.isArray(statement)) {
        throw new TypeError(`provider: sections[${index}].statements[${at}] must be an object`);
      }
      if (typeof statement.uri !== 'string' || !statement.uri) {
        throw new TypeError(`provider: sections[${index}].statements[${at}].uri is required`);
      }
      if (typeof statement.quote !== 'string' || !statement.quote.trim()) {
        throw new TypeError(`provider: sections[${index}].statements[${at}].quote is required`);
      }
    });
  });
  if (narrative.diagrams !== undefined && !Array.isArray(narrative.diagrams)) {
    throw new TypeError('provider: diagrams must be a list');
  }
  return narrative;
}
