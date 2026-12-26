#!/usr/bin/env node
/**
 * customization-registry.mjs — erp customization guides → customization-point registry
 * + `knowledge-report-v1` projection.
 *
 * Plan: docs/plans/erp-customization-qa/2026-12-23-0011-wi7-customization-registry-plan.md
 * Category authority: docs/design/knowledge-surface-epistemics.md (§1–§5). This tool only
 * declares already-registered classes: measured for entries whose fields are explicit
 * source text, heuristic for entries whose upgrade impact can only be inferred.
 *
 * Input (pinned): exactly the 20 SOURCE_DOCS below (overridable with `--sources
 * <manifest.json>`), read from the erp checkout. Nothing else is read; a missing source
 * is an error. The erp checkout is read-only.
 *
 * Output (deterministic, no timestamps, repeated runs byte-identical):
 *   <output>/registry.json         the registry package (entries, per-source/per-table
 *                                 totals, diagnostics)
 *   <output>/registry-report.json  a knowledge-report-v1: measured entries are facts,
 *                                 heuristic entries are signals, checks/judgments stay
 *                                 empty (no proved derivation, no fabricated judged entry)
 *
 * CLI:
 *   node tools/customization-registry.mjs [--input <erp-root>] [--output <dir>] [--verify]
 *   node tools/customization-registry.mjs --self-test
 * `--input` defaults to ERP_DIR ?? DEFAULT_INPUT. With `--verify` and `--input` the tool
 * extracts first and verifies the written package; with `--verify --output` only it
 * verifies an existing package read-only.
 * Exit codes: 0 complete · 1 error-level (schema, missing source, in-package broken
 * link, a source with 0 entries; on any error-level diagnostic NOTHING is written —
 * the target directory is left untouched) · 2 usage/IO.
 *
 * Decisions taken while executing the plan (the plan pins the rest):
 *
 * 1. Markdown model: ATX headings, GFM tables, blockquotes, list items, fenced code
 *    blocks (opaque: their content is never parsed as markdown), links and inline code.
 *    H1/H2 drive sections; H3+ stay inside the current H2 so `###` sub-blocks do not lose
 *    their section. All other lines degrade to paragraph text; only malformed tables
 *    (header/separator or row cell-count mismatch) and unclosed fences become
 *    diagnostics. No third-party parser.
 * 2. Means mapping is mechanical (prefix → identity → keyword table). A keyword hit is
 *    a normalization, not an inference: it never changes the epistemic class by itself.
 *    Multiple keyword hits take the first table entry and record a diagnostic; a total
 *    miss records `means: 'unmapped'` and a diagnostic. Alternatives use the same chain
 *    (the schema's `means: null` allowance stays unused: the pinned rule says every
 *    failure is `unmapped`).
 * 3. `recommendedPoint.label` is always source text (cell text, H1, bold lead). For a
 *    table that pins no detail column, `detail` is '' (an absent value, never invented);
 *    recipes pin 配置做法 as detail, the capability overview pins 适用场景.
 * 4. Capability-overview constraints render each of the four pinned columns as
 *    `<column header>: <cell text>` so 实际启用 (the empirical state) stays identifiable.
 * 5. Upgrade impact is negation-first (a first sentence starting with 无 or containing
 *    零影响 is `none`), then keyword grading high > medium > low > none > unknown. A
 *    keyword immediately preceded by a negation character (不/无/零/未/非) does not
 *    count, generalizing the same negation-first principle (e.g. 不冲突 is not 冲突).
 *    `basis` is declared for an 升级影响 table cell or an explicit level word, inferred
 *    when only the keyword mapping produced the level from an upgrade-impact paragraph,
 *    absent when the source has no upgrade-impact statement.
 * 6. Epistemic class: measured iff every field is explicit source text and
 *    `upgradeImpact.basis !== 'inferred'`; otherwise heuristic. proved/judged are never
 *    produced. Every entry carries `epistemicReason`.
 * 7. Signal scores are the plan's uncalibrated source-type values (table 1.0, paragraph
 *    0.6, keyword 0.4) with a flat uncalibrated confidence of 0.4; calibration is the
 *    registered successor in the plan's `Deferred But Adjudicated`.
 * 8. Evidence paths keep only the pinned shapes (`_vfs/…`, `module-*`, `docs/…`,
 *    `*.md`, `*.xml`, `*.yaml`, plus http(s) as external) from inline code spans and
 *    link targets; `kind` is doc for `docs/`/`*.md`, code otherwise, external for URLs.
 *    They are deduped by (path, file, line) and sorted. Before anything is written, each
 *    non-external evidence path is resolved against the erp root: an existing file keeps
 *    its kind, a directory becomes `unresolved-dir`, a missing path becomes `unresolved`.
 *    Unresolved evidence never silently backs a `measured` claim: it is visible per
 *    entry (`kind`) and aggregated in `totals.evidenceByResolution` (the epistemic class
 *    itself stays provenance-based, see the WI2 decision in the plan receipts).
 * 9. The package manifest carries a per-source content fingerprint: `sourceManifest`
 *    maps every source path to `{ sha256, bytes }` of the exact text that produced the
 *    package, so `baseline-check` / manual diff can detect source drift.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  buildKnowledgeReport,
  canonicalJson,
  compareUtf8,
  makeFact,
  makeSignal,
  serializeReport,
  validateKnowledgeReport,
} from './knowledge-report.mjs';

export const TOOL = Object.freeze({ name: 'customization-registry', version: '1.0.0' });
export const DEFAULT_INPUT = '/Volumes/data2/app/nop-app-erp';
export const DEFAULT_OUTPUT = 'analyzed/erp-customization-registry';
export const REGISTRY_SCHEMA = 'customization-registry-v1';
export const REPORT_DOMAIN = 'customization-registry';
export const REGISTRY_FILE = 'registry.json';
export const REPORT_FILE = 'registry-report.json';

/** The pinned 20-source set (erp HEAD after f7ca276d7 moved the guides to `guide/`). */
export const SOURCE_DOCS = Object.freeze([
  'docs/architecture/customization-capabilities.md',
  'guide/impl-guide/README.md',
  'guide/impl-guide/feature-flags.md',
  'guide/impl-guide/dictionaries.md',
  'guide/impl-guide/voucher-templates.md',
  'guide/impl-guide/master-data-config.md',
  'guide/impl-guide/permissions-config.md',
  'guide/impl-guide/deployment-config.md',
  'guide/impl-guide/recipes.md',
  'guide/dev-guide/README.md',
  'guide/dev-guide/decision-matrix.md',
  'guide/dev-guide/model-first.md',
  'guide/dev-guide/delta-customization.md',
  'guide/dev-guide/reserved-layer.md',
  'guide/dev-guide/processor-extension.md',
  'guide/dev-guide/derived-fields.md',
  'guide/dev-guide/dynamic-models.md',
  'guide/dev-guide/module-assembly.md',
  'guide/dev-guide/tenant-overlay.md',
  'guide/dev-guide/verification-checklist.md',
]);

/** The active source set: SOURCE_DOCS by default, `--sources <manifest.json>` overrides. */
let SOURCES = SOURCE_DOCS;
export function setSources(list) {
  if (!Array.isArray(list) || list.length === 0 || list.some((rel) => typeof rel !== 'string' || !rel)) {
    throw new UsageError('--sources manifest must be a JSON array of non-empty paths (or {"sources": [...]})');
  }
  SOURCES = Object.freeze([...list]);
}
export function activeSources() {
  return SOURCES;
}

const CAP_DOC = SOURCE_DOCS[0];
const IMPL_README = SOURCE_DOCS[1];
const RECIPES = 'guide/impl-guide/recipes.md';
const DEV_README = SOURCE_DOCS[9];
const DECISION_MATRIX = SOURCE_DOCS[10];
const VERIFICATION = SOURCE_DOCS[19];

/** Pinned table row counts; --verify rejects a real-corpus run that loses rows. */
export const TABLE_EXPECTATIONS = Object.freeze({
  [DECISION_MATRIX]: 15,
  [RECIPES]: 10,
  [`${CAP_DOC}#capability-overview`]: 8,
  [`${CAP_DOC}#capability-matrix`]: 11,
});

export const ENTRY_TYPES = Object.freeze([
  'decision-row',
  'capability-row',
  'means-surface',
  'config-surface',
  'verification-item',
  'upgrade-path',
]);
export const MEANS = Object.freeze([
  'config',
  'model-first',
  'delta',
  'reserved-layer',
  'processor',
  'bizloader',
  'eav-dyn',
  'module-assembly',
  'tenant',
  'verification',
  'unmapped',
]);
export const EVIDENCE_KINDS = Object.freeze(['code', 'doc', 'external', 'unresolved', 'unresolved-dir']);
/** Evidence kinds that resolve to something checkable (file on disk / external URL). */
export const RESOLVED_EVIDENCE_KINDS = Object.freeze(['code', 'doc', 'external']);
export const UPGRADE_LEVELS = Object.freeze(['none', 'low', 'medium', 'high', 'unknown']);
export const UPGRADE_BASES = Object.freeze(['declared', 'inferred', 'absent']);
export const EPISTEMIC_CLASSES = Object.freeze(['measured', 'heuristic']);
export const ENTRY_KEYS = Object.freeze([
  'id',
  'entryType',
  'requirementCategory',
  'recommendedPoint',
  'alternatives',
  'constraints',
  'upgradeImpact',
  'evidencePaths',
  'source',
  'epistemic',
  'epistemicReason',
]);

/** Uncalibrated signal confidence (registered successor: plan `Deferred But Adjudicated`). */
export const SIGNAL_CONFIDENCE = 0.4;

const sha256Hex = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

const MEANS_FILES = Object.freeze({
  'model-first.md': 'model-first',
  'delta-customization.md': 'delta',
  'reserved-layer.md': 'reserved-layer',
  'processor-extension.md': 'processor',
  'derived-fields.md': 'bizloader',
  'dynamic-models.md': 'eav-dyn',
  'module-assembly.md': 'module-assembly',
  'tenant-overlay.md': 'tenant',
});

/** Capability names pinned by the plan (identity mapping, checked before keywords). */
const CAPABILITY_MEANS = Object.freeze([
  ['配置驱动', 'config'],
  ['扩展字段（EAV）', 'eav-dyn'],
  ['nop-dyn 动态实体', 'eav-dyn'],
  ['Delta 定制', 'delta'],
  ['task.xml 编排', 'delta'],
  ['非下划线扩展层', 'reserved-layer'],
  ['模块化组装', 'module-assembly'],
  ['BizModel/Processor 手写', 'processor'],
]);

