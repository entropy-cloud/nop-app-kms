#!/usr/bin/env node
/**
 * Minimal, dependency-free OOXML source inventory.
 *
 * Reads an OOXML package (docx/xlsx/pptx) from memory with the shared bounded
 * ZIP reader in src/core/zip-reader.mjs and reports the structural counts the
 * format support matrix compares a conversion against. Nothing is extracted to
 * disk and no npm package is involved.
 */
import { openZip, ZipError } from '../../../src/core/zip-reader.mjs';

// ---------------------------------------------------------------------------
// OOXML inventory
// ---------------------------------------------------------------------------

/**
 * Strip XML namespace prefixes and comments so one local-name regex works for
 * every producer (`w:p`, `x:c`, `a:tbl`, ...).
 */
function normalizeXml(xml) {
  return xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<(\/?)([A-Za-z_][\w.-]*):/g, '<$1')
    .replace(/(\s)([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)=/g, '$1$3=');
}

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9A-Fa-f]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : entity.startsWith('#') ? Number.parseInt(entity.slice(1), 10) : NaN;
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
    }
  });
}

function count(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

function emptyInventory() {
  return {
    mediaCount: 0,
    mediaNames: [],
    slides: 0,
    sheets: 0,
    sheetNames: [],
    nonEmptySheets: 0,
    headingStyles: 0,
    tables: 0,
    paragraphs: 0,
    mergedCells: 0,
  };
}

function mediaNames(zip, prefix) {
  return [...zip.entries.keys()].filter((name) => name.startsWith(prefix)).sort();
}

function readOptional(zip, name) {
  return zip.entries.has(name) ? zip.read(name).toString('utf8') : null;
}

function readRequired(zip, name) {
  if (!zip.entries.has(name)) throw new ZipError('zip-invalid', `missing required part: ${name}`, 'missing-part');
  return zip.read(name).toString('utf8');
}

/**
 * word/styles.xml -> Map<styleId, heading level>.
 * A style is a heading when its paragraph properties carry outlineLvl 0-8 or
 * its name/ID is Heading[1-6]/heading N.
 */
export function parseHeadingStyles(stylesXml) {
  const levels = new Map();
  if (!stylesXml) return levels;
  for (const chunk of normalizeXml(stylesXml).split(/<style\b/).slice(1)) {
    const end = chunk.indexOf('</style>');
    const body = end >= 0 ? chunk.slice(0, end) : chunk;
    const styleId = /\bstyleId="([^"]*)"/.exec(chunk)?.[1];
    if (!styleId) continue;
    let level = null;
    const outline = /\boutlineLvl\b[^>]*\bval="(\d+)"/.exec(body);
    if (outline && Number(outline[1]) <= 8) level = Number(outline[1]) + 1;
    if (level === null) {
      const name = /\bname\b[^>]*\bval="([^"]*)"/.exec(body)?.[1] ?? '';
      const named = /^heading\s+([1-6])$/i.exec(name.trim());
      const idMatch = /^Heading([1-6])$/.exec(styleId);
      if (named) level = Number(named[1]);
      else if (idMatch) level = Number(idMatch[1]);
    }
    if (level !== null) levels.set(styleId, level);
  }
  return levels;
}

function inventoryDocx(zip) {
  const documentXml = normalizeXml(readRequired(zip, 'word/document.xml'));
  const styleLevels = parseHeadingStyles(readOptional(zip, 'word/styles.xml'));
  const chunks = documentXml.split(/<p\b/).slice(1);
  let headingStyles = 0;
  for (const chunk of chunks) {
    const end = chunk.indexOf('</p>');
    const body = end >= 0 ? chunk.slice(0, end) : chunk;
    const direct = /\boutlineLvl\b[^>]*\bval="(\d+)"/.exec(body)?.[1];
    if (direct !== undefined) {
      if (Number(direct) <= 8) headingStyles += 1;
      continue;
    }
    const style = /\bpStyle\b[^>]*\bval="([^"]*)"/.exec(body)?.[1];
    if (style && styleLevels.has(style)) headingStyles += 1;
  }
  const names = mediaNames(zip, 'word/media/');
  return {
    ...emptyInventory(),
    mediaCount: names.length,
    mediaNames: names,
    headingStyles,
    tables: count(documentXml, /<tbl\b/g),
    paragraphs: chunks.length,
  };
}

function inventoryPptx(zip) {
  const slideNames = [...zip.entries.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  let tables = 0;
  for (const name of slideNames) {
    tables += count(normalizeXml(zip.read(name).toString('utf8')), /<tbl\b/g);
  }
  const names = mediaNames(zip, 'ppt/media/');
  return {
    ...emptyInventory(),
    mediaCount: names.length,
    mediaNames: names,
    slides: slideNames.length,
    tables,
  };
}

function parseSharedStrings(zip) {
  const xml = readOptional(zip, 'xl/sharedStrings.xml');
  if (!xml) return [];
  const strings = [];
  for (const match of normalizeXml(xml).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const text = [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join('');
    strings.push(decodeEntities(text));
  }
  return strings;
}

function sheetHasValue(xml, sharedStrings) {
  for (const match of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = match[1];
    const body = match[2] ?? '';
    const type = /\bt="([^"]*)"/.exec(attrs)?.[1];
    if (type === 'inlineStr') {
      const text = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join('');
      if (decodeEntities(text).trim() !== '') return true;
      continue;
    }
    const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
    if (raw === undefined) continue;
    const value = type === 's' ? (sharedStrings[Number(raw)] ?? '') : decodeEntities(raw);
    if (value.trim() !== '') return true;
  }
  return false;
}

function inventoryXlsx(zip) {
  const workbook = normalizeXml(readRequired(zip, 'xl/workbook.xml'));
  const sheetNames = [...workbook.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((match) => decodeEntities(match[1]));
  const sharedStrings = parseSharedStrings(zip);
  const worksheetNames = [...zip.entries.keys()].filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).sort();
  let mergedCells = 0;
  let nonEmptySheets = 0;
  for (const name of worksheetNames) {
    const xml = normalizeXml(zip.read(name).toString('utf8'));
    mergedCells += count(xml, /<mergeCell\b/g);
    if (sheetHasValue(xml, sharedStrings)) nonEmptySheets += 1;
  }
  const names = mediaNames(zip, 'xl/media/');
  return {
    ...emptyInventory(),
    mediaCount: names.length,
    mediaNames: names,
    sheets: sheetNames.length,
    sheetNames,
    nonEmptySheets,
    mergedCells,
  };
}

/**
 * Inventory one OOXML package.
 * `sheetNames` is included beside `sheets` because the matrix's sheet-heading
 * marker compares converted headings against the real workbook sheet names.
 */
export function inventoryOoxml(input, format) {
  const zip = openZip(input);
  if (format === 'docx') return inventoryDocx(zip);
  if (format === 'xlsx') return inventoryXlsx(zip);
  if (format === 'pptx') return inventoryPptx(zip);
  throw new ZipError('zip-invalid', `not an OOXML format: ${format}`, 'format');
}
