// tests/ops.test.mjs — the deployment operations assets: the nop-cli installer
// (pin verification, no silent overwrite, no network), its launcher rendering,
// the print/verify modes, and the offline install script's argv contract.

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  LAUNCHER_TEMPLATE_PATH,
  renderLauncher,
  sha256,
} from '../deploy/install-nop-cli.mjs';
import { FORMATS } from '../src/formats.mjs';
import { dependencyProbeEnv } from '../server.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEPLOY_DIR = path.join(PACKAGE_ROOT, 'deploy');
const INSTALLER = path.join(DEPLOY_DIR, 'install-nop-cli.mjs');
const OFFLINE_INSTALL = path.join(DEPLOY_DIR, 'offline-install.sh');
const LAUNCHER_TEMPLATE = readFileSync(LAUNCHER_TEMPLATE_PATH, 'utf8');

// --- minimal stored ZIP writer (the manifest read only needs a real archive) --

function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(0, 14); // crc (not verified by the reader)
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10); // stored
    central.writeUInt32LE(0, 16); // crc
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);

    offset += local.length + nameBytes.length + body.length;
  }
  const central = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, eocd]);
}

function manifestJar(version) {
  return makeZip([
    {
      name: 'META-INF/MANIFEST.MF',
      data: `Manifest-Version: 1.0\nImplementation-Version: ${version}\n`,
    },
    { name: 'com/example/App.class', data: 'not really a class file' },
  ]);
}

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-pipeline-ops-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(dir, name, content) {
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}

/**
 * A self-consistent fixture: jar (manifest version), lockfile and pins.
 * Overrides let one test break exactly one pin.
 */
function makeFixture(t, {
  manifestVersion = '2.0.0-BETA.1',
  pinVersion = '2.0',
  jarHash = null,
  lockContent = '# lock v1\n',
  pinsLockHash = null,
  launcherHash = null,
} = {}) {
  const dir = tempDir(t);
  const jarPath = path.join(dir, 'nop-cli.jar');
  const jarBytes = manifestJar(manifestVersion);
  writeFileSync(jarPath, jarBytes);
  const lockPath = writeFile(dir, 'pnpm-lock.yaml', lockContent);
  const pins = {
    node: '>=25',
    java: '>=22',
    nopCli: { version: pinVersion, jarSha256: jarHash ?? sha256(jarBytes) },
    launcherSha256: launcherHash ?? sha256(Buffer.from(LAUNCHER_TEMPLATE)),
    ingestLockSha256: pinsLockHash ?? sha256(Buffer.from(lockContent)),
  };
  const pinsPath = writeFile(dir, 'pins.json', `${JSON.stringify(pins, null, 2)}\n`);
  const target = path.join(dir, 'install');
  return { dir, jarPath, lockPath, pinsPath, pins, target };
}

function invoke(args, options = {}) {
  return spawnSync(process.execPath, [INSTALLER, ...args], {
    encoding: 'utf8',
    ...options,
  });
}

const installedLauncher = (target) => path.join(target, 'bin', 'nop-cli');
const installedJar = (target) => path.join(target, 'nop-cli.jar');

// --- install ---------------------------------------------------------------

test('a matching jar installs the jar and the rendered launcher, then verifies', (t) => {
  const fx = makeFixture(t);
  const result = invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]);
  assert.equal(result.status, 0, result.stderr);

  assert.deepEqual(readFileSync(installedJar(fx.target)), readFileSync(fx.jarPath));
  assert.equal(
    readFileSync(installedLauncher(fx.target), 'utf8'),
    renderLauncher(LAUNCHER_TEMPLATE, fx.target),
  );
  assert.notEqual(readFileSync(installedLauncher(fx.target)).length, 0);
  assert.match(readFileSync(installedLauncher(fx.target), 'utf8'), /^#!\/usr\/bin\/env bash\n/);

  const verify = invoke(['--verify', '--pins', fx.pinsPath, '--target', fx.target, '--lock', fx.lockPath]);
  assert.equal(verify.status, 0, verify.stderr + verify.stdout);
  assert.match(verify.stdout, /ok launcher:/);
  assert.match(verify.stdout, new RegExp(installedLauncher(fx.target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a checksum mismatch is refused and writes nothing', (t) => {
  const fx = makeFixture(t, { jarHash: '0'.repeat(64) });
  const result = invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /checksum-mismatch/);
  assert.equal(existsSync(installedLauncher(fx.target)), false);
  assert.equal(existsSync(installedJar(fx.target)), false);
});

test('a manifest version that differs from the pin is refused', (t) => {
  const fx = makeFixture(t, { pinVersion: '3.0' });
  const result = invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /version-mismatch/);
  assert.equal(existsSync(installedLauncher(fx.target)), false);
});