/** Keyword table, in pinned priority order: the first hit wins. */
const MEANS_KEYWORDS = Object.freeze([
  ['model-first', /源模型|改 xmeta|改 ORM|重新生成|codegen/i],
  ['delta', /Delta|差量|_delta|同名 Bean|task\.xml/i],
  ['reserved-layer', /保留层|非下划线/],
  ['processor', /Processor|派生覆盖|per-mutation/i],
  ['bizloader', /BizLoader|gen-control/i],
  ['eav-dyn', /EAV|扩展字段|nop-dyn|动态实体/i],
  ['module-assembly', /模块化组装|组装|裁剪/],
  ['tenant', /租户|多租户|_tenant/],
  ['config', /配置|参数|字典|开关|科目映射|编码规则/],
  ['verification', /验证|清单|检查/],
]);

const LETTER_MEANS = Object.freeze({
  A: 'model-first',
  B: 'delta',
  C: 'reserved-layer',
  D: 'processor',
  E: 'bizloader',
  F: 'eav-dyn',
  G: 'module-assembly',
  H: 'tenant',
});

/** Upgrade-impact keyword levels, highest first (pinned order). */
const IMPACT_KEYWORDS = Object.freeze([
  ['high', /冲突|破坏|不兼容|需要迁移/g],
  ['medium', /再合并|对账|重新生成/g],
  ['low', /自动合并|重新合并|保留/g],
  ['none', /无影响|零影响/g],
]);

const NEGATION_CHARS = '不无零未非';

class UsageError extends Error {}

/* ------------------------------------------------------------------ *
 * Markdown model (restricted, zero dependency)
 * ------------------------------------------------------------------ */

/** Split a GFM table row on unescaped `|` outside inline-code spans. */
export function splitTableRow(line) {
  const cells = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && line[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current);
  if (cells.length && cells[0].trim() === '') cells.shift();
  if (cells.length && cells[cells.length - 1].trim() === '') cells.pop();
  return cells.map((c) => c.trim());
}

