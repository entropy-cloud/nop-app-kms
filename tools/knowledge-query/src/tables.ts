// src/tables.ts — data/*.csv sheets as first-class index objects (improvement design §7;
// roadmap knowledge-query-improvement-loop WI-T1). Mirrors structures.ts: one CSV -> one
// synthetic doc `<org>/<system>/table/<doc-slug>/<csv-stem>` with class='table-row' chunks
// (<=50 rows each, `col: value` compacted, empty cells dropped). Not registered in docs;
// deletion maintenance is prefix-based (`<org>/<system>/table/`).

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ChunkInput } from './types.ts';

const ROWS_PER_CHUNK = 50;

export interface TableDoc {
  target: string;
  chunks: ChunkInput[];
}

// minimal RFC4180: quoted fields with escaped quotes; the office-to-md pipeline emits
// plain doubles-quoted CSV, so this covers the corpus without a CSV dependency
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const push = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    push();
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') push();
    else if (ch === '\n') endRow();
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length) endRow();
  return rows;
}

// dense row text: keep the row's non-empty cells as `colN: value`, skip all-empty rows.
// Wide office exports pad hundreds of empty columns — those never enter the index text.
function rowText(row: string[]): string {
  const cells: string[] = [];
  row.forEach((c, i) => {
    const v = c.trim();
    if (v) cells.push(`c${i}: ${v}`);
  });
  return cells.join(' | ');
}

function csvChunks(stem: string, rows: string[][]): ChunkInput[] {
  const headerHints = rows
    .slice(0, 8)
    .flatMap((r) => r.map((c) => c.trim()))
    .filter((c) => c && c.length >= 3 && c.length <= 40);
  const chunks: ChunkInput[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_CHUNK) {
    const part = rows
      .slice(i, i + ROWS_PER_CHUNK)
      .map(rowText)
      .filter(Boolean)
      .join('\n');
    if (!part) continue;
    chunks.push({
      chapterFile: `${stem}.csv`,
      kind: 'table-row',
      ord: chunks.length,
      title: stem,
      summary: `data table ${stem} rows ${i + 1}-${Math.min(i + ROWS_PER_CHUNK, rows.length)}`,
      keywords: [stem, ...headerHints.slice(0, 10)],
      pages: [],
      breadcrumb: [stem],
      text: part,
    });
  }
  return chunks;
}

function parseTablePath(corpus: string, file: string): { target: string; stem: string } | null {
  const rel = path.relative(corpus, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const segs = rel.split(path.sep);
  const dataIdx = segs.indexOf('data');
  // <org>/<system>/data/.. is the shallowest layout (doc-level orgs); anything above that
  // (e.g. a bare root CSV) has no org/system head to hang the synthetic target on
  if (dataIdx < 2) return null;
  const org = segs[0];
  const system = segs[1];
  const docSlug = segs[dataIdx - 1];
  const stem = segs[segs.length - 1].replace(/\.csv$/i, '');
  return { target: `${org}/${system}/table/${docSlug}/${stem}`, stem };
}

export function tableDoc(corpus: string, file: string): TableDoc | null {
  const parsed = parseTablePath(corpus, file);
  if (!parsed) return null;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const rows = parseCsvRows(text);
  const chunks = csvChunks(parsed.stem, rows);
  if (!chunks.length) return null;
  return { target: parsed.target, chunks };
}

export function* walkTables(corpus: string): Generator<string> {
  const stack = [corpus];
  while (stack.length) {
    const dir = stack.pop() as string;
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of dirents) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.name.toLowerCase().endsWith('.csv')) yield full;
    }
  }
}
