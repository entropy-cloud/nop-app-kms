#!/usr/bin/env node
/**
 * bean-guard-adapter.mjs — erp `erp-state-machine-guard-table/1`（D.json）→ `bean-guard-table-v1` 机械转换。
 *
 * 契约权威：docs/design/fsm-proof-toolchain.md「真实真值输入与 provenance（M7-WI23）」。
 *
 * 用法:
 *   node tools/fsm-lib/bean-guard-adapter.mjs --source <erp>/_tmp/guard-table/D.json --out tools/data/fsm-runtime/bean-guard-table-v1.json [--erp-root <dir>]
 *
 * 行为（契约钉死）:
 *   - 逐 segment 对 segment.file（erp 仓根相对路径）字节 sha256 校验，不一致 → exit 2；
 *   - 执行中源文件字节变化 → exit 2（写盘前重读比对）；
 *   - sourceHead = 转换时实测 erp HEAD（git rev-parse HEAD，只读命令）；
 *   - provenance 侧账文件 `<out 去掉 .json>.provenance.json`：源整体 sha256 + mtime + erpHead（不入 runId）；
 *   - runId = bg- + sha256(canonicalJson(转换产物))[0:16]；输出确定性、无时间戳；拒写 analyzed/；
 *   - 绝不在 erp 仓实跑 mvn（本工具只读消费 D.json，git rev-parse 为唯一 erp 进程内命令）。
 *
 * 退出码: 0 = 成功；2 = usage / schema 错 / 分段 sha256 不一致 / 执行中字节变化 / HEAD 测量失败 / --out 写 analyzed/。
 */

import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { canonicalJson, sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import { validateGuardTable, isProtectedOut } from './wf-task-differential.mjs';

const execFileP = promisify(execFile);

const USAGE = '用法: node tools/fsm-lib/bean-guard-adapter.mjs --source <D.json> --out <bean-guard-table-v1.json> [--erp-root <dir>]';
const SOURCE_SCHEMA = 'erp-state-machine-guard-table/1';
const PROVENANCE_SCHEMA = 'bean-guard-provenance-v1';

class AdapterError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BeanGuardAdapterError';
    this.code = 'E_ADAPTER';
  }
}

function parseArgs(argv) {
  const opts = { source: null, out: null, erpRoot: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--source' || a === '--out' || a === '--erp-root') {
      if (i + 1 >= argv.length) return null;
      opts[a.slice(2)] = argv[++i];
      continue;
    }
    return null;
  }
  if (!opts.source || !opts.out) return null;
  return opts;
}

function defaultErpRoot(sourcePath) {
  // D.json 约定位于 <erpRoot>/_tmp/guard-table/D.json
  return path.resolve(path.dirname(sourcePath), '..', '..');
}

async function measureHead(repoRoot) {
  try {
    const { stdout } = await execFileP('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });
    return stdout.trim();
  } catch (e) {
    throw new AdapterError(`cannot measure HEAD of ${repoRoot}: ${e.message}`);
  }
}

/** 从 D.json 对象机械转换出 bean-guard-table-v1（无时间戳、确定性排序）。 */
export function convertGuardTable(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new AdapterError('source D.json must be an object');
  }
  if (doc.schema !== SOURCE_SCHEMA) {
    throw new AdapterError(`source schema "${String(doc.schema)}" must be ${SOURCE_SCHEMA}`);
  }
  if (!Array.isArray(doc.segments) || !Array.isArray(doc.beans)) {
    throw new AdapterError('source D.json closed keys {schema, generatedBy, segments, beans} violated');
  }
  const beanNames = new Set();
  const records = [];
  for (const entry of doc.beans) {
    if (!entry || typeof entry !== 'object' || typeof entry.bean !== 'string' || !entry.bean) {
      throw new AdapterError('source beans[] entry must carry a non-empty bean field');
    }
    beanNames.add(entry.bean);
    if (!Array.isArray(entry.records)) {
      throw new AdapterError(`source bean "${entry.bean}" records must be an array`);
    }
    for (const r of entry.records) {
      if (!r || typeof r !== 'object') throw new AdapterError(`source bean "${entry.bean}" has a non-object record`);
      if (typeof r.action !== 'string' || !r.action) {
        throw new AdapterError(`source bean "${entry.bean}" record missing action`);
      }
      if (r.outcome !== 'allowed' && r.outcome !== 'denied') {
        throw new AdapterError(`source bean "${entry.bean}" record outcome "${String(r.outcome)}" outside allowed|denied`);
      }
      if (!('status' in r)) throw new AdapterError(`source bean "${entry.bean}" record missing status`);
      const state = r.status === null ? null : (typeof r.status === 'string' ? r.status : null);
      if (r.status !== null && typeof r.status !== 'string') {
        throw new AdapterError(`source bean "${entry.bean}" record status must be string or null`);
      }
      const record = { bean: entry.bean, method: r.action, state, outcome: r.outcome };
      if (r.outcome === 'denied' && typeof r.errorCode === 'string' && r.errorCode) {
        record.errorCode = r.errorCode;
      }
      records.push(record);
    }
  }
  if (!beanNames.size) throw new AdapterError('source D.json beans[] is empty');
  const stateRank = (s) => (s === null ? 0 : 1);
  records.sort((a, b) => compareUtf8(a.bean, b.bean) || compareUtf8(a.method, b.method)
    || (stateRank(a.state) - stateRank(b.state)) || compareUtf8(a.state ?? '', b.state ?? '')
    || compareUtf8(a.outcome, b.outcome));
  const table = {
    schema: 'bean-guard-table-v1',
    beans: [...beanNames].sort(compareUtf8),
    records,
  };
  validateGuardTable(table);
  return table;
}

