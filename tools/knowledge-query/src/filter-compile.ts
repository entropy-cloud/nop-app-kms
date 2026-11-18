// src/filter-compile.ts — haystack three-key / AND-OR filter tree to SQL on the chunks
// table (extracted from search.ts for the oversized-file gate). Single field reference
// everywhere so the FTS join and the vector candidate query share one pre-filter
// implementation; values are collected into `params` in output order.

export class FilterError extends Error {}

const FIELDS = new Set([
  'org',
  'system',
  'doc',
  'chapter',
  'class',
  'kind',
  'keywords',
  'pages',
  'region',
  'effective',
]);
const OPERATORS = new Set(['=', '!=', 'in', 'not_in']);

function escapeLike(value: any): string {
  return String(value).replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function compileFilter(filter: any, params: any[], alias = ''): string {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  if (!filter || typeof filter !== 'object') throw new FilterError('filter must be an object');
  if (typeof filter.operator !== 'string') throw new FilterError('filter.operator is required');
  const op = filter.operator.toUpperCase();

  if (op === 'AND' || op === 'OR') {
    const conds = filter.conditions;
    if (!Array.isArray(conds) || conds.length === 0)
      throw new FilterError(`${op}.conditions must be a non-empty array`);
    const parts = conds.map((c: any) => `(${compileFilter(c, params, alias)})`);
    return parts.join(` ${op} `);
  }
  for (const key of ['field', 'value']) {
    if (!(key in filter)) throw new FilterError(`filter.${key} is required for leaf conditions`);
  }
  if (!FIELDS.has(filter.field))
    throw new FilterError(`filter.field '${filter.field}' is not in the whitelist`);
  const leafOp = String(filter.operator);
  if (!OPERATORS.has(leafOp)) throw new FilterError(`filter.operator '${leafOp}' is not supported`);

  const { field, value } = filter;
  switch (field) {
    case 'region': {
      // applicability regions (WI-EX7): doc-level, stored pipe-joined on the chunk row;
      // LIKE match so region='International' hits 'International|U.S. National'
      const values = leafOp === 'in' || leafOp === 'not_in' ? value : [value];
      if (!Array.isArray(values) || !values.length)
        throw new FilterError('region needs a non-empty value array');
      const parts = values.map((v: any) => {
        if (typeof v !== 'string' || !v)
          throw new FilterError('region value must be a non-empty string');
        params.push(`%${escapeLike(v)}%`);
        return `${col('region')} LIKE ? ESCAPE '\\'`;
      });
      const joined = parts.join(' OR ');
      return leafOp === 'not_in' ? `NOT (${joined})` : `(${joined})`;
    }
    case 'effective': {
      // applicability effective date (WI-EX7): ISO string compare; docs with unknown
      // effective are excluded by an effective filter (unknown = not provably in force)
      const values = leafOp === 'in' || leafOp === 'not_in' ? value : [value];
      if (!Array.isArray(values) || !values.length)
        throw new FilterError('effective needs a non-empty value array');
      const parts = values.map((v: any) => {
        if (typeof v !== 'string' || !v)
          throw new FilterError('effective value must be a non-empty string');
        params.push(v);
        return `${col('effective')} = ?`;
      });
      const joined = parts.join(' OR ');
      return leafOp === 'not_in' ? `NOT (${joined})` : `(${joined})`;
    }
    case 'org':
    case 'system':
    case 'doc':
    case 'chapter': {
      // org = first target segment, system = second, doc = exact target, chapter =
      // exact chapter file name (chunks.chapter_file)
      const values = leafOp === 'in' || leafOp === 'not_in' ? value : [value];
      if (!Array.isArray(values) || !values.length)
        throw new FilterError(`${field} ${leafOp} needs a non-empty value array`);
      const parts = values.map((v) => {
        if (typeof v !== 'string' || !v)
          throw new FilterError(`${field} value must be a non-empty string`);
        if (field === 'doc' || field === 'chapter') {
          params.push(v);
          return `${col(field === 'doc' ? 'doc' : 'chapter_file')} = ?`;
        }
        if (field === 'org') {
          params.push(`${escapeLike(v)}/%`);
          return `${col('doc')} LIKE ? ESCAPE '\\'`;
        }
        params.push(`%/${escapeLike(v)}/%`);
        return `${col('doc')} LIKE ? ESCAPE '\\'`;
      });
      const joined = parts.join(' OR ');
      return leafOp === '!=' || leafOp === 'not_in' ? `NOT (${joined})` : joined;
    }
    case 'class':
    case 'kind': {
      const values = leafOp === 'in' || leafOp === 'not_in' ? value : [value];
      if (!Array.isArray(values) || !values.length)
        throw new FilterError(`${field} ${leafOp} needs a non-empty value array`);
      const parts = values.map((v) => {
        params.push(String(v));
        return `${col(field)} = ?`;
      });
      const joined = parts.join(' OR ');
      return leafOp === '!=' || leafOp === 'not_in' ? `NOT (${joined})` : joined;
    }
    case 'keywords':
    case 'pages': {
      const values = leafOp === 'in' || leafOp === 'not_in' ? value : [value];
      if (!Array.isArray(values) || !values.length)
        throw new FilterError(`${field} ${leafOp} needs a non-empty value array`);
      const parts = values.map((v) => {
        if (field === 'pages' && !Number.isInteger(Number(v)))
          throw new FilterError('pages values must be integers');
        params.push(field === 'pages' ? Number(v) : String(v));
        return `EXISTS (SELECT 1 FROM json_each(${col(field)}) WHERE json_each.value = ?)`;
      });
      const joined = parts.join(' OR ');
      return leafOp === '!=' || leafOp === 'not_in' ? `NOT (${joined})` : joined;
    }
    default:
      throw new FilterError(`unhandled field ${field}`);
  }
}
