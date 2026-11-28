// lib/yaml.mjs — deterministic YAML subset reader/writer for wiki artifacts.
// Dependency-free by design: js-yaml is installed only in sibling packages, so a
// new package cannot resolve it without adding a dependency. Supported subset:
// nested mappings, block/flow sequences, block/flow mappings, quoted and bare
// scalars, booleans, numbers, null, blank lines and whole-line/inline comments.
// Not supported: anchors, tags, block scalars, multi-line flow collections.

const KEY_START = /^\s/;

function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

function findColon(text) {
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    else if (ch === ':' && depth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]))) return i;
  }
  return -1;
}

function splitTopLevel(text, separator = ',') {
  const out = [];
  let quote = null;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === '"') {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    else if (ch === separator && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = text.slice(start).trim();
  if (last) out.push(last);
  return out;
}

function unescapeDouble(text) {
  return text.replace(/\\(["\\nrt])/g, (_, ch) => ({
    n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\',
  })[ch]);
}

export function parseScalar(text) {
  const value = String(text).trim();
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    return inner ? splitTopLevel(inner).map(parseScalar) : [];
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const out = {};
    for (const item of splitTopLevel(value.slice(1, -1))) {
      const colon = findColon(item);
      if (colon < 0) throw new Error(`yaml: malformed inline mapping item ${item}`);
      out[parseScalar(item.slice(0, colon))] = parseScalar(item.slice(colon + 1));
    }
    return out;
  }
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) return unescapeDouble(value.slice(1, -1));
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) return value.slice(1, -1).replace(/''/g, "'");
  if (value === '' || value === '~' || /^null$/i.test(value)) return null;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  // Long digit runs (hashes written as bare scalars) must stay strings, not
  // lose precision by becoming IEEE-754 numbers.
  if (/^-?(?:0|[1-9]\d*)$/.test(value)) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value;
  }
  if (/^-?\d+\.\d+$/.test(value)) {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  return value;
}

function isSequenceLine(text) {
  return text === '-' || text.startsWith('- ');
}

function parseMapping(lines, start, indent) {
  const out = {};
  let i = start;
  while (i < lines.length && lines[i].indent === indent && !isSequenceLine(lines[i].text)) {
    const colon = findColon(lines[i].text);
    if (colon < 0) throw new Error(`yaml:${lines[i].line} expected "key: value"`);
    const key = parseScalar(lines[i].text.slice(0, colon).trim());
    const rest = lines[i].text.slice(colon + 1).trim();
    i += 1;
    if (rest === '' && i < lines.length && lines[i].indent > indent) {
      [out[key], i] = parseBlock(lines, i, lines[i].indent);
    } else {
      out[key] = parseScalar(rest);
    }
  }
  return [out, i];
}

function parseSequence(lines, start, indent) {
  const out = [];
  let i = start;
  while (i < lines.length && lines[i].indent === indent && isSequenceLine(lines[i].text)) {
    const rest = lines[i].text.slice(1).trim();
    const line = lines[i].line;
    i += 1;
    if (rest === '') {
      if (i < lines.length && lines[i].indent > indent) {
        const [nested, next] = parseBlock(lines, i, lines[i].indent);
        out.push(nested);
        i = next;
      } else out.push(null);
      continue;
    }
    const colon = findColon(rest);
    if (colon < 0 || /^[[\{]/.test(rest)) {
      out.push(parseScalar(rest));
      continue;
    }
    const item = {};
    const key = parseScalar(rest.slice(0, colon).trim());
    const valueText = rest.slice(colon + 1).trim();
    if (valueText === '' && i < lines.length && lines[i].indent > indent) {
      [item[key], i] = parseBlock(lines, i, lines[i].indent);
    } else {
      item[key] = parseScalar(valueText);
    }
    if (i < lines.length && lines[i].indent > indent) {
      const [more, next] = parseMapping(lines, i, lines[i].indent);
      Object.assign(item, more);
      i = next;
    }
    if (!Object.keys(item).length) throw new Error(`yaml:${line} empty sequence item`);
    out.push(item);
  }
  return [out, i];
}

function parseBlock(lines, start, indent) {
  return isSequenceLine(lines[start].text)
    ? parseSequence(lines, start, indent)
    : parseMapping(lines, start, indent);
}

export function parseYaml(text) {
  const lines = [];
  String(text).split(/\r?\n/).forEach((raw, index) => {
    if (/^\s*$/.test(raw)) return;
    const indent = raw.match(/^ */)[0].length;
    const content = stripComment(raw.slice(indent));
    if (!content) return;
    lines.push({ indent, text: content, line: index + 1 });
  });
  if (!lines.length) return null;
  const [value, next] = parseBlock(lines, 0, lines[0].indent);
  if (next !== lines.length) throw new Error(`yaml:${lines[next].line} unexpected indentation`);
  return value;
}

function needsQuote(value) {
  if (value === '') return true;
  if (KEY_START.test(value) || /\s$/.test(value)) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return true;
  if (/:\s|\s#|[\r\n]/.test(value)) return true;
  if (/^(true|false|null|~)$/i.test(value)) return true;
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(value);
}

function formatScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const text = String(value);
  if (!needsQuote(text)) return text;
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;
}

function isCollection(value) {
  return value !== null && typeof value === 'object';
}

function isScalarList(value) {
  return Array.isArray(value) && value.every((item) => !isCollection(item));
}

export function stringifyYaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  if (isScalarList(value)) return `${pad}[${value.map(formatScalar).join(', ')}]`;
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]`;
    return value.map((item) => {
      if (!isCollection(item)) return `${pad}- ${formatScalar(item)}`;
      const block = stringifyYaml(item, indent + 2);
      const first = block.slice(indent + 2);
      return `${pad}- ${first}`;
    }).join('\n');
  }
  if (isCollection(value)) {
    const entries = Object.entries(value);
    if (!entries.length) return `${pad}{}`;
    const lines = [];
    for (const [key, child] of entries) {
      const name = formatScalar(String(key));
      if (isScalarList(child) || (isCollection(child) && Object.keys(child).length === 0)) {
        lines.push(`${pad}${name}: ${stringifyYaml(child).trim()}`);
      } else if (isCollection(child)) lines.push(`${pad}${name}:`, stringifyYaml(child, indent + 2));
      else lines.push(`${pad}${name}: ${formatScalar(child)}`);
    }
    return lines.join('\n');
  }
  return `${pad}${formatScalar(value)}`;
}
