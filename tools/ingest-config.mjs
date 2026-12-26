#!/usr/bin/env node
/**
 * ingest-config.mjs — nop-app-erp configuration surface → normalized JSON knowledge package.
 *
 * Zero-dependency flat script (checker-family convention, sibling of ingest-orm/model/annotations).
 * Reads the erp checkout read-only (never target/, never _dump/) and emits a `model-package-v1`
 * package with `packageKind: 'config'`:
 *   <output>/manifest.json          — tool, input, generatedAt, status, per-file sha256, totals, diagnostics
 *   <output>/config-keys.json      — config key table + shape-only candidates
 *   <output>/dictionaries.json     — ext:dict dictionaries with ORM back-links
 *   <output>/voucher-templates.json— voucher template head/line structure + balance inputs
 *   <output>/indexes.json          — keyToFile / dictToOrmRefs / entityToFields / consumerToKeys
 *
 * YAML defaults channel (since 1.1.0): leaf keys of MAIN-source application.yaml files land in each
 * key record's `applicationDefaults[]`; leaf keys of `src/test/` application.yaml files land only in
 * `testOverrides[]` (never defaults, never the key count — a test override is not an application
 * default). A KEY_RE-shaped test-yaml leaf with no matching key is counted in
 * `totals.yamlTestOverrides` and diagnosed (`test-yaml-override-without-key`), never faked as a key.
 * Consumer rows carry additive `method` (nearest preceding method-signature name, omitted when the
 * use site is outside any method body) and `role` (Processor | Job | accessor | other, from class /
 * method name suffixes and the package path — always `roleBasis: 'heuristic'`, no Java semantics).
 *
 * Config-key grammar (pinned): KEY_RE = /^erp[.-][a-z0-9]+(?:[.-][a-z0-9]+)*$/. A string literal of
 * that shape is a key only when it is at least one of (main source scope only for the yaml channel):
 *   constant      a `String <FIELD> = "erp-...";` field declaration (holder class + prefix recorded)
 *   config-read   an argument of getConfig(..) / ConfigHelper.* / NopSysVariable* / AppConfig.var(..)
 *                 / AppConfig.getConfigProvider(..), or reached through `*Constants.CONFIG_<X>` /
 *                 `*Configs.CFG_<X>` references
 *   yaml          a leaf dotted key of an application.yaml
 * Dot-form (`erp.`) constants count only with a CONFIG_/CFG_ field name; `erp.err.*` strings are a
 * separate error-code bucket (count only) and are never keys or candidates.
 * Shape-only literals (log text and friends) are recorded as candidates with file:line and never
 * enter keyCount. keyCount = |constant ∪ config-read ∪ yaml|.
 *
 * ORM source set (pinned): only `module-<x>/model/app-erp-<x>.orm.xml`. `_vfs/**\/orm/*.orm.xml`
 * copies are excluded and counted in manifest diagnostics (`ormSourceExcluded`).
 *
 * Severity (pinned):
 *   error       exit 1; package still written with manifest.status='violations'
 *   diagnostic  exit 0; recorded in manifest.diagnostics
 *   info        exit 0; count summary
 *
 * CLI:
 *   node tools/ingest-config.mjs [--input <erp-root>] [--output <dir>] [--verify]
 *   node tools/ingest-config.mjs --self-test
 *   node tools/ingest-config.mjs --output <dir> --verify        # verify an existing package only
 * Exit codes: 0 complete · 1 error-level violation · 2 usage/IO.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { load as yamlLoad } from './vendor/js-yaml.mjs';
import { parseXmlLoose } from './xml-loose.mjs';

export const TOOL = { name: 'ingest-config', version: '1.0.0' };
export const CONSUMER_ROLES = ['Processor', 'Job', 'accessor', 'other'];
export const PIPELINE_ID = 'model-package-v1';
export const PACKAGE_KIND = 'config';
export const DEFAULT_INPUT = '/Volumes/data2/app/nop-app-erp';
export const DEFAULT_OUTPUT = 'analyzed/erp-config';
export const KEY_RE = /^erp[.-][a-z0-9]+(?:[.-][a-z0-9]+)*$/;
export const isDotForm = (value) => String(value).startsWith('erp.');
export const isErrorCode = (value) => String(value).startsWith('erp.err.');
export const isHolderField = (fieldName) => /^(CONFIG_|CFG_)/.test(String(fieldName));
export const PACKAGE_FILES = ['config-keys.json', 'dictionaries.json', 'indexes.json', 'voucher-templates.json'];
export const VOUCHER_HEAD = 'app.erp.fin.dao.entity.ErpFinVoucherTemplate';
export const VOUCHER_LINE = 'app.erp.fin.dao.entity.ErpFinVoucherTemplateLine';
export const VOUCHER_ORM = 'module-finance/model/app-erp-finance.orm.xml';
export const BALANCE_INPUTS = ['dcDirection', 'amountExpression', 'subjectCode'];
const MANIFEST_TOTAL_KEYS = [
  'keys', 'constants', 'configReads', 'yamlKeys', 'candidates',
  'dictionaries', 'ormDictRefs', 'templateEntities', 'templateFields',
];
const MANIFEST_TOTAL_OPTIONAL_KEYS = ['yamlTestOverrides'];
const SEVERITY_ORDER = { error: 0, diagnostic: 1, info: 2 };

export class IngestError extends Error {
  constructor(message, loc) {
    super(loc ? `${loc}: ${message}` : message);
    this.name = 'IngestError';
  }
}

class UsageError extends Error {}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export function sortedClone(value) {
  if (Array.isArray(value)) return value.map(sortedClone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).filter((k) => value[k] !== undefined).sort()) out[k] = sortedClone(value[k]);
    return out;
  }
  return value;
}

const jsonText = (value) => `${JSON.stringify(sortedClone(value), null, 2)}\n`;
const uniqueSorted = (items) => [...new Set(items)].sort();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Module id from a repo-relative path: module-<id>/... else the first path segment. */
export const moduleOfPath = (rel) => {
  const m = String(rel).match(/(?:^|\/)module-([^/]+)\//);
  return m ? m[1] : String(rel).split('/')[0] || 'unknown';
};

export const isTestPath = (rel) => String(rel).includes('/src/test/');

/* ------------------------------------------------------------------ *
 * File collection (read-only; target/ and _dump/ are never sources)
 * ------------------------------------------------------------------ */

function walkDir(root, onFile) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => cmp(a.name, b.name));
    for (const e of entries) {
      if (e.name === 'target' || e.name === '_dump' || e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(abs);
      } else if (e.isFile()) {
        onFile(abs);
      }
    }
  }
}

/** Collect every input family this tool reads. Paths are repo-relative, sorted. */
export function collectInputs(inputRoot) {
  const out = { java: [], dicts: [], applicationYamls: [], ormModel: [], ormVfsCount: 0 };
  const rel = (abs) => path.relative(inputRoot, abs).split(path.sep).join('/');
  walkDir(inputRoot, (abs) => {
    const r = rel(abs);
    if (r.endsWith('.dict.yaml')) out.dicts.push(r);
    else if (path.posix.basename(r) === 'application.yaml') out.applicationYamls.push(r);
    else if (r.endsWith('.orm.xml') && r.includes('/_vfs/')) out.ormVfsCount += 1;
  });
  for (const top of fs.readdirSync(inputRoot).sort()) {
    if (!/^module-/.test(top) && top !== 'app-erp-all' && top !== 'src') continue;
    const absTop = path.join(inputRoot, top);
    if (!fs.statSync(absTop).isDirectory()) continue;
    walkDir(absTop, (abs) => {
      if (abs.endsWith('.java')) out.java.push(rel(abs));
    });
  }
  out.java = uniqueSorted(out.java);
  const modelDir = (mod) => path.join(inputRoot, mod, 'model');
  for (const top of fs.readdirSync(inputRoot).sort()) {
    if (!/^module-/.test(top)) continue;
    const dir = modelDir(top);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      if (/^app-erp-.*\.orm\.xml$/.test(f)) out.ormModel.push(`${top}/model/${f}`);
    }
  }
  out.java.sort();
  out.dicts.sort();
  out.applicationYamls.sort();
  out.ormModel.sort();
  return out;
}

/* ------------------------------------------------------------------ *
 * Restricted Java parsing (comment masking + line-aware scanning)
 * ------------------------------------------------------------------ */

const CONTROL_WORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'do', 'else', 'try',
  'assert', 'throw', 'new', 'super', 'this', 'case', 'default',
]);
const FIELD_TYPES = 'String|int|long|double|float|boolean|Integer|Long|Double|Float|Boolean|BigDecimal|Duration|short|byte|char';

