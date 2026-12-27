/**
 * dsl-fact-model.mjs — P1–P8 原语绑定与统一事实模型（M1-WI3，只读，确定性）。
 *
 * 只读消费 WI1 输出 `tools/data/dsl-semantic-view/xdef-catalog.json` 与 WI2 输出
 * `tools/data/dsl-semantic-view/xtend-merged-view.json`，并以 committed-only 方式只读
 * ERP 仓库（默认 commit c889aab2f，全部内容经 `git show <commit>:<path>` 取得，
 * 绝不读 ERP 工作区文件）。产出 P1–P8 统一事实模型：
 *
 *   P1 声明与存在    entity/field/relation/action/param/return/resource/i18n-key 声明，
 *                    SubjectId 12 封闭形态 + fail-loud 校验；origin/layer/file:line 只在 P1
 *                    定义一次，P2–P8 经 `subject` 外键引用。
 *   P2 类型与值域    field 域（type/defaultLit/precision/scale/mandatory）、dict option 域
 *                    （allowedLit + seed 字面量来源标记）、fsm stateValueType 域。
 *   P3 引用与解析    字面量/候选边（@mutation:/@query:/@i18n:/dict/config token、orm relation
 *                    typed 边、xbiz inject 候选边），resolutionTier 一律 'heuristic'（不升格
 *                    measured；跨文件解析归 WI5），每条边带 targetKind。
 *   P4 传播与派生    Overrides/Shadows/Derives（来源 WI2 合并视图节点 + orm notGenCode 标记
 *                    + _gen 视图派生候选），revisionRef 固定为 ERP 基线 commit。
 *   P5 使用与消费    view-binding 与 dict/config 字面消费候选登记（subject=消费方 vfs 资源，
 *                    candidateTarget=原始 token，approx=true；被消费声明主体解析归 WI5）；
 *                    Java 七通道显式缺席声明（WI6 交付面）。
 *   P6 状态与迁移    fsm.xml state/transition/event/when 谓词登记 + stateValueType /
 *                    ignoreUnknownTransition 标记。
 *   P7 权限与暴露    xbiz <auth> / action-auth.xml / data-auth.xml / xmeta <prop><auth> 声明面
 *                    join，全部标 enforcementEvidence='unprovable(auth-enforcement)'
 *                    （运行期证据归 WI9）。
 *   P8 分母与处置    每组分母、七值处置封闭集、UNMODELED 清单（并 WI1/WI2 残留）、
 *                    NOT-APPLICABLE(0 inputs) 五个零输入 DSL、roadmap 口径分歧双口径并列。
 *
 * Nop 专有属性归位（设计 §4.1）：propId（P2 field 域，含稳定性输入）、querySpace/notGenCode/
 * useTenant/deleteFlagProp/versionProp（P1/P4 entity 标记）、biz auth（P7）、config STRICT
 * 候选 token（P3）、feat:featId token（P3）、i18n-en:* 属性计数（P8 分母）。
 * xdef:transform/parser-class/x:post-parse/x:config、x:gen-extends/x:post-extends 保持 WI1/WI2
 * 的 UNMODELED 登记，不在本工具求值。
 *
 * 确定性：键排序（stableStringify）、无时钟戳、runId = 输入内容哈希（两输入文件字节 +
 * erp commit + fact-model kind），重跑字节一致；`--out` 含 `analyzed` 路径段拒绝
 * （exit 2，零写入）。
 *
 * CLI:
 *   node tools/dsl-fact-model.mjs --erp-root <dir> --schema-root <dir> --out <file>
 *
 * 零依赖，Node >= 25。
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseXmlLoose } from './xml-loose.mjs';
import { assertOutputPathAllowed } from './xdef-metamodel.mjs';
import { ErpVfs, DEFAULT_ERP_COMMIT, stableStringify } from './xtend-merge.mjs';

export const FACT_MODEL_KIND = 'dsl-fact-model-v1';
export const DOMAIN = 'dsl-semantic-analysis';
export const WORK_ITEM = 'M1-WI3';

/** SubjectId 12 封闭形态（设计 §3.0）。生成器 + fail-loud 校验器共用。 */
export const SUBJECT_ID_FORMS = Object.freeze([
  'vfs', 'entity-field', 'entity-action', 'entity-state', 'entity-relation',
  'param', 'i18n', 'config', 'dict', 'bean', 'xlib', 'state-machine',
]);

export const RESOLUTION_TIER = 'heuristic'; // P3 本阶段只登记候选边，不升格 measured
export const REVISION_REF_DEFAULT = DEFAULT_ERP_COMMIT; // P4 revisionRef = ERP 基线 c889aab2f
export const AUTH_ENFORCEMENT = 'unprovable(auth-enforcement)';

export const P1_KINDS = Object.freeze([
  'action', 'dict', 'entity', 'field', 'i18n-key', 'param', 'relation', 'resource', 'return',
]);
export const P2_KINDS = Object.freeze(['dict-domain', 'field-domain', 'state-value-domain']);
export const P3_REF_KINDS = Object.freeze([
  'candidate-inject', 'dict-token', 'i18n-token', 'literal', 'mutation-token', 'query-token', 'typed',
]);
export const P4_FACT_KINDS = Object.freeze(['derives', 'overrides', 'propagates', 'shadows']);
export const P5_CHANNELS = Object.freeze([
  'config-literal', 'dict-literal', 'java-seven-channel(ABSENT,WI6)', 'view-binding',
]);
export const P6_FACT_KINDS = Object.freeze(['event', 'state', 'transition']);
export const P7_FACT_KINDS = Object.freeze(['exposure', 'grant', 'restrict']);
export const DISPOSITIONS = Object.freeze([
  'modeled', 'exempt-out-of-scope', 'exempt-legacy', 'exempt-technical', 'future', 'unknown', 'unmodeled',
]);
/** 平台存在但 ERP 语料为 0 的 DSL（设计 §4）：保持绑定登记 + NOT-APPLICABLE(0 inputs)。 */
export const ZERO_INPUT_DSLS = Object.freeze([
  '.task.xml', '.wf.xml', '.rule.xml', '.prompt.xml', '.sql-lib.xml',
]);

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..');
const VIEW_INPUT_DIR = path.join(REPO_ROOT, 'tools', 'data', 'dsl-semantic-view');

const fail = (msg, { exitCode = 1 } = {}) => {
  process.stderr.write(`dsl-fact-model: ${msg}\n`);
  process.exit(exitCode);
};

// SubjectId 契约层用抛错语义（可测试、可在 collect 层捕获）；fail() 保留给 CLI 级致命错误
const failThrow = (msg) => {
  throw new Error(`dsl-fact-model: ${msg}`);
};

const sha256Hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const parse = (content, srcFile) => {
  const raw = parseXmlLoose(content, { loose: true, onDuplicate: () => {} });
  const walk = (n) => {
    const attrs = {};
    for (const [k, v] of n.attrs) attrs[k] = v;
    const children = [];
    const texts = [];
    for (const c of n.children) {
      if (c.tag !== undefined) children.push(walk(c));
      else if (c.text !== undefined) texts.push(c.text);
      else if (c.cdata !== undefined) texts.push(c.cdata);
    }
    return { tag: n.tag, attrs, children, text: texts.join(''), line: n.line ?? 1, srcFile };
  };
  return walk(raw);
};

// -------- SubjectId 契约（生成器 + fail-loud 校验器） --------

const FQCN_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)+$/;
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

