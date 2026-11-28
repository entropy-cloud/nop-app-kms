// lib/schema.mjs — versioned artifact contracts for PLAN.yaml and wiki-state.yaml.
// Pure validation: no I/O, no model calls, no external dependencies.

import path from 'node:path';

export const ARTIFACT_VERSION = 1;
export const ROLES = ['chapter', 'mechanism', 'module', 'topic'];
export const TRUST_STATES = ['draft', 'reviewed', 'published', 'conflict', 'stale'];

export class SchemaError extends Error {
  constructor(issues) {
    super(issues.join('; '));
    this.name = 'SchemaError';
    this.issues = issues;
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// Locked paths are repo-relative .md paths. Reject absolute paths, `..`/`.`
// segments, empty segments and Windows-style separators that could escape the
// wiki directory or create an alias for the same page.
export function isLockedPagePath(value) {
  if (!isNonEmptyString(value)) return false;
  const normalized = value.replace(/\\/g, '/');
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) return false;
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return normalized.endsWith('.md');
}

export function validatePlan(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { valid: false, errors: ['plan: expected a mapping'] };
  if (doc.version !== undefined && doc.version !== ARTIFACT_VERSION) {
    errors.push(`plan.version: expected ${ARTIFACT_VERSION}`);
  }
  if (!Array.isArray(doc.pages) || doc.pages.length === 0) {
    errors.push('plan.pages: expected a non-empty list');
  } else {
    const seen = new Set();
    doc.pages.forEach((page, index) => {
      const at = `plan.pages[${index}]`;
      if (!isPlainObject(page)) {
        errors.push(`${at}: expected a mapping`);
        return;
      }
      if (!isLockedPagePath(page.path)) {
        errors.push(`${at}.path: must be a relative .md path without '.'/'..' segments`);
      } else if (seen.has(page.path)) {
        errors.push(`${at}.path: duplicate page path ${page.path}`);
      } else seen.add(page.path);
      if (!isNonEmptyString(page.role)) errors.push(`${at}.role: required non-empty string`);
      else if (!ROLES.includes(page.role)) errors.push(`${at}.role: unknown role ${page.role}`);
      if (!isNonEmptyString(page.evidenceSurface)) {
        errors.push(`${at}.evidenceSurface: required non-empty string`);
      }
    });
  }
  if (doc.pageBudget !== undefined && (!Number.isInteger(doc.pageBudget) || doc.pageBudget < 1)) {
    errors.push('plan.pageBudget: expected a positive integer when present');
  }
  return { valid: errors.length === 0, errors };
}

export function validateWikiState(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { valid: false, errors: ['wiki-state: expected a mapping'] };
  if (doc.version !== ARTIFACT_VERSION) errors.push(`wiki-state.version: expected ${ARTIFACT_VERSION}`);
  if (!isNonEmptyString(doc.sourceKernel)) errors.push('wiki-state.sourceKernel: required non-empty string');
  if (!isNonEmptyString(doc.compileKey)) errors.push('wiki-state.compileKey: required non-empty string');
  if (!Array.isArray(doc.pages)) errors.push('wiki-state.pages: expected a list');
  else {
    doc.pages.forEach((record, index) => {
      const at = `wiki-state.pages[${index}]`;
      if (!isPlainObject(record)) {
        errors.push(`${at}: expected a mapping`);
        return;
      }
      if (!isLockedPagePath(record.path)) errors.push(`${at}.path: invalid locked page path`);
      if (!Array.isArray(record.inputs) || record.inputs.some((input) => !isNonEmptyString(input))) {
        errors.push(`${at}.inputs: expected a list of non-empty strings`);
      }
      if (!isPlainObject(record.fingerprints) || Object.values(record.fingerprints).some((f) => !isNonEmptyString(f))) {
        errors.push(`${at}.fingerprints: expected a mapping of non-empty fingerprints`);
      }
      if (!Number.isInteger(record.pageVersion) || record.pageVersion < 1) {
        errors.push(`${at}.pageVersion: expected a positive integer`);
      }
      if (!isNonEmptyString(record.completedBy)) errors.push(`${at}.completedBy: required non-empty string`);
      if (!isNonEmptyString(record.completedRunId)) errors.push(`${at}.completedRunId: required non-empty string`);
      if (!TRUST_STATES.includes(record.trust)) errors.push(`${at}.trust: expected one of ${TRUST_STATES.join('|')}`);
    });
  }
  return { valid: errors.length === 0, errors };
}

export function assertValidPlan(doc) {
  const { valid, errors } = validatePlan(doc);
  if (!valid) throw new SchemaError(errors);
  return doc;
}

export function assertValidWikiState(doc) {
  const { valid, errors } = validateWikiState(doc);
  if (!valid) throw new SchemaError(errors);
  return doc;
}
