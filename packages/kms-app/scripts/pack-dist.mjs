#!/usr/bin/env node
// scripts/pack-dist.mjs — M2-WI3 Phase 1: the WORKSPACE-level pack:dist.
//
//   node packages/kms-app/scripts/pack-dist.mjs [--out <dir>]
//   (also: pnpm pack:dist [--out <dir>] from the workspace root)
//
// Produces the self-contained single-app deployment artifact:
//
//   <out>/
//     MANIFEST.md              provenance (commit, lockfile sha256s, layout, adjudications)
//     bin/kms                  single control face (same script as the repo's bin/kms;
//                              resolves the deployed layout <dist>/kms-app itself)
//     bin/kq                   kq launcher: `kq index ...` → packages/kms-search/index.ts,
//                              `kq search ...` → the unified local CLI (bin/kms search)
//     bin/client.mjs           pipeline client (packages/kms-ingest/client.mjs)
//     bin/ingest-pipeline      tools/ingest-pipeline cli.mjs (worker chain entry)
//     bin/nop-cli              rendered from packages/kms-ingest/deploy/nop-cli-launcher.tpl
//     kms-app/                 the app tree in workspace-relative shape, so every
//                              REPO_ROOT-class resolver (../../ from a package) lands here:
//       packages/kms-app/       server.mjs + cli.mjs (the unified entry + local CLI)
//       packages/kms-ingest/    zero-dependency ingest service + client + deploy chain
//       packages/kms-search/    search service source + console assets + pnpm-installed prod deps
//       tools/ingest-pipeline/  the ingest pipeline (own prod deps pnpm-installed)
//
// Dependency policy (WI1 ruling preserved): sharedWorkspaceLockfile stays FALSE.
// Each install-carrying package (kms-search, tools/ingest-pipeline) stages its own
// package.json + pnpm-lock.yaml and runs `pnpm install --prod --frozen-lockfile
// --ignore-scripts` INSIDE the staging dir — pnpm resolves from the lockfile, no
// node_modules is ever copied from the repo.
//
// Guards:
//   - refuses to pack when a staged package's pnpm-lock.yaml or package.json has
//     uncommitted git state (lockfile sha256 provenance must be meaningful);
//   - never stages a symlink (nothing can point back into the repo tree).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REPO_BIN = join(WS_ROOT, 'bin');

const argOut = (() => {
  const i = process.argv.indexOf('--out');
  return i >= 0 ? process.argv[i + 1] : undefined;
})();
const OUT = resolve(argOut || join(WS_ROOT, '_tmp', 'dist', 'nop-app-kms'));
const APP = join(OUT, 'kms-app');

// Per-package staging manifest: FILES copied verbatim, DIRS copied recursively,
// EXTRA copied as individual files under their existing relative path.
const STAGE = [
  {
    pkg: 'packages/kms-app',
    files: ['server.mjs', 'cli.mjs', 'query.html', 'package.json'],
    dirs: [],
    extra: [],
  },
  {
    pkg: 'packages/kms-ingest',
    files: ['server.mjs', 'client.mjs', 'config.default.json', 'package.json'],
    dirs: ['src/', 'deploy/'],
    extra: ['tests/fixtures/fake-ingest.mjs'],
  },
  {
    pkg: 'packages/kms-search',
    files: [
      'server.ts',
      'index.ts',
      'config.default.yaml',
      'config.erp.yaml',
      'libraries.yaml',
      'tsconfig.json',
      'package.json',
      'pnpm-lock.yaml',
    ],
    dirs: ['src/', 'public/'],
    extra: [],
  },
  {
    pkg: 'tools/ingest-pipeline',
    files: [
      'cli.mjs',
      'batch.mjs',
      'query.mjs',
      'config.default.yaml',
      'config.batch.yaml',
      'package.json',
      'pnpm-lock.yaml',
    ],
    dirs: ['src/', 'lib/', 'prompts/'],
    extra: [],
  },
];

// Packages that carry runtime deps and get their own prod install in the staging dir.
const INSTALL_PKGS = ['packages/kms-search', 'tools/ingest-pipeline'];

// Bin launchers produced into <out>/bin. Same names as the pre-swap call surface
// (kq / client.mjs / ingest cli / nop-cli), `kms` as the only control face.
const BIN_LAUNCHERS = ['kms', 'kq', 'client.mjs', 'ingest-pipeline', 'nop-cli'];