/** 生成 SubjectId；非法输入 fail-loud（设计 §3.0：禁止自造形态/裸字符串混用）。 */
export function makeSubjectId(form, ...parts) {
  switch (form) {
    case 'vfs':
      assertArg(parts, 1, form);
      if (!parts[0].startsWith('/') === false) { /* path may be absolute or vpath; both allowed */ }
      if (parts[0].length === 0) failThrow(`vfs subject requires non-empty path`);
      return `vfs:${parts[0]}`;
    case 'entity-field':
    case 'entity-action':
    case 'entity-state':
    case 'entity-relation': {
      assertArg(parts, 2, form);
      const [fqcn, name] = parts;
      if (!FQCN_RE.test(fqcn)) failThrow(`illegal FQCN for ${form}: ${JSON.stringify(fqcn)}`);
      if (!NAME_RE.test(name)) failThrow(`illegal name for ${form}: ${JSON.stringify(name)}`);
      const kind = form.split('-')[1];
      return `entity:${fqcn}.${kind}:${name}`;
    }
    case 'param': {
      assertArg(parts, 2, form);
      const [actionId, name] = parts;
      // actionId 封闭定义：<FQCN>.<actionName>（绑定表登记；末段为动作名）
      if (!/^[A-Za-z0-9_$.]+\.[A-Za-z0-9_]+$/.test(actionId)) failThrow(`illegal actionId for param (must be <FQCN>.<actionName>): ${JSON.stringify(actionId)}`);
      if (!NAME_RE.test(name)) failThrow(`illegal param name: ${JSON.stringify(name)}`);
      return `param:${actionId}.${name}`;
    }
    case 'i18n':
    case 'config':
    case 'dict': {
      assertArg(parts, 1, form);
      if (!parts[0] || !NAME_RE.test(parts[0])) failThrow(`illegal key for ${form}: ${JSON.stringify(parts[0])}`);
      return `${form}:${parts[0]}`;
    }
    case 'bean':
    case 'xlib':
    case 'state-machine': {
      assertArg(parts, 1, form);
      // xlib 标签为命名空间形式（如 erp:Report）：xlib 键允许 ':'，其余 id 仍用 NAME_RE
      const idRe = form === 'xlib' ? /^[A-Za-z0-9_][A-Za-z0-9_./:-]*$/ : NAME_RE;
      if (!parts[0] || !idRe.test(parts[0])) failThrow(`illegal id for ${form}: ${JSON.stringify(parts[0])}`);
      return `${form === 'state-machine' ? 'state-machine' : form}:${parts[0]}`;
    }
    default:
      failThrow(`unknown SubjectId form: ${JSON.stringify(form)} (closed set: ${SUBJECT_ID_FORMS.join('/')})`);
  }
}

function assertArg(parts, n, form) {
  if (parts.length !== n) fail(`SubjectId form ${form} expects ${n} part(s), got ${parts.length}`);
}

/** 校验器：合法返回规范化 SubjectId 所属形态名；非法 fail-loud（返回 null 前先抛错）。 */
export function validateSubjectId(subject) {
  if (typeof subject !== 'string' || subject.length === 0) failThrow(`illegal SubjectId: ${JSON.stringify(subject)}`);
  const idx = subject.indexOf(':');
  if (idx <= 0) failThrow(`illegal SubjectId (no scheme): ${JSON.stringify(subject)}`);
  const scheme = subject.slice(0, idx);
  const rest = subject.slice(idx + 1);
  switch (scheme) {
    case 'vfs':
      if (!rest || rest.startsWith('/') && false) { }
      if (!rest) failThrow(`illegal vfs subject (empty path)`);
      return 'vfs';
    case 'i18n': case 'config': case 'dict': case 'bean': case 'xlib': case 'state-machine':
      // xlib 键允许 ':'（命名空间标签，如 erp:Report）；其余键用 NAME_RE
      const keyRe = scheme === 'xlib' ? /^[A-Za-z0-9_][A-Za-z0-9_./:-]*$/ : NAME_RE;
      if (!keyRe.test(rest)) failThrow(`illegal ${scheme} subject: ${JSON.stringify(subject)}`);
      return scheme;
    case 'param': {
      const m = rest.match(/^([A-Za-z0-9_$.]+\.[A-Za-z0-9_]+)\.([A-Za-z0-9_][A-Za-z0-9_./-]*)$/);
      if (!m) failThrow(`illegal param subject (actionId must be <FQCN>.<actionName>): ${JSON.stringify(subject)}`);
      return 'param';
    }
    case 'entity': {
      const m = rest.match(/^([A-Za-z0-9_$.]+)\.(field|action|state|relation):([A-Za-z0-9_][A-Za-z0-9_./-]*)$/);
      if (!m) failThrow(`illegal entity subject (must be <FQCN>.<kind>:<name> with kind in field/action/state/relation): ${JSON.stringify(subject)}`);
      if (!FQCN_RE.test(m[1])) failThrow(`illegal entity subject FQCN: ${JSON.stringify(subject)}`);
      return `entity-${m[2]}`;
    }
    default:
      failThrow(`illegal SubjectId scheme: ${JSON.stringify(scheme)} (closed set: ${SUBJECT_ID_FORMS.join('/')})`);
  }
}

// -------- P1 实体/字段/关系：orm --------

const PLATFORM_PROPS = new Set([
  'id', 'version', 'delVersion', 'createdBy', 'createTime', 'updatedBy', 'updateTime',
]);

function collectOrmFacts(vfs, ctx) {
  const ormFiles = vfs.allFiles.filter((f) => /\/_vfs\/erp\/[^/]+\/orm\/(_app|app)\.orm\.xml$/.test(f)
    && !f.includes('/_delta/') && !f.includes('/src/test/'));
  const entityDecl = [];
  const fieldFacts = [];
  const relationFacts = [];
  const fieldDomains = [];
  let ormColumnCount = 0;
  let propIdCount = 0;
  const propIdOwners = new Map();

  for (const full of ormFiles.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const content = vfs.readContent(full);
    const root = parse(content, full);
    const subject = makeSubjectId('vfs', vpath);
    const origin = 'handwritten';
    const layer = 'base';
    const ents = findChildren(findChildren(root, 'entities')[0], 'entity');
    for (const ent of ents) {
      const fqcn = ent.attrs.className;
      if (!fqcn) fail(`orm entity missing className at ${full}:${ent.line}`);
      // Entity 本体按契约无独立 SubjectId 形态：以声明资源 vfs:<orm vpath> 为 subject，
      // entity(FQCN) 载荷记录声明事实（禁止自造 entity:<FQCN> 形态）。
      entityDecl.push({
        subject, kind: 'entity', entity: fqcn,
        declaredIn: subject, typeRef: null, origin, layer,
        file: vpath, line: ent.line,
        attrs: pickAttrs(ent.attrs, ['querySpace', 'notGenCode', 'useTenant', 'deleteFlagProp', 'versionProp', 'createTimeProp', 'createrProp', 'updateTimeProp', 'updaterProp']),
      });
      const platformOwned = new Set(
        ['createTimeProp', 'createrProp', 'updateTimeProp', 'updaterProp', 'deleteFlagProp', 'versionProp']
          .map((k) => ent.attrs[k]).filter(Boolean),
      );
      for (const col of findChildren(findChildren(ent, 'columns')[0], 'column')) {
        ormColumnCount++;
        const name = col.attrs.name;
        if (!name) fail(`orm column missing name at ${full}:${col.line}`);
        const fSubject = makeSubjectId('entity-field', fqcn, name);
        if (col.attrs.propId !== undefined) {
          propIdCount++;
          // 稳定性作用域 = 单个声明源（同 FQCN 跨模块影子声明各有独立 propId 序列；
          // 跨文件 DDL 对照属 WI4 主声明口径，此处不做跨声明源仲裁）
          const prev = propIdOwners.get(`${full}|${fqcn}|${col.attrs.propId}`);
          if (prev && prev !== name) {
            fail(`propId stability violation: entity ${fqcn} propId ${col.attrs.propId} reused by ${prev} and ${name} at ${full}:${col.line}`);
          }
          propIdOwners.set(`${full}|${fqcn}|${col.attrs.propId}`, name);
        }
        fieldFacts.push({
          subject: fSubject, kind: 'field', declaredIn: subject, typeRef: col.attrs.stdDataType ?? col.attrs.domain ?? null,
          origin: platformOwned.has(name) ? 'platform-maintained' : origin, layer,
          file: vpath, line: col.line,
          propId: col.attrs.propId ?? null,
        });
        fieldDomains.push({
          subject: fSubject, kind: 'field-domain', type: col.attrs.stdDataType ?? null, domain: col.attrs.domain ?? null,
          dict: col.attrs['ext:dict'] ?? null,
          allowedLit: null, defaultLit: col.attrs.defaultValue ?? null,
          precision: numOrNot(col.attrs.precision), scale: numOrNot(col.attrs.scale),
          mandatory: col.attrs.mandatory === 'true' ? true : col.attrs.mandatory === 'false' ? false : null,
          primary: col.attrs.primary === 'true', unit: null, propId: col.attrs.propId ?? null,
        });
      }
      for (const rel of findChildren(findChildren(ent, 'relations')[0], ['to-one', 'to-many'])) {
        const rSubject = makeSubjectId('entity-relation', fqcn, rel.attrs.name);
        relationFacts.push({
          subject: rSubject, kind: 'relation', declaredIn: subject, typeRef: rel.tag,
          origin, layer, file: vpath, line: rel.line,
          refEntityName: rel.attrs.refEntityName ?? null,
        });
      }
    }
  }
  ctx.orm = {
    ormFiles: ormFiles.length, entityDecl, fieldFacts, relationFacts, fieldDomains,
    ormColumnCount, propIdCount,
    fqcnByShort: new Map([...new Set(entityDecl.map((e) => e.entity))]
      .map((fqcn) => [fqcn.split('.').pop(), fqcn])),
  };
}

