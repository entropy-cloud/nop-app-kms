#!/usr/bin/env node
// check-biz-structure.mjs — BizModel/I*Biz/Processor 结构纪律检查，输出 check-report-v1。
//
// 权威来源：kms:docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md §「工具 2」
// （20 簇规则清单；规则 id 与该节表格一一对应）。
//
// 数据面：--repo 指向的应用仓库只读扫描：
//   - src/main/java 下 Java 文件（排除 target/_gen/test/docs/node_modules/.git）；
//   - src/main/resources 下 beans.xml（app-service.beans.xml / _service.beans.xml 注册面）；
//   - 实体清单：--orm 指向 analyzed/erp-orm（各域 *.json 的 entities[].name 简名集合）。
//
// 诚实口径边界（轻量正则/行扫描，不解析 Java AST）：
//   - 判定粒度与 check-biz-param-contract 同级：注解行 + 方法签名行 + 有限方法体扫描；
//     不追踪跨文件调用图，不解析泛型内嵌套。
//   - 跨域判定：文件域 = 路径 module-<domain>/ 段；注入类型的域 = 该类型同名 .java 文件
//     在扫描集中的域；类型文件不在扫描集内 → 该条记 NOT-APPLICABLE（unknown-type-domain）。
//   - 实体清单：--orm 存在则用 analyzed/erp-orm 简名集合；不存在则退化为
//     `dao/entity/*.java` 类名启发式（口径在本头注释声明，approx 仍标 exact 因假设已列明）。
//   - I*Biz 同步检查：配对接口按 `I<Name>Biz`（BizModel 去掉 BizModel 后缀）命名约定查找；
//     接口文件不在扫描集 → NOT-APPLICABLE。
//   - FLOW-SIDE-EFFECT-AFTERCOMMIT / dto-placement 为 over 近似：afterCommit 无法判定调用方
//     事务传播，dto 无法区分内外部 DTO，命中一律列 FAIL 供人工复核（头注释即声明）。
//
// WI2 判罚口径修正（依 erp docs/architecture/checker-exemption-registry.md §4-§9，诚实边界）：
//   - STRUCT-04（登记 §4，登记默认方案 B，整簇在用户对方案 A/B 拍板前不进棘轮）：按调用方
//     组件类型分层——BizModel 文件（@BizModel/类名 BizModel 后缀）内的 saveEntity/updateEntity
//     单参写保留 FAIL（方案 B 须修面，清单见重跑报告）；非 BizModel 组件（Processor/Listener/
//     Generator/Aggregator/service-helper 等类名后缀识别面）内的 DAO 通道单参写豁免（组件无
//     IServiceContext 参数位，事务由编排层/@BizMutation 入口承接）。dao() 直取旁路分支不在
//     豁免面（禁实体 Facade 旁路语义独立于单参写残差）。
//   - STRUCT-05（登记 §5）：daoFor(<实体>.class) 且实体在清单（自有实体持久化近似——跨域
//     daoFor 无法从单行判定归属，以「实体清单命中」为豁免判据，属已登记近似）、或文件带
//     「族 A/U20 豁免登记」注释、或 Dashboard/Report BizModel 路径 → PASS；第四形态（若有）
//     重跑后维持 FAIL。
//   - STRUCT-08（登记 §6）：先判配对接口是否存在——配对 I<BizModel>Biz 不在扫描集（服务型
//     Dashboard/Report/Meta BizModel）→ 不判罚（over 伪报消解）；存在而 public 面未同步 →
//     保留 FAIL（须修面）。
//   - STRUCT-11（登记 §7）：实体清单硬判据保留 + 登记表驱动显式豁免名单（tools/data/
//     bizmodel-real-entity-exemptions.json，@BizModel 简名集合）——名单内 PASS，名单外实体
//     不存在维持 FAIL。
//   - STRUCT-14（登记 §8）：覆盖 defaultPrepare* 未调 super，但方法体邻域（含注释）有
//     「跳过 super」显式标记（P1-CK-hr-001 形态）→ PASS。
//   - STRUCT-19（登记 §9）：`**/spi/**/model/**` 路径白名单（外部 SPI 契约形状 DTO）→ PASS。
//
// 用法:
//   node tools/check-biz-structure.mjs --repo <app-repo> [--orm analyzed/erp-orm]
//        [--json] [--report <file>] [--facts]
// 退出码: 0=无 FAIL；1=存在 FAIL 或判定对象为 0（零输出即失败）；2=用法/IO 错误。
// WI18 棘轮（模式 b）：[--emit-baseline <file>] 写快照（exit 0）；[--baseline <file>] 计数版子集对账（绿 0 / 红 1）；
//   两旗标缺省时行为不变（FAIL 即 exit 1）。语义权威 tools/lib/ratchet-baseline.mjs。

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReport, exitCode as reportExitCode, makeCheck, renderReport } from './fsm-lib/report.mjs';
import { applyBaselineMode } from './lib/ratchet-baseline.mjs';

const PROGRAM = 'check-biz-structure.mjs';

