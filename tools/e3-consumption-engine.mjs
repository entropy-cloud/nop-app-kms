#!/usr/bin/env node
/**
 * e3-consumption-engine.mjs — E3 消费与业务活跃度引擎（M3-WI6，只读，确定性）。
 *
 * 设计基准：docs/design/nop-dsl-semantic-analysis.md §5 E3（(输入原语, 泛型算法, 输出四值判定)）
 * 与 §6 判定与证据契约；plan docs/plans/dsl-semantic-analysis/2026-12-27-2350-wi6-e3-consumption-plan.md。
 *
 * 两个判定面（同一引擎）：
 *   C1 七通道 ERP 扫描器  closed registry 消费 tools/field-observability/{channels,gates}.mjs
 *      （只 import 不改动）：java-accessor（codegraph 非生成主源码 accessor 调用，approx:upper）、
 *      property-copy（OrmEntityCopier + 自定义 action bean 复制面，标准 CRUD Input/OutputBean 归
 *      CRUD 基底不计业务信号）、mybatis-mapper-xml（committed mapper XML 字段引用）、
 *      xbiz-xpl（<source> entity.<field> 字面）、view-binding（复用 WI3 P5 useFacts）、
 *      config-key-consumer（committed config key 字面消费）、runtime-activation（runtime capture
 *      页面 JSON 字段引用）。每通道 hitCount 引擎实测，绝不调用方自报；每个 field-sweep-input-v1
 *      经 channels.mjs validateSweepInput 校验。
 *   C2 CRUD-only / business-active 分型  按 S0–S11 信号阶梯汇总每字段 Use：
 *      任一业务通道正信号 → business-consumed（proved 正向）；仅 CRUD 基底信号且七通道五条件
 *      否定门全过且全部通道可扫 → crud-only（proved 否定）/ 无 CRUD 基底 → dead-candidate；
 *      门未过或存在不可扫通道（输入面缺席 → unprovable(input-face-empty)）→ unknown。
 *      no-hit 永不推 absent；单通道零命中不得推出 crud-only。
 *   C3 Java authority 动作面  @BizAction（committed 实测 24 处）参数声明-消费差分
 *      （P1.Param × P5.Use 集合差分，字面层，approx:upper；<source> AST 归 WI7 双 agent 裁决）。
 *
 * 判定契约（§6）：四值 verdict proved|violated|unprovable|skipped（分型四值
 * business-consumed|crud-only|dead-candidate|unknown 为 E3 专属输出类别，不新增处置类别入
 * analysis-denominator 封闭集）；violated 必带可重放 witness；unprovable 带封闭 reason 且禁带
 * witness；epistemic 封闭四类；Java callgraph 结论一律 approx:upper。
 *
 * ERP 读取：committed-only，钉定 --erp-commit（默认 c889aab2f，与 WI3 revisionRef 一致），全部
 * 内容经 `git show <commit>:<path>`；绝不读 ERP 工作区文件。记录 erpHeadObserved（live HEAD，
 * 只记录不采用），不同则登记 unprovable(head-divergence)。
 *
 * 确定性：键排序（stableStringify）、无时钟戳、runId = 输入内容哈希、重跑字节一致；
 * `--out` 含 `analyzed` 路径段拒绝（exit 2，零写入）。
 *
 * CLI:
 *   node tools/e3-consumption-engine.mjs --erp-root <dir> --schema-root <dir> --out <file>
 *   [--erp-commit <sha>]
 *
 * 零依赖，Node >= 25。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { assertOutputPathAllowed } from './xdef-metamodel.mjs';
import { DEFAULT_ERP_COMMIT, stableStringify } from './xtend-merge.mjs';
import { GitErpSource, genViewFieldSurface } from './e1-declaration-engine.mjs';
import {
  SWEEP_INPUT_SCHEMA,
  buildRegistry,
  deriveWi6Evidence,
  validateSweepInput,
} from './field-observability/channels.mjs';
import { CERTIFICATE_SCHEMA, certificateDigest, validateAxes, validateEvidence } from './field-observability/certificate.mjs';
import {
  CHANNEL_UNIVERSE,
  coreGateConditions,
  evaluateConditions,
  makeNegationGate,
} from './field-observability/gates.mjs';

export const E3_VERDICTS_KIND = 'e3-consumption-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M3-WI6';

/** E3 分型四值输出（E3 专属；不新增 analysis-denominator 处置类别，分母登记沿用其封闭集）。 */
export const TYPINGS = Object.freeze(['business-consumed', 'crud-only', 'dead-candidate', 'unknown']);
export const EPISTEMIC_CLOSED = Object.freeze(['measured', 'heuristic', 'judged', 'proved']);
/** Java callgraph 结论标注（§5 E3：approx:upper 强制在场）。 */
export const JAVA_APPROX = 'upper';
/** 每 (subject, channel) 保留的 sweepEvidence 条数上限（确定性截断；hitCount 永不截断）。 */
export const EVIDENCE_CAP = 5;

const PROGRAM = 'e3-consumption-engine';

/** git grep 包装：exit 1（无匹配）返回空列表，其余失败抛错（committed-only，钉定 commit）。 */
function gitGrepLines(erpRoot, args) {
  const r = spawnSync('git', ['grep', ...args], { cwd: erpRoot, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status === 0) return r.stdout.split('\n').filter(Boolean);
  if (r.status === 1) return [];
  throw new Error(`git grep failed: ${(r.stderr ?? r.error?.message ?? 'unknown error').trim()}`);
}

const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const fail = (msg, { exitCode = 1 } = {}) => {
  process.stderr.write(`${PROGRAM}: ${msg}\n`);
  process.exit(exitCode);
};

const compareUtf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const cap = (rows) => (rows.length > EVIDENCE_CAP
  ? { evidence: rows.slice(0, EVIDENCE_CAP), truncated: rows.length - EVIDENCE_CAP }
  : { evidence: rows, truncated: 0 });

/** hitCount 全量累计、evidence 确定性截断的通道命中累加器（hitCount 永不截断）。 */
function makeAccumulator() {
  const m = new Map();
  return {
    add(subject, entry) {
      if (!m.has(subject)) m.set(subject, { hitCount: 0, evidence: [], truncated: 0 });
      const e = m.get(subject);
      e.hitCount += 1;
      if (e.evidence.length < EVIDENCE_CAP) e.evidence.push(entry);
      else e.truncated += 1;
    },
    map: m,
  };
}

// -------- codegraph 只读装载（analyzed/ 只读；注入式以供夹具测试） --------

/**
 * 流式读取 codegraph ndjson（analyzed/erp-codegraph，只读）。
 * 返回 { symbols: [{id,kind,name,qualifiedName,filePath,line}], calls: [{callerId,calleeId,line}], files: [{id,filePath}] }。
 */
export function loadCodegraph(dir) {
  const readNdjson = (file, pick) => {
    const rows = [];
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const line of text.split('\n')) {
      if (!line) continue;
      rows.push(pick(JSON.parse(line)));
    }
    return rows;
  };
  return {
    symbols: readNdjson('symbols.ndjson', (d) => ({
      id: d.id, kind: d.kind, name: d.name, qualifiedName: d.qualifiedName,
      filePath: d.filePath, line: d.line,
    })),
    calls: readNdjson('calls.ndjson', (d) => ({ callerId: d.callerId, calleeId: d.calleeId, line: d.line })),
    files: readNdjson('files.ndjson', (d) => ({ id: d.id, filePath: d.filePath })),
  };
}

