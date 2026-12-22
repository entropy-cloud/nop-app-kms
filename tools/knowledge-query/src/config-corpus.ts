// src/config-corpus.ts — config surface package (packageKind 'config', M-K5 family).
//
// The `analyzed/erp-config` package is written by tools/ingest-config.mjs:
//   manifest.json / config-keys.json / dictionaries.json / voucher-templates.json / indexes.json
// This module is the chunk projection for the index walker. One chunk per config key,
// per dictionary, and per voucher template entity; the record fields stay machine-filterable
// in `keywords` (key= / module= / source= / dict= / orm-refs= / entity=).
//
// Retrievability boundary (owner doc §Config Surface Package): these chunks enter the
// index like annotation/orm-entity/model-artifact chunks, but the `/search` kind filter
// defaults to [text, image-text] and rejects unregistered kinds (src/kinds.ts is the single
// registry), so they are not directly filterable through `/search` yet. That gap is a
// registered successor, not hidden here.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const CONFIG_PACKAGE_KIND = 'config';

/** Module id from a repo-relative erp path: module-<id>/... else the first segment. */
export function moduleOfPath(rel: string): string {
  const m = rel.match(/(?:^|\/)module-([^/]+)\//);
  return m ? m[1] : rel.split('/')[0] || 'unknown';
}

const asArray = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const sortedUnique = (items: string[]): string[] => [...new Set(items)].sort();

/** One config key = one chunk: default/declaration/comment/consumers in text, ids in keywords. */
export function configKeyChunk(rec: Record<string, any>, indexFiles: string[], ord: number): Record<string, any> {
  const key = String(rec.key ?? '');
  const declarations: any[] = asArray(rec.declarations);
  const consumers: any[] = asArray(rec.consumers);
  const sources = sortedUnique([...indexFiles, ...declarations.map((d) => String(d.file ?? '')), ...consumers.map((c) => String(c.file ?? ''))].filter(Boolean));
  const modules = sortedUnique(sources.map(moduleOfPath));
  const declarationLines = declarations.map((d) => {
    const where = `${d.file ?? ''}:${d.line ?? ''}`;
    const field = d.fieldName ? ` ${d.fieldName}` : '';
    const kind = d.kind ?? 'constant';
    const scope = d.sourceScope ? ` [${d.sourceScope}]` : '';
    const comment = d.comment ? `\n    ${String(d.comment).replace(/\n/g, '\n    ')}` : '';
    return `- ${kind}${field} at ${where}${scope}${comment}`;
  });
  const consumerLines = consumers.map((c) => `- ${c.file ?? ''}:${c.line ?? ''} ${c.symbol ?? ''}${c.via ? ` (${c.via})` : ''}`);
  const yamlLines = asArray(rec.applicationDefaults).map((a) => `- ${a.file ?? ''}: ${String(a.value)}`);
  return {
    chapterFile: key,
    kind: 'config-key',
    ord,
    title: `config: ${key}`,
    summary: `default=${rec.defaultValue ?? 'unset'} · ${declarations.length} declaration(s) · ${consumers.length} consumer(s)`,
    keywords: [`key=${key}`, ...modules.map((m) => `module=${m}`), ...sources.map((f) => `source=${f}`)],
    pages: [],
    breadcrumb: ['erp-config', 'config-keys.json'],
    text: [
      `config key: ${key}`,
      `default: ${rec.defaultValue ?? 'unset'}${rec.defaultSource ? ` (from ${rec.defaultSource.fieldName} at ${rec.defaultSource.file}:${rec.defaultSource.line})` : ''}`,
      `declarations (${declarations.length}):`,
      ...declarationLines,
      `consumers (${consumers.length}):`,
      ...consumerLines,
      ...(yamlLines.length ? ['application.yaml defaults:', ...yamlLines] : []),
    ].join('\n'),
  };
}

/** One dictionary = one chunk: label/valueType/options in text, name and ORM ref count in keywords. */
export function dictionaryChunk(d: Record<string, any>, ormRefCount: number, ord: number): Record<string, any> {
  const name = String(d.name ?? '');
  const options: any[] = asArray(d.options);
  const optionLines = options.map((o) => `- ${String(o.value)}${o.label ? ` (${o.label})` : ''}${o.description ? `: ${o.description}` : ''}`);
  return {
    chapterFile: name,
    kind: 'dictionary',
    ord,
    title: `dict: ${name}`,
    summary: `${d.label ?? ''} · ${d.valueType ?? ''} · ${options.length} option(s) · ${ormRefCount} ORM ref(s)`,
    keywords: [`dict=${name}`, `orm-refs=${ormRefCount}`],
    pages: [],
    breadcrumb: ['erp-config', 'dictionaries.json'],
    text: [
      `dictionary: ${name}`,
      `label: ${d.label ?? ''}`,
      `locale: ${d.locale ?? ''}`,
      `valueType: ${d.valueType ?? ''}`,
      `description: ${d.description ?? ''}`,
      `source: ${d.source?.file ?? ''}`,
      `options (${options.length}):`,
      ...optionLines,
    ].join('\n'),
  };
}

/** One voucher template entity = one chunk: head/line fields, relations and balance inputs. */
export function voucherTemplateChunk(t: Record<string, any>, balanceInputs: string[], ord: number): Record<string, any> {
  const entity = String(t.entity ?? '');
  const fields: any[] = asArray(t.fields);
  const relations: any[] = asArray(t.relations);
  const fieldLines = fields.map(
    (f) =>
      `- ${f.name}${f.displayName ? ` (${f.displayName})` : ''} ${f.stdDataType ?? ''}${f.mandatory ? ' mandatory' : ''}${
        f.defaultValue !== undefined ? ` default=${f.defaultValue}` : ''
      }${f.dict ? ` dict:${f.dict}` : ''} at ${f.file ?? ''}:${f.line ?? ''}`,
  );
  const relationLines = relations.map((r) => `- ${r.kind} ${r.name} -> ${r.ref}${r.tagSet ? ` [${r.tagSet}]` : ''}`);
  const inputs = asArray(t.balanceInputs).length ? asArray(t.balanceInputs).map(String) : balanceInputs;
  return {
    chapterFile: entity,
    kind: 'voucher-template',
    ord,
    title: `voucher-template: ${entity}`,
    summary: `${t.role ?? ''} · ${fields.length} field(s) · ${relations.length} relation(s) · balance inputs: ${inputs.join(',')}`,
    keywords: [`entity=${entity}`],
    pages: [],
    breadcrumb: ['erp-config', 'voucher-templates.json'],
    text: [
      `voucher template entity: ${entity} (${t.role ?? ''}${t.displayName ? `, ${t.displayName}` : ''})`,
      `source: ${t.file ?? ''}:${t.line ?? ''}`,
      `fields (${fields.length}):`,
      ...fieldLines,
      `relations (${relations.length}):`,
      ...relationLines,
      `balanceInputs: ${inputs.join(', ')}`,
    ].join('\n'),
  };
}

async function readJsonIn(dir: string, file: string): Promise<any> {
  return JSON.parse(await readFile(path.join(dir, file), 'utf8'));
}

/**
 * Project a config package into deterministic chunks. Missing or corrupt required JSON
 * throws: index.ts counts the package as failed (same convention as other package kinds),
 * never a half package.
 */
export async function configPackageChunks(dir: string, _manifest: Record<string, any>): Promise<any[]> {
  const keysDoc = await readJsonIn(dir, 'config-keys.json');
  const dictDoc = await readJsonIn(dir, 'dictionaries.json');
  const tplDoc = await readJsonIn(dir, 'voucher-templates.json');
  const indexes = await readJsonIn(dir, 'indexes.json');
  if (!Array.isArray(keysDoc?.keys)) throw new Error('config-keys.json has no keys[]');
  if (!Array.isArray(dictDoc?.dictionaries)) throw new Error('dictionaries.json has no dictionaries[]');
  if (!Array.isArray(tplDoc?.templates)) throw new Error('voucher-templates.json has no templates[]');
  if (!indexes || typeof indexes !== 'object') throw new Error('indexes.json is not an object');

  const keyToFile: Record<string, string[]> = indexes.keyToFile ?? {};
  const dictToOrmRefs: Record<string, any[]> = indexes.dictToOrmRefs ?? {};
  const balanceInputs: string[] = asArray(tplDoc.balanceInputs).map(String);

  const chunks: any[] = [];
  let ord = 0;
  const keys = [...keysDoc.keys].sort((a: any, b: any) => String(a?.key).localeCompare(String(b?.key)));
  for (const rec of keys) {
    chunks.push(configKeyChunk(rec, asArray(keyToFile[String(rec.key)]).map(String), ord++));
  }
  const dicts = [...dictDoc.dictionaries].sort((a: any, b: any) => String(a?.name).localeCompare(String(b?.name)));
  for (const d of dicts) {
    const name = String(d.name);
    const refs = asArray(dictToOrmRefs[name]).length || asArray(d.ormRefs).length;
    chunks.push(dictionaryChunk(d, refs, ord++));
  }
  const templates = [...tplDoc.templates].sort((a: any, b: any) => String(a?.entity).localeCompare(String(b?.entity)));
  for (const t of templates) chunks.push(voucherTemplateChunk(t, balanceInputs, ord++));
  return chunks;
}