/**
 * Replace comment characters with spaces (newlines preserved) so every later regex runs on code
 * only while character offsets still match the original text. String/char literals are kept.
 */
export function maskComments(text) {
  let out = '';
  let state = 'code';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; out += '  '; i += 1; }
      else if (c === '/' && n === '*') { state = 'block'; out += '  '; i += 1; }
      else if (c === '"') { state = 'string'; out += c; }
      else if (c === "'") { state = 'char'; out += c; }
      else out += c;
    } else if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; } else out += ' ';
    } else if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; out += '  '; i += 1; } else out += c === '\n' ? '\n' : ' ';
    } else if (state === 'string') {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 1; } else if (c === '"') state = 'code';
    } else {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 1; } else if (c === "'") state = 'code';
    }
  }
  return out;
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineOf(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

/** End index of the parenthesized span opening at `open` (string-aware), or -1. */
function matchingParen(code, open) {
  let depth = 0;
  let state = 'code';
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (state === 'string') {
      if (c === '\\') i += 1; else if (c === '"') state = 'code';
      continue;
    }
    if (c === '"') { state = 'string'; continue; }
    if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

/** Spans of config-read call arguments: [startIndex, endIndex]. */
export function configReadSpans(code) {
  const spans = [];
  const CALL = /\b(?:getConfig|AppConfig\s*\.\s*var|AppConfig\s*\.\s*getConfigProvider|ConfigHelper\s*\.\s*[A-Za-z_$][\w$]*|NopSysVariable[\w$.]*)\s*\(/g;
  for (const m of code.matchAll(CALL)) {
    const open = m.index + m[0].length - 1;
    const end = matchingParen(code, open);
    if (end > open) spans.push([open, end]);
    if (/getConfigProvider/.test(m[0])) {
      // AppConfig.getConfigProvider().assignConfigValue(key, value) / updateConfigValue(..)
      const chain = code.slice(end + 1).match(/^\s*\.\s*[A-Za-z_$][\w$]*\s*\(/);
      if (chain) {
        const open2 = end + 1 + chain[0].length - 1;
        const end2 = matchingParen(code, open2);
        if (end2 > open2) spans.push([open2, end2]);
      }
    }
  }
  return spans;
}

const inSpans = (index, spans) => spans.some(([s, e]) => index > s && index < e);

function precedingComment(lines, lineNo) {
  const i = lineNo - 2; // 0-based index of the line above (lineNo is 1-based)
  if (i < 0) return null;
  const trimmed = lines[i].trim();
  if (trimmed.endsWith('*/')) {
    let j = i;
    while (j >= 0 && !lines[j].includes('/*')) j -= 1;
    if (j < 0) return null;
    const block = lines.slice(j, i + 1).join('\n');
    return {
      text: block.trim(),
      style: block.trimStart().startsWith('/**') ? 'javadoc' : 'block',
      startLine: j + 1,
      endLine: i + 1,
    };
  }
  if (trimmed.startsWith('//')) {
    let j = i;
    while (j >= 0 && lines[j].trim().startsWith('//')) j -= 1;
    return {
      text: lines.slice(j + 1, i + 1).join('\n').trim(),
      style: 'line',
      startLine: j + 2,
      endLine: i + 1,
    };
  }
  return null;
}

const prefixOf = (fieldName) => (/^CONFIG_/.test(fieldName) ? 'CONFIG_' : /^CFG_/.test(fieldName) ? 'CFG_' : 'other');

/**
 * Heuristic consumer role from name suffixes and the package path (no Java semantics).
 * Precedence: Job > Processor > accessor > other. Callers must label the result `heuristic`.
 */
export function classifyConsumerRole({ containerClass, method, file }) {
  const cls = String(containerClass ?? '');
  const rel = String(file ?? '');
  const m = String(method ?? '');
  if (/(?:^|\/)job\//.test(rel) || /Job$/.test(cls)) return 'Job';
  if (/(?:^|\/)processor\//.test(rel) || /Processor$/.test(cls)) return 'Processor';
  if (/^(?:get|set|is)[A-Z]/.test(m) || /(?:ConfigHelper|ConfigProvider|Configs|Constants|Settings)$/.test(cls)) return 'accessor';
  return 'other';
}

/** Parse one Java source. Restricted: no full grammar, only the shapes this ingest classifies. */
export function parseJavaSource(relFile, text) {
  const lines = text.split('\n');
  const code = maskComments(text);
  const starts = lineStarts(code);
  const sourceScope = isTestPath(relFile) ? 'test' : 'main';

  const holders = [];
  for (const m of code.matchAll(/\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g)) holders.push({ name: m[1], index: m.index });
  const holderAt = (index) => {
    let prev = null;
    for (const h of holders) {
      if (h.index <= index) prev = h.name;
      else if (prev === null) return h.name; // annotation/field before the first type: attribute to it
      else break;
    }
    return prev;
  };

  const methodLines = [];
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('*') || t.startsWith('//') || t.startsWith('@')) return;
    const m = t.match(/^(?:(?:public|private|protected|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>]+>\s*)?[\w$<>[\],.? ]+\s+([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?:throws [\w$., ]+)?\{\s*$/);
    if (m && !CONTROL_WORDS.has(m[1])) methodLines.push({ line: i + 1, name: m[1] });
  });
  const methodAt = (line) => {
    let name = null;
    for (const m of methodLines) { if (m.line <= line) name = m.name; else break; }
    return name;
  };
  const symbolAt = (line, index) => methodAt(line) ?? holderAt(index);

  const fieldRe = new RegExp(`\\b(${FIELD_TYPES})\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*([^;]+);`, 'g');
  const fields = [];
  for (const m of code.matchAll(fieldRe)) {
    fields.push({
      type: m[1],
      name: m[2],
      value: m[3].trim(),
      line: lineOf(starts, m.index),
      holderClass: holderAt(m.index),
    });
  }

  const declarations = [];
  for (const f of fields) {
    if (f.type !== 'String' || !/^"(?:[^"\\]|\\.)*"$/.test(f.value)) continue;
    const value = f.value.slice(1, -1);
    if (!KEY_RE.test(value)) continue;
    // dot-form constants are keys only through the CONFIG_/CFG_ holder convention; erp.err.* is
    // an error code, never a config key (the bucket is counted, not listed)
    if (isErrorCode(value)) continue;
    if (isDotForm(value) && !isHolderField(f.name)) continue;
    const c = precedingComment(lines, f.line);
    declarations.push({
      value,
      file: relFile,
      line: f.line,
      fieldName: f.name,
      holderClass: f.holderClass,
      prefix: prefixOf(f.name),
      kind: 'constant',
      comment: c?.text,
      commentStyle: c?.style,
      commentLines: c ? [c.startLine, c.endLine] : undefined,
      sourceScope,
    });
  }

  const readSpans = configReadSpans(code);
  const literals = [];
  const errorCodes = [];
  for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    const value = m[1];
    if (isErrorCode(value)) { errorCodes.push({ value, line: lineOf(starts, m.index) }); continue; }
    if (!KEY_RE.test(value)) continue;
    literals.push({ value, index: m.index, line: lineOf(starts, m.index) });
  }

  const constantRefs = [];
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\.(CONFIG_[A-Za-z0-9_]+|CFG_[A-Za-z0-9_]+)\b/g)) {
    const line = lineOf(starts, m.index);
    constantRefs.push({
      holder: m[1],
      fieldName: m[2],
      line,
      symbol: methodAt(line) ?? holderAt(m.index),
      method: methodAt(line) ?? undefined,
      containerClass: holderAt(m.index),
      sourceScope,
    });
  }

  return { file: relFile, sourceScope, declarations, fields, literals, errorCodes, readSpans, constantRefs, methodAt, symbolAt, holderAt };
}

/* ------------------------------------------------------------------ *
 * Config surface aggregation
 * ------------------------------------------------------------------ */

function flattenYaml(node, prefix, out) {
  if (node && typeof node === 'object' && !Array.isArray(node)) {
    for (const [k, v] of Object.entries(node)) flattenYaml(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out.push({ path: prefix, value: node });
  }
}

/** Distinct module ids and source files evidenced by a key's declarations/consumers. */
export function keyEvidenceFiles(rec) {
  return uniqueSorted([
    ...(rec.declarations ?? []).map((d) => d.file),
    ...(rec.consumers ?? []).map((c) => c.file),
    ...(rec.applicationDefaults ?? []).map((a) => a.file),
  ]);
}

/**
 * Build the whole in-memory surface. Pure over the given sources; all file orders are sorted.
 * Returns { keys, candidates, dictionaries, templates, indexes, totals, diagnostics, errors }.
 */
export function buildConfigSurface({ javaSources, yamlDocs, dictionaryDocs, ormRefs, templates, ormSourceExcluded = 0 }) {
  const diagnostics = [];
  const errors = [];
  const diag = (code, message, extra = {}) => diagnostics.push({ severity: 'diagnostic', code, message, ...extra });

  // ---- Java: field/const indexes ----
  const constByField = new Map(); // fieldName -> [decl]
  const fieldsByHolder = new Map(); // holderClass -> [field declaration]
  const allLiterals = [];
  const allRefs = [];
  const allErrorCodes = [];
  for (const src of javaSources) {
    for (const d of src.declarations) {
      (constByField.get(d.fieldName) ?? constByField.set(d.fieldName, []).get(d.fieldName)).push(d);
    }
    for (const f of src.fields) {
      (fieldsByHolder.get(f.holderClass) ?? fieldsByHolder.set(f.holderClass, []).get(f.holderClass)).push({ ...f, file: src.file });
    }
    for (const l of src.literals) allLiterals.push({ ...l, file: src.file, sourceScope: src.sourceScope });
    for (const r of src.constantRefs) allRefs.push({ ...r, file: src.file });
    for (const e of src.errorCodes) allErrorCodes.push({ ...e, file: src.file });
  }

  const constantKeys = new Set(javaSources.flatMap((s) => s.declarations.map((d) => d.value)));
  const sourceByFile = new Map(javaSources.map((s) => [s.file, s]));
  const literalReadKeys = new Set(allLiterals.filter((l) => inSpans(l.index, sourceByFile.get(l.file)?.readSpans ?? [])).map((l) => l.value));
  const configReadKeys = new Set(literalReadKeys);
  const consumersByKey = new Map();
  const addConsumer = (key, c) => {
    const list = consumersByKey.get(key) ?? consumersByKey.set(key, []).get(key);
    if (!list.some((x) => x.file === c.file && x.line === c.line && x.via === c.via && x.fieldName === c.fieldName)) list.push(c);
  };

  for (const ref of allRefs) {
    const candidates = constByField.get(ref.fieldName) ?? [];
    const exact = candidates.filter((d) => d.holderClass === ref.holder);
    let resolved = null;
    if (exact.length === 1) resolved = exact[0];
    else if (exact.length > 1) {
      diag('ambiguous-constant-ref', `${ref.holder}.${ref.fieldName} matches ${exact.length} declarations`, { file: ref.file, line: ref.line });
    } else if (candidates.length === 1) resolved = candidates[0];
    else if (candidates.length > 1) {
      diag('ambiguous-constant-ref', `${ref.holder}.${ref.fieldName} matches ${candidates.length} declarations in other holders`, { file: ref.file, line: ref.line });
    }
    if (!resolved) {
      if (exact.length === 0 && candidates.length === 0) {
        diag('unresolved-constant-ref', `${ref.holder}.${ref.fieldName} does not resolve to a scanned erp key constant`, { file: ref.file, line: ref.line });
      }
      continue;
    }
    configReadKeys.add(resolved.value);
    const refMethod = ref.method ?? undefined;
    addConsumer(resolved.value, {
      file: ref.file, line: ref.line, symbol: ref.symbol ?? ref.holder,
      via: 'constant', fieldName: ref.fieldName, sourceScope: ref.sourceScope,
      ...(refMethod ? { method: refMethod } : {}),
      role: classifyConsumerRole({ containerClass: ref.containerClass, method: refMethod, file: ref.file }),
      roleBasis: 'heuristic',
    });
  }

  // ---- yaml ----
  const yamlKeys = new Map(); // key -> [{file,path,value}] (MAIN-source application.yaml only)
  const testOverrides = new Map(); // leaf -> [{file,path,value}] (src/test/ application.yaml only)
  for (const doc of yamlDocs) {
    const testDoc = isTestPath(doc.file);
    const leaves = [];
    flattenYaml(doc.data, '', leaves);
    for (const leaf of leaves) {
      if (!KEY_RE.test(leaf.path)) continue;
      const target = testDoc ? testOverrides : yamlKeys;
      (target.get(leaf.path) ?? target.set(leaf.path, []).get(leaf.path)).push({ file: doc.file, path: leaf.path, value: leaf.value });
    }
  }
  const testOverrideLeaves = [...testOverrides.values()].reduce((n, v) => n + v.length, 0);
  for (const [key, values] of yamlKeys) {
    if (values.length > 1) diag('yaml-key-multiple-values', `${key} is defined ${values.length} times; all values kept`, { file: values[0].file });
  }

  // non-declaration literal lines of a classified key become consumers (read or plain use);
  // shape-only literals stay candidates with file:line and are never consumer rows
  const classified = new Set([...constantKeys, ...configReadKeys, ...yamlKeys.keys()]);
  const declarationSites = new Set(javaSources.flatMap((s) => s.declarations.map((d) => `${d.file}:${d.line}:${d.value}`)));
  for (const l of allLiterals) {
    if (!classified.has(l.value) || declarationSites.has(`${l.file}:${l.line}:${l.value}`)) continue;
    const src = sourceByFile.get(l.file);
    const symbol = src?.symbolAt(l.line, l.index);
    const litMethod = src?.methodAt(l.line) ?? undefined;
    if (!symbol) {
      diag('unattributable-line', `cannot attribute a key literal to a class or method`, { file: l.file, line: l.line });
      continue;
    }
    addConsumer(l.value, {
      file: l.file, line: l.line, symbol,
      via: inSpans(l.index, src.readSpans) ? 'literal' : 'use',
      sourceScope: l.sourceScope,
      ...(litMethod ? { method: litMethod } : {}),
      role: classifyConsumerRole({ containerClass: src?.holderAt(l.index), method: litMethod, file: l.file }),
      roleBasis: 'heuristic',
    });
  }

  // ---- assemble key records ----
  const allKeys = uniqueSorted([...constantKeys, ...configReadKeys, ...yamlKeys.keys()]);
  const keys = allKeys.map((key) => {
    const declarations = javaSources.flatMap((s) => s.declarations.filter((d) => d.value === key));
    // literal read sites are declaration-shaped provenance too (kind: config-read)
    for (const s of javaSources) {
      for (const l of s.literals) {
        if (l.value !== key || declarationSites.has(`${s.file}:${l.line}:${l.value}`)) continue;
        if (!inSpans(l.index, s.readSpans)) continue;
        declarations.push({
          file: s.file, line: l.line, fieldName: null, holderClass: s.holderAt(l.index),
          kind: 'config-read', sourceScope: s.sourceScope,
        });
      }
    }
    declarations.sort((a, b) => cmp(a.file, b.file) || a.line - b.line || cmp(a.kind, b.kind));
    const rec = {
      key,
      declarations,
      consumers: (consumersByKey.get(key) ?? []).slice().sort((a, b) => cmp(a.file, b.file) || a.line - b.line || cmp(a.via, b.via)),
      applicationDefaults: (yamlKeys.get(key) ?? []).slice().sort((a, b) => cmp(a.file, b.file)),
      testOverrides: (testOverrides.get(key) ?? []).slice().sort((a, b) => cmp(a.file, b.file)),
    };
    // default association: same holder class + file, both naming conventions, never a guess
    const defaultCandidates = [];
    for (const d of declarations.filter((x) => x.kind === 'constant')) {
      const x = d.fieldName.replace(/^(CONFIG_|CFG_)/, '');
      const wanted = new Set([`${x}_DEFAULT`, `DEFAULT_${x}`]);
      for (const f of fieldsByHolder.get(d.holderClass) ?? []) {
        if (f.file === d.file && wanted.has(f.name)) defaultCandidates.push({ ...f, forField: d.fieldName });
      }
    }
    if (defaultCandidates.length === 1) {
      rec.defaultValue = defaultCandidates[0].value;
      rec.defaultSource = { file: defaultCandidates[0].file, line: defaultCandidates[0].line, fieldName: defaultCandidates[0].name };
    } else if (defaultCandidates.length > 1) {
      diag('ambiguous-default', `${key}: ${defaultCandidates.length} default candidates (${defaultCandidates.map((c) => c.name).join(', ')}); none chosen`, { file: defaultCandidates[0].file, line: defaultCandidates[0].line });
    }
    return rec;
  });

  // a KEY_RE-shaped test-yaml leaf that matches no key is a diagnostic, never a key
  for (const [leaf, values] of [...testOverrides].sort((a, b) => cmp(a[0], b[0]))) {
    if (allKeys.includes(leaf)) continue;
    diag('test-yaml-override-without-key', `test application.yaml leaf ${leaf} matches no key and stays out of the key count`, { file: values[0].file });
  }

  // ---- candidates ----
  const candidates = allLiterals
    .filter((l) => !classified.has(l.value))
    .map((l) => ({ value: l.value, file: l.file, line: l.line }))
    .sort((a, b) => cmp(a.value, b.value) || cmp(a.file, b.file) || a.line - b.line);

  // ---- dictionaries ----
  const dictionaries = dictionaryDocs
    .filter((d) => d.record)
    .map((d) => ({ ...d.record, ormRefs: (ormRefs.get(d.record.name) ?? []).slice() }))
    .sort((a, b) => cmp(a.name, b.name));
  const dictNames = new Set(dictionaries.map((d) => d.name));
  for (const [name, refs] of [...ormRefs].sort((a, b) => cmp(a[0], b[0]))) {
    if (dictNames.has(name)) continue;
    diag('external-dict-ref', `ext:dict="${name}" targets no ingested dictionary (${refs.length} ORM column(s)); external platform dicts are not faked as package records`, { file: refs[0].file, line: refs[0].line });
  }
  for (const d of dictionaries) {
    if (!d.ormRefs.length) diag('dict-without-orm-ref', `dictionary ${d.name} is referenced by no model ORM column`, { file: d.source.file });
  }
  if (ormSourceExcluded) {
    diagnostics.push({
      severity: 'diagnostic',
      code: 'orm-source-excluded',
      ormSourceExcluded,
      message: `ormSourceExcluded=${ormSourceExcluded}: _vfs/**/orm/*.orm.xml copies are not read; module-<x>/model/app-erp-<x>.orm.xml is the authoritative source set`,
    });
  }

  // ---- indexes ----
  const keyToFile = {};
  for (const rec of keys) keyToFile[rec.key] = keyEvidenceFiles(rec);
  const dictToOrmRefs = {};
  for (const d of dictionaries) if (d.ormRefs.length) dictToOrmRefs[d.name] = d.ormRefs.map(({ file, entity, prop }) => ({ file, entity, prop }));
  const entityToFields = {};
  for (const t of templates) entityToFields[t.entity] = uniqueSorted(t.fields.map((f) => f.name));
  const consumerToKeys = {};
  for (const rec of keys) {
    for (const c of rec.consumers) (consumerToKeys[c.file] ??= new Set()).add(rec.key);
  }
  for (const f of Object.keys(consumerToKeys)) consumerToKeys[f] = [...consumerToKeys[f]].sort();
  const indexes = { keyToFile, dictToOrmRefs, entityToFields, consumerToKeys };

  const totals = {
    keys: allKeys.length,
    constants: constantKeys.size,
    configReads: configReadKeys.size,
    yamlKeys: yamlKeys.size,
    yamlTestOverrides: testOverrideLeaves,
    candidates: new Set(candidates.map((c) => c.value)).size,
    dictionaries: dictionaries.length,
    ormDictRefs: ormRefs.size,
    templateEntities: templates.length,
    templateFields: templates.reduce((n, t) => n + t.fields.length, 0),
  };
  const errorCodes = { count: new Set(allErrorCodes.map((e) => e.value)).size };
  return { keys, candidates, errorCodes, dictionaries, templates, indexes, totals, diagnostics, errors };
}

/* ------------------------------------------------------------------ *
 * ORM model set (pinned source), dictionaries, voucher templates
 * ------------------------------------------------------------------ */

export function parseOrmModel(relFile, text) {
  let root;
  try {
    root = parseXmlLoose(text);
  } catch (e) {
    throw new IngestError(`XML parse error: ${e.message}`, relFile);
  }
  if (root.tag !== 'orm') throw new IngestError(`root element <${root.tag}>, expected <orm>`, `${relFile}:1`);
  const entities = [];
  for (const en of root.elements('entities')[0]?.elements('entity') ?? []) {
    const entity = {
      name: en.attr('name'),
      displayName: en.attr('displayName'),
      tableName: en.attr('tableName'),
      line: en.line,
      file: relFile,
      fields: [],
      relations: [],
    };
    for (const c of en.elements('columns')[0]?.elements('column') ?? []) {
      entity.fields.push({
        name: c.attr('name'),
        displayName: c.attr('displayName'),
        stdDataType: c.attr('stdDataType'),
        stdSqlType: c.attr('stdSqlType'),
        mandatory: c.attr('mandatory') === 'true',
        defaultValue: c.attr('defaultValue'),
        dict: c.attr('ext:dict'),
        file: relFile,
        line: c.line,
      });
    }
    for (const group of ['to-one', 'to-many']) {
      for (const r of en.elements('relations')[0]?.elements(group) ?? []) {
        entity.relations.push({ kind: group, name: r.attr('name'), ref: r.attr('refEntityName'), tagSet: r.attr('tagSet') });
      }
    }
    entities.push(entity);
  }
  return { file: relFile, entities };
}

export function dictNameOf(relFile) {
  const idx = String(relFile).indexOf('_vfs/dict/');
  if (idx < 0) return null;
  return relFile.slice(idx + '_vfs/dict/'.length).replace(/\.dict\.yaml$/, '');
}

export function extractOrmRefs(ormModels) {
  const refs = new Map(); // dictName -> [{file,entity,prop,line}]
  for (const model of ormModels) {
    for (const e of model.entities) {
      for (const f of e.fields) {
        if (!f.dict) continue;
        (refs.get(f.dict) ?? refs.set(f.dict, []).get(f.dict)).push({ file: model.file, entity: e.name, prop: f.name, line: f.line });
      }
    }
  }
  for (const list of refs.values()) list.sort((a, b) => cmp(a.file, b.file) || a.line - b.line);
  return refs;
}

export function extractTemplateEntities(ormModels, diagnostics) {
  const all = ormModels.flatMap((m) => m.entities);
  const out = [];
  for (const [entity, role] of [[VOUCHER_HEAD, 'head'], [VOUCHER_LINE, 'line']]) {
    const hit = all.find((e) => e.name === entity);
    if (!hit) {
      diagnostics.push({ severity: 'diagnostic', code: 'voucher-template-entity-missing', message: `${entity} not found in the pinned ORM model set` });
      continue;
    }
    const fields = hit.fields.map((f) => ({
      name: f.name,
      displayName: f.displayName,
      stdDataType: f.stdDataType,
      mandatory: f.mandatory,
      defaultValue: f.defaultValue,
      dict: f.dict,
      file: f.file,
      line: f.line,
    }));
    const rec = {
      entity,
      role,
      displayName: hit.displayName,
      file: hit.file,
      line: hit.line,
      fields,
      relations: hit.relations.map((r) => ({ kind: r.kind, name: r.name, ref: r.ref, tagSet: r.tagSet })),
    };
    if (role === 'line') rec.balanceInputs = BALANCE_INPUTS;
    out.push(rec);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Package assembly / rendering
 * ------------------------------------------------------------------ */

function readInputSources(inputRoot, { generatedAt }) {
  const inputs = collectInputs(inputRoot);
  const diagnostics = [];
  const errors = [];

  const javaSources = [];
  for (const rel of inputs.java) {
    try {
      javaSources.push(parseJavaSource(rel, fs.readFileSync(path.join(inputRoot, rel), 'utf8')));
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'java-parse-failed', message: `Java source read/parse failed: ${e.message}`, file: rel });
    }
  }

  const yamlDocs = [];
  for (const rel of inputs.applicationYamls) {
    try {
      const data = yamlLoad(fs.readFileSync(path.join(inputRoot, rel), 'utf8'));
      yamlDocs.push({ file: rel, data });
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'yaml-bad', message: `application.yaml parse failed: ${e.message}`, file: rel });
    }
  }

  const dictionaryDocs = [];
  const seenDict = new Set();
  for (const rel of inputs.dicts) {
    const abs = path.join(inputRoot, rel);
    const raw = fs.readFileSync(abs);
    const name = dictNameOf(rel);
    let doc;
    try {
      doc = yamlLoad(raw.toString('utf8'));
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'dict-bad-yaml', message: `dictionary YAML parse failed: ${e.message}`, file: rel });
      continue;
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      diagnostics.push({ severity: 'diagnostic', code: 'dict-bad-shape', message: 'dictionary must be a mapping', file: rel });
      continue;
    }
    if (!name) {
      diagnostics.push({ severity: 'diagnostic', code: 'dict-path-unexpected', message: 'dictionary path has no _vfs/dict/ segment', file: rel });
      continue;
    }
    if (seenDict.has(name)) {
      diagnostics.push({ severity: 'error', code: 'duplicate-record-id', message: `dictionary ${name} declared more than once`, file: rel });
      continue;
    }
    seenDict.add(name);
    for (const field of ['label', 'valueType', 'options']) {
      if (doc[field] === undefined) diagnostics.push({ severity: 'diagnostic', code: 'dict-missing-field', message: `dictionary ${name} has no ${field}`, file: rel });
    }
    const options = Array.isArray(doc.options)
      ? doc.options.map((o, i) => {
        if (!o || typeof o !== 'object' || o.value === undefined || o.label === undefined) {
          diagnostics.push({ severity: 'diagnostic', code: 'dict-option-missing-field', message: `dictionary ${name} option[${i}] lacks value or label`, file: rel });
        }
        return { value: o?.value, label: o?.label, description: o?.description };
      })
      : [];
    dictionaryDocs.push({
      file: rel,
      record: {
        name,
        label: doc.label,
        locale: doc.locale,
        valueType: doc.valueType,
        description: doc.description,
        options,
        module: moduleOfPath(rel),
        source: { file: rel, sha256: sha256(raw) },
      },
    });
  }

  const ormModels = [];
  for (const rel of inputs.ormModel) {
    try {
      ormModels.push(parseOrmModel(rel, fs.readFileSync(path.join(inputRoot, rel), 'utf8')));
    } catch (e) {
      diagnostics.push({ severity: 'diagnostic', code: 'orm-parse-failed', message: `ORM source parse failed: ${e.message}`, file: rel });
    }
  }
  const ormRefs = extractOrmRefs(ormModels);
  const templates = extractTemplateEntities(ormModels, diagnostics);
  const surface = buildConfigSurface({
    javaSources,
    yamlDocs,
    dictionaryDocs,
    ormRefs,
    templates,
    ormSourceExcluded: inputs.ormVfsCount,
  });
  return {
    ...surface,
    diagnostics: [...diagnostics, ...surface.diagnostics],
    errors: [...errors, ...surface.errors],
    inputRoot,
    generatedAt,
    counts: {
      javaFiles: inputs.java.length,
      dictFiles: inputs.dicts.length,
      applicationYamls: inputs.applicationYamls.length,
      ormModelFiles: inputs.ormModel.length,
      ormVfsExcluded: inputs.ormVfsCount,
    },
  };
}

