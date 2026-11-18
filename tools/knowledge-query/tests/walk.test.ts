// tests/walk.test.ts — corpus traversal with pipeline-version and S5 gating.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { walkDocs } from '../src/walk.ts';

function makeCorpus() {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-walk-'));
  const state = (pipeline: string, s5: string) => `target: x
pipeline: ${pipeline}
stages:
  S5-fidelity-review:
    status: ${s5}
`;
  // 4-segment target (org-a style org/system/sub/doc), S5 done
  const four = path.join(root, 'org-a', 'specs', 'Consumer-Web-Service', 'doc-a');
  mkdirSync(four, { recursive: true });
  writeFileSync(path.join(four, 'state.yaml'), state('analyzed-pipeline-v1', 'done'));
  // 2-segment target (org/doc), S5 done
  const two = path.join(root, 'org-a-v2', 'doc-b');
  mkdirSync(two, { recursive: true });
  writeFileSync(path.join(two, 'state.yaml'), state('analyzed-pipeline-v1', 'done'));
  // S5 pending -> excluded
  const pending = path.join(root, 'orgx', 'doc-c');
  mkdirSync(pending, { recursive: true });
  writeFileSync(path.join(pending, 'state.yaml'), state('analyzed-pipeline-v1', 'pending'));
  // wrong pipeline -> excluded
  const wrong = path.join(root, 'orgx', 'doc-d');
  mkdirSync(wrong, { recursive: true });
  writeFileSync(path.join(wrong, 'state.yaml'), state('other-pipeline-v9', 'done'));
  // half-built dir (only outline, no state.yaml) -> skipped, sibling still found
  const half = path.join(root, 'orgy', 'half-built');
  mkdirSync(half, { recursive: true });
  writeFileSync(path.join(half, 'outline.yaml'), 'entries: []\n');
  const sib = path.join(root, 'orgy', 'doc-e');
  mkdirSync(sib, { recursive: true });
  writeFileSync(path.join(sib, 'state.yaml'), state('analyzed-pipeline-v1', 'skipped'));
  // deep dir below a doc root must not be descended into
  mkdirSync(path.join(four, 'split', 'chapters', 'nested'), { recursive: true });
  writeFileSync(
    path.join(four, 'split', 'chapters', 'nested', 'state.yaml'),
    state('analyzed-pipeline-v1', 'done'),
  );
  return root;
}

void test('walkDocs: gates on pipeline id + S5 done, any target depth, no descent into doc roots', async () => {
  const root = makeCorpus();
  try {
    const found = [];
    for await (const { dir, state } of walkDocs(root)) {
      found.push([path.relative(root, dir), state.pipeline]);
    }
    assert.deepEqual(found.map((f) => f[0]).sort(), [
      path.join('org-a-v2', 'doc-b'),
      path.join('org-a', 'specs', 'Consumer-Web-Service', 'doc-a'),
      path.join('orgy', 'doc-e'),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('walkDocs: nonexistent root yields nothing', async () => {
  const found = [];
  for await (const hit of walkDocs('/nonexistent/kqs/root')) found.push(hit);
  assert.equal(found.length, 0);
});

void test('walkDocs: root itself carrying state.yaml is yielded directly', async () => {
  const root = makeCorpus();
  try {
    const docRoot = path.join(root, 'org-a-v2', 'doc-b');
    const found = [];
    for await (const { dir } of walkDocs(docRoot)) found.push(dir);
    assert.deepEqual(found, [docRoot]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
