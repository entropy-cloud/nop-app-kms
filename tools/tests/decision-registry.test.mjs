// decision-registry.test.mjs — 决策登记表校验/查询（G4-WI9）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRegistry, parseRegistry, queryRegistry, STATUSES } from '../decision-registry.mjs';

const REAL = new URL('../../docs/analysis/2026-12-22-0700-erp-convergence-decision-registry.md', import.meta.url);
const realText = () => readFileSync(REAL, 'utf8');

const synthetic = (json) => `| id | date | topic | decision | status | evidence | alternatives | query |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D-01 | 2026-01-01 | t | d | decided | e | a | q |

## decisions-json

\`\`\`json
${JSON.stringify(json, null, 2)}
\`\`\`
`;

const base = () => [{
  id: 'D-01', date: '2026-01-01', topic: 't', decision: 'd', status: 'decided',
  evidence: ['e'], alternatives: ['a'], query: ['q'],
}];

test('真实 erp 登记表通过校验', () => {
  assert.deepEqual(checkRegistry(realText()), []);
  const { json } = parseRegistry(realText());
  assert.ok(json.length >= 3);
  for (const d of json) assert.ok(STATUSES.includes(d.status));
});

test('查询：按 id/query 词命中；无匹配返回空', () => {
  assert.equal(queryRegistry(realText(), 'P3')[0].id, 'D-02');
  assert.equal(queryRegistry(realText(), 'bypass')[0].id, 'D-01');
  assert.deepEqual(queryRegistry(realText(), 'zzz-no-such-term'), []);
});

test('篡改 JSON 副本的 status → 校验失败', () => {
  const json = base(); json[0].status = 'implemented';
  const errors = checkRegistry(synthetic(json));
  assert.ok(errors.some((e) => /status differs/.test(e)), errors.join('\n'));
});

test('JSON 缺少表格里的 id → 校验失败', () => {
  const errors = checkRegistry(synthetic([]));
  assert.ok(errors.some((e) => /D-01.*in the table but not in decisions-json/.test(e)), errors.join('\n'));
});

test('重复 id / 非法 status / 缺字段 → 校验失败', () => {
  const dup = [...base(), ...base()];
  assert.ok(checkRegistry(synthetic(dup)).some((e) => /duplicate id D-01/.test(e)));
  const bad = base(); bad[0].status = 'maybe';
  assert.ok(checkRegistry(synthetic(bad)).some((e) => /bad status/.test(e)));
  const missing = base(); delete missing[0].query;
  assert.ok(checkRegistry(synthetic(missing)).some((e) => /query must be a non-empty array/.test(e)));
});

test('缺 decisions-json 段 / JSON 非法 → 校验失败', () => {
  const noSection = '| id | date | topic | decision | status | evidence | alternatives | query |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| D-01 | 2026-01-01 | t | d | decided | e | a | q |\n';
  assert.ok(checkRegistry(noSection).some((e) => /missing decisions-json/.test(e)));
  const badJson = noSection + '\n## decisions-json\n\n```json\n[{oops]\n```\n';
  assert.ok(checkRegistry(badJson).some((e) => /not valid JSON/.test(e)));
});
