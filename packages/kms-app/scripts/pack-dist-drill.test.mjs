// scripts/pack-dist-drill.test.mjs — M2-WI3 Phase 1 drill: run the real
// workspace pack:dist into a temp dir and assert the product structure:
// bin launcher inventory, no copied/symlinked node_modules, lockfile sha256
// provenance, and a no-repo-tree probe (the artifact must not reference the
// source tree anywhere, and its bin/kms must work from the temp dir alone).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PACK = path.join(WS_ROOT, 'packages', 'kms-app', 'scripts', 'pack-dist.mjs');

test('pack-dist-drill: self-contained product structure from a real pack:dist run', { timeout: 900_000 }, async (t) => {
  const out = mkdtempSync(path.join(tmpdir(), 'kms-pack-drill-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));

  // --- 1. the real pack run ---
  const pack = spawnSync('node', [PACK, '--out', out], { cwd: WS_ROOT, encoding: 'utf8', timeout: 840_000 });
  assert.equal(pack.status, 0, `pack-dist failed:\n${pack.stdout}\n${pack.stderr}`);

  const APP = path.join(out, 'kms-app');
  const BIN = path.join(out, 'bin');

  // --- 2. bin launcher inventory (same names as the pre-swap call surface) ---
  for (const name of ['kms', 'kq', 'client.mjs', 'ingest-pipeline', 'nop-cli']) {
    const file = path.join(BIN, name);
    assert.ok(existsSync(file), `bin launcher missing: bin/${name}`);
    assert.ok(statSync(file).mode & 0o111, `bin/${name} is not executable`);
  }
  // retired faces must not ship
  for (const name of ['pdf-pipeline', 'knowledge-query']) {
    assert.ok(!existsSync(path.join(BIN, name)), `retired wrapper shipped: bin/${name}`);
  }
  const forbidden = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        walk(full);
      } else if (entry.name.startsWith('kqs-ctl')) forbidden.push(full);
    }
  };
  walk(out);
  assert.deepEqual(forbidden, [], 'kqs-ctl must not ship in the product');

  // --- 3. app tree staged in workspace-relative shape + prod deps installed ---
  for (const rel of [
    'packages/kms-app/server.mjs',
    'packages/kms-app/cli.mjs',
    'packages/kms-ingest/server.mjs',
    'packages/kms-ingest/client.mjs',
    'packages/kms-ingest/src/routes.mjs',
    'packages/kms-ingest/config.default.json',
    'packages/kms-ingest/tests/fixtures/fake-ingest.mjs',
    'packages/kms-search/server.ts',
    'packages/kms-search/index.ts',
    'packages/kms-search/src/http.ts',
    'packages/kms-search/public/_assets',
    'tools/ingest-pipeline/cli.mjs',
    'tools/ingest-pipeline/config.batch.yaml',
  ]) {
    assert.ok(existsSync(path.join(APP, rel)), `product file missing: kms-app/${rel}`);
  }
  assert.ok(readdirSync(path.join(APP, 'tools', 'ingest-pipeline', 'prompts')).length > 0, 'prompts/ staged');
  assert.ok(existsSync(path.join(APP, 'packages', 'kms-search', 'node_modules', 'js-yaml')), 'kms-search prod deps pnpm-installed');
  assert.ok(existsSync(path.join(APP, 'tools', 'ingest-pipeline', 'node_modules', 'pdfjs-dist')), 'ingest-pipeline prod deps pnpm-installed');

  // --- 4. no node_modules copy / no symlink back into the repo tree ---
  let symlinks = [];
  const walkLinks = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) symlinks.push(full);
      else if (entry.isDirectory()) walkLinks(full);
    }
  };
  walkLinks(out);
  const outReal = realpathSync(out);
  for (const link of symlinks) {
    const target = realpathSync(link);
    const rel = path.relative(outReal, target);
    assert.ok(
      !rel.startsWith('..'),
      `symlink escapes the artifact: ${link} -> ${target}`,
    );
  }

  // --- 5. lockfile sha256 provenance recorded in MANIFEST.md ---
  const manifestText = readFileSync(path.join(out, 'MANIFEST.md'), 'utf8');
  for (const pkg of ['packages/kms-search', 'tools/ingest-pipeline']) {
    const hash = createHash('sha256').update(readFileSync(path.join(APP, pkg, 'pnpm-lock.yaml'))).digest('hex');
    assert.ok(manifestText.includes(hash), `MANIFEST records the ${pkg} lockfile sha256`);
  }

  // --- 6. no-repo-tree probe: no text file references the source workspace ---
  const offenders = [];
  const walkText = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        walkText(full);
      } else if (entry.isFile() && entry.name !== 'pnpm-lock.yaml' && entry.name !== 'MANIFEST.md') {
        try {
          if (statSync(full).size > 2_000_000) continue;
          const text = readFileSync(full, 'utf8');
          if (text.includes(WS_ROOT)) offenders.push(full);
        } catch {
          /* binary — skip */
        }
      }
    }
  };
  walkText(out);
  assert.deepEqual(offenders, [], `artifact files referencing the repo tree: ${offenders.join(', ')}`);

  // --- 7. deployed-layout resolution probe: bin/kms works from the temp dir ---
  const help = spawnSync(process.execPath, [path.join(BIN, 'kms'), '--help'], { cwd: out, encoding: 'utf8', timeout: 60_000 });
  assert.equal(help.status, 0, `bin/kms --help failed: ${help.stderr}`);
  assert.match(help.stdout, /kms serve start/);
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'kms-pack-probe-'));
  try {
    const status = spawnSync(process.execPath, [path.join(BIN, 'kms'), 'serve', 'status', '--confirm'], {
      cwd: out,
      env: { ...process.env, KMS_INGEST_DATA_ROOT: dataRoot, KMS_WORKSPACE_ROOT: '' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(status.status, 3, `serve status from the artifact should report not-running(3): ${status.stdout} ${status.stderr}`);
    assert.ok(!status.stderr.includes(WS_ROOT), 'status probe must not resolve into the repo tree');
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }

  // --- 8. adjudications are explicit, never silent ---
  assert.match(manifestText, /Adjudications/);
  assert.match(manifestText, /vendor/);
});
