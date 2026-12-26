#!/usr/bin/env node
// server.mjs — @kms/kms-app identity placeholder.
// Entry composition (unified service on one port) is M2-WI2 scope; this file
// only proves the package resolves and runs from the workspace layout.

import { pathToFileURL } from 'node:url';

const IDENTITY = { name: '@kms/kms-app', role: 'placeholder', service: null };

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  process.stdout.write(`${JSON.stringify(IDENTITY)}\n`);
}