/** 只读收集 runtime capture 页面 JSON（analyzed/erp-runtime/pages；*.page.json，排除 .source.json）。 */
export function loadRuntimePages(pagesDir) {
  const pages = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => compareUtf8(a.name, b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.page.json') && !e.name.endsWith('.source.json')) {
        pages.push({ path: p, text: fs.readFileSync(p, 'utf8') });
      }
    }
  };
  walk(pagesDir);
  return pages;
}

// -------- 业务源码面谓词（_gen 经 /_gen/ 路径过滤排除；committed-only） --------

/** 非生成主源码 Java 面（java-accessor / property-copy / config 消费者共同的业务范围谓词）。 */
export const isBusinessJavaPath = (p) => typeof p === 'string'
  && p.endsWith('.java')
  && p.includes('/src/main/java/')
  && !p.includes('_gen')
  && !p.includes('/test/')
  && !p.startsWith('_tmp/');

/** 实体 FQCN → 生成基类 FQCN（app.erp.x.dao.entity.E → ...dao.entity._gen._E）。 */
const genBaseFqcn = (fqcn) => {
  const i = fqcn.lastIndexOf('.');
  return `${fqcn.slice(0, i)}._gen._${fqcn.slice(i + 1)}`;
};

const cap1 = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const ACCESSOR_METHOD_RE = /^(get|set|is)([A-Z][A-Za-z0-9_]*)$/;

/** 实体字段的 accessor 方法名（get/set/is × 大写驼峰；boolean isXxx 含于 get 消费面）。 */
export function accessorMethodNames(field) {
  return ['get', 'set', 'is'].map((p) => `${p}${cap1(field)}`);
}

// -------- 七通道扫描器（每通道返回 Map(subject → {hitCount, evidence:[{path,lines,scope}]})） --------

/**
 * C1-a java-accessor：codegraph accessor 调用，caller 限定非生成主源码 Java（approx:upper）。
 * codegraph 为 loadCodegraph 形状（注入式）；entityFields: [{fqcn, short, field, subject}]。
 */
export function scanJavaAccessors({ codegraph, entityFields, callIndex, symFileById }) {
  const fileById = new Map(codegraph.files.map((f) => [f.id, f.filePath]));
  const symById = symFileById ?? new Map(codegraph.symbols.map((s) => [s.id, s]));
  // 实体 accessor 方法符号索引：baseFqcn.methodName → [symbolId]
  const accessorIds = new Map();
  for (const s of codegraph.symbols) {
    if (s.kind !== 'METHOD') continue;
    const m = s.name.match(ACCESSOR_METHOD_RE);
    if (!m) continue;
    const i = s.qualifiedName.lastIndexOf('.');
    if (i < 0) continue;
    const base = s.qualifiedName.slice(0, i);
    const key = `${base}.${s.name}`;
    if (!accessorIds.has(key)) accessorIds.set(key, []);
    accessorIds.get(key).push(s.id);
  }
  const acc = makeAccumulator();
  const add = (subject, filePath, line) => acc.add(subject, { path: filePath, lines: String(line), scope: 'java-accessor-call' });
  for (const ef of entityFields) {
    const bases = [ef.fqcn, genBaseFqcn(ef.fqcn)];
    const ids = new Set();
    for (const base of bases) {
      for (const mn of accessorMethodNames(ef.field)) {
        for (const id of accessorIds.get(`${base}.${mn}`) ?? []) ids.add(id);
      }
    }
    if (!ids.size) continue;
    const idx = callIndex ?? buildCallIndex(codegraph);
    for (const id of ids) {
      for (const c of idx.get(id) ?? []) {
        const caller = symById.get(c.callerId);
        const callerFile = caller?.filePath ?? fileById.get(caller?.id);
        if (!callerFile || !isBusinessJavaPath(callerFile)) continue;
        add(ef.subject, callerFile, c.line);
      }
    }
  }
  return acc.map;
}

/** calleeId → calls 索引（O(calls) 一次构建；扫描器按 accessor 符号直查）。 */
export function buildCallIndex(codegraph) {
  const idx = new Map();
  for (const c of codegraph.calls) {
    if (!idx.has(c.calleeId)) idx.set(c.calleeId, []);
    idx.get(c.calleeId).push(c);
  }
  return idx;
}

/**
 * C1-b property-copy：OrmEntityCopier 复制面 + 自定义 action bean（标准 <Entity>InputBean/
 * <Entity>OutputBean 归 CRUD 基底，不计业务信号；pattern 在 channelReports 显式登记）。
 * copierFiles/beanFiles 为 [{path, text}]（committed-only 由调用方经 GitErpSource 提供）。
 */
export function scanPropertyCopy({ copierFiles, beanFiles, entityFields }) {
  const acc = makeAccumulator();
  const add = (subject, p, line) => acc.add(subject, { path: p, lines: String(line), scope: 'property-copy-site' });
  const fieldRe = (field) => new RegExp(`(?<![A-Za-z0-9_$])${field}(?![A-Za-z0-9_$])`, 'g');
  // 自定义 action bean：前缀 = 实体 short 的更长匹配（ErpCsTicketActionInputBean → ErpCsTicketAction）
  const customBeans = [];
  for (const b of beanFiles) {
    const m = b.path.match(/\/([A-Za-z0-9_]+(?:InputBean|OutputBean))\.java$/);
    if (!m) continue;
    const beanShort = m[1].replace(/(InputBean|OutputBean)$/, '');
    // 标准 <Entity>InputBean/OutputBean（beanShort === 实体 short）归 CRUD 基底；其余命名 bean
    // （action/step 等自定义面）计业务复制面
    customBeans.push({ path: b.path, text: b.text, beanShort });
  }
  for (const ef of entityFields) {
    for (const b of customBeans) {
      if (!b.beanShort.startsWith(ef.short) || b.beanShort === ef.short) continue; // 标准 CRUD bean 排除
      const re = fieldRe(ef.field);
      let m;
      while ((m = re.exec(b.text)) !== null) {
        add(ef.subject, b.path, b.text.slice(0, m.index).split('\n').length);
      }
    }
    for (const c of copierFiles) {
      if (!c.text.includes(ef.short)) continue;
      const re = fieldRe(ef.field);
      let m;
      while ((m = re.exec(c.text)) !== null) {
        add(ef.subject, c.path, c.text.slice(0, m.index).split('\n').length);
      }
    }
  }
  return acc.map;
}

