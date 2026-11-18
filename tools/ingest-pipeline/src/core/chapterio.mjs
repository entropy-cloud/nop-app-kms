// src/core/chapterio.mjs — chapter md + sidecar yaml pairing (design §6 contract).

import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const FRONT_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;

export async function listChapters(splitDir) {
  const dir = path.join(splitDir, 'chapters');
  let files = [];
  try {
    files = await readdir(dir);
  } catch {
    return [];
  }
  const mdFiles = files.filter((f) => f.endsWith('.md')).sort();
  const chapters = [];
  for (const f of mdFiles) {
    const sidecarFile = f.replace(/\.md$/, '.yaml');
    let sidecar = null;
    try {
      sidecar = yaml.load(await readFile(path.join(dir, sidecarFile), 'utf8'));
    } catch { /* regenerated below when absent */ }
    chapters.push({
      file: f,
      mdPath: path.join(dir, f),
      sidecarPath: path.join(dir, sidecarFile),
      sidecar: sidecar || { file: f, 'ai-status': 'split' },
    });
  }
  return chapters;
}

// Chapter markdown with its frontmatter stripped (the summarizer sees body text only).
export async function readChapterBody(mdPath) {
  const text = await readFile(mdPath, 'utf8');
  return text.replace(FRONT_RE, '');
}

// Rule 17: YAML description-class fields default to ASCII. Source-derived boilerplate
// carries typographic dashes into LLM summaries (47/346 sidecars on one doc); js-yaml
// dump of en/em-dash text is the exact corruption combo rule 17 guards against.
function asciiSafeValue(v) {
  if (typeof v === 'string') {
    return v
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"');
  }
  if (Array.isArray(v)) return v.map(asciiSafeValue);
  return v;
}

export async function writeSidecar(chapter, patch) {
  const sidecar = { ...chapter.sidecar, ...patch };
  // sanitize derived EN fields only; `title` stays verbatim-faithful to the source
  for (const k of ['summary', 'keywords']) {
    if (k in sidecar) sidecar[k] = asciiSafeValue(sidecar[k]);
  }
  await writeFile(chapter.sidecarPath, yaml.dump(sidecar, { lineWidth: -1, noRefs: true }), 'utf8');
  return sidecar;
}