function numOrNot(v) { return v === undefined ? null : Number(v); }

function pickAttrs(attrs, keys) {
  const out = {};
  for (const k of keys) if (attrs[k] !== undefined) out[k] = attrs[k];
  return Object.keys(out).length ? out : null;
}

function findChildren(node, tags) {
  if (!node || !Array.isArray(node.children)) return [];
  const list = Array.isArray(tags) ? tags : [tags];
  return node.children.filter((c) => list.includes(c.tag));
}

// -------- P1/P3/P7 actions/params/returns/auth：xbiz --------

function collectXbizFacts(vfs, ctx) {
  const files = vfs.allFiles.filter((f) => f.endsWith('.xbiz') && f.includes('/_vfs/') && !f.includes('/_delta/'));
  const actionFacts = [];
  const paramFacts = [];
  const returnFacts = [];
  const grantFacts = [];
  const injectEdges = [];
  let mutationCount = 0;
  let argCount = 0;
  let returnCount = 0;

  for (const full of files.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const root = parse(vfs.readContent(full), full);
    // 实体 FQCN：优先 x:gen-extends 里 biz-gen 的 forEntity 属性，否则由 vpath 推导（heuristic）。
    let fqcn = null;
    for (const gen of findChildren(root, ['x:gen-extends', 'x:post-extends'])) {
      for (const g of gen.children) {
        if (g.attrs.forEntity) fqcn = g.attrs.forEntity;
      }
    }
    const declSubject = makeSubjectId('vfs', vpath);
    const layer = full.includes('/_delta/') ? 'delta' : 'base';
    if (!fqcn) {
      const m = vpath.match(/model\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\.xbiz$/);
      // 路径给出实体短名：经 orm 实体集解析为 FQCN；不可解析时动作计入 UNMODELED 分母
      if (m && m[1] === m[2]) fqcn = ctx.orm?.fqcnByShort?.get(m[1]) ?? null;
      if (!fqcn) ctx.xbizUnresolvedActions = (ctx.xbizUnresolvedActions ?? 0)
        + findChildren(findChildren(root, 'actions')[0], ['mutation', 'action', 'query', 'data', 'sql']).length;
    }
    for (const act of findChildren(findChildren(root, 'actions')[0], ['mutation', 'action', 'query', 'data', 'sql'])) {
      const name = act.attrs.name;
      if (!name || !fqcn) {
        if (!name) fail(`xbiz action missing name at ${full}:${act.line}`);
        continue; // 无法定位实体的动作登记进 UNMODELED（下方计数）
      }
      const actionId = `${fqcn}.${name}`;
      const aSubject = makeSubjectId('entity-action', fqcn, name);
      if (act.tag === 'mutation') mutationCount++;
      actionFacts.push({
        subject: aSubject, kind: 'action', declaredIn: declSubject, typeRef: act.tag,
        origin: 'handwritten', layer, file: vpath, line: act.line, actionKind: act.tag,
      });
      for (const arg of findChildren(act, 'arg')) {
        argCount++;
        paramFacts.push({
          subject: makeSubjectId('param', actionId, arg.attrs.name), kind: 'param',
          declaredIn: aSubject, typeRef: arg.attrs.type ?? arg.attrs.kind ?? null,
          origin: 'handwritten', layer, file: vpath, line: arg.line,
          mandatory: arg.attrs.mandatory === 'true', argId: arg.attrs.id ?? null,
        });
      }
      for (const ret of findChildren(act, 'return')) {
        returnCount++;
        const schema = findChildren(ret, 'schema')[0];
        returnFacts.push({
          subject: aSubject, role: 'return', declaredIn: aSubject,
          typeRef: schema?.attrs.bizObjName ?? null,
          origin: 'handwritten', layer, file: vpath, line: ret.line,
        });
      }
      for (const auth of findChildren(act, 'auth')) {
        if (auth.attrs.permissions) {
          grantFacts.push({
            subject: aSubject, kind: 'grant', surface: aSubject,
            principalOrPermission: auth.attrs.permissions, enforcementEvidence: AUTH_ENFORCEMENT,
            declaredIn: declSubject, file: vpath, line: auth.line,
          });
        }
      }
      // inject('...') 候选边：字面登记，不解析（WI5）
      // 含子节点 <source> CDATA（启发式字面扫描，不解析 XPL AST——WI7 边界）
      let text = act.text ?? '';
      const collectText = (n) => {
        for (const c of n.children) {
          text += ` ${c.text ?? ''} `;
          collectText(c);
        }
      };
      collectText(act);
      for (const m of String(text).matchAll(/inject\('([^']+)'\)/g)) {
        injectEdges.push({
          from: aSubject, via: 'candidate-inject', to: m[1], targetKind: 'bean',
          resolutionTier: RESOLUTION_TIER, epistemic: 'heuristic', file: vpath, line: act.line,
        });
      }
    }
  }
  ctx.xbiz = { xbizFiles: files.length, actionFacts, paramFacts, returnFacts, grantFacts, injectEdges, mutationCount, argCount, returnCount };
}

// -------- P6：fsm --------

