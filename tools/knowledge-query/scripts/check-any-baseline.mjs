// `any` ratchet (adapted from nop-chaos-flux scripts/audit/find-as-any-casts.mjs).
// eslint's no-explicit-any / no-unsafe-* family is OFF in eslint.config.js for
// legacy code; this gate replaces it: the registered counts in
// scripts/baselines/any-baseline.json may only go DOWN. Growth fails the gate —
// fix the new `any` or re-register consciously with --update-baselines --reason.
//
// Pinned counting rule (do not change without re-registering baselines):
//   roots      = src/**/*.ts + top-level entries + tests/**/*.ts (walk, node_modules excluded)
//   asAny      = /\bas\s+any\b/g          (raw text, comment occurrences count — conservative)
//   anyAnn     = /:\s*any\b/g + /<\s*any\s*>/g + /\bas\s+any\b/g is NOT double-counted
//                (anyAnn only matches type positions `: any`, `: any[]` via /:\s*any\b/,
//                 and generics `<any>`)
//   testFiles  = paths containing `.test.` are counted under a separate key
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = path.join(rootDir, 'scripts', 'baselines', 'any-baseline.json');
const ENTRY_FILES = ['server.ts', 'index.ts', 'backfill-embeddings.ts', 'vecpack.ts'];
const SKIP_DIRS = new Set(['node_modules', 'index-data', 'public', '_tmp', '.git', 'dist']);

const PATTERNS = {
  asAny: /\bas\s+any\b/g,
  anyAnnotation: /:\s*any\b/g,
  anyGeneric: /<\s*any\s*>/g,
};

async function collect(dir, out) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await collect(path.join(dir, entry.name), out);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(path.join(dir, entry.name));
    }
  }
}

async function countFile(filePath) {
  const content = await readFile(filePath, 'utf8');
  const counts = { asAny: 0, anyAnnotation: 0, anyGeneric: 0 };
  for (const [key, pattern] of Object.entries(PATTERNS)) {
    counts[key] += (content.match(pattern) ?? []).length;
  }
  return counts;
}

async function scan() {
  const files = [];
  await collect(path.join(rootDir, 'src'), files);
  for (const name of ENTRY_FILES) {
    const st = await readFile(path.join(rootDir, name)).catch(() => null);
    if (st !== null) files.push(path.join(rootDir, name));
  }
  await collect(path.join(rootDir, 'tests'), files);

  const total = { asAny: 0, anyAnnotation: 0, anyGeneric: 0 };
  const testTotal = { asAny: 0, anyAnnotation: 0, anyGeneric: 0 };
  for (const file of files) {
    const counts = await countFile(file);
    const isTest = file.includes('.test.');
    for (const key of Object.keys(total)) {
      total[key] += counts[key];
      if (isTest) testTotal[key] += counts[key];
    }
  }
  return { total, testTotal, scannedFiles: files.length };
}

function formatCounts(c) {
  return `asAny=${c.asAny} anyAnnotation=${c.anyAnnotation} anyGeneric=${c.anyGeneric}`;
}

async function main() {
  const update = process.argv.includes('--update-baselines');
  const reasonIndex = process.argv.indexOf('--reason');
  const reason = reasonIndex >= 0 ? process.argv[reasonIndex + 1] : null;

  const current = await scan();

  if (update) {
    const payload = {
      rule: 'pinned: roots=src+entries+tests, asAny=/\\bas\\s+any\\b/g, anyAnnotation=/:\\s*any\\b/g, anyGeneric=/<\\s*any\\s*>/g, comments count (conservative)',
      registeredAt: new Date().toISOString().slice(0, 10),
      reason: reason ?? 'unspecified re-registration',
      counts: current.total,
      testCounts: current.testTotal,
      scannedFiles: current.scannedFiles,
    };
    await writeFile(baselinePath, JSON.stringify(payload, null, 2) + '\n');
    console.log(
      `[check-any-baseline] RE-REGISTERED ${formatCounts(current.total)} (tests: ${formatCounts(current.testTotal)}) — reason: ${payload.reason}`,
    );
    return;
  }

  let baseline;
  try {
    baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
  } catch {
    console.error(`[check-any-baseline] missing ${path.relative(rootDir, baselinePath)}`);
    console.error(
      '  register once: pnpm run check:any-baseline:update -- --reason "<why baseline is valid>"',
    );
    process.exit(1);
  }

  const failures = [];
  for (const key of Object.keys(PATTERNS)) {
    const allowed = baseline.counts[key] ?? 0;
    const actual = current.total[key];
    if (actual > allowed) {
      failures.push(`${key}: ${actual} > registered ${allowed} (+${actual - allowed})`);
    }
  }

  if (failures.length > 0) {
    console.error(
      '[check-any-baseline] FAIL — `any` usage grew (registered counts may only go DOWN):',
    );
    for (const line of failures) console.error(`  - ${line}`);
    console.error('  fix: replace `any` with a concrete type/unknown; or re-register consciously:');
    console.error('  pnpm run check:any-baseline:update -- --reason "<decision reference>"');
    process.exit(1);
  }

  console.log(
    `[check-any-baseline] ok: ${formatCounts(current.total)} within registered ${formatCounts(baseline.counts)} (scanned ${current.scannedFiles} files)`,
  );
}

main().catch((error) => {
  console.error('[check-any-baseline] error:', error);
  process.exit(1);
});