/**
 * C1-c mybatis-mapper-xml：committed mapper XML 字段引用。输入面缺席（0 个 mapper 文件）时
 * 返回 { hits: empty Map, inputFaceCount: 0 }——不可扫通道由分型降级 unknown + unprovable 登记。
 */
export function scanMapperXml({ mapperFiles, entityFields }) {
  const acc = makeAccumulator();
  const add = (subject, p, line) => acc.add(subject, { path: p, lines: String(line), scope: 'mapper-xml-field-ref' });
  for (const f of mapperFiles) {
    // 实体归属：mapper 文件内容引用实体 short（type= / resultMap of）或文件名含实体 short
    for (const ef of entityFields) {
      if (!f.text.includes(ef.short)) continue;
      const re = new RegExp(`(?<![A-Za-z0-9_$])${ef.field}(?![A-Za-z0-9_$])`, 'g');
      let m;
      while ((m = re.exec(f.text)) !== null) {
        add(ef.subject, f.path, f.text.slice(0, m.index).split('\n').length);
      }
    }
  }
  return { hits: acc.map, inputFaceCount: mapperFiles.length };
}

/**
 * C1-d xbiz-xpl：<source> CDATA 内 entity.<field> / getXxx() 字面（字面层；超字面量 AST 归 WI7）。
 */
export function scanXbizXpl({ xbizFiles, entityFields }) {
  const acc = makeAccumulator();
  const add = (subject, p, line) => acc.add(subject, { path: p, lines: String(line), scope: 'xbiz-source-literal' });
  for (const f of xbizFiles) {
    const shortM = f.path.match(/\/model\/([A-Za-z0-9_]+)\/\1\.xbiz$/);
    if (!shortM) continue;
    const short = shortM[1];
    const fields = entityFields.filter((ef) => ef.short === short);
    if (!fields.length) continue;
    for (const sm of f.text.matchAll(/<source>([\s\S]*?)<\/source>/g)) {
      const block = sm[1];
      const line0 = f.text.slice(0, sm.index).split('\n').length;
      for (const ef of fields) {
        const re = new RegExp(`(?<![A-Za-z0-9_$])${ef.field}(?![A-Za-z0-9_$])`, 'g');
        let m;
        while ((m = re.exec(block)) !== null) {
          add(ef.subject, f.path, line0 + block.slice(0, m.index).split('\n').length - 1);
        }
      }
    }
  }
  return acc.map;
}

/**
 * C1-e view-binding：复用 WI3 P5 useFacts（channel=view-binding），不重扫视图 XML。
 * 字段粒度：useFact 的 candidateTarget/surface 字面含该实体字段名且 consumer 归属该实体模型目录。
 */
export function scanViewBinding({ useFacts, entityFields }) {
  const acc = makeAccumulator();
  for (const ef of entityFields) {
    for (const u of useFacts) {
      if (u.channel !== 'view-binding') continue;
      const ref = `${u.consumer ?? ''} ${u.subject ?? ''}`;
      if (!ref.includes(`/${ef.short}.`) && !ref.includes(`/${ef.short}/`)) continue;
      const token = u.candidateTarget ?? u.surface ?? '';
      if (token !== ef.field && !new RegExp(`(^|[:.])${ef.field}($|[^A-Za-z0-9_])`).test(token)) continue;
      acc.add(ef.subject, { path: u.consumer ?? u.subject, lines: String(u.line ?? 1), scope: 'wi3-view-binding-fact' });
    }
  }
  return acc.map;
}

/**
 * C1-f config-key-consumer：committed config key 字面消费（key 宇宙 = committed yaml/properties
 * 中的 erp.* key；消费面 = committed 主源码 Java 中的 key 字面引用）。字段归属：key 段精确等于
 * 字段名（camel/ snake / kebab 段，长度 ≥4 防噪）。
 */
export function scanConfigKeys({ configKeySites, entityFields }) {
  const acc = makeAccumulator();
  for (const site of configKeySites) {
    const segments = site.key.split(/[._-]/).map((s) => s.toLowerCase());
    for (const ef of entityFields) {
      if (ef.field.length < 4) continue;
      if (!segments.includes(ef.field.toLowerCase())) continue;
      acc.add(ef.subject, { path: site.path, lines: String(site.line), scope: `config-key:${site.key}` });
    }
  }
  return acc.map;
}

/**
 * C1-g runtime-activation：runtime capture 页面 JSON 字段引用（analyzed/erp-runtime 只读）。
 * 页面 → 实体归属：页面 @mutation:/@query: 字面引用实体 short；无激活 trace 时输入面缺席如实登记。
 */
export function scanRuntimeActivation({ pages, entityFields }) {
  const acc = makeAccumulator();
  const ownHits = new Map();
  const crossHits = new Map();
  const entityRe = /@(?:mutation|query):([A-Za-z0-9_]+)__/g;
  for (const page of pages) {
    const shorts = new Set();
    let m;
    while ((m = entityRe.exec(page.text)) !== null) shorts.add(m[1]);
    if (!shorts.size) continue;
    for (const ef of entityFields) {
      if (!shorts.has(ef.short)) continue;
      // 归因纪律：实体自有 CRUD 页（路径含 /<Entity>/）= 生成 CRUD 基底的激活面，非业务信号；
      // 跨页引用（cross-page）才计业务信号。own/cross 计数分开留痕。
      const ownPage = page.path.includes(`/${ef.short}/`);
      const re = new RegExp(`(?<![A-Za-z0-9_$])"?(name|fieldName)"?\\s*:\\s*"?${ef.field}"?`, 'g');
      let mm;
      while ((mm = re.exec(page.text)) !== null) {
        const scope = ownPage ? 'runtime-page-field:crud-own-page' : 'runtime-page-field:cross-page';
        acc.add(ef.subject, { path: page.path, lines: '1', scope });
        if (ownPage) ownHits.set(ef.subject, (ownHits.get(ef.subject) ?? 0) + 1);
        else crossHits.set(ef.subject, (crossHits.get(ef.subject) ?? 0) + 1);
      }
    }
  }
  const bySubject = new Map();
  for (const [subject, e] of acc.map) {
    bySubject.set(subject, {
      ...e,
      ownPageHits: ownHits.get(subject) ?? 0,
      crossPageHits: crossHits.get(subject) ?? 0,
    });
  }
  return { hits: bySubject, inputFaceCount: pages.length };
}

// -------- field-sweep-input-v1 构造（closed registry 消费 channels.mjs 校验器） --------

