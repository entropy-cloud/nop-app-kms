// src/runtime-corpus.ts - runtime capture workdirs (pipeline 'runtime-capture-v1') as a
// knowledge-query package: the manifest becomes document metadata, sitemap page
// resources and analysis findings become FTS5 chunks with backlinks to the capture file
// and JSON path. Captured artifacts are already redacted by tools/secret-scan.mjs, so
// this module only reads them and never re-introduces a secret value.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const RUNTIME_PACKAGE_KIND = 'runtime';

export interface RuntimeChunk {
  chapterFile: string;
  kind: string;
  ord: number;
  title: string;
  summary: string;
  keywords: string[];
  pages: number[];
  breadcrumb: string[];
  text: string;
}

export interface RuntimePackageBuild {
  chunks: RuntimeChunk[];
  incompleteReasons: string[];
}

interface RuntimeManifest {
  pipeline?: string;
  packageKind?: string;
  source?: { baseUrl?: string; locale?: string; fetchedAt?: string; completedAt?: string };
  sitemap?: {
    displayName?: string;
    nodes?: number;
    pageResources?: number;
    fluxPageResources?: number;
  };
  pages?: {
    captured?: number;
    failed?: number;
    validationFailures?: number;
    sourceCaptured?: number;
    sourceFailed?: number;
  };
  security?: {
    rulesVersion?: string;
    matches?: number;
    decisions?: Partial<Record<string, number>>;
    quarantined?: Array<{ file?: string; path?: string; ruleId?: string; valueSha256?: string }>;
  };
  files?: Array<{
    url?: string;
    sourceStatus?: string;
    sourceError?: string;
    errorCodes?: string[];
  }>;
}

interface RuntimePage {
  url?: string;
  displayName?: string;
  modulePath?: string;
  component?: string;
  resourceType?: string;
  hidden?: boolean;
  orderNo?: number;
  id?: string;
}

interface RuntimeAnalysisPage {
  url?: string;
  entity?: string;
  ormTable?: string;
  sourceFiles?: string[];
  fluxTwin?: boolean;
  sourceStatus?: string;
  sourceError?: string;
}

