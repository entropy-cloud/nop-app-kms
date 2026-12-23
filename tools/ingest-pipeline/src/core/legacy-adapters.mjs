// src/core/legacy-adapters.mjs - the JS library adapters behind legacy conversion.
//
// Extracted so legacy-convert.mjs (the parent) and legacy-worker.mjs (the worker
// entry) can both use the adapter registry without ever importing each other:
// the parent imports adapterInfo for provenance, the worker imports adapterFor
// to run one parse. Rendering helpers stay here with the adapters they serve.
//
// SYNTHETIC_ADAPTERS are deterministic non-library parsers used by the security
// suite to exercise the worker's timeout and memory limits; convertLegacy never
// dispatches them (its format validation only accepts LEGACY_FORMATS).

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { parseOffice } from 'officeparser';
import PPT from 'ppt-to-text';
import WordExtractor from 'word-extractor';
import * as XLSX from 'xlsx';

const require = createRequire(import.meta.url);

/** Installed version of one dependency (package.json may be hidden by `exports`). */
function libraryVersion(name) {
  try {
    const pkg = require(`${name}/package.json`);
    if (pkg?.version) return pkg.version;
  } catch {
    // Fall through: walk up from the resolved entry point.
  }
  let dir = path.dirname(require.resolve(name));
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === name && pkg.version) return pkg.version;
    } catch {
      // Keep walking to the package root.
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`cannot resolve the installed version of ${name}`);
}

const oneLine = (text) => String(text ?? '').replace(/\s*\n\s*/g, ' ').trim();
const escapeCell = (text) => oneLine(text).replace(/\|/g, '\\|');

/** Render rows of cell text as one markdown table (the first row is the header). */
function markdownTable(rows) {
  const cells = rows
    .map((row) => row.map((cell) => escapeCell(cell)))
    .filter((row) => row.some((cell) => cell !== ''));
  if (cells.length === 0) return [];
  const width = Math.max(...cells.map((row) => row.length));
  const normalized = cells.map((row) => [...row, ...Array(width - row.length).fill('')]);
  const lines = [];
  normalized.forEach((row, index) => {
    lines.push(`| ${row.join(' | ')} |`);
    if (index === 0) lines.push(`| ${row.map(() => '---').join(' | ')} |`);
  });
  return lines;
}

const astRow = (row) => (row.children ?? []).filter((child) => child.type === 'cell').map((cell) => cell.text);

/**
 * Render officeparser content nodes as markdown.
 *
 * Covers the contract's text/headings/lists/tables; images, charts and drawings
 * are dropped because no library asset is merged (ODF Pictures come from the
 * container, not the parser). `headingOffset` demotes headings inside a slide.
 */
function renderNodes(nodes, { headingOffset = 0 } = {}) {
  const out = [];
  const push = (lines) => {
    for (const line of lines) out.push(line);
  };
  for (const node of nodes ?? []) {
    switch (node.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.metadata?.level ?? 1) + headingOffset));
        const text = oneLine(node.text);
        if (text) push([`${'#'.repeat(level)} ${text}`, '']);
        break;
      }
      case 'paragraph': {
        const text = String(node.text ?? '').trim();
        if (text) push([text, '']);
        break;
      }
      case 'list': {
        const text = String(node.text ?? '').trim();
        if (text) {
          const indent = '  '.repeat(Math.max(0, Number(node.metadata?.indentation ?? 0)));
          const marker = node.metadata?.listType === 'ordered' ? '1.' : '-';
          push([`${indent}${marker} ${text}`]);
        }
        break;
      }
      case 'table': {
        const lines = markdownTable((node.children ?? []).filter((child) => child.type === 'row').map(astRow));
        if (lines.length) push([...lines, '']);
        break;
      }
      case 'break':
        push(['']);
        break;
      case 'image':
      case 'chart':
      case 'drawing':
        break;
      default: {
        if (Array.isArray(node.children) && node.children.length > 0) {
          push(renderNodes(node.children, { headingOffset }));
          break;
        }
        const text = String(node.text ?? '').trim();
        if (text) push([text, '']);
      }
    }
  }
  return out;
}