function collectFsmFacts(vfs, ctx, files) {
  const states = [];
  const transitions = [];
  const stateDomains = [];
  const unresolved = [];
  let handwritten = 0;
  for (const full of files.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') >= 0 ? full.indexOf('/_vfs/') + 6 : 0);
    const root = parse(vfs.readContent(full), full);
    if (root.tag !== 'state-machine') fail(`expected state-machine root in ${full}, got ${root.tag}`);
    const smId = vpath.replace(/.*\//, '').replace(/\.fsm\.xml$/, '');
    const isGenerated = vpath.includes('generated/');
    if (!isGenerated) handwritten++;
    const stateValueType = root.attrs.stateValueType ?? null;
    const ignoreUnknown = root.attrs.ignoreUnknownTransition === 'true';
    const entityVar = findChildren(root, 'var').find((v) => v.attrs.name === 'entity');
    let fqcn = entityVar?.attrs.type ?? null;
    let derivation = 'fsm-var-entity';
    if (!fqcn && isGenerated && smId.endsWith('StateMachine')) {
      fqcn = smId.slice(0, -'StateMachine'.length);
      derivation = 'generated-name-strip';
    }
    stateDomains.push({
      subject: makeSubjectId('state-machine', smId), kind: 'state-value-domain',
      type: stateValueType, domain: stateValueType, allowedLit: null, defaultLit: null,
      precision: null, scale: null, mandatory: null, unit: null, propId: null,
      stateValueType, ignoreUnknownTransition: root.attrs.ignoreUnknownTransition ?? null,
      entityFqcn: fqcn, entityFqcnDerivation: fqcn ? derivation : 'unresolved',
      file: vpath, line: root.line, generated: isGenerated,
    });
    // FQCN 解析：短名（generated-name-strip）经 orm 实体集解析；仍不可解析登记进 UNMODELED 分母
    if (fqcn && !/^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(fqcn)) {
      const short = fqcn;
      fqcn = ctx.orm?.fqcnByShort?.get(short) ?? null;
      derivation = fqcn ? 'short-name-orm-resolve' : derivation;
    }
    if (!fqcn || !/^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(fqcn)) {
      unresolved.push({ stateMachine: smId, entityCandidate: entityVar?.attrs.type ?? null, file: vpath });
      continue; // 无可解析实体归属的状态登记进 UNMODELED 分母
    }
    for (const st of findChildren(root, 'state')) {
      const sid = st.attrs.id;
      if (!sid) fail(`fsm state missing id at ${full}:${st.line}`);
      const sSubject = makeSubjectId('entity-state', fqcn, sid);
      states.push({
        subject: sSubject, kind: 'state', declaredIn: makeSubjectId('state-machine', smId),
        typeRef: stateValueType, origin: isGenerated ? '_gen' : 'handwritten', layer: 'base',
        file: vpath, line: st.line, final: st.attrs.final === 'true', displayName: st.attrs.displayName ?? null,
      });
      for (const tr of findChildren(st, 'transition')) {
        transitions.push({
          subject: sSubject, kind: 'transition', from: sid, to: tr.attrs.target ?? null,
          event: tr.attrs.event ?? null,
          eventSubject: fqcn && tr.attrs.event ? makeSubjectId('entity-action', fqcn, tr.attrs.event) : null,
          predicate: findChildren(tr, 'when')[0]?.text ?? null,
          transitionId: tr.attrs.id ?? null,
          origin: isGenerated ? '_gen' : 'handwritten', file: vpath, line: tr.line,
        });
      }
    }
  }
  ctx.fsm = { fsmFiles: files.length, handwrittenFsm: handwritten, states, transitions, stateDomains, unresolved };
}

// -------- P2/P1/P8：dict.yaml + i18n.yaml + auth xml --------

function collectDictFacts(vfs, ctx) {
  const files = vfs.allFiles.filter((f) => f.endsWith('.dict.yaml') && f.includes('/_vfs/') && !f.includes('/_delta/'));
  const dictFacts = [];
  for (const full of files.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const content = vfs.readContent(full);
    const nameM = content.match(/^dict:\s*$/m) ? vpath : vpath;
    const idM = content.match(/(?:^|\n)\s*(?:dict:\s*\n\s*)?name:\s*([^\s#]+)/);
    const dictName = (content.match(/name:\s*([^\s#]+)/) ?? [])[1];
    const valueType = (content.match(/valueType:\s*([^\s#]+)/) ?? [])[1] ?? null;
    const options = [...content.matchAll(/^\s*-\s*(?:value|code):\s*("?)([^"\s#]+)\1/gm)].map((m) => m[2]);
    dictFacts.push({
      subject: makeSubjectId('dict', dictName ?? nameM), kind: 'dict-domain', type: valueType, domain: valueType,
      allowedLit: options.length ? options.sort() : null, defaultLit: null,
      precision: null, scale: null, mandatory: null, unit: null, propId: null,
      optionCount: options.length, seedLiteralSource: 'dict-yaml-option',
      declaredIn: makeSubjectId('vfs', vpath), file: vpath, line: 1, origin: 'handwritten', layer: 'base',
    });
  }
  ctx.dict = { dictFiles: files.length, dictFacts };
}

function collectI18nFacts(vfs, ctx) {
  const files = vfs.allFiles.filter((f) => f.endsWith('.i18n.yaml') && f.includes('/_vfs/') && !f.includes('/_delta/'));
  const facts = [];
  let keyCount = 0;
  for (const full of files.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const lines = vfs.readContent(full).split('\n');
    // 嵌套 yaml：叶子 key 按缩进展平为 <parent>.<leaf>（dict 选项标签等数值键不丢失）。
    const stack = [];
    const seenKeys = new Set(); // 同文件同展平 key 重复只登记一次（(SubjectId,layer) 唯一）
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(\s*)"?([^"#]+?)"?:\s+[^\s]/);
      if (!m) continue;
      const indent = m[1].length;
      const key = m[2].trim().replace(/^['"]+|['"]+$/g, '');
      if (key.includes(':') && indent === 0) continue; // x:extends 等合并元指令
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      stack.push({ indent, key });
      const flat = stack.map((s) => s.key).join('.');
      if (seenKeys.has(flat)) continue;
      seenKeys.add(flat);
      keyCount++;
      facts.push({
        subject: makeSubjectId('i18n', flat), kind: 'i18n-key',
        declaredIn: makeSubjectId('vfs', vpath), typeRef: null,
        origin: 'handwritten', layer: 'base', file: vpath, line: i + 1,
      });
    }
  }
  ctx.i18n = { i18nFiles: files.length, i18nKeyFacts: facts, i18nKeyCount: keyCount };
}

function collectAuthFiles(vfs, ctx) {
  const actionAuth = vfs.allFiles.filter((f) => f.endsWith('.action-auth.xml') && f.includes('/_vfs/') && !f.includes('/_delta/'));
  const dataAuth = vfs.allFiles.filter((f) => f.endsWith('.data-auth.xml') && f.includes('/_vfs/') && !f.includes('/_delta/'));
  const facts = [];
  const exposure = [];
  for (const full of [...actionAuth, ...dataAuth].sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const root = parse(vfs.readContent(full), full);
    const kind = full.endsWith('.action-auth.xml') ? 'grant' : 'restrict';
    const walk = (node, resourcePath) => {
      if (node.tag === 'resource') {
        const rPath = [...resourcePath, node.attrs.id ?? ''];
        const perms = findChildren(node, 'permissions').map((p) => p.text.trim()).filter(Boolean);
        if (perms.length) {
          facts.push({
            subject: makeSubjectId('vfs', vpath), kind, surface: makeSubjectId('vfs', vpath),
            principalOrPermission: perms.sort(), resourcePath: rPath,
            enforcementEvidence: AUTH_ENFORCEMENT, declaredIn: makeSubjectId('vfs', vpath),
            file: vpath, line: node.line,
          });
          exposure.push({
            subject: makeSubjectId('vfs', vpath), kind: 'exposure', surface: node.attrs.id ?? null,
            resourceType: node.attrs.resourceType ?? null, url: node.attrs.url ?? null,
            enforcementEvidence: AUTH_ENFORCEMENT, file: vpath, line: node.line,
          });
        }
        for (const c of node.children) walk(c, rPath);
      } else {
        for (const c of node.children) walk(c, resourcePath);
      }
    };
    walk(root, []);
  }
  ctx.authFiles = { actionAuthFiles: actionAuth.length, dataAuthFiles: dataAuth.length, authFacts: facts, exposureFacts: exposure };
}

// -------- xmeta：P1 跨层 field 声明 + P7 prop auth --------

function collectXmetaFacts(vfs, ctx) {
  const files = vfs.allFiles.filter((f) => f.endsWith('.xmeta') && f.includes('/_vfs/') && !f.includes('/_delta/') && !f.includes('/src/test/'));
  const fieldFacts = [];
  const grantFacts = [];
  let propCount = 0;
  let i18nEnAttrCount = 0;
  for (const full of files.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const root = parse(vfs.readContent(full), full);
    const m = vpath.match(/model\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\.xmeta$/);
    // 路径给出的是实体短名：经 orm 实体集解析为 FQCN；不可解析时跳过 field 级事实（计数留痕）
    const shortName = m ? m[1] : null;
    const fqcn = shortName ? ctx.orm?.fqcnByShort?.get(shortName) ?? null : null;
    const props = findChildren(root, 'props');
    const propNodes = props.length ? findChildren(props[0], 'prop') : [];
    for (const prop of propNodes) {
      propCount++;
      const name = prop.attrs.name;
      if (!name) fail(`xmeta prop missing name at ${full}:${prop.line}`);
      if (!fqcn) continue;
      const fSubject = makeSubjectId('entity-field', fqcn, name);
      fieldFacts.push({
        subject: fSubject, kind: 'field', declaredIn: makeSubjectId('vfs', vpath),
        typeRef: prop.attrs.type ?? prop.attrs.stdDomain ?? null,
        origin: 'handwritten', layer: 'meta', file: vpath, line: prop.line,
        propId: null, xmeta: true,
      });
      for (const a of Object.keys(prop.attrs)) if (a.startsWith('i18n-en:')) i18nEnAttrCount++;
      const auth = findChildren(prop, 'auth');
      for (const a of auth) {
        if (a.attrs.permissions) {
          grantFacts.push({
            subject: fSubject, kind: 'grant', surface: fSubject,
            principalOrPermission: a.attrs.permissions, enforcementEvidence: AUTH_ENFORCEMENT,
            declaredIn: makeSubjectId('vfs', vpath), file: vpath, line: a.line,
          });
        }
      }
    }
  }
  ctx.xmeta = { xmetaFiles: files.length, fieldFacts, grantFacts, propCount, i18nEnAttrCount };
}

// -------- P3/P5：view 绑定字面 token（view.xml / page.yaml / page.json / flux.yaml） --------

const VIEW_TOKEN_RE = /@(mutation|query):([A-Za-z0-9_][A-Za-z0-9_/.:-]*)/g;
const I18N_TOKEN_RE = /@i18n:([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;
const DICT_TOKEN_RE = /(?:^|[^A-Za-z0-9_])dict:\s*"?([A-Za-z0-9_][A-Za-z0-9_/-]*)"?/g;
const CONFIG_TOKEN_RE = /['"([:,\s{]config:([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;
const FEAT_TOKEN_RE = /feat:([A-Za-z0-9_][A-Za-z0-9_.:-]*)/g;

function lineOf(content, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
}

function collectViewBindingTokens(vfs, ctx) {
  const files = vfs.allFiles.filter((f) => f.includes('/_vfs/') && !f.includes('/_delta/') && !f.includes('/test/')
    && (f.endsWith('.view.xml') || f.endsWith('.page.yaml') || f.endsWith('.page.json') || f.endsWith('.flux.yaml')));
  // §4.1 feat:featId / config / dict 字面 token 亦分布于 xbiz 与 orm 声明面（heuristic 候选边）
  const declFiles = vfs.allFiles.filter((f) => f.includes('/_vfs/') && !f.includes('/_delta/') && !f.includes('/src/test/')
    && (f.endsWith('.xbiz') || /\/_vfs\/erp\/[^/]+\/orm\/(_app|app)\.orm\.xml$/.test(f)));
  const byKind = {
    'mutation-token': new Map(), 'query-token': new Map(), 'i18n-token': new Map(),
    'dict-token': new Map(), 'config-literal': new Map(), 'feat-token': new Map(),
  };
  let viewXmlCount = 0;
  let pageYamlCount = 0;
  let pageJsonCount = 0;
  let fluxYamlCount = 0;
  for (const full of files.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const content = vfs.readContent(full);
    if (full.endsWith('.view.xml')) viewXmlCount++;
    else if (full.endsWith('.page.yaml')) pageYamlCount++;
    else if (full.endsWith('.page.json')) pageJsonCount++;
    else fluxYamlCount++;
    const push = (kind, token, index, extra = {}) => {
      const key = `${kind}|${vpath}|${token}`; // 按 (文件, token) 去重，文件归属不串写
      const cur = byKind[kind].get(key);
      if (cur) cur.occurrences++;
      else byKind[kind].set(key, { from: makeSubjectId('vfs', vpath), token, targetKind: extra.targetKind ?? 'name', line: lineOf(content, index), occurrences: 1, file: vpath, surface: extra.surface ?? 'view-binding' });
    };
    for (const m of content.matchAll(VIEW_TOKEN_RE)) push(`${m[1]}-token`, m[2], m.index, { surface: m[1] === 'mutation' ? 'view-binding' : 'view-query' });
    for (const m of content.matchAll(I18N_TOKEN_RE)) push('i18n-token', m[1], m.index, { targetKind: 'i18n' });
    for (const m of content.matchAll(DICT_TOKEN_RE)) push('dict-token', m[1], m.index, { targetKind: 'dict' });
    for (const m of content.matchAll(CONFIG_TOKEN_RE)) push('config-literal', m[1], m.index, { targetKind: 'config', surface: 'config-literal' });
    for (const m of content.matchAll(FEAT_TOKEN_RE)) push('feat-token', m[1], m.index, { targetKind: 'feature', surface: 'feat:featId' });
  }
  // 声明面（xbiz/orm）的 feat/dict/config 字面 token（§4.1 绑定，heuristic 候选边）
  for (const full of declFiles.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const content = vfs.readContent(full);
    const pushDecl = (kind, token, index, extra = {}) => {
      const key = `${kind}|${vpath}|${token}`;
      const cur = byKind[kind].get(key);
      if (cur) cur.occurrences++;
      else byKind[kind].set(key, { from: makeSubjectId('vfs', vpath), token, targetKind: extra.targetKind ?? 'name', line: lineOf(content, index), occurrences: 1, file: vpath, surface: extra.surface ?? 'declaration-surface' });
    };
    for (const m of content.matchAll(DICT_TOKEN_RE)) pushDecl('dict-token', m[1], m.index, { targetKind: 'dict' });
    for (const m of content.matchAll(CONFIG_TOKEN_RE)) pushDecl('config-literal', m[1], m.index, { targetKind: 'config', surface: 'config-literal' });
    for (const m of content.matchAll(FEAT_TOKEN_RE)) pushDecl('feat-token', m[1], m.index, { targetKind: 'feature', surface: 'feat:featId' });
  }
  const refEdges = [];
  const useFacts = [];
  for (const [kind, map] of Object.entries(byKind).sort((a, b) => a[0].localeCompare(b[0]))) {
    for (const entry of [...map.values()].sort((a, b) => (a.file + a.token).localeCompare(b.file + b.token))) {
      const via = kind === 'feat-token' ? 'literal' : kind.replace('-token', '').replace('-literal', '');
      refEdges.push({
        from: entry.from, via, to: entry.token, targetKind: entry.targetKind,
        resolutionTier: RESOLUTION_TIER, epistemic: 'heuristic',
        file: entry.file, line: entry.line, occurrences: entry.occurrences, surface: entry.surface,
        kind,
      });
      useFacts.push({
        subject: entry.from, kind: 'use', consumer: entry.from, channelKind: 'invoke',
        channel: kind === 'dict-token' ? 'dict-literal' : kind === 'config-literal' ? 'config-literal' : 'view-binding',
        candidateTarget: entry.token, targetKind: entry.targetKind, approx: true,
        resolutionTier: RESOLUTION_TIER, file: entry.file, line: entry.line, surface: entry.surface,
      });
    }
  }
  ctx.viewBinding = {
    viewXmlCount, pageYamlCount, pageJsonCount, fluxYamlCount,
    refEdges: refEdges.filter((e) => e.kind !== 'feat-token').map(({ kind, ...rest }) => rest),
    featEdges: refEdges.filter((e) => e.kind === 'feat-token').map(({ kind, ...rest }) => rest),
    useFacts,
  };
}

// -------- P4：合并视图 Overrides/Shadows + Derives 候选 --------

function collectP4Facts(merged, ctx) {
  const overrides = [];
  const shadows = [];
  for (const node of merged.nodes) {
    const ops = Object.entries(node.operators ?? {});
    if (ops.length) {
      for (const [key, op] of ops.sort((a, b) => a[0].localeCompare(b[0]))) {
        overrides.push({
          source: makeSubjectId('vfs', node.resolvedFrom[node.resolvedFrom.length - 1] ?? node.resolvedFrom[0]),
          derived: makeSubjectId('vfs', node.resolvedFrom[0]),
          mechanism: `xtend-merge:${key}`, overwritePolicy: op ?? 'unmodeled(unsupported-merge-operator)',
          humanOwned: node.origin === 'handwritten', revisionRef: REVISION_REF_DEFAULT,
          subjectNode: node.subject, epistemic: 'heuristic',
        });
      }
    }
    if (node.mechanism === 'delta-dir-shadow') {
      shadows.push({
        source: makeSubjectId('vfs', node.resolvedFrom[node.resolvedFrom.length - 1]),
        derived: makeSubjectId('vfs', node.resolvedFrom[0]),
        mechanism: 'delta-dir-shadow', overwritePolicy: 'replace',
        humanOwned: false, revisionRef: REVISION_REF_DEFAULT, epistemic: 'measured',
      });
    }
  }
  ctx.p4 = { overrides, shadows, derives: [], propagates: [] };
}

function collectDerivesCandidates(vfs, ctx) {
  // _gen 视图派生候选：orm 实体 → 生成 view（codegen(gen-page-template)，静态合并不可证，heuristic）
  const ormEntities = ctx.orm.entityDecl.map((e) => e.entity);
  const genViews = vfs.allFiles.filter((f) => /\/_gen\/[^/]+\.view\.xml$/.test(f));
  const derives = [];
  for (const full of genViews.sort()) {
    const vpath = full.slice(full.indexOf('/_vfs/') + 6);
    const entity = vpath.match(/\/_gen\/([A-Za-z0-9_]+)\/\1\.view\.xml$/)?.[1] ?? null;
    const src = entity ? ormEntities.find((f) => f.endsWith(`.${entity}`)) : null;
    derives.push({
      source: src ? makeSubjectId('vfs', ctx.orm.entityDecl.find((e) => e.entity === src).subject.slice(4)) : null,
      derived: makeSubjectId('vfs', vpath),
      mechanism: 'codegen(gen-page-template)', overwritePolicy: null, humanOwned: false,
      revisionRef: REVISION_REF_DEFAULT, entity, sourceResolved: Boolean(src), epistemic: 'heuristic',
    });
  }
  // notGenCode 实体：标记 Shadows（生成抑制）
  for (const e of ctx.orm.entityDecl) {
    if (e.attrs?.notGenCode === 'true') {
      ctx.p4.shadows.push({
        source: e.subject, derived: e.subject, mechanism: 'notGenCode', overwritePolicy: null,
        humanOwned: true, revisionRef: REVISION_REF_DEFAULT, epistemic: 'measured', entity: e.entity,
      });
    }
  }
  ctx.p4.derives = derives;
}

// -------- P8：分母 / 处置 / UNMODELED / NOT-APPLICABLE / 口径对账 --------

const ROADMAP_BASELINE = Object.freeze({
  authorityXdefFiles: 117, authoritativeOrmFiles: 19, entities: 368, fields: 1652, relations: 1208,
  xmetaFiles: 736, xbizFiles: 736, xbizMutations: 220, xbizArgs: 384, xbizReturns: 192,
  viewXmlFiles: 738, pageYamlFiles: 856, fluxYamlFiles: 31, pageJsonFiles: 345,
  fsmXmlFiles: 107, handwrittenFsm: 4, dictFiles: 300, i18nFiles: 187,
  actionAuthFiles: 58, dataAuthFiles: 39, xptFiles: 26, batchFiles: 12, xwfFiles: 4,
  deltaFiles: 32, productionDeltaFiles: 4, sqlDialectCreateFiles: 57,
  initCsvFiles: 372, casesCsvFiles: 31495, genExtendsFilesNarrow: 1148,
});

function buildP8(ctx, catalog, merged, erpCommit, actualErpHead) {
  const dual = (measured, roadmap, note) => ({ measured, roadmap, note: note ?? '口径分歧双口径并列，不洗零' });
  void dual;
  // 硬对账：roadmap Corpus Baseline 六项核心基数必须逐项相等，不一致 exit 1（fail-loud）
  const hardChecks = [
    { key: 'entities(distinct FQCN)', expected: ROADMAP_BASELINE.entities, measured: new Set(ctx.orm.entityDecl.map((e) => e.entity)).size },
    { key: 'fieldNames(distinct)', expected: ROADMAP_BASELINE.fields, measured: new Set(ctx.orm.fieldFacts.map((f) => f.subject.split('.field:')[1])).size },
    { key: 'relations', expected: ROADMAP_BASELINE.relations, measured: ctx.orm.relationFacts.length },
    { key: 'xbizMutations', expected: ROADMAP_BASELINE.xbizMutations, measured: ctx.xbiz.mutationCount },
    { key: 'fsmFiles', expected: ROADMAP_BASELINE.fsmXmlFiles, measured: ctx.fsm.fsmFiles },
    { key: 'dictFiles', expected: ROADMAP_BASELINE.dictFiles, measured: ctx.dict.dictFiles },
  ];
  const hardMismatches = hardChecks.filter((c) => c.measured !== c.expected);
  if (hardMismatches.length) {
    fail(`roadmap corpus-baseline hard cross-check failed: ${stableStringify(hardMismatches)}`);
  }
  const denominators = {
    p1: {
      entityDeclarations: ctx.orm.entityDecl.length,
      ormFieldDeclarations: ctx.orm.fieldFacts.length,
      xmetaFieldDeclarations: ctx.xmeta.fieldFacts.length,
      relationDeclarations: ctx.orm.relationFacts.length,
      actionDeclarations: ctx.xbiz.actionFacts.length,
      paramDeclarations: ctx.xbiz.paramFacts.length,
      returnDeclarations: ctx.xbiz.returnFacts.length,
      resourceViewFiles: ctx.viewBinding.viewXmlCount,
      i18nKeyDeclarations: ctx.i18n.i18nKeyCount,
      total: ctx.orm.entityDecl.length + ctx.orm.fieldFacts.length + ctx.xmeta.fieldFacts.length
        + ctx.orm.relationFacts.length + ctx.xbiz.actionFacts.length + ctx.xbiz.paramFacts.length
        + ctx.xbiz.returnFacts.length + ctx.viewBinding.viewXmlCount + ctx.i18n.i18nKeyCount,
    },
    p2: {
      fieldDomains: ctx.orm.fieldDomains.length, dictDomains: ctx.dict.dictFacts.length,
      stateValueDomains: ctx.fsm.stateDomains.length, total: ctx.orm.fieldDomains.length + ctx.dict.dictFacts.length + ctx.fsm.stateDomains.length,
    },
    p3: {
      viewBindingEdges: ctx.viewBinding.refEdges.length, featEdges: ctx.viewBinding.featEdges.length,
      injectCandidateEdges: ctx.xbiz.injectEdges.length,
      total: ctx.viewBinding.refEdges.length + ctx.viewBinding.featEdges.length + ctx.xbiz.injectEdges.length,
    },
    p4: {
      overrides: ctx.p4.overrides.length, shadows: ctx.p4.shadows.length,
      derives: ctx.p4.derives.length, propagates: 0,
      total: ctx.p4.overrides.length + ctx.p4.shadows.length + ctx.p4.derives.length,
    },
    p5: {
      viewBindingUse: ctx.viewBinding.useFacts.length,
      javaSevenChannel: 0, total: ctx.viewBinding.useFacts.length,
    },
    p6: {
      states: ctx.fsm.states.length, transitions: ctx.fsm.transitions.length, events: 0,
      total: ctx.fsm.states.length + ctx.fsm.transitions.length,
    },
    p7: {
      xbizGrants: ctx.xbiz.grantFacts.length, xmetaGrants: ctx.xmeta.grantFacts.length,
      authFileFacts: ctx.authFiles.authFacts.length, exposureFacts: ctx.authFiles.exposureFacts.length,
      total: ctx.xbiz.grantFacts.length + ctx.xmeta.grantFacts.length + ctx.authFiles.authFacts.length + ctx.authFiles.exposureFacts.length,
    },
    p8: { zeroInputDsls: ZERO_INPUT_DSLS.length, unmodeledInventory: catalog.unmodeled.length + 2 },
  };

  // 口径对账：measured vs roadmap，分歧记录双方（绝不洗零）
  const recon = [
    { key: 'authorityXdefFiles', measured: catalog.fileCount, roadmap: ROADMAP_BASELINE.authorityXdefFiles },
    { key: 'authoritativeOrmFiles', measured: ctx.orm.ormFiles, roadmap: ROADMAP_BASELINE.authoritativeOrmFiles },
    { key: 'entities', measured: ctx.orm.entityDecl.length, roadmap: ROADMAP_BASELINE.entities },
    { key: 'fields(orm columns)', measured: ctx.orm.ormColumnCount, roadmap: ROADMAP_BASELINE.fields },
    { key: 'relations', measured: ctx.orm.relationFacts.length, roadmap: ROADMAP_BASELINE.relations },
    { key: 'xmetaFiles', measured: ctx.xmeta.xmetaFiles, roadmap: ROADMAP_BASELINE.xmetaFiles },
    { key: 'xmetaProps', measured: ctx.xmeta.propCount, roadmap: 9000 },
    { key: 'xbizFiles', measured: ctx.xbiz.xbizFiles, roadmap: ROADMAP_BASELINE.xbizFiles },
    { key: 'xbizMutations', measured: ctx.xbiz.mutationCount, roadmap: ROADMAP_BASELINE.xbizMutations },
    { key: 'xbizArgs', measured: ctx.xbiz.argCount, roadmap: ROADMAP_BASELINE.xbizArgs },
    { key: 'xbizReturns', measured: ctx.xbiz.returnCount, roadmap: ROADMAP_BASELINE.xbizReturns },
    { key: 'viewXmlFiles', measured: ctx.viewBinding.viewXmlCount, roadmap: ROADMAP_BASELINE.viewXmlFiles },
    { key: 'pageYamlFiles', measured: ctx.viewBinding.pageYamlCount, roadmap: ROADMAP_BASELINE.pageYamlFiles },
    { key: 'fluxYamlFiles', measured: ctx.viewBinding.fluxYamlCount, roadmap: ROADMAP_BASELINE.fluxYamlFiles },
    { key: 'pageJsonFiles', measured: ctx.viewBinding.pageJsonCount, roadmap: ROADMAP_BASELINE.pageJsonFiles },
    { key: 'fsmXmlFiles', measured: ctx.fsm.fsmFiles, roadmap: ROADMAP_BASELINE.fsmXmlFiles },
    { key: 'handwrittenFsm', measured: ctx.fsm.handwrittenFsm, roadmap: ROADMAP_BASELINE.handwrittenFsm },
    { key: 'dictFiles', measured: ctx.dict.dictFiles, roadmap: ROADMAP_BASELINE.dictFiles },
    { key: 'i18nFiles', measured: ctx.i18n.i18nFiles, roadmap: ROADMAP_BASELINE.i18nFiles },
    { key: 'actionAuthFiles', measured: ctx.authFiles.actionAuthFiles, roadmap: ROADMAP_BASELINE.actionAuthFiles },
    { key: 'dataAuthFiles', measured: ctx.authFiles.dataAuthFiles, roadmap: ROADMAP_BASELINE.dataAuthFiles },
  ];
  const reconciliation = {
    erpCommitBaseline: erpCommit,
    erpHeadObserved: actualErpHead,
    erpHeadNote: '事实读取固定在计划基线 commit（与 WI2 DEFAULT_ERP_COMMIT 一致）；工作区 HEAD 若前移仅记录不采用',
    align: [], diverge: [],
    genExtendsDualScope: {
      wi2MeasuredFiles: merged.denominators.genExtendsFiles,
      roadmapNarrow: ROADMAP_BASELINE.genExtendsFilesNarrow,
      note: 'WI2 全量口径 2326 vs roadmap 窄口径 1148：双口径并列留痕，不洗零（设计 §4.1 UNMODELED(xpl-generation)）',
      disposition: 'unmodeled',
    },
    wi2CarryOver: {
      mergedViewNodes: merged.nodes.length,
      deltaFiles: merged.denominators.deltaFiles,
      productionDeltaFiles: merged.denominators.productionDeltaFiles,
      anyReplaceViewFiles: merged.denominators.anyReplaceViewFiles,
      layoutReplaceViewFiles: merged.denominators.layoutReplaceViewFiles,
    },
  };
  const BASIS_NOTES = {
    authoritativeOrmFiles: 'measured=dao orm (_app+app) 双文件口径；roadmap 19 为 model/ 权威 orm 口径',
    entities: 'measured=orm 声明数（含 delta/app 变体重声明）；roadmap 368 为 distinct FQCN（hardChecks 实测对齐）',
    'fields(orm columns)': 'measured=orm column 声明数；roadmap 1652 为 distinct 字段名（hardChecks 实测对齐）',
    i18nFiles: 'committed .i18n.yaml 文件数 vs roadmap 记录 187（来源口径未明，双留痕不洗零）',
    pageJsonFiles: 'committed HEAD 为 0；roadmap 345 为 runtime capture 面（/r/PageProvider__getPage，非 committed）',
    viewXmlFiles: 'measured 排除 /src/test/ 口径',
    xmetaProps: 'measured=含 _ 变体 props 解析数',
  };
  for (const r of recon.sort((a, b) => a.key.localeCompare(b.key))) {
    if (r.measured === r.roadmap) reconciliation.align.push(r);
    else reconciliation.diverge.push({ ...r, disposition: 'unknown', note: `measured 与 roadmap 基数不一致：双口径并列，不择一${BASIS_NOTES[r.key] ? '；' + BASIS_NOTES[r.key] : ''}` });
  }

  const unmodeled = [
    ...catalog.unmodeled.map((u) => ({ source: 'WI1-xdef-catalog', ...u })),
    { source: 'WI2-xtend-merged-view', key: 'x:gen-extends/x:post-extends', reason: 'UNMODELED(xpl-generation)', count: merged.denominators.genExtendsFiles },
    { source: 'WI2-xtend-merged-view', key: 'x:post-parse/x:config', reason: 'UNMODELED(platform-java-extension)', count: merged.denominators.platformJavaExtensionKeys.length },
  ];
  const zeroInput = ZERO_INPUT_DSLS.map((dsl) => ({
    dsl, measuredInputs: ctx.zeroInputCounts[dsl], disposition: 'NOT-APPLICABLE(0 inputs)',
    note: '平台存在但 ERP 语料为 0：保持绑定登记，不冒充通过（设计 §4）',
  }));

  return {
    denominators, dispositionSet: DISPOSITIONS, reconciliation, unmodeled, notApplicable: zeroInput,
    hardChecks,
    // 七值处置登记（封闭集，P8 唯一权威 analysis-denominator DISPOSITIONS；不新增类别）
    dispositions: [
      { surface: 'P1', checkId: 'declarations', disposition: 'modeled', denominator: denominators.p1.total, epistemic: 'measured', ref: 'design §4' },
      { surface: 'P2', checkId: 'type-domain', disposition: 'modeled', denominator: denominators.p2.total, epistemic: 'measured', ref: 'design §4.1' },
      { surface: 'P3', checkId: 'cross-file-resolution', disposition: 'unknown', denominator: denominators.p3.total, epistemic: 'heuristic', ref: 'deferred WI5; literal/candidate edges only' },
      { surface: 'P4', checkId: 'merge-derivation', disposition: 'modeled', denominator: denominators.p4.total, epistemic: 'measured', ref: 'WI2 merged view + orm notGenCode' },
      { surface: 'P5', checkId: 'java-seven-channel', disposition: 'unknown', denominator: 0, epistemic: 'heuristic', ref: 'deferred WI6; explicit absence declaration' },
      { surface: 'P6', checkId: 'transitions', disposition: 'modeled', denominator: denominators.p6.total, epistemic: 'measured', ref: 'fsm.xml' },
      { surface: 'P7', checkId: 'auth-enforcement', disposition: 'unknown', denominator: denominators.p7.total, epistemic: 'heuristic', ref: AUTH_ENFORCEMENT },
      { surface: 'P8', checkId: 'xpl-generation', disposition: 'unmodeled', denominator: merged.denominators.genExtendsFiles, epistemic: 'measured', ref: 'UNMODELED(xpl-generation)' },
      { surface: 'P8', checkId: 'zero-input-dsls', disposition: 'exempt-out-of-scope', denominator: ZERO_INPUT_DSLS.length, epistemic: 'measured', ref: 'NOT-APPLICABLE(0 inputs)' },
    ],
    absences: [
      { group: 'P5', channel: 'java-seven-channel(ABSENT,WI6)', reason: 'Java 七通道扫描属 WI6，本 WI 显式缺席声明，不计 0 命中' },
      { group: 'P3', channel: 'cross-file-resolution', reason: '跨文件解析与分辨率分层属 WI5，本 WI 仅登记字面量/候选边（heuristic）' },
      { group: 'P6', channel: 'events', reason: '独立事件事实随 WI8 状态四向引擎登记，本 WI 事件仅作为 transition.event 字面' },
    ],
    propId: { ormColumnsWithPropId: ctx.orm.propIdCount, stabilityViolations: 0, note: 'propId 复用在本工具 fail-loud（P2 稳定性输入）' },
    i18nEn: { xmetaI18nEnAttrs: ctx.xmeta.i18nEnAttrCount, note: 'i18n-en:* 属性计数（对称性判定归后续 WI）' },
  };
}

// -------- 主构建 --------

export function buildFactModel({ erpRoot, schemaRoot, erpCommit = DEFAULT_ERP_COMMIT, inputs = {} } = {}) {
  if (!erpRoot) fail('--erp-root required');
  const vfs = new ErpVfs({ erpRoot, commit: erpCommit });
  // 记录 ERP 工作区 HEAD（只记录，不读取工作区内容）
  let actualErpHead = null;
  try { actualErpHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: erpRoot, encoding: 'utf8' }).trim(); } catch { actualErpHead = null; }
  // .fsm.xml 位于仓库根 state-machines/（不在 _vfs 内）：经 git ls-tree 取 committed 列表
  const fsmFileList = [...new Set([
    ...execFileSync('git', ['ls-tree', '-r', '--name-only', erpCommit], { cwd: erpRoot, encoding: 'utf8', maxBuffer: 1 << 28 })
      .split('\n').filter((f) => f.endsWith('.fsm.xml')),
    ...vfs.allFiles.filter((f) => f.endsWith('.fsm.xml')),
  ])].filter((f) => !f.includes('/_delta/')).sort();

  const catalog = JSON.parse(fs.readFileSync(inputs.xdefCatalog, 'utf8'));
  const merged = JSON.parse(fs.readFileSync(inputs.xtendView, 'utf8'));

  const ctx = { zeroInputCounts: {} };
  const allFiles = vfs.allFiles;
  for (const dsl of ZERO_INPUT_DSLS) {
    ctx.zeroInputCounts[dsl] = allFiles.filter((f) => f.endsWith(dsl) && f.includes('/_vfs/')).length;
  }

  collectOrmFacts(vfs, ctx);
  collectXbizFacts(vfs, ctx);
  collectFsmFacts(vfs, ctx, fsmFileList);
  collectDictFacts(vfs, ctx);
  collectI18nFacts(vfs, ctx);
  collectAuthFiles(vfs, ctx);
  collectXmetaFacts(vfs, ctx);
  collectViewBindingTokens(vfs, ctx);
  collectP4Facts(merged, ctx);
  collectDerivesCandidates(vfs, ctx);
  // 设计 §3.0 规则 1：溯源字段 origin/layer/file:line 只在 P1 定义一次；P2–P8 仅经 subject
  // 外键引用 —— 组装时剥离 P2–P8 事实上的溯源键（declaredIn 为 SubjectId 外键，保留）。
  const stripProvenance = (facts) => facts.map((f) => {
    const { file, line, origin, layer, ...rest } = f;
    void file; void line; void origin; void layer;
    return rest;
  });
  ctx.dict.dictFacts = stripProvenance(ctx.dict.dictFacts);
  ctx.fsm.stateDomains = stripProvenance(ctx.fsm.stateDomains);
  ctx.fsm.states = stripProvenance(ctx.fsm.states);
  ctx.fsm.transitions = stripProvenance(ctx.fsm.transitions);
  ctx.xbiz.grantFacts = stripProvenance(ctx.xbiz.grantFacts);
  ctx.xmeta.grantFacts = stripProvenance(ctx.xmeta.grantFacts);
  ctx.authFiles.authFacts = stripProvenance(ctx.authFiles.authFacts);
  ctx.authFiles.exposureFacts = stripProvenance(ctx.authFiles.exposureFacts);
  ctx.viewBinding.refEdges = stripProvenance(ctx.viewBinding.refEdges);
  ctx.viewBinding.featEdges = stripProvenance(ctx.viewBinding.featEdges);
  ctx.viewBinding.useFacts = stripProvenance(ctx.viewBinding.useFacts);
  ctx.xbiz.injectEdges = stripProvenance(ctx.xbiz.injectEdges);
  const p8 = buildP8(ctx, catalog, merged, erpCommit, actualErpHead);

  const model = {
    catalogKind: FACT_MODEL_KIND,
    domain: DOMAIN,
    erpCommit,
    erpHeadObserved: actualErpHead,
    erpReadPolicy: 'git-show-committed-content-only',
    inputs: {
      xdefCatalogRunId: catalog.runId,
      xdefCatalogKind: catalog.catalogKind,
      xtendMergedViewRunId: merged.runId,
      xtendMergedViewKind: merged.viewKind,
    },
    subjectIdContract: {
      closedForms: SUBJECT_ID_FORMS,
      validator: 'fail-loud（validateSubjectId / makeSubjectId）',
      entityFormNote: 'Entity 本体无独立 SubjectId 形态（§3.0 十二形态不含裸 entity:<FQCN>）：以声明资源 vfs:<orm vpath> 为 subject，entity(FQCN) 为载荷；return 事实挂 action subject（role=return）',
      foreignKeyRule: 'P2–P8 仅经 subject 外键引用；origin/layer/file:line 由 P1 独占',
    },
    workItem: WORK_ITEM,
    p1: {
      entityDeclarations: ctx.orm.entityDecl,
      fieldDeclarations: [...ctx.orm.fieldFacts, ...ctx.xmeta.fieldFacts].sort(bySubjectLine),
      relationDeclarations: ctx.orm.relationFacts,
      actionDeclarations: ctx.xbiz.actionFacts,
      paramDeclarations: ctx.xbiz.paramFacts,
      returnDeclarations: ctx.xbiz.returnFacts,
      resourceDeclarations: [],
      i18nKeyDeclarations: ctx.i18n.i18nKeyFacts,
    },
    p2: { fieldDomains: ctx.orm.fieldDomains, dictDomains: ctx.dict.dictFacts, stateValueDomains: ctx.fsm.stateDomains },
    p3: {
      resolutionTierPolicy: `all edges resolutionTier='${RESOLUTION_TIER}'; cross-file resolution is WI5 scope`,
      edges: [...ctx.viewBinding.refEdges, ...ctx.xbiz.injectEdges].sort((a, b) => (a.file + a.via + String(a.to)).localeCompare(b.file + b.via + String(b.to))),
      featEdges: ctx.viewBinding.featEdges,
    },
    p4: {
      revisionRef: REVISION_REF_DEFAULT,
      derives: ctx.p4.derives, overrides: ctx.p4.overrides,
      shadows: ctx.p4.shadows, propagates: [],
    },
    p5: {
      channels: P5_CHANNELS,
      useFacts: ctx.viewBinding.useFacts,
      javaAbsenceDeclaration: { status: 'absent', reason: 'Java 七通道扫描归 WI6；本阶段不计 0 命中、不推 CRUD-only' },
    },
    p6: {
      states: ctx.fsm.states, transitions: ctx.fsm.transitions, events: [],
      stateValueTypeMarker: 'stateDomains[].stateValueType / ignoreUnknownTransition',
    },
    p7: {
      enforcementEvidence: AUTH_ENFORCEMENT,
      grants: [...ctx.xbiz.grantFacts, ...ctx.xmeta.grantFacts, ...ctx.authFiles.authFacts.filter((f) => f.kind === 'grant')],
      restricts: ctx.authFiles.authFacts.filter((f) => f.kind === 'restrict'),
      exposures: ctx.authFiles.exposureFacts,
    },
    p8,
  };
  // P1 resource 声明：view.xml 资源面（P5 消费方）
  model.p1.resourceDeclarations = [...vfs.allFiles.filter((f) => f.endsWith('.view.xml') && f.includes('/_vfs/') && !f.includes('/_delta/') && !f.includes('/_gen/')).sort()]
    .map((f) => {
      const vpath = f.slice(f.indexOf('/_vfs/') + 6);
      return { subject: makeSubjectId('vfs', vpath), kind: 'resource', declaredIn: makeSubjectId('vfs', vpath), typeRef: 'view.xml', origin: 'handwritten', layer: 'base', file: vpath, line: 1 };
    });
  model.p8.denominators.p1.resourceViewFiles = model.p1.resourceDeclarations.length;
  model.p8.denominators.p1.total += model.p1.resourceDeclarations.length;

  // 全量 subject 校验（fail-loud 契约执行）
  validateAllSubjects(model);

  const inputBytes = [
    `xdef-catalog:${sha256Hex(fs.readFileSync(inputs.xdefCatalog, 'utf8'))}`,
    `xtend-merged-view:${sha256Hex(fs.readFileSync(inputs.xtendView, 'utf8'))}`,
    `erp-commit:${erpCommit}`,
    `fact-model:${FACT_MODEL_KIND}`,
  ].join('\n');
  model.runId = sha256Hex(inputBytes);
  return model;
}

const bySubjectLine = (a, b) => (a.subject + String(a.line).padStart(6)).localeCompare(b.subject + String(b.line).padStart(6));

function validateAllSubjects(model) {
  const seen = new Set();
  const visit = (facts, group) => {
    for (const f of facts) {
      const s = f.subject;
      if (!s) continue;
      validateSubjectId(s);
      const layer = f.layer ?? '*';
      // (SubjectId, layer) 唯一；同主体多层声明以 declaredIn 区分（如 i18n 同 key 的 en/zh-CN 与 _ 变体）
      const key = `${s}|${layer}|${f.kind ?? ''}|${f.entity ?? ''}|${f.role ?? ''}|${f.declaredIn ?? ''}`;
      if (seen.has(key)) fail(`duplicate P1 fact (SubjectId,layer) identity: ${key}`);
      seen.add(key);
    }
    void group;
  };
  visit(model.p1.entityDeclarations, 'p1');
  visit(model.p1.fieldDeclarations, 'p1');
  visit(model.p1.relationDeclarations, 'p1');
  visit(model.p1.actionDeclarations, 'p1');
  visit(model.p1.paramDeclarations, 'p1');
  visit(model.p1.returnDeclarations, 'p1');
  visit(model.p1.resourceDeclarations, 'p1');
  visit(model.p1.i18nKeyDeclarations, 'p1');
  // P1 返回事实 subject+role 复用 action subject：单独放行（上方 key 含 role 区分）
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
  if (opts.out) assertOutputPathAllowed(opts.out);

  const inputs = {
    xdefCatalog: path.join(VIEW_INPUT_DIR, 'xdef-catalog.json'),
    xtendView: path.join(VIEW_INPUT_DIR, 'xtend-merged-view.json'),
  };
  for (const f of Object.values(inputs)) {
    if (!fs.existsSync(f)) fail(`required WI1/WI2 input missing: ${f}`);
  }
  let model;
  try {
    model = buildFactModel({ erpRoot: opts.erpRoot, schemaRoot: opts.schemaRoot, erpCommit: opts.erpCommit, inputs });
  } catch (err) {
    process.stderr.write(`dsl-fact-model: ${err.message}\n`);
    process.exit(1);
  }

  const groups = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'];
  const summary = Object.fromEntries(groups.map((g) => {
    const d = model.p8.denominators[g];
    return [g, d?.total ?? Object.keys(model[g]).length];
  }));
  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, stableStringify(model) + '\n', 'utf8');
  }
  process.stdout.write(stableStringify({
    ok: true, runId: model.runId, out: opts.out ?? null,
    denominators: model.p8.denominators,
    reconciliation: { align: model.p8.reconciliation.align.length, diverge: model.p8.reconciliation.diverge.map((d) => d.key) },
    notApplicable: model.p8.notApplicable.map((n) => `${n.dsl}=${n.measuredInputs}`),
    unmodeled: model.p8.unmodeled.length,
  }) + '\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    runCli(process.argv);
  } catch (err) {
    process.stderr.write(`dsl-fact-model: ${err.message}\n`);
    process.exit(err.exitCode ?? 1);
  }
}
