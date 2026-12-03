// split-chapters fence 自愈回归（db2-13 SQL Reference 切分事故，2026-12-03）：
// 正文中的孤立 ``` 行会让 fence 状态错位并级联反转，开启点之后的一切标题被当
// 代码内容跳过 → 余下整册折叠成单个 mega-chunk → max-lines 切成
// `<last-title> (part 1..N)` 通用名切片（149 片 unpack-part-N 实证）。
// 修复 = 边界选取前确定性配对预扫描（假跨度两侧降级 + EOF 悬空 opener 降级）。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile, mkdir, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';

const PKG_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(PKG_ROOT, '..', '..');

async function split(md, extraArgs = []) {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const pexec = promisify(execFile);
  const dir = await (await import('node:fs/promises')).mkdtemp(path.join(os.tmpdir(), 'split-fence-'));
  const mdPath = path.join(dir, 'in.md');
  const outDir = path.join(dir, 'out');
  await writeFile(mdPath, Array.isArray(md) ? md.join('\n') : md);
  await pexec('node', [path.join(PKG_ROOT, 'lib', 'split-chapters.mjs'), '--in', mdPath, '--out', outDir, ...extraArgs],
    { cwd: REPO_ROOT, timeout: 60000 });
  const chDir = path.join(outDir, 'chapters');
  const files = (await readdir(chDir)).filter((f) => f.endsWith('.md')).sort();
  const bodies = {};
  for (const f of files) bodies[f] = await readFile(path.join(chDir, f), 'utf8');
  return { files, bodies, index: await readFile(path.join(outDir, 'index.md'), 'utf8') };
}

test('stray fence opener must not swallow all later headings into a (part N) mega-chunk', async () => {
  // 事故最小复现形：真围栏开在 UNPACK 条目附近且不配对，其后全部 H1 被吞
  const md = [
    '# Chapter 4. Functions', 'body', '## UNPACK', 'body', '```', 'stray fence opener, never closed',
    '# Chapter 5. Procedures', 'body', '## ADMIN_COMMAND_DB2', 'body',
    '# Chapter 7. Statements', 'body', '## DECLARE CURSOR', 'body',
    '# Chapter 8. SQL PL', 'body', '## IF statement', 'body', '',
  ].join('\n');
  const { files, bodies } = await split(md);
  assert.ok(!files.some((f) => f.includes('part-')), `不得出现 (part N) 通用名切片: ${files.join(',')}`);
  const slugs = files.map((f) => f.replace(/^\d+-/, '').replace(/\.md$/, ''));
  for (const want of ['chapter-4-functions', 'chapter-5-procedures', 'chapter-7-statements', 'chapter-8-sql-pl']) {
    assert.ok(slugs.includes(want), `H1 章应被恢复: ${want} not in ${slugs.join(',')}`);
  }
  const all = Object.values(bodies).join('\n');
  for (const sub of ['## UNPACK', '## ADMIN_COMMAND_DB2', '## DECLARE CURSOR', '## IF statement']) {
    assert.ok(all.includes(sub), `H2 子节正文应保留: ${sub}`);
  }
});

test('inverted pairing from multiple odd fences must converge (span-cap demotion)', async () => {
  // 多个孤立 fence（奇数片）会让配对错位反转；跨度 > FENCE_SPAN_CAP 的假配对
  // 两侧降级后重配对，迭代至收敛。
  const md = [];
  md.push('# Chapter A', 'body', '## intro', 'body');
  md.push('```', 'stray A');                       // 奇数 #1
  for (let i = 0; i < 300; i++) md.push(`# Filler${i}`, 'body');
  md.push('```', 'stray B', '```', 'stray C');      // 奇数 #2（净效果：错位继续）
  for (let i = 0; i < 300; i++) md.push(`# Tail${i}`, 'body');
  md.push('```', 'stray D');                        // 奇数 #3 → EOF 悬空
  md.push('# Chapter Z', 'body', '## last-real', 'body', '');
  const { files, bodies } = await split(md);
  assert.ok(!files.some((f) => f.includes('part-')), `不得出现 (part N): ${files.slice(0, 5).join(',')}...`);
  const slugs = files.map((f) => f.replace(/^\d+-/, '').replace(/\.md$/, ''));
  assert.ok(slugs.includes('chapter-z'), `尾部真章应恢复: ${slugs.slice(-5).join(',')}`);
  const all = Object.values(bodies).join('\n');
  assert.ok(all.includes('## last-real'), 'H2 子节正文应保留');
});

test('genuine balanced fences still suppress headings inside them', async () => {
  const md = [
    '# Chapter 1', 'body', '```sql', '# this heading is code, not a chapter', 'SELECT 1;', '```',
    '# Chapter 2', 'body', '',
  ].join('\n');
  const { files } = await split(md);
  const slugs = files.map((f) => f.replace(/^\d+-/, '').replace(/\.md$/, ''));
  assert.deepEqual(slugs, ['chapter-1', 'chapter-2']);
});
