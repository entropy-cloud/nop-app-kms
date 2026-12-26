// tests/meta-yaml.test.mjs — the minimal YAML-subset reader: only the nested
// converter scalars of conversion/meta.yaml, everything else is ignored or
// malformed (never guessed).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readConverterMeta } from '../src/meta-yaml.mjs';

const META = [
  'format: docx',
  'target: md',
  'converter:',
  '  engine: nop-cli',
  "  version: '2.0'",
  '  argvTemplate:',
  '    - --input',
  '    - {input}',
  'source:',
  '  name: report.docx',
  '  sha256: abc',
  'summary:',
  '  extracted: 3',
  '',
].join('\n');

test('reads the nested converter scalars and ignores every other key', () => {
  assert.deepEqual(readConverterMeta(META), { engine: 'nop-cli', version: '2.0' });
});

test('quoted, bare and commented scalars are read', () => {
  assert.deepEqual(
    readConverterMeta(['converter:', '  engine: "officeparser"', '  version: 8.4.1 # pinned'].join('\n')),
    { engine: 'officeparser', version: '8.4.1' },
  );
  assert.deepEqual(
    readConverterMeta(['# a leading comment', 'converter:', "  version: '1'", '  engine: identity'].join('\n')),
    { engine: 'identity', version: '1' },
  );
  assert.deepEqual(
    readConverterMeta('converter:\r\n  engine: fake\r\n  version: "3"\r\n'),
    { engine: 'fake', version: '3' },
  );
});

test('a nested map or sequence under another converter key is not parsed as a scalar', () => {
  const text = ['converter:', '  engine: e', '  version: v', '  extra:', '    nested: 1', '  list:', '    - a'].join('\n');
  assert.deepEqual(readConverterMeta(text), { engine: 'e', version: 'v' });
});

test('missing, incomplete or malformed converter blocks are null', () => {
  const cases = [
    'format: md\ntarget: md\n',
    'converter:\n  engine: e\n',
    'converter:\n  version: v\n',
    'converter:\n  engine: e\n  version:\n',
    'converter:\n  engine: e\n  version: ~\n',
    'converter:\n  engine: e\n  version: null\n',
    'converter:\n  engine: e\n  version: |\n    block\n',
    'converter: {engine: e, version: v}\n',
    'converter:\n  engine: e\n  engine: second\n  version: v\n',
    'converter:\n  - engine\n',
    'not yaml at all',
    '',
  ];
  for (const text of cases) {
    assert.equal(readConverterMeta(text), null, JSON.stringify(text));
  }
  assert.equal(readConverterMeta(undefined), null);
  assert.equal(readConverterMeta(null), null);
});

test('path-bearing values are refused: provenance is path-free', () => {
  for (const value of ['/usr/local/bin/nop-cli', 'tools\\cli.mjs', 'C:/x']) {
    assert.equal(
      readConverterMeta(['converter:', `  engine: ${value}`, '  version: 1'].join('\n')),
      null,
      value,
    );
  }
});
