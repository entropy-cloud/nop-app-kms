#!/usr/bin/env node
// deploy/install-nop-cli.mjs — install and verify the pinned nop-cli jar.
//
// Usage:
//   install-nop-cli.mjs --jar <path> [--pins <path>] [--target <dir>] [--force]
//   install-nop-cli.mjs --jar <path> --print-pins
//   install-nop-cli.mjs --verify [--jar <path>] [--lock <path>] [--target <dir>]
//
// The jar is local by contract: this script never downloads anything. It
// verifies the jar sha256 and the version in META-INF/MANIFEST.MF (through the
// bounded ZIP reader, no Java) against deploy/pins.json, refuses to overwrite an
// existing install without --force, copies the jar to <target>/nop-cli.jar and
// renders the launcher template to <target>/bin/nop-cli.
//
// It imports the ingest package by relative path on purpose: both packages live
// in one repository, and a deploy script is not the zero-dependency service
// runtime.

import { createHash } from 'node:crypto';
import { copyFile, chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  OFFICE_ENGINE_DEFAULTS,
  PACKAGE_ROOT as INGEST_PACKAGE_ROOT,
  readYamlFile,
} from '../../../tools/ingest-pipeline/src/config.mjs';
import { normalizeJarVersion } from '../../../tools/ingest-pipeline/src/core/doctor.mjs';
import { compareVersions } from '../../../tools/ingest-pipeline/src/core/office-engine.mjs';
import { openZip, ZIP_LIMITS } from '../../../tools/ingest-pipeline/src/core/zip-reader.mjs';

const DEPLOY_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(DEPLOY_DIR, '..', '..', '..');

export const DEFAULT_PINS_PATH = path.join(DEPLOY_DIR, 'pins.json');
export const DEFAULT_LOCK_PATH = path.join(REPO_ROOT, 'tools', 'ingest-pipeline', 'pnpm-lock.yaml');
export const LAUNCHER_TEMPLATE_PATH = path.join(DEPLOY_DIR, 'nop-cli-launcher.tpl');
export const LAUNCHER_TOKEN = '{{NOP_CLI_JAR_PATH}}';
export const DEFAULT_TARGET = path.join(os.homedir(), '.nop', 'cli');

const MANIFEST_ENTRY = 'META-INF/MANIFEST.MF';
const MANIFEST_MAX_BYTES = 1024 * 1024;

// A real nop-cli jar has tens of thousands of entries. The jar is already read
// into memory before parsing, so its own size bounds memory; these caps still
// bound one inflated entry and the declared total of the manifest read.
export const JAR_ZIP_LIMITS = Object.freeze({
  MAX_ENTRIES: 65535,
  MAX_ENTRY_BYTES: ZIP_LIMITS.MAX_ENTRY_BYTES,
  MAX_TOTAL_BYTES: 1024 * 1024 * 1024,
});