const CHANNEL_PATTERN = Object.freeze({
  'java-accessor': 'codegraph accessor-call: ^(?:get|set|is)[A-Z] on dao-entity (incl. _gen base), caller in non-generated src/main Java',
  'property-copy': 'literal word-boundary field token in OrmEntityCopier copy sites + custom action Input/OutputBean (standard CRUD beans excluded)',
  'mybatis-mapper-xml': 'literal word-boundary field token in committed mapper XML referencing the entity',
  'xbiz-xpl': '<source> CDATA literal field token for the owning entity (literal layer only; AST deferred to WI7)',
  'view-binding': 'WI3 P5 useFacts channel=view-binding, consumer-owned entity + candidateTarget/surface field token',
  'config-key-consumer': 'committed config key literal (erp.*) consumed in committed main-scope Java; key segment equals field name (len>=4)',
  'runtime-activation': 'runtime capture page JSON name/fieldName literal for @mutation/@query-referenced entity',
});
const CHANNEL_SCOPE = Object.freeze({
  'java-accessor': 'data-plane:erp-codegraph-committed-ERPCOMMIT; range:non-generated src/main Java callers (/_gen/ and /test/ excluded); approx:upper',
  'property-copy': 'data-plane:erp-committed-ERPCOMMIT; range:src/main Java OrmEntityCopier sites + custom action beans',
  'mybatis-mapper-xml': 'data-plane:erp-committed-ERPCOMMIT; range:committed mapper XML files',
  'xbiz-xpl': 'data-plane:erp-committed-ERPCOMMIT; range:erp/*/model/<Entity>/<Entity>.xbiz <source> blocks',
  'view-binding': 'data-plane:wi3-p5-usefacts; range:channel=view-binding facts of the entity model directory',
  'config-key-consumer': 'data-plane:erp-committed-ERPCOMMIT; range:committed yaml/properties erp.* keys consumed in src/main Java literals',
  'runtime-activation': 'data-plane:analyzed-erp-runtime-pages; range:captured *.page.json (non-source) referencing the entity',
});

/** 每字段七通道 sweep → field-sweep-input-v1（subject 级 state 为观测态，非存在性断言）。 */
export function buildFieldSweepInput({ subject, perChannel, commit }) {
  const channels = CHANNEL_UNIVERSE.map((ch) => {
    const e = perChannel.get(ch) ?? { hitCount: 0, evidence: [] };
    const { evidence } = cap(e.evidence);
    return {
      channel: ch,
      pattern: CHANNEL_PATTERN[ch],
      scope: CHANNEL_SCOPE[ch].replaceAll('ERPCOMMIT', commit),
      hitCount: e.hitCount,
      sweepEvidence: evidence.length
        ? evidence
        : [{ path: `field-sweep:no-hit:${ch}`, lines: '0', scope: CHANNEL_SCOPE[ch].replaceAll('ERPCOMMIT', commit) }],
    };
  });
  const total = channels.reduce((s, c) => s + c.hitCount, 0);
  const input = {
    schema: SWEEP_INPUT_SCHEMA,
    subject,
    state: total > 0 ? 'present' : 'absent',
    channels,
  };
  return validateSweepInput(input);
}

// -------- 五条件否定门对接（gates.mjs 权威函数原样调用，不 fork） --------

const NEGATION_PROPOSITION = (subject) => `field ${subject} never used outside generated CRUD base (seven-channel sweep)`;

/**
 * 对零业务信号字段评估五条件否定门。返回 {sweepInput, evidence, axes, digest,
 * gate:{passed,conditions}, corePassed, credited}。credited=false 当门未过或存在不可扫通道
 * （输入面缺席），分型降级 unknown + unprovable 登记（no-hit 永不推 absent）。
 */
export function evaluateNegationGate({ subject, perChannel, commit, unscannableChannels }) {
  const sweepInput = buildFieldSweepInput({ subject, perChannel, commit });
  const evidence = deriveWi6Evidence(sweepInput, sweepInput.channels);
  const axes = {
    observation: 'observed',
    mappingResolution: 'resolved',
    coverage: 'unknown',
    runtimeActivation: 'indeterminate',
    proposedBy: 'tool',
    signoff: 'pending',
  };
  validateAxes(axes);
  validateEvidence(evidence);
  const proposition = NEGATION_PROPOSITION(subject);
  const digest = certificateDigest({ proposition, axes, evidence });
  const conditions = evaluateConditions({ proposition, axes, evidence, digest });
  const gate = makeNegationGate(conditions);
  const core = coreGateConditions(evidence);
  const corePassed = Object.values(core).every((ok) => ok === true);
  const credited = gate.passed && unscannableChannels.length === 0;
  return {
    sweepInput,
    evidence,
    axes,
    proposition,
    digest,
    gate,
    corePassed,
    credited,
    unscannableChannels: [...unscannableChannels].sort(compareUtf8),
  };
}

// -------- Java authority 动作面（@BizAction 参数声明-消费差分，P1.Param × P5.Use） --------

/**
 * 解析 committed @BizAction 注解站点（非 _gen / 非 test / 非注释行），提取方法名与参数名
 * （字面层解析，approx:upper）。返回 [{file, line, methodName, params:[names], entityShort}]。
 */
export function parseBizActionSites(erp) {
  const sites = [];
  for (const p of erp.listFiles()) {
    if (!isBusinessJavaPath(p)) continue;
    const text = erp.read(p);
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*@BizAction\s*$/.test(lines[i])) continue;
      // 方法签名：注解后第一个非空非注解行起始的方法声明
      let j = i + 1;
      let sig = '';
      while (j < lines.length && j - i < 20) {
        const t = lines[j].trim();
        if (t.startsWith('@')) { j++; continue; }
        sig += `${t} `;
        // 签名面：跨行参数列表累积到闭合 `);` 或 `) {`；@Name 注解在参数解析时剥离
        if (/\)\s*(;|\{)/.test(sig)) break;
        j++;
      }
      const mm = sig.match(/([A-Za-z0-9_<>, ?[\]]+)\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/);
      if (!mm) continue;
      // 参数面取「方法 ( 到闭合 )」贪心段（@Name 注解含括号，[^)] 截断会丢参）
      const paramText = (sig.match(/\((.*)\)\s*(?:;|\{)/s)?.[1] ?? mm[3]).replace(/@Name\(\s*"[^"]*"\s*\)/g, '');
      const params = paramText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const toks = s.replace(/@Name\("[^"]*"\)\s*/, '').split(/\s+/);
          return toks[toks.length - 1];
        })
        .filter((s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s));
      const entityShort = (p.match(/\/([A-Za-z0-9_]+)BizModel\.java$/)?.[1] ?? p.match(/I([A-Za-z0-9_]+)Biz\.java$/)?.[1]) ?? null;
      sites.push({ file: p, line: i + 1, methodName: mm[2], params, entityShort });
    }
  }
  return sites.sort((a, b) => compareUtf8(`${a.file}:${a.line}`, `${b.file}:${b.line}`));
}

