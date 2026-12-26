#!/usr/bin/env node
// deploy/render.mjs — render the launchd plist and the systemd unit for this
// checkout. Zero dependencies: node:util parseArgs, node:fs, node:path.
//
// The renderer only writes files and prints the install command; it never
// installs or starts a service.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const DEPLOY_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(DEPLOY_DIR, '..', '..', '..');
export const DEFAULT_LABEL = 'com.nop.kms.pdf-pipeline';

const TEMPLATES = Object.freeze({
  launchd: { file: 'launchd.plist.tpl', output: (label) => `${label}.plist` },
  systemd: { file: 'systemd.service.tpl', output: () => 'pdf-pipeline.service' },
});

export class RenderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RenderError';
    this.exitCode = 2;
  }
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

// Substitutes every {{TOKEN}}; an unknown token or an empty value is a
// RenderError, and a token left in the output is never written.
export function renderTemplate(template, values, { escape = (value) => String(value) } = {}) {
  const rendered = template.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (match, name) => {
    if (!Object.hasOwn(values, name)) throw new RenderError(`unknown template token: ${match}`);
    const value = values[name];
    if (value === undefined || value === null || String(value) === '') {
      throw new RenderError(`missing value for template token: ${match}`);
    }
    return escape(value);
  });
  const leftover = rendered.indexOf('{{');
  if (leftover !== -1) {
    throw new RenderError(`unrendered template token near: ${rendered.slice(leftover, leftover + 40)}`);
  }
  return rendered;
}

export function installCommand(platform, outputPath, label) {
  if (platform === 'launchd') {
    return `mkdir -p ~/Library/LaunchAgents && cp ${shellQuote(outputPath)} ~/Library/LaunchAgents/${label}.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${label}.plist`;
  }
  return `sudo install -m 0644 ${shellQuote(outputPath)} /etc/systemd/system/pdf-pipeline.service && sudo systemctl daemon-reload && sudo systemctl enable --now pdf-pipeline.service`;
}

export function main(argv = process.argv.slice(2), { home = process.env.HOME, user = process.env.USER } = {}) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        platform: { type: 'string' },
        out: { type: 'string' },
        'repo-root': { type: 'string' },
        node: { type: 'string' },
        user: { type: 'string' },
        'env-file': { type: 'string' },
        label: { type: 'string' },
        'log-dir': { type: 'string' },
        'no-create-log-dir': { type: 'boolean' },
      },
    }).values;
  } catch (error) {
    process.stderr.write(`pdf-pipeline-render: ${error.message}\n`);
    return 2;
  }

  try {
    const platform = values.platform;
    if (!platform) throw new RenderError('--platform is required (launchd or systemd)');
    if (!values.out) throw new RenderError('--out is required');
    const template = TEMPLATES[platform];
    if (!template) {
      throw new RenderError(`unknown platform: ${platform} (expected launchd or systemd)`);
    }

    const repoRoot = path.resolve(values['repo-root'] ?? DEFAULT_REPO_ROOT);
    const nodeBin = values.node ?? process.execPath;
    const label = values.label ?? DEFAULT_LABEL;
    const envFile =
      values['env-file'] ??
      (platform === 'launchd'
        ? path.join(home, '.config/pdf-pipeline/env')
        : '/etc/pdf-pipeline/env');
    const logDir = values['log-dir'] ?? path.join(home, 'Library/Logs/pdf-pipeline');
    const outDir = path.resolve(values.out);

    mkdirSync(outDir, { recursive: true });
    if (platform === 'launchd' && !values['no-create-log-dir']) {
      mkdirSync(logDir, { recursive: true });
    }

    const outputPath = path.join(outDir, template.output(label));
    const templateText = readFileSync(path.join(DEPLOY_DIR, template.file), 'utf8');
    const valuesMap =
      platform === 'launchd'
        ? { LABEL: label, REPO_ROOT: repoRoot, ENV_FILE: envFile, NODE: nodeBin, LOG_DIR: logDir }
        : { USER: user, REPO_ROOT: repoRoot, ENV_FILE: envFile, NODE: nodeBin };
    const rendered = renderTemplate(templateText, valuesMap, {
      escape: platform === 'launchd' ? escapeXml : (value) => String(value),
    });
    writeFileSync(outputPath, rendered, { mode: 0o644 });

    process.stdout.write(`rendered ${outputPath}\n`);
    process.stdout.write('install (operator, not run by this renderer):\n');
    process.stdout.write(`  ${installCommand(platform, outputPath, label)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`pdf-pipeline-render: ${error.message}\n`);
    return error.exitCode ?? 2;
  }
}

// Symlinked temp dirs (/var -> /private/var on macOS) make the raw argv path and
// the module URL differ, so the entry check compares real paths.
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = main();
}