export class InstallError extends Error {
  constructor(code, message, exitCode = 1) {
    super(message);
    this.name = 'InstallError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function readPins(pinsPath = DEFAULT_PINS_PATH) {
  return JSON.parse(await readFile(pinsPath, 'utf8'));
}

/** Hash the jar and read its manifest version; a manifest without one is null. */
export async function readJarIdentity(jarPath) {
  const bytes = await readFile(jarPath);
  const entry = openZip(bytes, { limits: JAR_ZIP_LIMITS }).read(MANIFEST_ENTRY, {
    maxBytes: MANIFEST_MAX_BYTES,
  });
  const manifest = entry.toString('utf8');
  const match = /^Implementation-Version:\s*(.+)$/m.exec(manifest);
  const rawVersion = match ? match[1].trim() : null;
  return { bytes, sha256: sha256(bytes), rawVersion, version: normalizeJarVersion(rawVersion) };
}

export function renderLauncher(templateText, targetDir) {
  if (!templateText.includes(LAUNCHER_TOKEN)) {
    throw new InstallError('launcher-template', `launcher template has no ${LAUNCHER_TOKEN} token`);
  }
  return templateText.split(LAUNCHER_TOKEN).join(path.join(targetDir, 'nop-cli.jar'));
}

export async function officeMinVersion() {
  const defaults = await readYamlFile(path.join(INGEST_PACKAGE_ROOT, 'config.default.yaml'));
  const value = defaults?.engines?.office?.['min-version'];
  return typeof value === 'string' ? value : OFFICE_ENGINE_DEFAULTS['min-version'];
}

/** The pin violation of one jar identity, or null when it is the pinned jar. */
export function jarPinIssue(identity, pins, minVersion) {
  if (identity.sha256 !== pins?.nopCli?.jarSha256) return 'checksum-mismatch';
  const version = identity.version;
  if (
    version === null ||
    version !== pins?.nopCli?.version ||
    compareVersions(version, minVersion) < 0
  ) {
    return 'version-mismatch';
  }
  return null;
}

function describeIdentity(identity) {
  return `jar sha256=${identity.sha256} manifest-version=${identity.rawVersion ?? 'absent'} normalized=${identity.version ?? 'absent'}`;
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Install the pinned jar and launcher. Every refusal happens before the first
 * write, so a failed install leaves the target untouched.
 */
export async function installNopCli({
  jarPath,
  pinsPath = DEFAULT_PINS_PATH,
  target = DEFAULT_TARGET,
  force = false,
} = {}) {
  const pins = await readPins(pinsPath);
  let identity;
  try {
    identity = await readJarIdentity(jarPath);
  } catch (error) {
    throw new InstallError('jar-unreadable', `cannot read jar ${jarPath}: ${error.message}`, 2);
  }
  const minVersion = await officeMinVersion();
  const issue = jarPinIssue(identity, pins, minVersion);
  if (issue) {
    throw new InstallError(
      issue,
      `${issue}: ${describeIdentity(identity)} (pinned ${pins.nopCli.version}, sha256 ${pins.nopCli.jarSha256}, min ${minVersion})`,
    );
  }

  const jarDestination = path.join(target, 'nop-cli.jar');
  const launcherPath = path.join(target, 'bin', 'nop-cli');
  if (!force) {
    for (const existing of [launcherPath, jarDestination]) {
      if (await exists(existing)) {
        throw new InstallError(
          'already-installed',
          `${existing} already exists; pass --force to overwrite it`,
        );
      }
    }
  }

  const templateText = await readFile(LAUNCHER_TEMPLATE_PATH, 'utf8');
  const launcherText = renderLauncher(templateText, target);

  await mkdir(path.join(target, 'bin'), { recursive: true });
  const jarStaging = path.join(target, `.nop-cli.jar.tmp-${process.pid}`);
  const launcherStaging = path.join(target, 'bin', `.nop-cli.tmp-${process.pid}`);
  try {
    await copyFile(jarPath, jarStaging);
    await rename(jarStaging, jarDestination);
    await writeFile(launcherStaging, launcherText, { mode: 0o755 });
    await rename(launcherStaging, launcherPath);
    await chmod(launcherPath, 0o755);
  } finally {
    await rm(jarStaging, { force: true }).catch(() => {});
    await rm(launcherStaging, { force: true }).catch(() => {});
  }
  return { jarPath: jarDestination, launcherPath };
}

/**
 * Verify the pins against the installed jar, launcher and lockfile. The
 * launcher must be byte-identical to the template rendered for its own target.
 */
export async function verifyPins({
  jarPath,
  lockPath = DEFAULT_LOCK_PATH,
  pinsPath = DEFAULT_PINS_PATH,
  launcherPath = path.join(DEFAULT_TARGET, 'bin', 'nop-cli'),
}) {
  const pins = await readPins(pinsPath);
  const target = path.dirname(path.dirname(launcherPath));
  const checks = [];

  let identity = null;
  try {
    identity = await readJarIdentity(jarPath);
  } catch {
    identity = null;
  }
  checks.push({
    name: 'jar-checksum',
    ok: identity !== null && identity.sha256 === pins?.nopCli?.jarSha256,
    detail: identity === null ? `jar unreadable: ${jarPath}` : identity.sha256,
  });

  const minVersion = await officeMinVersion();
  const versionOk =
    identity !== null &&
    identity.version !== null &&
    identity.version === pins?.nopCli?.version &&
    compareVersions(identity.version, minVersion) >= 0;
  checks.push({
    name: 'jar-version',
    ok: versionOk,
    detail:
      identity === null
        ? 'jar unreadable'
        : `${identity.version ?? 'absent'} (pinned ${pins?.nopCli?.version}, min ${minVersion})`,
  });

  let templateHash = null;
  try {
    templateHash = sha256(await readFile(LAUNCHER_TEMPLATE_PATH));
  } catch {
    templateHash = null;
  }
  checks.push({
    name: 'launcher-template',
    ok: templateHash !== null && templateHash === pins?.launcherSha256,
    detail: templateHash ?? `launcher template unreadable: ${LAUNCHER_TEMPLATE_PATH}`,
  });

  let launcherOk = false;
  let launcherDetail = `missing: ${launcherPath}`;
  try {
    const expected = renderLauncher(
      await readFile(LAUNCHER_TEMPLATE_PATH, 'utf8'),
      target,
    );
    const actual = await readFile(launcherPath, 'utf8');
    launcherOk = actual === expected;
    launcherDetail = launcherOk ? launcherPath : `differs from the rendered template: ${launcherPath}`;
  } catch (error) {
    launcherDetail =
      error?.code === 'ENOENT'
        ? `missing: ${launcherPath}`
        : `unreadable: ${launcherPath} (${error.code ?? error.message})`;
  }
  checks.push({ name: 'launcher', ok: launcherOk, detail: launcherDetail });

  let lockHash = null;
  try {
    lockHash = sha256(await readFile(lockPath));
  } catch {
    lockHash = null;
  }
  checks.push({
    name: 'lockfile',
    ok: lockHash !== null && lockHash === pins?.ingestLockSha256,
    detail: lockHash ?? `lockfile unreadable: ${lockPath}`,
  });

  return { ok: checks.every((check) => check.ok), checks };
}

/** The recomputed pin values; nothing is written. */
export async function recomputePins({
  jarPath,
  lockPath = DEFAULT_LOCK_PATH,
  pinsPath = DEFAULT_PINS_PATH,
  launcherPath = path.join(DEFAULT_TARGET, 'bin', 'nop-cli'),
} = {}) {
  const identity = await readJarIdentity(jarPath);
  const pins = await readPins(pinsPath).catch(() => null);
  const launcherExists = await exists(launcherPath).catch(() => false);
  return {
    node: pins?.node ?? '>=25',
    java: pins?.java ?? '>=22',
    nopCli: { version: identity.version, jarSha256: identity.sha256 },
    launcherSha256: sha256(await readFile(LAUNCHER_TEMPLATE_PATH)),
    ingestLockSha256: sha256(await readFile(lockPath)),
    launcherExists,
  };
}

const USAGE = `Usage:
  install-nop-cli.mjs --jar <path> [--pins <path>] [--target <dir>] [--force]
  install-nop-cli.mjs --jar <path> --print-pins [--lock <path>]
  install-nop-cli.mjs --verify [--jar <path>] [--lock <path>] [--target <dir>]

Options:
  --jar <path>    local nop-cli jar (never downloaded)
  --pins <path>   pins file (default packages/kms-ingest/deploy/pins.json)
  --target <dir>  install directory (default ~/.nop/cli)
  --force         overwrite an existing install
  --print-pins    print the recomputed pin values and exit
  --verify        verify the jar, launcher and lockfile against the pins
  --lock <path>   lockfile for --verify/--print-pins (default tools/ingest-pipeline/pnpm-lock.yaml)
  --help          this text

Exit codes: 0 ok · 1 a pin or install refusal · 2 usage or unreadable input
`;

export async function main(argv = process.argv.slice(2)) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        jar: { type: 'string' },
        pins: { type: 'string' },
        target: { type: 'string' },
        force: { type: 'boolean' },
        'print-pins': { type: 'boolean' },
        verify: { type: 'boolean' },
        lock: { type: 'string' },
        help: { type: 'boolean' },
      },
    }).values;
  } catch (error) {
    process.stderr.write(`install-nop-cli: ${error.message}\n`);
    return 2;
  }

  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const target = path.resolve(values.target ?? DEFAULT_TARGET);
  const pinsPath = path.resolve(values.pins ?? DEFAULT_PINS_PATH);
  const lockPath = path.resolve(values.lock ?? DEFAULT_LOCK_PATH);
  const launcherPath = path.join(target, 'bin', 'nop-cli');

  try {
    if (values['print-pins']) {
      if (!values.jar) throw new InstallError('usage', '--jar <path> is required with --print-pins', 2);
      const computed = await recomputePins({
        jarPath: path.resolve(values.jar),
        lockPath,
        pinsPath,
        launcherPath,
      });
      process.stdout.write(`nopCli.version=${computed.nopCli.version}\n`);
      process.stdout.write(`nopCli.jarSha256=${computed.nopCli.jarSha256}\n`);
      process.stdout.write(`launcherSha256=${computed.launcherSha256}\n`);
      process.stdout.write(`ingestLockSha256=${computed.ingestLockSha256}\n`);
      process.stderr.write(
        computed.launcherExists
          ? `note: launcherSha256 pins the template; ${launcherPath} exists as the installed file.\n`
          : `note: ${launcherPath} does not exist yet; launcherSha256 pins the template, so it can be set before the first install.\n`,
      );
      return 0;
    }

    if (values.verify) {
      const jarPath = path.resolve(values.jar ?? path.join(target, 'nop-cli.jar'));
      const result = await verifyPins({ jarPath, lockPath, pinsPath, launcherPath });
      for (const check of result.checks) {
        process.stdout.write(`${check.ok ? 'ok' : 'FAIL'} ${check.name}: ${check.detail}\n`);
      }
      if (!result.ok) {
        process.stderr.write('install-nop-cli: verify failed\n');
        return 1;
      }
      process.stdout.write('install-nop-cli: verify ok\n');
      return 0;
    }

    if (!values.jar) throw new InstallError('usage', '--jar <path> is required', 2);
    const installed = await installNopCli({
      jarPath: path.resolve(values.jar),
      pinsPath,
      target,
      force: Boolean(values.force),
    });
    process.stdout.write(`installed ${installed.jarPath}\n`);
    process.stdout.write(`installed ${installed.launcherPath}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`install-nop-cli: ${error.message}\n`);
    return error.exitCode ?? 1;
  }
}

function isMainModule() {
  try {
    return process.argv[1] !== undefined &&
      path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = await main();
}
