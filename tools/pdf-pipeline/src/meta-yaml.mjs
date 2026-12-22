// src/meta-yaml.mjs — a deliberately tiny YAML-subset reader for the one file
// the service must understand outside JSON: a conversion workdir's
// conversion/meta.yaml.
//
// The service is zero-dependency, so it does not parse YAML in general. It
// reads exactly the nested `converter:` scalars (`engine`, `version`) and
// ignores every other key, including nested maps and sequences such as
// argvTemplate. Anything outside that subset is malformed and yields null: the
// caller records no provenance rather than guessing.

const PATH_SEPARATOR_RE = /[/\\]/;

// A `#` starts a comment only outside quotes and at a token boundary.
function stripComment(text) {
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '#' && (index === 0 || /\s/.test(text[index - 1]))) {
      return text.slice(0, index);
    }
  }
  return text;
}

function parseScalar(raw) {
  const text = stripComment(raw).trim();
  if (text === '') return null;
  if (['~', 'null', 'Null', 'NULL'].includes(text)) return null;
  // Block scalars and flow collections are outside the supported subset.
  if (/^[|>{[]/.test(text)) return null;
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    const inner = text.slice(1, -1).trim();
    return inner === '' ? null : inner;
  }
  return text;
}

// Returns {engine, version} only when the converter block carries both as
// non-empty, path-free scalars; null otherwise.
export function readConverterMeta(text) {
  if (typeof text !== 'string') return null;
  const values = {};
  let converterIndent = null;
  let childIndent = null;

  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const indent = line.length - line.trimStart().length;
    const content = stripComment(line.trim()).trimEnd();
    if (content === '') continue;

    if (converterIndent === null) {
      if (content === 'converter:') {
        converterIndent = indent;
      } else if (content.startsWith('converter:')) {
        return null;
      }
      continue;
    }

    if (indent <= converterIndent) break;
    if (childIndent === null) childIndent = indent;
    // Nested content of an earlier key (a sequence under argvTemplate, a map
    // under source) is not ours to parse.
    if (indent > childIndent) continue;
    if (indent < childIndent) break;

    const match = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(content);
    if (!match) return null;
    const key = match[1];
    if (key !== 'engine' && key !== 'version') continue;
    if (Object.hasOwn(values, key)) return null;
    const value = parseScalar(match[2] ?? '');
    if (value === null || PATH_SEPARATOR_RE.test(value)) return null;
    values[key] = value;
  }

  if (typeof values.engine !== 'string' || typeof values.version !== 'string') return null;
  return { engine: values.engine, version: values.version };
}