test('a jar below engines.office.min-version is refused even when the pin matches it', (t) => {
  const fx = makeFixture(t, { manifestVersion: '1.9.0', pinVersion: '1.9' });
  const result = invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /version-mismatch/);
  assert.equal(existsSync(installedLauncher(fx.target)), false);
});

test('a missing jar is a usage error', (t) => {
  const fx = makeFixture(t);
  const result = invoke([
    '--jar',
    path.join(fx.dir, 'absent.jar'),
    '--pins',
    fx.pinsPath,
    '--target',
    fx.target,
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read jar/);
});

test('an existing launcher is never overwritten without --force', (t) => {
  const fx = makeFixture(t);
  assert.equal(invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]).status, 0);

  writeFileSync(installedLauncher(fx.target), 'sentinel launcher\n');
  const refused = invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already exists/);
  assert.equal(readFileSync(installedLauncher(fx.target), 'utf8'), 'sentinel launcher\n');

  const forced = invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target, '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(
    readFileSync(installedLauncher(fx.target), 'utf8'),
    renderLauncher(LAUNCHER_TEMPLATE, fx.target),
  );
});

test('--print-pins recomputes the jar, launcher template and lock hashes', (t) => {
  const fx = makeFixture(t);
  const result = invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target, '--lock', fx.lockPath, '--print-pins']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`^nopCli.version=2\\.0$`, 'm'));
  assert.match(result.stdout, new RegExp(`^nopCli.jarSha256=${sha256(readFileSync(fx.jarPath))}$`, 'm'));
  assert.match(result.stdout, new RegExp(`^launcherSha256=${sha256(Buffer.from(LAUNCHER_TEMPLATE))}$`, 'm'));
  assert.match(result.stdout, new RegExp(`^ingestLockSha256=${sha256(Buffer.from('# lock v1\n'))}$`, 'm'));
  assert.match(result.stderr, /does not exist yet/);
  assert.equal(existsSync(installedLauncher(fx.target)), false);
});

test('a changed lockfile fails --verify', (t) => {
  const fx = makeFixture(t);
  assert.equal(invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]).status, 0);
  writeFileSync(fx.lockPath, '# lock v2 (one dependency moved)\n');

  const verify = invoke(['--verify', '--pins', fx.pinsPath, '--target', fx.target, '--lock', fx.lockPath]);
  assert.equal(verify.status, 1);
  assert.match(verify.stdout, /FAIL lockfile:/);
  assert.match(verify.stderr, /verify failed/);
});

