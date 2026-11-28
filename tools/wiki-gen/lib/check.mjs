// lib/check.mjs — deterministic wiki gate. Pure file reads and string checks;
// no model calls, no retries, no writes. Findings carry stable codes and keys.

import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { expectedCompileKey, readPlan, readWikiState } from './state.mjs';

export const FINDING_CODES = Object.freeze({
  schema: 'WG000',
  link: 'WG001',
  fence: 'WG002',
  anchor: 'WG003',
  ghost: 'WG004',
  sources: 'WG005',
  compileKey: 'WG006',
  deleted: 'WG007',
  unplanned: 'WG008',
});

const GLOBAL_PAGE = '(wiki)';
const LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;
const ANCHOR_RE = /repo:\/\/[^@\s]+@[^/\s]+\/([^\s#]+)#L(\d+)(?:-L?(\d+))?/g;

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Exported so the renderer can apply the same fence-balance rule before it
// emits a symbol-level diagram. Existing callers are unchanged.
export function unpairedMermaid(lines) {
  let open = null;
  lines.split(/\r?\n/).forEach((line, index) => {
    const mark = /^\s*(`{3,}|~{3,})\s*(.*)$/.exec(line);
    if (!mark) return;
    if (open === null) open = { marker: mark[1][0], length: mark[1].length, lang: mark[2].trim(), line: index + 1 };
    else if (mark[1][0] === open.marker && mark[1].length >= open.length && !mark[2].trim()) open = null;
  });
  return open && /^mermaid\b/i.test(open.lang) ? open : null;
}

async function anchorInRange(dir, match) {
  const [, sourcePath, startText, endText] = match;
  const start = Number(startText);
  const end = endText === undefined ? start : Number(endText);
  const source = path.join(dir, ...sourcePath.split('/'));
  if (!await exists(source)) return false;
  const lineCount = (await readFile(source, 'utf8')).split(/\r?\n/).length;
  return start >= 1 && end >= start && end <= lineCount;
}

function compare(a, b) {
  for (const field of ['page', 'key', 'code']) {
    if (a[field] < b[field]) return -1;
    if (a[field] > b[field]) return 1;
  }
  return 0;
}

export function exitCodeFor(findings) {
  return findings.some((finding) => finding.severity === 'error') ? 2 : 0;
}

// `pagePrefix` lets the gate inspect quarantined drafts (under_review/) without
// changing the `check` verb: the default empty prefix keeps pages/ behavior.
export async function checkWiki(dir, { pagePrefix = '' } = {}) {
  const findings = [];
  const add = (code, severity, page, key, message) => {
    findings.push({ code, severity, page, key, message });
  };

  let plan;
  let state;
  try {
    plan = await readPlan(dir);
  } catch (error) {
    add(FINDING_CODES.schema, 'error', GLOBAL_PAGE, 'schema', `PLAN.yaml: ${error.message}`);
    return finish(findings);
  }
  try {
    state = await readWikiState(dir);
  } catch (error) {
    add(FINDING_CODES.schema, 'error', GLOBAL_PAGE, 'schema', `wiki-state.yaml: ${error.message}`);
    return finish(findings);
  }

  if (state.compileKey !== expectedCompileKey(state.sourceKernel)) {
    add(FINDING_CODES.compileKey, 'error', GLOBAL_PAGE, 'compile-key', 'wiki-state.yaml compileKey does not match the captured sourceKernel');
  }

  const recordedPaths = new Set(state.pages.map((record) => record.path));
  const plannedPaths = new Set();
  for (const entry of plan.pages) {
    const page = entry.path;
    plannedPaths.add(page);
    const file = path.join(dir, pagePrefix, ...page.split('/'));
    let content;
    try {
      content = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (recordedPaths.has(page)) {
        add(FINDING_CODES.deleted, 'error', page, 'deleted', 'page recorded in wiki-state.yaml was deleted after capture');
      } else {
        add(FINDING_CODES.ghost, 'error', page, 'ghost', 'page listed in PLAN.yaml has no file');
      }
      continue;
    }

    for (const match of content.matchAll(LINK_RE)) {
      const raw = match[1].trim();
      const target = raw.split(/[?#]/)[0];
      if (!target || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
      const resolved = path.resolve(path.dirname(file), target);
      if (!await exists(resolved)) {
        add(FINDING_CODES.link, 'error', page, 'link', `broken relative link ${raw}`);
      }
    }

    const fence = unpairedMermaid(content);
    if (fence) add(FINDING_CODES.fence, 'error', page, 'fence', `unpaired mermaid fence opened at line ${fence.line}`);

    for (const match of content.matchAll(ANCHOR_RE)) {
      if (!await anchorInRange(dir, match)) add(FINDING_CODES.anchor, 'error', page, 'anchor', `line anchor out of range: ${match[0]}`);
    }

    if (!/^##\s+Sources\b/m.test(content)) {
      add(FINDING_CODES.sources, 'error', page, 'sources', 'content page has no Sources section');
    }
  }

  const pagesDir = path.join(dir, pagePrefix, 'pages');
  let onDisk = [];
  try {
    onDisk = (await readdir(pagesDir)).filter((name) => name.endsWith('.md'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const name of onDisk) {
    const page = `pages/${name}`;
    if (!plannedPaths.has(page)) {
      add(FINDING_CODES.unplanned, 'warning', page, 'unplanned', 'page file is not listed in PLAN.yaml');
    }
  }

  return finish(findings);
}

function finish(findings) {
  const reworkQueue = findings.slice().sort(compare).map(({ page, key, code, severity }) => ({ page, key, code, severity }));
  return { findings, reworkQueue, exitCode: exitCodeFor(findings) };
}

export function formatReport(result) {
  const lines = [];
  for (const finding of result.findings) {
    lines.push(`[${finding.severity}] ${finding.code} ${finding.page} ${finding.key}: ${finding.message}`);
  }
  lines.push(`rework-queue: ${JSON.stringify(result.reworkQueue)}`);
  return lines.join('\n');
}