function isSeparatorRow(line) {
  if (!line.includes('|')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isTableStart(lines, i) {
  return i + 1 < lines.length && lines[i].includes('|') && isSeparatorRow(lines[i + 1]);
}

function listMatch(line) {
  const m = /^(\s*)(?:(\d+)[.)]|([-*+]))\s+(.*)$/.exec(line);
  if (!m) return null;
  return { indent: m[1].length, ordered: m[2] !== undefined, text: m[4] };
}

function isBlockStart(lines, i) {
  const line = lines[i];
  if (/^\s*(`{3,}|~{3,})/.test(line)) return true;
  if (/^#{1,6}\s+/.test(line)) return true;
  if (/^\s*>/.test(line)) return true;
  if (listMatch(line)) return true;
  if (isTableStart(lines, i)) return true;
  return false;
}

/**
 * Parse one source document into ordered blocks. Each block keeps its starting line
 * number; tables keep every data row's line number. Diagnostics carry no file (the
 * caller adds it).
 */
export function parseMarkdown(text) {
  const lines = String(text).split(/\r?\n/);
  const blocks = [];
  const diagnostics = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const marker = fence[1];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        const m = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[j]);
        if (m && m[1][0] === marker[0] && m[1].length >= marker.length) {
          closed = true;
          break;
        }
        j++;
      }
      if (!closed) diagnostics.push({ line: i + 1, reason: 'unclosed code fence' });
      blocks.push({ type: 'fence', line: i + 1, endLine: closed ? j + 1 : lines.length, closed });
      i = closed ? j + 1 : lines.length;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim(), line: i + 1 });
      i++;
      continue;
    }
    if (isTableStart(lines, i)) {
      const header = splitTableRow(line);
      const separator = splitTableRow(lines[i + 1]);
      if (header.length !== separator.length) {
        diagnostics.push({
          line: i + 2,
          reason: `table separator has ${separator.length} cells, header has ${header.length}`,
        });
      }
      const rows = [];
      let j = i + 2;
      while (j < lines.length && lines[j].trim() !== '' && lines[j].includes('|')) {
        const cells = splitTableRow(lines[j]);
        if (cells.length !== header.length) {
          diagnostics.push({
            line: j + 1,
            reason: `table row has ${cells.length} cells, header has ${header.length}`,
          });
        } else {
          rows.push({ cells, line: j + 1 });
        }
        j++;
      }
      blocks.push({ type: 'table', header, rows, line: i + 1 });
      i = j;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const start = i;
      const parts = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        parts.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'paragraph', quote: true, text: parts.join('\n').trim(), line: start + 1 });
      continue;
    }
    const item = listMatch(line);
    if (item) {
      const { indent, ordered } = item;
      const start = i;
      const items = [];
      while (i < lines.length) {
        const m = listMatch(lines[i]);
        if (!m || m.indent !== indent || m.ordered !== ordered) break;
        const itemLine = i + 1;
        let itemText = m.text;
        i++;
        while (i < lines.length) {
          const cont = lines[i];
          if (cont.trim() === '') break;
          if (/^\s{2,}\S/.test(cont) && !listMatch(cont) && !/^#{1,6}\s+/.test(cont.trim())) {
            itemText += ` ${cont.trim()}`;
            i++;
            continue;
          }
          break;
        }
        items.push({ text: itemText, line: itemLine });
      }
      blocks.push({ type: 'list', ordered, items, line: start + 1 });
      continue;
    }
    const start = i;
    const parts = [];
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines, i)) {
      parts.push(lines[i].trim());
      i++;
    }
    blocks.push({ type: 'paragraph', quote: false, text: parts.join('\n'), line: start + 1 });
  }
  // Section annotation: every block knows its enclosing H2 (else H1) title.
  let h1 = '';
  let h2 = '';
  for (const block of blocks) {
    if (block.type === 'heading') {
      if (block.level === 1) {
        h1 = block.text;
        h2 = '';
      } else if (block.level === 2) {
        h2 = block.text;
      }
    }
    block.section = h2 || h1 || '';
  }
  return { blocks, diagnostics };
}

function h1Of(doc) {
  return doc.blocks.find((b) => b.type === 'heading' && b.level === 1) ?? null;
}

/** Paragraphs (and list items) inside H2 sections whose title matches `matcher`. */
function sectionParagraphs(doc, matcher) {
  const out = [];
  for (const block of doc.blocks) {
    if (!matcher(block.section ?? '')) continue;
    if (block.type === 'paragraph') out.push({ text: block.text, line: block.line, quote: block.quote, section: block.section });
    else if (block.type === 'list') for (const item of block.items) out.push({ text: item.text, line: item.line, quote: false, section: block.section });
  }
  return out;
}

function findTable(doc, predicate) {
  return doc.blocks.find((b) => b.type === 'table' && predicate(b)) ?? null;
}

function findList(doc, sectionMatcher, ordered) {
  return doc.blocks.find((b) => b.type === 'list' && (ordered === undefined || b.ordered === ordered)
    && sectionMatcher(b.section ?? '')) ?? null;
}

/** First sentence: up to the first full stop; the whole text when none exists. */
export function firstSentence(text) {
  const t = String(text ?? '').trim();
  if (!t) return '';
  const m = /^[\s\S]*?[。！？]/.exec(t);
  return (m ? m[0] : t).trim();
}

function boldLead(text) {
  const m = /^\*\*(.+?)\*\*/.exec(String(text).trim());
  return m ? m[1].trim() : null;
}

/**
 * First path-like target of a cell: a markdown link target, else the first inline-code
 * span (the recipes 详情 column writes plain paths as inline code, not links).
 */
function firstDetailPath(text) {
  const link = /\[[^\]]*\]\(([^)\s]+)\)/.exec(String(text));
  if (link) return link[1];
  const code = /`([^`\n]+)`/.exec(String(text));
  return code ? code[1] : null;
}

/** All text spans of a document (fences excluded) for whole-file evidence. */
function allTexts(doc) {
  const out = [];
  for (const block of doc.blocks) {
    if (block.type === 'heading' || block.type === 'paragraph') out.push({ text: block.text, line: block.line });
    else if (block.type === 'list') for (const item of block.items) out.push({ text: item.text, line: item.line });
    else if (block.type === 'table') for (const row of block.rows) out.push({ text: row.cells.join(' | '), line: row.line });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Means normalization (mechanical, pinned priority)
 * ------------------------------------------------------------------ */

function letterPrefix(text) {
  const m = /^([A-H])(?=$|[\s、,，:：])/.exec(String(text).trim());
  return m ? LETTER_MEANS[m[1]] : null;
}

function identityMeans(text) {
  const t = String(text);
  for (const [phrase, means] of CAPABILITY_MEANS) if (t.includes(phrase)) return { means, hit: phrase };
  for (const [base, means] of Object.entries(MEANS_FILES)) {
    if (t.includes(base) || t.includes(base.replace(/\.md$/, ''))) return { means, hit: base };
  }
  if (/erp-impl-guide\/README\.md|impl-guide\/README/.test(t)) return { means: 'config', hit: 'erp-impl-guide/README.md' };
  return null;
}

function keywordMeans(text) {
  const t = String(text);
  return MEANS_KEYWORDS.filter(([, re]) => re.test(t)).map(([means]) => means);
}

/**
 * Resolve means with the pinned priority: explicit A–H letter prefix → identity
 * mapping → keyword table (first hit; multiple hits are reported by the caller as a
 * diagnostic) → `unmapped`.
 */
export function resolveMeans(text) {
  const prefix = letterPrefix(text);
  if (prefix) return { means: prefix, path: 'prefix', hits: [] };
  const identity = identityMeans(text);
  if (identity) return { means: identity.means, path: 'identity', hits: [] };
  const hits = keywordMeans(text);
  if (hits.length) return { means: hits[0], path: 'keyword', hits };
  return { means: 'unmapped', path: 'unmapped', hits: [] };
}

/* ------------------------------------------------------------------ *
 * Upgrade impact (negation-first, keyword graded)
 * ------------------------------------------------------------------ */

function hasUnnegatedMatch(text, re) {
  const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of String(text).matchAll(rx)) {
    const before = String(text).slice(0, m.index).trimEnd().slice(-1);
    if (before && NEGATION_CHARS.includes(before)) continue;
    return true;
  }
  return false;
}

function explicitLevelWord(text) {
  const t = String(text).trim();
  if (/^(无|低|中|高)(?:[。；，,.\s（(]|$)/.test(t)) return true;
  return /(?:升级影响|影响)[：:]\s*(无|低|中|高)/.test(t);
}

/**
 * Pinned upgrade-impact rule: first sentence starting with 无 or containing 零影响 is
 * `none` (negation first); otherwise high > medium > low > none > unknown by keyword.
 * `basis`: declared for an 升级影响 table cell or an explicit level word, inferred when
 * only keywords graded an upgrade-impact paragraph, absent without any statement.
 */
export function computeUpgradeImpact({ text = null, fromCell = false } = {}) {
  if (text === null || text === undefined || String(text).trim() === '') {
    return { level: 'unknown', basis: 'absent', text: '', diagnostics: [] };
  }
  const t = String(text).trim();
  const first = firstSentence(t);
  const negationFirst = /^无/.test(first) || first.includes('零影响');
  const hits = IMPACT_KEYWORDS.filter(([, re]) => hasUnnegatedMatch(t, re)).map(([level]) => level);
  const level = negationFirst ? 'none' : (hits[0] ?? 'unknown');
  const diagnostics = [];
  if (hits.length > 1) diagnostics.push(`multiple upgrade-impact levels (${hits.join(', ')}); took ${level}`);
  let basis;
  if (fromCell) basis = 'declared';
  else if (negationFirst || explicitLevelWord(t)) basis = 'declared';
  else basis = 'inferred';
  return { level, basis, text: t, diagnostics };
}

/* ------------------------------------------------------------------ *
 * Evidence paths
 * ------------------------------------------------------------------ */

/** Pinned path shapes: `_vfs/…`, `module-*`, `docs/…`, `*.md`, `*.xml`, `*.yaml`, http(s). */
export function pathKind(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return 'external';
  if (t.startsWith('docs/') || /\.md$/i.test(t)) return 'doc';
  if (t.startsWith('_vfs/') || t.includes('module-') || /\.(xml|ya?ml)$/i.test(t)) return 'code';
  return null;
}

/** Deduped, sorted evidence for one entry; every item keeps its source file:line. */
function evidenceFor(file, texts) {
  const byKey = new Map();
  for (const { text, line } of texts) {
    if (typeof text !== 'string' || !text) continue;
    const candidates = [];
    for (const m of text.matchAll(/`([^`\n]+)`/g)) candidates.push(m[1]);
    for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) candidates.push(m[1]);
    for (const candidate of candidates) {
      const kind = pathKind(candidate);
      if (!kind) continue;
      const value = candidate.trim();
      const key = `${value}\u0000${file}\u0000${line}`;
      if (!byKey.has(key)) byKey.set(key, { path: value, file, line, kind });
    }
  }
  return [...byKey.values()].sort((a, b) => compareUtf8(a.path, b.path)
    || compareUtf8(a.file, b.file)
    || a.line - b.line);
}

/* ------------------------------------------------------------------ *
 * Entry construction
 * ------------------------------------------------------------------ */

function constraint(text, file, line) {
  return { text: String(text).trim(), file, line };
}

function dedupeBy(items, keyOf) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function epistemicReasonFor(entry) {
  if (entry.epistemic === 'heuristic') {
    return `heuristic: 字段来自显式原文，但 upgradeImpact 级别只能由关键词映射推断（basis=inferred；level=${entry.upgradeImpact.level}）`;
  }
  return entry.upgradeImpact.basis === 'absent'
    ? 'measured: 所有字段来自显式表格单元/段落原文；源无升级影响陈述（basis=absent）'
    : `measured: 所有字段来自显式表格单元/段落原文；upgradeImpact 级别为显式声明（basis=${entry.upgradeImpact.basis}）`;
}

/** Uncalibrated source-type score (pinned values): table 1.0, paragraph 0.6, keyword 0.4. */
export function signalScoreFor({ origin, meansPath }) {
  if (origin === 'table') return 1.0;
  if (meansPath === 'keyword' || meansPath === 'unmapped') return 0.4;
  return 0.6;
}

function noteMeans(out, file, line, text, resolved) {
  if (resolved.path === 'unmapped') {
    out.diagnostics.push({ file, line, reason: `means unmapped for "${text}"`, severity: 'diagnostic' });
  } else if (resolved.hits.length > 1) {
    out.diagnostics.push({
      file,
      line,
      reason: `multiple means keywords for "${text}" (${resolved.hits.join(', ')}); took ${resolved.means}`,
      severity: 'diagnostic',
    });
  }
}

function addEntry(out, fields) {
  const {
    file,
    line,
    section,
    entryType,
    requirementCategory,
    means,
    meansPath = 'identity',
    label,
    detail = '',
    alternatives = [],
    constraints = [],
    upgradeImpactText = null,
    upgradeImpactCell,
    evidenceTexts = [],
    origin = 'paragraph',
  } = fields;
  const impact = upgradeImpactCell !== undefined
    ? computeUpgradeImpact({ text: upgradeImpactCell, fromCell: true })
    : computeUpgradeImpact({ text: upgradeImpactText });
  for (const reason of impact.diagnostics) out.diagnostics.push({ file, line, reason, severity: 'diagnostic' });
  const id = `cp-${sha256Hex(canonicalJson({ sourceFile: file, sourceLine: line, entryType, requirementCategory, means })).slice(0, 12)}`;
  const entry = {
    id,
    entryType,
    requirementCategory,
    recommendedPoint: { means, label, detail },
    alternatives: dedupeBy(
      alternatives.map((a) => ({ label: a.label, means: a.means })),
      (a) => `${a.label}\u0000${a.means}`,
    ).sort((a, b) => compareUtf8(a.label, b.label)),
    constraints: dedupeBy(
      constraints.filter(Boolean).map((c) => ({ text: c.text, file: c.file, line: c.line })),
      (c) => `${c.text}\u0000${c.file}\u0000${c.line}`,
    ).sort((a, b) => compareUtf8(a.text, b.text)),
    upgradeImpact: { level: impact.level, basis: impact.basis, text: impact.text },
    evidencePaths: evidenceFor(file, evidenceTexts),
    source: { file, line, section },
    epistemic: impact.basis === 'inferred' ? 'heuristic' : 'measured',
    epistemicReason: '',
  };
  entry.epistemicReason = epistemicReasonFor(entry);
  // Internal projection metadata: non-enumerable so the serialized registry stays closed.
  Object.defineProperty(entry, '_origin', { value: origin, enumerable: false });
  Object.defineProperty(entry, '_meansPath', { value: meansPath, enumerable: false });
  Object.defineProperty(entry, '_signalScore', {
    value: signalScoreFor({ origin, meansPath }),
    enumerable: false,
  });
  out.entries.push(entry);
}

/* ------------------------------------------------------------------ *
 * Per-document extraction
 * ------------------------------------------------------------------ */

function detailFallback(doc) {
  for (const name of ['位置', '步骤']) {
    for (const block of doc.blocks) {
      if (!(block.section ?? '').startsWith(name)) continue;
      if (block.type === 'paragraph') return firstSentence(block.text);
      if (block.type === 'list' && block.items.length) return firstSentence(block.items[0].text);
    }
  }
  const h1 = h1Of(doc);
  return h1 ? h1.text : '';
}

function boundaryParagraphs(doc) {
  const out = sectionParagraphs(doc, (title) => /适用|^边界/.test(title));
  for (const block of doc.blocks) {
    if (block.type === 'paragraph' && block.quote && block.text.includes('边界')) {
      out.push({ text: block.text, line: block.line, quote: true });
    }
  }
  return out;
}

function mechanismFirstSentence(doc) {
  for (const block of doc.blocks) {
    if (!/^机制/.test(block.section ?? '')) continue;
    if (block.type === 'paragraph') return firstSentence(block.text);
  }
  return '';
}

function extractMeansSurface(file, doc, out) {
  const h1 = h1Of(doc);
  const title = h1 ? h1.text : file;
  const means = MEANS_FILES[path.posix.basename(file)];
  const constraints = sectionParagraphs(doc, (t) => /^升级影响|^已知陷阱|^实证状态与升级影响/.test(t));
  // Upgrade impact comes only from upgrade-impact sections: 已知陷阱 is a constraint,
  // not an upgrade statement, so it never manufactures a `basis: inferred` entry.
  const upgradeParas = constraints.filter((p) => /^升级影响|^实证状态与升级影响/.test(p.section));
  addEntry(out, {
    file,
    line: h1 ? h1.line : 1,
    section: title,
    entryType: 'means-surface',
    requirementCategory: title.replace(/^手段\s*[A-H]\s*[：:]\s*/, ''),
    means,
    meansPath: 'file',
    label: title,
    detail: detailFallback(doc),
    constraints: constraints.map((p) => constraint(p.text, file, p.line)),
    upgradeImpactText: upgradeParas.length ? upgradeParas.map((p) => p.text).join('\n') : null,
    evidenceTexts: allTexts(doc),
    origin: 'paragraph',
  });
}

function extractConfigSurface(file, doc, out) {
  const h1 = h1Of(doc);
  const title = h1 ? h1.text : file;
  const boundaries = boundaryParagraphs(doc);
  const impactParas = sectionParagraphs(doc, (t) => /^升级影响|^实证状态/.test(t));
  addEntry(out, {
    file,
    line: h1 ? h1.line : 1,
    section: title,
    entryType: 'config-surface',
    requirementCategory: title,
    means: 'config',
    meansPath: 'forced',
    label: title,
    detail: mechanismFirstSentence(doc),
    constraints: boundaries.map((p) => constraint(p.text, file, p.line)),
    upgradeImpactText: impactParas.length ? impactParas.map((p) => p.text).join('\n') : null,
    evidenceTexts: allTexts(doc),
    origin: 'paragraph',
  });
}

function extractImplReadme(file, doc, out) {
  extractConfigSurface(file, doc, out);
  const table = findTable(doc, (b) => b.header[0] === '配置面');
  if (!table) return;
  for (const row of table.rows) {
    const [face, carrier, , impact] = row.cells;
    addEntry(out, {
      file,
      line: row.line,
      section: table.section,
      entryType: 'config-surface',
      requirementCategory: face,
      means: 'config',
      meansPath: 'forced',
      label: face,
      detail: carrier,
      constraints: [],
      upgradeImpactCell: impact ?? '',
      evidenceTexts: [{ text: row.cells.join(' | '), line: row.line }],
      origin: 'table',
    });
  }
}

function extractDevReadme(file, doc, out) {
  const sectionTitle = '决策链与硬规则';
  const list = findList(doc, (t) => t.startsWith(sectionTitle), true);
  const rules = sectionParagraphs(doc, (t) => t.startsWith(sectionTitle))
    .filter((p) => /硬规则/.test(p.text) || /两层边界/.test(p.text));
  if (!list) return;
  const stepMeans = [['model-first'], ['delta'], ['reserved-layer', 'processor']];
  list.items.forEach((step, index) => {
    for (const means of stepMeans[index] ?? []) {
      addEntry(out, {
        file,
        line: step.line,
        section: sectionTitle,
        entryType: 'means-surface',
        requirementCategory: boldLead(step.text) ?? firstSentence(step.text),
        means,
        meansPath: 'chain',
        label: step.text,
        detail: '',
        constraints: rules.map((p) => constraint(p.text, file, p.line)),
        upgradeImpactText: null,
        evidenceTexts: [{ text: step.text, line: step.line }, ...rules.map((p) => ({ text: p.text, line: p.line }))],
        origin: 'paragraph',
      });
    }
  });
}

function extractDecisionMatrix(file, doc, out) {
  const table = findTable(doc, (b) => b.header[0] === '定制需求' && b.header[1] === '首选手段');
  if (!table) return;
  for (const row of table.rows) {
    const [requirement, primary, alternative, keyConstraint] = row.cells;
    const resolved = resolveMeans(primary);
    noteMeans(out, file, row.line, primary, resolved);
    const alternatives = splitAlternatives(alternative).map((label) => {
      const alt = resolveMeans(label);
      noteMeans(out, file, row.line, label, alt);
      return { label, means: alt.means };
    });
    addEntry(out, {
      file,
      line: row.line,
      section: table.section,
      entryType: 'decision-row',
      requirementCategory: requirement,
      means: resolved.means,
      meansPath: resolved.path,
      // An empty 首选 cell still yields an entry: `unmapped` plus a diagnostic, with the
      // requirement cell as the label so the row stays identifiable (never invented text).
      label: primary || requirement,
      detail: '',
      alternatives,
      constraints: keyConstraint && keyConstraint !== '—' ? [constraint(keyConstraint, file, row.line)] : [],
      upgradeImpactText: null,
      evidenceTexts: [{ text: row.cells.join(' | '), line: row.line }],
      origin: 'table',
    });
  }
}

function splitAlternatives(text) {
  const t = String(text ?? '').trim();
  if (!t || t === '—' || t === '-') return [];
  return t.split(/\s*或\s*/).map((s) => s.trim()).filter(Boolean);
}

function extractRecipes(file, doc, out) {
  const table = findTable(doc, (b) => b.header[0] === '客户需求');
  if (!table) return;
  for (const row of table.rows) {
    const [requirement, how, detailRef] = row.cells;
    let means = 'config';
    let meansPath = 'forced';
    if (how.includes('超出配置范围')) {
      const link = firstDetailPath(detailRef);
      if (link) {
        const resolved = resolveMeans(link);
        means = resolved.means;
        meansPath = resolved.path;
        noteMeans(out, file, row.line, link, resolved);
      } else {
        means = 'unmapped';
        meansPath = 'unmapped';
        out.diagnostics.push({
          file,
          line: row.line,
          reason: `"超出配置范围" without a detail link in "${requirement}"`,
          severity: 'diagnostic',
        });
      }
    }
    addEntry(out, {
      file,
      line: row.line,
      section: table.section,
      entryType: 'decision-row',
      requirementCategory: requirement,
      means,
      meansPath,
      label: how,
      detail: how,
      constraints: [],
      upgradeImpactText: null,
      evidenceTexts: [{ text: row.cells.join(' | '), line: row.line }],
      origin: 'table',
    });
  }
}

function extractCapabilities(file, doc, out) {
  const overview = findTable(doc, (b) => b.header[0] === '能力');
  if (overview) {
    for (const row of overview.rows) {
      const [capability, cost, flexibility, scene, enabled, platformDoc] = row.cells;
      const resolved = resolveMeans(capability);
      noteMeans(out, file, row.line, capability, resolved);
      addEntry(out, {
        file,
        line: row.line,
        section: overview.section,
        entryType: 'capability-row',
        requirementCategory: capability,
        means: resolved.means,
        meansPath: resolved.path,
        label: capability,
        detail: scene,
        constraints: [
          constraint(`改动成本: ${cost}`, file, row.line),
          constraint(`灵活度: ${flexibility}`, file, row.line),
          constraint(`实际启用: ${enabled}`, file, row.line),
          constraint(`平台文档: ${platformDoc}`, file, row.line),
        ],
        upgradeImpactText: null, // pinned: capability rows have no upgrade-impact source
        evidenceTexts: [{ text: row.cells.join(' | '), line: row.line }],
        origin: 'table',
      });
    }
  }
  const matrix = findTable(doc, (b) => b.header[0] === '定制需求' && b.header[1] === '首选能力');
  if (matrix) {
    for (const row of matrix.rows) {
      const [requirement, primary, alternative] = row.cells;
      const resolved = resolveMeans(primary);
      noteMeans(out, file, row.line, primary, resolved);
      const alternatives = splitAlternatives(alternative).map((label) => {
        const alt = resolveMeans(label);
        noteMeans(out, file, row.line, label, alt);
        return { label, means: alt.means };
      });
      addEntry(out, {
        file,
        line: row.line,
        section: matrix.section,
        entryType: 'decision-row',
        requirementCategory: requirement,
        means: resolved.means,
        meansPath: resolved.path,
        label: primary || requirement,
        detail: '',
        alternatives,
        constraints: [], // pinned: no constraint column, so nothing is invented
        upgradeImpactText: null, // pinned: basis absent
        evidenceTexts: [{ text: row.cells.join(' | '), line: row.line }],
        origin: 'table',
      });
    }
  }
  const protection = findList(doc, (t) => t.startsWith('升级路径保护'), true);
  if (protection) {
    for (const item of protection.items) {
      const resolved = resolveMeans(item.text);
      noteMeans(out, file, item.line, item.text, resolved);
      addEntry(out, {
        file,
        line: item.line,
        section: '升级路径保护',
        entryType: 'upgrade-path',
        requirementCategory: boldLead(item.text) ?? firstSentence(item.text),
        means: resolved.means,
        meansPath: resolved.path,
        label: boldLead(item.text) ?? firstSentence(item.text),
        detail: '',
        constraints: [constraint(item.text, file, item.line)],
        upgradeImpactText: item.text,
        evidenceTexts: [{ text: item.text, line: item.line }],
        origin: 'paragraph',
      });
    }
  }
}

function extractVerification(file, doc, out) {
  for (const sectionTitle of ['交付前清单', '反模式']) {
    const list = findList(doc, (t) => t.startsWith(sectionTitle));
    if (!list) continue;
    for (const item of list.items) {
      const hits = keywordMeans(item.text);
      if (hits.length > 1) {
        out.diagnostics.push({
          file,
          line: item.line,
          reason: `multiple means keywords for "${item.text}" (${hits.join(', ')}); took ${hits[0]}`,
          severity: 'diagnostic',
        });
      }
      const means = hits.length ? hits[0] : 'verification';
      addEntry(out, {
        file,
        line: item.line,
        section: list.section,
        entryType: 'verification-item',
        requirementCategory: boldLead(item.text) ?? firstSentence(item.text),
        means,
        meansPath: hits.length ? 'keyword' : 'default',
        label: boldLead(item.text) ?? firstSentence(item.text),
        detail: '',
        constraints: [constraint(item.text, file, item.line)],
        upgradeImpactText: null, // pinned: the checklist makes no upgrade statement
        evidenceTexts: [{ text: item.text, line: item.line }],
        origin: 'paragraph',
      });
    }
  }
}

function extractDoc(file, doc, out) {
  if (file === CAP_DOC) return extractCapabilities(file, doc, out);
  if (file === IMPL_README) return extractImplReadme(file, doc, out);
  if (file === DEV_README) return extractDevReadme(file, doc, out);
  if (file === DECISION_MATRIX) return extractDecisionMatrix(file, doc, out);
  if (file === RECIPES) return extractRecipes(file, doc, out);
  if (file === VERIFICATION) return extractVerification(file, doc, out);
  if (file.startsWith('guide/impl-guide/')) return extractConfigSurface(file, doc, out);
  if (file.startsWith('guide/dev-guide/')) return extractMeansSurface(file, doc, out);
  return undefined;
}

function textOf(files, rel) {
  if (files instanceof Map) return files.get(rel);
  return files?.[rel];
}

/**
 * Extract the registry from an in-memory source map (path → text). The CLI fills the map
 * from disk; the self-test uses an embedded corpus. Missing sources and sources with zero
 * entries become error-level diagnostics; malformed markdown only diagnostic-level.
 */
export function extractRegistry(files) {
  const out = { entries: [], diagnostics: [] };
  for (const rel of SOURCES) {
    const text = textOf(files, rel);
    if (text === undefined) {
      out.diagnostics.push({ file: rel, line: null, reason: 'missing required source', severity: 'error' });
      continue;
    }
    const doc = parseMarkdown(text);
    for (const d of doc.diagnostics) out.diagnostics.push({ file: rel, line: d.line, reason: d.reason, severity: 'diagnostic' });
    extractDoc(rel, doc, out);
    if (!out.entries.some((e) => e.source.file === rel)) {
      out.diagnostics.push({ file: rel, line: null, reason: 'source produced 0 entries', severity: 'error' });
    }
  }
  const byId = new Map();
  for (const entry of out.entries) {
    if (byId.has(entry.id)) {
      out.diagnostics.push({
        file: entry.source.file,
        line: entry.source.line,
        reason: `duplicate registry id ${entry.id}`,
        severity: 'error',
      });
    }
    byId.set(entry.id, entry);
  }
  out.diagnostics.sort(compareDiagnostics);
  return out;
}

function compareDiagnostics(a, b) {
  return compareUtf8(a.file ?? '', b.file ?? '')
    || (a.line ?? 0) - (b.line ?? 0)
    || compareUtf8(a.reason, b.reason)
    || compareUtf8(a.severity, b.severity);
}

/* ------------------------------------------------------------------ */
/* Registry package                                                     */
/* ------------------------------------------------------------------ */

function countBy(items, keyOf) {
  const out = {};
  for (const item of items) {
    const key = keyOf(item);
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/** Per-table row counts recomputed from entries (the pinned table identity). */
export function tableCounts(entries) {
  const valid = entries.filter((e) => e && typeof e === 'object' && e.source && typeof e.source.file === 'string');
  const fromFile = (file) => valid.filter((e) => e.source.file === file).length;
  return {
    [DECISION_MATRIX]: fromFile(DECISION_MATRIX),
    [RECIPES]: fromFile(RECIPES),
    [`${CAP_DOC}#capability-overview`]: valid.filter((e) => e.source.file === CAP_DOC && e.entryType === 'capability-row').length,
    [`${CAP_DOC}#capability-matrix`]: valid.filter((e) => e.source.file === CAP_DOC && e.entryType === 'decision-row').length,
  };
}

function compareEntries(a, b) {
  return compareUtf8(a.source.file, b.source.file) || a.source.line - b.source.line || compareUtf8(a.id, b.id);
}

/** Assemble the deterministic registry package from extracted entries. */
export function buildRegistry(entries, diagnostics = [], sourceManifest = null) {
  const sortedEntries = [...entries].sort(compareEntries);
  const bySource = {};
  for (const rel of SOURCES) bySource[rel] = 0;
  for (const entry of sortedEntries) bySource[entry.source.file] = (bySource[entry.source.file] ?? 0) + 1;
  const totals = {
    entries: sortedEntries.length,
    measured: sortedEntries.filter((e) => e.epistemic === 'measured').length,
    heuristic: sortedEntries.filter((e) => e.epistemic === 'heuristic').length,
    bySource,
    byEntryType: countBy(sortedEntries, (e) => e.entryType),
    byMeans: countBy(sortedEntries, (e) => e.recommendedPoint.means),
    byTable: tableCounts(sortedEntries),
    evidencePaths: sortedEntries.reduce((sum, e) => sum + e.evidencePaths.length, 0),
    evidenceByResolution: countBy(sortedEntries.flatMap((e) => e.evidencePaths), (item) => {
      if (item.kind === 'unresolved-dir') return 'dir';
      if (item.kind === 'unresolved') return 'unresolved';
      if (item.kind === 'external') return 'external';
      return 'file';
    }),
    diagnostics: diagnostics.length,
  };
  return {
    schema: REGISTRY_SCHEMA,
    domain: REPORT_DOMAIN,
    tool: TOOL,
    sources: [...SOURCES],
    sourceManifest: sourceManifest ?? {},
    totals,
    diagnostics: [...diagnostics].sort(compareDiagnostics),
    entries: sortedEntries,
  };
}

function sortedClone(value) {
  if (Array.isArray(value)) return value.map(sortedClone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort(compareUtf8)) out[key] = sortedClone(value[key]);
    return out;
  }
  return value;
}

/** Deterministic registry bytes: sorted keys, 2-space indent, LF terminator, no timestamps. */
export function serializeRegistry(registry) {
  return `${JSON.stringify(sortedClone(registry), null, 2)}\n`;
}

/* ------------------------------------------------------------------ */
/* knowledge-report-v1 projection                                       */
/* ------------------------------------------------------------------ */

/**
 * Project the registry into a knowledge-report-v1: measured entries are facts,
 * heuristic entries are signals, checks/judgments stay empty. The report ids are content
 * identities; the registry↔report correspondence is `value.registryId` / `suggests[0]`.
 */
export function buildReport(registry) {
  const facts = [];
  const signals = [];
  for (const entry of registry.entries) {
    const provenance = `customization-registry:${entry.source.file}#L${entry.source.line}`;
    if (entry.epistemic === 'measured') {
      facts.push(makeFact({
        kind: 'customization-point',
        subject: entry.requirementCategory,
        value: { registryId: entry.id, entry },
        provenance,
        derivedFrom: [entry.source.file],
        state: 'present',
      }));
    } else {
      signals.push(makeSignal({
        kind: 'customization-point',
        subject: entry.requirementCategory,
        score: entry._signalScore,
        confidence: SIGNAL_CONFIDENCE,
        reason: `${entry.epistemicReason}；未校准的按来源类型固定分值`,
        provenance,
        suggests: [entry.id],
      }));
    }
  }
  return buildKnowledgeReport({ domain: REPORT_DOMAIN, checks: [], facts, signals, judgments: [] });
}

/* ------------------------------------------------------------------ */
/* --verify (read-only package self-check)                               */
/* ------------------------------------------------------------------ */

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value !== '';
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

function isSortedBy(items, compare) {
  for (let i = 1; i < items.length; i++) if (compare(items[i - 1], items[i]) > 0) return false;
  return true;
}

function entrySchemaErrors(entry, index, errors) {
  const where = `entries[${index}]`;
  const push = (message) => errors.push({ code: 'entry-schema', message: `${where}: ${message}` });
  if (!isPlainObject(entry)) {
    push('must be an object');
    return;
  }
  const keys = Object.keys(entry).sort(compareUtf8);
  const expected = [...ENTRY_KEYS].sort(compareUtf8);
  if (keys.join('\u0000') !== expected.join('\u0000')) push(`closed keys mismatch (${keys.join(', ')})`);
  if (!/^cp-[0-9a-f]{12}$/.test(entry.id ?? '')) push(`id "${entry.id}" must match cp-<hex12>`);
  if (!ENTRY_TYPES.includes(entry.entryType)) push(`entryType "${entry.entryType}" out of set`);
  if (!isNonEmptyString(entry.requirementCategory)) push('requirementCategory must be a non-empty string');
  if (!isPlainObject(entry.recommendedPoint)) {
    push('recommendedPoint must be an object');
  } else {
    const { means, label, detail } = entry.recommendedPoint;
    if (!MEANS.includes(means)) push(`recommendedPoint.means "${means}" out of vocabulary`);
    if (!isNonEmptyString(label)) push('recommendedPoint.label must be a non-empty string');
    if (typeof detail !== 'string') push('recommendedPoint.detail must be a string');
  }
  if (!Array.isArray(entry.alternatives)) {
    push('alternatives must be an array');
  } else {
    for (const alt of entry.alternatives) {
      if (!isPlainObject(alt) || !isNonEmptyString(alt.label) || !(alt.means === null || MEANS.includes(alt.means))) {
        push(`bad alternative ${JSON.stringify(alt)}`);
      }
    }
    if (!isSortedBy(entry.alternatives, (a, b) => compareUtf8(a.label, b.label))) push('alternatives must be sorted by label');
  }
  if (!Array.isArray(entry.constraints)) {
    push('constraints must be an array');
  } else {
    for (const item of entry.constraints) {
      if (!isPlainObject(item) || !isNonEmptyString(item.text) || !isNonEmptyString(item.file) || !isPositiveInt(item.line)) {
        push(`bad constraint ${JSON.stringify(item)}`);
      }
    }
    if (!isSortedBy(entry.constraints, (a, b) => compareUtf8(a.text, b.text))) push('constraints must be sorted by text');
  }
  if (!isPlainObject(entry.upgradeImpact)) {
    push('upgradeImpact must be an object');
  } else {
    const { level, basis, text } = entry.upgradeImpact;
    if (!UPGRADE_LEVELS.includes(level)) push(`upgradeImpact.level "${level}" out of set`);
    if (!UPGRADE_BASES.includes(basis)) push(`upgradeImpact.basis "${basis}" out of set`);
    if (typeof text !== 'string') push('upgradeImpact.text must be a string');
    if (basis === 'absent' && (level !== 'unknown' || text !== '')) push('basis absent requires level unknown and empty text');
  }
  if (!Array.isArray(entry.evidencePaths)) {
    push('evidencePaths must be an array');
  } else {
    for (const item of entry.evidencePaths) {
      if (!isPlainObject(item) || !isNonEmptyString(item.path) || !isNonEmptyString(item.file)
        || !isPositiveInt(item.line) || !EVIDENCE_KINDS.includes(item.kind)) {
        push(`bad evidence path ${JSON.stringify(item)}`);
      }
    }
    if (!isSortedBy(entry.evidencePaths, (a, b) => compareUtf8(a.path, b.path) || a.line - b.line)) {
      push('evidencePaths must be sorted by (path, file, line)');
    }
  }
  if (!isPlainObject(entry.source)) {
    push('source must be an object');
  } else {
    if (!isNonEmptyString(entry.source.file)) push('source.file must be a non-empty string');
    if (!isPositiveInt(entry.source.line)) push('source.line must be a positive integer');
    if (typeof entry.source.section !== 'string') push('source.section must be a string');
  }
  if (!EPISTEMIC_CLASSES.includes(entry.epistemic)) push(`epistemic "${entry.epistemic}" out of set`);
  if (!isNonEmptyString(entry.epistemicReason)) push('epistemicReason must be a non-empty string');
}

function summarizeChecks(checks) {
  const summary = { applicable: 0, pass: 0, fail: 0, notApplicable: 0, vacuous: 0 };
  for (const check of checks) {
    if (check?.verdict === 'PASS') summary.pass++;
    else if (check?.verdict === 'FAIL') summary.fail++;
    else if (check?.verdict === 'NOT-APPLICABLE') summary.notApplicable++;
    else if (check?.verdict === 'VACUOUS-BY-CONSTRUCTION') summary.vacuous++;
  }
  summary.applicable = summary.pass + summary.fail;
  return summary;
}

/**
 * Pure verification of one written package. Every check is collected (never stopped at
 * the first error) so a corrupt package reports its full damage:
 * schema shape, source set membership, per-source counts > 0, the four pinned table row
 * counts, the per-source content manifest (present, and — when `expectedManifest` is
 * given — byte-identical to what the current sources produce), id ↔ registryId
 * bijection, channel binding, summary recomputation and the shared kernel's
 * `validateKnowledgeReport`.
 */
export function verifyArtifacts(registry, report, expectedManifest = null) {
  const errors = [];
  const push = (code, message) => errors.push({ code, message });
  if (!isPlainObject(registry)) {
    push('registry-schema', 'registry must be an object');
    return { ok: false, errors };
  }
  if (registry.schema !== REGISTRY_SCHEMA) push('registry-schema', `schema must be "${REGISTRY_SCHEMA}"`);
  if (registry.domain !== REPORT_DOMAIN) push('registry-schema', `domain must be "${REPORT_DOMAIN}"`);
  if (!isPlainObject(registry.tool) || registry.tool.name !== TOOL.name) push('registry-schema', `tool.name must be "${TOOL.name}"`);
  if (!Array.isArray(registry.sources)
    || registry.sources.length !== SOURCES.length
    || SOURCES.some((rel) => !registry.sources.includes(rel))) {
    push('registry-schema', 'sources must be exactly the pinned 20-source set');
  }
  const manifest = registry.sourceManifest ?? null;
  if (!isPlainObject(manifest) || registry.sources.some((rel) => {
    const item = manifest[rel];
    return !isPlainObject(item) || !/^[0-9a-f]{64}$/.test(item.sha256 ?? '') || !Number.isInteger(item.bytes) || item.bytes < 0;
  })) {
    push('source-manifest', 'sourceManifest must map every source to { sha256, bytes }');
  } else if (expectedManifest) {
    for (const rel of registry.sources) {
      if (expectedManifest[rel]?.sha256 !== manifest[rel].sha256 || expectedManifest[rel]?.bytes !== manifest[rel].bytes) {
        push('source-manifest-drift', `source "${rel}" content differs from the current erp sources`);
      }
    }
  }
  if (!Array.isArray(registry.entries)) {
    push('registry-schema', 'entries must be an array');
    return { ok: false, errors };
  }

  registry.entries.forEach((entry, index) => {
    entrySchemaErrors(entry, index, errors);
    if (!isPlainObject(entry)) return;
    if (entry.source && !SOURCES.includes(entry.source.file)) {
      push('source-not-in-set', `entries[${index}].source.file "${entry.source.file}" is not a pinned source`);
    }
    for (const item of entry.constraints ?? []) {
      if (item && !SOURCES.includes(item.file)) push('source-not-in-set', `entries[${index}] constraint file "${item.file}" is not a pinned source`);
    }
    for (const item of entry.evidencePaths ?? []) {
      if (item && !SOURCES.includes(item.file)) push('source-not-in-set', `entries[${index}] evidence file "${item.file}" is not a pinned source`);
    }
    if (entry.id && entry.source && entry.recommendedPoint) {
      const recomputed = `cp-${sha256Hex(canonicalJson({
        sourceFile: entry.source.file,
        sourceLine: entry.source.line,
        entryType: entry.entryType,
        requirementCategory: entry.requirementCategory,
        means: entry.recommendedPoint.means,
      })).slice(0, 12)}`;
      if (entry.id !== recomputed) push('registry-id-mismatch', `entries[${index}].id "${entry.id}" != recomputed "${recomputed}"`);
    }
  });

  const ids = new Map();
  for (const entry of registry.entries) {
    if (!entry?.id) continue;
    ids.set(entry.id, (ids.get(entry.id) ?? 0) + 1);
  }
  for (const [id, count] of ids) if (count > 1) push('registry-id-duplicate', `registry id "${id}" appears ${count} times`);

  // Totals must equal a recomputation from the entries.
  const totals = registry.totals ?? {};
  const recomputedBySource = {};
  for (const rel of SOURCES) recomputedBySource[rel] = 0;
  for (const entry of registry.entries) recomputedBySource[entry?.source?.file] = (recomputedBySource[entry?.source?.file] ?? 0) + 1;
  const measured = registry.entries.filter((e) => e?.epistemic === 'measured').length;
  const heuristic = registry.entries.filter((e) => e?.epistemic === 'heuristic').length;
  if (totals.entries !== registry.entries.length) push('totals-mismatch', `totals.entries ${totals.entries} != ${registry.entries.length}`);
  if (totals.measured !== measured) push('totals-mismatch', `totals.measured ${totals.measured} != ${measured}`);
  if (totals.heuristic !== heuristic) push('totals-mismatch', `totals.heuristic ${totals.heuristic} != ${heuristic}`);
  const bySource = totals.bySource ?? {};
  for (const rel of SOURCES) {
    if (!(rel in bySource)) push('totals-mismatch', `totals.bySource missing "${rel}"`);
    else if (bySource[rel] !== recomputedBySource[rel]) push('totals-mismatch', `totals.bySource["${rel}"] ${bySource[rel]} != ${recomputedBySource[rel]}`);
  }
  // Per-source completeness: every pinned source contributes at least one entry.
  for (const rel of SOURCES) {
    if (!((bySource[rel] ?? 0) > 0)) push('source-empty', `source "${rel}" has ${bySource[rel] ?? 0} entries (must be > 0)`);
  }
  // The four pinned tables must keep every data row.
  const tables = tableCounts(registry.entries);
  const byTable = totals.byTable ?? {};
  for (const [key, expected] of Object.entries(TABLE_EXPECTATIONS)) {
    if (!SOURCES.includes(key.split('#')[0])) continue; // expectation pinned to a source outside the active set
    if (tables[key] !== expected) push('table-row-count', `table "${key}" has ${tables[key]} rows (expected ${expected})`);
    if (byTable[key] !== tables[key]) push('totals-mismatch', `totals.byTable["${key}"] is ${byTable[key]} (recomputed ${tables[key]})`);
  }

  if (!isPlainObject(report)) {
    push('report-invalid', 'report must be an object');
    return { ok: false, errors };
  }
  for (const channel of ['checks', 'facts', 'signals', 'judgments']) {
    if (!Array.isArray(report[channel])) push('report-invalid', `report.${channel} must be an array`);
  }
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const facts = Array.isArray(report.facts) ? report.facts : [];
  const signals = Array.isArray(report.signals) ? report.signals : [];
  const judgments = Array.isArray(report.judgments) ? report.judgments : [];
  try {
    validateKnowledgeReport(report);
  } catch (e) {
    push('report-invalid', `validateKnowledgeReport: ${e.message}`);
  }
  // Channel binding: facts are measured, signals heuristic, checks/judgments empty.
  if (checks.length !== 0) push('report-channel', `checks must stay empty (${checks.length})`);
  if (judgments.length !== 0) push('report-channel', `judgments must stay empty (${judgments.length})`);
  for (const fact of facts) if (fact?.epistemic !== 'measured') push('report-channel', `fact ${fact?.id} epistemic "${fact?.epistemic}" != measured`);
  for (const signal of signals) if (signal?.epistemic !== 'heuristic') push('report-channel', `signal ${signal?.id} epistemic "${signal?.epistemic}" != heuristic`);
  // Summary must equal a recomputation from the channels.
  const expectedSummary = {
    checks: summarizeChecks(checks),
    facts: facts.length,
    signals: signals.length,
    judgments: judgments.length,
  };
  const actualSummary = report.summary;
  if (!isPlainObject(actualSummary)) {
    push('report-summary', 'summary must be an object');
  } else {
    for (const key of ['applicable', 'pass', 'fail', 'notApplicable', 'vacuous']) {
      if (actualSummary.checks?.[key] !== expectedSummary.checks[key]) {
        push('report-summary', `summary.checks.${key} ${actualSummary.checks?.[key]} != ${expectedSummary.checks[key]}`);
      }
    }
    for (const key of ['facts', 'signals', 'judgments']) {
      if (actualSummary[key] !== expectedSummary[key]) push('report-summary', `summary.${key} ${actualSummary[key]} != ${expectedSummary[key]}`);
    }
  }
  // registryId bijection: every registry id exactly once across facts and signals.
  const occurrences = new Map();
  const bump = (id, where) => {
    if (!isNonEmptyString(id)) {
      push('registry-id-bijection', `${where} has no registry id`);
      return;
    }
    occurrences.set(id, (occurrences.get(id) ?? 0) + 1);
    if (!ids.has(id)) push('registry-id-bijection', `${where} references unknown registry id "${id}"`);
  };
  for (const fact of facts) {
    const registryId = fact?.value?.registryId;
    bump(registryId, `fact ${fact?.id}`);
    if (fact?.value?.entry?.id !== registryId) push('registry-id-bijection', `fact ${fact?.id} embeds entry id "${fact?.value?.entry?.id}" != registryId "${registryId}"`);
  }
  for (const signal of signals) {
    if (!Array.isArray(signal?.suggests) || signal.suggests.length !== 1) {
      push('registry-id-bijection', `signal ${signal?.id} must have exactly one suggests entry`);
      continue;
    }
    bump(signal.suggests[0], `signal ${signal?.id}`);
  }
  for (const id of ids.keys()) {
    const count = occurrences.get(id) ?? 0;
    if (count !== 1) push('registry-id-bijection', `registry id "${id}" appears ${count} times in the report (expected exactly 1)`);
  }
  return { ok: errors.length === 0, errors };
}

function readJsonFile(file, code) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new UsageError(`cannot read ${file}: ${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    return { __parseError: `${file}: ${e.message}`, __code: code };
  }
}

/** Read and verify an existing package; missing output/files are usage errors (exit 2). */
export function verifyPackage(outputDir) {
  const registryPath = path.join(outputDir, REGISTRY_FILE);
  const reportPath = path.join(outputDir, REPORT_FILE);
  if (!fs.existsSync(registryPath) || !fs.existsSync(reportPath)) {
    throw new UsageError(`package not found: ${outputDir} (expected ${REGISTRY_FILE} and ${REPORT_FILE})`);
  }
  const registry = readJsonFile(registryPath, 'registry-json');
  const report = readJsonFile(reportPath, 'report-json');
  const errors = [];
  if (registry?.__parseError) {
    errors.push({ code: 'registry-json', message: registry.__parseError });
    return { ok: false, errors };
  }
  if (report?.__parseError) {
    errors.push({ code: 'report-json', message: report.__parseError });
    return { ok: false, errors };
  }
  return verifyArtifacts(registry, report);
}

/* ------------------------------------------------------------------ */
/* Writing                                                              */
/* ------------------------------------------------------------------ */

/** Write both package files (registry first, report second) into `outputDir`. */
export function writePackage(outputDir, registry, report) {
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, REGISTRY_FILE), serializeRegistry(registry), 'utf8');
  fs.writeFileSync(path.join(outputDir, REPORT_FILE), serializeReport(report), 'utf8');
}

function readSources(inputRoot) {
  const files = new Map();
  const missing = [];
  for (const rel of SOURCES) {
    const abs = path.join(inputRoot, rel);
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    files.set(rel, fs.readFileSync(abs, 'utf8'));
  }
  return { files, missing };
}

/** Per-source content fingerprint of an in-memory source map (skips missing entries). */
export function sourceManifestOf(files) {
  const out = {};
  for (const rel of SOURCES) {
    const text = textOf(files, rel);
    if (text === undefined) continue;
    out[rel] = {
      sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
      bytes: Buffer.byteLength(text, 'utf8'),
    };
  }
  return out;
}

/**
 * Resolve every non-external evidence path against the erp root before anything is
 * written: existing file → keep kind; directory → `unresolved-dir`; missing →
 * `unresolved`. Pure function over the entry list.
 */
export function resolveEvidencePaths(entries, inputRoot) {
  for (const entry of entries) {
    for (const item of entry.evidencePaths ?? []) {
      if (item.kind === 'external') continue;
      const abs = path.resolve(inputRoot, item.path);
      let stat = null;
      try {
        stat = fs.statSync(abs);
      } catch {
        stat = null;
      }
      if (stat?.isFile()) continue; // keeps `code` / `doc`
      item.kind = stat?.isDirectory() ? 'unresolved-dir' : 'unresolved';
    }
  }
  return entries;
}

function extractToPackage(inputRoot) {
  const { files } = readSources(inputRoot);
  const { entries, diagnostics } = extractRegistry(files);
  resolveEvidencePaths(entries, inputRoot);
  const registry = buildRegistry(entries, diagnostics, sourceManifestOf(files));
  const report = buildReport(registry);
  return { registry, report };
}

/* ------------------------------------------------------------------ */
/* Self-test (embedded mini corpus, no disk, no erp checkout)           */
/* ------------------------------------------------------------------ */

function miniCorpus() {
  const files = {};
  for (const rel of SOURCE_DOCS) files[rel] = `# ${path.posix.basename(rel)}\n\n正文。\n`;
  files[CAP_DOC] = [
    '# 定制开发能力（Customization Capabilities）',
    '',
    '## 定制能力总览',
    '',
    '| 能力 | 改动成本 | 灵活度 | 适用场景 | 实际启用 | 平台文档 |',
    '|---|---|---|---|---|---|',
    '| 配置驱动（字典/参数/编码规则） | 极低 | 低 | 选项值、编号规则、开关 | ✅ 广泛落地 | `../nop-entropy/docs-for-ai/03-modules/nop-sys.md` |',
    '| 扩展字段（EAV） | 低 | 中 | 加字段不改表结构 | ⚠️ 未启用 | `../nop-entropy/docs-for-ai/03-modules/nop-sys.md` |',
    '',
    '## 定制场景决策矩阵',
    '',
    '| 定制需求 | 首选能力 | 备选 |',
    '|---|---|---|',
    '| 加客户专属字段 | 扩展字段 EAV | Delta ORM 加列 |',
    '| 改业务逻辑 | Delta task.xml覆写步骤 | Delta xbiz/beans 或 保留层 BizModel |',
    '',
    '## 升级路径保护',
    '',
    '1. **Delta 自动合并**：基线升级后 Delta 重新合并，定制保留。',
    '2. **模块化组装**：客户组装的模块集合独立于基线模块演进。',
    '',
  ].join('\n');
  files[DECISION_MATRIX] = [
    '# 决策矩阵',
    '',
    '| 定制需求 | 首选手段 | 备选 | 关键约束 |',
    '|---|---|---|---|',
    '| 加字段 | A 改 ORM/xmeta 源模型 | B Delta ORM 加列 | 专用字段勿走此路 |',
    '| 无首选 |  |  | — |',
    '| 改页面 | C 保留层 view | Delta view | 参照样例 |',
    '| 坏行 | 只有两列 |',
    '',
  ].join('\n');
  files[RECIPES] = [
    '# 实施需求映射',
    '',
    '| 客户需求 | 配置做法 | 详情 |',
    '|---|---|---|',
    '| 允许负库存 | `erp-inv.*` 开关 | `feature-flags.md` |',
    '| 裁剪业务域 | 模块化组装——**超出配置范围** | `../erp-dev-guide/module-assembly.md` |',
    '| 无法映射 | **超出配置范围** | 无链接 |',
    '',
  ].join('\n');
  files[IMPL_README] = [
    '# ERP 实施定制指南（erp-impl-guide）',
    '',
    '## 六类配置面一览',
    '',
    '| 配置面 | 载体 | 改动方式 | 升级影响 |',
    '|---|---|---|---|',
    '| 业务开关参数 | config key | 设值 | 无 |',
    '| 凭证模板 | DB 实体 | 数据维护 | 模板数据独立；升级需对账模板覆盖完整性 |',
    '',
  ].join('\n');
  files[DEV_README] = [
    '# ERP 开发定制指南（erp-dev-guide）',
    '',
    '## 决策链与硬规则',
    '',
    '1. **先判断能否改模型** → [model-first.md](model-first.md)。',
    '2. **不能只靠模型时，判断能否用 Delta** → [delta-customization.md](delta-customization.md)。',
    '3. **都不足时才写保留层代码** → [reserved-layer.md](reserved-layer.md) / [processor-extension.md](processor-extension.md)。',
    '',
    '**硬规则**：禁止手工修改任何生成物（`_gen/`、`_*.xbiz`）。',
    '',
    '**两层边界**：改自己的生成保留层用非下划线文件；定制基线产品用 Delta。',
    '',
  ].join('\n');
  files['guide/dev-guide/model-first.md'] = [
    '# 手段 A：改源模型 + codegen（model-first）',
    '',
    '## 位置',
    '',
    '- 实体元模型：各域 `erp-*-meta` 的 `.xmeta`。',
    '',
    '## 升级影响',
    '',
    '源模型随产品演进，升级时可能字段冲突。',
    '',
  ].join('\n');
  files['guide/dev-guide/reserved-layer.md'] = [
    '# 手段 C：非下划线保留层（reserved-layer）',
    '',
    '## 步骤',
    '',
    '1. 确认目标实体的生成基线存在（`_gen/_Xxx.view.xml`）。',
    '',
    '## 升级影响',
    '',
    '✅ 实证安全：基线升级时生成层刷新、保留层定制保留。',
    '',
  ].join('\n');
  files['docs/age-guides/erp-dev-guide/delta-customization.md'] = [
    '# 手段 B：Delta 差量覆盖（delta-customization）',
    '',
    '## 已知陷阱',
    '',
    '- **漏写 `x:extends="super"` = 整文件替换**。',
    '',
    '## 实证状态与升级影响',
    '',
    '- 升级影响：基线升级后 delta 自动重新合并，定制保留。',
    '',
  ].join('\n');
  files['guide/dev-guide/dynamic-models.md'] = '# 手段 F：EAV 扩展字段 / nop-dyn 动态实体（dynamic-models）\n\n正文。\n';
  files[VERIFICATION] = [
    '# 验证清单',
    '',
    '## 交付前清单',
    '',
    '1. **未触碰生成物**：改动集不含 `_gen/`。',
    '2. **行为回归**：定制场景 + 基线场景各跑一遍。',
    '',
    '## 反模式（出现即打回）',
    '',
    '- 直接改基线源码（应改 Delta 或源模型）。',
    '- 无 `x:extends="super"` 的「覆盖」。',
    '',
  ].join('\n');
  return files;
}

/**
 * Embedded self-check over the mini corpus: extraction fields, means priority,
 * diagnostics, id stability, upgrade-impact rules, epistemic distribution and the
 * report/verify invariants (channel binding, summary, bijection, duplicate injection).
 * Returns the assertion labels; throws on the first failure.
 */
export function selfTest() {
  const passed = [];
  const assert = (cond, label) => {
    if (!cond) throw new Error(`self-test failed: ${label}`);
    passed.push(label);
  };

  // --- extraction ---------------------------------------------------
  const corpus = miniCorpus();
  const first = extractRegistry(corpus);
  const decisionRows = first.entries.filter((e) => e.source.file === DECISION_MATRIX);
  assert(decisionRows.length === 3, 'decision-matrix: 3 good rows extracted, the bad row skipped');
  assert(first.diagnostics.some((d) => d.file === DECISION_MATRIX && /table row has 2 cells/.test(d.reason)), 'bad table row becomes a diagnostic');
  const noPrimary = decisionRows.find((e) => e.requirementCategory === '无首选');
  assert(noPrimary?.recommendedPoint.means === 'unmapped', 'row without a primary means is unmapped');
  assert(first.diagnostics.some((d) => d.line === noPrimary.source.line && /means unmapped/.test(d.reason)), 'unmapped records a diagnostic');
  assert(decisionRows.find((e) => e.requirementCategory === '加字段')?.recommendedPoint.means === 'model-first', 'letter prefix A maps to model-first');

  const capabilityRows = first.entries.filter((e) => e.entryType === 'capability-row');
  assert(capabilityRows.length === 2, 'capability overview: every data row extracted');
  assert(capabilityRows[0].constraints.some((c) => c.text.startsWith('实际启用:')), 'capability overview keeps the 实际启用 empirical state');
  assert(capabilityRows.every((e) => e.upgradeImpact.basis === 'absent'), 'capability rows are basis absent');
  const matrixRows = first.entries.filter((e) => e.source.file === CAP_DOC && e.entryType === 'decision-row');
  assert(matrixRows.length === 2, 'capability matrix: every data row extracted');
  assert(matrixRows.every((e) => e.constraints.length === 0), 'matrix rows without a constraint column get constraints=[]');
  assert(matrixRows.every((e) => e.upgradeImpact.basis === 'absent'), 'matrix rows are basis absent');

  const recipeRows = first.entries.filter((e) => e.source.file === RECIPES);
  assert(recipeRows.length === 3, 'recipes: every data row extracted');
  assert(recipeRows.find((e) => e.requirementCategory === '允许负库存')?.recommendedPoint.means === 'config', 'recipes default to config');
  assert(recipeRows.find((e) => e.requirementCategory === '裁剪业务域')?.recommendedPoint.means === 'module-assembly', '超出配置范围 maps the detail link');
  assert(recipeRows.find((e) => e.requirementCategory === '无法映射')?.recommendedPoint.means === 'unmapped', '超出配置范围 without a link is unmapped');
  assert(first.diagnostics.some((d) => d.file === RECIPES && /without a detail link/.test(d.reason)), 'unlinked 超出配置范围 records a diagnostic');

  const implRows = first.entries.filter((e) => e.source.file === IMPL_README && e.entryType === 'config-surface');
  assert(implRows.length === 3, 'impl README: one file-level entry plus one entry per config table row');
  assert(implRows.find((e) => e.requirementCategory === '业务开关参数')?.upgradeImpact.level === 'none', '升级影响 cell 无 is level none');
  assert(implRows.find((e) => e.requirementCategory === '业务开关参数')?.upgradeImpact.basis === 'declared', '升级影响 cell is basis declared');
  assert(implRows.find((e) => e.requirementCategory === '凭证模板')?.upgradeImpact.level === 'medium', 'upgrade-impact keyword 对账 is medium');

  // --- means priority and identity -------------------------------
  assert(resolveMeans('A Delta 覆盖').means === 'model-first', 'letter prefix wins over a later keyword');
  assert(resolveMeans('B Delta view').means === 'delta', 'letter prefix B maps to delta');
  assert(resolveMeans('扩展字段（EAV）').means === 'eav-dyn', 'capability identity maps EAV to eav-dyn');
  assert(resolveMeans('改 xmeta 或保留层 view').means === 'model-first', 'keyword table takes the first hit');
  assert(resolveMeans('完全未知的做法').means === 'unmapped', 'unknown text is unmapped');
  assert(resolveMeans('module-assembly.md').means === 'module-assembly', 'means file slug maps to the same means');

  // --- id identity and stability ---------------------------------
  const second = extractRegistry(corpus);
  assert(JSON.stringify(first.entries.map((e) => e.id)) === JSON.stringify(second.entries.map((e) => e.id)), 'repeated extraction yields identical ids');
  assert(first.entries.every((e) => /^cp-[0-9a-f]{12}$/.test(e.id)), 'ids are cp- plus 12 hex chars');
  const movedCorpus = { ...corpus, [DECISION_MATRIX]: `\n${corpus[DECISION_MATRIX]}` };
  const movedRows = extractRegistry(movedCorpus).entries.filter((e) => e.source.file === DECISION_MATRIX);
  assert(movedRows.every((e) => !decisionRows.some((old) => old.id === e.id)), 'a moved line changes the id (registered residual)');

  // --- upgrade impact rules --------------------------------------
  assert(computeUpgradeImpact({ text: '无（参数语义属契约；升级后对账即可）。' }).level === 'none', 'negation-first: 无 wins over a later 对账');
  const graded = computeUpgradeImpact({ text: '升级会冲突并需要对账。' });
  assert(graded.level === 'high', 'keyword grading takes the highest level');
  assert(graded.diagnostics.length === 1, 'multiple impact levels record a diagnostic');
  assert(computeUpgradeImpact({ text: '基线升级时生成层刷新、保留层定制保留。' }).level === 'low', '保留 grades low');
  assert(computeUpgradeImpact({ text: '升级时不冲突，自动合并。' }).level === 'low', 'negated 不冲突 does not grade high');
  assert(computeUpgradeImpact({ text: '低。随保留层保留。' }).basis === 'declared', 'an explicit level word is basis declared');
  assert(computeUpgradeImpact({ text: '源模型随产品演进，升级时可能字段冲突。' }).basis === 'inferred', 'keyword-only grading is basis inferred');
  assert(computeUpgradeImpact({ text: '' }).basis === 'absent', 'empty text is basis absent');

  // --- means-surface detail fallback ------------------------------
  const meansEntries = (file) => first.entries.filter((e) => e.source.file === file && e.entryType === 'means-surface');
  assert(meansEntries('guide/dev-guide/model-first.md')[0].recommendedPoint.detail === '实体元模型：各域 `erp-*-meta` 的 `.xmeta`。', 'detail falls back to the 位置 first sentence');
  assert(meansEntries('guide/dev-guide/reserved-layer.md')[0].recommendedPoint.detail === '确认目标实体的生成基线存在（`_gen/_Xxx.view.xml`）。', 'detail falls back to the 步骤 first sentence when 位置 is missing');
  assert(meansEntries('guide/dev-guide/dynamic-models.md')[0].recommendedPoint.detail === '手段 F：EAV 扩展字段 / nop-dyn 动态实体（dynamic-models）', 'detail falls back to the H1 title');

  const devEntries = first.entries.filter((e) => e.source.file === DEV_README);
  assert(devEntries.length === 4, 'dev README decision chain yields model-first, delta, reserved-layer and processor');
  assert(devEntries.filter((e) => e.requirementCategory === '都不足时才写保留层代码').length === 2, 'step 3 yields two entries');
  assert(devEntries.every((e) => e.source.section === '决策链与硬规则'), 'dev README entries keep their section');
  assert(devEntries.every((e) => e.constraints.some((c) => c.text.startsWith('**硬规则**'))), 'dev README enters 硬规则 as constraints');

  const verificationEntries = first.entries.filter((e) => e.entryType === 'verification-item');
  assert(verificationEntries.length === 4, 'verification checklist: 2 items plus 2 anti-patterns');
  assert(verificationEntries.filter((e) => e.requirementCategory === '行为回归')[0].recommendedPoint.means === 'verification', 'unmapped checklist item defaults to verification');
  assert(verificationEntries.every((e) => e.upgradeImpact.basis === 'absent'), 'verification items are basis absent');

  const upgradePaths = first.entries.filter((e) => e.entryType === 'upgrade-path');
  assert(upgradePaths.length === 2, 'upgrade-path entries extracted from the numbered protection list');
  assert(upgradePaths.every((e) => e.epistemic === 'heuristic'), 'inferred upgrade impact makes upgrade-path entries heuristic');
  assert(upgradePaths.every((e) => e.epistemicReason.startsWith('heuristic:')), 'heuristic entries carry an epistemicReason');

  const bases = new Set(first.entries.map((e) => e.upgradeImpact.basis));
  assert(['declared', 'inferred', 'absent'].every((b) => bases.has(b)), 'all three upgradeImpact bases are exercised');

  // --- registry totals + report ----------------------------------
  const registry = buildRegistry(first.entries, first.diagnostics, sourceManifestOf(corpus));
  assert(SOURCE_DOCS.every((rel) => registry.totals.bySource[rel] > 0), 'every pinned source contributes at least one entry');
  assert(registry.totals.entries === registry.entries.length, 'totals.entries equals the entry count');
  assert(registry.totals.measured + registry.totals.heuristic === registry.totals.entries, 'measured + heuristic covers every entry');
  assert(registry.entries.every((e) => e.epistemic !== 'proved' && e.epistemic !== 'judged'), 'proved and judged are never produced');

  const report = buildReport(registry);
  assert(validateKnowledgeReport(report) === true, 'the projected report passes validateKnowledgeReport');
  assert(report.checks.length === 0 && report.judgments.length === 0, 'checks and judgments stay empty');
  assert(report.facts.every((f) => f.epistemic === 'measured'), 'facts are all measured');
  assert(report.signals.every((s) => s.epistemic === 'heuristic'), 'signals are all heuristic');
  const recomputed = {
    facts: report.facts.length,
    signals: report.signals.length,
    judgments: report.judgments.length,
  };
  assert(report.summary.facts === recomputed.facts && report.summary.signals === recomputed.signals && report.summary.judgments === recomputed.judgments, 'summary equals the channel recomputation');
  const registryIds = new Set(registry.entries.map((e) => e.id));
  const referenced = [
    ...report.facts.map((f) => f.value.registryId),
    ...report.signals.flatMap((s) => s.suggests),
  ];
  assert(referenced.length === registryIds.size && new Set(referenced).size === registryIds.size && registryIds.size === [...registryIds].filter((id) => referenced.includes(id)).length, 'registry ids are in bijection with the report references');
  const signalsByIdentity = new Map();
  for (const signal of report.signals) {
    const key = `${signal.kind}\u0000${signal.subject}\u0000${signal.score}\u0000${signal.confidence}`;
    const previous = signalsByIdentity.get(key);
    if (previous) assert(previous !== signal.id, 'signals with the same identity fields but different suggests keep distinct ids');
    signalsByIdentity.set(key, signal.id);
  }
  assert(new Set(report.signals.map((s) => s.id)).size === report.signals.length, 'signal ids are unique');
  const duplicated = { ...report, signals: [report.signals[0], { ...report.signals[0] }] };
  let duplicateRejected = false;
  try {
    validateKnowledgeReport(duplicated);
  } catch {
    duplicateRejected = true;
  }
  assert(duplicateRejected, 'a duplicated signal id is rejected by validateKnowledgeReport');

  // --- verify contract ------------------------------------------
  const verdict = verifyArtifacts(registry, report);
  assert(
    verdict.errors.length === 4 && verdict.errors.every((e) => e.code === 'table-row-count'),
    `the mini corpus fails only the pinned table row counts (${verdict.errors.map((e) => `${e.code}: ${e.message}`).join('; ')})`,
  );
  const schemaBroken = JSON.parse(JSON.stringify(registry));
  schemaBroken.entries[0].evidencePaths = [{ path: 'x.md', file: schemaBroken.entries[0].source.file, line: 1, kind: 'bogus' }];
  assert(verifyArtifacts(schemaBroken, report).errors.some((e) => e.code === 'entry-schema'), 'an out-of-set evidence kind is an entry-schema error');
  const sourceBroken = JSON.parse(JSON.stringify(registry));
  sourceBroken.entries[0].source.file = 'docs/not-a-source.md';
  assert(verifyArtifacts(sourceBroken, report).errors.some((e) => e.code === 'source-not-in-set'), 'a source outside the pinned set is rejected');
  const emptySource = JSON.parse(JSON.stringify(registry));
  emptySource.totals.bySource[SOURCE_DOCS[0]] = 0;
  assert(verifyArtifacts(emptySource, report).errors.some((e) => e.code === 'source-empty'), 'a zero-entry source is rejected');
  const duplicateIds = JSON.parse(JSON.stringify(registry));
  duplicateIds.entries.push({ ...duplicateIds.entries[0] });
  assert(verifyArtifacts(duplicateIds, report).errors.some((e) => e.code === 'registry-id-duplicate'), 'a duplicate registry id is rejected');
  const danglingFact = {
    ...report,
    facts: report.facts.map((f, i) => (i === 0 ? { ...f, value: { ...f.value, registryId: 'cp-000000000000' } } : f)),
  };
  assert(verifyArtifacts(registry, danglingFact).errors.some((e) => e.code === 'registry-id-bijection'), 'a dangling registry reference breaks the bijection');
  const badSummary = { ...report, summary: { ...report.summary, signals: report.summary.signals + 1 } };
  assert(verifyArtifacts(registry, badSummary).errors.some((e) => e.code === 'report-summary' || e.code === 'report-invalid'), 'a corrupted summary is rejected');

  // --- deterministic bytes --------------------------------------
  assert(serializeRegistry(registry) === serializeRegistry(buildRegistry(first.entries, first.diagnostics, sourceManifestOf(corpus))), 'registry serialization is byte-stable');
  assert(serializeReport(report) === serializeReport(buildReport(registry)), 'report serialization is byte-stable');
  return passed;
}

/* ------------------------------------------------------------------ */
/* CLI                                                                  */
/* ------------------------------------------------------------------ */

const USAGE = [
  'Usage: node tools/customization-registry.mjs [--input <erp-root>] [--output <dir>] [--verify]',
  '       [--sources <manifest.json>]   (manifest: JSON array of paths, or {"sources": [...]});',
  '                                     on any error-level diagnostic NOTHING is written, exit 1',
  '       node tools/customization-registry.mjs --self-test',
].join('\n');

function formatTotalsLine(registry) {
  const t = registry.totals;
  return `[customization-registry] ${registry.entries.length} entries (measured ${t.measured}, heuristic ${t.heuristic}), `
    + `evidencePaths ${t.evidencePaths}, diagnostics ${t.diagnostics}`;
}

function verifyAndReport(outputDir) {
  const result = verifyPackage(outputDir);
  for (const error of result.errors) console.error(`[verify] ${error.code}: ${error.message}`);
  if (result.ok) console.log(`[verify] ok: ${outputDir}`);
  else console.error(`[verify] ${result.errors.length} error(s): ${outputDir}`);
  return result.ok ? 0 : 1;
}

function run(argv) {
  const args = { input: undefined, output: undefined, selfTest: false, verify: false, sources: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input' || arg === '--output') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} requires a value\n${USAGE}`);
      args[arg.slice(2)] = value;
    } else if (arg === '--self-test') {
      args.selfTest = true;
    } else if (arg === '--verify') {
      args.verify = true;
    } else if (arg === '--sources') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`--sources requires a value\n${USAGE}`);
      args.sources = value;
    } else {
      throw new UsageError(`unknown argument "${arg}"\n${USAGE}`);
    }
  }
  if (args.selfTest) {
    const passed = selfTest();
    console.log(`[self-test] ${passed.length}/${passed.length} assertions pass, exit 0`);
    return 0;
  }
  if (args.sources) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(args.sources, 'utf8'));
    } catch (e) {
      throw new UsageError(`cannot read --sources manifest ${args.sources}: ${e.message}`);
    }
    setSources(Array.isArray(parsed) ? parsed : parsed?.sources);
  }
  if (args.verify && !args.output) throw new UsageError(`--verify requires --output\n${USAGE}`);
  if (args.verify && args.input === undefined) return verifyAndReport(args.output);

  const inputRoot = args.input ?? process.env.ERP_DIR ?? DEFAULT_INPUT;
  const outputDir = args.output ?? DEFAULT_OUTPUT;
  const { registry, report } = extractToPackage(inputRoot);
  const errorCount = registry.diagnostics.filter((d) => d.severity === 'error').length;
  if (errorCount > 0) {
    for (const diagnostic of registry.diagnostics.filter((d) => d.severity === 'error')) {
      console.error(`[error] ${diagnostic.file}${diagnostic.line ? `:${diagnostic.line}` : ''}: ${diagnostic.reason}`);
    }
    console.error(`[customization-registry] ${errorCount} error-level diagnostic(s); NOTHING written (target kept as-is): ${outputDir}`);
    return 1;
  }
  writePackage(outputDir, registry, report);
  console.log(formatTotalsLine(registry));
  return args.verify ? verifyAndReport(outputDir) : 0;
}

/** CLI entry: returns the exit code (0 complete, 1 error-level, 2 usage/IO). */
export function main(argv = process.argv.slice(2)) {
  try {
    return run(argv);
  } catch (error) {
    console.error(`[customization-registry] ${error.message}`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
