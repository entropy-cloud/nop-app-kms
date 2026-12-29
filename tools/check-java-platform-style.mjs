#!/usr/bin/env node
// check-java-platform-style.mjs — Java 平台风格 / 异常 / 错误码族正则面检查，输出 check-report-v1。
//
// 权威规则来源：kms docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md「工具 1」节
//（13 簇，逐行以台账表格为准）。台账规则簇的原始出处（erp 文档）：
//   - nop-entropy docs-for-ai 00-start-here/ai-defaults.md（Core/StringHelper/JsonTool 平台 API 优先）
//   - erp docs/architecture（异常族 NopException、错误码集中、*Controller/*Service 禁命名、
//     Spring 注解禁用、事务注解、IoHelper.safeClose、catch 不得静默吞异常）
//   - 唯一性半边复用 nop-entropy ai-dev/tools/check-duplicate-error-codes.mjs 的扫描思路
//     （kms 侧自包含重写，不 import 外部仓库）；catch 吞异常参考 check-silent-swallow 判定思路
//     （七信号缺失 → 正则面简化为「无 throw 且日志参数不含异常变量」）。
//
// 数据面：--repo 指向仓库，直扫全部 src/main/java 下 .java 文件；
//   排除路径：路径含 /_gen/、/target/、/src/test/ 的文件一律不计。
//
// 判定口径诚实边界：正则面判定，不解析 Java 语义（无 AST）。
//   - 判定前剥离 // 与 /* */ 注释（含跨行），字符串字面量保留（@Locale 等需要）；
//     极端情况（注释符号出现在字符串字面量内）可能误剥，属已登记近似。
//   - STYLE-IOHELPER 对所有显式 .close() 报 FAIL：无法静态确认接收方为 Closeable
//     与所在资源管理上下文，可能过近似误报（人工复核面）。
//   - STYLE-ERRORCODE 唯一性按 ErrorCode.define(...) 首个形如大写常量的字符串字面量提取；
//     非字面量（常量拼接等）不参与唯一性判定（under，登记在 assumptions）。
//   - STYLE-CATCH-SWALLOW（WI2 依 erp checker-exemption-registry.md §1 修正口径）：catch 体须含
//     throw，或日志调用参数含异常变量名，或命中三形态豁免——①catch 体含 recordFailure(
//     （批量结果对象显式消费）②catch 参数名 ignore/ignored（防御性解析）③catch 块含 continue
//     且同一方法体后续存在 throw 领域错误码字面量（"ERR_*"，探测循环兜底出口）。三形态改判
//     PASS；残余未识别形态降 warn（不进 FAIL/CI 棘轮；正则面无法识别更隐蔽吞异常形态的
//     under 边界保留，warn 面供人工复核）。方法体尾界为近似（缩进/括号启发），极端嵌套可能
//     误判，属已登记近似。
//   - STYLE-CTRL-SVC-NAMING（WI2 依登记 §2）：类带「族 A/U20 豁免登记」注释标记，或位于
//     service/ 编排子包且文件无 Spring @Service/@Controller 注解 → PASS（非 IoC 组件命名面）。
//     IErpApsAtpCtpService 待用户裁定项默认保留 FAIL（登记两方案 A/B 须业务方拍板）。
//   - STYLE-EXCEPTION（WI2 依登记 §3）：exception-extend-nopexception 排除 *-dao/**/entity/
//     包（@BizObjName ORM 实体命名撞车面，非业务异常类）；no-raw-runtime-exception 排除
//     module-common-test（测试 harness 反射/契约断言通道豁免）。
//
// 模型（check 分组，13 簇）：STYLE-TIME / STYLE-STRING / STYLE-JSON / STYLE-GETBYTES /
//   STYLE-SYSOUT / STYLE-SPRING-ANNO / STYLE-CTRL-SVC-NAMING / STYLE-TXN-IMPORT /
//   STYLE-EXCEPTION（extends + raw throw 两半边）/ STYLE-ERRORS-LOCALE / STYLE-ERRORCODE
//   （集中 + 唯一）/ STYLE-CATCH-SWALLOW / STYLE-IOHELPER。
//   逐命中出 check（FAIL + reason=文件:行 + 规则 id）；无命中时每模型单条 PASS 汇总。
//
// 用法:
//   node tools/check-java-platform-style.mjs --repo <repoRoot> [--json] [--report <file>] [--facts]
// 退出码: 0=无 FAIL；1=存在 FAIL 或仓库无 src/main/java Java 文件（零输出即失败）；2=用法/IO 错误。
// WI18 棘轮（模式 b）：[--emit-baseline <file>] 写快照（exit 0）；[--baseline <file>] 计数版子集对账（绿 0 / 红 1）；
//   两旗标缺省时行为不变（FAIL 即 exit 1）。语义权威 tools/lib/ratchet-baseline.mjs。
// 确定性：不落时间戳；命中按文件路径 + 行号排序。

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReport, exitCode as reportExitCode, makeCheck, renderReport } from './fsm-lib/report.mjs';
import { applyBaselineMode } from './lib/ratchet-baseline.mjs';

