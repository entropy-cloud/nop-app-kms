// src/assembly-corpus.ts — assembly surface package (packageKind 'assembly', M-K5 family).
//
// The `analyzed/erp-assembly` package is written by tools/ingest-assembly.mjs:
//   manifest.json / beans.json / xlib.json / tasks.json / actions.json / indexes.json
// This module is the chunk projection for the index walker. One chunk per bean
// (`assembly-bean`), per xlib tag (`xlib-tag`) and per declared biz action (`biz-action`);
// the join results stay machine-filterable in `keywords` (bean= / class= / interface= /
// file= / depends-on= / action= / xlib= / attr= / entity= / kind= / assembly=) and every
// assembly point keeps its epistemic label in the text (`confidence=measured|heuristic`).
// tasks.json produces no chunks: the erp checkout has no task.xml (empty surface).
//
// Retrievability boundary (owner doc §Assembly Surface Package): these chunks enter the
// index like annotation/orm-entity/model-artifact/config chunks, but the `/search` kind
// filter defaults to [text, image-text] and rejects unregistered kinds (src/kinds.ts is the
// single registry), so they are not directly filterable through `/search` yet. That gap is
// registered, not hidden here.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const ASSEMBLY_PACKAGE_KIND = 'assembly';

const asArray = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const sortedUnique = (items: string[]): string[] => [...new Set(items)].sort();
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Flatten the file-grouped beans document into bean records carrying their declaring file. */
export function allBeans(beansDoc: any): any[] {
  return asArray(beansDoc?.files).flatMap((f: any) => asArray(f?.beans).map((b: any) => ({ ...b, file: f.file })));
}

function pushTo(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key) ?? [];
  if (!list.includes(value)) list.push(value);
  map.set(key, list);
}

/** Reverse joins: bean id → dependency bean ids, and bean id → `<entity>.<action>` keys. */
export function reverseJoins(indexes: any): { dependenciesByBean: Map<string, string[]>; actionsByBean: Map<string, string[]> } {
  const dependenciesByBean = new Map<string, string[]>();
  const actionsByBean = new Map<string, string[]>();
  const beanToDependents = indexes?.beanToDependents ?? {};
  for (const entries of Object.values<any>(beanToDependents)) {
    for (const e of asArray(entries)) {
      if (e?.from && e?.to) pushTo(dependenciesByBean, String(e.from), String(e.to));
    }
  }
  const actionToBeans = indexes?.actionToBeans ?? {};
  for (const key of Object.keys(actionToBeans)) {
    for (const e of asArray(actionToBeans[key])) if (e?.bean) pushTo(actionsByBean, String(e.bean), key);
  }
  for (const list of dependenciesByBean.values()) list.sort();
  for (const list of actionsByBean.values()) list.sort();
  return { dependenciesByBean, actionsByBean };
}

/** One bean = one chunk: class/interface/properties/dependencies/actions in text, ids in keywords. */
export function assemblyBeanChunk(
  bean: Record<string, any>,
  ctx: { dependenciesByBean: Map<string, string[]>; actionsByBean: Map<string, string[]> },
  ord: number,
): Record<string, any> {
  const id = String(bean.id ?? '');
  const properties: any[] = asArray(bean.properties);
  const deps = ctx.dependenciesByBean.get(id) ?? [];
  const actions = ctx.actionsByBean.get(id) ?? [];
  const classLines = bean.class ? [`class: ${bean.class}`] : [];
  const interfaceLine = bean.iocType && !bean.iocTypeExpression ? [`interface: ${bean.iocType}`] : [];
  const propertyLines = properties.map(
    (p) => `- ${String(p.name ?? '')}${p.value !== undefined ? ` = ${String(p.value)}` : ''}${p.ref ? ` ref=${String(p.ref)}` : ''}${p.injectType ? ` inject=${String(p.injectType)}` : ''}`,
  );
  return {
    chapterFile: id,
    kind: 'assembly-bean',
    ord,
    title: `assembly-bean: ${id}`,
    summary: `${bean.class ?? 'no class'} · ${properties.length} property(ies) · ${deps.length} dependenc(ies) · ${actions.length} action(s)`,
    keywords: [
      `bean=${id}`,
      ...(bean.class ? [`class=${String(bean.class)}`] : []),
      ...(bean.iocType && !bean.iocTypeExpression ? [`interface=${String(bean.iocType)}`] : []),
      ...(bean.file ? [`file=${String(bean.file)}`] : []),
      ...deps.map((d) => `depends-on=${d}`),
      ...actions.map((a) => `action=${a}`),
    ].sort(),
    pages: [],
    breadcrumb: ['erp-assembly', 'beans.json'],
    text: [
      `assembly bean: ${id}${bean.anonymous ? ' (anonymous)' : ''}`,
      ...classLines,
      ...interfaceLine,
      `declared at: ${String(bean.file ?? '')}:${String(bean.line ?? '')}`,
      `properties (${properties.length}):`,
      ...propertyLines,
      `depends on (${deps.length}):`,
      ...deps.map((d) => `- ${d}`),
      `actions (${actions.length}):`,
      ...actions.map((a) => `- ${a}`),
    ].join('\n'),
  };
}

