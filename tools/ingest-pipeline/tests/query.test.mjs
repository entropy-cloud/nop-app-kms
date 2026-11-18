// tests/query.test.mjs — consumer search tool: walker and scoring contracts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { score, walkDocs } = await import(path.join(here, '..', 'query.mjs'));

test('score: term frequency + phrase bonus', () => {
  const terms = ['hand', 'tapping', 'card', 'reader'];
  const scattered = 'the card was read by a reader near the hand tap';
  const phrase = 'Hand tapping card reader icon';
  assert.ok(score(phrase, terms) > score(scattered, terms) * 2, 'phrase beats scattered');
  assert.equal(score('nothing relevant', terms), 0);
});

test('score: case-insensitive', () => {
  assert.ok(score('INTERCHANGE FEE', ['interchange']) > 0);
});

test('walkDocs yields a doc dir that is itself the corpus root', async () => {
  const root = path.join(here, 'fixtures', 'query-walk');
  const seen = [];
  for await (const d of walkDocs(root, 'org/system/doc-a')) seen.push(d);
  assert.deepEqual(seen, [path.join(root, 'org/system/doc-a').split(path.sep).join('/')].map((p) => p.split('/').join(path.sep)));
});
