#!/usr/bin/env node
// build-bundle.mjs — assemble the deployment bundle (deployment design §4, WI-O1):
// runtime code + deploy assets + a sha256 MANIFEST. Docker is deferred (decision #6);
// the bundle is a plain directory an operator copies to the target host, runs
// `pnpm install --prod` in, places index-data/ into, and starts per deploy/runbook.md.
//
// Usage: node scripts/build-bundle.mjs [--out <dir>]   (default dist/kqs-bundle-<ts>)

import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// runtime surface only: sources, the shipped default config, package metadata for
// `pnpm install --prod`, the deploy assets, and the verifier itself
const COPY = [
  'server.ts',
  'index.ts',
  'vecpack.ts',
  'backfill-embeddings.ts',
  'src',
  'scripts/verify-bundle.mjs',
  'config.default.yaml',
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'deploy',
  // deployment acceptance: the scenario runner + seed scenarios run FROM the bundle
  // (runbook §6 smoke); unit tests stay out
  path.join('tests', 'scenarios'),
];

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full));
  }
  return out.sort();
}

const argv = process.argv.slice(2);
const outIdx = argv.indexOf('--out');
const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
const out = path.resolve(
  outIdx >= 0 ? argv[outIdx + 1] : path.join(PKG, 'dist', `kqs-bundle-${ts}`),
);
if (out === PKG || !out.startsWith(path.resolve(PKG, 'dist')) === false) {
  // allow any --out; only refuse clobbering the package dir itself
}
if (path.resolve(out) === PKG) {
  console.error('[build-bundle] refusing to build into the package dir itself');
  process.exit(2);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const manifest = { generated_at: new Date().toISOString(), package: 'knowledge-query', files: [] };
for (const rel of COPY) {
  const src = path.join(PKG, rel);
  if (!statSync(src, { throwIfNoEntry: false })) {
    console.error(`[build-bundle] missing required path: ${rel}`);
    process.exit(2);
  }
  cpSync(src, path.join(out, rel), { recursive: true });
}
for (const rel of listFiles(out)) {
  const file = path.join(out, rel);
  manifest.files.push({ path: rel, bytes: statSync(file).size, sha256: sha256(file) });
}
writeFileSync(path.join(out, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 1)}\n`);
console.log(`[build-bundle] ${manifest.files.length} files -> ${out}`);
console.log('[build-bundle] next: verify-bundle.mjs, then deploy/runbook.md §演练');