/** Render one ODF/RTF AST as markdown, keeping the sheet/slide grouping. */
function renderOfficeAst(ast, format) {
  const lines = [];
  if (format === 'ods') {
    const sheets = (ast.content ?? []).filter((node) => node.type === 'sheet').map((sheet) => {
      const body = markdownTable((sheet.children ?? []).filter((child) => child.type === 'row').map(astRow));
      for (const line of renderNodes((sheet.children ?? []).filter((child) => child.type !== 'row'))) body.push(line);
      return { name: oneLine(sheet.metadata?.sheetName) || 'Sheet', body };
    });
    if (!sheets.some((sheet) => sheet.body.some((line) => line.trim() !== ''))) return '';
    for (const sheet of sheets) {
      lines.push(`# ${sheet.name}`, '');
      if (sheet.body.length > 0) lines.push(...sheet.body, '');
    }
  } else if (format === 'odp') {
    const slides = (ast.content ?? []).filter((node) => node.type === 'slide').map((slide, index) => {
      const body = renderNodes(slide.children ?? [], { headingOffset: 2 });
      while (body.length > 0 && body[body.length - 1] === '') body.pop();
      return { number: slide.metadata?.slideNumber ?? index + 1, body };
    });
    if (slides.length > 0) {
      if (!slides.some((slide) => slide.body.some((line) => line.trim() !== ''))) return '';
      for (const slide of slides) {
        lines.push(`## Slide ${slide.number}`, '');
        if (slide.body.length > 0) lines.push(...slide.body, '');
      }
    } else {
      lines.push(...renderNodes(ast.content ?? []));
    }
  } else {
    lines.push(...renderNodes(ast.content ?? []));
  }
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text === '' ? '' : `${text}\n`;
}

const documentAdapter = (format) => ({
  name: 'officeparser',
  version: libraryVersion('officeparser'),
  parse: async ({ bytes }) => ({ text: renderOfficeAst(await parseOffice(bytes), format) }),
});

const ADAPTERS = new Map();

ADAPTERS.set('doc', {
  name: 'word-extractor',
  version: libraryVersion('word-extractor'),
  // word-extractor exposes body text only: no paragraph styles, so no headings.
  parse: async ({ bytes }) => ({ text: (await new WordExtractor().extract(bytes)).getBody() }),
});

ADAPTERS.set('xls', {
  name: 'xlsx',
  version: libraryVersion('xlsx'),
  parse: async ({ bytes }) => {
    // SheetJS happily reads arbitrary text as a one-cell worksheet; a legacy
    // .xls is an OLE2 compound file, so anything else is refused as malformed.
    const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (!OLE2_MAGIC.every((byte, index) => bytes[index] === byte)) throw new Error('not an OLE2 compound file');
    const workbook = XLSX.read(bytes, { type: 'buffer' });
    const sections = workbook.SheetNames.map((name) => {
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: false, defval: '' });
      return { name, rows: rows.filter((row) => row.some((cell) => String(cell).trim() !== '')) };
    });
    const lines = [];
    for (const section of sections) {
      lines.push(`# ${section.name}`, '');
      const table = markdownTable(section.rows.map((row) => row.map(String)));
      if (table.length > 0) lines.push(...table, '');
    }
    return { text: `${lines.join('\n').trim()}\n` };
  },
});

ADAPTERS.set('ppt', {
  name: 'ppt-to-text',
  version: libraryVersion('ppt-to-text'),
  parse: async ({ bytes }) => {
    const presentation = PPT.readBuffer(bytes);
    const slides = PPT.utils.to_text(presentation);
    if (!slides.some((slide) => String(slide).trim() !== '')) return { text: '' };
    const lines = [];
    slides.forEach((slide, index) => {
      lines.push(`## Slide ${index + 1}`, '');
      const text = String(slide).trim();
      if (text) lines.push(text, '');
    });
    return { text: `${lines.join('\n').trim()}\n` };
  },
});

for (const format of ['odt', 'ods', 'odp', 'rtf']) ADAPTERS.set(format, documentAdapter(format));

/** Deterministic non-library parsers for the worker security tests. */
export const SYNTHETIC_ADAPTERS = Object.freeze({
  'test-busy-loop': Object.freeze({
    name: 'synthetic-busy-loop',
    version: '0.0.0',
    // Synchronous and never yielding: only terminating the worker can stop it.
    parse: async () => { for (;;) { /* spin */ } },
  }),
  'test-heap-allocator': Object.freeze({
    name: 'synthetic-heap-allocator',
    version: '0.0.0',
    // V8 heap only (strings held in an array), so the worker's
    // maxOldGenerationSizeMb is the limit that stops it.
    parse: async () => {
      const held = [];
      for (;;) held.push('x'.repeat(1 << 20));
    },
  }),
});

/** One adapter by format, or null. */
export function adapterFor(format) {
  return ADAPTERS.get(format) ?? SYNTHETIC_ADAPTERS[format] ?? null;
}

/** The library behind one format, or null when the format has no adapter. */
export function adapterInfo(format) {
  const adapter = adapterFor(format);
  return adapter ? { name: adapter.name, version: adapter.version } : null;
}