const PROGRAM = 'check-java-platform-style.mjs';

const ASSUMPTIONS = [
  '数据面为 --repo 下 src/main/java 的 .java 文件直扫，排除 /_gen/、/target/、/src/test/ 路径',
  '正则面判定，不解析 Java 语义；判定前剥离 // 与 /* */ 注释，字符串字面量保留',
  '规则正文以 kms docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md「工具 1」节为权威',
];

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { repo: null, json: false, report: null, facts: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') opts.repo = argv[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--report') opts.report = argv[++i];
    else if (a === '--facts') opts.facts = true;
    else if (a === '--emit-baseline') opts.emitBaseline = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else if (a === '--baseline') opts.baseline = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.repo) fail('缺少 --repo <repoRoot>', 2);
  if (!existsSync(opts.repo)) fail(`仓库不存在: ${opts.repo}`, 2);
  return opts;
}

// —— 数据面收集 ———————————————————————————————————————————————

const EXCLUDED_SEGMENTS = ['/_gen/', '/target/', '/src/test/'];

export function collectJavaFiles(repoRoot) {
  const roots = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      const full = path.join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (name.endsWith('.java')) roots.push(full);
    }
  };
  walk(repoRoot);
  return roots
    .map((p) => p.split(path.sep).join('/'))
    .filter((p) => p.includes('/src/main/java/'))
    .filter((p) => !EXCLUDED_SEGMENTS.some((seg) => p.includes(seg)));
}

