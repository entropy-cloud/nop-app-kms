#!/usr/bin/env node
/**
 * compare-runtime.mjs - diff two runtime capture workdirs produced by ingest-runtime.mjs.
 *
 * Compares page inventory, per-page sha256 (rendered and unresolved source), capture
 * status, sitemap page resources and NopActuator availability. Read-only.
 *
 * CLI:
 *   node tools/compare-runtime.mjs --baseline <dir> [--current <dir>] [--output <dir>]
 *
 * Defaults: --current analyzed/erp-runtime, --output <current>.
 * Exit codes: 0 no differences; 1 differences; 2 usage/input error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeSecureJson, assertNoSecretShapes } from './secret-scan.mjs';

export const TOOL = { name: 'compare-runtime', version: '1.0.0' };
const MAX_LIST = 100;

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

export function loadCapture(dir) {
  const captureDir = path.resolve(dir);
  const summaryFile = path.join(captureDir, 'sitemap-summary.json');
  if (!exists(summaryFile)) throw new UsageError(`missing ${summaryFile}`);
  const summary = readJson(summaryFile);
  const manifestFile = path.join(captureDir, 'manifest.json');
  const manifest = exists(manifestFile) ? readJson(manifestFile) : null;
  const files = new Map();
  if (manifest) {
    // The manifest is the authoritative captured set: sitemap resources that were
    // skipped (e.g. --limit) must not look like pages with a missing status.
    for (const file of manifest.files ?? []) files.set(file.url, file);
  } else {
    for (const resource of summary.resources ?? []) files.set(resource.url, { url: resource.url, ...resource });
  }
  return { dir: captureDir, summary, manifest, files };
}

const resourceKey = (resource) => resource.id ?? resource.url;
const resourceShape = (resource) =>
  JSON.stringify({
    url: resource.url ?? null,
    displayName: resource.displayName ?? null,
    component: resource.component ?? null,
    resourceType: resource.resourceType ?? null,
    modulePath: resource.modulePath ?? null,
    hidden: resource.hidden ?? null,
    orderNo: resource.orderNo ?? null
  });

export function compareCaptures(baseline, current) {
  const added = [];
  const removed = [];
  const changed = [];
  const statusChanged = [];
  let shaComparable = 0;

  for (const [url, file] of current.files) {
    const old = baseline.files.get(url);
    if (!old) {
      added.push({ url, status: file.status ?? null, sourceStatus: file.sourceStatus ?? null });
      continue;
    }
    const pageChanged = old.sha256 && file.sha256 && old.sha256 !== file.sha256;
    const sourceChanged = old.sourceSha256 && file.sourceSha256 && old.sourceSha256 !== file.sourceSha256;
    if (old.sha256 && file.sha256) shaComparable++;
    if (pageChanged || sourceChanged) {
      changed.push({
        url,
        pageChanged,
        sourceChanged,
        bytesBefore: old.bytes ?? null,
        bytesAfter: file.bytes ?? null,
        sourceStatusBefore: old.sourceStatus ?? null,
        sourceStatusAfter: file.sourceStatus ?? null
      });
    }
    if ((old.status ?? null) !== (file.status ?? null) || (old.sourceStatus ?? null) !== (file.sourceStatus ?? null)) {
      statusChanged.push({
        url,
        statusBefore: old.status ?? null,
        statusAfter: file.status ?? null,
        sourceStatusBefore: old.sourceStatus ?? null,
        sourceStatusAfter: file.sourceStatus ?? null
      });
    }
  }
  for (const url of baseline.files.keys()) {
    if (!current.files.has(url)) removed.push({ url });
  }

  const oldResources = new Map((baseline.summary.resources ?? []).map((r) => [resourceKey(r), r]));
  const newResources = new Map((current.summary.resources ?? []).map((r) => [resourceKey(r), r]));
  const sitemapAdded = [];
  const sitemapRemoved = [];
  const sitemapChanged = [];
  for (const [key, resource] of newResources) {
    const old = oldResources.get(key);
    if (!old) sitemapAdded.push({ key, url: resource.url ?? null });
    else if (resourceShape(old) !== resourceShape(resource)) sitemapChanged.push({ key, url: resource.url ?? null });
  }
  for (const [key, resource] of oldResources) {
    if (!newResources.has(key)) sitemapRemoved.push({ key, url: resource.url ?? null });
  }

  const baselineActuator = baseline.manifest?.actuator ?? null;
  const currentActuator = current.manifest?.actuator ?? null;

  return {
    tool: TOOL,
    generatedAt: new Date().toISOString(),
    inputs: { baseline: baseline.dir, current: current.dir },
    summary: {
      pagesBefore: baseline.files.size,
      pagesAfter: current.files.size,
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      statusChanged: statusChanged.length,
      shaComparable,
      sitemapAdded: sitemapAdded.length,
      sitemapRemoved: sitemapRemoved.length,
      sitemapChanged: sitemapChanged.length,
      hasDifferences:
        added.length + removed.length + changed.length + statusChanged.length +
          sitemapAdded.length + sitemapRemoved.length + sitemapChanged.length >
        0
    },
    pages: { added, removed, changed, statusChanged },
    sitemap: {
      nodesBefore: baseline.summary.nodeCount ?? null,
      nodesAfter: current.summary.nodeCount ?? null,
      added: sitemapAdded,
      removed: sitemapRemoved,
      changed: sitemapChanged
    },
    actuator: {
      availableBefore: baselineActuator?.available ?? null,
      availableAfter: currentActuator?.available ?? null
    }
  };
}

const list = (items, render) => {
  const out = [];
  for (const item of items.slice(0, MAX_LIST)) out.push(render(item));
  if (items.length > MAX_LIST) out.push(`- ... ${items.length - MAX_LIST} more`);
  return out;
};

export function renderMarkdown(diff) {
  const lines = [
    '# Runtime capture diff',
    '',
    `> Generated by \`${diff.tool.name}\` ${diff.tool.version} at ${diff.generatedAt}.`,
    '',
    `- Baseline: \`${diff.inputs.baseline}\``,
    `- Current: \`${diff.inputs.current}\``,
    '',
    '## Summary',
    '',
    '| Area | Result |',
    '| --- | --- |',
    `| Pages before / after | ${diff.summary.pagesBefore} / ${diff.summary.pagesAfter} |`,
    `| Added pages | ${diff.summary.added} |`,
    `| Removed pages | ${diff.summary.removed} |`,
    `| Changed pages (sha) | ${diff.summary.changed} |`,
    `| Status changes | ${diff.summary.statusChanged} |`,
    `| Sitemap added / removed / changed | ${diff.summary.sitemapAdded} / ${diff.summary.sitemapRemoved} / ${diff.summary.sitemapChanged} |`,
    `| Actuator available before / after | ${diff.actuator.availableBefore} / ${diff.actuator.availableAfter} |`,
    ''
  ];

  if (diff.pages.added.length > 0) {
    lines.push('## Added pages', '', ...list(diff.pages.added, (p) => `- \`${p.url}\``), '');
  }
  if (diff.pages.removed.length > 0) {
    lines.push('## Removed pages', '', ...list(diff.pages.removed, (p) => `- \`${p.url}\``), '');
  }
  if (diff.pages.changed.length > 0) {
    lines.push(
      '## Changed pages',
      '',
      '| Page | Page | Source | Bytes | Source status |',
      '| --- | --- | --- | --- | --- |',
      ...list(diff.pages.changed, (p) =>
        `| \`${p.url}\` | ${p.pageChanged ? 'changed' : '-'} | ${p.sourceChanged ? 'changed' : '-'} | ${p.bytesBefore} → ${p.bytesAfter} | ${p.sourceStatusBefore} → ${p.sourceStatusAfter} |`
      ),
      ''
    );
  }
  if (diff.pages.statusChanged.length > 0) {
    lines.push(
      '## Status changes',
      '',
      '| Page | Page status | Source status |',
      '| --- | --- | --- |',
      ...list(diff.pages.statusChanged, (p) =>
        `| \`${p.url}\` | ${p.statusBefore} → ${p.statusAfter} | ${p.sourceStatusBefore} → ${p.sourceStatusAfter} |`
      ),
      ''
    );
  }
  if (diff.sitemap.added.length + diff.sitemap.removed.length + diff.sitemap.changed.length > 0) {
    lines.push(
      '## Sitemap resource changes',
      '',
      ...list(diff.sitemap.added, (r) => `- added \`${r.url ?? r.key}\``),
      ...list(diff.sitemap.removed, (r) => `- removed \`${r.url ?? r.key}\``),
      ...list(diff.sitemap.changed, (r) => `- changed \`${r.url ?? r.key}\``),
      ''
    );
  }
  if (!diff.summary.hasDifferences) lines.push('No differences.', '');

  lines.push(
    '## Limits',
    '',
    '- Changed pages require both captures to carry sha256; entries without a comparable hash are not asserted changed.',
    '- Page JSON is a runtime snapshot: generated ids or environment-specific values can change between captures even when the source is unchanged.',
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
  if (!opts.baseline) throw new UsageError('--baseline <dir> is required');
  const baseline = loadCapture(String(opts.baseline));
  const current = loadCapture(String(opts.current ?? 'analyzed/erp-runtime'));
  const outputDir = path.resolve(String(opts.output ?? current.dir));
  const diff = compareCaptures(baseline, current);
  fs.mkdirSync(outputDir, { recursive: true });
  // Derived artifacts follow the same secret contract as the capture they read.
  writeSecureJson(path.join(outputDir, 'runtime-diff.json'), diff, null, {
    name: 'runtime-diff.json',
    onQuarantine: 'throw'
  });
  const markdown = renderMarkdown(diff) + '\n';
  assertNoSecretShapes(markdown, 'runtime-diff.md');
  fs.writeFileSync(path.join(outputDir, 'runtime-diff.md'), markdown);
  return { diff, outputDir };
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log('See the header of tools/compare-runtime.mjs for usage.');
    return 0;
  }
  const { diff, outputDir } = run(opts);
  console.log(
    `compare-runtime: +${diff.summary.added} -${diff.summary.removed} ~${diff.summary.changed} ` +
      `(status ${diff.summary.statusChanged}, sitemap +${diff.summary.sitemapAdded} -${diff.summary.sitemapRemoved} ~${diff.summary.sitemapChanged}) -> ${outputDir}`
  );
  return diff.summary.hasDifferences ? 1 : 0;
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
