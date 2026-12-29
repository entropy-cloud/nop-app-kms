#!/usr/bin/env node
// check-orm-model-rules.mjs — ORM 模型写法纪律判定（9 簇），输出 check-report-v1。
//
// 权威：kms:docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md「工具 3」节（9 簇清单）。
// 与 erp check-model-consistency（跨面一致性）互补：本工具只管单模型写法纪律。
//
// 数据面（口径已定）：--repo 下 `module-*/model/*.orm.xml` 直扫（tools/xml-loose.mjs parseXmlLoose，
// ingest-orm.mjs 同款解析原语）+ `module-*/deploy/sql/**/*.sql` 纯文本直扫（禁 trigger 簇）。
// 不复用 analyzed/erp-orm 摄入面（选择直扫：自包含、零中间产物依赖，解析原语与摄入面一致）。
//
// 9 簇判定口径与诚实边界：
//   ORM-01 money-decimal       金额/数量字段（domain 或字段名命中金额词干）须 DECIMAL（内联或
//                              根 <domain> 声明解析），且 stdDataType 禁 double/float。
//                              BIGINT stdDataType 面归 erp check-bigint-id-types（B 档），不重复。
//                              WI2 词干细化（登记 §10）：`*Rate` 词干仅当列名含
//                              exchange|conversion|tax|vat|duty|discount 时判罚（金额/税率/汇兑
//                              语义面）；KPI 率类词干（onTime/qualityPass/completion/dropOff/
//                              company/employee 等非财务率）移出金额面。exchangeRate 一致性口径：
//                              已带 domain 标注 PASS，缺 domain 标注的同名词干列仍 FAIL（34 面
//                              归 WI6，登记实测证实为真实标注缺口）。
//   ORM-02 unique-key-constraint <unique-key> 须显式 constraint 属性（复用 entropy
//                              check-orm-unique-key-constraint 的「显式约束」要求；其仓库内
//                              工具未可直读，此处按台账语义重写，属近似复用）。
//   ORM-03 logical-delete      useLogicalDelete=true 的实体须 deleteFlagProp+deleteVersionProp
//                              且指向实体内真实存在、stdSqlType=BIGINT 的列（方案 A 配置一致）。
//                              Java 侧「禁手写 deleted 过滤」归工具 2，不在本工具。
//   ORM-04 notgencode-stub     to-one 关系禁 notGenCode；notGenCode 桩实体的 pom 依赖面属
//                              Java/pom 面，本工具不做（声明口径限制）。
//   ORM-05 stub-biz-module-id  桩实体须 biz:moduleId + tableName。跨仓库源域比对不可得
//                              （源域 orm 在本仓库外时），只做本仓库内可判定部分：桩的
//                              tableName 若在本仓库唯一归属某模块且恰为桩所在模块自身 → 可疑
//                              NOT-APPLICABLE（跨域桩不该指向本模块）；源域跨仓库时跳过。
//   ORM-06 dict-option-code    dict option code 须 UPPER_SNAKE_CASE（禁连字符/小写）；
//                              新 dict valueType 优先 string——「优先」属建议，warn 面
//                              （NOT-APPLICABLE 不计 fail）。
//   ORM-07 singleton-four-fields 单据头实体（识别口径：含 businessDate 列）须带
//                              orgId 列、posted 列（BOOLEAN 过账标志）与多币种表达
//                              （currencyId 列或 to-one currency）。WI2 机制预告（登记 §13，
//                              不落地）：实体登记表驱动「单据头名单」判据输入在用户裁定「单据头」
//                              口径后随 WI6 落地；ORM-02/06/07/08 维持 FAIL 不加白名单（登记
//                              §11-§14：ORM-06「360」/ORM-07 ≈15 处口径待用户裁定，ORM-08 须修
//                              1 归 WI5 顺带）。
//   ORM-08 idempotency-key     幂等自然键/索引的表达面增量：<index> 名须 IDX_ 前缀大写下划线、
//                              <unique-key> 名须 UK_ 前缀。幂等自然键完整语义台账标注
//                              「待复核」，本工具只做命名表达检查（诚实边界）。
//   ORM-09 no-db-trigger-sql   module-*/deploy/sql/**/*.sql 禁 CREATE TRIGGER（ORM-NO-DB-TRIGGER）。
//                              仅文本正则，不做 SQL 语义解析；注释中的 CREATE TRIGGER 亦命中
//                              （over-approx，见 approx=over）。
//
// 用法:
//   node tools/check-orm-model-rules.mjs --repo /Volumes/data2/app/nop-app-erp [--json] [--report <file>] [--facts]
// 退出码: 0=无 FAIL；1=存在 FAIL 或零个 orm.xml（零输出即失败）；2=用法/IO/解析错误。
// WI18 棘轮（模式 b）：[--emit-baseline <file>] 写快照（exit 0）；[--baseline <file>] 计数版子集对账（绿 0 / 红 1）；
//   两旗标缺省时行为不变（FAIL 即 exit 1）。语义权威 tools/lib/ratchet-baseline.mjs。