interface RuntimeAnalysis {
  pages?: RuntimeAnalysisPage[];
  source?: { unresolved?: string[]; resolved?: number; appPages?: number };
  model?: {
    moduleAliases?: Record<string, string>;
    moduleAliasConflicts?: Array<{ short?: string; first?: string; second?: string }>;
    moduleMismatches?: Array<{
      url?: string;
      pageName?: string;
      urlModule?: string;
      entityModule?: string;
      entity?: string;
    }>;
  };
  i18n?: {
    pages?: Array<{ url?: string; sourceOnly?: number; resolvedOnly?: number; changed?: number }>;
    totals?: { sourceOnly?: number; resolvedOnly?: number; changed?: number };
    readErrors?: Array<{ url?: string; error?: string }>;
  };
  pageSourceFailures?: Array<{
    url?: string;
    error?: string;
    sourceFiles?: string[];
    sourceFallback?: string | null;
  }>;
  roleExposure?: {
    available?: boolean;
    roleCount?: number;
    pageResources?: number;
    pagesWithNoRoles?: number;
    pagesWithNoPermissions?: number;
    devProfileMayDisableAuth?: boolean;
    devProfileWarning?: string | null;
    roles?: Record<string, number>;
  };
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function runtimePageNameOf(url: string): string | null {
  const segments = url.split(/[?#]/, 1)[0].split('/').filter(Boolean);
  const index = segments.indexOf('pages');
  return index >= 0 && index + 1 < segments.length ? segments[index + 1] : null;
}

/** url -> roles/permissions from the raw sitemap; the children/resources forest is deduplicated by id. */
function pageAuthIndex(sitemap: unknown): Map<string, { roles: string[]; permissions: string[] }> {
  const out = new Map<string, { roles: string[]; permissions: string[] }>();
  const seen = new Set<string>();
  const root = sitemap && typeof sitemap === 'object' && 'data' in sitemap ? sitemap.data : sitemap;
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as {
      id?: string;
      url?: string;
      roles?: unknown[];
      permissions?: unknown[];
      children?: unknown[];
    };
    const key = n.id != null ? `id:${n.id}` : n.url ? `url:${n.url}` : null;
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    if (typeof n.url === 'string' && n.url) {
      out.set(n.url, {
        roles: Array.isArray(n.roles) ? n.roles.map(String) : [],
        permissions: Array.isArray(n.permissions) ? n.permissions.map(String) : [],
      });
    }
    for (const child of Array.isArray(n.children) ? n.children : []) visit(child);
  };
  const r = root as { children?: unknown[]; resources?: unknown[] } | null;
  for (const node of Array.isArray(r?.children) ? r.children : []) visit(node);
  for (const node of Array.isArray(r?.resources) ? r.resources : []) visit(node);
  return out;
}

function findingChunk(args: {
  type: string;
  id: string;
  title: string;
  summary: string;
  keywords: string[];
  lines: string[];
  backlink: string;
  ord: number;
}): RuntimeChunk {
  return {
    chapterFile: `finding:${args.type}:${args.id}`,
    kind: 'runtime-finding',
    ord: args.ord,
    title: args.title,
    summary: args.summary,
    keywords: args.keywords.filter(Boolean),
    pages: [],
    breadcrumb: ['runtime', args.type, args.id],
    text: [...args.lines, `backlink: ${args.backlink}`].join('\n'),
  };
}

export async function runtimePackageChunks(
  dir: string,
  manifest: RuntimeManifest,
): Promise<RuntimePackageBuild> {
  const chunks: RuntimeChunk[] = [];
  const incompleteReasons: string[] = [];
  const summary = await readJson<{ resources?: RuntimePage[]; displayName?: string }>(
    path.join(dir, 'sitemap-summary.json'),
  );
  if (!summary) throw new Error('sitemap-summary.json is missing or unreadable');
  const analysis = await readJson<RuntimeAnalysis>(path.join(dir, 'runtime-analysis.json'));
  const sitemap = await readJson<unknown>(path.join(dir, 'sitemap.json'));
  const auth = pageAuthIndex(sitemap);
  const security = manifest.security ?? {};
  // Quarantine is a stop, not a warning: the artifact is withheld until a human rules.
  if ((security.quarantined?.length ?? 0) > 0)
    throw new Error(
      `runtime capture has ${security.quarantined?.length} quarantined secret match(es); refusing to index until a human rules`,
    );
  const capture = manifest.source?.baseUrl ?? summary.displayName ?? 'runtime-capture';
  const pages = Array.isArray(summary.resources) ? summary.resources : [];
  const analysisByUrl = new Map((analysis?.pages ?? []).map((page) => [String(page.url), page]));
  const i18nByUrl = new Map((analysis?.i18n?.pages ?? []).map((page) => [String(page.url), page]));
  const decisions = security.decisions ?? {};

  // Only a failed captured page makes the runtime package incomplete; a failed page
  // source keeps the resolved page usable and is reported as a finding, not a block.
  if ((manifest.pages?.failed ?? 0) > 0)
    incompleteReasons.push(`${manifest.pages?.failed} page(s) failed to capture`);

  // ---- capture metadata ----
  const roleExposure = analysis?.roleExposure;
  chunks.push({
    chapterFile: 'runtime-summary',
    kind: 'runtime-summary',
    ord: 0,
    title: `runtime capture: ${capture}`,
    summary:
      `${pages.length} page(s) · ${manifest.pages?.captured ?? 0} captured · ` +
      `${manifest.pages?.failed ?? 0} failed · ${security.quarantined?.length ?? 0} quarantined`,
    keywords: [
      'runtime',
      capture,
      manifest.source?.locale ?? '',
      security.rulesVersion ?? '',
    ].filter(Boolean),
    pages: [],
    breadcrumb: ['runtime', capture, 'manifest.json'],
    text: [
      `capture: ${capture}`,
      `fetchedAt: ${manifest.source?.fetchedAt ?? ''}`,
      `completedAt: ${manifest.source?.completedAt ?? ''}`,
      `sitemap: ${manifest.sitemap?.displayName ?? summary.displayName ?? ''} nodes=${manifest.sitemap?.nodes ?? ''} pageResources=${manifest.sitemap?.pageResources ?? pages.length}`,
      `pages: captured=${manifest.pages?.captured ?? 0} failed=${manifest.pages?.failed ?? 0} sourceCaptured=${manifest.pages?.sourceCaptured ?? 0} sourceFailed=${manifest.pages?.sourceFailed ?? 0}`,
      `security: rules=${security.rulesVersion ?? ''} matches=${security.matches ?? 0} allow=${decisions.allow} redact=${decisions.redact} drop=${decisions.drop} quarantine=${decisions.quarantine}`,
      roleExposure?.available
        ? `roles: ${roleExposure.roleCount ?? 0} over ${roleExposure.pageResources ?? 0} page resources; noRoles=${roleExposure.pagesWithNoRoles ?? 0} noPermissions=${roleExposure.pagesWithNoPermissions ?? 0}`
        : 'roles: not analyzed',
      `incomplete: ${incompleteReasons.length > 0 ? incompleteReasons.join('; ') : 'no'}`,
      'backlink: manifest.json',
    ].join('\n'),
  });

  // ---- one chunk per sitemap page resource ----
  pages.forEach((page, index) => {
    const url = page.url ?? '';
    if (!url) return;
    const analyzed = analysisByUrl.get(url);
    const delta = i18nByUrl.get(url);
    const authEntry = auth.get(url);
    const roles = authEntry?.roles ?? [];
    const pageName = runtimePageNameOf(url);
    chunks.push({
      chapterFile: `page:${url}`,
      kind: 'runtime-page',
      ord: chunks.length,
      title: `page: ${page.displayName ?? pageName ?? url}`,
      summary: [
        page.modulePath,
        analyzed?.entity ? `entity ${analyzed.entity}` : null,
        roles.length ? `${roles.length} roles` : 'no roles',
      ]
        .filter(Boolean)
        .join(' · '),
      keywords: [
        url,
        pageName,
        page.modulePath,
        analyzed?.entity,
        analyzed?.ormTable,
        page.component,
        ...roles,
      ]
        .filter(Boolean)
        .map(String),
      pages: [],
      breadcrumb: [
        'runtime',
        capture,
        page.modulePath ?? 'platform',
        page.displayName ?? pageName ?? url,
      ],
      text: [
        `page: ${url}`,
        `displayName: ${page.displayName ?? ''}`,
        `component: ${page.component ?? ''} resourceType: ${page.resourceType ?? ''} hidden: ${page.hidden ?? ''} orderNo: ${page.orderNo ?? ''}`,
        `module: ${page.modulePath ?? ''}`,
        `entity: ${analyzed?.entity ?? ''} orm: ${analyzed?.ormTable ?? ''}`,
        `source: ${(analyzed?.sourceFiles ?? []).join(', ')} fluxTwin: ${analyzed?.fluxTwin ?? false}`,
        `sourceStatus: ${analyzed?.sourceStatus ?? ''}${analyzed?.sourceError ? ` error: ${analyzed.sourceError}` : ''}`,
        `roles (${roles.length}): ${roles.join(', ')}`,
        `permissions (${authEntry?.permissions.length ?? 0}): ${(authEntry?.permissions ?? []).join(', ')}`,
        delta
          ? `i18n delta: sourceOnly=${delta.sourceOnly ?? 0} resolvedOnly=${delta.resolvedOnly ?? 0} changed=${delta.changed ?? 0}`
          : 'i18n delta: not compared',
        `backlink: sitemap-summary.json#/resources/${index}`,
      ].join('\n'),
    });
  });

  // ---- analysis findings as their own chunks ----
  let findingOrd = 0;
  const finding = (args: Omit<Parameters<typeof findingChunk>[0], 'ord'>) =>
    chunks.push(findingChunk({ ...args, ord: findingOrd++ }));

  type SourceFailure = {
    url?: string;
    error?: string;
    sourceFallback?: string | null;
    sourceFiles?: string[];
    manifestIndex?: number;
  };
  const analyzedFailures = analysis?.pageSourceFailures ?? [];
  const fromAnalysis = analyzedFailures.length > 0;
  const sourceFailures: SourceFailure[] = fromAnalysis
    ? analyzedFailures
    : (manifest.files ?? [])
        .map((file, manifestIndex) => ({ file, manifestIndex }))
        .filter(({ file }) => file.sourceStatus === 'failed')
        .map(({ file, manifestIndex }) => ({
          url: file.url,
          error: file.sourceError,
          sourceFallback: null,
          sourceFiles: [],
          manifestIndex,
        }));
  sourceFailures.forEach((failure, index) => {
    const fallback = failure.sourceFallback ?? failure.sourceFiles?.[0] ?? null;
    finding({
      type: 'source-failure',
      id: `${failure.url ?? index}`,
      title: `source failure: ${failure.url ?? index}`,
      summary: (failure.error ?? '').slice(0, 120),
      keywords: [
        failure.url ?? '',
        'source-failure',
        (failure.error ?? '').match(/nop\.err\.[A-Za-z0-9_.-]+/)?.[0] ?? '',
      ].filter((keyword) => keyword.length > 0),
      lines: [
        `finding: page-source-failure`,
        `page: ${failure.url ?? ''}`,
        `error: ${failure.error ?? ''}`,
        `source fallback: ${fallback ?? 'not found'}`,
      ],
      backlink: fromAnalysis
        ? `runtime-analysis.json#/pageSourceFailures/${index}`
        : `manifest.json#/files/${failure.manifestIndex ?? index}`,
    });
  });

  (analysis?.model?.moduleMismatches ?? []).forEach((mismatch, index) => {
    finding({
      type: 'module-mismatch',
      id: `${mismatch.pageName ?? mismatch.url ?? index}`,
      title: `module mismatch: ${mismatch.pageName ?? mismatch.url ?? index}`,
      summary: `url module ${mismatch.urlModule ?? ''} vs entity module ${mismatch.entityModule ?? ''}`,
      keywords: [mismatch.url ?? '', mismatch.pageName ?? '', mismatch.entity ?? ''].filter(
        Boolean,
      ),
      lines: [
        `finding: module-mismatch`,
        `page: ${mismatch.url ?? ''}`,
        `url module: ${mismatch.urlModule ?? ''}`,
        `entity module: ${mismatch.entityModule ?? ''}`,
        `entity: ${mismatch.entity ?? ''}`,
      ],
      backlink: `runtime-analysis.json#/model/moduleMismatches/${index}`,
    });
  });

  (analysis?.source?.unresolved ?? []).forEach((url, index) => {
    finding({
      type: 'unresolved-source',
      id: url,
      title: `unresolved source: ${url}`,
      summary: 'page url has no matching source file',
      keywords: [url, 'unresolved-source'],
      lines: [`finding: unresolved-source`, `page: ${url}`],
      backlink: `runtime-analysis.json#/source/unresolved/${index}`,
    });
  });

  (manifest.files ?? []).forEach((file, index) => {
    if (!Array.isArray(file.errorCodes) || file.errorCodes.length === 0) return;
    finding({
      type: 'validation',
      id: `${file.url ?? index}`,
      title: `validation finding: ${file.url ?? index}`,
      summary: file.errorCodes.join(', '),
      keywords: [file.url ?? '', ...file.errorCodes],
      lines: [
        `finding: validation`,
        `page: ${file.url ?? ''}`,
        `error codes: ${file.errorCodes.join(', ')}`,
      ],
      backlink: `manifest.json#/files/${index}`,
    });
  });

  if (roleExposure?.devProfileMayDisableAuth) {
    finding({
      type: 'auth-profile',
      id: 'dev-profile-may-disable-auth',
      title: 'dev profile may disable auth',
      summary: roleExposure.devProfileWarning ?? 'empty permissions on every page resource',
      keywords: ['devProfileMayDisableAuth', 'permissions', 'auth-profile'],
      lines: [
        `finding: dev-profile-may-disable-auth`,
        `page resources: ${roleExposure.pageResources ?? 0}`,
        `pages with no permissions: ${roleExposure.pagesWithNoPermissions ?? 0}`,
        `note: ${roleExposure.devProfileWarning ?? ''}`,
      ],
      backlink: `runtime-analysis.json#/roleExposure`,
    });
  }

  if (analysis?.i18n?.totals) {
    const i18nTotals = analysis.i18n.totals;
    finding({
      type: 'i18n-delta',
      id: 'totals',
      title: 'i18n delta totals',
      summary: `sourceOnly=${i18nTotals.sourceOnly ?? 0} resolvedOnly=${i18nTotals.resolvedOnly ?? 0} changed=${i18nTotals.changed ?? 0}`,
      keywords: ['i18n', 'delta'],
      lines: [
        `finding: i18n-delta`,
        `pages compared: ${analysis.i18n.pages?.length ?? 0}`,
        `keys only in source: ${i18nTotals.sourceOnly ?? 0}`,
        `keys only in resolved: ${i18nTotals.resolvedOnly ?? 0}`,
        `changed values: ${i18nTotals.changed ?? 0}`,
        `read errors: ${analysis.i18n.readErrors?.length ?? 0}`,
      ],
      backlink: `runtime-analysis.json#/i18n/totals`,
    });
  }

  return { chunks, incompleteReasons };
}