// CRUD 标准动作名（no-action-clash 用；CrudBizModel 平台标准面）
const CRUD_ACTION_NAMES = new Set([
  'save', 'update', 'delete', 'batchDelete', 'getEntity', 'findEntity', 'getGraphql',
  'findGraphql', 'findPage', 'findFirst', 'findAll', 'count', 'exists', 'saveGraphql', 'updateGraphql',
]);
// 末参上下文类型豁免（ibiz-context-last / biz-param-name）
const CONTEXT_TYPES = /^(IServiceContext|IContext)$/;
// 标准 getter/setter（ibiz-sync-public 排除）
const ACCESSOR_RE = /^(get|set|is)[A-Z]/;
// 「族 A/U20 豁免登记」注释标记（CTRL-SVC/STRUCT-05 白名单输入，erp 登记 §2/§5）
const FAMILY_MARKER_RE = /族\s*A\/U20\s*豁免登记/;
// STRUCT-19 spi 契约 DTO 路径白名单（登记 §9）
const SPI_MODEL_PATH_RE = /\/spi\/(?:[\w-]+\/)*model\//;
// STRUCT-14 「跳过 super」显式注释标记（登记 §8）
const SKIP_SUPER_RE = /跳过\s*super|skip\s+super\s*\(/i;

// STRUCT-11 服务型 BizObject 显式豁免名单（登记 §7，登记表驱动）
export function loadBizModelExemptions(exemptionsPath) {
  const names = new Set();
  const p = exemptionsPath ?? fileURLToPath(new URL('./data/bizmodel-real-entity-exemptions.json', import.meta.url));
  if (!existsSync(p)) return { names, path: p, missing: true };
  try {
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    for (const n of doc.exemptBizModelNames ?? []) names.add(String(n));
  } catch {
    // 名单文件损坏时按空名单处理（豁免失效 → FAIL 面，不静默放大豁免）
  }
  return { names, path: p, missing: false };
}

// 参数串按顶层逗号切分（跟踪 <> 深度，兼容泛型内逗号，如 Map<String, Object>）
export function splitParamsTop(inner) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of inner) {
    if (ch === '<') depth++;
    else if (ch === '>') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.filter(Boolean);
}

// 参数 token → 类型名：剥 @Name("...") 等注解后取倒数第二个 token（末 token 为参数名）
export function paramType(p) {
  const stripped = p.replace(/@[\w.]+\s*(\([^)]*\))?/g, ' ').trim();
  const tokens = stripped.split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return tokens[0] ?? '';
  return tokens.slice(0, -1).join('');
}

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

export function parseArgs(argv) {
  const opts = { repo: null, orm: 'analyzed/erp-orm', json: false, report: null, facts: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') opts.repo = argv[++i];
    else if (a === '--orm') opts.orm = argv[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--report') opts.report = argv[++i];
    else if (a === '--facts') opts.facts = true;
    else if (a === '--emit-baseline') opts.emitBaseline = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else if (a === '--baseline') opts.baseline = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.repo) fail('缺少 --repo <app-repo>', 2);
  return opts;
}

const SKIP_DIRS = new Set(['target', 'node_modules', '.git', 'docs', '_gen', 'test', 'tests']);

// 只读递归收集 .java 与 .beans.xml（跳过 SKIP_DIRS）
export function collectFiles(root) {
  const java = [];
  const beans = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(path.join(dir, e.name));
      } else if (e.name.endsWith('.java')) java.push(path.join(dir, e.name));
      else if (e.name.endsWith('.beans.xml')) beans.push(path.join(dir, e.name));
    }
  };
  walk(root);
  java.sort();
  beans.sort();
  return { java, beans };
}

// module-<domain>/ 路径段 → 域名；无匹配 → null
export function domainOf(relPath) {
  const m = /(?:^|\/)module-([a-z0-9-]+)\//.exec(relPath);
  return m ? m[1] : null;
}

const rel = (root, f) => path.relative(root, f).split(path.sep).join('/');

// 实体简名集合：analyzed/erp-orm 域 json；缺失时退化为 dao/entity 类名启发式（null 表示退化口径）
export function loadEntityNames(ormDir, repoRoot) {
  const names = new Set();
  if (ormDir && existsSync(ormDir)) {
    for (const f of readdirSync(ormDir).filter((f) => f.endsWith('.json')).sort()) {
      if (/^(manifest|completeness-report|dict-inventory|indexes|gap-registry)/.test(f)) continue;
      let doc;
      try {
        doc = JSON.parse(readFileSync(path.join(ormDir, f), 'utf8'));
      } catch {
        continue;
      }
      if (!doc || !Array.isArray(doc.entities)) continue;
      for (const e of doc.entities) {
        const simple = String(e.name || '').split('.').pop();
        if (simple) names.add(simple);
      }
    }
    return { names, heuristic: false };
  }
  // 退化口径：仓库内 dao/entity 目录的类名
  if (repoRoot && existsSync(repoRoot)) {
    const { java } = collectFiles(repoRoot);
    for (const f of java) {
      const r = rel(repoRoot, f);
      if (/\/dao\/entity\/[^/]+\.java$/.test(r)) names.add(path.basename(f, '.java'));
    }
  }
  return { names, heuristic: true };
}

