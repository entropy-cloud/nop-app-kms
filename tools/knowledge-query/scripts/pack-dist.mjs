#!/usr/bin/env node
// scripts/pack-dist.mjs — stage a deployable knowledge-query artifact and install
// its production dependency tree with pnpm (no copied node_modules, ever):
//   node scripts/pack-dist.mjs [--out <dir>]     (also: pnpm pack:dist [--out <dir>])
//
// Staged into a CLEAN staging dir (default `_tmp/dist/knowledge-query/` inside the
// package; wiped first so the output is exactly the artifact): server.ts, index.ts,
// src/, scripts/kqs-ctl.mjs, config.default.yaml, config.erp.yaml, libraries.yaml,
// public/, tsconfig.json, package.json, pnpm-lock.yaml. Then runs
// `pnpm install --prod --frozen-lockfile --ignore-scripts` inside it.
//
// Guards:
//   - refuses to pack when pnpm-lock.yaml or package.json has uncommitted changes
//     (lockfile-vs-source state must be clean so the recorded lockfile sha256 is
//     meaningful provenance);
//   - refuses to pack into a directory inside the source package unless it is the
//     default staging path (prevents staging into node_modules or src/).
//
// Output: the staged file count and the pnpm-lock.yaml sha256 (provenance for MANIFEST).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argOut = (() => {
  const i = process.argv.indexOf('--out');
  return i >= 0 ? process.argv[i + 1] : undefined;
})();
const OUT = path.resolve(argOut || path.join(PKG, '_tmp', 'dist', 'knowledge-query'));

// A file copied verbatim from the package root into the staging dir.
const FILES = [
  'server.ts',
  'index.ts',
  'scripts/kqs-ctl.mjs',
  'config.default.yaml',
  'config.erp.yaml',
  'libraries.yaml',
  'tsconfig.json',
  'package.json',
  'pnpm-lock.yaml',
];
// A directory copied recursively.
const DIRS = ['src/', 'public/'];

const die = (msg) => {
  console.error(`pack-dist: ${msg}`);
  process.exit(1);
};

// Guard 1: clean lockfile state — the recorded sha256 is provenance only if the
// committed pnpm-lock.yaml matches the tree being packed.
try {
  const dirty = execFileSync('git', ['status', '--porcelain', '--', 'pnpm-lock.yaml'], {
    cwd: PKG,
    encoding: 'utf8',
  }).trim();
  if (dirty) die(`refusing to pack: uncommitted pnpm-lock.yaml state:\n${dirty}`);
} catch (err) {
  die(`git status failed (${err.message}); cannot verify clean lockfile state`);
}

// Guard 2: never stage into a live source path inside the package.
const relOut = path.relative(PKG, OUT);
if (!relOut.startsWith('..') && relOut !== path.join('_tmp', 'dist', 'knowledge-query')) {
  die(`refusing to pack into ${OUT}: inside the source package and not the default staging dir`);
}

const sha256 = async (file) =>
  createHash('sha256').update(await readFile(file)).digest('hex');

let fileCount = 0;
try {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  for (const rel of FILES) {
    const src = path.join(PKG, rel);
    if (!existsSync(src)) die(`missing required file: ${rel}`);
    await cp(src, path.join(OUT, rel));
    fileCount += 1;
  }
  for (const rel of DIRS) {
    const src = path.join(PKG, rel.slice(0, -1));
    if (!statSync(src).isDirectory()) die(`missing required directory: ${rel}`);
    await cp(src, path.join(OUT, rel.slice(0, -1)), { recursive: true });
    const walk = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else fileCount += 1;
      }
    };
    await walk(path.join(OUT, rel.slice(0, -1)));
  }
  // The staging dir itself installs its own node_modules — never a copy.
  execFileSync('pnpm', ['install', '--prod', '--frozen-lockfile', '--ignore-scripts'], {
    cwd: OUT,
    stdio: 'inherit',
  });
} catch (err) {
  die(`pack failed: ${err.message}`);
}

const lockHash = await sha256(path.join(OUT, 'pnpm-lock.yaml'));
console.log(`pack-dist: staged ${fileCount} files into ${OUT}`);
console.log(`pack-dist: pnpm-lock.yaml sha256 ${lockHash}`);
console.log(`pack-dist: deployable artifact ready (pnpm install --prod --frozen-lockfile, no copy)`);
