// src/core/prompts.mjs — three-segment prompt files, renderer, PrefixCacheGuard.
//
// Prompt file contract (design §5): frontmatter (stage/role/output) + three segments
// introduced by `<!-- system -->`, `<!-- user-prefix -->`, `<!-- user-data -->` marker
// comments (trailing prose allowed on the marker line). Variables ({name}) are legal in
// user-data only; missing variables are a hard error; replacement is a single regex pass
// so injected values containing braces are never re-scanned (no false positives).
//
// PrefixCacheGuard turns "cache-friendly prompting" from discipline into tooling law:
// the runner observes hash(system + user-prefix) per stage; a second distinct hash inside
// one stage fails the run (strict) or records a violation for workitems (warn).

import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

export class PromptError extends Error {}
export class PrefixViolationError extends Error {
  constructor(stage, hashes) {
    super(`prefix cache violation in stage ${stage}: ${hashes.length} distinct prefix hashes observed` +
      ` (expected 1 — dynamic content must go into the user-data tail)`);
    this.name = 'PrefixViolationError';
    this.stage = stage;
    this.hashes = hashes;
  }
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
const SEGMENT_MARKERS = [
  ['system', /^<!--\s*system\b[^>]*-->\s*$/m],
  ['user-prefix', /^<!--\s*user-prefix\b[^>]*-->\s*$/m],
  ['user-data', /^<!--\s*user-data\b[^>]*-->\s*$/m],
];
const VAR_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

export function parsePromptFile(text, { file = '<prompt>' } = {}) {
  const fm = text.match(FRONTMATTER_RE);
  if (!fm) throw new PromptError(`${file}: frontmatter (--- staged/role/output ---) missing`);
  let meta;
  try {
    meta = yaml.load(fm[1]);
  } catch (e) {
    throw new PromptError(`${file}: frontmatter yaml error: ${e.message}`);
  }
  for (const key of ['stage', 'role', 'output']) {
    if (!meta || !meta[key]) throw new PromptError(`${file}: frontmatter missing ${key}`);
  }
  let body = text.slice(fm[0].length);
  const segments = {};
  for (const [name, markerRe] of SEGMENT_MARKERS) {
    const m = body.match(markerRe);
    if (!m) throw new PromptError(`${file}: <!-- ${name} --> segment missing`);
    segments[name] = { index: m.index };
  }
  // segment order must be system -> user-prefix -> user-data
  const order = ['system', 'user-prefix', 'user-data'];
  const idx = order.map((n) => segments[n].index);
  if (idx[0] >= idx[1] || idx[1] >= idx[2]) {
    throw new PromptError(`${file}: segments out of order (need system, user-prefix, user-data)`);
  }
  return {
    stage: String(meta.stage),
    role: String(meta.role),
    output: String(meta.output),
    system: bodySlice(body, idx[0], idx[1]),
    userPrefix: bodySlice(body, idx[1], idx[2]),
    userData: bodySlice(body, idx[2], null),
    file,
  };
}

function bodySlice(body, from, to) {
  // `from` points at the `<!-- segment -->` marker comment: drop its first line, then trim.
  const raw = body.slice(from, to ?? undefined);
  const nl = raw.indexOf('\n');
  if (nl < 0) return '';
  return raw.slice(nl + 1).replace(/^\r?\n/, '').replace(/\s+$/, '');
}

export async function loadPrompt(promptsDir, name) {
  const file = path.join(promptsDir, `${name}.md`);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    throw new PromptError(`prompt not found: ${file}`);
  }
  const parsed = parsePromptFile(text, { file });
  return { name, ...parsed };
}

// Lint the whole library: every file parses, segments present in order, and no {var}
// in system or user-prefix (variables are a user-data-only privilege).
export async function lintPromptLibrary(promptsDir) {
  const issues = [];
  let files;
  try {
    files = (await readdir(promptsDir)).filter((f) => f.endsWith('.md'));
  } catch (e) {
    return [`cannot read prompts dir ${promptsDir}: ${e.message}`];
  }
  for (const f of files) {
    try {
      const p = await loadPrompt(promptsDir, f.replace(/\.md$/, ''));
      for (const seg of ['system', 'userPrefix']) {
        if ([...p[seg].matchAll(VAR_RE)].length) {
          const label = seg === 'userPrefix' ? 'user-prefix' : seg;
          issues.push(`${f}: {var} found in ${label} (only user-data may carry variables)`);
        }
      }
    } catch (e) {
      issues.push(String(e.message));
    }
  }
  return issues;
}

export function renderSegments(prompt, variables) {
  const needed = new Set([...prompt.userData.matchAll(VAR_RE)].map((m) => m[1]));
  const missing = [...needed].filter((k) => !(k in variables));
  if (missing.length) throw new PromptError(`${prompt.file}: unresolved variable(s) ${missing.join(', ')}`);
  const userData = prompt.userData.replace(VAR_RE, (raw, name) => (name in variables ? String(variables[name]) : raw));
  return { name: prompt.name, system: prompt.system, userPrefix: prompt.userPrefix, userData, output: prompt.output, role: prompt.role, stage: prompt.stage };
}

function prefixHash(system, userPrefix) {
  return createHash('sha256').update(`${system}\u0000${userPrefix}`).digest('hex');
}

export class PrefixCacheGuard {
  constructor({ strict = false } = {}) {
    this.strict = strict;
    this.prefixes = new Map(); // stage -> hash
    this.violations = [];      // { stage, hashes }
  }

  // Observe one call's static segments; throws under strict, records otherwise.
  observe(stage, system, userPrefix) {
    const h = prefixHash(system, userPrefix);
    const prev = this.prefixes.get(stage);
    if (prev === undefined) {
      this.prefixes.set(stage, h);
      return h;
    }
    if (prev !== h) {
      const hashes = [...new Set([prev, h])];
      this.violations.push({ stage, hashes });
      if (this.strict) throw new PrefixViolationError(stage, hashes);
      return h;
    }
    return h;
  }

  hasViolations() {
    return this.violations.length > 0;
  }
}