/** Full ingest: read the erp checkout and return the in-memory package (not written). */
export function ingestConfig({ inputRoot, generatedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z') } = {}) {
  if (!inputRoot || !fs.existsSync(inputRoot)) throw new UsageError(`input root not found: ${inputRoot}`);
  if (!fs.statSync(inputRoot).isDirectory()) throw new UsageError(`input root is not a directory: ${inputRoot}`);
  const result = readInputSources(inputRoot, { generatedAt });
  const errorDiags = result.diagnostics.filter((d) => d.severity === 'error');
  result.errors = [...result.errors, ...errorDiags];
  result.diagnostics.push({
    severity: 'info',
    code: 'counts',
    message: `sources: ${JSON.stringify(result.counts)}; keys: ${JSON.stringify(result.totals)}; errorCodes: ${result.errorCodes.count}; failed dictionaries: ${result.diagnostics.filter((d) => d.code === 'dict-bad-yaml' || d.code === 'dict-bad-shape').length}`,
  });
  result.diagnostics = sortDiagnostics(result.diagnostics);
  return result;
}

function sortDiagnostics(list) {
  const seen = new Set();
  return list
    .filter((d) => {
      const k = `${d.severity}\u0000${d.code}\u0000${d.file ?? ''}\u0000${d.line ?? ''}\u0000${d.message}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) =>
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9)
      || cmp(a.code, b.code) || cmp(a.file ?? '', b.file ?? '') || (a.line ?? 0) - (b.line ?? 0) || cmp(a.message, b.message));
}

/** Render the five package files as strings. Only manifest.generatedAt is a timestamp. */
export function renderPackage(result) {
  const pkg = {
    'config-keys.json': jsonText({ keys: result.keys, candidates: result.candidates, errorCodes: result.errorCodes }),
    'dictionaries.json': jsonText({ dictionaries: result.dictionaries }),
    'indexes.json': jsonText(result.indexes),
    'voucher-templates.json': jsonText({ balanceInputs: BALANCE_INPUTS, templates: result.templates }),
  };
  const files = Object.keys(pkg).sort().map((p) => ({ path: p, sha256: sha256(pkg[p]), bytes: Buffer.byteLength(pkg[p]) }));
  const manifest = {
    pipeline: PIPELINE_ID,
    packageKind: PACKAGE_KIND,
    tool: TOOL,
    input: result.inputRoot,
    generatedAt: result.generatedAt,
    status: result.errors.length ? 'violations' : 'complete',
    files,
    totals: result.totals,
    diagnostics: result.diagnostics,
  };
  pkg['manifest.json'] = jsonText(manifest);
  return pkg;
}

export function writePackage(outputDir, pkg) {
  fs.mkdirSync(outputDir, { recursive: true });
  for (const name of Object.keys(pkg).sort()) fs.writeFileSync(path.join(outputDir, name), pkg[name]);
}

/* ------------------------------------------------------------------ *
 * --verify: read-only package self-check (never re-reads the erp source)
 * ------------------------------------------------------------------ */

const REQUIRED_MANIFEST_FIELDS = ['pipeline', 'packageKind', 'tool', 'input', 'generatedAt', 'status', 'files', 'totals', 'diagnostics'];
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * Validate a written package: manifest schema, file hashes/bytes, record shapes, and
 * indexes-in-package reference integrity. keyToFile/dictToOrmRefs point into the erp
 * checkout (outside the package) and are only checked to be non-empty strings.
 * Exit-code contract for the CLI: 0 = no error (diagnostics allowed), 1 = error, 2 = IO.
 */
export function verifyPackage(outputDir) {
  const errors = [];
  const push = (code, message, extra = {}) => errors.push({ code, message, ...extra });
  const manifestPath = path.join(outputDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new UsageError(`package not found: ${manifestPath}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    push('manifest-unparseable', `manifest.json is not valid JSON: ${e.message}`);
    return { ok: false, errors };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    push('manifest-schema', 'manifest.json must be an object');
    return { ok: false, errors };
  }
  for (const f of REQUIRED_MANIFEST_FIELDS) if (manifest[f] === undefined) push('manifest-schema', `manifest is missing "${f}"`);
  if (manifest.pipeline !== PIPELINE_ID) push('manifest-schema', `manifest.pipeline must be "${PIPELINE_ID}"`);
  if (manifest.packageKind !== PACKAGE_KIND) push('manifest-schema', `manifest.packageKind must be "${PACKAGE_KIND}"`);
  if (!manifest.tool || manifest.tool.name !== TOOL.name || !isNonEmptyString(manifest.tool.version)) push('manifest-schema', 'manifest.tool must be {name:"ingest-config", version}');
  if (!isNonEmptyString(manifest.input)) push('manifest-schema', 'manifest.input must be a non-empty string');
  if (!isNonEmptyString(manifest.generatedAt)) push('manifest-schema', 'manifest.generatedAt must be a non-empty string');
  if (!['complete', 'violations'].includes(manifest.status)) push('manifest-schema', 'manifest.status must be complete|violations');
  if (!manifest.totals || typeof manifest.totals !== 'object') push('manifest-schema', 'manifest.totals must be an object');
  else for (const k of MANIFEST_TOTAL_KEYS) if (typeof manifest.totals[k] !== 'number') push('manifest-schema', `manifest.totals.${k} must be a number`);
  else for (const k of MANIFEST_TOTAL_OPTIONAL_KEYS) {
    if (manifest.totals[k] !== undefined && typeof manifest.totals[k] !== 'number') push('manifest-schema', `manifest.totals.${k} must be a number`);
  }
  if (!Array.isArray(manifest.diagnostics)) push('manifest-schema', 'manifest.diagnostics must be an array');
  else for (const d of manifest.diagnostics) {
    if (!d || !['error', 'diagnostic', 'info'].includes(d.severity) || !isNonEmptyString(d.code) || !isNonEmptyString(d.message)) {
      push('manifest-schema', 'every diagnostic needs severity error|diagnostic|info, code and message');
    }
  }

  const fileEntries = Array.isArray(manifest.files) ? manifest.files : [];
  const declared = new Set(fileEntries.map((f) => f?.path));
  for (const name of PACKAGE_FILES) if (!declared.has(name)) push('manifest-schema', `manifest.files does not list ${name}`);
  const parsed = {};
  for (const entry of fileEntries) {
    if (!entry || !isNonEmptyString(entry.path) || !isNonEmptyString(entry.sha256) || typeof entry.bytes !== 'number') {
      push('manifest-schema', 'manifest.files entries need {path, sha256, bytes}');
      continue;
    }
    const abs = path.join(outputDir, entry.path);
    if (!fs.existsSync(abs)) {
      push('missing-package-file', `${entry.path} is listed in manifest.files but missing`, { file: entry.path });
      continue;
    }
    const raw = fs.readFileSync(abs);
    if (sha256(raw) !== entry.sha256) push('file-hash-mismatch', `${entry.path} sha256 differs from manifest`, { file: entry.path });
    if (raw.length !== entry.bytes) push('file-hash-mismatch', `${entry.path} byte length differs from manifest`, { file: entry.path });
    try {
      parsed[entry.path] = JSON.parse(raw.toString('utf8'));
    } catch (e) {
      push('json-unparseable', `${entry.path} is not valid JSON: ${e.message}`, { file: entry.path });
    }
  }

  const keyDoc = parsed['config-keys.json'];
  const dictDoc = parsed['dictionaries.json'];
  const idx = parsed['indexes.json'];
  const tplDoc = parsed['voucher-templates.json'];

  const keyNames = new Set();
  const consumerFiles = new Set();
  if (!keyDoc || !Array.isArray(keyDoc.keys)) push('record-schema', 'config-keys.json needs keys[]');
  else for (const rec of keyDoc.keys) {
    if (!rec || !isNonEmptyString(rec.key) || !KEY_RE.test(rec.key)) push('record-schema', 'config key record needs a KEY_RE key');
    else if (keyNames.has(rec.key)) push('duplicate-record-id', `config key ${rec.key} appears twice`);
    else keyNames.add(rec.key);
    if (!Array.isArray(rec?.declarations)) push('record-schema', `config key ${rec?.key} needs declarations[]`);
    if (!Array.isArray(rec?.consumers)) push('record-schema', `config key ${rec?.key} needs consumers[]`);
    else for (const c of rec.consumers) {
      if (!c || !isNonEmptyString(c.file) || typeof c.line !== 'number' || !isNonEmptyString(c.symbol)) push('record-schema', `config key ${rec?.key} consumer needs {file,line,symbol}`);
      else if (c.role !== undefined && !CONSUMER_ROLES.includes(c.role)) push('record-schema', `config key ${rec?.key} consumer role must be one of ${CONSUMER_ROLES.join('|')}`);
      else consumerFiles.add(c.file);
    }
    if (!Array.isArray(rec?.applicationDefaults)) push('record-schema', `config key ${rec?.key} needs applicationDefaults[]`);
    if (rec?.testOverrides !== undefined && (!Array.isArray(rec.testOverrides) || rec.testOverrides.some((t) => !t || !isNonEmptyString(t.file) || !isNonEmptyString(t.path)))) {
      push('record-schema', `config key ${rec?.key} testOverrides entries need {file,path}`);
    }
  }

  const dictNames = new Set();
  if (!dictDoc || !Array.isArray(dictDoc.dictionaries)) push('record-schema', 'dictionaries.json needs dictionaries[]');
  else for (const d of dictDoc.dictionaries) {
    if (!d || !isNonEmptyString(d.name)) push('record-schema', 'dictionary record needs a name');
    else if (dictNames.has(d.name)) push('duplicate-record-id', `dictionary ${d.name} appears twice`);
    else dictNames.add(d.name);
    if (!Array.isArray(d?.options)) push('record-schema', `dictionary ${d?.name} needs options[]`);
    if (!d?.source || !isNonEmptyString(d.source.file) || !isNonEmptyString(d.source.sha256)) push('record-schema', `dictionary ${d?.name} needs source{file,sha256}`);
  }

  const tplEntities = new Map();
  if (!tplDoc || !Array.isArray(tplDoc.templates)) push('record-schema', 'voucher-templates.json needs templates[]');
  else for (const t of tplDoc.templates) {
    if (!t || !isNonEmptyString(t.entity)) push('record-schema', 'voucher template record needs an entity');
    else if (tplEntities.has(t.entity)) push('duplicate-record-id', `voucher template ${t.entity} appears twice`);
    else tplEntities.set(t.entity, new Set((t.fields ?? []).map((f) => f?.name)));
    if (!Array.isArray(t?.fields)) push('record-schema', `voucher template ${t?.entity} needs fields[]`);
    else for (const f of t.fields) if (!f || !isNonEmptyString(f.name) || typeof f.line !== 'number') push('record-schema', `voucher template ${t?.entity} field needs {name,line}`);
  }
  if (tplDoc && !isStringArray(tplDoc.balanceInputs)) push('record-schema', 'voucher-templates.json needs balanceInputs[]');

  if (!idx || typeof idx !== 'object') push('record-schema', 'indexes.json must be an object');
  else {
    for (const [k, v] of Object.entries(idx.keyToFile ?? {})) {
      if (!keyNames.has(k)) push('index-dangling-reference', `keyToFile key ${k} is not a config key`);
      if (!isStringArray(v) || !v.length) push('index-dangling-reference', `keyToFile[${k}] must be a non-empty string array`);
    }
    for (const [k, refs] of Object.entries(idx.dictToOrmRefs ?? {})) {
      if (!dictNames.has(k)) push('index-dangling-reference', `dictToOrmRefs key ${k} is not a dictionary`);
      if (!Array.isArray(refs) || !refs.length) push('index-dangling-reference', `dictToOrmRefs[${k}] must be a non-empty array`);
      else for (const r of refs) {
        if (!r || !isNonEmptyString(r.file) || !isNonEmptyString(r.entity) || !isNonEmptyString(r.prop)) {
          push('index-dangling-reference', `dictToOrmRefs[${k}] entries need non-empty {file,entity,prop}`);
        }
      }
    }
    for (const [k, fields] of Object.entries(idx.entityToFields ?? {})) {
      if (!tplEntities.has(k)) push('index-dangling-reference', `entityToFields entity ${k} is not a voucher template entity`);
      for (const f of fields ?? []) if (!tplEntities.get(k)?.has(f)) push('index-dangling-reference', `entityToFields[${k}] field ${f} is not on that entity`);
    }
    for (const [k, keys] of Object.entries(idx.consumerToKeys ?? {})) {
      if (!consumerFiles.has(k)) push('index-dangling-reference', `consumerToKeys file ${k} is not a config-key consumer file`);
      for (const key of keys ?? []) if (!keyNames.has(key)) push('index-dangling-reference', `consumerToKeys[${k}] key ${key} is not a config key`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/* ------------------------------------------------------------------ *
 * Self-test (embedded fixtures, fault injection)
 * ------------------------------------------------------------------ */

const FIXTURE_JAVA_CONSTANTS = [
  'package app.erp.t.service;',
  '',
  'public interface ErpTConstants {',
  '    /**',
  '     * 演示开关（Javadoc 风格）：是否启用演示。',
  '     */',
  '    String CONFIG_DEMO_ENABLED = "erp-t.demo-enabled";',
  '    int DEMO_ENABLED_DEFAULT = 7;',
  '',
  '    // 行注释风格：并发重试上限。',
  '    String CONFIG_MAX_RETRY = "erp-t.max-retry";',
  '    int MAX_RETRY_DEFAULT = 3;',
  '',
  '    String CONFIG_AMBIGUOUS = "erp-t.ambiguous";',
  '    int AMBIGUOUS_DEFAULT = 1;',
  '    int DEFAULT_AMBIGUOUS = 2;',
  '',
  '    /**',
  '     * 点号形式配置（Javadoc）：审计开关。',
  '     */',
  '    String CONFIG_AUDIT_ENABLED = "erp.audit.enabled";',
  '    boolean AUDIT_ENABLED_DEFAULT = true;',
  '',
  '    String ERR_NOT_FOUND = "erp.err.not-found";',
  '}',
  '',
].join('\n');

const FIXTURE_JAVA_CONFIGS = [
  'package app.erp.t.service;',
  '',
  'public interface ErpTConfigs {',
  '    /** 审批开关。 */',
  '    String CFG_APPROVAL_ENABLED = "erp-t.approval-enabled";',
  '    boolean DEFAULT_APPROVAL_ENABLED = false;',
  '',
  '    String CFG_NO_DEFAULT = "erp-t.no-default";',
  '}',
  '',
].join('\n');

const FIXTURE_JAVA_USER = [
  'package app.erp.t.service;',
  '',
  'public class ErpTConfigUser {',
  '    public boolean approval() {',
  '        return AppConfig.var(ErpTConfigs.CFG_APPROVAL_ENABLED, ErpTConfigs.DEFAULT_APPROVAL_ENABLED);',
  '    }',
  '',
  '    public void logOnly() {',
  '        LOG.info("erp-t.log-only");',
  '    }',
  '',
  '    public void bad() {',
  '        AppConfig.var(UnknownConfigs.CONFIG_MISSING, false);',
  '    }',
  '',
  '    public String dotRead() {',
  '        return AppConfig.var("erp.t.read-only", "x");',
  '    }',
  '',
  '    public int getRetryLimit() {',
  '        return AppConfig.var(ErpTConstants.CONFIG_MAX_RETRY, 3);',
  '    }',
  '}',
  '',
].join('\n');

const FIXTURE_JAVA_JOB = [
  'package app.erp.t.service.job;',
  '',
  'public class ErpTDemoJob {',
  '    public void execute() {',
  '        AppConfig.var(ErpTConstants.CONFIG_DEMO_ENABLED, true);',
  '        AppConfig.var(ErpTDemoConfigs.CONFIG_JOB_WINDOW, 60);',
  '    }',
  '}',
  '',
].join('\n');

const FIXTURE_JAVA_JOB_CONFIGS = [
  'package app.erp.t.service;',
  '',
  'public interface ErpTDemoConfigs {',
  '    String CONFIG_JOB_WINDOW = "erp-t.job-window";',
  '}',
  '',
].join('\n');

const FIXTURE_JAVA_TEST = [
  'package app.erp.t.service;',
  '',
  'public class TestErpTConfig {',
  '    public void overrides() {',
  '        AppConfig.var("erp-t.test-only", 1);',
  '    }',
  '}',
  '',
].join('\n');

const FIXTURE_APPLICATION_YAML = ['erp-t.deploy-key: demo', 'erp-common:', '  nestedKey: 1', ''].join('\n');

const FIXTURE_TEST_APPLICATION_YAML = ['erp-t.deploy-key: test-value', 'erp-t.test-only-override: true', ''].join('\n');

const FIXTURE_DICT_KIND = ['label: 演示类型', 'locale: zh-CN', 'valueType: string', 'description: demo', 'options:', '  - label: 甲', '    value: A', '    description: first', ''].join('\n');
const FIXTURE_DICT_NO_REF = ['label: 无引用字典', 'locale: zh-CN', ''].join('\n');
const FIXTURE_DICT_BAD = 'options: [ { oops\n';

const FIXTURE_ORM = `<?xml version="1.0" encoding="UTF-8" ?>
<orm ext:appName="t-app">
  <entities>
    <entity name="${VOUCHER_HEAD}" displayName="凭证模板" tableName="erp_fin_voucher_template">
      <columns>
        <column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1"/>
        <column name="code" displayName="模板编码" stdSqlType="VARCHAR" mandatory="true" code="CODE" propId="2"/>
        <column name="businessType" displayName="业务类型" stdSqlType="VARCHAR" ext:dict="erp-t/kind" code="BUSINESS_TYPE" propId="3"/>
      </columns>
      <relations>
        <to-many name="lines" refEntityName="${VOUCHER_LINE}" tagSet="pub"><join><on leftProp="id" rightProp="templateId"/></join></to-many>
      </relations>
    </entity>
    <entity name="${VOUCHER_LINE}" displayName="凭证模板行" tableName="erp_fin_voucher_template_line">
      <columns>
        <column name="id" stdSqlType="BIGINT" primary="true" mandatory="true" code="ID" propId="1"/>
        <column name="templateId" stdSqlType="BIGINT" mandatory="true" code="TEMPLATE_ID" propId="2"/>
        <column name="dcDirection" displayName="借贷方向" stdSqlType="VARCHAR" ext:dict="erp-fin/dc-direction" code="DC_DIRECTION" propId="3"/>
        <column name="amountExpression" displayName="金额表达式" stdSqlType="VARCHAR" code="AMOUNT_EXPRESSION" propId="4"/>
        <column name="subjectCode" displayName="科目编码" stdSqlType="VARCHAR" mandatory="true" code="SUBJECT_CODE" propId="5"/>
      </columns>
      <relations>
        <to-one name="template" refEntityName="${VOUCHER_HEAD}" tagSet="pub"><join><on leftProp="templateId" rightProp="id"/></join></to-one>
      </relations>
    </entity>
  </entities>
</orm>`;

export function makeFixtureRoot(root) {
  const w = (rel, body) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  };
  const base = 'module-t/erp-t-service/src/main/java/app/erp/t/service';
  w(`${base}/ErpTConstants.java`, FIXTURE_JAVA_CONSTANTS);
  w(`${base}/ErpTConfigs.java`, FIXTURE_JAVA_CONFIGS);
  w(`${base}/ErpTConfigUser.java`, FIXTURE_JAVA_USER);
  w(`${base}/ErpTDemoConfigs.java`, FIXTURE_JAVA_JOB_CONFIGS);
  w('module-t/erp-t-service/src/main/java/app/erp/t/service/job/ErpTDemoJob.java', FIXTURE_JAVA_JOB);
  w('module-t/erp-t-service/src/test/java/app/erp/t/service/TestErpTConfig.java', FIXTURE_JAVA_TEST);
  w('app-erp-all/src/main/resources/application.yaml', FIXTURE_APPLICATION_YAML);
  w('module-t/erp-t-service/src/test/resources/application.yaml', FIXTURE_TEST_APPLICATION_YAML);
  w('module-t/erp-t-meta/src/main/resources/_vfs/dict/erp-t/kind.dict.yaml', FIXTURE_DICT_KIND);
  w('module-t/erp-t-meta/src/main/resources/_vfs/dict/erp-t/no-ref.dict.yaml', FIXTURE_DICT_NO_REF);
  w('module-t/erp-t-meta/src/main/resources/_vfs/dict/erp-t/bad.dict.yaml', FIXTURE_DICT_BAD);
  w(VOUCHER_ORM, FIXTURE_ORM);
  w('module-t/erp-t-meta/src/main/resources/_vfs/erp/t/model/app-erp-t.orm.xml', FIXTURE_ORM);
  return root;
}

function assert(cond, label, passed) {
  if (!cond) throw new IngestError(`self-test failed: ${label}`, 'self-test');
  passed.push(label);
}

export function selfTest() {
  const passed = [];
  const root = fs.mkdtempSync(path.join(process.env.TEMP_DIR || process.env.TMPDIR || '/tmp', 'ingest-config-selftest-'));
  try {
    makeFixtureRoot(root);
    const r1 = ingestConfig({ inputRoot: root, generatedAt: 'T1' });
    const r2 = ingestConfig({ inputRoot: root, generatedAt: 'T2' });

    const byKey = new Map(r1.keys.map((k) => [k.key, k]));
    assert(byKey.has('erp-t.demo-enabled') && byKey.get('erp-t.demo-enabled').declarations.some((d) => d.kind === 'constant'), 'constant classification', passed);
    assert(byKey.has('erp-t.approval-enabled'), 'CFG_ holder declaration classified', passed);
    assert(byKey.has('erp-t.test-only') && byKey.get('erp-t.test-only').declarations.some((d) => d.sourceScope === 'test'), 'test-source literal read classified with sourceScope=test', passed);
    assert(byKey.has('erp-t.deploy-key') && byKey.get('erp-t.deploy-key').applicationDefaults.length === 1, 'application.yaml leaf key classified', passed);
    assert(JSON.stringify(byKey.get('erp-t.deploy-key').testOverrides) === JSON.stringify([{ file: 'module-t/erp-t-service/src/test/resources/application.yaml', path: 'erp-t.deploy-key', value: 'test-value' }]), 'test yaml leaf lands in testOverrides, never defaults', passed);
    assert(!byKey.has('erp-t.test-only-override') && r1.diagnostics.some((d) => d.code === 'test-yaml-override-without-key'), 'test-yaml leaf without a key is diagnosed, not faked as a key', passed);
    const jobConsumer = byKey.get('erp-t.job-window').consumers[0];
    assert(jobConsumer.role === 'Job' && jobConsumer.method === 'execute' && jobConsumer.roleBasis === 'heuristic', 'Job consumer carries method + heuristic role', passed);
    const accessorConsumer = byKey.get('erp-t.max-retry').consumers.find((c) => c.method === 'getRetryLimit');
    assert(accessorConsumer?.role === 'accessor', 'getter-named consumer classified accessor', passed);
    assert(byKey.get('erp-t.demo-enabled').defaultValue === '7', 'default via <X>_DEFAULT', passed);
    assert(byKey.get('erp-t.approval-enabled').defaultValue === 'false', 'default via DEFAULT_<X>', passed);
    assert(byKey.get('erp.audit.enabled')?.defaultValue === 'true' && byKey.get('erp.audit.enabled').declarations[0].commentStyle === 'javadoc', 'dot-form CONFIG_ constant classified with Javadoc + DEFAULT_', passed);
    assert(byKey.get('erp.t.read-only')?.declarations.some((d) => d.kind === 'config-read'), 'dot-form config-read literal classified', passed);
    assert(!byKey.has('erp.err.not-found') && r1.errorCodes.count === 1 && !r1.candidates.some((c) => c.value === 'erp.err.not-found'), 'erp.err.* lands in the error-code bucket, never keys or candidates', passed);
    assert(byKey.get('erp-t.max-retry').declarations[0].commentStyle === 'line', 'line-comment style captured', passed);
    assert(byKey.get('erp-t.demo-enabled').declarations[0].commentStyle === 'javadoc', 'Javadoc style captured', passed);
    assert(byKey.get('erp-t.ambiguous').defaultValue === undefined && r1.diagnostics.some((d) => d.code === 'ambiguous-default'), 'ambiguous default is diagnosed, never guessed', passed);
    assert(!byKey.has('erp-t.log-only') && r1.candidates.some((c) => c.value === 'erp-t.log-only'), 'shape-only log literal is a candidate, not a key', passed);
    assert(r1.diagnostics.some((d) => d.code === 'unresolved-constant-ref'), 'unresolved constant reference diagnosed', passed);
    assert(r1.diagnostics.some((d) => d.code === 'dict-bad-yaml'), 'bad dictionary YAML diagnosed without aborting', passed);
    assert(r1.diagnostics.some((d) => d.code === 'dict-missing-field'), 'dictionary missing field diagnosed', passed);
    assert(r1.diagnostics.some((d) => d.code === 'external-dict-ref'), 'external dangling ext:dict diagnosed', passed);
    assert(r1.diagnostics.some((d) => d.code === 'dict-without-orm-ref'), 'dictionary without ORM reference diagnosed', passed);
    assert(r1.diagnostics.some((d) => d.code === 'orm-source-excluded'), '_vfs ORM copies excluded and counted', passed);
    assert(r1.indexes.dictToOrmRefs['erp-t/kind']?.some((x) => x.entity === VOUCHER_HEAD && x.prop === 'businessType'), 'ext:dict -> dictionary back-link', passed);
    assert(r1.dictionaries.find((d) => d.name === 'erp-t/kind')?.ormRefs.length === 1, 'dictionary -> ORM mutual back-link', passed);
    assert(r1.templates.length === 2 && r1.templates.find((t) => t.role === 'head')?.fields.length === 3, 'template head fields with file:line', passed);
    const line = r1.templates.find((t) => t.role === 'line');
    assert(line?.balanceInputs?.join(',') === BALANCE_INPUTS.join(',') && line.fields.every((f) => typeof f.line === 'number'), 'template line fields + balanceInputs', passed);
    assert(
      r1.totals.keys === 10 && r1.totals.constants === 7 && r1.totals.configReads === 6 && r1.totals.yamlKeys === 1
      && r1.totals.candidates === 1 && r1.totals.dictionaries === 2 && r1.totals.templateEntities === 2,
      `per-source totals recorded (${JSON.stringify(r1.totals)})`,
      passed,
    );
    assert(r1.errors.length === 0 && r1.totals.keys === new Set([...r1.keys.map((k) => k.key)]).size, 'fixture is error-free and key count is the union', passed);

    const a = renderPackage(r1);
    const b = renderPackage({ ...r2, generatedAt: 'T1' });
    assert(Object.keys(a).every((f) => a[f] === b[f]), 'deterministic bytes (only manifest.generatedAt differs)', passed);

    const out = path.join(root, '_out');
    writePackage(out, a);
    const v0 = verifyPackage(out);
    assert(v0.ok, '--verify accepts the complete package', passed);

    // inject an in-package broken index back-link and refresh the manifest hash for indexes.json
    const idxPath = path.join(out, 'indexes.json');
    const brokenIdx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    brokenIdx.consumerToKeys['ghost/NotAConsumer.java'] = ['erp-t.demo-enabled'];
    const brokenText = jsonText(brokenIdx);
    fs.writeFileSync(idxPath, brokenText);
    const manPath = path.join(out, 'manifest.json');
    const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
    const entry = man.files.find((f) => f.path === 'indexes.json');
    entry.sha256 = sha256(brokenText);
    entry.bytes = Buffer.byteLength(brokenText);
    fs.writeFileSync(manPath, jsonText(man));
    const v1 = verifyPackage(out);
    assert(!v1.ok && v1.errors.some((e) => e.code === 'index-dangling-reference'), '--verify returns an error for an in-package broken link', passed);

    // a hash mismatch alone is also an error
    fs.writeFileSync(idxPath, jsonText({ keyToFile: {}, dictToOrmRefs: {}, entityToFields: {}, consumerToKeys: {} }));
    const v2 = verifyPackage(out);
    assert(!v2.ok && v2.errors.some((e) => e.code === 'file-hash-mismatch'), '--verify catches a manifest hash mismatch', passed);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return passed;
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

const USAGE = `ingest-config.mjs — nop-app-erp config surface ingest (model-package-v1, packageKind=config)

Usage:
  node tools/ingest-config.mjs [--input <erp-root>] [--output <dir>] [--verify]
  node tools/ingest-config.mjs --output <dir> --verify     # verify an existing package (read-only)
  node tools/ingest-config.mjs --self-test

Defaults: --input ${DEFAULT_INPUT} --output ${DEFAULT_OUTPUT}
Exit codes: 0 complete · 1 error-level violation (package still written) · 2 usage/IO
`;

export function main(argv = process.argv.slice(2)) {
  const args = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test' || a === '--verify' || a === '--help') { args.flags.add(a); continue; }
    if (a === '--input' || a === '--output') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) { process.stderr.write(`${USAGE}\nerror: ${a} needs a value\n`); return 2; }
      args.values[a] = v;
      i += 1;
      continue;
    }
    process.stderr.write(`${USAGE}\nerror: unexpected argument ${a}\n`);
    return 2;
  }
  if (args.flags.has('--help')) { process.stdout.write(USAGE); return 0; }
  if (args.flags.has('--self-test')) {
    try {
      const passed = selfTest();
      process.stdout.write(`[self-test] ${passed.length}/${passed.length} assertions pass, exit 0\n`);
      for (const p of passed) process.stdout.write(`[self-test] ok ${p}\n`);
      return 0;
    } catch (e) {
      process.stderr.write(`[ingest-config] SELF-TEST FAILED: ${e.message}\n`);
      return 1;
    }
  }
  const output = path.resolve(String(args.values['--output'] || DEFAULT_OUTPUT));
  const input = args.values['--input'] ? path.resolve(String(args.values['--input'])) : null;
  const verify = args.flags.has('--verify');
  let ingestErrors = 0;

  if (input || !verify) {
    try {
      const result = ingestConfig({ inputRoot: input ?? DEFAULT_INPUT });
      ingestErrors = result.errors.length;
      writePackage(output, renderPackage(result));
      process.stdout.write(`[ingest-config] status=${result.errors.length ? 'violations' : 'complete'} totals=${JSON.stringify(result.totals)}\n`);
      process.stdout.write(`[ingest-config] output: ${output}\n`);
      for (const d of result.diagnostics.filter((d) => d.severity !== 'info')) {
        process.stderr.write(`[${d.severity}] ${d.code}: ${d.message}${d.file ? ` (${d.file}${d.line ? `:${d.line}` : ''})` : ''}\n`);
      }
      if (!verify) return result.errors.length ? 1 : 0;
      if (result.errors.length) {
        // the package was written for diagnosis, but the run is not a success
        process.stderr.write(`[ingest-config] ${result.errors.length} error-level violation(s); package written with status=violations\n`);
      }
    } catch (e) {
      if (e instanceof UsageError) { process.stderr.write(`[ingest-config] ${e.message}\n`); return 2; }
      process.stderr.write(`[ingest-config] ERROR ${e.message}\n`);
      return 1;
    }
  }
  try {
    const v = verifyPackage(output);
    for (const e of v.errors) process.stderr.write(`[verify] error ${e.code}: ${e.message}\n`);
    process.stdout.write(`[verify] ${v.ok ? 'ok' : `FAILED (${v.errors.length} error(s))`}: ${output}\n`);
    return v.ok && ingestErrors === 0 ? 0 : 1;
  } catch (e) {
    if (e instanceof UsageError) { process.stderr.write(`[ingest-config] ${e.message}\n`); return 2; }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
