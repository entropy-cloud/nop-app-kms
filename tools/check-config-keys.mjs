#!/usr/bin/env node
/**
 * check-config-keys.mjs — 零消费配置键检查（check-report-v1）。只读：不改数据面、不写 analyzed/。
 *
 * 权威：audit §2.3 / §6 E-11（nop-research docs/analysis/2026-12-26-2350）、
 *       plan docs/plans/erp-change-impact/2026-12-27-0720-wi3-config-surface-fixes-plan.md（M1-WI3）。
 * 数据面：tools/ingest-config.mjs 产出的 analyzed/erp-config/config-keys.json（只读消费）。
 *
 * 判定对象与边界（诚实口径）：
 *   - 范围 = consumers[] 为空的键（当前包 56 个）。对每键可用 --source 对 erp checkout 做只读
 *     文本复核（跳过 target/、_dump/、_tmp/、隐藏目录与 >2MB/疑似二进制文件）：
 *       dead-key          Java 内除声明行外无出现，且非 Java 文件也无出现
 *       non-java-consumer Java 内除声明行外无出现，但 yaml/xml 等非 Java 文件出现
 *       inline-read       Java 内存在声明行之外的出现（含 config-read 内联读取点）
 *     三分类都是“候选 + 证据行”，不是终审裁定：人裁定的 finding 归 convergence attributed 名单，
 *     本工具不自动判死（Decision：与既有归因纪律一致）。
 *   - 无 --source 时（或源根不存在）只输出零消费清单，每键 NOT-APPLICABLE(candidate:unverified)。
 *   - 出现匹配口径：键串按词界匹配（前后不得是 [A-Za-z0-9_.-] / [A-Za-z0-9_-]），避免前缀误命中。
 *
 * 用法:
 *   node tools/check-config-keys.mjs [--data analyzed/erp-config] [--source <erp-root>] [--json] [--report <file>]
 * 退出码: 0=无 FAIL 候选清单正常产出；1=存在 FAIL 或零消费键模型为 0（零输出即失败）；2=用法/IO 错误。
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildReport, exitCode as reportExitCode, makeCheck, renderReport, SCHEMA } from './fsm-lib/report.mjs';

const PROGRAM = 'check-config-keys.mjs';
export const DEFAULT_DATA = 'analyzed/erp-config';
export const DEFAULT_SOURCE = '/Volumes/data2/app/nop-app-erp';
const CLASSIFICATIONS = ['dead-key', 'inline-read', 'non-java-consumer'];
// .md/.txt are deliberately NOT scanned: documentation mentions are not consumption
// (erp docs/ 登记表、计划正文都不构成消费方；非 Java 消费只认 yaml/xml/properties/json/sql 资源面)
const SCAN_EXTENSIONS = new Set(['.java', '.yaml', '.yml', '.xml', '.properties', '.json', '.sql']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const EVIDENCE_CAP = 5;
const CONFIG_READ_LINE_RE = /getConfig\s*\(|AppConfig\s*\.\s*var\s*\(|ConfigHelper\s*\.|NopSysVariable|getConfigProvider\s*\(/;

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

export function parseArgs(argv) {
  const opts = { data: DEFAULT_DATA, source: DEFAULT_SOURCE, json: false, report: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') opts.data = argv[++i];
    else if (a === '--source') opts.source = argv[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--report') opts.report = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  return opts;
}

/** Zero-consumer keys, sorted. */
export function findZeroConsumerKeys(keyDoc) {
  if (!keyDoc || !Array.isArray(keyDoc.keys)) throw new Error('config-keys.json 缺少 keys[]');
  return keyDoc.keys.filter((k) => Array.isArray(k.consumers) && k.consumers.length === 0).map((k) => k.key).sort();
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One word-bounded alternation over all keys, longest first so prefixes never shadow. */
function occurrenceRe(keys) {
  const alts = [...keys].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  return new RegExp(`(?<![\\w.-])(?:${alts})(?![\\w-])`, 'g');
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Read-only text scan of an erp checkout for the given keys.
 * Returns Map key -> [{ file, line, text }] (repo-relative paths, sorted by file/line).
 */
export function scanSource(sourceRoot, keys) {
  const found = new Map(keys.map((k) => [k, []]));
  if (!keys.length || !sourceRoot || !existsSync(sourceRoot)) return found;
  const re = occurrenceRe(keys);
  const rel = (abs) => path.relative(sourceRoot, abs).split(path.sep).join('/');
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === 'target' || e.name === '_dump' || e.name === '_tmp' || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!e.isFile() || !SCAN_EXTENSIONS.has(path.extname(e.name))) continue;
      let buf;
      try {
        if (statSync(abs).size > MAX_FILE_BYTES) continue;
        buf = readFileSync(abs);
      } catch {
        continue;
      }
      if (looksBinary(buf)) continue;
      const text = buf.toString('utf8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(lines[i])) !== null) {
          const key = m[0];
          if (!found.has(key)) continue;
          found.get(key).push({ file: rel(abs), line: i + 1, text: lines[i].trim().slice(0, 200) });
        }
      }
    }
  };
  walk(sourceRoot);
  for (const list of found.values()) list.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  return found;
}

/**
 * Classify one zero-consumer key from its occurrences + declaration sites.
 * occ: [{file,line,text}]; declarations: the key record's declarations[].
 * Returns { classification, evidence: string[] } — classification is a candidate verdict, never a
 * final adjudication (人裁定归 convergence attributed).
 */
