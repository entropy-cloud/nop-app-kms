// tests/formats.test.mjs — the one format registry: it equals the ingest
// pipeline's source list minus the refused html, and every helper is derived
// from it (extension, content type, magic family, stem and detection).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SOURCE_FORMATS } from '../../../tools/ingest-pipeline/src/core/source-adapter.mjs';
import { DETECTED_BY } from '../src/contract.mjs';
import {
  FORMATS,
  FORMAT_NAMES,
  contentTypesFor,
  detectFormat,
  extensionFor,
  formatOfContentType,
  formatOfFilename,
  magicFor,
  sourceStem,
  uploadContentTypes,
} from '../src/formats.mjs';

// The ingest list is the superset the service may hand over; html has no
// vetted converter, so the service refuses it. The test imports the ingest
// adapter, so `pnpm -C tools/ingest-pipeline install` is a prerequisite.
test('the registry is exactly the ingest source list minus html', () => {
  assert.deepEqual([...FORMAT_NAMES], SOURCE_FORMATS.filter((format) => format !== 'html'));
  assert.equal(FORMAT_NAMES.includes('html'), false);
});

test('every format has an extension, a content type, a container and a magic rule', () => {
  for (const entry of FORMATS) {
    assert.ok(entry.extensions.length >= 1, `${entry.format} has an extension`);
    assert.ok(entry.contentTypes.length >= 1, `${entry.format} has a content type`);
    assert.ok(['pdf', 'zip', 'cfb', 'text'].includes(entry.container), `${entry.format} has a container`);
    assert.ok(
      entry.magic === null || Buffer.isBuffer(entry.magic),
      `${entry.format} has an explicit magic rule (null means none)`,
    );
    if (entry.container === 'text') assert.equal(entry.magic === null || entry.format === 'rtf', true);
    assert.equal(contentTypesFor(entry.format), entry.contentTypes);
    assert.equal(extensionFor(entry.format), `.${entry.extensions[0]}`);
    assert.equal(magicFor(entry.format), entry.magic);
  }

  // The container families are shared, not one magic per format: the ZIP and
  // CFB groups must agree byte-for-byte.
  const zipMagic = FORMATS.filter((entry) => entry.container === 'zip').map((entry) => entry.magic);
  assert.equal(zipMagic.length > 1, true);
  for (const magic of zipMagic) assert.deepEqual(magic, zipMagic[0]);
  const cfbMagic = FORMATS.filter((entry) => entry.container === 'cfb').map((entry) => entry.magic);
  assert.equal(cfbMagic.length > 1, true);
  for (const magic of cfbMagic) assert.deepEqual(magic, cfbMagic[0]);
});

test('extensions and content types are unique across formats', () => {
  const extensions = FORMATS.flatMap((entry) => entry.extensions);
  assert.equal(new Set(extensions).size, extensions.length);
  const contentTypes = uploadContentTypes();
  assert.equal(new Set(contentTypes).size, contentTypes.length);
});

test('filename and content type lookups are case-insensitive and parameter-tolerant', () => {
  assert.equal(formatOfFilename('report.PDF'), 'pdf');
  assert.equal(formatOfFilename('deck.PptX'), 'pptx');
  assert.equal(formatOfFilename('notes.txt'), null);
  assert.equal(formatOfFilename('no-extension'), null);
  assert.equal(formatOfFilename(''), null);

  assert.equal(formatOfContentType('Application/PDF; charset=binary'), 'pdf');
  assert.equal(formatOfContentType('text/plain'), 'md');
  assert.equal(formatOfContentType('text/html'), null);
  assert.equal(formatOfContentType('application/octet-stream'), null);
  assert.equal(formatOfContentType(undefined), null);
});

