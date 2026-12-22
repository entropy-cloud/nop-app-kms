// src/multipart.mjs — the bounded streaming multipart/form-data parser.
//
// One pass over the request body: a preamble is skipped to the first
// delimiter, each part's header block is capped and strictly CRLF, and the
// part body is streamed to a unique temp file while it is hashed and sniffed.
// Every part must be a named file part carrying a filename; the accepted set
// is further bounded by the file count and by the per-file/total byte limits.
//
// On any failure the current write stream is destroyed and awaited, the
// request iterator is returned (the request is destroyed only after the
// response is deliverable), and every temp file is unlinked. On success the
// returned files belong to the caller.

import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';

import { errorFor } from './errors.mjs';
import {
  contentTypesFor,
  detectFormat,
  formatOfContentType,
  formatOfFilename,
  magicFor,
  normalizeContentType,
  uploadContentTypes,
} from './formats.mjs';
import { sanitizeFilename } from './upload.mjs';

export const BOUNDARY_RE = /^[0-9A-Za-z'()+_,\-./:=? ]{1,70}$/;

const CRLFCRLF = Buffer.from('\r\n\r\n');
const MAX_HEADER_BYTES = 16 * 1024;

function magicError(format, index) {
  if (format === 'pdf') {
    return errorFor('invalid-pdf', 'Upload is not a PDF (missing %PDF- magic)', {
      field: 'files',
      index,
      expectedMagic: '%PDF-',
    });
  }
  return errorFor('invalid-format', `Upload is not a ${format} container`, {
    field: 'files',
    index,
    reason: 'magic-mismatch',
    format,
  });
}

function toBuffer(chunk) {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}

// Split on `;` outside a quoted string. Backslash escapes are kept for the
// caller's unquoting step.
function splitParameters(value) {
  const parts = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quoted) {
      current += char;
      if (char === '\\' && index + 1 < value.length) {
        current += value[index + 1];
        index += 1;
      } else if (char === '"') {
        quoted = false;
      }
    } else if (char === '"') {
      quoted = true;
      current += char;
    } else if (char === ';') {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

function unquote(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([\s\S])/g, '$1');
  }
  return value;
}

// The one place that extracts and validates the boundary from the raw header.
// A wrong media type, a missing boundary or one outside the RFC-safe alphabet
// is a 415 before any body byte is read.
export function multipartBoundary(rawHeader) {
  const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const parts = splitParameters(String(header ?? ''));
  const mediaType = (parts.shift() ?? '').trim().toLowerCase();
  if (mediaType !== 'multipart/form-data') {
    throw errorFor('invalid-content-type', 'Expected Content-Type: multipart/form-data', {
      expected: 'multipart/form-data',
    });
  }
  let boundary = null;
  for (const part of parts) {
    const equals = part.indexOf('=');
    if (equals < 0) continue;
    if (part.slice(0, equals).trim().toLowerCase() !== 'boundary') continue;
    boundary = unquote(part.slice(equals + 1).trim());
    break;
  }
  if (typeof boundary !== 'string' || !BOUNDARY_RE.test(boundary) || boundary.endsWith(' ')) {
    throw errorFor('invalid-content-type', 'multipart/form-data requires a valid boundary', {
      expected: 'multipart/form-data',
    });
  }
  return boundary;
}

function parseHeaderBlock(text) {
  const headers = new Map();
  if (text === '') return headers;
  for (const line of text.split('\r\n')) {
    if (line === '') continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      throw errorFor('bad-request', 'Malformed multipart header line', { reason: 'malformed-header' });
    }
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(name)) {
      throw errorFor('bad-request', 'Malformed multipart header name', { reason: 'malformed-header' });
    }
    if (headers.has(name)) {
      throw errorFor('bad-request', `Duplicate multipart header: ${name}`, { field: name });
    }
    headers.set(name, line.slice(colon + 1).trim());
  }
  return headers;
}

