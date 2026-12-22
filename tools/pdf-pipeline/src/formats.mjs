// src/formats.mjs — the one format registry of the service.
//
// Every intake decision (content type, filename extension, container magic,
// canonical content type, workdir stem) is derived from this table; upload,
// multipart, the job record, capabilities and OpenAPI never keep a second list.
// Magic validates the container family only: a .docx and a .xlsx share the ZIP
// signature, so the extension plus the content type decide the format and the
// magic decides whether the bytes can be that container at all.

import path from 'node:path';

import { DETECTED_BY } from './contract.mjs';

// The closed detectedBy vocabulary, destructured once so a typo cannot drift
// from the contract the job record validates against.
const [DETECTED_BY_BOTH, DETECTED_BY_TYPE, DETECTED_BY_NAME] = DETECTED_BY;

const PDF_MAGIC = Buffer.from('%PDF-', 'latin1');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const RTF_MAGIC = Buffer.from('{\\rtf', 'latin1');

// Order matches the ingest pipeline's SOURCE_FORMATS minus the refused html, so
// the consistency test can compare the two lists directly.
export const FORMATS = Object.freeze(
  [
    {
      format: 'pdf',
      extensions: ['pdf'],
      contentTypes: ['application/pdf'],
      container: 'pdf',
      magic: PDF_MAGIC,
    },
    {
      format: 'docx',
      extensions: ['docx'],
      contentTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      container: 'zip',
      magic: ZIP_MAGIC,
    },
    {
      format: 'pptx',
      extensions: ['pptx'],
      contentTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
      container: 'zip',
      magic: ZIP_MAGIC,
    },
    {
      format: 'xlsx',
      extensions: ['xlsx'],
      contentTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      container: 'zip',
      magic: ZIP_MAGIC,
    },
    {
      format: 'doc',
      extensions: ['doc'],
      contentTypes: ['application/msword'],
      container: 'cfb',
      magic: CFB_MAGIC,
    },
    {
      format: 'xls',
      extensions: ['xls'],
      contentTypes: ['application/vnd.ms-excel'],
      container: 'cfb',
      magic: CFB_MAGIC,
    },
    {
      format: 'ppt',
      extensions: ['ppt'],
      contentTypes: ['application/vnd.ms-powerpoint'],
      container: 'cfb',
      magic: CFB_MAGIC,
    },
    {
      format: 'odt',
      extensions: ['odt'],
      contentTypes: ['application/vnd.oasis.opendocument.text'],
      container: 'zip',
      magic: ZIP_MAGIC,
    },
    {
      format: 'ods',
      extensions: ['ods'],
      contentTypes: ['application/vnd.oasis.opendocument.spreadsheet'],
      container: 'zip',
      magic: ZIP_MAGIC,
    },
    {
      format: 'odp',
      extensions: ['odp'],
      contentTypes: ['application/vnd.oasis.opendocument.presentation'],
      container: 'zip',
      magic: ZIP_MAGIC,
    },
    {
      format: 'rtf',
      extensions: ['rtf'],
      contentTypes: ['application/rtf', 'text/rtf'],
      container: 'text',
      magic: RTF_MAGIC,
    },
    {
      format: 'md',
      extensions: ['md'],
      contentTypes: ['text/markdown', 'text/x-markdown', 'text/plain'],
      container: 'text',
      magic: null,
    },
  ].map((entry) =>
    Object.freeze({
      ...entry,
      extensions: Object.freeze(entry.extensions),
      contentTypes: Object.freeze(entry.contentTypes),
    }),
  ),
);

export const FORMAT_NAMES = Object.freeze(FORMATS.map((entry) => entry.format));

const BY_FORMAT = new Map(FORMATS.map((entry) => [entry.format, entry]));

export function formatEntry(format) {
  return BY_FORMAT.get(String(format)) ?? null;
}

export function isRegisteredFormat(format) {
  return BY_FORMAT.has(String(format));
}

// Registered extension of a filename ('' when it has none), lowercased.
export function extensionOf(name) {
  return path.extname(String(name ?? '')).slice(1).toLowerCase();
}

export function formatOfFilename(name) {
  const extension = extensionOf(name);
  if (extension === '') return null;
  for (const entry of FORMATS) {
    if (entry.extensions.includes(extension)) return entry.format;
  }
  return null;
}

// Strips media-type parameters and lowercases; '' when the header is absent.
export function normalizeContentType(raw) {
  return String(raw ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

export function formatOfContentType(type) {
  const mediaType = normalizeContentType(type);
  if (mediaType === '') return null;
  for (const entry of FORMATS) {
    if (entry.contentTypes.includes(mediaType)) return entry.format;
  }
  return null;
}

export function contentTypesFor(format) {
  return formatEntry(format)?.contentTypes ?? null;
}

export function extensionsFor(format) {
  return formatEntry(format)?.extensions ?? null;
}

// With the dot: `.docx`. The stem budget and the forced extension both use it.
export function extensionFor(format) {
  const entry = formatEntry(format);
  if (entry === null) throw new TypeError(`unknown format: ${JSON.stringify(format)}`);
  return `.${entry.extensions[0]}`;
}

export function magicFor(format) {
  return formatEntry(format)?.magic ?? null;
}

// The workdir stem for one stored input filename: the registered extension is
// stripped case-insensitively, an unknown one keeps the whole basename (the
// same rule as the ingest pipeline's sourceStem).
export function sourceStem(name) {
  const base = path.basename(String(name ?? ''));
  const format = formatOfFilename(base);
  if (format === null) return base;
  return base.slice(0, base.length - extensionFor(format).length);
}

// Every raw upload content type, in registry order. The multipart form type is
// added by the route registry, which owns that second intake shape.
export function uploadContentTypes() {
  return FORMATS.flatMap((entry) => entry.contentTypes);
}

// Identity is content type + filename extension; magic only validates the
// container family. Returns {format, detectedBy} or {error, ...}:
//   unknown-format    neither identity source is registered
//   ambiguous-format  both are registered but disagree
//   magic-mismatch    the buffered prefix cannot be the resolved container
export function detectFormat({ filename, contentType, prefix } = {}) {
  const byType = formatOfContentType(contentType);
  const byName = formatOfFilename(filename);
  if (byType !== null && byName !== null && byType !== byName) {
    return { error: 'ambiguous-format', contentTypeFormat: byType, filenameFormat: byName };
  }
  const format = byType ?? byName;
  if (format === null) return { error: 'unknown-format' };
  const detectedBy =
    byType !== null && byName !== null
      ? DETECTED_BY_BOTH
      : byType !== null
        ? DETECTED_BY_TYPE
        : DETECTED_BY_NAME;

  if (prefix !== undefined && prefix !== null) {
    const magic = magicFor(format);
    if (magic !== null) {
      const head = Buffer.from(prefix);
      if (head.length < magic.length || !head.subarray(0, magic.length).equals(magic)) {
        return { error: 'magic-mismatch', format };
      }
    }
  }
  return { format, detectedBy };
}
