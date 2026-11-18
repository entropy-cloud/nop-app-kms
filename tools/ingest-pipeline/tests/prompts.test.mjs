// tests/prompts.test.mjs — renderer contract, guard law, library lint.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  parsePromptFile, loadPrompt, renderSegments, lintPromptLibrary,
  PrefixCacheGuard, PrefixViolationError, PromptError,
} from '../src/core/prompts.mjs';
import { PACKAGE_ROOT } from '../src/config.mjs';

const SAMPLE = `---
stage: S5-summaries
role: summarizer
output: yaml
---
<!-- system -->
You are a static system prompt.

<!-- user-prefix -->
Follow this schema. Static instructions.

<!-- user-data -->
Title: {title}
Body: {content}
`;

function tmpDir() {
  return mkdtemp(path.join(tmpdir(), 'ap-prompt-'));
}

test('parsePromptFile: three segments parsed, order enforced', () => {
  const p = parsePromptFile(SAMPLE, { file: 'sample.md' });
  assert.equal(p.stage, 'S5-summaries');
  assert.equal(p.role, 'summarizer');
  assert.equal(p.output, 'yaml');
  assert.equal(p.system, 'You are a static system prompt.');
  assert.equal(p.userPrefix, 'Follow this schema. Static instructions.');
  assert.equal(p.userData, 'Title: {title}\nBody: {content}');
});

test('parsePromptFile: missing segment / bad order rejected', () => {
  assert.throws(() => parsePromptFile('---\nstage: a\nrole: b\noutput: yaml\n---\nno segments', {}), /segment missing/);
  const bad = '---\nstage: a\nrole: b\noutput: yaml\n---\n'
    + '<!-- user-data -->\nD\n<!-- user-prefix -->\nP\n<!-- system -->\nS\n';
  assert.throws(() => parsePromptFile(bad, {}), /out of order/);
});

test('renderer: missing variable is a hard error listing the names', () => {
  const p = parsePromptFile(SAMPLE, {});
  assert.throws(() => renderSegments(p, { title: 'T' }), /unresolved variable\(s\) content/);
});

test('renderer: cross-segment variables are illegal (system keeps {name} literal only in user-data)', () => {
  // variable-like text in system does not get replaced and does not satisfy a missing var
  const withSysVar = SAMPLE.replace('You are a static system prompt.', 'You are {title} aware.');
  const p = parsePromptFile(withSysVar, {});
  const out = renderSegments(p, { title: 'T', content: 'C' });
  assert.equal(out.system, 'You are {title} aware.', 'system segment never interpolated');
});

test('renderer: brace injection in values is not re-scanned (single-pass substitution)', () => {
  const p = parsePromptFile(SAMPLE, {});
  const out = renderSegments(p, { title: '{content}', content: 'BODY' });
  assert.ok(out.userData.includes('Title: {content}'), 'injected braces survive verbatim');
  assert.ok(out.userData.includes('Body: BODY'));
  assert.equal(out.userData.match(/\{content\}/g).length, 1, 'injected placeholder NOT expanded');
});

test('PrefixCacheGuard: same prefix passes, second hash in same key fails strict / records warn', () => {
  const g = new PrefixCacheGuard({ strict: false });
  g.observe('S5', 'sys', 'pre');
  g.observe('S5', 'sys', 'pre'); // identical ok
  assert.equal(g.hasViolations(), false);
  g.observe('S5', 'sys', 'PREFIX CHANGED');
  assert.equal(g.hasViolations(), true);
  assert.equal(g.violations[0].stage, 'S5');

  const strict = new PrefixCacheGuard({ strict: true });
  strict.observe('S4-images:classify', 'a', 'b');
  assert.throws(() => strict.observe('S4-images:classify', 'a', 'different'), PrefixViolationError);
  // different prompt keys in the same stage do not collide (S4 uses classify + convert)
  strict.observe('S4-images:convert', 'a', 'b');
  assert.throws(() => strict.observe('S4-images:convert', 'a', 'zzz'), PrefixViolationError);
});

test('library lint: shipped prompts all parse, no variables outside user-data', async () => {
  const issues = await lintPromptLibrary(path.join(PACKAGE_ROOT, 'prompts'));
  assert.deepEqual(issues, [], issues.join('\n'));
});

test('library lint: var in user-prefix is flagged', async () => {
  const dir = await tmpDir();
  await writeFile(path.join(dir, 'bad.md'), SAMPLE.replace('Follow this schema. Static instructions.', 'Use {evil} here'));
  const issues = await lintPromptLibrary(dir);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /user-prefix/);
});

test('loadPrompt: all shipped prompts load and carry stage/role/output', async () => {
  for (const name of ['s1-classify', 's1-arbitrate', 's4-image-classify', 's4-image-convert', 's5-chapter-summary', 's5-doc-summary', 's6-verdict']) {
    const p = await loadPrompt(path.join(PACKAGE_ROOT, 'prompts'), name);
    assert.ok(p.stage && p.role && p.output, `${name} frontmatter complete`);
    assert.equal(p.name, name);
  }
  await assert.rejects(loadPrompt(path.join(PACKAGE_ROOT, 'prompts'), 'nope'), PromptError);
});
