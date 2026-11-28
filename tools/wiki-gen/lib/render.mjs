// lib/render.mjs — G3 page renderer. Every assertion is checked against the
// evidence text resolved by the WI2 adapters before it is written. Summaries
// are never evidence, and diagram fences are emitted only when they satisfy the
// same structural rule the gate uses. Pure deterministic assembly: no network
// call, no writes, no trust/index/state mutation.

import { matchEvidence, resolveEvidenceUri } from './evidence.mjs';
import { resolveRepoEvidence } from './repo-evidence.mjs';
import { unpairedMermaid } from './check.mjs';
import { assertNarrative, createDeterministicProvider, pageTitle } from './provider.mjs';

function isSummary(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.summary === true) return true;
  if (typeof record.uri === 'string' && /^summary:/i.test(record.uri)) return true;
  return ['kind', 'type', 'label'].some((field) => (
    typeof record[field] === 'string' && record[field].trim().toLowerCase() === 'summary'
  ));
}

/**
 * Resolve evidence records through the existing WI2 adapters. A record may
 * carry `text` directly (for injected tests); otherwise `analyzed://` resolves
 * against corpusRoot and `repo://` against repoRoot. Nothing is guessed.
 */
export async function resolveEvidenceRecords(records, { corpusRoot, repoRoot } = {}) {
  return (Array.isArray(records) ? records : []).map((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      return { uri: '', text: '', summary: false, resolved: false, reason: 'invalid evidence record' };
    }
    const uri = typeof record.uri === 'string' ? record.uri : '';
    if (isSummary(record)) {
      return { uri, text: '', summary: true, resolved: false, reason: 'summary is not evidence' };
    }
    if (typeof record.text === 'string') {
      return { uri, text: record.text, summary: false, resolved: true };
    }
    if (uri.startsWith('analyzed://')) {
      const options = typeof record.textHash === 'string' ? { textHash: record.textHash } : {};
      const result = resolveEvidenceUri(uri, corpusRoot, options);
      return result.status === 'resolved'
        ? { uri, text: result.text, summary: false, resolved: true }
        : { uri, text: '', summary: false, resolved: false, reason: result.reason };
    }
    if (uri.startsWith('repo://')) {
      const options = typeof record.contentHash === 'string' ? { contentHash: record.contentHash } : {};
      const result = resolveRepoEvidence(uri, repoRoot, options);
      return result.status === 'resolved'
        ? { uri, text: result.text, summary: false, resolved: true }
        : { uri, text: '', summary: false, resolved: false, reason: result.reason };
    }
    return { uri, text: '', summary: false, resolved: false, reason: 'unsupported evidence scheme' };
  });
}

function balancedBrackets(code) {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  let quote = null;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
    else if (pairs[ch]) {
      if (stack.pop() !== pairs[ch]) return false;
    }
  }
  return stack.length === 0 && quote === null;
}

/** Fence balance reuses check.mjs; symbol brackets must also balance. */
export function isParseableDiagram(code) {
  const body = String(code ?? '');
  if (!body.trim()) return false;
  // A provider must not smuggle its own fence: that would change the parse.
  if (/^\s*(?:`{3,}|~{3,})/m.test(body)) return false;
  const fenced = `\`\`\`mermaid\n${body}\n\`\`\``;
  if (unpairedMermaid(fenced)) return false;
  if (!/^\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram)\b/m.test(body)) return false;
  return balancedBrackets(body);
}

function slug(title) {
  return String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';
}

function tocFor(headings) {
  if (!headings.length) return '- (none)';
  return headings.map((heading) => `- [${heading}](#${slug(heading)})`).join('\n');
}

/**
 * Render one page. Refused statements (unresolved evidence, summary evidence,
 * or a quote that cannot be located through WI2 matchEvidence) are reported and
 * omitted — never written as assertions. Returns the markdown plus the list of
 * located claim candidates for the deterministic claims projection.
 */
export async function renderPage({
  planPage,
  provider,
  narrative,
  evidence = [],
  corpusRoot,
  repoRoot,
  title,
} = {}) {
  if (!planPage || typeof planPage !== 'object') throw new TypeError('renderPage: planPage is required');
  const resolved = await resolveEvidenceRecords(evidence, { corpusRoot, repoRoot });
  const byUri = new Map();
  const summaryUris = new Set();
  for (const record of resolved) {
    if (record.summary) summaryUris.add(record.uri);
    if (record.resolved && record.text.trim()) byUri.set(record.uri, record);
  }
  const activeProvider = provider ?? createDeterministicProvider();
  if (typeof activeProvider.provide !== 'function') throw new TypeError('renderPage: provider.provide is required');
  const story = assertNarrative(narrative ?? await activeProvider.provide({ page: planPage, evidence: resolved }));

  const refusals = [];
  const claims = [];
  const sections = [];
  for (const section of story.sections) {
    const lines = [];
    for (const statement of section.statements) {
      const record = byUri.get(statement.uri);
      let reason = '';
      if (!record) reason = summaryUris.has(statement.uri) || statement.summary === true
        ? 'summary is not evidence'
        : 'evidence anchor could not be resolved';
      else if (record.summary || statement.summary === true) reason = 'summary is not evidence';
      else if (matchEvidence(statement.quote, record.text).mode === 'none') reason = 'quote cannot be located in resolved evidence';
      if (reason) {
        refusals.push({ uri: statement.uri, quote: statement.quote, reason });
        continue;
      }
      lines.push(`- ${statement.quote.trim()} — evidence: \`${statement.uri}\``);
      claims.push({
        uri: statement.uri,
        quote: statement.quote.trim(),
        page: typeof planPage.path === 'string' ? planPage.path : '(page)',
      });
    }
    if (lines.length) sections.push({ title: section.title.trim(), lines });
  }

  const diagrams = [];
  for (const diagram of story.diagrams ?? []) {
    const code = typeof diagram === 'string' ? diagram : diagram?.code;
    if (isParseableDiagram(code)) diagrams.push(`\`\`\`mermaid\n${String(code).trim()}\n\`\`\``);
    else refusals.push({ uri: '', quote: String(code ?? ''), reason: 'diagram fence is unbalanced or unparseable' });
  }

  const sources = [...new Set(sections.flatMap((section) => section.lines.map((line) => line.match(/`(analyzed:\/\/[^`]+|repo:\/\/[^`]+)`/)?.[1]).filter(Boolean)))].sort();
  const headings = [...sections.map((section) => section.title), 'Sources'];
  const parts = [`# ${title || pageTitle(planPage)}`, '', story.lead.trim() || '_No narrative lead._', ''];
  for (const section of sections) {
    parts.push(`## ${section.title}`, '', ...section.lines, '');
  }
  for (const diagram of diagrams) parts.push(diagram, '');
  parts.push('## Sources', '', ...(sources.length ? sources.map((uri) => `- \`${uri}\``) : ['- (none)']), '');
  parts.push('## On this page', '', tocFor(headings));
  const markdown = `${parts.join('\n').trimEnd()}\n`;

  return { markdown, refusals, claims, sources, title: title || pageTitle(planPage) };
}
