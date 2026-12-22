// Offline tests for the OOXML source inventory.
//
// The three committed OOXML fixtures are real packages; every refusal path is
// exercised with a crafted in-memory archive built by the shared build-zip
// helper. The ZIP reader itself has its own suite (tests/zip-reader.test.mjs).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ZIP_LIMITS, ZipError, openZip } from '../../../src/core/zip-reader.mjs';
import { buildZip, centralOffset } from '../../helpers/build-zip.mjs';
import { inventoryOoxml, parseHeadingStyles } from './ooxml-inventory.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const fixture = (path) => readFile(join(HERE, 'fixtures', path));

const code = (expected) => (err) => err instanceof ZipError && err.code === expected;

test('the docx fixture inventories headings, tables and paragraphs', async () => {
  const inventory = inventoryOoxml(await fixture('docx/requirements.docx'), 'docx');

  assert.deepEqual(inventory.mediaNames, []);
  assert.equal(inventory.mediaCount, 0);
  assert.equal(inventory.headingStyles, 24);
  assert.ok(inventory.tables >= 1);
  assert.ok(inventory.paragraphs > inventory.headingStyles);
});

test('the xlsx fixture inventories sheets, merges and non-empty sheets', async () => {
  const inventory = inventoryOoxml(await fixture('xlsx/nop-file-orm.xlsx'), 'xlsx');

  assert.deepEqual(inventory.sheetNames, ['目录', '配置', '域定义', '字典定义', 'nop_file_record']);
  assert.equal(inventory.sheets, 5);
  assert.equal(inventory.nonEmptySheets, 5);
  assert.ok(inventory.mergedCells > 0);
  assert.equal(inventory.mediaCount, 0);
});

test('the pptx fixture inventories slides and media', async () => {
  const inventory = inventoryOoxml(await fixture('pptx/crop-to-0.pptx'), 'pptx');

  assert.equal(inventory.slides, 3);
  assert.deepEqual(inventory.mediaNames, ['ppt/media/image1.png']);
  assert.equal(inventory.mediaCount, 1);
  assert.equal(inventory.tables, 0);
});

test('docx heading styles resolve from style outlineLvl, style names and direct outlineLvl', () => {
  const levels = parseHeadingStyles(`
    <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style>
      <w:style w:type="paragraph" w:styleId="Custom"><w:name w:val="Custom"/><w:pPr><w:outlineLvl w:val="3"/></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Something"/></w:style>
      <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
    </w:styles>
  `);

  assert.equal(levels.get('H1'), 1);
  assert.equal(levels.get('Custom'), 4);
  assert.equal(levels.get('Heading2'), 2);
  assert.equal(levels.has('Normal'), false);
});

