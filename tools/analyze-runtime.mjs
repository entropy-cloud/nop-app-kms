#!/usr/bin/env node
/**
 * analyze-runtime.mjs - cross-reference a runtime capture with source and model artifacts.
 *
 * Consumes the workdir produced by ingest-runtime.mjs and answers:
 *   - which sitemap pages have a real source file under the application source root?
 *   - which have a hand-written .flux.yaml twin (the loader prefers it over .page.yaml)?
 *   - which page names map to an entity in the ingested meta/view/biz model?
 *   - which entities map to an ORM table?
 *   - where does the page URL module disagree with the entity's module?
 *   - which pages failed PageProvider__getPageSource (e.g. duplicate JSON keys)?
 *
 * Inputs (all read-only):
 *   <capture>/manifest.json       from ingest-runtime.mjs (optional but recommended)
 *   <capture>/sitemap-summary.json
 *   <source-root>/.../src/main/resources/_vfs   application source tree (optional)
 *   <model-dir>/indexes.json     from ingest-model.mjs (optional)
 *   <orm-dir>/*.json            from ingest-orm.mjs (optional)
 *
 * CLI:
 *   node tools/analyze-runtime.mjs [--capture <dir>] [--source-root <dir>]
 *       [--model-dir <dir>] [--orm-dir <dir>] [--output <dir>]
 *
 * Exit codes: 0 analysis written; 2 usage/input error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { modulePathOf } from './ingest-runtime.mjs';
import { writeSecureJson, assertNoSecretShapes } from './secret-scan.mjs';

export const TOOL = { name: 'analyze-runtime', version: '1.0.0' };

const SKIP_DIRS = new Set(['target', 'node_modules', '.git', '_tmp', '_dump', 'dist', '.m2-repo']);
const ORM_NON_MODULE_FILES = new Set([
  'manifest.json',
  'indexes.json',
  'completeness-report.json',
  'gap-registry.json',
  'consistency-report.json'
]);

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.exitCode = 2;
  }
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const exists = (file) => {
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
};

/** Entity name from a page url: /erp/md/pages/ErpMdMaterial/main.page.yaml -> ErpMdMaterial. */
export function pageNameOf(url) {
  const segments = String(url ?? '').split(/[?#]/, 1)[0].split('/').filter(Boolean);
  const index = segments.indexOf('pages');
  return index >= 0 && index + 1 < segments.length ? segments[index + 1] : null;
}

/** Collect application `_vfs` roots once, skipping build/output trees. */
export function collectVfsRoots(sourceRoot) {
  const roots = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (SKIP_DIRS.has(entry.name)) continue;
      const child = path.join(dir, entry.name);
      if (entry.name === '_vfs') roots.push(child);
      else walk(child);
    }
  };
  walk(sourceRoot);
  return roots.sort();
}

/**
 * Infer the short domain code -> module directory name mapping from the source tree:
 * module-master-data/erp-md-meta implies md -> master-data.
 */
export function collectModuleAliases(sourceRoot) {
  const aliases = new Map();
  const conflicts = [];
  let entries;
  try {
    entries = fs.readdirSync(sourceRoot, { withFileTypes: true });
  } catch {
    return { aliases, conflicts };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('module-')) continue;
    const moduleName = entry.name.slice('module-'.length);
    const moduleDir = path.join(sourceRoot, entry.name);
    let children;
    try {
      children = fs.readdirSync(moduleDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (!child.isDirectory()) continue;
      const match = /^erp-([a-z0-9]+)-/.exec(child.name);
      if (!match) continue;
      const short = match[1];
      const existing = aliases.get(short);
      if (existing && existing !== moduleName) conflicts.push({ short, first: existing, second: moduleName });
      else if (!existing) aliases.set(short, moduleName);
    }
  }
  return { aliases, conflicts };
}

export function loadModelIndex(modelDir) {
  const file = path.join(modelDir, 'indexes.json');
  if (!exists(file)) return { available: false, bizObjToEntity: {}, entityToModule: {} };
  const index = readJson(file);
  return {
    available: true,
    bizObjToEntity: index.bizObjToEntity ?? {},
    entityToModule: index.entityToModule ?? {}
  };
}

