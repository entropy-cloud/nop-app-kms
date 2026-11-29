// lib/lint.mjs — warnings-only navigation/consistency lint (WI4). Karpathy-style
// review hints: orphan pages, missing cross-references, unanchored concepts and
// contradictory claims. Lint NEVER writes, NEVER runs the gate and NEVER emits
// an error severity: it is an advisory layer beside the deterministic gate.
//
// Node builtins and sibling wiki-gen modules only; no cross-package import.

import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { readPlan } from './state.mjs';
import { parseYaml } from './yaml.mjs';

export const LINT_CODES = Object.freeze({
  orphan: 'LINT001',
  xref: 'LINT002',
  unanchored: 'LINT003',
  contradiction: 'LINT004',
});

const LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;
const ANCHOR_RE = /analyzed:\/\/|repo:\/\//;
const SECTION_RE = /^##\s+([^\s#].*?)\s*$/;
const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did',
  'can', 'could', 'will', 'would', 'shall', 'should', 'has', 'have', 'had', 'to',
  'of', 'in', 'on', 'for', 'and', 'or', 'with', 'this', 'that', 'it',
]);
const POSITIVE = new Set([
  'support', 'supports', 'supported', 'accept', 'accepts', 'accepted', 'allow',
  'allows', 'include', 'includes', 'require', 'requires', 'enable', 'enabled',
  'true', 'confirm', 'confirmed', 'valid', 'validated',
]);
const NEGATIVE = new Set([
  'not', 'never', 'no', 'cannot', 'false', 'disable', 'disabled', 'reject',
  'rejected', 'unsupported', 'deny', 'denied', 'fail', 'failed', 'invalid',
]);

function compare(a, b) {
  for (const field of ['page', 'key', 'code', 'message']) {
    if (a[field] < b[field]) return -1;
    if (a[field] > b[field]) return 1;
  }
  return 0;
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return null;
    throw error;
  }
}

async function isDir(file) {
  try {
    return (await stat(file)).isDirectory();
  } catch {
    return false;
  }
}

async function listMarkdown(dir) {
  const out = [];
  async function walk(current) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
    }
  }
  await walk(dir);
  return out.sort();
}

/**
 * Normalize a markdown link target to a wiki-relative page path. External links,
 * pure anchors and protocol-relative targets are not page references.
 */