import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseXmlLoose } from './xml-loose.mjs';
import { buildReport, exitCode as reportExitCode, makeCheck, renderReport } from './fsm-lib/report.mjs';
import { applyBaselineMode } from './lib/ratchet-baseline.mjs';

const PROGRAM = 'check-orm-model-rules.mjs';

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
  if (!opts.repo) fail('缺少 --repo <erp-root>', 2);
  return opts;
}

function listModuleOrmFiles(repo) {
  const out = [];
  if (!existsSync(repo)) fail(`仓库不存在: ${repo}`, 2);
  for (const entry of readdirSync(repo, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('module-')) continue;
    const modelDir = path.join(repo, entry.name, 'model');
    if (!existsSync(modelDir)) continue;
    for (const f of readdirSync(modelDir)) {
      if (f.endsWith('.orm.xml')) out.push({ module: entry.name.replace(/^module-/, ''), file: path.join(modelDir, f) });
    }
  }
  out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return out;
}

function listDeploySqlFiles(repo) {
  const out = [];
  for (const entry of readdirSync(repo, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('module-')) continue;
    const sqlDir = path.join(repo, entry.name, 'deploy', 'sql');
    if (!existsSync(sqlDir)) continue;
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.sql')) out.push(p);
      }
    };
    walk(sqlDir);
  }
  out.sort();
  return out;
}

// ---------------- 判定辅助（导出供测试） ----------------

const MONEY_DOMAIN_RE = /(amount|quantity|price|rate|qty)/i;
const MONEY_NAME_RE = /(amount|price|quantity|qty)$/i;
// WI2 词干细化（登记 §10）：rate 词干仅限汇兑/税费/折扣等财务语义列名
const RATE_STEM_RE = /rate$/i;
const RATE_FINANCIAL_RE = /(exchange|conversion|tax|vat|duty|discount)/i;
const isMoneyDomain = (d) => typeof d === 'string' && MONEY_DOMAIN_RE.test(d);
/** c 可为 XNode（attr 面）或普通对象（{ name, domain }）——测试便利双口径。 */
export const isMoneyColumn = (c) => {
  const domain = typeof c.attr === 'function' ? c.attr('domain') : c.domain;
  const name = typeof c.attr === 'function' ? (c.attr('name') ?? '') : String(c.name ?? '');
  return isMoneyDomain(domain)
    || (!domain && MONEY_NAME_RE.test(name))
    || (!domain && RATE_STEM_RE.test(name) && RATE_FINANCIAL_RE.test(name));
};
const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;
const IDX_NAME = /^IDX_[A-Z0-9_]+$/;
const UK_NAME = /^UK_[A-Z0-9_]+$/;
const createTriggerRe = /\bcreate\s+(?:or\s+replace\s+)?trigger\b/i;

