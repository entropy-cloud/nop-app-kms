#!/usr/bin/env node
// verify-bundle.mjs — re-hash every MANIFEST.json entry and fail on any drift, missing
// file, or unmanifested extra file. Run after copying the bundle to the target host
// (deploy/runbook.md §演练 step 2) so a truncated scp is caught before pnpm install.
//
// Usage: node scripts/verify-bundle.mjs --bundle <dir>

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const i = argv.indexOf('--bundle');
const bundle = path.resolve(i >= 0 ? argv[i + 1] : '');
const manifestPath = path.join(bundle, 'MANIFEST.json');
if (!bundle || !existsSync(manifestPath)) {
  console.error('[verify-bundle] usage: verify-bundle.mjs --bundle <dir with MANIFEST.json>');
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const problems = [];
const seen = new Set(['MANIFEST.json']);
for (const entry of manifest.files) {
  const file = path.join(bundle, entry.path);
  seen.add(entry.path);
  if (!existsSync(file)) {
    problems.push(`missing: ${entry.path}`);
    continue;
  }
  const stats = statSync(file);
  if (stats.size !== entry.bytes)
    problems.push(`size drift: ${entry.path} (${stats.size} != ${entry.bytes})`);
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (hash !== entry.sha256) problems.push(`hash drift: ${entry.path}`);
}
const extras = [];
const walk = (dir, base = dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full);
    if (entry.isDirectory()) walk(full, base);
    else if (!seen.has(rel)) extras.push(rel);
  }
};
walk(bundle);
for (const extra of extras) problems.push(`unmanifested file: ${extra}`);

if (problems.length) {
  for (const p of problems) console.error(`[verify-bundle] ${p}`);
  console.error(
    `[verify-bundle] FAILED (${problems.length} problem(s), ${manifest.files.length} manifest entries)`,
  );
  process.exit(1);
}
console.log(`[verify-bundle] OK — ${manifest.files.length} files match MANIFEST.json (${bundle})`);