test('docx counts a paragraph as a heading via style or direct outlineLvl', () => {
  const zip = buildZip([
    {
      name: 'word/document.xml',
      data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>
        <w:p><w:pPr><w:outlineLvl w:val="2"/></w:pPr><w:r><w:t>Direct</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr><w:r><w:t>Body</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      </w:body></w:document>`,
    },
    {
      name: 'word/styles.xml',
      data: `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style>
        <w:style w:type="paragraph" w:styleId="Body"><w:name w:val="Normal"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
      </w:styles>`,
    },
  ]);

  const inventory = inventoryOoxml(zip, 'docx');

  assert.equal(inventory.headingStyles, 2);
  assert.equal(inventory.tables, 1);
  assert.equal(inventory.paragraphs, 4);
});

test('xlsx counts a cached formula value and a shared string as non-empty, an empty cell as empty', () => {
  const zip = buildZip([
    {
      name: 'xl/workbook.xml',
      data: `<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheets>
        <x:sheet name="Data" sheetId="1"/><x:sheet name="Empty" sheetId="2"/>
      </x:sheets></x:workbook>`,
    },
    {
      name: 'xl/sharedStrings.xml',
      data: `<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:si><x:t>hello</x:t></x:si><x:si><x:t></x:t></x:si></x:sst>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row r="1">
        <x:c r="A1" t="s"><x:v>0</x:v></x:c>
        <x:c r="B1"><x:f>1+1</x:f><x:v>2</x:v></x:c>
      </x:row></x:sheetData><x:mergeCells><x:mergeCell ref="A1:B1"/></x:mergeCells></x:worksheet>`,
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      data: `<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row r="1">
        <x:c r="A1" t="s"><x:v>1</x:v></x:c>
      </x:row></x:sheetData></x:worksheet>`,
    },
  ]);

  const inventory = inventoryOoxml(zip, 'xlsx');

  assert.deepEqual(inventory.sheetNames, ['Data', 'Empty']);
  assert.equal(inventory.sheets, 2);
  assert.equal(inventory.nonEmptySheets, 1);
  assert.equal(inventory.mergedCells, 1);
});

test('a bad end-of-central-directory record is refused as zip-invalid', () => {
  assert.throws(() => openZip(Buffer.from('this is not a zip archive')), code('zip-invalid'));
});

test('a truncated entry is refused as zip-invalid', () => {
  const zip = buildZip([{ name: 'a.txt', data: 'hello world' }]);
  const central = centralOffset(zip);
  zip.writeUInt32LE(0x0fffffff, central + 20); // compressed size past the archive end

  const reader = openZip(zip);
  assert.throws(() => reader.read('a.txt'), (err) => err.code === 'zip-invalid' && err.detail === 'entry-data');
});

test('an encrypted entry is refused as zip-encrypted', () => {
  const zip = buildZip([{ name: 'a.txt', data: 'secret', flags: 0x1 }]);
  assert.throws(() => openZip(zip), code('zip-encrypted'));
});

test('ZIP64 markers are refused as zip64-unsupported', () => {
  const zip = buildZip([{ name: 'a.txt', data: 'hello' }]);
  zip.writeUInt16LE(0xffff, zip.length - 22 + 10);
  assert.throws(() => openZip(zip), code('zip64-unsupported'));

  const entryZip = buildZip([{ name: 'a.txt', data: 'hello' }]);
  entryZip.writeUInt32LE(0xffffffff, centralOffset(entryZip) + 24);
  assert.throws(() => openZip(entryZip), code('zip64-unsupported'));
});

test('a declared oversize entry is refused as zip-too-large', () => {
  const zip = buildZip([{ name: 'a.txt', data: 'hello' }]);
  zip.writeUInt32LE(ZIP_LIMITS.MAX_ENTRY_BYTES + 1, centralOffset(zip) + 24);
  assert.throws(() => openZip(zip), (err) => err.code === 'zip-too-large' && err.detail === 'entry-bytes');
});

test('too many entries and too many total bytes are refused as zip-too-large', () => {
  const many = buildZip([
    { name: 'a.txt', data: 'a' },
    { name: 'b.txt', data: 'b' },
    { name: 'c.txt', data: 'c' },
  ]);
  assert.throws(() => openZip(many, { limits: { ...ZIP_LIMITS, MAX_ENTRIES: 2 } }), code('zip-too-large'));

  const big = buildZip([
    { name: 'a.txt', data: Buffer.alloc(900, 1) },
    { name: 'b.txt', data: Buffer.alloc(900, 2) },
  ]);
  assert.throws(() => openZip(big, { limits: { ...ZIP_LIMITS, MAX_TOTAL_BYTES: 1000 } }), (err) => err.code === 'zip-too-large' && err.detail === 'total-bytes');
});

test('actual inflated output over the cap is refused, not only the declared size', () => {
  const zip = buildZip([{ name: 'bomb.txt', data: Buffer.alloc(4096, 1) }]);
  zip.writeUInt32LE(10, centralOffset(zip) + 24); // lie about the declared size

  const reader = openZip(zip, { limits: { ...ZIP_LIMITS, MAX_ENTRY_BYTES: 100 } });
  assert.throws(() => reader.read('bomb.txt'), (err) => err.code === 'zip-too-large' && err.detail === 'inflated-entry');
});

test('a missing entry is refused as zip-invalid', () => {
  const reader = openZip(buildZip([{ name: 'a.txt', data: 'hello' }]));
  assert.throws(() => reader.read('nope.txt'), (err) => err.code === 'zip-invalid' && err.detail === 'missing-entry');
});