/** 解析一个 orm.xml → { module, file, relFile, root, entities, domains }（root 为 XNode）。 */
export function parseOrmModuleFile(module, file, relFile, text) {
  let root;
  try {
    root = parseXmlLoose(text);
  } catch (e) {
    throw new Error(`${relFile}: XML parse error: ${e.message}`);
  }
  if (root.tag !== 'orm') throw new Error(`${relFile}:1 root element <${root.tag}>, expected <orm>`);
  const domains = {};
  const domainsNode = root.elements('domains')[0];
  for (const d of domainsNode ? domainsNode.elements('domain') : []) {
    if (d.attr('name')) domains[d.attr('name')] = { stdSqlType: d.attr('stdSqlType') };
  }
  const entitiesNode = root.elements('entities')[0];
  const entities = (entitiesNode ? entitiesNode.elements('entity') : []).map((en) => {
    const fields = {};
    for (const c of (en.elements('columns')[0]?.elements('column')) ?? []) {
      if (c.attr('name')) fields[c.attr('name')] = c;
    }
    const toOnes = (en.elements('relations')[0]?.elements('to-one')) ?? [];
    const uniqueKeys = (en.elements('unique-keys')[0]?.elements('unique-key')) ?? [];
    const indexes = (en.elements('indexes')[0]?.elements('index')) ?? [];
    return {
      name: en.attr('name') ?? '',
      tableName: en.attr('tableName'),
      attrs: Object.fromEntries(en.attrs),
      node: en,
      fields,
      toOnes,
      uniqueKeys,
      indexes,
    };
  });
  const dictsNode = root.elements('dicts')[0];
  const dicts = (dictsNode ? dictsNode.elements('dict') : []).map((d) => ({
    name: d.attr('name'),
    valueType: d.attr('valueType'),
    options: d.elements('option').map((o) => ({ code: o.attr('code'), node: o })),
  }));
  return { module, file, relFile, root, domains, entities, dicts };
}

/** 直扫数据面装配：orm 模块文件 + deploy/sql 文件清单。 */
export function loadOrmDataPlane(repo) {
  const ormFiles = listModuleOrmFiles(repo);
  const modules = [];
  for (const { module, file } of ormFiles) {
    const relFile = `${path.basename(path.dirname(path.dirname(file)))}/model/${path.basename(file)}`;
    modules.push(parseOrmModuleFile(module, file, relFile, readFileSync(file, 'utf8')));
  }
  const sqlFiles = listDeploySqlFiles(repo).map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  return { repo, modules, sqlFiles };
}

const ASSUMPTIONS = [
  '数据面为 module-*/model/*.orm.xml 直扫（xml-loose 宽松解析）+ module-*/deploy/sql/**/*.sql 文本直扫',
  '单据头实体识别口径：实体含 businessDate 列（erp 单据头公共字段签名）',
  '金额/数量字段识别口径：domain 命中金额词干，或无 domain 时字段名命中词干且不以 Id 结尾（启发式）',
  'WI2 词干细化（登记 §10）：rate 词干列仅当列名含 exchange/conversion/tax/vat/duty/discount 时进入金额面；KPI 率类词干不判罚',
  '幂等自然键完整语义台账标注待复核，本工具仅做 UK_/IDX_ 命名表达检查',
  'BIGINT stdDataType 面归 erp check-bigint-id-types（B 档），本工具不重复实现',
  '跨仓库源域不可得：stub-biz-module-id 只做本仓库内可判定部分（表名本地归属）',
];

/** 解析列的 SQL 类型：内联 stdSqlType，或经根 <domain> 声明解析。 */
function resolveSqlType(col, domains) {
  if (col.attr('stdSqlType')) return col.attr('stdSqlType');
  const d = col.attr('domain') ? domains[col.attr('domain')] : undefined;
  return d?.stdSqlType;
}