function resolvePageTarget(fromFile, wikiDir, raw) {
  const target = raw.split(/[?#]/)[0].trim();
  if (!target || target.startsWith('#') || target.startsWith('//')
    || /^[a-z][a-z0-9+.-]*:/i.test(target)) return null;
  const resolved = path.resolve(path.dirname(fromFile), target);
  const rel = path.relative(wikiDir, resolved).split(path.sep).join('/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel;
}

function sourceLinks(file, wikiDir, text) {
  const targets = new Set();
  for (const match of String(text ?? '').matchAll(LINK_RE)) {
    const target = resolvePageTarget(file, wikiDir, match[1]);
    if (target) targets.add(target);
  }
  return targets;
}

function unanchoredKeys(pagePath, text) {
  const keys = [];
  let fence = null;
  let section = '';
  String(text ?? '').split(/\r?\n/).forEach((line, index) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line);
    if (mark) {
      if (!fence) fence = mark[1][0];
      else if (mark[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const heading = SECTION_RE.exec(line);
    if (heading) {
      section = heading[1].trim();
      return;
    }
    const body = line.trim();
    if (!body || /^(#{1,6}\s|[-*>]\s*$)/.test(body)) return;
    if (/^(Sources|On this page)$/i.test(section)) return;
    if (body.startsWith('- ') && /^\[/.test(body.slice(2))) return;
    if (body.length < 24 || ANCHOR_RE.test(body)) return;
    if (!/[.!?](?:\s|$)/.test(body)) return;
    keys.push(`unanchored:${index + 1}`);
  });
  return keys;
}

function claimTopic(statement) {
  const tokens = String(statement ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const polarity = {
    positive: tokens.some((token) => POSITIVE.has(token)),
    negative: tokens.some((token) => NEGATIVE.has(token)),
  };
  const topic = tokens
    .filter((token) => !STOPWORDS.has(token) && !POSITIVE.has(token) && !NEGATIVE.has(token))
    .map((token) => (token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token))
    .join(' ');
  return { topic, polarity };
}

function contradictions(claims) {
  const groups = new Map();
  for (const claim of claims) {
    if (!claim || typeof claim.statement !== 'string') continue;
    const { topic, polarity } = claimTopic(claim.statement);
    if (!topic || (!polarity.positive && !polarity.negative)) continue;
    if (!groups.has(topic)) groups.set(topic, { positive: [], negative: [] });
    if (polarity.positive) groups.get(topic).positive.push(claim.claimKey ?? '?');
    if (polarity.negative) groups.get(topic).negative.push(claim.claimKey ?? '?');
  }
  const out = [];
  for (const [topic, group] of groups) {
    if (!group.positive.length || !group.negative.length) continue;
    out.push({
      key: `contradiction:${topic}`,
      message: `conflicting claim polarity for "${topic}": ${[...group.positive, ...group.negative].sort().join(', ')}`,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * Lint a wiki directory. Findings are always warnings and `exitCode` is always
 * 0; the caller never folds them into a gate result or raises their severity.
 */
export async function lintWiki(wikiDir) {
  if (!wikiDir) throw new Error('lintWiki: wikiDir is required');
  const root = path.resolve(wikiDir);
  let plan = { pages: [] };
  try {
    plan = await readPlan(root);
  } catch {
    // Lint is advisory: a missing/invalid PLAN must not become a gate error.
  }
  const plannedPaths = new Set(
    (Array.isArray(plan.pages) ? plan.pages : [])
      .map((page) => (typeof page?.path === 'string' ? page.path : ''))
      .filter(Boolean),
  );

  const publishedDir = path.join(root, 'pages');
  const pagesDir = await isDir(publishedDir) ? publishedDir : path.join(root, 'under_review', 'pages');
  const pageFiles = await listMarkdown(pagesDir);
  const pagePaths = pageFiles.map((file) => path.relative(root, file).split(path.sep).join('/'));
  const known = new Set([...pagePaths, ...plannedPaths]);

  const texts = new Map();
  await Promise.all(pageFiles.map(async (file, index) => {
    texts.set(pagePaths[index], await readText(file));
  }));

  const inbound = new Map();
  const addLink = (source, target) => {
    if (!known.has(target) || target === source) return;
    if (!inbound.has(target)) inbound.set(target, new Set());
    inbound.get(target).add(source);
  };
  for (const [pagePath, text] of texts) {
    for (const target of sourceLinks(path.join(root, pagePath), root, text)) addLink(pagePath, target);
  }
  const indexPath = path.join(root, 'index.md');
  const indexText = await readText(indexPath);
  if (indexText !== null) {
    for (const target of sourceLinks(indexPath, root, indexText)) addLink('index.md', target);
  }

  const findings = [];
  const add = (code, pagePath, key, message) => {
    findings.push({ code, severity: 'warning', page: pagePath, key, message });
  };

  for (const pagePath of pagePaths) {
    if (!inbound.has(pagePath)) {
      add(LINT_CODES.orphan, pagePath, 'orphan', 'page has no inbound link from index.md or another page');
    }
    for (const key of unanchoredKeys(pagePath, texts.get(pagePath))) {
      add(LINT_CODES.unanchored, pagePath, key, 'narrative sentence has no evidence anchor');
    }
  }

  for (const page of Array.isArray(plan.pages) ? plan.pages : []) {
    if (!page || !Array.isArray(page.relatedPages)) continue;
    for (const related of page.relatedPages) {
      if (typeof related !== 'string' || !related) continue;
      const target = resolvePageTarget(path.join(root, String(page.path)), root, related);
      if (!target || !known.has(target) || !pagePaths.includes(target)) {
        add(LINT_CODES.xref, String(page.path), `xref:${related}`, `relatedPages target has no page file: ${related}`);
      }
    }
  }

  const claimsText = await readText(path.join(root, 'claims.yaml'));
  if (claimsText !== null) {
    try {
      const doc = parseYaml(claimsText);
      const claims = Array.isArray(doc) ? doc : (Array.isArray(doc?.claims) ? doc.claims : []);
      for (const item of contradictions(claims)) {
        add(LINT_CODES.contradiction, '(wiki)', item.key, item.message);
      }
    } catch {
      // Malformed claims are an advisory no-op here; the gate owns that finding.
    }
  }

  findings.sort(compare);
  const codes = [...new Set(findings.map((finding) => finding.code))].sort();
  return { findings, codes, warnings: findings.length, exitCode: 0, scope: pagePaths.length ? 'pages' : 'drafts' };
}

export function formatLintReport(result) {
  const lines = (result.findings ?? []).map((finding) => (
    `[${finding.severity}] ${finding.code} ${finding.page} ${finding.key}: ${finding.message}`
  ));
  lines.push(`lint: ${result.warnings ?? 0} warning(s)`);
  return lines.join('\n');
}
