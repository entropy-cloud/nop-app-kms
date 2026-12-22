// src/upload.mjs — bounded streaming document intake.
//
// The format registry decides what an upload is: the raw Content-Type (or, for
// multipart parts, the part headers) names the format, the filename extension
// corroborates it and the container magic must agree with the family. One
// per-format limit bounds the body; the JSON body limit on non-upload routes is
// a separate server setting. A rejected or aborted upload never leaves a temp
// file behind.

import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';

import { HttpError } from './errors.mjs';
import {
  contentTypesFor,
  detectFormat,
  extensionFor,
  formatOfContentType,
  formatOfFilename,
  magicFor,
  normalizeContentType,
  uploadContentTypes,
} from './formats.mjs';

const CONTROL_OR_QUOTE_RE = /[\u0000-\u001f\u007f"']/g;

// The stored filename is a safe basename of at most 184 UTF-8 bytes.
export const MAX_FILENAME_BYTES = 184;

export class UploadError extends HttpError {
  constructor(code, message, details) {
    super(code, message, details);
    this.name = 'UploadError';
  }
}

function truncateUtf8(value, maxBytes) {
  let bytes = 0;
  let out = '';
  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size;
    out += char;
  }
  return out;
}

// One safe basename for every format: separators and control characters are
// stripped, a registered extension is kept, and an unregistered one is kept as
// part of the stem with the format's extension appended (so `evil.txt` under
// application/pdf is still `evil.txt.pdf`). The stem budget is the filename
// limit minus the extension that is actually kept, so no format can produce an
// over-length name that validateJobRecord would reject later.
export function sanitizeFilename(raw, format = 'pdf') {
  const extension = extensionFor(format);
  let name = typeof raw === 'string' ? raw : '';
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(CONTROL_OR_QUOTE_RE, '');
  name = name.replace(/\s+/g, ' ').trim();
  if (name === '' || name === '.' || name === '..') return `upload${extension}`;

  const registered = formatOfFilename(name);
  const keptExtension = registered === null ? extension : path.extname(name);
  const stem = registered === null ? name : name.slice(0, name.length - keptExtension.length);
  const safeStem = truncateUtf8(stem, MAX_FILENAME_BYTES - Buffer.byteLength(keptExtension)) || 'upload';
  return `${safeStem}${keptExtension}`;
}

// The PDF code is kept for a PDF-family mismatch (the existing assertions), and
// every other format gets the registry's invalid-format with a stable reason.
function magicError(format, details = {}) {
  if (format === 'pdf') {
    return new UploadError('invalid-pdf', 'Upload is not a PDF (missing %PDF- magic)', {
      expectedMagic: '%PDF-',
      ...details,
    });
  }
  return new UploadError('invalid-format', `Upload is not a ${format} container`, {
    reason: 'magic-mismatch',
    format,
    ...details,
  });
}

function identityError(detection, details = {}) {
  if (detection.error === 'ambiguous-format') {
    return new UploadError('invalid-format', 'Content type and filename extension disagree', {
      reason: 'ambiguous-format',
      contentTypeFormat: detection.contentTypeFormat,
      filenameFormat: detection.filenameFormat,
      ...details,
    });
  }
  return new UploadError(
    'invalid-content-type',
    'Expected a registered document Content-Type',
    { expected: uploadContentTypes() },
  );
}