async function verifySegments(doc, erpRoot) {
  for (const seg of doc.segments) {
    if (!seg || typeof seg.file !== 'string' || typeof seg.sha256 !== 'string') {
      throw new AdapterError('segment entries must carry file and sha256');
    }
    const segPath = path.resolve(erpRoot, seg.file);
    let bytes;
    try {
      bytes = await readFile(segPath);
    } catch (e) {
      throw new AdapterError(`segment file unreadable: ${segPath}: ${e.message}`);
    }
    const actual = sha256(bytes);
    if (actual !== seg.sha256) {
      throw new AdapterError(`segment sha256 mismatch for ${seg.file}: expected ${seg.sha256}, measured ${actual}`);
    }
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    if (isProtectedOut(opts.out)) {
      process.stderr.write(`[bean-guard-adapter] --out refuses protected analyzed/ path: ${opts.out}\n`);
      return 2;
    }
    const sourcePath = path.resolve(opts.source);
    const initialBytes = await readFile(sourcePath);
    const sourceSha = sha256(initialBytes);
    const sourceStat = await stat(sourcePath);
    let doc;
    try {
      doc = JSON.parse(initialBytes.toString('utf8'));
    } catch (e) {
      throw new AdapterError(`source D.json is not valid JSON: ${e.message}`);
    }
    const erpRoot = opts.erpRoot ? path.resolve(opts.erpRoot) : defaultErpRoot(sourcePath);
    await verifySegments(doc, erpRoot);
    const erpHead = await measureHead(erpRoot);
    const table = convertGuardTable(doc);
    const runId = `bg-${sha256(canonicalJson(table)).slice(0, 16)}`;
    // 执行中字节变化检测：写盘前重读比对。
    const rereadBytes = await readFile(sourcePath);
    if (sha256(rereadBytes) !== sourceSha) {
      throw new AdapterError(`source D.json changed during conversion: ${sourcePath}`);
    }
    const provenance = {
      schema: PROVENANCE_SCHEMA,
      runId,
      source: {
        path: sourcePath,
        sha256: sourceSha,
        mtimeMs: sourceStat.mtimeMs,
        mtimeIso: new Date(sourceStat.mtimeMs).toISOString(),
      },
      erpHead,
      erpHeadCommand: 'git rev-parse HEAD',
      erpRoot,
      segments: doc.segments.length,
      records: table.records.length,
    };
    const outPath = path.resolve(opts.out);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(table, null, 2)}\n`, 'utf8');
    const provPath = outPath.replace(/\.json$/, '') + '.provenance.json';
    await writeFile(provPath, `${JSON.stringify(provenance, null, 2)}\n`, 'utf8');
    process.stdout.write(`[bean-guard-adapter] ${runId} beans=${table.beans.length} records=${table.records.length} erpHead=${erpHead.slice(0, 12)} -> ${outPath}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`[bean-guard-adapter] ${e.message}\n`);
    return 2;
  }
}

const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  process.exitCode = await main(process.argv.slice(2));
}
