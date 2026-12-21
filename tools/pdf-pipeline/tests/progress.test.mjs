// tests/progress.test.mjs — chunk-to-line buffering and stage-marker parsing.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TRUNCATION_MARKER, createLineSplitter, createProgressParser } from '../src/progress.mjs';

const STAGES = [
  'S0-structure-source',
  'S1-classify',
  'S2-convert',
  'S3-split',
  'S4-images',
  'S5-fidelity-review',
  'S6-acceptance',
  'S7-extract',
];

test('the line splitter reassembles lines across chunk boundaries', () => {
  const splitter = createLineSplitter();
  assert.deepEqual(splitter.push('>>> S0-struc'), []);
  assert.deepEqual(splitter.push('ture-source\n<<< S0'), ['>>> S0-structure-source']);
  assert.deepEqual(splitter.push('-structure-source done in 1s\r\n\nnext'), [
    '<<< S0-structure-source done in 1s',
    '',
  ]);
  assert.deepEqual(splitter.push(' line\n'), ['next line']);
  assert.deepEqual(splitter.flush(), []);
});

test('the line splitter flushes an unterminated remainder exactly once', () => {
  const splitter = createLineSplitter();
  assert.deepEqual(splitter.push('tail without newline'), []);
  assert.deepEqual(splitter.flush(), ['tail without newline']);
  assert.deepEqual(splitter.flush(), []);
});

test('the line splitter truncates one over-long line once and discards its remainder', () => {
  const splitter = createLineSplitter({ maxLineBytes: 4 });
  assert.deepEqual(splitter.push('abcdefgh'), [`abcd${TRUNCATION_MARKER}`]);
  assert.deepEqual(splitter.push('ijkl'), []);
  assert.deepEqual(splitter.push('mnop\nok\n'), ['ok']);
  assert.deepEqual(splitter.push('xy'), []);
  assert.deepEqual(splitter.flush(), ['xy']);
  assert.throws(() => createLineSplitter({ maxLineBytes: 0 }), TypeError);
});

test('the progress parser resolves start and done markers to 1-based indexes', () => {
  const parser = createProgressParser({ stages: STAGES });
  assert.deepEqual(parser.parse('>>> S0-structure-source'), {
    stage: 'S0-structure-source',
    stageIndex: 1,
  });
  assert.deepEqual(parser.parse('<<< S0-structure-source done in 12s'), {
    stage: 'S0-structure-source',
    stageIndex: 1,
  });
  assert.deepEqual(parser.parse('>>> S2-convert'), { stage: 'S2-convert', stageIndex: 3 });
  assert.deepEqual(parser.parse('<<< S7-extract done'), { stage: 'S7-extract', stageIndex: 8 });
});

test('the progress parser accepts the real CLI log prefix anywhere in the line', () => {
  const parser = createProgressParser({ stages: STAGES });
  assert.deepEqual(parser.parse('[12:00:00 analyzed-pipeline] >>> S2-convert'), {
    stage: 'S2-convert',
    stageIndex: 3,
  });
  assert.deepEqual(parser.parse('[12:00:01 analyzed-pipeline] <<< S2-convert done in 3s'), {
    stage: 'S2-convert',
    stageIndex: 3,
  });
  assert.deepEqual(parser.parse('  [12:00:02 analyzed-pipeline] >>> S0-structure-source'), {
    stage: 'S0-structure-source',
    stageIndex: 1,
  });
});

test('the progress parser ignores junk, unknown codes and non-markers', () => {
  const parser = createProgressParser({ stages: STAGES });
  for (const line of [
    '',
    'arbitrary text',
    '>>> S9-unknown',
    '<<< S9-unknown done',
    '>>> S1',
    'analyzed-pipeline: S1-classify',
    '[12:00:00 analyzed-pipeline] arbitrary message',
  ]) {
    assert.equal(parser.parse(line), null, line);
  }
  assert.equal(parser.parse(null), null);
  assert.throws(() => createProgressParser({ stages: [] }), TypeError);
});