// 行扫描单文件：注解列表 + 方法声明 + 有限方法体收集
function scanJava(text) {
  const lines = text.split('\n');
  const methods = [];
  let pendingAnns = [];
  let cur = null; // { name, params, line, bodyLines[], annotations[], depth }
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const startIdx = i;
    let line = raw.trim();
    if (line.startsWith('@')) {
      pendingAnns.push({ line, n: i + 1 });
      continue;
    }
    if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue;
    // 多行签名拼接：带修饰符开头且括号未闭合时，续行拼接至平衡（不解析跨行注解——注解行已在前面收集）
    if (/^(?:public|protected|private)\b/.test(line)) {
      let bal = 0;
      for (const ch of line) {
        if (ch === '(') bal++;
        else if (ch === ')') bal--;
      }
      let end = i;
      while (bal > 0 && end + 1 < lines.length) {
        end++;
        const cont = lines[end].trim();
        line += ' ' + cont;
        for (const ch of cont) {
          if (ch === '(') bal++;
          else if (ch === ')') bal--;
        }
      }
      if (end > i) i = end;
    }
    if (cur) {
      // 已在方法体内：一律按方法体行处理（嵌套声明/匿名类只计括号深度，不另起方法）
      cur.bodyLines.push({ line, n: i + 1 });
      for (const ch of line) {
        if (ch === '{') cur.depth++;
        else if (ch === '}') cur.depth--;
      }
      if (cur.depth <= 0) {
        methods.push(cur);
        cur = null;
      }
      pendingAnns = [];
      continue;
    }
    const sig = /^(?:(?:public|protected|private)\s+)(?:static\s+|final\s+|synchronized\s+|default\s+|abstract\s+)*(?:<[^>]*>\s*)?(?:[\w.$<>[\], ?]+\s+)?(\w+)\s*\(([^;{]*)\)\s*([;{]?)/.exec(line);
    const absSig = /^[\w.$<>[\], ]+\s+(\w+)\s*\(([^;=]*)\)\s*;\s*$/.exec(line);
    // @Name(...)/注解名误捕获防护：匹配到的名字前若紧跟 '@'，则不是方法声明
    const nameHit = (sig ?? absSig)?.[1];
    const annCaptured = nameHit ? /@[\w.]*$/.test(line.slice(0, line.lastIndexOf(nameHit + '(')).trimEnd()) : false;
    const decl = sig || absSig;
    if (decl && !annCaptured) {
      cur = {
        name: sig ? sig[1] : absSig[1],
        params: (sig ? sig[2] : absSig[2]).trim(),
        line: startIdx + 1,
        annotations: pendingAnns,
        isAbstract: sig ? sig[3] === ';' : true,
        bodyLines: [],
        depth: sig && sig[3] === '{' ? 1 : 0,
        raw,
      };
      pendingAnns = [];
      // 同行方法体残段（`{ body... }` 单行写法）：入 bodyLines 并计括号深度
      const rest = (sig ? line.slice(sig[0].length) : '').trim();
      if (rest && !cur.isAbstract) {
        cur.bodyLines.push({ line: rest, n: i + 1 });
        for (const ch of rest) {
          if (ch === '{') cur.depth++;
          else if (ch === '}') cur.depth--;
        }
        if (cur.depth <= 0) {
          methods.push(cur);
          cur = null;
        }
      }
      if (cur && !cur.isAbstract && cur.depth === 0) {
        methods.push(cur);
        cur = null;
      }
      continue;
    }
    pendingAnns = [];
  }
  if (cur) methods.push(cur);
  return { lines, methods };
}

export function loadRepo(repoRoot, ormDir) {
  const { java, beans } = collectFiles(repoRoot);
  const entityInfo = loadEntityNames(ormDir && existsSync(ormDir) ? ormDir : null, repoRoot);
  const files = [];
  for (const f of java) {
    const r = rel(repoRoot, f);
    const simple = path.basename(f, '.java');
    const text = readFileSync(f, 'utf8');
    const scanned = scanJava(text);
    files.push({
      file: r,
      abs: f,
      simple,
      domain: domainOf(r),
      text,
    scanned,
      isBizModel: /@BizModel\b/.test(text) || /BizModel$/.test(simple),
      isIBiz: /^I\w+Biz$/.test(simple),
      isProcessor: /Processor$/.test(simple),
      isDto: /(?:Dto|DTO|Vo|VO)$/.test(simple) || /(?:Result|Response)$/.test(simple),
      inApiModule: /-api\//.test(r),
    });
  }
  const bySimple = new Map(files.map((f) => [f.simple, f]));
  const beanRegs = [];
  for (const b of beans) {
    const r = rel(repoRoot, b);
    const text = readFileSync(b, 'utf8');
    const beanRe = /<bean\b[^>]*class="([^"]+)"/g;
    let m;
    while ((m = beanRe.exec(text))) {
      const cls = m[1];
      const line = text.slice(0, m.index).split('\n').length;
      beanRegs.push({ file: r, cls, simple: cls.split('.').pop(), line });
    }
  }
  return { repoRoot, files, beans: beanRegs, entities: entityInfo.names, entityHeuristic: entityInfo.heuristic };
}