export function loadOrmIndex(ormDir) {
  const entities = new Map();
  if (!exists(ormDir)) return { available: false, entities };
  for (const name of fs.readdirSync(ormDir).sort()) {
    if (!name.endsWith('.json') || ORM_NON_MODULE_FILES.has(name)) continue;
    let doc;
    try {
      doc = readJson(path.join(ormDir, name));
    } catch {
      continue;
    }
    if (!Array.isArray(doc.entities)) continue;
    const moduleName = doc.module ?? name.replace(/\.json$/, '');
    for (const entity of doc.entities) {
      if (!entity?.name) continue;
      const current = entities.get(entity.name) ?? { tableName: null, modules: new Set() };
      current.modules.add(moduleName);
      if (!current.tableName) current.tableName = entity.tableName ?? null;
      entities.set(entity.name, current);
    }
  }
  return { available: true, entities };
}

/**
 * Role exposure matrix over the page resources of the raw sitemap. Roles live on
 * menu resources, so only nodes carrying a page url are counted; the same forest is
 * serialized twice by NOP (children + resources) and is deduplicated by id.
 */
export function buildRoleExposure(sitemap) {
  const root = sitemap?.data ?? sitemap;
  const seen = new Set();
  const roleCounts = new Map();
  const pages = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    const key = node.id != null ? `id:${node.id}` : node.url ? `url:${node.url}` : null;
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    if (typeof node.url === 'string' && node.url) {
      const roles = Array.isArray(node.roles) ? node.roles : [];
      const permissions = Array.isArray(node.permissions) ? node.permissions : [];
      pages.push({ url: node.url, roles, permissions });
      for (const role of roles) roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1);
    }
    for (const child of Array.isArray(node.children) ? node.children : []) visit(child);
  };
  for (const node of Array.isArray(root?.children) ? root.children : []) visit(node);
  for (const node of Array.isArray(root?.resources) ? root.resources : []) visit(node);

  const roles = Object.fromEntries(
    [...roleCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  );
  const pagesWithNoRoles = pages.filter((page) => page.roles.length === 0).length;
  const pagesWithNoPermissions = pages.filter((page) => page.permissions.length === 0).length;
  const allPermissionsEmpty = pages.length > 0 && pagesWithNoPermissions === pages.length;
  return {
    available: true,
    pageResources: pages.length,
    roleCount: Object.keys(roles).length,
    roles,
    pagesWithNoRoles,
    pagesWithNoPermissions,
    // An empty permission list is a property of the running profile (auth checks
    // disabled in dev/test), not evidence that the pages are unprotected in prod.
    devProfileMayDisableAuth: allPermissionsEmpty,
    devProfileWarning: allPermissionsEmpty
      ? 'every page resource has an empty permissions list: treat this as a dev/test profile artifact, not an authorization conclusion'
      : null
  };
}