test('a tampered launcher fails --verify with its path', (t) => {
  const fx = makeFixture(t);
  assert.equal(invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]).status, 0);
  writeFileSync(installedLauncher(fx.target), `${readFileSync(installedLauncher(fx.target), 'utf8')}# tampered\n`);

  const verify = invoke(['--verify', '--pins', fx.pinsPath, '--target', fx.target, '--lock', fx.lockPath]);
  assert.equal(verify.status, 1);
  assert.match(verify.stdout, /FAIL launcher: differs from the rendered template:/);
  assert.match(verify.stdout, new RegExp(installedLauncher(fx.target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a stale launcher template pin fails --verify even when the installed launcher matches', (t) => {
  const fx = makeFixture(t, { launcherHash: '0'.repeat(64) });
  assert.equal(invoke(['--jar', fx.jarPath, '--pins', fx.pinsPath, '--target', fx.target]).status, 0);

  const verify = invoke(['--verify', '--pins', fx.pinsPath, '--target', fx.target, '--lock', fx.lockPath]);
  assert.equal(verify.status, 1);
  assert.match(verify.stdout, /FAIL launcher-template:/);
  assert.match(verify.stdout, /^ok launcher:/m);
});

test('--verify before the first install reports the missing launcher and jar', (t) => {
  const fx = makeFixture(t);
  const verify = invoke(['--verify', '--pins', fx.pinsPath, '--target', fx.target, '--lock', fx.lockPath]);
  assert.equal(verify.status, 1);
  assert.match(verify.stdout, /FAIL jar-checksum:/);
  assert.match(verify.stdout, /FAIL launcher: missing:/);
});

test('the installer carries no download code path', () => {
  const source = readFileSync(INSTALLER, 'utf8');
  for (const pattern of [/\bfrom\s+'node:https?'/, /\bfrom\s+'node:net'/, /\bfetch\s*\(/, /\bhttps?\.(get|request)\s*\(/]) {
    assert.equal(pattern.test(source), false, `installer must not match ${pattern}`);
  }
});

// --- env template consistency ---------------------------------------------

test('env.example DOC_PIPELINE_FORMATS matches the service format registry', () => {
  const template = readFileSync(path.join(DEPLOY_DIR, 'env.example'), 'utf8');
  const line = /^DOC_PIPELINE_FORMATS=(.*)$/m.exec(template);
  assert.ok(line, 'env.example pins DOC_PIPELINE_FORMATS');
  assert.equal(line[1], FORMATS.map((entry) => entry.format).join(','));

  // The template is the single owner of PATH/JAVA_HOME and documents the rest.
  assert.match(template, /^PATH=.*\.nop\/cli\/bin.*$/m);
  assert.match(template, /^JAVA_HOME=/m);
  assert.match(template, /^NOP_CLI=\$HOME\/\.nop\/cli\/bin\/nop-cli$/m);
  assert.match(template, /^NOP_CLI_JAR=/m);
  assert.match(template, /^NOP_CLI_OPTS=$/m);
  assert.match(template, /Never put -Xmx here/);
  assert.match(template, /^PDF_PIPELINE_DEPENDENCIES_PROBE=/m);
  assert.match(template, /^PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS=/m);
});

test('server writes DOC_PIPELINE_FORMATS from the service registry', () => {
  assert.equal(
    dependencyProbeEnv({}).DOC_PIPELINE_FORMATS,
    FORMATS.map((entry) => entry.format).join(','),
  );
  assert.equal(dependencyProbeEnv({ KEEP: '1' }).KEEP, '1', 'the operator env is preserved');
});

// --- offline install -------------------------------------------------------

function writeFakePnpm(dir, { failOffline = false } = {}) {
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = path.join(dir, 'pnpm.argv');
  const script = [
    '#!/usr/bin/env bash',
    `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
    failOffline ? 'echo "pnpm: missing store entry" >&2; exit 1' : 'exit 0',
    '',
  ].join('\n');
  const file = path.join(bin, 'pnpm');
  writeFileSync(file, script);
  chmodSync(file, 0o755);
  return { bin, log };
}

function runOfflineInstall(args, { pathEntries, ...options } = {}) {
  return spawnSync('bash', [OFFLINE_INSTALL, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${pathEntries.join(':')}:${process.env.PATH}`,
    },
    ...options,
  });
}

test('offline-install --dry-run prints the exact pnpm argv, the jar install, verify and probe calls', (t) => {
  const dir = tempDir(t);
  const store = path.join(dir, 'store');
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'sentinel'), 'store seeded\n');
  const jar = path.join(dir, 'nop-cli.jar');
  writeFileSync(jar, manifestJar('2.0.0-BETA.1'));
  const { bin } = writeFakePnpm(dir);

  const result = runOfflineInstall(['--jar', jar, '--store', store, '--dry-run'], { pathEntries: [bin] });
  assert.equal(result.status, 0, result.stderr);

  assert.ok(
    result.stdout.includes(
      `+ pnpm -C tools/ingest-pipeline install --offline --frozen-lockfile --store-dir ${store}`,
    ),
    result.stdout,
  );
  assert.match(result.stdout, /\+ node packages\/kms-ingest\/deploy\/install-nop-cli\.mjs --jar /);
  assert.match(result.stdout, /\+ node packages\/kms-ingest\/deploy\/install-nop-cli\.mjs --verify/);
  assert.match(result.stdout, /\+ node tools\/ingest-pipeline\/cli\.mjs --doctor --json/);
});

test('offline-install fails fast when the store is missing or empty (no pnpm call)', (t) => {
  const dir = tempDir(t);
  const jar = path.join(dir, 'nop-cli.jar');
  writeFileSync(jar, manifestJar('2.0.0-BETA.1'));
  const { bin, log } = writeFakePnpm(dir);

  for (const store of [path.join(dir, 'absent-store'), path.join(dir, 'empty-store')]) {
    if (store.endsWith('empty-store')) mkdirSync(store, { recursive: true });
    const result = runOfflineInstall(['--jar', jar, '--store', store, '--dry-run'], { pathEntries: [bin] });
    assert.equal(result.status, 2, `store ${store}`);
    assert.match(result.stderr, /store is missing or empty/);
  }
  assert.equal(existsSync(log), false, 'pnpm was never invoked');
});

test('offline-install without pnpm explains the online fallback and stops', (t) => {
  const dir = tempDir(t);
  const store = path.join(dir, 'store');
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(store, 'sentinel'), 'store seeded\n');
  const jar = path.join(dir, 'nop-cli.jar');
  writeFileSync(jar, manifestJar('2.0.0-BETA.1'));
  const emptyBin = path.join(dir, 'bin');
  mkdirSync(emptyBin, { recursive: true });

  // A PATH with only the empty bin and the system dirs, so no pnpm exists.
  const result = spawnSync('bash', [OFFLINE_INSTALL, '--jar', jar, '--store', store, '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${emptyBin}:/usr/bin:/bin` },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /pnpm is required/);
  assert.match(result.stderr, /npm i -g pnpm/);
});