const ASSUMPTIONS = [
  '数据面为 --repo 仓库 src/main/java + beans.xml 只读行扫描（排除 target/_gen/test），不解析 Java AST',
  '跨域判定以路径 module-<domain>/ 与同名 .java 文件定位推导；类型文件不在扫描集内记 NOT-APPLICABLE',
  '规则正文以 kms:docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md「工具 2」节为权威',
];

// 收纳一个簇的命中 → model（每命中一 FAIL check；无判定对象 → NOT-APPLICABLE；否则 PASS 汇总）
function cluster(models, id, label, targets, hits, extraReason) {
  const checks = [];
  if (targets === 0) {
    checks.push(makeCheck(`${id} summary`, 'NOT-APPLICABLE', {
      reason: `zero-targets: 无判定对象${extraReason ? '（' + extraReason + '）' : ''}`,
    }));
  } else if (hits.length === 0) {
    checks.push(makeCheck(`${id} summary`, 'PASS', {
      approx: 'exact',
      assumptions: ASSUMPTIONS,
      message: `${targets} 个判定对象无命中`,
    }));
  } else {
    const sorted = [...hits].sort((a, b) => (a.file + ':' + String(a.line).padStart(5, '0')).localeCompare(b.file + ':' + String(b.line).padStart(5, '0')));
    for (const h of sorted) {
      checks.push(makeCheck(`${id} ${h.file}:${h.line}`, 'FAIL', {
        approx: h.approx ?? 'exact',
        assumptions: ASSUMPTIONS,
        reason: h.reason,
      }));
    }
    checks.push(makeCheck(`${id} summary`, 'PASS', {
      approx: 'exact',
      assumptions: ASSUMPTIONS,
      message: `命中 ${hits.length} / 判定对象 ${targets}（明细见上方 FAIL）`,
    }));
  }
  models.push({ model: `${id} ${label}`, checks });
}

// 方法是否带指定注解（前缀匹配 @Xxx）
const hasAnn = (m, ann) => m.annotations.some((a) => a.line.startsWith('@' + ann));
const bizAnn = (m) => ['BizMutation', 'BizQuery', 'BizAction'].filter((a) => hasAnn(m, a));

