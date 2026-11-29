// tests/skill.test.mjs — structural guard for the nop-wiki operational skill.
// It exists, stays short, keeps the nop- prefix, and names every CLI verb and
// stop condition. This checks the skill's shape only; it never calls a CLI or
// a live endpoint.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const skillDir = fileURLToPath(new URL('../../../.agents/skills/nop-wiki', import.meta.url));
const skillFile = path.join(skillDir, 'SKILL.md');

const REQUIRED_VERBS = [
  'plan', 'generate', 'next-page', 'submit-page', 'resume', 'finish',
  'check', 'lint', 'verify-evidence', 'review', 'reconcile', 'status', 'publish',
];
const REQUIRED_STOP_TOKENS = ['exit 2', 'stale', 'unresolved', 'workitems', 'decisions'];

test('nop-wiki skill exists and is readable', async () => {
  const text = await readFile(skillFile, 'utf8');
  assert.ok(text.trim().length > 0, 'skill file is empty');
});

test('nop-wiki skill stays under 120 lines', async () => {
  const text = await readFile(skillFile, 'utf8');
  const lines = text.split(/\r?\n/);
  assert.ok(lines.length <= 120, `skill is ${lines.length} lines (> 120)`);
});

test('nop-wiki skill uses the nop- prefix', () => {
  assert.match(path.basename(skillDir), /^nop-/, 'skill directory must carry the nop- prefix');
});

test('nop-wiki skill names every required CLI verb and exact command', async () => {
  const text = await readFile(skillFile, 'utf8');
  for (const verb of REQUIRED_VERBS) {
    assert.match(text, new RegExp(`\\b${verb}\\b`), `skill omits verb ${verb}`);
  }
  assert.match(text, /plan --source <corpus\|repo> --root <dir> --wiki <dir> --confirm-shape/);
  assert.match(text, /generate --wiki <dir>/);
  assert.match(text, /next-page --wiki <dir>/);
  assert.match(text, /submit-page --wiki <dir> --page <job\.path>/);
  assert.match(text, /resume --wiki <dir>/);
  assert.match(text, /finish --wiki <dir>/);
  assert.match(text, /check --wiki <dir>/);
  assert.match(text, /lint --wiki <dir>/);
  assert.match(text, /verify-evidence --wiki <dir>/);
  assert.match(text, /review --wiki <dir> --page <path>/);
  assert.match(text, /reconcile --wiki <dir>/);
  assert.match(text, /status --wiki <dir>/);
  assert.match(text, /publish --wiki <dir> --library <id>/);
});

test('nop-wiki skill states the no-hand-edit and human-ruling boundaries', async () => {
  const text = await readFile(skillFile, 'utf8');
  assert.match(text, /never hand-edit/i);
  assert.match(text, /under_review/);
  assert.match(text, /human ruling is required/i);
  assert.match(text, /agent never writes, edits, or approves a ruling/i);
  assert.match(text, /operator-owned/i);
  assert.match(text, /no silent retry/i);
});

test('nop-wiki skill names every stop condition and routes to workitems/decisions', async () => {
  const text = await readFile(skillFile, 'utf8');
  for (const token of REQUIRED_STOP_TOKENS) {
    assert.match(text, new RegExp(token, 'i'), `skill omits stop-condition token ${token}`);
  }
  assert.match(text, /retry/i);
  assert.match(text, /silent/i);
});

test('nop-wiki skill states the queue host loop and its failure stop', async () => {
  const text = await readFile(skillFile, 'utf8');
  assert.match(text, /meta\/run\.json/, 'run progress has one named home');
  assert.match(text, /status: complete/, 'host loop stops on a drained queue');
  assert.match(text, /--fail --reason <text>/, 'a failed page is submitted, not silently retried');
  assert.match(text, /snapshot is restored/i);
  assert.match(text, /page stays `failed`/);
  assert.match(text, /QT\*/);
});