export function classifyKey({ occurrences, declarations }) {
  const declSites = new Set((declarations ?? []).map((d) => `${d.file}:${d.line}`));
  const javaOthers = occurrences.filter((o) => o.file.endsWith('.java') && !declSites.has(`${o.file}:${o.line}`));
  const nonJava = occurrences.filter((o) => !o.file.endsWith('.java'));
  const evidence = (list) => list.slice(0, EVIDENCE_CAP).map((o) => `${o.file}:${o.line}`);
  if (javaOthers.length === 0 && nonJava.length === 0) {
    return { classification: 'dead-key', evidence: evidence(occurrences) };
  }
  if (javaOthers.length === 0) {
    return { classification: 'non-java-consumer', evidence: evidence(nonJava) };
  }
  const readSites = javaOthers.filter((o) => CONFIG_READ_LINE_RE.test(o.text));
  const detail = readSites.length === javaOthers.length
    ? 'all non-declaration Java sites are config-read calls'
    : 'non-declaration Java sites outside config-read calls exist';
  return { classification: 'inline-read', evidence: [...evidence(javaOthers), detail] };
}

/**
 * Build the check-report-v1 report. models: one model 'zero-consumer-keys' with one
 * NOT-APPLICABLE check per key (candidate:<classification>), plus one PASS inventory check.
 * Returns { report, classified: Map key -> {classification, evidence} }.
 */
export function buildNoConsumerReport({ keyDoc, occurrencesByKey }) {
  const zeroKeys = findZeroConsumerKeys(keyDoc);
  const classified = new Map();
  const checks = zeroKeys.map((key) => {
    const rec = keyDoc.keys.find((k) => k.key === key);
    const occ = occurrencesByKey?.get(key) ?? [];
    const cls = occurrencesByKey ? classifyKey({ occurrences: occ, declarations: rec.declarations }) : { classification: 'unverified', evidence: [] };
    classified.set(key, cls);
    const evidenceText = cls.evidence.length ? `；证据: ${cls.evidence.join(' | ')}` : '；证据: 无（未做源码复核）';
    return makeCheck(key, 'NOT-APPLICABLE', {
      reason: `candidate:${cls.classification}`,
      polarity: 'reach',
      message: `零消费键三分类候选（非终审，人裁定归 convergence attributed）${evidenceText}`,
    });
  });
  const inventory = makeCheck('config-key-no-consumer-inventory', 'PASS', {
    approx: 'exact',
    assumptions: [
      'analyzed/erp-config/config-keys.json 是现行键面（只读消费）',
      '零消费判定基于键记录 consumers[] 为空',
      '源码复核是对 erp checkout 的只读文本匹配（词界），不解析 Java 语义',
    ],
    message: `零消费键 ${zeroKeys.length} 个，全部产出候选分类（不自动判死）`,
  });
  const report = buildReport({ domain: 'config-key-no-consumer', models: [{ model: 'zero-consumer-keys', checks: [...checks, inventory] }] });
  return { report, classified, zeroKeys };
}

const countsOf = (classified) => {
  const counts = { 'dead-key': 0, 'inline-read': 0, 'non-java-consumer': 0, unverified: 0 };
  for (const c of classified.values()) counts[c.classification] = (counts[c.classification] ?? 0) + 1;
  return counts;
};

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const dataFile = path.join(opts.data, 'config-keys.json');
  if (!existsSync(dataFile)) fail(`数据面缺失: ${dataFile}（tools/ingest-config.mjs 产出）`, 2);
  let keyDoc;
  try {
    keyDoc = JSON.parse(readFileSync(dataFile, 'utf8'));
  } catch (e) {
    fail(`config-keys.json 不是合法 JSON: ${e.message}`, 2);
  }
  const sourceRoot = opts.source && existsSync(opts.source) ? opts.source : null;
  if (opts.source && !sourceRoot) console.error(`${PROGRAM}: --source 不存在，跳过源码复核: ${opts.source}`);
  const zeroKeys = findZeroConsumerKeys(keyDoc);
  const occurrencesByKey = sourceRoot ? scanSource(sourceRoot, zeroKeys) : null;
  const { report, classified } = buildNoConsumerReport({ keyDoc, occurrencesByKey });
  const counts = countsOf(classified);

  if (opts.report) {
    const outAbs = path.resolve(opts.report);
    const marker = `${path.sep}analyzed${path.sep}`;
    if (`${outAbs}${path.sep}`.includes(marker) || path.basename(outAbs) === 'analyzed') {
      fail(`--report 拒绝写入受保护数据面 analyzed/：${outAbs}（请指向 _tmp/ 或 stdout）`, 2);
    }
    if (report.schema !== SCHEMA) fail('内部错误：报告不是 check-report-v1', 2);
    mkdirSync(path.dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, `${JSON.stringify(report, null, 2)}\n`);
  }
  const text = [
    `${PROGRAM}: 零消费键 ${zeroKeys.length} 个（候选分类，非终审）`,
    `分类计数: dead-key=${counts['dead-key']} inline-read=${counts['inline-read']} non-java-consumer=${counts['non-java-consumer']}${sourceRoot ? '' : ' unverified=' + counts.unverified}`,
    renderReport(report, { totalLine: false }),
  ].join('\n');
  if (opts.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(`${text}\n`);
  process.exit(reportExitCode(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