const RULE_KEYS = ['ORM-01', 'ORM-02', 'ORM-03', 'ORM-04', 'ORM-05', 'ORM-06', 'ORM-07', 'ORM-08', 'ORM-09'];
const ruleModelNames = {
  'ORM-01': 'money-decimal',
  'ORM-02': 'unique-key-constraint',
  'ORM-03': 'logical-delete-scheme',
  'ORM-04': 'notgencode-stub',
  'ORM-05': 'stub-biz-module-id',
  'ORM-06': 'dict-option-code-style',
  'ORM-07': 'singleton-four-fields',
  'ORM-08': 'idempotency-key-index-naming',
  'ORM-09': 'no-db-trigger-sql',
};

/** 9 簇判定 → { report, hits }。hits: { [ruleId]: number }（FAIL 数）。 */
export function runModelRules(data) {
  const checks = Object.fromEntries(RULE_KEYS.map((k) => [k, []]));
  const warns = Object.fromEntries(RULE_KEYS.map((k) => [k, []]));
  const hits = Object.fromEntries(RULE_KEYS.map((k) => [k, 0]));

  // 本仓库 tableName → 模块归属（stub-biz-module-id 本地可判定部分）
  const tableNameOwners = new Map();
  for (const m of data.modules) {
    for (const en of m.entities) {
      if (en.tableName) {
        if (!tableNameOwners.has(en.tableName)) tableNameOwners.set(en.tableName, new Set());
        tableNameOwners.get(en.tableName).add(m.module);
      }
    }
  }

  const moneyColFail = (id, reason) => {
    hits['ORM-01']++;
    checks['ORM-01'].push(makeCheck(id, 'FAIL', { approx: 'over', polarity: 'safety', reason, assumptions: ASSUMPTIONS }));
  };

  for (const m of data.modules) {
    const stubs = [];
    for (const en of m.entities) {
      const short = en.name.split('.').pop() || en.name;
      const loc = `${m.relFile}:<${en.name}>`;
      const isStub = en.attrs['notGenCode'] === 'true';

      // ORM-01 money-decimal
      for (const c of Object.values(en.fields)) {
        if (!isMoneyColumn(c)) continue;
        const id = `ORM-01 ${loc} <column ${c.attr('name')}>`;
        const sqlType = resolveSqlType(c, m.domains);
        const dt = c.attr('stdDataType');
        if (dt && /^(double|float)$/i.test(dt)) moneyColFail(id, `金额/数量字段 stdDataType=${dt}（Java 侧禁 double/float）`);
        else if (sqlType !== 'DECIMAL') moneyColFail(id, `金额/数量字段 SQL 类型为 ${sqlType ?? '未声明'}（须 DECIMAL：内联或 domain 声明）`);
        else if (!c.attr('domain') && MONEY_DOMAIN_RE.test(String(c.attr('name')))) {
          hits['ORM-01']++;
          checks['ORM-01'].push(makeCheck(id, 'FAIL', { approx: 'over', polarity: 'safety', reason: '金额词干字段缺 domain 标注', assumptions: ASSUMPTIONS }));
        } else {
          checks['ORM-01'].push(makeCheck(id, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS, message: '金额/数量字段 DECIMAL + domain' }));
        }
      }

      // ORM-02 unique-key-constraint
      for (const uk of en.uniqueKeys) {
        const id = `ORM-02 ${loc} <unique-key ${uk.attr('name')}>`;
        if (!uk.attr('constraint')) {
          hits['ORM-02']++;
          checks['ORM-02'].push(makeCheck(id, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: 'unique-key 缺显式 constraint 属性（复用 entropy check-orm-unique-key-constraint 要求）' }));
        } else {
          checks['ORM-02'].push(makeCheck(id, 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS }));
        }
      }

      // ORM-03 logical-delete 方案 A 配置一致
      const uld = en.attrs['useLogicalDelete'] === 'true';
      if (uld) {
        const id = `ORM-03 ${loc}`;
        const flag = en.attrs['deleteFlagProp'];
        const ver = en.attrs['deleteVersionProp'];
        const problems = [];
        if (!flag || !ver) problems.push(`deleteFlagProp=${flag ?? '缺'} deleteVersionProp=${ver ?? '缺'}`);
        else {
          const target = en.fields[flag] ?? en.fields[ver];
          if (!target) problems.push(`删除列 ${flag}/${ver} 未在实体 columns 中声明`);
          else if (resolveSqlType(target, m.domains) !== 'BIGINT') problems.push(`删除列 ${target.attr('name')} SQL 类型 ${resolveSqlType(target, m.domains) ?? '未声明'} ≠ BIGINT`);
        }
        if (problems.length) {
          hits['ORM-03']++;
          checks['ORM-03'].push(makeCheck(id, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: `逻辑删除方案 A 配置不一致：${problems.join('; ')}` }));
        } else {
          checks['ORM-03'].push(makeCheck(id, 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS, message: `deleteFlagProp/deleteVersionProp → ${flag}` }));
        }
      }

      // ORM-04 notgencode-stub：to-one 禁 notGenCode
      for (const r of en.toOnes) {
        if (r.attr('notGenCode') === 'true') {
          hits['ORM-04']++;
          checks['ORM-04'].push(makeCheck(`ORM-04 ${loc} <to-one ${r.attr('name')}>`, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: 'to-one 关系禁 notGenCode（notGenCode 桩仅用于实体级跨域引用）' }));
        }
      }
      if (isStub) stubs.push(en);

      // ORM-07 singleton-four-fields（含 businessDate 列 → 单据头候选）
      if (en.fields['businessDate']) {
        const id = `ORM-07 ${loc}`;
        const missing = [];
        if (!en.fields['orgId']) missing.push('orgId');
        if (!en.fields['posted']) missing.push('posted');
        if (!en.fields['currencyId'] && !en.toOnes.some((r) => r.attr('name') === 'currency')) missing.push('多币种(currencyId/currency)');
        if (missing.length) {
          hits['ORM-07']++;
          checks['ORM-07'].push(makeCheck(id, 'FAIL', { approx: 'over', polarity: 'safety', reason: `单据头实体缺公共字段: ${missing.join(', ')}`, assumptions: ASSUMPTIONS }));
        } else {
          checks['ORM-07'].push(makeCheck(id, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS, message: '单据头四公共字段齐备（orgId/businessDate/posted/多币种）' }));
        }
      }

      // ORM-08 idempotency-key：UK_/IDX_ 命名表达
      for (const uk of en.uniqueKeys) {
        const name = uk.attr('name') ?? '';
        const id = `ORM-08 ${loc} <unique-key ${name}>`;
        if (!UK_NAME.test(name)) {
          hits['ORM-08']++;
          checks['ORM-08'].push(makeCheck(id, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: `unique-key 名 ${name} 不符 UK_ 大写下划线命名` }));
        } else checks['ORM-08'].push(makeCheck(id, 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS }));
      }
      for (const ix of en.indexes) {
        const name = ix.attr('name') ?? '';
        const id = `ORM-08 ${loc} <index ${name}>`;
        if (!IDX_NAME.test(name)) {
          hits['ORM-08']++;
          checks['ORM-08'].push(makeCheck(id, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: `index 名 ${name} 不符 IDX_ 大写下划线命名` }));
        } else checks['ORM-08'].push(makeCheck(id, 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS }));
      }
    }

    // ORM-05 stub-biz-module-id（本仓库内可判定部分）
    for (const en of stubs) {
      const id = `ORM-05 ${m.relFile}:<${en.name}>`;
      const problems = [];
      if (!en.attrs['biz:moduleId']) problems.push('缺 biz:moduleId');
      if (!en.tableName) problems.push('缺 tableName');
      if (problems.length) {
        hits['ORM-05']++;
        checks['ORM-05'].push(makeCheck(id, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: `notGenCode 桩实体: ${problems.join('; ')}` }));
        continue;
      }
      const owners = tableNameOwners.get(en.tableName);
      if (owners && owners.size === 1 && owners.has(m.module)) {
        hits['ORM-05']++;
        checks['ORM-05'].push(makeCheck(id, 'NOT-APPLICABLE', { reason: `可疑：跨域桩 tableName=${en.tableName} 在本仓库唯一归属桩所在模块自身（notGenCode 桩应指向跨域源表；源域在本仓库外时此判定不可用）` }));
      } else {
        checks['ORM-05'].push(makeCheck(id, 'PASS', { approx: 'under', assumptions: ASSUMPTIONS, message: `biz:moduleId=${en.attrs['biz:moduleId']} tableName=${en.tableName}${owners ? `（本地归属: ${[...owners].join('|')}）` : '（源域不在本仓库，tableName 归属不可判定）'}` }));
      }
    }

    // ORM-06 dict-option-code
    for (const d of m.dicts) {
      for (const o of d.options) {
        const id = `ORM-06 ${m.relFile} <dict ${d.name}> option ${o.code}`;
        if (!UPPER_SNAKE.test(String(o.code ?? ''))) {
          hits['ORM-06']++;
          checks['ORM-06'].push(makeCheck(id, 'FAIL', { approx: 'exact', assumptions: ASSUMPTIONS, reason: `option code ${o.code} 不符 UPPER_SNAKE_CASE（禁连字符/小写）` }));
        } else checks['ORM-06'].push(makeCheck(id, 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS }));
      }
      const vid = `ORM-06 ${m.relFile} <dict ${d.name}> valueType`;
      if (d.valueType && d.valueType !== 'string') {
        warns['ORM-06'].push(`WARN  ${vid} = ${d.valueType}（新 dict valueType 优先 string——建议面，不计 fail）`);
        checks['ORM-06'].push(makeCheck(vid, 'NOT-APPLICABLE', { reason: `warn-plane: valueType=${d.valueType} 非 string（「优先」属建议面，--json 可见，不计 fail）` }));
      }
    }
  }

  // ORM-09 no-db-trigger-sql
  for (const { file, text } of data.sqlFiles) {
    const rel = path.relative(data.repo, file);
    const id = `ORM-09 ${rel}`;
    if (createTriggerRe.test(text)) {
      hits['ORM-09']++;
      checks['ORM-09'].push(makeCheck(id, 'FAIL', { approx: 'over', polarity: 'safety', reason: 'deploy/sql 资源含 CREATE TRIGGER（ORM-NO-DB-TRIGGER；纯文本正则，注释命中亦计入——over-approx）', assumptions: ASSUMPTIONS }));
    } else {
      checks['ORM-09'].push(makeCheck(id, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS }));
    }
  }

  const models = RULE_KEYS.map((ruleId) => ({
    model: `${ruleId} (${ruleModelNames[ruleId]})`,
    checks: checks[ruleId],
    ...(warns[ruleId]?.length ? { warns: warns[ruleId] } : {}),
  }));
  return { report: buildReport({ domain: 'orm-model-rules', models }), hits };
}

function printFacts(data, hits) {
  const entities = data.modules.reduce((n, m) => n + m.entities.length, 0);
  console.log(`facts: ormFiles=${data.modules.length} entities=${entities} sqlFiles=${data.sqlFiles.length} fails=${JSON.stringify(hits)}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let data;
  try {
    data = loadOrmDataPlane(opts.repo);
  } catch (e) {
    fail(e?.message ?? String(e), 2);
  }
  if (opts.facts) printFacts(data, {});
  if (data.modules.length === 0) fail(`零个 module-*/model/*.orm.xml（--repo=${opts.repo}）——零输出即失败`, 1);
  const { report, hits } = runModelRules(data);
  const code = reportExitCode(report);
  const entities = data.modules.reduce((n, m) => n + m.entities.length, 0);
  console.log(`ormFiles=${data.modules.length} entities=${entities} sqlFiles=${data.sqlFiles.length} fail=${report.summary.fail}`);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else console.log(renderReport(report, { extraLines: (m) => (m.model.startsWith('ORM-06') ? m.warns ?? [] : []) }));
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