const die = (msg) => {
  console.error(`pack-dist: ${msg}`);
  process.exit(1);
};

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

// Guard: clean lockfile/manifest state for every staged package — the recorded
// sha256 is provenance only if it matches the committed tree.
for (const { pkg } of STAGE) {
  for (const rel of ['package.json', ...(INSTALL_PKGS.includes(pkg) ? ['pnpm-lock.yaml'] : [])]) {
    const file = join(WS_ROOT, pkg, rel);
    if (!existsSync(file)) continue;
    const dirty = execFileSync('git', ['status', '--porcelain', '--', join(pkg, rel)], {
      cwd: WS_ROOT,
      encoding: 'utf8',
    }).trim();
    if (dirty) die(`refusing to pack: uncommitted ${pkg}/${rel}:\n${dirty}`);
  }
}

const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: WS_ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
})();

let fileCount = 0;
const staged = [];
rmSync(OUT, { recursive: true, force: true });
mkdirSync(APP, { recursive: true });
mkdirSync(join(OUT, 'bin'), { recursive: true });

const walkCount = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue; // counted via install, not staging
      walkCount(full);
    } else fileCount += 1;
  }
};

for (const { pkg, files, dirs, extra } of STAGE) {
  const target = join(APP, pkg);
  for (const rel of [...files, ...extra]) {
    const src = join(WS_ROOT, pkg, rel);
    if (!existsSync(src)) die(`missing required file: ${pkg}/${rel}`);
    mkdirSync(dirname(join(target, rel)), { recursive: true });
    cpSync(src, join(target, rel));
    staged.push(join(pkg, rel));
    fileCount += 1;
  }
  for (const rel of dirs) {
    const src = join(WS_ROOT, pkg, rel.slice(0, -1));
    if (!statSync(src).isDirectory()) die(`missing required directory: ${pkg}/${rel}`);
    cpSync(src, join(target, rel.slice(0, -1)), { recursive: true, verbatimSymlinks: false });
    walkCount(target);
    staged.push(pkg + rel);
  }
}

// Deps: pnpm installs INSIDE each staged package from its own frozen lockfile.
// Never a node_modules copy; the workspace per-package lockfiles (WI1 ruling)
// are reused verbatim, no re-resolution.
for (const pkg of INSTALL_PKGS) {
  execFileSync('pnpm', ['install', '--prod', '--frozen-lockfile', '--ignore-scripts'], {
    cwd: join(APP, pkg),
    stdio: 'inherit',
  });
}

// ---- bin launchers ----

// kms: the same launcher as the repo's — it detects the deployed layout itself.
cpSync(join(REPO_BIN, 'kms'), join(OUT, 'bin', 'kms'));

