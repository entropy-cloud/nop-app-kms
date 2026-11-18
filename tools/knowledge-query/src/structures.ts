// src/structures.ts — structure entries as first-class index objects (roadmap WI-DM2;
// discussion §3D, mapping appendix C.2, invariants appendix C.4).
//
// One structure YAML -> one synthetic doc `<org>/<system>/structure/<type>/<fileId>` whose
// chunks carry class='structure'. The synthetic doc is NOT registered in the docs table
// (freshness()/listDocs never see it -> no missing-doc noise) and /docs/{target} keeps
// answering 404 for it (no state.yaml). Deletion maintenance is prefix-based:
// store.dropDocsByPrefix(`<org>/<system>/structure/`).
//
// Per-type chunking (C.2): code-table and error-code entries slice at 50 rows per chunk;
// everything else is a single chunk. Every chunk gets keywords (name/name-cn/aliases) so
// the rerank keywordCoverage feature works, and code-table slices carry the source-page
// as pages (the only type with a page anchor — declared honestly in C.2).

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { readYamlFile } from './config.ts';
import type { ChunkInput } from './types.ts';

export interface StructureDoc {
  target: string; // <org>/<system>/structure/<type>/<fileId>
  chunks: ChunkInput[];
}

const SLICE_ROWS = 50; // design appendix D #7: 50 rows per code/error slice