/**
 * P1.Param × P5.Use 集合差分：P1 声明参数 − 实现方法体字面消费。实现未解析 → unprovable。
 * 返回 per-site envelope（§6 四值 verdict + witness 纪律）。
 */
export function runParamDifferential({ erp, sites, paramDeclarations }) {
  const byAction = new Map();
  for (const pd of paramDeclarations) {
    const m = pd.subject.match(/^param:(.+)\.([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/);
    if (!m) continue;
    const key = `${m[1]}.${m[2]}`;
    if (!byAction.has(key)) byAction.set(key, []);
    byAction.get(key).push({ subject: pd.subject, name: m[3], file: pd.file, line: pd.line });
  }
  const entries = [];
  for (const site of sites) {
    const fqcn = site.entityShort
      ? (() => {
          const p = erp.listFiles().find((f) => new RegExp(`/dao/entity/${site.entityShort}\\.java$`).test(f));
          if (!p) return null;
          const m = p.match(/src\/main\/java\/((?:app\/[a-z]+(?:\/[a-z]+)*)\/dao\/entity)\/([A-Za-z0-9_]+)\.java$/);
          return m ? `${m[1].replaceAll('/', '.')}.${m[2]}` : null;
        })()
      : null;
    const p1Declared = fqcn ? (byAction.get(`${fqcn}.${site.methodName}`) ?? []) : [];
    const violated = [];
    const unprovable = [];
    // 声明面仲裁：P1.Param（xbiz 权威）缺席时回退 site 声明面（Java authority，approx:upper），
    // 差分仍然非空（不静默跳过）；两套声明面在 entries 中显式分列。
    const declared = p1Declared.length
      ? p1Declared
      : site.params.map((name) => ({ subject: `java-site:${site.file}:${site.line}#${name}`, name, file: site.file, line: site.line }));
    const declarationFace = p1Declared.length ? 'P1.Param' : 'java-authority-site-params';
    if (!fqcn) {
      unprovable.push({ reason: 'unprovable(entity-fqcn-unresolved)' });
    } else if (!p1Declared.length) {
      unprovable.push({ reason: 'unprovable(p1-param-declarations-absent)', fallbackFace: 'java-authority-site-params' });
    }
    // P5.Use 消费面：service 模块 <Entity>BizModel.java 同名方法体（字面 token）
    let consumed = null;
    if (fqcn && declared.length) {
      const implPath = erp.listFiles().find((p) => p.endsWith(`/${site.entityShort}BizModel.java`) && isBusinessJavaPath(p));
      if (!implPath) {
        unprovable.push({ reason: 'unprovable(param-consumer-unresolved)' });
      } else {
        const implText = erp.read(implPath);
        const im = implText.match(new RegExp(`${site.methodName}\\s*\\(([^)]*)\\)\\s*(?:\\{[^\\n]*\\n)?`));
        if (!im) {
          unprovable.push({ reason: 'unprovable(param-consumer-method-unresolved)' });
        } else {
          const bodyStart = im.index + im[0].length;
          const bodyEnd = implText.indexOf('\n    }', bodyStart);
          const body = implText.slice(bodyStart, bodyEnd < 0 ? implText.length : bodyEnd);
          consumed = declared
            .map((d) => ({ name: d.name, consumed: new RegExp(`(?<![A-Za-z0-9_$])${d.name}(?![A-Za-z0-9_$])`).test(body) }))
            .sort((a, b) => compareUtf8(a.name, b.name));
          for (const d of declared.filter((d) => !consumed.find((c) => c.name === d.name)?.consumed)) {
            violated.push({
              subjectId: d.subject,
              file: site.file,
              line: site.line,
              model: `${declarationFace} × P5.Use set-difference (literal-level, approx:upper)`,
              trace: { site: `${site.file}:${site.line}`, impl: implPath, methodName: site.methodName, paramName: d.name },
            });
          }
        }
      }
    }
    const verdict = violated.length > 0 ? 'violated' : unprovable.length > 0 ? 'unprovable' : 'proved';
    entries.push({
      site: `${site.file}:${site.line}`,
      methodName: site.methodName,
      declarationFace,
      declared: declared.map((d) => d.subject).sort(compareUtf8),
      consumed: (consumed ?? []).map((c) => c.name).sort(compareUtf8),
      verdict,
      violated: violated.sort((a, b) => compareUtf8(a.subjectId, b.subjectId)),
      unprovable,
    });
  }
  return entries;
}

// -------- 主构建 --------

function loadFactModel(here) {
  return JSON.parse(fs.readFileSync(path.join(here, 'data/dsl-semantic-view/dsl-fact-model.json'), 'utf8'));
}

/**
 * 构建确定性 E3 报告。注入面：erp（GitErpSource 或夹具）、codegraph、runtimePages 可注入。
 */
export function buildE3Consumption({
  erp, erpCommit, erpHeadObserved, factModel, codegraph, runtimePages, schemaRootLabel,
  overrides = {},
}) {
  const revisionRef = factModel.erpCommit ?? erpCommit;

  // P1 字段宇宙：entity:<fqcn>.field:<name>
  const entityShort = (fqcn) => fqcn.split('.').pop();
  const bySubject = new Map();
  for (const fd of factModel.p1.fieldDeclarations) {
    const m = fd.subject.match(/^entity:(.+)\.field:([A-Za-z0-9_]+)$/);
    if (!m) continue;
    if (!bySubject.has(fd.subject)) {
      bySubject.set(fd.subject, { fqcn: m[1], short: entityShort(m[1]), field: m[2], subject: fd.subject });
    }
  }
  const entityFields = [...bySubject.values()].sort((a, b) => compareUtf8(a.subject, b.subject));

  // ---- committed 输入面收集（engine-measured；mapper 输入面缺席如实 NOT-APPLICABLE） ----
  const mapperFiles = erp.listFiles()
    .filter((p) => /mapper[^/]*\.xml$|Mapper\.xml$/.test(p.split('/').pop()) && !p.includes('_gen'))
    .sort()
    .map((p) => ({ path: p, text: erp.read(p) }));
  const xbizFiles = erp.listFiles()
    .filter((p) => p.endsWith('.xbiz') && !p.includes('_gen'))
    .sort()
    .map((p) => ({ path: p, text: erp.read(p) }));
  const beanFiles = erp.listFiles()
    .filter((p) => /(?:InputBean|OutputBean)\.java$/.test(p) && isBusinessJavaPath(p))
    .sort()
    .map((p) => ({ path: p, text: erp.read(p) }));
  const copierPaths = overrides.copierFiles
    ? overrides.copierFiles.map((c) => c.path)
    : gitGrepLines(erp.erpRoot, ['-l', 'OrmEntityCopier', erpCommit, '--', '*.java'])
    .map((l) => l.replace(`${erpCommit}:`, ''))
    .filter(isBusinessJavaPath)
    .sort();
  const copierFiles = overrides.copierFiles
    ?? copierPaths.map((p) => ({ path: p, text: erp.read(p) }));
  // config key 字面宇宙 + 消费站点：committed yaml/properties 中 erp.* key 在主源码 Java 中的字面引用
  const configYaml = erp.listFiles()
    .filter((p) => /\.(yaml|yml|properties)$/.test(p) && !p.includes('/test/') && !p.includes('_gen'))
    .sort();
  let keySet = new Set();
  for (const p of configYaml) {
    for (const km of erp.read(p).matchAll(/\b(erp\.[A-Za-z0-9_.]{2,})\b/g)) keySet.add(km[1]);
  }
  let configKeySites = [];
  if (overrides.configKeySites) {
    configKeySites = overrides.configKeySites;
  } else if (keySet.size) {
    const grepOut = gitGrepLines(erp.erpRoot, ['-n', '-E', `"(${[...keySet].sort(compareUtf8).join('|')})"`, erpCommit, '--', '*.java']);
    for (const line of grepOut) {
      if (!line) continue;
      const m = line.match(/^(?:[^:]+):(.+?):(\d+):(.*)$/);
      if (!m) continue;
      const p = m[1];
      if (!isBusinessJavaPath(p)) continue;
      for (const km of m[3].matchAll(new RegExp(`"(${[...keySet].sort(compareUtf8).join('|')})"`, 'g'))) {
        configKeySites.push({ path: p, line: Number(m[2]), key: km[1] });
      }
    }
  }
  configKeySites.sort((a, b) => compareUtf8(`${a.path}:${a.line}:${a.key}`, `${b.path}:${b.line}:${b.key}`));
  if (overrides.configKeySites) keySet = new Set(configKeySites.map((c) => c.key));

  const unscannableChannels = [];
  if (mapperFiles.length === 0) unscannableChannels.push('mybatis-mapper-xml');
  if (runtimePages.length === 0) unscannableChannels.push('runtime-activation');

  // ---- 七通道实测扫描 ----
  const callIndex = buildCallIndex(codegraph);
  const symFileById = new Map(codegraph.symbols.map((s) => [s.id, s]));
  const hits = {
    'java-accessor': scanJavaAccessors({ codegraph, entityFields, callIndex, symFileById }),
    'property-copy': scanPropertyCopy({ copierFiles, beanFiles, entityFields }),
    'mybatis-mapper-xml': scanMapperXml({ mapperFiles, entityFields }).hits,
    'xbiz-xpl': scanXbizXpl({ xbizFiles, entityFields }),
    'view-binding': scanViewBinding({ useFacts: factModel.p5.useFacts ?? [], entityFields }),
    'config-key-consumer': scanConfigKeys({ configKeySites, entityFields }),
    'runtime-activation': scanRuntimeActivation({ pages: runtimePages, entityFields }).hits,
  };

  // ---- C2 分型（S0–S11 信号阶梯汇总） ----
  const fieldSignals = [];
  const sweeps = [];
  const impactChains = [];
  const anchorSubjects = new Set([
    'entity:app.erp.cs.dao.entity.ErpCsTicket.field:progress',
    'entity:app.erp.cs.dao.entity.ErpCsTicket.field:lastEscalationAt',
    'entity:app.erp.cs.dao.entity.ErpCsTicket.field:escalationCount',
    'entity:app.erp.cs.dao.entity.ErpCsTicket.field:lastEscalationLevel',
  ]);
  const typingCounts = { 'business-consumed': 0, 'crud-only': 0, 'dead-candidate': 0, unknown: 0 };
  for (const ef of entityFields) {
    const perChannel = new Map();
    const businessPerChannel = new Map();
    let businessHits = 0;
    for (const ch of CHANNEL_UNIVERSE) {
      const e = hits[ch].get(ef.subject) ?? { hitCount: 0, evidence: [] };
      perChannel.set(ch, e);
      // 业务归因：runtime-activation 的实体自有 CRUD 页命中 = 生成 CRUD 基底激活面，不计业务信号
      const businessCount = ch === 'runtime-activation'
        ? Math.max(0, e.hitCount - (e.ownPageHits ?? 0))
        : e.hitCount;
      businessPerChannel.set(ch, { hitCount: businessCount, evidence: e.evidence });
      businessHits += businessCount;
    }
    // CRUD 基底：_gen 范围 accessor 调用（任何非业务范围调用面，含 _gen/test）
    const crudBaseline = crudBaselineHits(codegraph, ef, callIndex, symFileById) > 0;
    let typing;
    let gatePayload = null;
    if (businessHits > 0) {
      typing = 'business-consumed';
    } else {
      gatePayload = evaluateNegationGate({
        subject: ef.subject, perChannel: businessPerChannel, commit: erpCommit, unscannableChannels,
      });
      typing = gatePayload.credited ? (crudBaseline ? 'crud-only' : 'dead-candidate') : 'unknown';
    }
    typingCounts[typing] += 1;
    const record = {
      subject: ef.subject,
      entity: ef.fqcn,
      field: ef.field,
      signals: Object.fromEntries(CHANNEL_UNIVERSE.map((ch) => [ch, perChannel.get(ch).hitCount])),
      businessSignals: Object.fromEntries(CHANNEL_UNIVERSE.map((ch) => [ch, businessPerChannel.get(ch).hitCount])),
      crudBaseline,
      typing,
      gate: gatePayload
        ? {
            credited: gatePayload.credited,
            corePassed: gatePayload.corePassed,
            gatePassed: gatePayload.gate.passed,
            unscannableChannels: gatePayload.unscannableChannels,
          }
        : { credited: false, corePassed: null, gatePassed: null, unscannableChannels: [...unscannableChannels].sort(compareUtf8) },
    };
    fieldSignals.push(record);
    if (anchorSubjects.has(ef.subject)) {
      // 验收锚留痕：完整 sweep + gate payload + certificate-input-ready 证据面
      const payload = gatePayload ?? evaluateNegationGate({
        subject: ef.subject, perChannel: businessPerChannel, commit: erpCommit, unscannableChannels,
      });
      sweeps.push({
        sweepInput: payload.sweepInput,
        proposition: payload.proposition,
        axes: payload.axes,
        digest: payload.digest,
        evidence: payload.evidence,
        negationGate: payload.gate,
        corePassed: payload.corePassed,
        credited: payload.credited,
        certificateLinkage: {
          interface: CERTIFICATE_SCHEMA,
          adapter: 'channels.mjs deriveWi6Evidence + sweepAxes; gates.mjs evaluateConditions + makeNegationGate (imported, not forked)',
          note: 'certificate-input-ready payload; field-coverage-certificate-v1 emission stays with the certificate interface (not rewritten here)',
        },
      });
    }
    if (typing === 'business-consumed') {
      impactChains.push({
        subject: ef.subject,
        channels: CHANNEL_UNIVERSE
          .map((ch) => {
            const e = perChannel.get(ch);
            if (!e.hitCount) return null;
            const { evidence, truncated } = cap(e.evidence);
            return {
              channel: ch,
              hitCount: e.hitCount,
              evidenceTruncated: truncated,
              consumers: [...new Set(evidence.map((v) => v.path))].sort(compareUtf8),
            };
          })
          .filter(Boolean),
      });
    }
  }
  fieldSignals.sort((a, b) => compareUtf8(a.subject, b.subject));
  sweeps.sort((a, b) => compareUtf8(a.sweepInput.subject, b.sweepInput.subject));
  impactChains.sort((a, b) => compareUtf8(a.subject, b.subject));

  // ---- C3 Java authority 参数差分 ----
  const bizActionSites = parseBizActionSites(erp);
  const paramEntries = runParamDifferential({
    erp, sites: bizActionSites, paramDeclarations: factModel.p1.paramDeclarations ?? [],
  });

  // ---- channelReports（registry 事实：hitCount 引擎实测汇总；每通道 field-sweep 校验合法） ----
  const channelReports = CHANNEL_UNIVERSE.map((ch) => {
    const paths = new Set();
    let total = 0;
    let subjects = 0;
    for (const [, e] of hits[ch]) {
      total += e.hitCount;
      subjects += 1;
      for (const v of e.evidence) paths.add(v.path);
    }
    const inputFace = ch === 'java-accessor' ? codegraph.symbols.length
      : ch === 'view-binding' ? (factModel.p5.useFacts ?? []).length
        : ch === 'runtime-activation' ? runtimePages.length
          : ch === 'mybatis-mapper-xml' ? mapperFiles.length
            : ch === 'property-copy' ? copierFiles.length + beanFiles.length
              : ch === 'xbiz-xpl' ? xbizFiles.length
                : keySet.size;
    const notApplicable = inputFace === 0
      || (ch === 'config-key-consumer' && keySet.size === 0);
    return {
      channel: ch,
      pattern: CHANNEL_PATTERN[ch],
      scope: CHANNEL_SCOPE[ch].replaceAll('ERPCOMMIT', erpCommit),
      hitCount: total,
      sweepEvidence: (paths.size
        ? [...paths].sort(compareUtf8).slice(0, EVIDENCE_CAP).map((p) => ({ path: p, lines: '1', scope: 'channel-input-face' }))
        : [{ path: `field-sweep:no-hit:${ch}`, lines: '0', scope: CHANNEL_SCOPE[ch].replaceAll('ERPCOMMIT', erpCommit) }]),
      epistemic: 'measured',
      state: notApplicable ? 'NOT-APPLICABLE' : total > 0 ? 'present' : 'absent',
      inputFaceCount: inputFace,
      subjectsWithHits: subjects,
      approx: ch === 'java-accessor' ? JAVA_APPROX : null,
      evidenceCap: EVIDENCE_CAP,
      note: ch === 'property-copy'
        ? '标准 <Entity>InputBean/OutputBean 字段面归 CRUD 基底，不计业务信号；仅 OrmEntityCopier 复制点与自定义 action bean 计业务信号'
        : ch === 'mybatis-mapper-xml' && mapperFiles.length === 0
          ? 'committed 语料无 mybatis mapper XML 输入面：NOT-APPLICABLE(0 inputs)，分型降级 unknown + unprovable 登记，不冒充覆盖'
          : ch === 'runtime-activation' && runtimePages.length === 0
            ? 'runtime capture 无激活 trace：declared-absence，不冒充覆盖'
            : null,
    };
  }).sort((a, b) => compareUtf8(a.channel, b.channel));
  // registry 合法性自检（channel-registry-v1 经 channels.mjs 既有接口）
  const registry = buildRegistry(
    { schema: SWEEP_INPUT_SCHEMA, subject: 'e3-seven-channel-sweep', state: 'present', channels: channelReports.map((c) => ({
      channel: c.channel, pattern: c.pattern, scope: c.scope, hitCount: c.hitCount, sweepEvidence: c.sweepEvidence,
    })) },
  );

  // ---- unprovable / UNMODELED 残留登记（封闭 reason，禁带 witness） ----
  const unprovableLedger = [];
  if (erpHeadObserved && erpHeadObserved !== revisionRef) {
    unprovableLedger.push({
      reason: 'unprovable(head-divergence)',
      erpHeadObserved,
      revisionRef,
      note: 'ERP live HEAD 前移于事实模型 revisionRef：内容读取钉定 revisionRef（committed-only），HEAD 只记录（同 WI4/WI5 纪律）',
    });
  }
  for (const ch of unscannableChannels) {
    unprovableLedger.push({
      reason: 'unprovable(input-face-empty)',
      channel: ch,
      note: '通道输入面缺席：零命中不得计入否定门 credited；受影响负候选分型降级 unknown（no-hit ≠ absent）',
    });
  }

  // ---- 局部分母（七值分母沿用 analysis-denominator 封闭集，本引擎只登记局部） ----
  const headDivergence = erpHeadObserved && erpHeadObserved !== revisionRef
    ? { erpHeadObserved, revisionRef, disposition: 'unprovable(head-divergence)' }
    : { erpHeadObserved, revisionRef, disposition: 'aligned' };

  const inputHashes = {
    codegraphCalls: sha256Hex(stableStringify(codegraph.calls)),
    codegraphFiles: sha256Hex(stableStringify(codegraph.files)),
    codegraphSymbols: sha256Hex(stableStringify(codegraph.symbols)),
    configKeySites: sha256Hex(stableStringify(configKeySites)),
    dslFactModel: sha256Hex(stableStringify(factModel)),
    erpCommit,
    runtimePages: sha256Hex(stableStringify(runtimePages.map((p) => p.text))),
    schemaRootLabel: sha256Hex(String(schemaRootLabel ?? '')),
  };

  const report = {
    catalogKind: E3_VERDICTS_KIND,
    domain: DOMAIN,
    workItem: WORK_ITEM,
    verdictContract: {
      closedSet: VERDICT_FOUR,
      typingClosedSet: TYPINGS,
      witnessRule: 'violated 必带可重放 witness {subjectId,file,line,model,trace}；unprovable 带封闭 reason 且禁带 witness（§6）',
      epistemicClosedSet: EPISTEMIC_CLOSED,
      noHitNote: 'no-hit 不推 absent/unused；单通道零命中不得推出 crud-only；未过门或不可扫通道强制 unknown',
      approxNote: 'Java callgraph 结论一律 approx:upper；<source> 超字面量 AST 归 WI7 双 agent 裁决',
      denominatorNote: '七值处置分母以 analysis-denominator-v1 为唯一权威；本报告仅登记局部分母，不新增处置类别',
    },
    erpCommit,
    erpHeadObserved,
    erpReadPolicy: 'git-show-committed-content-only',
    revisionRef,
    headDivergence,
    inputs: {
      contentHashes: inputHashes,
      dslFactModelRunId: factModel.runId ?? null,
      dslFactModelWorkItem: factModel.workItem ?? null,
      schemaRootLabel: schemaRootLabel ?? null,
      channelUniverse: CHANNEL_UNIVERSE,
      sweepSchema: SWEEP_INPUT_SCHEMA,
      sweepScope: '否定门 sweep（field-sweep-input-v1）按 businessSignals 构造（runtime 实体自有 CRUD 页命中归 CRUD 基底，不计入否定命题的 hitCount；全量引擎实测命中留痕于 fieldSignals.signals）；sweep 事实 emitted 于验收锚四字段，其余零命中字段的 gate payload 由 fieldSignals.gate 留痕并逐字段可重算',
    },
    channelRegistry: registry,
    channelReports,
    fieldSignals,
    sweeps,
    impactChains,
    javaAuthorityParams: {
      approx: JAVA_APPROX,
      sites: bizActionSites.length,
      method: 'P1.Param × P5.Use set-difference (literal-level; <source> AST deferred to WI7 dual-agent ruling)',
      entries: paramEntries,
      verdict: paramEntries.some((e) => e.verdict === 'violated') ? 'violated'
        : paramEntries.some((e) => e.verdict === 'unprovable') ? 'unprovable' : 'proved',
    },
    localDenominator: {
      p1Fields: entityFields.length,
      typingCounts,
      channelsMeasured: CHANNEL_UNIVERSE.length,
      channelsUnscannable: [...unscannableChannels].sort(compareUtf8),
      sweepsEmitted: sweeps.length,
      impactChains: impactChains.length,
      bizActionSites: bizActionSites.length,
      configKeysInUniverse: keySet.size,
      mapperFiles: mapperFiles.length,
      runtimePages: runtimePages.length,
      businessAttributionNote: 'business-consumed 按 businessSignals 判定：runtime-activation 实体自有 CRUD 页命中（crud-own-page）归 CRUD 基底，不计业务信号；signals 为通道全量引擎实测命中',
      note: '局部分母只覆盖本引擎判定面；全量七值处置收敛登记归 WI10（analysis-denominator-v1 唯一权威）',
    },
    unprovableLedger: unprovableLedger.sort((a, b) => compareUtf8(a.reason, b.reason)),
    unmodeledCarryOver: [
      { source: 'WI7', reason: 'UNMODELED(source-ast)', note: '<source> 超字面量 XPL AST 语义分析归 WI7 双 agent 裁决后实施' },
      { source: 'WI3-dsl-fact-model', reason: 'unprovable(overwrite-policy-encoding-unmapped)', note: '承接 WI3/WI4 登记，本引擎不重写' },
      { source: 'runtime-activation', reason: 'UNMODELED(activation-trace)', note: runtimePages.length === 0 ? '无激活 trace：declared-absence 终态' : '激活 trace 在场，通道已实测' },
    ],
  };

  report.runId = sha256Hex(stableStringify(inputHashes));
  return report;
}

const VERDICT_FOUR = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);

/** CRUD 基底命中：该字段 accessor 在 _gen/test 生成面的调用计数（任何范围，非业务面）。 */
function crudBaselineHits(codegraph, ef, callIndex, symFileById) {
  const bases = [ef.fqcn, genBaseFqcn(ef.fqcn)];
  const names = new Set(accessorMethodNames(ef.field));
  const ids = new Set();
  for (const s of codegraph.symbols) {
    if (s.kind !== 'METHOD' || !names.has(s.name)) continue;
    const base = s.qualifiedName.slice(0, s.qualifiedName.lastIndexOf('.'));
    if (bases.includes(base)) ids.add(s.id);
  }
  if (!ids.size) return 0;
  const symById = symFileById ?? new Map(codegraph.symbols.map((s) => [s.id, s]));
  const idx = callIndex ?? buildCallIndex(codegraph);
  let n = 0;
  for (const id of ids) {
    for (const c of idx.get(id) ?? []) {
      const f = symById.get(c.callerId)?.filePath;
      if (f && !isBusinessJavaPath(f)) n += 1;
    }
  }
  return n;
}

// -------- CLI --------

function runCli(argv) {
  const opts = { erpCommit: DEFAULT_ERP_COMMIT };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--erp-root') opts.erpRoot = argv[++i];
    else if (a === '--schema-root') opts.schemaRoot = argv[++i];
    else if (a === '--erp-commit') opts.erpCommit = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else fail(`unknown argument: ${a}`, { exitCode: 2 });
  }
  if (!opts.erpRoot) fail('--erp-root required', { exitCode: 2 });
  if (!opts.schemaRoot) fail('--schema-root required', { exitCode: 2 });
  if (!fs.existsSync(opts.schemaRoot)) fail(`schema root not found: ${opts.schemaRoot}`, { exitCode: 2 });
  if (opts.out) assertOutputPathAllowed(opts.out);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const factModel = loadFactModel(here);
  const codegraph = loadCodegraph(path.join(here, '..', 'analyzed/erp-codegraph'));
  const runtimePages = loadRuntimePages(path.join(here, '..', 'analyzed/erp-runtime/pages'));

  let report;
  try {
    const erp = new GitErpSource({ erpRoot: opts.erpRoot, commit: opts.erpCommit });
    report = buildE3Consumption({
      erp, erpCommit: opts.erpCommit, erpHeadObserved: erp.headShort(),
      factModel, codegraph, runtimePages, schemaRootLabel: opts.schemaRoot,
    });
  } catch (err) {
    process.stderr.write(`${PROGRAM}: ${err.stack ?? err.message}\n`);
    process.exit(err.exitCode ?? 1);
  }

  const text = stableStringify(report) + '\n';
  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
  }
  const anchors = {};
  for (const s of report.sweeps) anchors[s.sweepInput.subject] = { typing: report.fieldSignals.find((f) => f.subject === s.sweepInput.subject)?.typing ?? null, gateCredited: s.credited };
  process.stdout.write(stableStringify({
    ok: true,
    runId: report.runId,
    out: opts.out ?? null,
    typingCounts: report.localDenominator.typingCounts,
    channels: report.channelReports.map((c) => ({ channel: c.channel, hitCount: c.hitCount, state: c.state, approx: c.approx })),
    javaAuthorityParams: { sites: report.javaAuthorityParams.sites, verdict: report.javaAuthorityParams.verdict },
    anchors,
    headDivergence: report.headDivergence.disposition,
    unprovableLedger: report.unprovableLedger.map((u) => u.reason),
  }) + '\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    runCli(process.argv);
  } catch (err) {
    process.stderr.write(`${PROGRAM}: ${err.message}\n`);
    process.exit(err.exitCode ?? 1);
  }
}