/** One xlib tag = one chunk: description and attrs in text, tag/file/attr in keywords. */
export function xlibTagChunk(tag: Record<string, any>, ord: number): Record<string, any> {
  const name = String(tag.name ?? '');
  const attrs: any[] = asArray(tag.attrs);
  const file = String(tag.file ?? '');
  return {
    chapterFile: `${file}:${String(tag.line ?? '')}:${name}`,
    kind: 'xlib-tag',
    ord,
    title: `xlib-tag: ${name}`,
    summary: `${attrs.length} attr(s)${tag.description ? ' · has description' : ''}`,
    keywords: [
      `xlib=${name}`,
      ...(file ? [`file=${file}`] : []),
      ...attrs.map((a) => `attr=${String(a.name ?? '')}`),
    ].sort(),
    pages: [],
    breadcrumb: ['erp-assembly', 'xlib.json'],
    text: [
      `xlib tag: ${name}`,
      `declared at: ${file}:${String(tag.line ?? '')}`,
      `description: ${String(tag.description ?? '')}`,
      `attrs (${attrs.length}):`,
      ...attrs.map((a) => `- ${String(a.name ?? '')}${a.mandatory ? ' (mandatory)' : ''}`),
    ].join('\n'),
  };
}

/** One declared biz action = one chunk: assembly points keep their measured/heuristic label. */
export function bizActionChunk(action: Record<string, any>, points: any[], ord: number): Record<string, any> {
  const entity = String(action.entity ?? '');
  const name = String(action.name ?? '');
  const key = `${entity}.${name}`;
  const permissions = asArray(action.permissions).map(String);
  const assemblyBeans = sortedUnique(asArray(points).map((p) => String(p.bean)));
  return {
    chapterFile: key,
    kind: 'biz-action',
    ord,
    title: `biz-action: ${key}`,
    summary: `${String(action.kind ?? '')} · ${permissions.length} permission(s) · ${asArray(points).length} assembly point(s)`,
    keywords: [
      `entity=${entity}`,
      `action=${name}`,
      `kind=${String(action.kind ?? '')}`,
      ...(action.file ? [`file=${String(action.file)}`] : []),
      ...assemblyBeans.map((b) => `assembly=${b}`),
    ].sort(),
    pages: [],
    breadcrumb: ['erp-assembly', 'actions.json'],
    text: [
      `biz action: ${key}`,
      `kind: ${String(action.kind ?? '')}`,
      `permissions: ${permissions.join(' ') || '(none)'}`,
      `declared at: ${String(action.file ?? '')}:${String(action.line ?? '')} [${String(action.sourceScope ?? '')}]`,
      `presence: ${String(action.presence ?? 'declared')}`,
      `assembly points (${asArray(points).length}):`,
      ...asArray(points).map(
        (p) => `- ${String(p.bean ?? '')} via ${String(p.via ?? '')} match ${String(p.matchKind ?? '')} confidence=${String(p.epistemic ?? '')}`,
      ),
    ].join('\n'),
  };
}

async function readJsonIn(dir: string, file: string): Promise<any> {
  return JSON.parse(await readFile(path.join(dir, file), 'utf8'));
}

/**
 * Project an assembly package into deterministic chunks. Missing or corrupt required JSON
 * throws: index.ts counts the package as failed (same convention as other package kinds),
 * never a half package. tasks.json is intentionally not read (no chunk for task inventory).
 */
export async function assemblyPackageChunks(dir: string, _manifest: Record<string, any>): Promise<any[]> {
  const beansDoc = await readJsonIn(dir, 'beans.json');
  const xlibDoc = await readJsonIn(dir, 'xlib.json');
  const actionsDoc = await readJsonIn(dir, 'actions.json');
  const indexes = await readJsonIn(dir, 'indexes.json');
  if (!Array.isArray(beansDoc?.files)) throw new Error('beans.json has no files[]');
  if (!Array.isArray(xlibDoc?.libs)) throw new Error('xlib.json has no libs[]');
  if (!Array.isArray(actionsDoc?.actions) || !actionsDoc?.byEntity || typeof actionsDoc.byEntity !== 'object') {
    throw new Error('actions.json has no actions[]/byEntity{}');
  }
  if (!indexes || typeof indexes !== 'object') throw new Error('indexes.json is not an object');

  const { dependenciesByBean, actionsByBean } = reverseJoins(indexes);
  const actionToBeans: Record<string, any[]> = indexes.actionToBeans ?? {};

  const chunks: any[] = [];
  let ord = 0;
  const beans = allBeans(beansDoc).sort(
    (a, b) => compare(String(a.id), String(b.id)) || compare(String(a.file), String(b.file)) || Number(a.line) - Number(b.line),
  );
  for (const bean of beans) chunks.push(assemblyBeanChunk(bean, { dependenciesByBean, actionsByBean }, ord++));
  const tags = asArray(xlibDoc.libs)
    .flatMap((lib: any) => asArray(lib?.tags))
    .sort((a: any, b: any) => compare(String(a.file), String(b.file)) || Number(a.line) - Number(b.line) || compare(String(a.name), String(b.name)));
  for (const tag of tags) chunks.push(xlibTagChunk(tag, ord++));
  const actions = [...actionsDoc.actions].sort(
    (a: any, b: any) =>
      compare(String(a.entity ?? ''), String(b.entity ?? ''))
      || compare(String(a.name ?? ''), String(b.name ?? ''))
      || compare(String(a.file ?? ''), String(b.file ?? ''))
      || Number(a.line) - Number(b.line),
  );
  for (const action of actions) {
    const key = `${String(action.entity ?? '')}.${String(action.name ?? '')}`;
    chunks.push(bizActionChunk(action, asArray(actionToBeans[key]), ord++));
  }
  return chunks;
}