function slice<T>(rows: T[], size = SLICE_ROWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

function parseStructurePath(
  root: string,
  file: string,
): { type: string; org: string; system: string; fileId: string; analyzedDoc?: string } | null {
  // analyzed second root (WI-EX0 layout; EC5 expansion root closure): analyzed/<org>/<system>[/<sub>]/<doc>/structures/<type>/<file>.yaml
  const relA = path.relative(path.join(root, 'analyzed'), file);
  if (!relA.startsWith('..') && !path.isAbsolute(relA)) {
    const segs = relA.split(path.sep);
    if (segs.length >= 6 && segs[segs.length - 3] === 'structures') {
      return {
        type: segs[segs.length - 2],
        org: segs[0],
        system: segs[1],
        fileId: segs[segs.length - 1].replace(/\.yaml$/, ''),
        analyzedDoc: segs.slice(0, segs.length - 3).join('/'),
      };
    }
    return null;
  }
  const rel = path.relative(path.join(root, 'extracted', 'structures'), file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const segs = rel.split(path.sep);
  if (segs.length < 4) return null;
  const [type, org, system] = segs;
  const fileId = segs[segs.length - 1].replace(/\.yaml$/, '');
  return { type, org, system, fileId };
}

// doc-level applicability (WI-EX7): chunks of a doc carry region/effective for filter pushdown
async function loadApplicability(
  root: string,
  file: string,
): Promise<{ region: string | null; effective: string | null }> {
  try {
    const docDir = path.dirname(path.dirname(path.dirname(file))); // structures/<type>/<file> -> doc dir
    const ap = (await readYamlFile(path.join(docDir, 'applicability.yaml'))) as Record<
      string,
      any
    > | null;
    const regions: string[] = ap?.applicability?.regions || [];
    return {
      region: regions.length ? regions.join('|') : null,
      effective: ap?.applicability?.effective ? String(ap.applicability.effective) : null,
    };
  } catch {
    return { region: null, effective: null };
  }
}

function fieldText(obj: Record<string, any>): { summary: string; keywords: string[] } {
  const bits: string[] = [];
  if (obj.de) bits.push(`DE ${obj.de}`);
  if (obj['subfield-id']) bits.push(`subfield ${obj['subfield-id']}`);
  if (obj.type) bits.push(`type ${obj.type}`);
  const len = obj.length;
  if (len?.kind === 'fixed' && len.value != null)
    bits.push(`fixed ${len.value} ${len.unit || 'char'}`);
  else if (len?.kind === 'variable') bits.push(`var ${len.max ?? ''} ${len.unit || 'char'}`);
  if (obj.format) bits.push(String(obj.format));
  if (obj.purpose) bits.push(String(obj.purpose));
  const keywords = [obj.name, obj['name-cn'], ...(obj['used-by'] || []).map((u: any) => u?.message)]
    .filter(Boolean)
    .map(String);
  return { summary: bits.join('; '), keywords };
}

function codeTableChunks(obj: Record<string, any>): ChunkInput[] {
  const entries = (obj.entries || []) as any[];
  const kw = [obj.name, obj['name-cn'], obj['field-ref']].filter(Boolean).map(String);
  return slice(entries).map((rows, ord) => {
    const body = rows
      .map((e) => `${e.code}: ${e.meaning ?? ''}${e['meaning-cn'] ? ` (${e['meaning-cn']})` : ''}`)
      .join('\n');
    const pages = [
      ...new Set(
        rows
          .map((e) => e['source-page'])
          .filter(Boolean)
          .map(String),
      ),
    ];
    return {
      chapterFile: `${path.basename(String(obj['source-md'] || 'structure'))}#slice-${ord}`,
      kind: 'structure',
      ord,
      title: `${obj.name || obj.id}${obj['name-cn'] ? ` ${obj['name-cn']}` : ''} (part ${ord + 1})`,
      summary: `Code table ${obj.id}: ${rows.length} entries`,
      keywords: kw,
      pages: pages.map((p) => Number(p.replace(/\D/g, '')) || 0).filter((n) => n > 0),
      breadcrumb: [obj.name || obj.id],
      text: body,
    };
  });
}

export async function structureDoc(root: string, file: string): Promise<StructureDoc | null> {
  const parsed = parseStructurePath(root, file);
  if (!parsed) return null;
  let obj: Record<string, any>;
  try {
    obj = (await readYamlFile(file)) as Record<string, any>;
  } catch {
    return null;
  }
  if (Array.isArray(obj)) return null; // top-level must be a mapping
  const { type, org, system, fileId, analyzedDoc } = parsed;
  const target = `${org}/${system}/structure/${type}/${fileId}`;
  const applicability = analyzedDoc
    ? await loadApplicability(root, file)
    : { region: null as string | null, effective: null as string | null };
  const stamp = (c: ChunkInput[]): ChunkInput[] =>
    applicability.region || applicability.effective
      ? c.map((x) => ({ ...x, region: applicability.region, effective: applicability.effective }))
      : c;
  const nameCn = obj['name-cn'] || '';
  const title = `${obj.name || obj.id || fileId}${nameCn ? ` ${nameCn}` : ''}`;
  const baseKeywords = [obj.name, nameCn, obj.id].filter(Boolean).map(String);
  const sourceBase = path.basename(obj['source-md'] || 'structure');

  let chunks: ChunkInput[] = [];
  switch (type) {
    case 'field': {
      const { summary, keywords } = fieldText(obj);
      chunks = [
        {
          chapterFile: `${sourceBase}#${obj.id || fileId}`,
          kind: 'structure',
          ord: 0,
          title,
          summary: summary || title,
          keywords: [...new Set([...baseKeywords, ...keywords])],
          pages: [],
          breadcrumb: [obj['system-id'] || system, obj.name || obj.id],
          text: [title, summary, obj.purpose, obj.format].filter(Boolean).join('\n'),
        },
      ];
      break;
    }
    case 'code-table':
      chunks = codeTableChunks(obj);
      break;
    case 'error-code': {
      const entries = (obj.codes || obj.entries || []) as any[];
      chunks = slice(entries).map((rows, ord) => ({
        chapterFile: `${sourceBase}#slice-${ord}`,
        kind: 'structure',
        ord,
        title: `${title} (part ${ord + 1})`,
        summary: `Error codes ${obj.id}: ${rows.length} entries`,
        keywords: baseKeywords,
        pages: [],
        breadcrumb: [obj.name || obj.id],
        text: rows.map((e) => `${e.code ?? e.id}: ${e.meaning ?? e.text ?? ''}`).join('\n'),
      }));
      break;
    }
    case 'message': {
      const fields = (obj.fields || []) as any[];
      const summary = [
        obj.purpose,
        fields.length
          ? `${fields.length} fields: ${fields
              .slice(0, 20)
              .map((f) => `DE${f.de ?? f.id}`)
              .join(', ')}`
          : '',
      ]
        .filter(Boolean)
        .join('; ');
      chunks = [
        {
          chapterFile: `${sourceBase}#${obj.id || fileId}`,
          kind: 'structure',
          ord: 0,
          title,
          summary: summary || title,
          keywords: [
            ...new Set([...baseKeywords, obj.mti, obj.direction].filter(Boolean).map(String)),
          ],
          pages: [],
          breadcrumb: [obj['system-id'] || system, obj.name || obj.id],
          text: [title, `Type ${obj.mti ?? ''}`, obj.purpose, obj.trigger, summary]
            .filter(Boolean)
            .join('\n'),
        },
      ];
      break;
    }
    case 'transaction-flow': {
      const steps = (obj.steps || []) as any[];
      const body = steps
        .map((st) => `${st.seq}. ${st.from ?? ''} -> ${st.to ?? ''}: ${st.name ?? ''}`)
        .join('\n');
      chunks = [
        {
          chapterFile: `${sourceBase}#${obj.id || fileId}`,
          kind: 'structure',
          ord: 0,
          title,
          summary: `${obj.trigger ?? ''} ${steps.length} steps`.trim(),
          keywords: [...new Set([...baseKeywords, ...(obj.participants || []).map(String)])],
          pages: [],
          breadcrumb: [obj['system-id'] || system, obj.name || obj.id],
          text: [title, obj.trigger, body].filter(Boolean).join('\n'),
        },
      ];
      break;
    }
    case 'fee-rule':
    case 'clearing-rule': {
      chunks = [
        {
          chapterFile: `${sourceBase}#${obj.id || fileId}`,
          kind: 'structure',
          ord: 0,
          title,
          summary: String(obj.purpose || obj.condition || title),
          keywords: baseKeywords,
          pages: [],
          breadcrumb: [obj['system-id'] || system, obj.name || obj.id],
          text: [title, obj.purpose, obj.condition, JSON.stringify(obj.rate ?? obj.rules ?? '')]
            .filter(Boolean)
            .join('\n'),
        },
      ];
      break;
    }
    case 'overview': {
      const keyFields = (obj['key-fields'] || obj.keyFields || []) as any[];
      const kf = keyFields.map((f) => (typeof f === 'string' ? f : (f.name ?? f.id ?? '')));
      chunks = [
        {
          chapterFile: `${sourceBase}#${obj.id || fileId}`,
          kind: 'structure',
          ord: 0,
          title,
          summary: [
            obj.purpose ?? obj.summary ?? '',
            kf.length ? `key fields: ${kf.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('; '),
          keywords: [...new Set([...baseKeywords, ...kf])],
          pages: [],
          breadcrumb: [obj['system-id'] || system, obj.name || obj.id],
          text: [title, obj.purpose ?? obj.summary, kf.length ? `Key fields: ${kf.join(', ')}` : '']
            .filter(Boolean)
            .join('\n'),
        },
      ];
      break;
    }
    case 'rule': {
      const a = (obj.assertion || {}) as Record<string, any>;
      const body = [
        `Rule ${obj['platform-rule-id'] ? `(${obj['platform-rule-id']}) ` : ''}${obj.name || obj.id}`,
        a.condition ? `When: ${a.condition}` : '',
        a.human ? `Constraint: ${a.human}` : '',
        a.action ? `Then: ${a.action}` : '',
        `Applies to: ${obj.target?.kind || ''} ${obj.target?.ref || ''}`,
        obj['performed-by'] ? `Performed by: ${obj['performed-by']}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      chunks = [
        {
          chapterFile: `${path.basename(String(obj['source-md'] || 'rule'))}#${obj.id || fileId}`,
          kind: 'structure',
          ord: 0,
          title,
          summary: `${obj.category} rule on ${obj.target?.ref || ''}`,
          keywords: [
            ...new Set(
              [...baseKeywords, String(obj.category), obj.target?.ref || ''].filter(Boolean),
            ),
          ],
          pages: obj['page-anchor']
            ? [Number(String(obj['page-anchor']).replace(/\D/g, '')) || 0].filter((n) => n > 0)
            : [],
          breadcrumb: [obj['system-id'] || system, obj.name || obj.id],
          text: body,
        },
      ];
      break;
    }
    case 'example': {
      const inputs = (obj.inputs || []) as any[];
      const expected = (obj.expected || []) as any[];
      const body = [
        `Worked example: ${obj.scenario || obj.name || obj.id}`,
        ...inputs.map((i) => `Input ${i.label}: ${i.value}`),
        ...expected.map((e) => `Expected ${e.label}: ${e.value}`),
        ...((obj.steps || []) as string[]).map((st) => st),
      ].join('\n');
      chunks = [
        {
          chapterFile: `${path.basename(String(obj['source-md'] || 'example'))}#${obj.id || fileId}`,
          kind: 'structure',
          ord: 0,
          title,
          summary: `Worked example (${obj.format || 'annotated'}): ${inputs.length} inputs, ${expected.length} expected outputs`,
          keywords: baseKeywords,
          pages: obj['page-anchor']
            ? [Number(String(obj['page-anchor']).replace(/\D/g, '')) || 0].filter((n) => n > 0)
            : [],
          breadcrumb: [obj['system-id'] || system, obj.name || obj.id],
          text: body,
        },
      ];
      break;
    }
    default:
      return null; // unknown type: not indexed (validate.mjs governs the type set)
  }
  if (!chunks.length) return null;
  return { target, chunks: stamp(chunks) };
}

// Independent walker over extracted/structures/** + analyzed/**/structures/**
// (structure indexing is orthogonal to the analyzed/ S5 walker — discussion §3D;
// analyzed second root added per structured-content-extraction EC5, tables.ts WI-T1 precedent).
// `systems` filters on `<org>/<system>`.
export function* walkStructures(root: string, systems: string[] | null): Generator<string> {
  const roots = [path.join(root, 'extracted', 'structures'), path.join(root, 'analyzed')];
  function* rec(dir: string): Generator<string> {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) yield* rec(p);
      else if (e.name.endsWith('.yaml')) yield p;
    }
  }
  for (const base of roots) {
    for (const file of rec(base)) {
      if (systems?.length) {
        const parsed = parseStructurePath(root, file);
        if (!parsed) continue;
        if (!systems.includes(`${parsed.org}/${parsed.system}`)) continue;
      }
      yield file;
    }
  }
}

export function parseSystemSpec(spec: string): string[] {
  return (spec || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}