const launcher = (name, body) => {
  const file = join(OUT, 'bin', name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
};

launcher(
  'kq',
  `#!/usr/bin/env node
// bin/kq — knowledge-query launcher (deployed form).
//   kq index [args...]   → packages/kms-search/index.ts (the indexer itself)
//   kq search [args...]  → the unified local CLI (bin/kms search)
// Bench/internal scripts (ablation-bench, capacity-bench, ingest-state-machine-chain)
// are repo-internal by triage (M2-WI3 Phase 1) and are not product CLIs.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const ws = join(here, '..', 'kms-app');
const [cmd, ...rest] = process.argv.slice(2);
const forward = (entry, args) =>
  spawnSync(process.execPath, [entry, ...args], { stdio: 'inherit', env: process.env }).status ?? 1;
if (cmd === 'index') process.exitCode = forward(join(ws, 'packages', 'kms-search', 'index.ts'), rest);
else if (cmd === 'search') process.exitCode = forward(join(here, 'kms'), ['search', ...rest]);
else {
  process.stderr.write('kq: usage: kq index [args...] | kq search [args...]\\n');
  process.exitCode = 2;
}
`,
);

launcher(
  'client.mjs',
  `#!/usr/bin/env node
// bin/client.mjs — the pipeline agent client (packages/kms-ingest/client.mjs).
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const result = spawnSync(process.execPath, [join(here, '..', 'kms-app', 'packages', 'kms-ingest', 'client.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });
process.exitCode = result.status ?? 1;
`,
);

launcher(
  'ingest-pipeline',
  `#!/usr/bin/env node
// bin/ingest-pipeline — the ingest pipeline CLI (tools/ingest-pipeline/cli.mjs).
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const result = spawnSync(process.execPath, [join(here, '..', 'kms-app', 'tools', 'ingest-pipeline', 'cli.mjs'), ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });
process.exitCode = result.status ?? 1;
`,
);

// nop-cli: render the pinned launcher template; the jar path stays operator-
// overridable (NOP_CLI_JAR env) with the machine-level default install target.
{
  const tpl = readFileSync(join(WS_ROOT, 'packages', 'kms-ingest', 'deploy', 'nop-cli-launcher.tpl'), 'utf8');
  const rendered = tpl.replace('{{NOP_CLI_JAR_PATH}}', '$HOME/.nop/cli/nop-cli.jar');
  launcher('nop-cli', rendered);
}

for (const name of BIN_LAUNCHERS) chmodSync(join(OUT, 'bin', name), 0o755);

// ---- MANIFEST.md (provenance template) ----
const lockHashes = INSTALL_PKGS.map((pkg) => ({
  pkg,
  sha256: sha256(join(APP, pkg, 'pnpm-lock.yaml')),
}));
const manifest = `# nop-app-kms — pack artifact MANIFEST (template)

- Built by: workspace \`pnpm pack:dist\` (packages/kms-app/scripts/pack-dist.mjs)
- Source repo: \`${WS_ROOT}\` (commit \`${commit}\`)
- Pack date: ${new Date().toISOString()}
- Staged files (excl. node_modules): ${fileCount}

## Layout

- \`bin/\` — launchers: ${BIN_LAUNCHERS.join(', ')} (\`kms\` is the only control face)
- \`kms-app/\` — app tree in workspace-relative shape: packages/{kms-app,kms-ingest,kms-search} + tools/ingest-pipeline

## Dependency provenance

${lockHashes.map((h) => `- \`${h.pkg}/pnpm-lock.yaml\` sha256 \`${h.sha256}\``).join('\n')}
- Installed with \`pnpm install --prod --frozen-lockfile --ignore-scripts\` inside each staged package
  (per-package lockfiles, sharedWorkspaceLockfile=false preserved). No node_modules copied from the repo.

## Staged inventory

${staged.map((s) => `- ${s}`).join('\n')}

## Adjudications (not staged, with seams)

- \`tools/ingest-pipeline/vendor/\` (MinerU python venv, machine-provisioned, ~1.6G):
  NOT staged. Seam: \`MINERU_CLI\` env override (config default \`vendor/mineru-venv/bin/mineru\`
  resolves against the pipeline project root). Provision on the target machine or point
  \`MINERU_CLI\` at the machine-level venv.
- Model endpoints (oMLX / StartLux) and the nop-cli jar are machine-level services/artifacts,
  reached by env (\`OMLX_URL\`, \`NOP_CLI_JAR\`), not staged.
- Runtime data roots (\`doc-data/\`, \`index-data/\`, corpus \`analyzed/\`) are migration-time data,
  not part of the pack payload.

## Deploy contract

- Start/stop: \`bin/kms serve start|stop|status --confirm\` (KMS_PORT default 8130, KMS_TOKEN required
  for a non-loopback bind). Production credentials live in \`<deploy-root>/env.kms\` (mode 600,
  outside the repo), loaded by \`bin/kms\` only in the deployed layout.
- Default data roots resolve inside \`kms-app/\`: \`doc-data/\` (ingest), \`packages/kms-search/index-data/\`
  (search index), \`analyzed/\` (corpus) — all overridable via \`KMS_INGEST_DATA_ROOT\`,
  \`KMS_SEARCH_INDEX_ROOT\`, \`KMS_SEARCH_ROOT\`.
`;
writeFileSync(join(OUT, 'MANIFEST.md'), manifest);
fileCount += 1;

console.log(`pack-dist: staged ${fileCount} files into ${OUT}`);
for (const h of lockHashes) console.log(`pack-dist: ${h.pkg}/pnpm-lock.yaml sha256 ${h.sha256}`);
console.log(`pack-dist: bin launchers: ${BIN_LAUNCHERS.join(', ')}`);
console.log(`pack-dist: deployable artifact ready (per-package pnpm --prod --frozen-lockfile, no copy)`);