/** Flatten a JSON document to leaf path -> value pairs. */
export function flattenLeaves(value, prefix = '$', out = new Map()) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => flattenLeaves(item, `${prefix}[${index}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) flattenLeaves(child, `${prefix}.${key}`, out);
  } else {
    out.set(prefix, value);
  }
  return out;
}

/**
 * Resolved-vs-source i18n delta. Both documents are literal JSON trees; keys are
 * only compared, never resolved: `sourceOnly` means the path disappeared during
 * i18n resolution, `resolvedOnly` means resolution introduced it, `changed` means
 * the same path carries a different value.
 */
export function i18nDelta(resolved, source) {
  const sourceLeaves = flattenLeaves(source);
  const resolvedLeaves = flattenLeaves(resolved);
  let sourceOnly = 0;
  let changed = 0;
  for (const [key, value] of sourceLeaves) {
    if (!resolvedLeaves.has(key)) sourceOnly += 1;
    else if (JSON.stringify(resolvedLeaves.get(key)) !== JSON.stringify(value)) changed += 1;
  }
  let resolvedOnly = 0;
  for (const key of resolvedLeaves.keys()) if (!sourceLeaves.has(key)) resolvedOnly += 1;
  return { sourceKeys: sourceLeaves.size, resolvedKeys: resolvedLeaves.size, sourceOnly, resolvedOnly, changed };
}

const fluxTwinOf = (pagePath) => pagePath.replace(/\.page\.yaml$/, '.flux.yaml');

const countBy = (items, keyFn) => {
  const out = {};
  for (const item of items) {
    const key = keyFn(item);
    if (key == null) continue;
    out[key] = (out[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
};

export function analyzeCapture(options) {
  const captureDir = path.resolve(options.captureDir);
  if (!exists(captureDir)) throw new UsageError(`capture directory not found: ${captureDir}`);
  const summaryFile = path.join(captureDir, 'sitemap-summary.json');
  if (!exists(summaryFile)) throw new UsageError(`missing ${summaryFile}`);

  const summary = readJson(summaryFile);
  const manifestFile = path.join(captureDir, 'manifest.json');
  const manifest = exists(manifestFile) ? readJson(manifestFile) : null;
  const manifestByUrl = new Map((manifest?.files ?? []).map((file) => [file.url, file]));

  const sitemapFile = path.join(captureDir, 'sitemap.json');
  const roleExposure = exists(sitemapFile)
    ? buildRoleExposure(readJson(sitemapFile))
    : { available: false, reason: 'sitemap.json not in capture' };

  const sourceRoot = options.sourceRoot ? path.resolve(options.sourceRoot) : null;
  if (sourceRoot && !exists(sourceRoot)) throw new UsageError(`source root not found: ${sourceRoot}`);
  const vfsRoots = sourceRoot ? collectVfsRoots(sourceRoot) : [];
  const { aliases: moduleAliases, conflicts: moduleAliasConflicts } = sourceRoot
    ? collectModuleAliases(sourceRoot)
    : { aliases: new Map(), conflicts: [] };

  const model = loadModelIndex(path.resolve(options.modelDir));
  const orm = loadOrmIndex(path.resolve(options.ormDir));

  const pages = (summary.resources ?? []).map((resource) => {
    const url = resource.url;
    const modulePath = resource.modulePath ?? modulePathOf(url);
    const pageName = pageNameOf(url);
    const platform = Boolean(modulePath && modulePath.split('/')[0] === 'nop');
    const sourceFiles = [];
    let fluxTwin = false;
    if (sourceRoot && !platform) {
      const relative = url.replace(/^\/+/, '');
      for (const root of vfsRoots) {
        const candidate = path.join(root, relative);
        if (!exists(candidate)) continue;
        sourceFiles.push(path.relative(sourceRoot, candidate));
        if (exists(path.join(root, fluxTwinOf(relative)))) fluxTwin = true;
      }
    }
    const entity = pageName ? (model.bizObjToEntity[pageName] ?? null) : null;
    const entityModule = entity ? (model.entityToModule[entity] ?? null) : null;
    const urlModule = modulePath ? modulePath.split('/').pop() : null;
    const entityModuleName = entityModule ? (moduleAliases.get(entityModule) ?? entityModule) : null;
    const urlModuleName = urlModule ? (moduleAliases.get(urlModule) ?? urlModule) : null;
    const ormEntity = entity ? orm.entities.get(entity) : null;
    const manifestFile = manifestByUrl.get(url);
    return {
      url,
      pageName,
      modulePath,
      platform,
      sourceFiles,
      fluxTwin,
      entity,
      entityModule,
      entityModuleName,
      urlModule,
      urlModuleName,
      moduleMismatch: Boolean(entityModuleName && urlModuleName && entityModuleName !== urlModuleName),
      ormTable: ormEntity?.tableName ?? null,
      ormModules: ormEntity ? [...ormEntity.modules].sort() : [],
      resolvedFile: manifestFile?.file ?? null,
      sourceFile: manifestFile?.sourceFile ?? null,
      sourceStatus: manifestFile?.sourceStatus ?? null,
      sourceError: manifestFile?.sourceError ?? null
    };
  });

  const appPages = pages.filter((page) => !page.platform);
  const platformPages = pages.filter((page) => page.platform);
  const resolved = appPages.filter((page) => page.sourceFiles.length > 0);
  const unresolved = appPages.filter((page) => page.sourceFiles.length === 0);
  const multiMatch = appPages.filter((page) => page.sourceFiles.length > 1);
  const fluxTwins = appPages.filter((page) => page.fluxTwin);
  const mapped = pages.filter((page) => page.entity);
  const unmapped = pages.filter((page) => !page.entity);
  const ormMapped = mapped.filter((page) => page.ormTable);
  const moduleMismatches = pages.filter((page) => page.moduleMismatch);
  const sourceFailures = pages.filter((page) => page.sourceStatus === 'failed');

  // Resolved-vs-source i18n delta: only pages whose resolved and unresolved models
  // were both captured. The comparison is literal; KMS never resolves i18n keys.
  const i18nPages = [];
  const i18nReadErrors = [];
  const i18nTotals = { sourceOnly: 0, resolvedOnly: 0, changed: 0 };
  for (const page of pages) {
    if (page.sourceStatus !== 'ok' || !page.resolvedFile || !page.sourceFile) continue;
    try {
      const delta = i18nDelta(
        readJson(path.join(captureDir, page.resolvedFile)),
        readJson(path.join(captureDir, page.sourceFile))
      );
      i18nTotals.sourceOnly += delta.sourceOnly;
      i18nTotals.resolvedOnly += delta.resolvedOnly;
      i18nTotals.changed += delta.changed;
      i18nPages.push({ url: page.url, ...delta });
    } catch (error) {
      i18nReadErrors.push({ url: page.url, error: String(error?.message ?? error) });
    }
  }

  return {
    tool: TOOL,
    generatedAt: new Date().toISOString(),
    inputs: {
      captureDir,
      sourceRoot,
      modelDir: path.resolve(options.modelDir),
      ormDir: path.resolve(options.ormDir)
    },
    capture: {
      sitemapNodes: summary.nodeCount ?? null,
      pageResources: summary.pageResourceCount ?? pages.length,
      fluxPageResources: summary.fluxPageResourceCount ?? null,
      manifestPresent: Boolean(manifest),
      pageJsonFailed: manifest?.pages?.failed ?? null,
      sourceFailed: manifest?.pages?.sourceFailed ?? null
    },
    source: {
      available: Boolean(sourceRoot),
      vfsRoots: vfsRoots.length,
      appPages: appPages.length,
      platformPages: platformPages.length,
      resolved: resolved.length,
      unresolved: unresolved.map((page) => page.url),
      multiMatch: multiMatch.map((page) => ({ url: page.url, files: page.sourceFiles })),
      fluxTwinPages: fluxTwins.length
    },
    roleExposure,
    model: {
      available: model.available,
      mapped: mapped.length,
      unmapped: unmapped.length,
      unmappedGroups: countBy(unmapped, (page) => page.pageName),
      moduleAliases: Object.fromEntries([...moduleAliases].sort()),
      moduleAliasConflicts,
      moduleMismatches: moduleMismatches.map((page) => ({
        url: page.url,
        pageName: page.pageName,
        urlModule: page.urlModule,
        urlModuleName: page.urlModuleName,
        entityModule: page.entityModule,
        entityModuleName: page.entityModuleName,
        entity: page.entity
      }))
    },
    i18n: {
      pagesCompared: i18nPages.length,
      totals: i18nTotals,
      pages: i18nPages,
      readErrors: i18nReadErrors
    },
    orm: {
      available: orm.available,
      entities: orm.entities.size,
      mappedPages: ormMapped.length,
      unmappedPages: mapped.length - ormMapped.length
    },
    pageSourceFailures: sourceFailures.map((page) => ({
      url: page.url,
      error: page.sourceError,
      sourceFiles: page.sourceFiles,
      // Source-YAML fallback: the VFS file that would have produced this page.
      // KMS records the path; it does not parse YAML.
      sourceFallback: page.sourceFiles[0] ?? null
    })),
    pages
  };
}

export function renderMarkdown(report) {
  const lines = [
    '# Runtime capture analysis',
    '',
    `> Generated by \`${report.tool.name}\` ${report.tool.version} at ${report.generatedAt}. Machine workdir; regenerate instead of editing.`,
    '',
    '## Inputs',
    '',
    `- Capture: \`${report.inputs.captureDir}\``,
    `- Source root: ${report.inputs.sourceRoot ? `\`${report.inputs.sourceRoot}\`` : '_not provided_'}`,
    `- Model index: \`${report.inputs.modelDir}\``,
    `- ORM index: \`${report.inputs.ormDir}\``,
    '',
    '## Summary',
    '',
    '| Area | Result |',
    '| --- | --- |',
    `| Sitemap pages | ${report.source.appPages + report.source.platformPages} (${report.source.appPages} application, ${report.source.platformPages} platform) |`,
    `| Source resolved | ${report.source.resolved} / ${report.source.appPages}${report.source.available ? '' : ' (source root not provided)'} |`,
    `| .flux.yaml twins | ${report.source.fluxTwinPages} |`,
    `| Entity mapped | ${report.model.mapped} / ${report.pages.length} |`,
    `| ORM table mapped | ${report.orm.mappedPages} / ${report.model.mapped} |`,
    `| Module mismatches | ${report.model.moduleMismatches.length} |`,
    `| Page-source failures | ${report.pageSourceFailures.length} |`,
    `| Roles | ${report.roleExposure.available ? `${report.roleExposure.roleCount} over ${report.roleExposure.pageResources} page resources` : 'sitemap.json not in capture'} |`,
    `| i18n delta | ${report.i18n.pagesCompared} page(s) compared: ${report.i18n.totals.sourceOnly} source-only, ${report.i18n.totals.resolvedOnly} resolved-only, ${report.i18n.totals.changed} changed |`,
    '',
    '## Source resolution',
    ''
  ];

  if (!report.source.available) {
    lines.push('Source root not provided; resolution skipped.', '');
  } else if (report.source.unresolved.length === 0) {
    lines.push(`All ${report.source.appPages} application pages resolve to a source file under ${report.source.vfsRoots} VFS roots.`, '');
  } else {
    lines.push(`${report.source.unresolved.length} application pages have no source file:`, '');
    for (const url of report.source.unresolved.slice(0, 100)) lines.push(`- \`${url}\``);
    if (report.source.unresolved.length > 100) lines.push(`- ... ${report.source.unresolved.length - 100} more`);
    lines.push('');
  }
  if (report.source.multiMatch.length > 0) {
    lines.push('Multiple source matches:', '');
    for (const item of report.source.multiMatch) lines.push(`- \`${item.url}\`: ${item.files.join(', ')}`);
    lines.push('');
  }

  lines.push('## Role exposure', '');
  if (!report.roleExposure.available) {
    lines.push('`sitemap.json` is not part of this capture; role exposure skipped.', '');
  } else {
    lines.push(
      `- Page resources: ${report.roleExposure.pageResources}`,
      `- Distinct roles: ${report.roleExposure.roleCount}`,
      `- Pages with no roles: ${report.roleExposure.pagesWithNoRoles}`,
      `- Pages with no permissions: ${report.roleExposure.pagesWithNoPermissions}`
    );
    if (report.roleExposure.devProfileWarning) {
      lines.push(
        '',
        `> **devProfileMayDisableAuth**: ${report.roleExposure.devProfileWarning}.`,
        '> Empty permissions are a profile artifact, not an authorization conclusion.'
      );
    }
    lines.push('', '| Role | Pages |', '| --- | --- |');
    for (const [role, count] of Object.entries(report.roleExposure.roles)) lines.push(`| ${role} | ${count} |`);
    lines.push('');
  }

  lines.push('## i18n delta (resolved vs source)', '');
  lines.push(
    `- Pages compared: ${report.i18n.pagesCompared}`,
    `- Keys only in source: ${report.i18n.totals.sourceOnly}`,
    `- Keys only in resolved: ${report.i18n.totals.resolvedOnly}`,
    `- Changed values: ${report.i18n.totals.changed}`,
    `- Read errors: ${report.i18n.readErrors.length}`,
    ''
  );
  if (report.i18n.pages.length > 0) {
    lines.push('| Page | source-only | resolved-only | changed |', '| --- | --- | --- | --- |');
    for (const page of report.i18n.pages.slice(0, 40))
      lines.push(`| \`${page.url}\` | ${page.sourceOnly} | ${page.resolvedOnly} | ${page.changed} |`);
    if (report.i18n.pages.length > 40) lines.push(`| ... ${report.i18n.pages.length - 40} more | | | |`);
    lines.push('');
  }

  lines.push(
    '## Model mapping',
    '',
    `- Entity mapped: ${report.model.mapped}`,
    `- Entity unmapped: ${report.model.unmapped}`,
    `- Module aliases: ${Object.keys(report.model.moduleAliases).length} (${Object.entries(report.model.moduleAliases)
      .map(([short, name]) => `${short}->${name}`)
      .join(', ')})`,
    `- Module alias conflicts: ${report.model.moduleAliasConflicts.length}`,
    '',
    'Top unmapped page names:',
    ''
  );
  for (const [name, count] of Object.entries(report.model.unmappedGroups).slice(0, 20)) {
    lines.push(`- \`${name}\`: ${count}`);
  }
  lines.push('');

  if (report.model.moduleAliasConflicts.length > 0) {
    lines.push('## Module alias conflicts', '', '| Short code | First | Second |', '| --- | --- | --- |');
    for (const conflict of report.model.moduleAliasConflicts)
      lines.push(`| \`${conflict.short}\` | ${conflict.first} | ${conflict.second} |`);
    lines.push('');
  }

  if (report.model.moduleMismatches.length > 0) {
    lines.push('## Module mismatches', '', '| Page | URL module | Entity module | Entity |', '| --- | --- | --- | --- |');
    for (const item of report.model.moduleMismatches) {
      lines.push(
        `| \`${item.pageName}\` | ${item.urlModuleName ?? item.urlModule} | ${item.entityModuleName ?? item.entityModule} | \`${item.entity}\` |`
      );
    }
    lines.push('');
  }

  if (report.pageSourceFailures.length > 0) {
    lines.push('## Page-source failures', '', '| Page | Error | Source file |', '| --- | --- | --- |');
    for (const item of report.pageSourceFailures) {
      lines.push(`| \`${item.url}\` | ${item.error ?? ''} | ${item.sourceFiles.map((f) => `\`${f}\``).join('<br>') || '_not found_'} |`);
    }
    lines.push('');
  }

  lines.push(
    '## Limits',
    '',
    '- Source resolution only proves that a file exists; it does not compile or render it.',
    '- Page names are matched to entities by the `bizObjToEntity` index; wizard/report/dashboard pages legitimately stay unmapped.',
    '- Platform pages (`nop/*`) are counted separately because their source lives in nop-entropy, not the application repo.',
    '- Role counts come from the sitemap of the running instance; empty permissions indicate the profile disabled auth checks, not that pages are unprotected.',
    '- The i18n delta compares literal leaf paths of resolved and source page models; keys are never resolved heuristically.',
    '- Page-source failures carry a source-YAML fallback path only; KMS does not parse the YAML.',
    ''
  );
  return lines.join('\n');
}

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (!arg.startsWith('--')) throw new UsageError(`unexpected argument: ${arg}`);
    const eq = arg.indexOf('=');
    let key;
    let value;
    if (eq >= 0) {
      key = arg.slice(2, eq);
      value = arg.slice(eq + 1);
    } else {
      key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        value = next;
        i++;
      } else {
        value = true;
      }
    }
    out[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  return out;
}

export function run(opts) {
  const captureDir = path.resolve(String(opts.capture ?? 'analyzed/erp-runtime'));
  const outputDir = path.resolve(String(opts.output ?? captureDir));
  const report = analyzeCapture({
    captureDir,
    sourceRoot: opts.sourceRoot ? String(opts.sourceRoot) : null,
    modelDir: String(opts.modelDir ?? 'analyzed/erp-model'),
    ormDir: String(opts.ormDir ?? 'analyzed/erp-orm')
  });

  fs.mkdirSync(outputDir, { recursive: true });
  // Derived artifacts follow the same secret contract as the capture they read.
  writeSecureJson(path.join(outputDir, 'runtime-analysis.json'), report, null, {
    name: 'runtime-analysis.json',
    onQuarantine: 'throw'
  });
  const markdown = renderMarkdown(report) + '\n';
  assertNoSecretShapes(markdown, 'runtime-analysis.md');
  fs.writeFileSync(path.join(outputDir, 'runtime-analysis.md'), markdown);
  return { report, outputDir };
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log('See the header of tools/analyze-runtime.mjs for usage.');
    return 0;
  }
  const { report, outputDir } = run(opts);
  console.log(
    `analyze-runtime: ${report.source.resolved}/${report.source.appPages} app pages resolved, ` +
      `${report.model.mapped}/${report.pages.length} entity-mapped, ${report.pageSourceFailures.length} source failures -> ${outputDir}`
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error?.stack ?? String(error));
      process.exitCode = error?.exitCode ?? 1;
    });
}
