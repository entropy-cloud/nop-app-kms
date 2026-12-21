// src/upload.mjs — bounded streaming PDF intake.
//
// One named limit (`maxBytes`, from config.limits.maxUploadBytes) bounds the
// body; the JSON body limit on non-upload routes is a separate server setting.
// A rejected or aborted upload never leaves a temp file behind.

import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { finished } from 'node:stream/promises';

import { HttpError } from './errors.mjs';

const PDF_CONTENT_TYPE = 'application/pdf';
const MAGIC = Buffer.from('%PDF-', 'latin1');
const CONTROL_OR_QUOTE_RE = /[\u0000-\u001f\u007f"']/g;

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

export function sanitizeFilename(raw) {
  let name = typeof raw === 'string' ? raw : '';
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(CONTROL_OR_QUOTE_RE, '');
  name = name.replace(/\s+/g, ' ').trim();
  if (name === '' || name === '.' || name === '..') return 'upload.pdf';

  const stem = name.toLowerCase().endsWith('.pdf') ? name.slice(0, -4) : name;
  // Truncate the stem on a code-point boundary BEFORE forcing the extension:
  // 180 + 4 = 184 UTF-8 bytes, under the common 255-byte filename limit.
  const safeStem = truncateUtf8(stem, 180) || 'upload';
  return `${safeStem}.pdf`;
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

export async function receivePdf(req, { tmpDir, maxBytes, rawFilename }) {
  if (typeof tmpDir !== 'string' || tmpDir === '') throw new TypeError('tmpDir is required');
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new TypeError('maxBytes must be a positive integer');

  const contentType = String(headerValue(req, 'content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (contentType !== PDF_CONTENT_TYPE) {
    throw new UploadError(
      'invalid-content-type',
      `Expected Content-Type: ${PDF_CONTENT_TYPE}, got ${JSON.stringify(headerValue(req, 'content-type') ?? null)}`,
      { expected: PDF_CONTENT_TYPE },
    );
  }

  const declared = Number(headerValue(req, 'content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new UploadError('upload-too-large', `Upload exceeds ${maxBytes} bytes`, { maxBytes });
  }

  await mkdir(tmpDir, { recursive: true });
  const tempPath = path.join(tmpDir, `upload-${randomBytes(8).toString('hex')}.pdf`);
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
      if (prefix.length < MAGIC.length) {
        prefix = Buffer.concat([prefix, chunk.subarray(0, MAGIC.length - prefix.length)]);
        if (prefix.length === MAGIC.length && !prefix.equals(MAGIC)) {
          throw new UploadError('invalid-pdf', 'Upload is not a PDF (missing %PDF- magic)', {
            expectedMagic: '%PDF-',
          });
        }
      }
      size += chunk.length;
      if (size > maxBytes) {
        throw new UploadError('upload-too-large', `Upload exceeds ${maxBytes} bytes`, { maxBytes });
      }
      hash.update(chunk);
      if (!out.write(chunk)) await once(out, 'drain');
    });

    if (size === 0) throw new UploadError('upload-empty', 'Upload body is empty');
    if (!prefix.equals(MAGIC)) {
      throw new UploadError('invalid-pdf', 'Upload is not a PDF (missing %PDF- magic)', {
        expectedMagic: '%PDF-',
      });
    }
    out.end();
    await finished(out);
    ok = true;
    return {
      path: tempPath,
      size,
      sha256: hash.digest('hex'),
      filename: sanitizeFilename(rawFilename),
      contentType: PDF_CONTENT_TYPE,
    };
  } finally {
    if (!ok) {
      await destroyAndWait(out);
      await unlink(tempPath).catch(() => {});
    }
  }
}