test('sourceStem strips every registered extension case-insensitively', () => {
  assert.equal(sourceStem('manual.pdf'), 'manual');
  assert.equal(sourceStem('manual.PDF'), 'manual');
  assert.equal(sourceStem('report.docx'), 'report');
  assert.equal(sourceStem('deck.PPTX'), 'deck');
  assert.equal(sourceStem('notes.md'), 'notes');
  assert.equal(sourceStem('archive.rtf'), 'archive');
  // An unknown extension keeps the whole basename, like the ingest side.
  assert.equal(sourceStem('evil.txt'), 'evil.txt');
  assert.equal(sourceStem('no-extension'), 'no-extension');
  assert.equal(sourceStem('/tmp/x/report.xlsx'), 'report');
  assert.equal(sourceStem('my report.pdf'), 'my report');
});

test('detectFormat resolves identity and reports how it was detected', () => {
  const pdfBytes = Buffer.from('%PDF-1.4\n');
  assert.deepEqual(detectFormat({ filename: 'a.pdf', contentType: 'application/pdf' }), {
    format: 'pdf',
    detectedBy: 'content-type+extension',
  });
  assert.deepEqual(detectFormat({ filename: 'a.pdf', contentType: 'application/pdf', prefix: pdfBytes }), {
    format: 'pdf',
    detectedBy: 'content-type+extension',
  });
  assert.deepEqual(detectFormat({ filename: 'a.docx', contentType: 'application/octet-stream' }), {
    format: 'docx',
    detectedBy: 'filename-extension',
  });
  assert.deepEqual(detectFormat({ filename: 'plain', contentType: 'text/markdown' }), {
    format: 'md',
    detectedBy: 'content-type',
  });
  assert.deepEqual(detectFormat({ filename: 'a.docx', prefix: Buffer.from('PK\x03\x04') }), {
    format: 'docx',
    detectedBy: 'filename-extension',
  });
  // md has no magic: arbitrary bytes are accepted by the intake.
  assert.deepEqual(detectFormat({ filename: 'a.md', prefix: Buffer.from('not markdown') }), {
    format: 'md',
    detectedBy: 'filename-extension',
  });

  // Every registered detectedBy value is in the contract's closed set.
  assert.deepEqual([...DETECTED_BY], ['content-type+extension', 'content-type', 'filename-extension']);
});

test('detectFormat refuses unknown, ambiguous and magic-mismatched identities', () => {
  assert.deepEqual(detectFormat({ filename: 'a.txt', contentType: 'text/html' }), {
    error: 'unknown-format',
  });
  assert.deepEqual(detectFormat({}), { error: 'unknown-format' });

  assert.deepEqual(detectFormat({ filename: 'a.docx', contentType: 'application/pdf' }), {
    error: 'ambiguous-format',
    contentTypeFormat: 'pdf',
    filenameFormat: 'docx',
  });
  assert.deepEqual(detectFormat({ filename: 'a.pdf', contentType: 'text/plain' }), {
    error: 'ambiguous-format',
    contentTypeFormat: 'md',
    filenameFormat: 'pdf',
  });

  // A .docx that starts with the PDF magic is not a ZIP container.
  assert.deepEqual(detectFormat({ filename: 'a.docx', prefix: Buffer.from('%PDF-1.4') }), {
    error: 'magic-mismatch',
    format: 'docx',
  });
  // A .pdf that starts with a ZIP signature is not a PDF.
  assert.deepEqual(detectFormat({ filename: 'a.pdf', prefix: Buffer.from('PK\x03\x04') }), {
    error: 'magic-mismatch',
    format: 'pdf',
  });
  // A prefix shorter than the magic is already a mismatch.
  assert.deepEqual(detectFormat({ filename: 'a.doc', prefix: Buffer.from([0xd0, 0xcf]) }), {
    error: 'magic-mismatch',
    format: 'doc',
  });
  // The CFB and RTF magics accept their real prefixes.
  assert.equal(
    detectFormat({
      filename: 'a.doc',
      prefix: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    }).format,
    'doc',
  );
  assert.equal(detectFormat({ filename: 'a.rtf', prefix: Buffer.from('{\\rtf1') }).format, 'rtf');
});