// 主判定：20 簇（台账「工具 2」节顺序）
export function runStructureChecks(data) {
  const models = [];
  const bizModels = data.files.filter((f) => f.isBizModel && !f.isIBiz);
  const ibiz = data.files.filter((f) => f.isIBiz);
  const processors = data.files.filter((f) => f.isProcessor);
  const structFiles = data.files.filter((f) => f.isBizModel || f.isIBiz || f.isProcessor);
  const typeDomain = new Map();
  for (const f of data.files) if (f.domain) typeDomain.set(f.simple, f.domain);

  // 1. inject-not-private：@Inject 后随字段为 private
  {
    const hits = [];
    for (const f of structFiles.length ? data.files : data.files) {
      const lines = f.text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!/@Inject\b/.test(lines[i])) continue;
        for (let j = i + 1; j <= Math.min(i + 3, lines.length - 1); j++) {
          const t = lines[j].trim();
          if (!t) continue;
          if (/^private\b/.test(t)) {
            hits.push({ file: f.file, line: j + 1, reason: '@Inject 字段为 private（IoC 容器无法注入非 public 字段）' });
          }
          break;
        }
      }
    }
    cluster(models, 'STRUCT-01', 'inject-not-private', data.files.length, hits);
  }

  // 2. bizmutation-no-txn：@BizMutation 方法叠加 @Transactional
  {
    const hits = [];
    for (const f of data.files) {
      for (const m of f.scanned.methods) {
        if (hasAnn(m, 'BizMutation') && hasAnn(m, 'Transactional')) {
          // 白名单豁免：前导注释显式 `nop-check: allow @Transactional`（如 REQUIRES_NEW 独立事务边界）
          const pre = f.scanned.lines.slice(Math.max(0, m.line - 5), m.line - 1).join('\n');
          if (/nop-check:\s*allow/.test(pre)) continue;
          hits.push({ file: f.file, line: m.line, reason: `@BizMutation ${m.name} 叠加 @Transactional（@BizMutation 已自动包装事务，禁冗余）` });
        }
      }
    }
    cluster(models, 'STRUCT-02', 'bizmutation-no-txn', bizModels.length, hits);
  }

  // 3. new-entity-forbidden：BizModel/Processor 内 new <Entity>()
  {
    const hits = [];
    for (const f of [...bizModels, ...processors]) {
      const re = /\bnew\s+([A-Z]\w+)\s*\(/g;
      let m;
      const scan = (line, n) => {
        re.lastIndex = 0;
        while ((m = re.exec(line))) {
          if (data.entities.has(m[1])) {
            hits.push({ file: f.file, line: n, reason: `new ${m[1]}() 直构实体——应使用 newEntity()/xxxBiz.newEntity()` });
          }
        }
      };
      f.text.split('\n').forEach((l, idx) => scan(l, idx + 1));
    }
    cluster(models, 'STRUCT-03', 'new-entity-forbidden', bizModels.length + processors.length, hits,
      data.entityHeuristic ? '实体清单为 dao/entity 类名启发式口径' : null);
  }

  // 4. save-entity-action：saveEntity/updateEntity 须带 action+context；禁 dao() 旁路
  //    （WI2 方案 B 分层：仅 BizModel 面判罚，非 BizModel 组件豁免；登记 §4）
  {
    const hits = [];
    for (const f of data.files) {
      const inBizModel = f.isBizModel && !f.isIBiz;
      f.text.split('\n').forEach((l, idx) => {
        const call = /\.(saveEntity|updateEntity)\s*\(/.exec(l);
        if (call) {
          if (!(f.isBizModel && !f.isIBiz)) return; // 方案 B：非 BizModel 组件（Processor/Listener/Generator/Aggregator/service-helper）单参写豁免（含 dao() 通道）
          const rest = l.slice(call.index + call[0].length);
          const close = rest.indexOf(')');
          const args = (close >= 0 ? rest.slice(0, close) : rest).trim();
          const nArgs = args ? args.split(',').length : 0;
          if (/dao\(\)\./.test(l)) {
            hits.push({ file: f.file, line: idx + 1, reason: `${call[1]} 经 dao() 旁路调用（须走实体 Facade）` });
          } else if (nArgs < 2) {
            const viaDao = /(?:[Dd]ao\s*\(\s*\)|daoFor\s*\([^)]*\))\s*$/.test(l.slice(0, call.index));
            hits.push({
              file: f.file, line: idx + 1, approx: viaDao ? 'over' : 'exact',
              reason: viaDao
                ? `${call[1]} 经 DAO 通道单参调用（绕过 action+context 事务面；IDao.saveEntity 为平台标准 API 时属豁免候选，需人工复核）`
                : `${call[1]} 缺 action+context 参数（仅 ${nArgs} 参）`,
            });
          }
        }
      });
    }
    cluster(models, 'STRUCT-04', 'save-entity-action', data.files.length, hits);
  }

  // 5. dao-bypass：BizModel/Processor 直取 daoProvider().daoFor
  //    （WI2 豁免：daoFor(实体.class) 自有实体持久化 / 族 A/U20 注释 / Dashboard·Report 路径；登记 §5）
  {
    const hits = [];
    for (const f of [...bizModels, ...processors]) {
      f.text.split('\n').forEach((l, idx) => {
        if (/daoProvider\s*\(\s*\)\s*\.\s*daoFor\s*\(/.test(l)) {
          const entArg = /daoFor\s*\(\s*(\w+)\.class/.exec(l);
          if (entArg && data.entities.has(entArg[1])) return; // 自有实体持久化（事务由 @BizMutation 承接）
          if (FAMILY_MARKER_RE.test(f.text)) return; // 显式豁免登记注释
          if (/dashboard|report/i.test(f.file) && f.isBizModel) return; // Dashboard/Report 服务型 BizModel 路径白名单
          hits.push({ file: f.file, line: idx + 1, reason: 'daoProvider().daoFor 直取 DAO——应注入 I*Biz 接口（白名单豁免须记录原因注释）' });
        }
      });
    }
    cluster(models, 'STRUCT-05', 'dao-bypass', bizModels.length + processors.length, hits);
  }

  // 6. cross-inject-ibiz：跨域注入 BizModel/Processor 实现类
  {
    const hits = [];
    for (const f of data.files) {
      const lines = f.text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!/@Inject\b/.test(lines[i])) continue;
        for (let j = i + 1; j <= Math.min(i + 4, lines.length - 1); j++) {
          const decl = /(?:^|\s)(?:private|protected|public)?\s*(?:final\s+)?(?:@?\w+\s+)?([A-Z]\w*(?:BizModel|Processor))\s+\w+\s*;/.exec(lines[j].trim());
          if (!decl) continue;
          const type = decl[1];
          const td = typeDomain.get(type);
          if (type.endsWith('BizModel')) {
            hits.push({ file: f.file, line: j + 1, reason: `@Inject 具体实现类 ${type}——跨实体访问须注入 I*Biz 接口` });
          } else if (td && f.domain && td !== f.domain) {
            hits.push({ file: f.file, line: j + 1, reason: `跨域注入 Processor 实现类 ${type}（${td} → ${f.domain}）——须注入接口` });
          }
          break;
        }
      }
    }
    cluster(models, 'STRUCT-06', 'cross-inject-ibiz', data.files.length, hits);
  }

  // 7. ibiz-annotation：I*Biz 接口方法须 @BizQuery/@BizMutation/@BizAction
  {
    const hits = [];
    for (const f of ibiz) {
      for (const m of f.scanned.methods) {
        if (!m.isAbstract || ACCESSOR_RE.test(m.name)) continue;
        if (bizAnn(m).length === 0) {
          hits.push({ file: f.file, line: m.line, reason: `I*Biz 方法 ${m.name} 缺 @BizQuery/@BizMutation/@BizAction 注解` });
        }
      }
    }
    cluster(models, 'STRUCT-07', 'ibiz-annotation', ibiz.length, hits);
  }

  // 8. ibiz-sync-public：BizModel public 方法须同步 I*Biz 声明
  //    （WI2 配对接口先判：接口不存在（服务型 BizModel）→ 不判罚；存在而缺失 → FAIL；登记 §6）
  {
    const hits = [];
    let targets = 0;
    for (const f of bizModels) {
      const ifaceName = 'I' + f.simple.replace(/BizModel$/, '') + 'Biz';
      const iface = ibiz.find((i) => i.simple === ifaceName);
      const ifaceMethods = iface ? new Set(iface.scanned.methods.map((m) => m.name)) : null;
      for (const m of f.scanned.methods) {
        if (!/^public\s/.test(m.raw.trim()) || ACCESSOR_RE.test(m.name) || m.isAbstract) continue;
        if (/^\w+\s*\(/.test(m.raw.trim().replace(/^public\s+/, ''))) continue; // 构造器形
        if (m.annotations.some((a) => /@Override\b/.test(a.line))) continue;
        targets++;
        if (!ifaceMethods) {
          continue; // 配对接口不存在 → 规则意图不适用（over 伪报消解，登记 §6）
        } else if (!ifaceMethods.has(m.name)) {
          hits.push({ file: f.file, line: m.line, reason: `public 方法 ${m.name} 未在 ${ifaceName} 中声明（BizModel public 面须同步 I*Biz）` });
        }
      }
    }
    cluster(models, 'STRUCT-08', 'ibiz-sync-public', bizModels.length, hits);
  }

  // 9. biz-param-name：业务参数须 @Name 或整体 @RequestBean/@DataBean（末参上下文豁免）
  {
    const hits = [];
    for (const f of data.files) {
      for (const m of f.scanned.methods) {
        if (bizAnn(m).length === 0 || !m.params) continue;
        const annText = m.annotations.map((a) => a.line).join(' ');
        if (/@RequestBean\b/.test(annText) || /@DataBean\b/.test(annText)) continue;
        const params = splitParamsTop(m.params);
        params.forEach((p, idx) => {
          const type = paramType(p);
          if (/@RequestBean|@DataBean/.test(p)) return;
          if (CONTEXT_TYPES.test(type)) return;
          const named = m.annotations.some((a) => /@Name\s*\(/.test(a.line))
            || /@Name\s*\(/.test(m.raw)
            || (idx > 0 && /@Name\s*\(/.test(params[idx - 1]));
          if (!named) {
            hits.push({ file: f.file, line: m.line, reason: `业务方法 ${m.name} 参数缺 @Name（类型 ${type}）——应标 @Name 或整体改 @RequestBean/@DataBean` });
          }
        });
      }
    }
    cluster(models, 'STRUCT-09', 'biz-param-name', bizModels.length, hits);
  }

  // 10. custom-bean-registry：自定义 BizModel 注册面须在 app-service.beans.xml，禁 _service.beans.xml
  {
    const hits = [];
    const bizNames = new Set(bizModels.map((f) => f.simple));
    for (const b of data.beans) {
      if (!bizNames.has(b.simple)) continue;
      if (/\/_service\.beans\.xml$/.test(b.file)) {
        hits.push({ file: b.file, line: b.line, reason: `自定义 BizModel ${b.simple} 注册进生成面 _service.beans.xml——须移至 app-service.beans.xml` });
      }
    }
    cluster(models, 'STRUCT-10', 'custom-bean-registry', bizModels.length, hits);
  }

  // 11. bizmodel-real-entity：@BizModel 须对应真实实体
  //     （WI2 新增登记表驱动显式豁免名单；登记 §7）
  {
    const hits = [];
    const exemptions = loadBizModelExemptions(data.exemptionsPath);
    let targets = 0;
    for (const f of bizModels) {
      const m = /@BizModel\s*\(\s*"([^"]+)"/.exec(f.text);
      if (!m) continue;
      targets++;
      const name = m[1].split('.').pop();
      if (exemptions.names.has(name)) continue; // 服务型/功能型 BizObject 显式登记
      if (!data.entities.has(name)) {
        hits.push({ file: f.file, line: f.text.slice(0, m.index).split('\n').length, approx: data.entityHeuristic ? 'over' : 'exact', reason: `@BizModel("${m[1]}") 不在实体清单中（非实体看板 BizModel 如属有意设计需人工确认豁免）` });
      }
    }
    cluster(models, 'STRUCT-11', 'bizmodel-real-entity', bizModels.length, hits);
  }

  // 12. no-action-clash：自定义动作名与 CRUD 标准动作重名
  {
    const hits = [];
    let targets = 0;
    for (const f of data.files) {
      if (f.isIBiz) continue; // 接口声明不是「自定义动作」实现面
      for (const m of f.scanned.methods) {
        if (bizAnn(m).length === 0 || !CRUD_ACTION_NAMES.has(m.name)) continue;
        targets++;
        if (!m.annotations.some((a) => /@Override\b/.test(a.line))) {
          hits.push({ file: f.file, line: m.line, reason: `自定义动作 ${m.name} 与 CRUD 标准动作重名且非 @Override——须改名` });
        }
      }
    }
    cluster(models, 'STRUCT-12', 'no-action-clash', bizModels.length, hits);
  }

  // 13. ibiz-context-last：业务方法末参须 IServiceContext
  {
    const hits = [];
    let targets = 0;
    for (const f of data.files) {
      for (const m of f.scanned.methods) {
        if (bizAnn(m).length === 0 || !m.params) continue;
        targets++;
        const params = splitParamsTop(m.params);
        const last = paramType(params[params.length - 1] ?? '');
        if (!CONTEXT_TYPES.test(last)) {
          hits.push({ file: f.file, line: m.line, approx: 'over', reason: `业务方法 ${m.name} 末参非 IServiceContext（${last || '无参'}）——契约要求末参上下文，特殊情况需人工复核` });
        }
      }
    }
    cluster(models, 'STRUCT-13', 'ibiz-context-last', bizModels.length, hits);
  }

  // 14. hook-super-call：覆盖 defaultPrepare* 须调 super
  //     （WI2：「跳过 super」显式注释标记 → PASS；登记 §8）
  {
    const hits = [];
    for (const f of data.files) {
      for (const m of f.scanned.methods) {
        if (!/^defaultPrepare/.test(m.name) || m.isAbstract) continue;
        const body = m.bodyLines.map((b) => b.line).join('\n');
        if (!/super\.defaultPrepare/.test(body)) {
          const nb = f.text.split('\n').slice(Math.max(0, m.line - 9), m.line + m.bodyLines.length + 4).join('\n');
          if (SKIP_SUPER_RE.test(nb)) continue; // 有意跳过且注释在案（P1-CK-hr-001 形态）
          hits.push({ file: f.file, line: m.line, reason: `覆盖 ${m.name} 未调用 super.defaultPrepare*（会丢基类钩子链）` });
        }
      }
    }
    cluster(models, 'STRUCT-14', 'hook-super-call', data.files.length, hits);
  }

  // 15. scheduled-session：@Scheduled DAO 访问须 @SingleSession
  {
    const hits = [];
    let targets = 0;
    for (const f of data.files) {
      for (const m of f.scanned.methods) {
        if (!hasAnn(m, 'Scheduled')) continue;
        targets++;
        const clsAnn = f.text.slice(0, f.text.indexOf('class')).slice(-2000);
        const body = m.bodyLines.map((b) => b.line).join('\n');
        const touchesDao = /daoProvider|ormTemplate|newEntity|daoFor|\.findPage\(|\.findAll\(/.test(body);
        const hasSession = hasAnn(m, 'SingleSession') || /@SingleSession/.test(clsAnn);
        if (touchesDao && !hasSession) {
          hits.push({ file: f.file, line: m.line, reason: `@Scheduled ${m.name} 访问 DAO 但缺 @SingleSession（定时线程外无会话上下文）` });
        }
      }
    }
    cluster(models, 'STRUCT-15', 'scheduled-session', targets, hits);
  }

  // 16. scheduled-no-findall：定时任务禁 findAll() 全量
  {
    const hits = [];
    let targets = 0;
    for (const f of data.files) {
      for (const m of f.scanned.methods) {
        if (!hasAnn(m, 'Scheduled')) continue;
        targets++;
        m.bodyLines.forEach((b) => {
          if (/\.findAll\s*\(\s*\)/.test(b.line)) {
            hits.push({ file: f.file, line: b.n, reason: `@Scheduled ${m.name} 使用 findAll() 全量加载——应分页/按条件批处理` });
          }
        });
      }
    }
    cluster(models, 'STRUCT-16', 'scheduled-no-findall', targets, hits);
  }

  // 17. aftercommit-txn：afterCommit 副作用须在事务上下文（over 近似：无法判传播，命中供人工复核）
  {
    const hits = [];
    let targets = 0;
    for (const f of data.files) {
      const uses = f.text.split('\n').map((l, i) => ({ l, i })).filter(({ l }) => /afterCommit\s*\(/.test(l));
      if (!uses.length) continue;
      targets++;
      const inTxCtx = /@BizMutation|@Transactional|TransactionTemplate|executeInTransaction/.test(f.text);
      if (!inTxCtx) {
        for (const u of uses) {
          hits.push({ file: f.file, line: u.i + 1, approx: 'over', reason: 'afterCommit 副作用但文件无事务上下文标志（@BizMutation/@Transactional/TransactionTemplate）——需人工复核' });
        }
      }
    }
    cluster(models, 'STRUCT-17', 'aftercommit-txn', targets, hits);
  }

  // 18. processor-step-protected：Processor 可覆盖 step 应为 protected（public step 禁）
  {
    const hits = [];
    for (const f of processors) {
      for (const m of f.scanned.methods) {
        if (!/^(step|prepare|doStep)/.test(m.name) || m.isAbstract) continue;
        if (/^public\s/.test(m.raw.trim())) {
          hits.push({ file: f.file, line: m.line, reason: `Processor ${m.name} 为 public——可覆盖 step 应为 protected` });
        }
      }
    }
    cluster(models, 'STRUCT-18', 'processor-step-protected', processors.length, hits);
  }

  // 19. dto-no-success-flag：DTO 禁内嵌 success/errorCode 表达失败
  //     （WI2：**/spi/**/model/** 外部契约形状路径白名单；登记 §9）
  {
    const hits = [];
    for (const f of data.files) {
      if (!f.isDto) continue;
      if (SPI_MODEL_PATH_RE.test(f.file)) continue; // spi 契约 DTO（外部协议原样建模）
      f.text.split('\n').forEach((l, idx) => {
        const m = /\b(?:private|protected|public)\s+(?:final\s+)?(Boolean|boolean|String)\s+(success|succeeded|errorCode|errCode|errorMsg|errorMessage|error)\b/.exec(l);
        if (m) {
          hits.push({ file: f.file, line: idx + 1, reason: `DTO 字段 ${m[2]} 内嵌失败表达——异常应走 NopException/ErrorCode 通道` });
        }
      });
    }
    cluster(models, 'STRUCT-19', 'dto-no-success-flag', data.files.filter((f) => f.isDto).length, hits);
  }

  // 20a. dto-placement：内部 DTO 禁放 *-api 模块（over 近似：无法区分内外部）
  {
    const hits = [];
    for (const f of data.files) {
      if (f.isDto && f.inApiModule) {
        hits.push({ file: f.file, line: 1, approx: 'over', reason: `DTO ${f.simple} 位于 *-api 模块——api 模块应为外部 RPC 契约，内部 DTO 须外移（如属外部契约 DTO 需人工确认豁免）` });
      }
    }
    cluster(models, 'STRUCT-20', 'dto-placement', data.files.filter((f) => f.isDto).length, hits);
  }

  // 20b. misc-low：ORM-NO-DB-TRIGGER（sql 扫描）+ ORM-AUDIT-BUILTIN 占位
  {
    const hits = [];
    const sqlFiles = [];
    const walkSql = (dir) => {
      if (!existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) {
          if (SKIP_DIRS.has(e.name)) continue;
          walkSql(path.join(dir, e.name));
        } else if (e.name.endsWith('.sql')) sqlFiles.push(path.join(dir, e.name));
      }
    };
    walkSql(data.repoRoot);
    sqlFiles.sort();
    for (const s of sqlFiles) {
      const text = readFileSync(s, 'utf8');
      text.split('\n').forEach((l, idx) => {
        if (/CREATE\s+TRIGGER/i.test(l)) {
          hits.push({ file: rel(data.repoRoot, s), line: idx + 1, reason: 'SQL 中定义 DB trigger——业务逻辑应在应用层（xbiz/Processor），禁 DB trigger' });
        }
      });
    }
    const checks = hits.length
      ? [...hits.sort((a, b) => (a.file + ':' + String(a.line).padStart(5, '0')).localeCompare(b.file + ':' + String(b.line).padStart(5, '0'))).map((h) => makeCheck(`MISC-LOW ${h.file}:${h.line}`, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: h.reason })),
         makeCheck('MISC-LOW summary', 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS, message: `db-trigger 命中 ${hits.length}；ORM-AUDIT-BUILTIN 未实现，记 NOT-APPLICABLE 明细` }),
         makeCheck('MISC-LOW ORM-AUDIT-BUILTIN', 'NOT-APPLICABLE', { reason: 'unimplemented: 审计自写拦截器检测未实现（台账杂项 low 半边），需人工复核' })]
      : [makeCheck('MISC-LOW db-trigger', 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS, message: `扫描 ${sqlFiles.length} 个 .sql 无 CREATE TRIGGER` }),
         makeCheck('MISC-LOW ORM-AUDIT-BUILTIN', 'NOT-APPLICABLE', { reason: 'unimplemented: 审计自写拦截器检测未实现（台账杂项 low 半边），需人工复核' })];
    models.push({ model: 'MISC-LOW misc-low（db-trigger + audit-builtin）', checks });
  }

  return buildReport({ domain: 'biz-structure', models });
}

function printFacts(data) {
  console.log(`facts: javaFiles=${data.files.length} bizModel=${data.files.filter((f) => f.isBizModel && !f.isIBiz).length} ibiz=${data.files.filter((f) => f.isIBiz).length} processor=${data.files.filter((f) => f.isProcessor).length} dto=${data.files.filter((f) => f.isDto).length} beanRegs=${data.beans.length} entities=${data.entities.size} entityHeuristic=${data.entityHeuristic}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.repo) || !statSync(opts.repo).isDirectory()) fail(`--repo 不存在或非目录: ${opts.repo}`, 2);
  const data = loadRepo(opts.repo, opts.orm && existsSync(opts.orm) ? opts.orm : null);
  if (opts.facts) printFacts(data);
  if (data.files.length === 0) fail('零判定对象（仓库内未扫描到 src/main Java 文件）——零输出即失败', 1);
  const report = runStructureChecks(data);
  const code = reportExitCode(report);
  const byModel = report.models.map((m) => `${m.model} fail=${m.summary.fail}`);
  console.log(`javaFiles=${data.files.length} models=${report.models.length} fail=${report.summary.fail} notApplicable=${report.summary.notApplicable}`);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderReport(report));
    console.log('\n-- 各簇命中数 --\n' + byModel.join('\n'));
  }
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
