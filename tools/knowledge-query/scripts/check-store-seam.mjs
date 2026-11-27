// Store seam gate (pinned inventory, pattern from check-any-baseline.mjs).
//
// The index adapter owns the only SQLite handle; `StorePort` (src/store.ts) is the
// language-neutral contract a second backend would implement. Until such a backend is
// configured, direct `.db.prepare` / `.db.exec` sites are an inventory, not an error —
// the seam must not gate unrelated work (design §7).
//
// Counting rule (do not change without re-registering the baseline):
//   roots = src/**/*.ts + top-level entries + tests/**/*.ts (walk, node_modules excluded)
//   minus  = src/store.ts (the adapter itself)
//   direct = /\.db\s*\.\s*(prepare|exec)\s*\(/g (raw text, comments count — conservative)
//   grouped by repo-relative file path, sorted; both prepare/exec tallied separately
//
// A second adapter is "configured" when any registry library has a storage.provider
// other than 'filesystem'. The gate fails ONLY in that case and only when the number
// of direct call sites is above the registered baseline.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = path.join(rootDir, 'scripts', 'baselines', 'store-seam-baseline.json');
const ENTRY_FILES = ['server.ts', 'index.ts', 'backfill-embeddings.ts', 'vecpack.ts'];
const SKIP_DIRS = new Set(['node_modules', 'index-data', 'public', '_tmp', '.git', 'dist']);
const ADAPTER_FILE = path.join(rootDir, 'src', 'store.ts');
const DIRECT_DB = /\.db\s*\.\s*(prepare|exec)\s*\(/g;

async function loadYaml(file) {
  const text = await readFile(file, 'utf8');
  return yaml.load(text);
}

async function collect(dir, out) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await collect(path.join(dir, entry.name), out);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(path.join(dir, entry.name));
    }
  }
}

/** Inventory of direct DB call sites outside the adapter, grouped by file. */
async function scan() {
  const files = [];
  await collect(path.join(rootDir, 'src'), files);
  for (const name of ENTRY_FILES) {
    const file = path.join(rootDir, name);
    const st = await readFile(file).catch(() => null);
    if (st !== null) files.push(file);
  }
  await collect(path.join(rootDir, 'tests'), files);

  const byFile = {};
  let prepare = 0;
  let exec = 0;
  let scannedFiles = 0;
  for (const file of files.sort()) {
    if (file === ADAPTER_FILE) continue;
    scannedFiles += 1;
    const content = await readFile(file, 'utf8');
    const counts = { prepare: 0, exec: 0, total: 0 };
    for (const match of content.matchAll(DIRECT_DB)) {
      counts[match[1]] += 1;
      counts.total += 1;
    }
    prepare += counts.prepare;
    exec += counts.exec;
    if (counts.total) byFile[path.relative(rootDir, file).split(path.sep).join('/')] = counts;
  }
  return {
    byFile,
    counts: { prepare, exec, total: prepare + exec },
    scannedFiles,
  };
}

/** Registry libraries in force: config.libraries (default + optional user config),
 *  otherwise the built-in single filesystem library. */
async function configuredLibraries(argv) {
  const configIndex = argv.indexOf('--config');
  const explicit = configIndex >= 0 ? argv[configIndex + 1] : null;
  const configPath = explicit ?? process.env.KQS_CONFIG ?? null;
  const defaults = (await loadYaml(path.join(rootDir, 'config.default.yaml'))) ?? {};
  let user = {};
  if (configPath) user = (await loadYaml(path.resolve(configPath))) ?? {};
  const registryPath = user.libraries ?? defaults.libraries ?? null;
  if (!registryPath) {
    return {
      source: 'built-in default registry (filesystem)',
      libraries: [{ id: 'default', provider: 'filesystem' }],
    };
  }
  const file = path.isAbsolute(String(registryPath))
    ? String(registryPath)
    : path.resolve(rootDir, String(registryPath));
  const doc = (await loadYaml(file)) ?? {};
  const libraries = Array.isArray(doc.libraries)
    ? doc.libraries.map((entry) => ({
        id: String(entry?.id ?? '?'),
        provider: String(entry?.storage?.provider ?? 'filesystem'),
      }))
    : [];
  return { source: path.relative(rootDir, file), libraries };
}

function formatCounts(c) {
  return `prepare=${c.prepare} exec=${c.exec} total=${c.total}`;
}

async function main() {
  const argv = process.argv.slice(2);
  const update = argv.includes('--update-baselines');
  const reasonIndex = argv.indexOf('--reason');
  const reason = reasonIndex >= 0 ? argv[reasonIndex + 1] : null;
  const current = await scan();
  const registry = await configuredLibraries(argv);
  const secondAdapters = registry.libraries.filter((lib) => lib.provider !== 'filesystem');

  if (update) {
    const payload = {
      rule: 'pinned: roots=src+entries+tests minus src/store.ts, directDb=/\\.db\\s*\\.\\s*(prepare|exec)\\s*\\(/g, grouped by file (sorted)',
      registeredAt: new Date().toISOString().slice(0, 10),
      reason: reason ?? 'unspecified re-registration',
      counts: current.counts,
      byFile: current.byFile,
      scannedFiles: current.scannedFiles,
    };
    await writeFile(baselinePath, JSON.stringify(payload, null, 2) + '\n');
    console.log(
      `[check-store-seam] RE-REGISTERED ${formatCounts(current.counts)} across ${Object.keys(current.byFile).length} file(s) — reason: ${payload.reason}`,
    );
    return;
  }

  console.log('[check-store-seam] direct .db.prepare/.db.exec sites outside src/store.ts:');
  const names = Object.keys(current.byFile).sort();
  if (!names.length) console.log('  (none)');
  for (const name of names) {
    const c = current.byFile[name];
    console.log(`  ${name}: ${formatCounts(c)}`);
  }
  console.log(
    `[check-store-seam] total ${formatCounts(current.counts)} in ${current.scannedFiles} scanned file(s)`,
  );
  console.log(
    secondAdapters.length
      ? `[check-store-seam] second adapter configured (${registry.source}): ${secondAdapters.map((l) => `${l.id}=${l.provider}`).join(', ')}`
      : `[check-store-seam] no second adapter configured (${registry.source}); inventory is informational`,
  );

  let baseline;
  try {
    baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
  } catch {
    console.error(`[check-store-seam] missing ${path.relative(rootDir, baselinePath)}`);
    console.error(
      '  register once: pnpm run check:store-seam:update -- --reason "<why baseline is valid>"',
    );
    process.exit(1);
  }

  if (!secondAdapters.length || current.counts.total <= (baseline.counts?.total ?? 0)) {
    console.log(
      `[check-store-seam] ok: ${current.counts.total} direct site(s) (registered ${baseline.counts?.total ?? 0})`,
    );
    return;
  }

  console.error(
    `[check-store-seam] FAIL — a second storage adapter is configured but direct DB sites grew (${current.counts.total} > registered ${baseline.counts.total}):`,
  );
  for (const name of names) {
    const grew = (current.byFile[name].total ?? 0) - (baseline.byFile?.[name]?.total ?? 0);
    if (grew > 0) console.error(`  - ${name}: +${grew}`);
  }
  console.error('  fix: move the new direct SQL behind StorePort, or re-register deliberately:');
  console.error('  pnpm run check:store-seam:update -- --reason "<decision reference>"');
  process.exit(1);
}

main().catch((error) => {
  console.error('[check-store-seam] error:', error);
  process.exit(1);
});