// 剥离 // 与 /* */ 注释（保留字符串字面量与行结构，注释体整行替换为空以保行号）。
export function stripComments(src) {
  let out = '';
  let i = 0;
  let cur = '';
  const flushLine = () => {
    out += cur + '\n';
    cur = '';
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      cur += ch;
      i++;
      while (i < src.length) {
        cur += src[i];
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') cur += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '\n') {
      flushLine();
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur) out += cur;
  return out;
}

export function loadJavaFiles(repoRoot) {
  return collectJavaFiles(repoRoot).map((file) => ({
    file,
    rel: file.slice(repoRoot.replace(/\/$/, '').length + 1),
    text: stripComments(readFileSync(file, 'utf8')),
    raw: readFileSync(file, 'utf8'),
  }));
}

// —— 助手边界 ———————————————————————————————————————————————

// 行内查找：返回 {line, text}（1 基行号）；lines 为剥注释后文本。
export function findLines(lines, regex, { filter = null } = {}) {
  const hits = [];
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
  lines.forEach((text, idx) => {
    for (const _m of text.matchAll(re)) {
      if (!filter || filter(text)) {
        hits.push({ line: idx + 1, text: text.trim() });
        break;
      }
    }
  });
  return hits;
}

// catch 块体提取：自 `catch (...)` 后的 `{` 起做括号配平，返回体文本；未配平返回 null。
export function catchBodyAfter(text, startIdx) {
  const open = text.indexOf('{', startIdx);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

// ErrorCode.define(...) 错误码提取：取参数串内首个形如大写常量码的字符串字面量；
// 无可解析字面量返回 null（不参与唯一性判定，under 近似）。
export function extractErrorCode(argText) {
  const lits = [...argText.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  for (const lit of lits) {
    // 错误码形态：字母开头的无空白点分 id（如 nop.err.xxx / app.good.err-one）；
    // 描述文本（含空白/CJK）跳过；无可解析字面量返回 null（不参与唯一性判定，under 近似）。
    if (/^[A-Za-z][A-Za-z0-9_.-]*$/.test(lit)) return lit;
  }
  return null;
}

const LOG_CALL = /\b(?:log|LOG|logger|LOGGER)\.(?:error|warn|info|debug)\s*\(/g;

// catch 体是否吞异常：无 throw 且日志调用参数不含异常变量名。
export function swallowsCatch(body, excVar) {
  if (/\bthrow\b/.test(body)) return false;
  for (const m of body.matchAll(LOG_CALL)) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < body.length && depth > 0) {
      if (body[i] === '(') depth++;
      else if (body[i] === ')') depth--;
      i++;
    }
    if (new RegExp(`\\b${excVar}\\b`).test(body.slice(start, i))) return false;
  }
  return true;
}

// catch 吞异常豁免三形态（登记 §1）：返回豁免形态名或 null。
// ①recordFailure 显式消费 ②ignore/ignored 参数名防御解析 ③探测循环 continue + 方法体
// 后续 throw "ERR_*" 领域码兜底出口（tail 为 catch 体结束至方法体近似末尾的文本）。
export function catchExemptForm(body, excVar, tail = '') {
  if (/recordFailure\s*\(/.test(body)) return 'recordFailure-explicit-consume';
  if (/^(?:ignore|ignored)$/.test(excVar)) return 'ignore-param-defensive-parse';
  if (/\bcontinue\b/.test(body) && /throw[\s\S]{0,600}?(?:"ERR_[A-Z0-9_]+"|\bERR_[A-Z0-9_]+\b)/.test(tail)) return 'probe-loop-continue-domain-exit';
  return null;
}

// CTRL-SVC-NAMING 白名单（登记 §2）：族 A/U20 豁免登记注释标记，或 service/ 编排子包
// 且无 Spring @Service/@Controller 注解。
const FAMILY_MARKER_RE = /族\s*A\/U20\s*豁免登记/;
const SPRING_CTRL_RE = /@(?:Service|Controller)\b/;
export function ctrlSvcExempt(relPath, rawText) {
  if (FAMILY_MARKER_RE.test(rawText)) return true;
  return /(?:^|\/)service\//.test(relPath) && !SPRING_CTRL_RE.test(rawText);
}

// —— 规则判定 ———————————————————————————————————————————————

// hits: [{ file(rel), line, rule }]；逐命中 FAIL，无命中单条 PASS 汇总；warns 为降级面（不进 fail）。
function modelFromHits(models, name, hits, extraAssumptions = [], warns = []) {
  const asm = [...ASSUMPTIONS, ...extraAssumptions];
  const checks = hits.length === 0
    ? warns.length === 0
      ? [makeCheck(name, 'PASS', { approx: 'exact', assumptions: asm, message: '无命中' })]
      : warns.map((w) => makeCheck(`${name} warn ${w.file}:${w.line}`, 'NOT-APPLICABLE', {
          reason: `warn-plane: ${w.rule} ${w.file}:${w.line} — ${String(w.text).slice(0, 140)}`,
        }))
    : hits
        .sort((a, b) => (a.file + ':' + a.line < b.file + ':' + b.line ? -1 : a.file + ':' + a.line > b.file + ':' + b.line ? 1 : 0))
        .map((h) => makeCheck(`${name} ${h.rule}`, 'FAIL', {
          approx: 'exact',
          assumptions: asm,
          reason: `${h.file}:${h.line} ${h.rule} — ${String(h.text).slice(0, 160)}`,
        }));
  // warn 面以 NOT-APPLICABLE(warn-plane) 明细落报告（buildReport 封闭键不含 warns 渲染键）
  models.push({ model: name, checks });
}

export function runStyleChecks(files) {
  const models = [];
  const add = (name, hits, extra, warns) => modelFromHits(models, name, hits, extra, warns);

  const timeRe = /System\.currentTimeMillis\(\)|\bLocal(?:Date|DateTime|Time)\.now\(\)/;
  const timeHits = [];
  const stringHits = [];
  const jsonHits = [];
  const bytesHits = [];
  const sysoutHits = [];
  const springHits = [];
  const namingHits = [];
  const txnHits = [];
  const extendsHits = [];
  const throwHits = [];
  const localeHits = [];
  const errLocHits = [];
  const errDupHits = [];
  const swallowHits = [];
  const swallowWarns = [];
  const closeHits = [];
  const errCodeSites = []; // { file, line, code } 参与唯一性判定

  for (const f of files) {
    const lines = f.text.split('\n');

    for (const h of findLines(lines, timeRe)) timeHits.push({ file: f.rel, line: h.line, rule: 'time-use-coremetrics', text: h.text });
    for (const h of findLines(lines, /import\s+(?:static\s+)?org\.apache\.commons\.lang3|import\s+org\.springframework\.util\.StringUtils/))
      stringHits.push({ file: f.rel, line: h.line, rule: 'string-use-stringhelper', text: h.text });
    for (const h of findLines(lines, /new\s+(?:ObjectMapper|Gson|FastJSON|FastJson)\s*\(|import\s+com\.alibaba\.fastjson/))
      jsonHits.push({ file: f.rel, line: h.line, rule: 'json-use-jsontool', text: h.text });
    for (const h of findLines(lines, /\.getBytes\(\)/)) bytesHits.push({ file: f.rel, line: h.line, rule: 'helper-utf8-getbytes', text: h.text });
    for (const h of findLines(lines, /System\.(?:out|err)\.print|\.printStackTrace\(\)/))
      sysoutHits.push({ file: f.rel, line: h.line, rule: 'no-system-out-logging', text: h.text });
    for (const h of findLines(lines, /@(?:Component|Service|Repository|Value|Aspect)\b/))
      springHits.push({ file: f.rel, line: h.line, rule: 'no-spring-component-annotations', text: h.text });
    for (const h of findLines(lines, /\b(?:class|interface|enum)\s+\w*(?:Controller|Service)\b/)) {
      // 白名单（登记 §2）：族 A/U20 豁免登记注释，或 service/ 编排子包且无 Spring 注解
      if (!ctrlSvcExempt(f.rel, f.raw))
        namingHits.push({ file: f.rel, line: h.line, rule: 'no-controller-service-naming', text: h.text });
    }
    for (const h of findLines(lines, /import\s+jakarta\.transaction\.Transactional/))
      txnHits.push({ file: f.rel, line: h.line, rule: 'orm-txn-import-jakarta', text: h.text });
    // 异常族 extends 半边：类名以 Exception/Error 结尾但父类不含 NopException
    for (const h of findLines(lines, /\bclass\s+\w*(?:Exception|Error)\b\s+extends\s+[\w.<>]+/)) {
      // 排除 *-dao/**/entity/ 包（@BizObjName ORM 实体命名撞车面，登记 §3）
      if (/-dao\/.*\/entity\//.test(f.rel)) continue;
      if (!/extends\s+[\w.<>]*NopException/.test(h.text)) extendsHits.push({ file: f.rel, line: h.line, rule: 'exception-extend-nopexception', text: h.text });
    }
    // 异常族 raw throw 半边（module-common-test 测试 harness 豁免，登记 §3）
    for (const h of findLines(lines, /throw\s+new\s+(?:RuntimeException|IllegalStateException)\b/)) {
      if (f.rel.startsWith('module-common-test/')) continue;
      throwHits.push({ file: f.rel, line: h.line, rule: 'no-raw-runtime-exception', text: h.text });
    }
    // *Errors.java 须 @Locale("zh-CN")（文件级，查首处定义行）
    if (f.rel.endsWith('Errors.java')) {
      const localeLine = lines.findIndex((l) => /@Locale\(\s*["']zh-CN["']\s*\)/.test(l));
      if (localeLine < 0 && /ErrorCode\s*\.\s*define|interface\s+\w+/.test(f.text)) {
        const defLine = lines.findIndex((l) => /interface\s+\w+|ErrorCode\s*\.\s*define/.test(l));
        localeHits.push({ file: f.rel, line: defLine + 1, rule: 'errors-locale-zh', text: '文件缺 @Locale("zh-CN")' });
      }
    }
    // 错误码集中：ErrorCode.define 出现在非 *Errors.java 文件
    lines.forEach((text, idx) => {
      const m = /ErrorCode\s*\.\s*define\s*\(/.exec(text);
      if (!m) return;
      if (!f.rel.endsWith('Errors.java')) {
        errLocHits.push({ file: f.rel, line: idx + 1, rule: 'error-code-centralize-errors-interface', text: text.trim() });
      }
      // 唯一性：取 define(...) 至行内配平括号的参数串
      let depth = 1;
      let i = m.index + m[0].length;
      while (i < text.length && depth > 0) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')') depth--;
        i++;
      }
      const code = depth === 0 ? extractErrorCode(text.slice(m.index + m[0].length, i)) : null;
      if (code) errCodeSites.push({ file: f.rel, line: idx + 1, code });
    });
    // catch 吞异常
    const catchRe = /catch\s*\(\s*[\w.<>\s|]+?\s+(\w+)\s*\)\s*\{/g;
    let cm;
    while ((cm = catchRe.exec(f.text)) !== null) {
      const body = catchBodyAfter(f.text, cm.index + cm[0].length - 1);
      if (body === null) continue;
      const lineNo = f.text.slice(0, cm.index).split('\n').length;
      if (!swallowsCatch(body, cm[1])) continue;
      // 方法体近似尾界：catch 体结束至下一个 2 空格缩进闭括号（4 空格代码下方法级括号不会
      // 以 2 空格闭合；兜底 2000 字符 + ERR_* 邻近 600 字符窗口限制误豁免）
      const bodyEnd = cm.index + cm[0].length - 1 + body.length + 1;
      const methodEnd = f.text.indexOf('\n  }', bodyEnd);
      const tail = f.text.slice(bodyEnd, methodEnd < 0 ? bodyEnd + 2000 : methodEnd);
      if (catchExemptForm(body, cm[1], tail)) continue;
      swallowWarns.push({ file: f.rel, line: lineNo, rule: 'catch-must-rethrow-or-log', text: cm[0].trim() });
    }
    // IoHelper：显式 .close()（正则面过近似，assumption 登记）
    for (const h of findLines(lines, /(?<![.\w])[\w.)\]]+\.close\(\)/))
      closeHits.push({ file: f.rel, line: h.line, rule: 'iohelper-safe-close', text: h.text });
  }

  // 错误码全局唯一性：同一 code 定义于 2+ 处 → 每个多余定义位 FAIL
  const byCode = new Map();
  for (const s of errCodeSites) {
    if (!byCode.has(s.code)) byCode.set(s.code, []);
    byCode.get(s.code).push(s);
  }
  for (const [code, sites] of byCode) {
    if (sites.length < 2) continue;
    const at = sites.map((s) => `${s.file}:${s.line}`).sort().join(', ');
    for (const s of [...sites].sort((a, b) => (a.file + a.line < b.file + b.line ? -1 : 1)).slice(1)) {
      errDupHits.push({ file: s.file, line: s.line, rule: `error-code-unique [${code}] 与 ${at} 重复`, text: code });
    }
  }

  add('STYLE-TIME', timeHits);
  add('STYLE-STRING', stringHits);
  add('STYLE-JSON', jsonHits);
  add('STYLE-GETBYTES', bytesHits);
  add('STYLE-SYSOUT', sysoutHits);
  add('STYLE-SPRING-ANNO', springHits);
  add('STYLE-CTRL-SVC-NAMING', namingHits);
  add('STYLE-TXN-IMPORT', txnHits);
  add('STYLE-EXCEPTION', [...extendsHits, ...throwHits], ['异常族含两半边：类名 Exception/Error 结尾须 extends NopException；禁 throw new RuntimeException/IllegalStateException']);
  add('STYLE-ERRORS-LOCALE', localeHits, ['*Errors.java 文件级判定：文件含 ErrorCode.define/interface 而全文无 @Locale("zh-CN") 时报一处']);
  add('STYLE-ERRORCODE', [...errLocHits, ...errDupHits], ['唯一性仅覆盖可解析为单个大写常量字符串字面量的 ErrorCode.define 实参（常量拼接等不参与，under）']);
  add('STYLE-CATCH-SWALLOW', swallowHits, ['catch 体判定：须含 throw，或日志调用参数含异常变量名；三形态豁免（recordFailure 消费/ignore 参数名/探测循环 continue+ERR_* 兜底出口）后残余降 warn，不进 FAIL/棘轮（登记 §1）'], swallowWarns);
  add('STYLE-IOHELPER', closeHits, ['对所有显式 .close() 报告（无法静态确认接收方为 Closeable，过近似，人工复核）']);

  return { report: buildReport({ domain: 'java-platform-style', models }), hits: { time: timeHits, string: stringHits, json: jsonHits, bytes: bytesHits, sysout: sysoutHits, spring: springHits, naming: namingHits, txn: txnHits, exception: [...extendsHits, ...throwHits], locale: localeHits, errorcode: [...errLocHits, ...errDupHits], swallow: swallowHits, swallowWarns, close: closeHits } };
}

function printFacts(files) {
  console.log(`facts: javaMainFiles=${files.length}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const files = loadJavaFiles(opts.repo);
  if (opts.facts) printFacts(files);
  if (files.length === 0) fail('零个判定对象（repo 无 src/main/java Java 文件）——零输出即失败', 1);
  const { report, hits } = runStyleChecks(files);
  const code = reportExitCode(report);
  const hitCount = Object.values(hits).reduce((n, h) => n + h.length, 0);
  console.log(`javaMainFiles=${files.length} totalHits=${hitCount}`);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else console.log(renderReport(report));
  if (opts.emitBaseline || opts.baseline) {
    process.exit(applyBaselineMode({ tool: PROGRAM, report, emitBaseline: opts.emitBaseline, baselinePath: opts.baseline }));
  }
  process.exit(code);
}

function invokedDirectly() {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    main();
  } catch (e) {
    fail(e?.message ?? String(e), 2);
  }
}
