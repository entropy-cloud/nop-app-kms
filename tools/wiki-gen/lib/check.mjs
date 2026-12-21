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

/** 密度告警 code（heuristic）。常量归属本模块；gate.mjs 重新导出。 */
export const DENSITY_CODE = 'WG009';

/**
 * finding code → 认识论类别（owner doc `knowledge-surface-epistemics.md` §6 登记）。
 * 工具只声明已登记类别，不得自行改类（§3/§5）。
 */
export const CLASS_BY_CODE = Object.freeze({
  WG000: 'proved',
  WG001: 'proved',
  WG002: 'proved',
  WG003: 'proved',
  WG004: 'proved',
  WG005: 'proved',
  WG006: 'measured',
  WG007: 'measured',
  WG008: 'proved',
  WG009: 'heuristic',
});

/**
 * 已登记的 `judged` 合法例外（owner doc §5.1）：EV004 = stale/未解析 claim 缺裁决。
 * 它阻塞的是“缺裁决”，不是 measured 输出；判断者与复审入口见 §5.1。
 */
export const REGISTERED_JUDGED_GATES = new Set(['EV004']);

/**
 * 门禁阻塞口径（G4 gate 与 `check` verb 共用，不得各有一套规则）：
 * `severity: error` 且类别为 `proved`，或 code 属显式登记的 `judged` 例外。
 * FAIL-CLOSED：未登记类别的 error finding 仍然阻塞，未来新 code 不会因缺登记而静默放行。
 */
export function isBlockingFinding(finding) {
  if (!finding || finding.severity !== 'error') return false;
  const cls = CLASS_BY_CODE[finding.code];
  if (cls === undefined) return true;
  return cls === 'proved' || REGISTERED_JUDGED_GATES.has(finding.code);
}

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
  return findings.some(isBlockingFinding) ? 2 : 0;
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
    // measured（owner doc §6）：保留可见性，但永不作为门禁阻塞。
    add(FINDING_CODES.compileKey, 'warning', GLOBAL_PAGE, 'compile-key', 'wiki-state.yaml compileKey does not match the captured sourceKernel');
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
        // measured（owner doc §6）：保留可见性，但永不作为门禁阻塞。
        add(FINDING_CODES.deleted, 'warning', page, 'deleted', 'page recorded in wiki-state.yaml was deleted after capture');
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
  // rework queue 保留全部 finding 的排序快照（派生控制面，owner doc §6 measured）；
  // 门禁阻塞只由 exitCodeFor/isBlockingFinding 决定。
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
