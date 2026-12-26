// tests/tables.test.ts — data/*.csv as first-class table-row docs (improvement design §7,
// WI-T1): RFC4180 parse, empty-cell compaction, synthetic targets, kind gating.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { parseCsvRows, tableDoc, walkTables } from '../src/tables.ts';
import { search } from '../src/search.ts';
import { openStore } from '../src/store.ts';
import { loadConfig } from '../src/config.ts';

void test('parseCsvRows handles quotes, embedded commas, and drops empty rows', () => {
  const rows = parseCsvRows('a,b\n"x,1","he said ""hi"""\n,\n\nc,d\n');
  assert.deepEqual(rows, [
    ['a', 'b'],
    ['x,1', 'he said "hi"'],
    ['c', 'd'],
  ]);
});

void test('tableDoc builds compact table-row chunks under the table/ synthetic prefix', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-tables-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const dataDir = path.join(root, 'org-a', 'base-i', 'session-b', 'data-codes', 'data');
  mkdirSync(dataDir, { recursive: true });
  const csv = path.join(dataDir, 'tc50.csv');
  writeFileSync(csv, 'TC,Meaning\n50,Rejected\n51,Accepted\n');
  const doc = tableDoc(root, csv);
  assert.ok(doc);
  assert.equal(doc.target, 'org-a/base-i/table/data-codes/tc50');
  assert.equal(doc.chunks.length, 1);
  assert.equal(doc.chunks[0].kind, 'table-row');
  assert.equal(doc.chunks[0].chapterFile, 'tc50.csv');
  assert.match(doc.chunks[0].text, /c0: 50 \| c1: Rejected/);
  assert.match(doc.chunks[0].text, /c0: 51 \| c1: Accepted/);
  assert.ok(doc.chunks[0].keywords?.includes('tc50'));
});

void test('tableDoc slices at 50 rows and skips all-empty rows', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-tables-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const dataDir = path.join(root, 'org-b', 'fees', 'data');
  mkdirSync(dataDir, { recursive: true });
  const csv = path.join(dataDir, 'big.csv');
  const lines = ['k,v'];
  for (let i = 0; i < 120; i++) lines.push(`k${i},v${i}`);
  lines.push(','); // empty row
  lines.push('last,value');
  writeFileSync(csv, lines.join('\n'));
  const doc = tableDoc(root, csv);
  assert.ok(doc);
  assert.equal(doc.chunks.length, 3); // 50 + 50 + 21(+last)
  assert.equal(doc.chunks[2].ord, 2);
  assert.match(doc.chunks[2].text, /c0: last/);
});

void test('walkTables finds nested data CSVs only', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-tables-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(path.join(root, 'o', 's', 'doc', 'data'), { recursive: true });
  mkdirSync(path.join(root, 'o', 's', 'doc', 'split'), { recursive: true });
  writeFileSync(path.join(root, 'o', 's', 'doc', 'data', 'a.csv'), 'x\n1\n');
  writeFileSync(path.join(root, 'o', 's', 'doc', 'split', 'b.csv'), 'y\n2\n');
  writeFileSync(path.join(root, 'o', 's', 'doc', 'notes.md'), 'not a table');
  const found = [...walkTables(root)];
  // walk is generic; the data/-segment rule is enforced by tableDoc
  assert.equal(found.length, 2);
  const dataCsv = found.find((f) => f.includes('data'));
  const splitCsv = found.find((f) => f.includes('split'));
  assert.ok(dataCsv && splitCsv && /data[/\\]a\.csv$/.test(dataCsv));
  assert.ok(tableDoc(root, dataCsv) !== null);
  assert.equal(tableDoc(root, splitCsv), null); // split/ CSV is not a data table
});

void test('indexed tables are searchable under kind=table-row only when enabled', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-tables-svc-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  // the indexer reads tables from <root>/normalized (processing rule §0 layer)
  const docDir = path.join(root, 'normalized', 'org-a', 'core-doc');
  const dataDir = path.join(docDir, 'data');
  mkdirSync(path.join(docDir, 'split', 'chapters'), { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    path.join(docDir, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org-a/core-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(docDir, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(path.join(docDir, 'split', 'chapters'), '001-fees.md'),
    'The sync window schedule lists fallback rates per region for consumers and providers.',
  );
  writeFileSync(
    path.join(path.join(docDir, 'split', 'chapters'), '001-fees.yaml'),
    'seq: 1\nfile: 001-fees.md\ntitle: Fee Schedule\nsummary: fallback fee rates\nkeywords: [fee]\nsource: { pages: [3] }\n',
  );
  writeFileSync(
    path.join(dataDir, 'tc50.csv'),
    'TC,Meaning\n50,Rejected at fallback\n51,Accepted\n',
  );

  const build = async (tablesEnabled: boolean) => {
    const cfgPath = path.join(root, `config-${tablesEnabled}.yaml`);
    writeFileSync(
      cfgPath,
      [
        `corpus: ${root}`,
        'index:',
        `  root: ${path.join(root, `index-data-${tablesEnabled}`)}`,
        'embedding:',
        '  adapter: none',
        'domain:',
        '  tables:',
        `    enabled: ${tablesEnabled}`,
      ].join('\n'),
    );
    assert.equal(
      await indexMain(['--root', root, '--config', cfgPath, '--tables-only', '--json']),
      0,
    );
    const config = await loadConfig({ userConfig: cfgPath });
    return {
      config,
      store: openStore(path.join(root, `index-data-${tablesEnabled}`, 'kb.sqlite')),
    };
  };

  // disabled: the table chunk is indexed (sync ran) but default kinds exclude it
  const off = await build(false);
  const rOff = (await search(off.store, null, off.config, { q: 'fallback rejected' })) as any;
  assert.ok(!rOff.results.some((r: any) => r.kind === 'table-row'));

  // enabled: default kinds include table-row, and an explicit kind filter works
  const on = await build(true);
  const rOn = (await search(on.store, null, on.config, { q: 'fallback rejected' })) as any;
  assert.ok(
    rOn.results.some((r: any) => r.kind === 'table-row'),
    JSON.stringify(rOn.results?.map((r: any) => r.kind)),
  );
  const rK = (await search(on.store, null, on.config, {
    q: 'fallback rejected',
    filter: { field: 'kind', operator: 'in', value: ['table-row'] },
  })) as any;
  assert.ok(rK.results.length >= 1);
  assert.ok(rK.results.every((r: any) => r.kind === 'table-row'));
  assert.match(String(rK.results[0].doc), /^org-a\/core-doc\/table\/core-doc\/tc50$/); // normalized/ stripped from the target
});
