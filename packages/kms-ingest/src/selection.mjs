// src/selection.mjs — `@selection` projection for canonical JSON operations
// (docs/architecture/api-response-conventions.md §4). Syntax: comma-separated
// field paths; `field{subField,...}` for nested beans; absent or `*` means the
// default selection (no projection). An unknown field is a hard failure —
// silently ignoring a misspelled field would hide broken clients.

import { errorFor } from './errors.mjs';

function parseSelection(raw) {
  const text = String(raw ?? '').trim();
  if (text === '' || text === '*') return null;
  const root = {};
  let current = root;
  const stack = [];
  let buffer = '';
  const flush = () => {
    const name = buffer.trim();
    buffer = '';
    if (name === '') return;
    if (!(name in current)) current[name] = {};
  };
  for (const char of text) {
    if (char === '{') {
      flush();
      const next = current[buffer.trim()] ?? current[Object.keys(current).at(-1)];
      if (!next || typeof next !== 'object') {
        throw errorFor('invalid-parameter', 'Malformed @selection expression', {
          field: '@selection',
        });
      }
      stack.push(current);
      current = next;
    } else if (char === '}') {
      flush();
      current = stack.pop() ?? root;
    } else if (char === ',') {
      flush();
    } else {
      buffer += char;
    }
  }
  flush();
  if (stack.length) {
    throw errorFor('invalid-parameter', 'Unbalanced @selection braces', { field: '@selection' });
  }
  return root;
}

function project(value, shape) {
  if (Array.isArray(value)) return value.map((item) => project(item, shape));
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const [key, sub] of Object.entries(shape)) {
    if (!(key in value)) {
      throw errorFor('invalid-parameter', `Unknown selection field: ${key}`, {
        field: '@selection',
      });
    }
    const empty = !sub || Object.keys(sub).length === 0;
    out[key] = empty ? value[key] : project(value[key], sub);
  }
  return out;
}

// Returns `data` unchanged when no selection is requested; otherwise projects
// the top-level bean graph. Unknown fields throw `invalid-parameter`.
export function applySelection(data, rawSelection) {
  if (rawSelection === undefined || rawSelection === null) return data;
  const shape = parseSelection(rawSelection);
  if (!shape) return data;
  return project(data, shape);
}