function headerValue(req, name) {
  const raw = req?.headers?.[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

// destroy() before the file was opened can still create it afterwards; wait for
// the stream to be fully closed before unlinking the temp path.
function destroyAndWait(stream) {
  return new Promise((resolve) => {
    if (stream.closed) {
      resolve();
      return;
    }
    stream.once('close', resolve);
    stream.destroy();
  });
}

async function collect(req, onChunk) {
  // destroyOnReturn:false keeps the request socket alive when a validation
  // failure stops the read, so the 4xx response can still be delivered.
  const source = typeof req.iterator === 'function' ? req.iterator({ destroyOnReturn: false }) : req;
  for await (const chunk of source) {
    await onChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
}

// One raw upload: the request Content-Type must be registered, the filename is
// sanitized for that format, and the body is streamed while its container magic
// and its resolved per-format limit are enforced.
export async function receiveUpload(
  req,
  { tmpDir, maxBytes, maxBytesByFormat = null, rawFilename } = {},
) {
  if (typeof tmpDir !== 'string' || tmpDir === '') throw new TypeError('tmpDir is required');
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new TypeError('maxBytes must be a positive integer');
  if (maxBytesByFormat !== null && (typeof maxBytesByFormat !== 'object' || Array.isArray(maxBytesByFormat))) {
    throw new TypeError('maxBytesByFormat must be an object when provided');
  }

  const rawContentType = headerValue(req, 'content-type');
  const contentType = normalizeContentType(rawContentType);
  const format = formatOfContentType(contentType);
  if (format === null) {
    throw new UploadError(
      'invalid-content-type',
      `Expected a registered document Content-Type, got ${JSON.stringify(rawContentType ?? null)}`,
      { expected: uploadContentTypes() },
    );
  }

  const filename = sanitizeFilename(rawFilename, format);
  const identity = detectFormat({ filename, contentType });
  if (identity.error) throw identityError(identity);
  const detectedFormat = identity.format;
  const magic = magicFor(detectedFormat);
  const resolvedMaxBytes = maxBytesByFormat?.[detectedFormat] ?? maxBytes;
  if (!Number.isInteger(resolvedMaxBytes) || resolvedMaxBytes <= 0) {
    throw new TypeError(`no positive upload limit for format ${detectedFormat}`);
  }

  const declared = Number(headerValue(req, 'content-length'));
  if (Number.isFinite(declared) && declared > resolvedMaxBytes) {
    throw new UploadError('upload-too-large', `Upload exceeds ${resolvedMaxBytes} bytes`, {
      maxBytes: resolvedMaxBytes,
    });
  }

  await mkdir(tmpDir, { recursive: true });
  const tempPath = path.join(
    tmpDir,
    `upload-${randomBytes(8).toString('hex')}${extensionFor(detectedFormat)}`,
  );
  const out = createWriteStream(tempPath, { flags: 'wx' });
  // A write error is surfaced by finished(out) at the end; this listener only
  // prevents an unhandled 'error' event from crashing the process mid-stream.
  out.on('error', () => {});

  const hash = createHash('sha256');
  let size = 0;
  let prefix = Buffer.alloc(0);
  let ok = false;

  try {
    await collect(req, async (chunk) => {
      if (magic !== null && prefix.length < magic.length) {
        prefix = Buffer.concat([prefix, chunk.subarray(0, magic.length - prefix.length)]);
        if (prefix.length === magic.length && !prefix.equals(magic)) {
          throw magicError(detectedFormat);
        }
      }
      size += chunk.length;
      if (size > resolvedMaxBytes) {
        throw new UploadError('upload-too-large', `Upload exceeds ${resolvedMaxBytes} bytes`, {
          maxBytes: resolvedMaxBytes,
        });
      }
      hash.update(chunk);
      if (!out.write(chunk)) await once(out, 'drain');
    });

    if (size === 0) throw new UploadError('upload-empty', 'Upload body is empty');
    if (magic !== null && !prefix.equals(magic)) throw magicError(detectedFormat);
    out.end();
    await finished(out);
    ok = true;
    return {
      path: tempPath,
      size,
      sha256: hash.digest('hex'),
      filename,
      contentType: contentTypesFor(detectedFormat)[0],
      format: detectedFormat,
      detectedBy: identity.detectedBy,
    };
  } finally {
    if (!ok) {
      await destroyAndWait(out);
      await unlink(tempPath).catch(() => {});
    }
  }
}
