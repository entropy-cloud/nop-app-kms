// src/version.mjs — service identity. VERSION is read from package.json so the
// package manifest stays the one version authority.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PACKAGE_ROOT } from './config.mjs';

export const SERVICE_NAME = 'pdf-pipeline';

export const SERVICE_DESCRIPTION = 'Asynchronous PDF ingestion over REST for LAN clients';

const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));

export const VERSION = String(manifest.version);
