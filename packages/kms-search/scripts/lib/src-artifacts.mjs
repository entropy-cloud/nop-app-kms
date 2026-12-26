// scripts/lib/src-artifacts.mjs — shared scan/clean for stray build artifacts next to TS
// sources. tsc runs with noEmit (native type-stripping), so any emitted `.js`/`.d.ts`
// beside a `.ts` means a tool wrote compiled output by accident.
import { readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const ARTIFACT_EXTENSIONS = ['.d.ts.map', '.d.ts', '.js.map', '.js'];
const ROOT_ALLOWLIST = new Set(['eslint.config.js']);

async function walk(dir, rel, out) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const entryRel = `${rel}/${entry.name}`;
    if (entry.isDirectory()) await walk(join(dir, entry.name), entryRel, out);
    else if (entry.isFile() && ARTIFACT_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      out.push(entryRel);
    }
  }
}

// Relative paths of artifacts: everything under src/, plus root-level strays
// (eslint.config.js is the one allowlisted root `.js` source).
export async function listArtifacts(rootDir = PACKAGE_ROOT) {
  const out = [];
  const srcDir = join(rootDir, 'src');
  const srcStat = await stat(srcDir).catch(() => null);
  if (srcStat?.isDirectory()) await walk(srcDir, 'src', out);

  for (const name of await readdir(rootDir)) {
    if (name === 'src' || name === 'node_modules' || name === '.git') continue;
    if (ROOT_ALLOWLIST.has(name)) continue;
    if (ARTIFACT_EXTENSIONS.some((ext) => name.endsWith(ext))) {
      const st = await stat(join(rootDir, name));
      if (st.isFile()) out.push(name);
    }
  }
  return out;
}

// `fix: false` reports and sets a failing exit code; `fix: true` deletes the artifacts.
export async function runArtifactCheck({ fix = false } = {}) {
  const artifacts = await listArtifacts();
  if (fix) {
    for (const rel of artifacts) await rm(join(PACKAGE_ROOT, rel), { force: true });
    console.log(`[clean-src-artifacts] removed ${artifacts.length} generated file(s)`);
    return;
  }
  if (artifacts.length > 0) {
    console.error('[verify-no-src-artifacts] build artifacts found next to sources:');
    for (const artifact of artifacts) console.error(`  - ${artifact}`);
    console.error('  (tsc runs with noEmit; delete them — `pnpm run check:src-artifacts:fix`)');
    process.exitCode = 1;
    return;
  }
  console.log('[verify-no-src-artifacts] clean: no build artifacts beside sources');
}