function parseDisposition(value, index) {
  if (typeof value !== 'string' || value === '') {
    throw errorFor('invalid-parameter', 'Multipart part requires Content-Disposition', {
      field: 'parts',
      index,
    });
  }
  const parts = splitParameters(value);
  const kind = (parts.shift() ?? '').trim().toLowerCase();
  if (kind !== 'form-data') {
    throw errorFor('invalid-parameter', 'Multipart part Content-Disposition must be form-data', {
      field: 'parts',
      index,
    });
  }
  const params = {};
  for (const part of parts) {
    const equals = part.indexOf('=');
    if (equals < 0) continue;
    const key = part.slice(0, equals).trim().toLowerCase();
    params[key] = unquote(part.slice(equals + 1).trim());
  }
  return params;
}

// RFC 5987 extended value: charset'language'percent-encoded-value.
function decodeExtendedValue(raw, index) {
  const match = /^([^']*)'([^']*)'(.*)$/.exec(raw);
  if (!match) {
    throw errorFor('bad-request', 'Malformed filename* parameter', { field: 'filename', index });
  }
  const charset = match[1].toLowerCase();
  if (charset !== '' && charset !== 'utf-8') {
    throw errorFor('bad-request', `Unsupported filename* charset: ${charset}`, {
      field: 'filename',
      index,
    });
  }
  try {
    return decodeURIComponent(match[3]);
  } catch {
    throw errorFor('bad-request', 'filename* is not valid percent-encoded UTF-8', {
      field: 'filename',
      index,
    });
  }
}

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

export async function parseMultipart(
  req,
  { boundary, tmpDir, maxFiles, maxFileBytes, maxFileBytesByFormat = null, maxTotalBytes } = {},
) {
  if (typeof boundary !== 'string' || !BOUNDARY_RE.test(boundary) || boundary.endsWith(' ')) {
    throw new TypeError('parseMultipart requires a valid boundary');
  }
  if (typeof tmpDir !== 'string' || tmpDir === '') throw new TypeError('tmpDir is required');
  for (const [name, value] of [
    ['maxFiles', maxFiles],
    ['maxFileBytes', maxFileBytes],
    ['maxTotalBytes', maxTotalBytes],
  ]) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new TypeError(`${name} must be a positive integer`);
    }
  }
  if (
    maxFileBytesByFormat !== null &&
    (typeof maxFileBytesByFormat !== 'object' || Array.isArray(maxFileBytesByFormat))
  ) {
    throw new TypeError('maxFileBytesByFormat must be an object when provided');
  }

  await mkdir(tmpDir, { recursive: true });

  const source = typeof req?.iterator === 'function' ? req.iterator({ destroyOnReturn: false }) : req;
  const iterator =
    typeof source?.[Symbol.asyncIterator] === 'function'
      ? source[Symbol.asyncIterator]()
      : typeof source?.next === 'function'
        ? source
        : null;
  if (!iterator) throw new TypeError('parseMultipart requires an async iterable request body');

  const firstDelimiter = Buffer.from(`--${boundary}`, 'latin1');
  const delimiter = Buffer.from(`\r\n--${boundary}`, 'latin1');
  const keep = delimiter.length + 4;

  const files = [];
  const staged = [];
  let totalBytes = 0;
  let partIndex = 0;
  let current = null;
  let state = 'preamble';
  let headerBuffer = Buffer.alloc(0);
  let buffer = Buffer.alloc(0);
  let iteratorDone = false;
  let ok = false;

  async function returnIterator() {
    if (iteratorDone) return;
    iteratorDone = true;
    if (typeof iterator.return === 'function') {
      try {
        await iterator.return();
      } catch {
        // The request is already unusable; cleanup continues.
      }
    }
  }

  async function startPart(headers) {
    const index = partIndex;
    partIndex += 1;
    const disposition = parseDisposition(headers.get('content-disposition'), index);
    let filename = disposition.filename;
    if (disposition['filename*'] !== undefined) {
      filename = decodeExtendedValue(disposition['filename*'], index);
    }
    if (disposition.name !== 'file' || filename === undefined) {
      throw errorFor('invalid-parameter', 'Only named file parts with a filename are accepted', {
        field: 'parts',
        index,
      });
    }
    if (files.length >= maxFiles) {
      throw errorFor('invalid-parameter', `At most ${maxFiles} files are accepted`, {
        field: 'files',
        allowed: maxFiles,
      });
    }

    // The part headers name the format: a registered Content-Type, or the
    // filename extension when the type is missing or application/octet-stream.
    // Any other unregistered type is refused even when the filename looks known.
    const rawContentType = headers.get('content-type');
    const mediaType = normalizeContentType(rawContentType);
    const inferFromName = mediaType === '' || mediaType === 'application/octet-stream';
    const hint = inferFromName ? formatOfFilename(filename) : formatOfContentType(mediaType);
    if (hint === null) {
      throw errorFor(
        'invalid-content-type',
        `Expected a registered document Content-Type${inferFromName ? ' or filename extension' : ''}, got ${JSON.stringify(rawContentType ?? null)}`,
        { field: 'files', index, expected: uploadContentTypes() },
      );
    }
    const safeName = sanitizeFilename(filename, hint);
    const identity = detectFormat({ filename: safeName, contentType: mediaType });
    if (identity.error === 'ambiguous-format') {
      throw errorFor('invalid-format', 'Content type and filename extension disagree', {
        field: 'files',
        index,
        reason: 'ambiguous-format',
        contentTypeFormat: identity.contentTypeFormat,
        filenameFormat: identity.filenameFormat,
      });
    }
    if (identity.error) {
      throw errorFor('invalid-content-type', 'Unsupported document Content-Type', {
        field: 'files',
        index,
        expected: uploadContentTypes(),
      });
    }
    const resolvedMaxBytes = maxFileBytesByFormat?.[identity.format] ?? maxFileBytes;
    if (!Number.isInteger(resolvedMaxBytes) || resolvedMaxBytes <= 0) {
      throw new TypeError(`no positive upload limit for format ${identity.format}`);
    }

    const tempPath = path.join(tmpDir, `upload-${randomBytes(8).toString('hex')}.part`);
    const out = createWriteStream(tempPath, { flags: 'wx' });
    // A write error is surfaced by finished(out) at the end; this listener only
    // prevents an unhandled 'error' event from crashing the process mid-stream.
    out.on('error', () => {});
    staged.push(tempPath);
    current = {
      out,
      path: tempPath,
      hash: createHash('sha256'),
      size: 0,
      filename: safeName,
      contentType: contentTypesFor(identity.format)[0],
      format: identity.format,
      detectedBy: identity.detectedBy,
      magic: magicFor(identity.format),
      maxBytes: resolvedMaxBytes,
      index,
      prefix: Buffer.alloc(0),
    };
  }

  async function writePart(data) {
    if (data.length === 0) return;
    if (current.magic !== null && current.prefix.length < current.magic.length) {
      const take = Math.min(current.magic.length - current.prefix.length, data.length);
      current.prefix = Buffer.concat([current.prefix, data.subarray(0, take)]);
      if (current.prefix.length === current.magic.length && !current.prefix.equals(current.magic)) {
        throw magicError(current.format, current.index);
      }
    }
    current.size += data.length;
    if (current.size > current.maxBytes) {
      throw errorFor('upload-too-large', `File ${current.index} exceeds ${current.maxBytes} bytes`, {
        field: 'files',
        index: current.index,
        maxBytes: current.maxBytes,
      });
    }
    if (totalBytes + current.size > maxTotalBytes) {
      throw errorFor('upload-too-large', `Batch exceeds ${maxTotalBytes} bytes`, {
        field: 'files',
        index: current.index,
        maxBytes: maxTotalBytes,
      });
    }
    current.hash.update(data);
    if (!current.out.write(data)) await once(current.out, 'drain');
  }

  async function closePart() {
    if (current.size === 0) {
      throw errorFor('upload-empty', 'Upload part is empty', {
        field: 'files',
        index: current.index,
      });
    }
    if (current.magic !== null && !current.prefix.equals(current.magic)) {
      throw magicError(current.format, current.index);
    }
    const part = current;
    part.out.end();
    await finished(part.out);
    current = null;
    totalBytes += part.size;
    files.push({
      path: part.path,
      size: part.size,
      sha256: part.hash.digest('hex'),
      filename: part.filename,
      contentType: part.contentType,
      format: part.format,
      detectedBy: part.detectedBy,
    });
  }

  try {
    while (true) {
      const next = await iterator.next();
      if (next.done) {
        iteratorDone = true;
        break;
      }
      const chunk = toBuffer(next.value);
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;

      while (true) {
        if (state === 'preamble') {
          const index = buffer.indexOf(firstDelimiter);
          if (index < 0) {
            if (buffer.length > firstDelimiter.length + 2) {
              buffer = buffer.subarray(buffer.length - (firstDelimiter.length + 2));
            }
            break;
          }
          const after = index + firstDelimiter.length;
          if (buffer.length < after + 2) {
            buffer = buffer.subarray(index);
            break;
          }
          if (buffer[after] === 0x2d && buffer[after + 1] === 0x2d) {
            buffer = buffer.subarray(after + 2);
            state = 'done';
            await returnIterator();
            break;
          }
          if (buffer[after] !== 0x0d || buffer[after + 1] !== 0x0a) {
            // Boundary text inside the preamble: keep looking.
            buffer = buffer.subarray(after);
            continue;
          }
          buffer = buffer.subarray(after + 2);
          headerBuffer = Buffer.alloc(0);
          state = 'headers';
          continue;
        }

        if (state === 'headers') {
          const combined = headerBuffer.length ? Buffer.concat([headerBuffer, buffer]) : buffer;
          const end = combined.indexOf(CRLFCRLF);
          if (end < 0) {
            headerBuffer = combined;
            buffer = Buffer.alloc(0);
            if (headerBuffer.length > MAX_HEADER_BYTES) {
              throw errorFor('bad-request', 'Multipart header block is too large', {
                reason: 'header-too-large',
                maxBytes: MAX_HEADER_BYTES,
              });
            }
            break;
          }
          const head = combined.subarray(0, end);
          buffer = combined.subarray(end + 4);
          headerBuffer = Buffer.alloc(0);
          if (head.length > MAX_HEADER_BYTES) {
            throw errorFor('bad-request', 'Multipart header block is too large', {
              reason: 'header-too-large',
              maxBytes: MAX_HEADER_BYTES,
            });
          }
          const text = head.toString('latin1');
          for (let index = 0; index < text.length; index += 1) {
            if (text[index] === '\n' && (index === 0 || text[index - 1] !== '\r')) {
              throw errorFor('bad-request', 'Multipart headers must use CRLF', { reason: 'bare-lf' });
            }
          }
          await startPart(parseHeaderBlock(text));
          state = 'body';
          continue;
        }

        if (state === 'body') {
          const index = buffer.indexOf(delimiter);
          if (index < 0) {
            const writable = buffer.length - keep;
            if (writable > 0) {
              await writePart(buffer.subarray(0, writable));
              buffer = buffer.subarray(writable);
            }
            break;
          }
          if (index > 0) {
            await writePart(buffer.subarray(0, index));
            buffer = buffer.subarray(index);
          }
          if (buffer.length < delimiter.length + 2) break;
          buffer = buffer.subarray(delimiter.length);
          state = 'delimiter';
          continue;
        }

        if (state === 'delimiter') {
          if (buffer.length < 2) break;
          if (buffer[0] === 0x2d && buffer[1] === 0x2d) {
            buffer = buffer.subarray(2);
            await closePart();
            state = 'done';
            await returnIterator();
            break;
          }
          if (buffer[0] === 0x0d && buffer[1] === 0x0a) {
            buffer = buffer.subarray(2);
            await closePart();
            state = 'headers';
            continue;
          }
          // Not a real delimiter after all: restore it as part content.
          await writePart(Buffer.concat([delimiter, buffer.subarray(0, 2)]));
          buffer = buffer.subarray(2);
          state = 'body';
          continue;
        }

        buffer = Buffer.alloc(0);
        break;
      }

      if (state === 'done') break;
    }

    if (state !== 'done') {
      if (state === 'preamble') {
        throw errorFor('upload-empty', 'Multipart body has no file parts', { field: 'file' });
      }
      throw errorFor('bad-request', 'Unterminated multipart body', { reason: 'unterminated' });
    }
    if (files.length === 0) {
      throw errorFor('upload-empty', 'Multipart body has no file parts', { field: 'file' });
    }
    ok = true;
    return { files, totalBytes };
  } catch (error) {
    if (current) {
      const stream = current.out;
      current = null;
      await destroyAndWait(stream);
    }
    throw error;
  } finally {
    if (!ok) {
      await returnIterator();
      for (const stagedPath of staged.reverse()) {
        await unlink(stagedPath).catch(() => {});
      }
    }
  }
}
