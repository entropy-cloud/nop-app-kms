#!/usr/bin/env node
// freedom-ledger.mjs — 自由度账本内核：声明 fixed/free/watched、变化归类、三条规则执行、覆盖完备性。
//
// 权威：docs/design/knowledge-surface-epistemics.md §7（自由度账本）与 §4（信封字段面）。
// 本模块只实现机制，不登记任何工具的类别；具体声明在 tools/freedom-ledgers/<tool>.json。
// 零依赖（仅内置模块），无工具特定分支。
//
// ---------------- 匹配文法（JSON Pointer 模式） ----------------
// - Pattern 以 "/" 开头（"/" 表示根），段以 "/" 分隔。
// - "*" 恰好匹配一个 pointer 段；不支持 "**"（整段或内嵌都不允许）。
// - 支持 RFC 6901 转义 "~0"（"~"）与 "~1"（"/"），比较前反转义；其它 "~x" 非法。
// - 默认精确匹配：pattern 段数 = pointer 段数，逐段相等或 pattern 段为 "*"。
// - 维度声明 subtree: true 时改为前缀匹配：pattern 段数 ≤ pointer 段数，前 pattern 段逐段匹配。
// - 归属：所有匹配维度中段数最多者胜；段数相同且多于一个 → 抛 "ambiguous dimension"。
//
// ---------------- 变化归类与配对 ----------------
// - 比较范围：before/after 必须是同一输入（同一模型集、同一旗标、同一配置）的两次产出；
//   跨输入比较（模型数变化、--extended 开关等）不属于本机制，由调用方保证。
// - 对象逐键递归；某侧缺失 → 在该 pointer 记一条 added/removed（整棵子树一条，不逐叶）。
// - 同一 pointer 两侧类型不同 → 一条 changed（不再深入）。
// - 四通道数组（/checks、/facts、/signals、/judgments）按 pairKeys 配对：元素键值相同者成组，
//   组内按 canonicalJson 排序后按序配对；多出的元素记 added/removed。
// - pointer 用元素在 after（removed 用 before）中的下标。
// - 任一元素缺键字段 → 整个通道数组回退下标配对，并在 notes 记 "index-pairing:<channel>"。
// - 非通道数组（如 assumptions、derivedFrom 的元素）按下标配对。
//
// ---------------- watched 的 carrier 判定 ----------------
// carrier 形如 "<facts|signals>:<kind|*>"：取变化所属数组元素的 subject（无则 undefined），
// candidates = after 通道中 kind 匹配且（subject 定义时）subject 相等的条目；满足 iff
// candidates 中存在 id 不在 before 中，或同 id 的 canonicalJson 与 before 不同（确有新/变信息）。
// 残余风险：嵌套 pointer 的 subject 提取是就近推断（取通道数组下标段）；跨 subject 汇总类
// 事实不满足 carrier，需要声明方额外提供可归因的 fact。

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** 三组自由度（owner doc §7 的封闭集）。 */
export const GROUPS = Object.freeze(['fixed', 'free', 'watched']);

const PAIR_CHANNELS = ['checks', 'facts', 'signals', 'judgments'];
const DEFAULT_PAIR_KEYS = {
  checks: ['subject', 'id'],
  facts: ['id'],
  signals: ['id'],
  judgments: ['id'],
};

const encoder = new TextEncoder();

/** UTF-8 字节序比较（与 knowledge-report §4.3 一致，避免 UTF-16 码元序）。 */
function compareUtf8(a, b) {
  const ab = encoder.encode(String(a));
  const bb = encoder.encode(String(b));
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i++) if (ab[i] !== bb[i]) return ab[i] - bb[i];
  return ab.length - bb.length;
}

/** 规范 JSON：对象键按 UTF-8 字节序、无空白。仅用于配对/内容比较，不写盘。 */
function canonicalJson(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error(`canonicalJson: 非有限数字不可序列化（${value}）`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (t === 'object') {
    const keys = Object.keys(value).sort(compareUtf8);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  throw new Error(`canonicalJson: ${t} 不是 JSON 值`);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertPlainObject(value, where) {
  if (!isPlainObject(value)) throw new Error(`${where}: 必须是对象`);
}

function assertNonEmptyString(value, where) {
  if (typeof value !== 'string' || !value) throw new Error(`${where}: 必须是非空字符串`);
}

function assertClosedKeys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new Error(`${where}: 封闭键越界 "${k}"`);
  }
}

/** RFC 6901 段转义。 */
function escapeSegment(segment) {
  return String(segment).replace(/~/g, '~0').replace(/\//g, '~1');
}

/** RFC 6901 段反转义；非法 "~x" 抛错。 */
function unescapeSegment(segment, where) {
  let out = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch !== '~') {
      out += ch;
      continue;
    }
    const next = segment[i + 1];
    if (next === '0') out += '~';
    else if (next === '1') out += '/';
    else throw new Error(`${where}: 非法 RFC 6901 转义 "~${next ?? ''}"`);
    i++;
  }
  return out;
}

/** 解析 pattern 为未转义段数组；校验文法并拒绝 "**"。 */
function parsePattern(match, where) {
  if (typeof match !== 'string' || !match.startsWith('/')) {
    throw new Error(`${where}: match 必须以 "/" 开头（得到 ${JSON.stringify(match)}）`);
  }
  if (match === '/') return [];
  return match.split('/').slice(1).map((segment) => {
    if (!segment) throw new Error(`${where}: match 不允许空段（"${match}"）`);
    if (segment === '*') return '*';
    if (segment.includes('*')) {
      throw new Error(`${where}: 通配符只允许整段 "*"（不支持 "**" 或内嵌 "*"）: "${segment}"`);
    }
    return unescapeSegment(segment, where);
  });
}

/** 解析 pointer 为未转义段数组。 */
function pointerSegments(pointer) {
  if (typeof pointer !== 'string' || (pointer !== '' && !pointer.startsWith('/'))) {
    throw new Error(`pointer: 非法 JSON Pointer ${JSON.stringify(pointer)}`);
  }
  if (pointer === '') return [];
  return pointer.split('/').slice(1).map((segment) => unescapeSegment(segment, `pointer ${pointer}`));
}

function patternMatches(patternSegments, pointerSegs, subtree) {
  if (subtree ? patternSegments.length > pointerSegs.length : patternSegments.length !== pointerSegs.length) {
    return false;
  }
  for (let i = 0; i < patternSegments.length; i++) {
    if (patternSegments[i] !== '*' && patternSegments[i] !== pointerSegs[i]) return false;
  }
  return true;
}

/** 最具体匹配维度；同段数多命中即歧义。 */
function matchDimension(ledger, pointer) {
  const pointerSegs = pointerSegments(pointer);
  let best = [];
  let bestLength = -1;
  for (const dim of ledger.dimensions) {
    const patternSegments = parsePattern(dim.match, `dimension ${dim.id}`);
    if (!patternMatches(patternSegments, pointerSegs, dim.subtree)) continue;
    if (patternSegments.length > bestLength) {
      best = [dim];
      bestLength = patternSegments.length;
    } else if (patternSegments.length === bestLength) {
      best.push(dim);
    }
  }
  if (best.length > 1) {
    throw new Error(`ambiguous dimension: ${pointer} matched by ${best.map((d) => d.id).join(', ')}`);
  }
  return best[0];
}

function parseCarrier(carrier, where) {
  if (typeof carrier !== 'string') throw new Error(`${where}: carrier 必须是字符串`);
  const idx = carrier.indexOf(':');
  if (idx < 0) throw new Error(`${where}: carrier 必须形如 <facts|signals>:<kind|*>（得到 "${carrier}"）`);
  const channel = carrier.slice(0, idx);
  const kind = carrier.slice(idx + 1);
  if (channel !== 'facts' && channel !== 'signals') {
    throw new Error(`${where}: carrier 通道必须是 facts 或 signals（得到 "${channel}"）`);
  }
  if (!kind) throw new Error(`${where}: carrier kind 不得为空（用 "*" 表示任意 kind）`);
  return { channel, kind };
}

/**
 * 定义一个自由度账本（冻结对象）。
 *
 * spec: { tool, artifact, ownerDoc?, pairKeys?, dimensions: [{ id, group, match, subtree?,
 *         carrier?, rationale? }] }
 * - tool/artifact 非空；dimensions 非空；id 唯一非空；group ∈ GROUPS。
 * - match 文法见模块头；同一（未转义）段序列不得重复声明。
 * - 存在 fixed 维度时 ownerDoc 必填非空。
 * - watched 必须带 carrier；carrier 只允许出现在 watched 维度上。
 * - pairKeys 可选，封闭键 checks/facts/signals/judgments；值为非空且唯一的字段名数组；
 *   缺省 checks: ['subject','id']，其余 ['id']。
 */
export function defineLedger(spec = {}) {
  assertPlainObject(spec, 'defineLedger');
  assertClosedKeys(spec, ['tool', 'artifact', 'ownerDoc', 'pairKeys', 'dimensions'], 'defineLedger');
  assertNonEmptyString(spec.tool, 'defineLedger.tool');
  assertNonEmptyString(spec.artifact, 'defineLedger.artifact');
  if (spec.ownerDoc !== undefined) assertNonEmptyString(spec.ownerDoc, 'defineLedger.ownerDoc');
  if (!Array.isArray(spec.dimensions) || spec.dimensions.length === 0) {
    throw new Error('defineLedger.dimensions: 必须是非空数组');
  }

  const pairKeys = {};
  if (spec.pairKeys !== undefined) {
    assertPlainObject(spec.pairKeys, 'defineLedger.pairKeys');
    assertClosedKeys(spec.pairKeys, PAIR_CHANNELS, 'defineLedger.pairKeys');
  }
  for (const channel of PAIR_CHANNELS) {
    const raw = spec.pairKeys?.[channel] ?? DEFAULT_PAIR_KEYS[channel];
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error(`defineLedger.pairKeys.${channel}: 必须是非空数组`);
    }
    const seen = new Set();
    for (const field of raw) {
      assertNonEmptyString(field, `defineLedger.pairKeys.${channel}`);
      if (seen.has(field)) throw new Error(`defineLedger.pairKeys.${channel}: 字段重复 "${field}"`);
      seen.add(field);
    }
    pairKeys[channel] = Object.freeze([...raw]);
  }

  const ids = new Set();
  const matchKeys = new Set();
  const dimensions = spec.dimensions.map((dim, index) => {
    const where = `defineLedger.dimensions[${index}]`;
    assertPlainObject(dim, where);
    assertClosedKeys(dim, ['id', 'group', 'match', 'subtree', 'carrier', 'rationale'], where);
    assertNonEmptyString(dim.id, `${where}.id`);
    if (ids.has(dim.id)) throw new Error(`${where}: 维度 id 重复 "${dim.id}"`);
    ids.add(dim.id);
    if (!GROUPS.includes(dim.group)) {
      throw new Error(`${where}: group "${dim.group}" 越界（${GROUPS.join(' | ')}）`);
    }
    const patternSegments = parsePattern(dim.match, `${where}.match`);
    const matchKey = patternSegments.join('\u0000');
    if (matchKeys.has(matchKey)) throw new Error(`${where}: match 重复 "${dim.match}"`);
    matchKeys.add(matchKey);
    if (dim.subtree !== undefined && typeof dim.subtree !== 'boolean') {
      throw new Error(`${where}.subtree: 必须是布尔`);
    }
    if (dim.carrier !== undefined) {
      parseCarrier(dim.carrier, `${where}.carrier`);
      if (dim.group !== 'watched') throw new Error(`${where}.carrier: 只允许出现在 watched 维度上`);
    }
    if (dim.group === 'watched' && dim.carrier === undefined) {
      throw new Error(`${where}: watched 维度必须声明 carrier`);
    }
    if (dim.rationale !== undefined) assertNonEmptyString(dim.rationale, `${where}.rationale`);
    const out = { id: dim.id, group: dim.group, match: dim.match, subtree: dim.subtree === true };
    if (dim.carrier !== undefined) out.carrier = dim.carrier;
    if (dim.rationale !== undefined) out.rationale = dim.rationale;
    return Object.freeze(out);
  });

  const hasFixed = dimensions.some((d) => d.group === 'fixed');
  if (hasFixed && spec.ownerDoc === undefined) {
    throw new Error('defineLedger.ownerDoc: 存在 fixed 维度时必填');
  }
  const ledger = {
    tool: spec.tool,
    artifact: spec.artifact,
    pairKeys: Object.freeze(pairKeys),
    dimensions: Object.freeze(dimensions),
  };
  if (spec.ownerDoc !== undefined) ledger.ownerDoc = spec.ownerDoc;
  return Object.freeze(ledger);
}

/**
 * 枚举 artifact 的全部叶子 pointer（数组用下标段，键按 RFC 6901 转义）。
 * 空对象/空数组也是叶子（容器本身需要被声明）。
 */
function* leafPointers(value, pointer) {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      yield pointer;
      return;
    }
    for (let i = 0; i < value.length; i++) yield* leafPointers(value[i], `${pointer}/${i}`);
    return;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareUtf8);
    if (keys.length === 0) {
      yield pointer;
      return;
    }
    for (const key of keys) yield* leafPointers(value[key], `${pointer}/${escapeSegment(key)}`);
    return;
  }
  yield pointer;
}

/**
 * 覆盖完备性：artifact 的每个叶子 pointer 必须至少匹配一个维度。
 * 容器维度只有 subtree: true 才能覆盖子孙；歧义由 matchDimension 抛错。
 * 未覆盖即抛错（第一个未覆盖 pointer，按稳定遍历顺序）。
 */
export function assertCovered(ledger, artifact) {
  assertPlainObject(ledger, 'assertCovered(ledger)');
  if (!Array.isArray(ledger.dimensions)) throw new Error('assertCovered(ledger): dimensions 必须是数组');
  for (const pointer of leafPointers(artifact, '')) {
    if (!matchDimension(ledger, pointer)) throw new Error(`uncovered pointer: ${pointer || '/'}`);
  }
  return true;
}

/**
 * 归类 before/after 的差异。
 * 返回 { changes: [{pointer, kind, before, after, dimension}], undeclared: [pointer], notes: [string] }。
 * dimension 是归属维度的 id；未匹配任何维度时为 undefined（进入 undeclared）。
 */
export function classifyChange(ledger, before, after) {
  assertPlainObject(ledger, 'classifyChange(ledger)');
  if (!isPlainObject(ledger.pairKeys)) throw new Error('classifyChange(ledger): pairKeys 缺失');
  const changes = [];
  const notes = new Set();

  const record = (pointer, kind, b, a) => {
    const dim = matchDimension(ledger, pointer);
    changes.push({ pointer, kind, before: b, after: a, dimension: dim?.id });
  };

  const walkIndexArray = (bArr, aArr, pointer) => {
    const n = Math.max(bArr.length, aArr.length);
    for (let i = 0; i < n; i++) walk(bArr[i], aArr[i], `${pointer}/${i}`);
  };

  const walkChannelArray = (bArr, aArr, pointer, channel) => {
    const keyFields = ledger.pairKeys[channel];
    const keyOf = (element) => {
      if (!isPlainObject(element)) return undefined;
      const values = [];
      for (const field of keyFields) {
        if (!Object.prototype.hasOwnProperty.call(element, field)) return undefined;
        values.push(element[field]);
      }
      return canonicalJson(values);
    };
    const bKeys = bArr.map(keyOf);
    const aKeys = aArr.map(keyOf);
    if ([...bKeys, ...aKeys].some((key) => key === undefined)) {
      notes.add(`index-pairing:${channel}`);
      walkIndexArray(bArr, aArr, pointer);
      return;
    }
    const groups = new Map();
    const groupOf = (key) => {
      if (!groups.has(key)) groups.set(key, { before: [], after: [] });
      return groups.get(key);
    };
    bKeys.forEach((key, i) => groupOf(key).before.push(i));
    aKeys.forEach((key, i) => groupOf(key).after.push(i));
    const byCanonical = (arr) => (i, j) => compareUtf8(canonicalJson(arr[i]), canonicalJson(arr[j]));
    const pairOfAfter = new Map();
    const pairedBefore = new Set();
    for (const group of groups.values()) {
      group.before.sort(byCanonical(bArr));
      group.after.sort(byCanonical(aArr));
      const n = Math.min(group.before.length, group.after.length);
      for (let t = 0; t < n; t++) {
        pairOfAfter.set(group.after[t], group.before[t]);
        pairedBefore.add(group.before[t]);
      }
    }
    aArr.forEach((element, i) => {
      const bIndex = pairOfAfter.get(i);
      if (bIndex === undefined) record(`${pointer}/${i}`, 'added', undefined, element);
      else walk(bArr[bIndex], element, `${pointer}/${i}`);
    });
    bArr.forEach((element, i) => {
      if (!pairedBefore.has(i)) record(`${pointer}/${i}`, 'removed', element, undefined);
    });
  };

  const walk = (b, a, pointer, channel = null) => {
    if (b === undefined) {
      record(pointer, 'added', undefined, a);
      return;
    }
    if (a === undefined) {
      record(pointer, 'removed', b, undefined);
      return;
    }
    if (isPlainObject(b) && isPlainObject(a)) {
      const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].sort(compareUtf8);
      for (const key of keys) {
        const child = `${pointer}/${escapeSegment(key)}`;
        const childChannel = pointer === '' && PAIR_CHANNELS.includes(key) ? key : null;
        walk(b[key], a[key], child, childChannel);
      }
      return;
    }
    if (Array.isArray(b) && Array.isArray(a)) {
      if (channel) walkChannelArray(b, a, pointer, channel);
      else walkIndexArray(b, a, pointer);
      return;
    }
    if (canonicalJson(b) !== canonicalJson(a)) record(pointer, 'changed', b, a);
  };

  walk(before, after, '');
  return {
    changes,
    undeclared: changes.filter((c) => c.dimension === undefined).map((c) => c.pointer),
    notes: [...notes].sort(compareUtf8),
  };
}

/** 取变化所属通道数组元素（嵌套 pointer 就近取第一个下标段）。 */
function changeSubject(change, before, after) {
  const segs = pointerSegments(change.pointer);
  if (segs.length < 2 || !['facts', 'signals'].includes(segs[0])) return undefined;
  const index = Number(segs[1]);
  if (!Number.isInteger(index) || index < 0) return undefined;
  const channel = segs[0];
  const wholeElement = segs.length === 2;
  const source = wholeElement && change.kind === 'removed' ? before : after;
  let element = source?.[channel]?.[index];
  if (!isPlainObject(element) && change.kind === 'removed') element = before?.[channel]?.[index];
  return isPlainObject(element) ? element.subject : undefined;
}

/**
 * carrier 判定（owner doc §7：watched 的变化必须出现在 facts/signals 中）。
 * carrier: "<facts|signals>:<kind|*>"；返回 boolean。
 */
export function carrierSatisfied(carrier, before, after, change) {
  const { channel, kind } = parseCarrier(carrier, 'carrierSatisfied');
  if (!change || typeof change.pointer !== 'string') {
    throw new Error('carrierSatisfied: change 必须带 pointer');
  }
  const subject = changeSubject(change, before ?? {}, after ?? {});
  const beforeEntries = Array.isArray(before?.[channel]) ? before[channel] : [];
  const afterEntries = Array.isArray(after?.[channel]) ? after[channel] : [];
  const beforeById = new Map();
  for (const entry of beforeEntries) {
    if (isPlainObject(entry) && typeof entry.id === 'string') beforeById.set(entry.id, entry);
  }
  for (const entry of afterEntries) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
    if (kind !== '*' && entry.kind !== kind) continue;
    if (subject !== undefined && entry.subject !== subject) continue;
    const previous = beforeById.get(entry.id);
    if (!previous) return true; // 新 id
    if (canonicalJson(previous) !== canonicalJson(entry)) return true; // 同 id 内容变化
  }
  return false;
}

/**
 * 执行 owner doc §7 的三条规则。
 * enforceChange(ledger, { before, after, changedDocs = [], exitBefore, exitAfter })
 * → { ok, violations }（violations 稳定排序）。
 * - 未声明变化 → undeclared:<pointer>
 * - fixed 变化且 ownerDoc ∉ changedDocs → fixed-needs-owner-doc:<pointer>
 * - free 变化且 exitBefore !== exitAfter（两者都给出时）→ free-flipped-gate:<pointer> (<a>→<b>)
 * - watched 变化且 carrier 不满足 → watched-not-visible:<pointer> (carrier <carrier>)
 */
export function enforceChange(ledger, options = {}) {
  assertPlainObject(options, 'enforceChange(options)');
  if (!Object.prototype.hasOwnProperty.call(options, 'before')
      || !Object.prototype.hasOwnProperty.call(options, 'after')) {
    throw new Error('enforceChange: before 与 after 必填');
  }
  const rawDocs = options.changedDocs ?? [];
  const changedDocs = rawDocs instanceof Set ? rawDocs : new Set(rawDocs);
  if (!(changedDocs instanceof Set) || [...changedDocs].some((doc) => typeof doc !== 'string')) {
    throw new Error('enforceChange.changedDocs: 必须是字符串数组');
  }
  for (const key of ['exitBefore', 'exitAfter']) {
    const value = options[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error(`enforceChange.${key}: 必须是有限数字`);
    }
  }
  const { changes } = classifyChange(ledger, options.before, options.after);
  const dimensions = new Map(ledger.dimensions.map((d) => [d.id, d]));
  const violations = [];
  for (const change of changes) {
    const dim = change.dimension ? dimensions.get(change.dimension) : undefined;
    if (!dim) {
      violations.push(`undeclared:${change.pointer}`);
      continue;
    }
    if (dim.group === 'fixed') {
      if (!ledger.ownerDoc || !changedDocs.has(ledger.ownerDoc)) {
        violations.push(`fixed-needs-owner-doc:${change.pointer}`);
      }
    } else if (dim.group === 'free') {
      if (options.exitBefore !== undefined && options.exitAfter !== undefined
          && options.exitBefore !== options.exitAfter) {
        violations.push(`free-flipped-gate:${change.pointer} (${options.exitBefore}→${options.exitAfter})`);
      }
    } else if (dim.group === 'watched') {
      if (!carrierSatisfied(dim.carrier, options.before, options.after, change)) {
        violations.push(`watched-not-visible:${change.pointer} (carrier ${dim.carrier})`);
      }
    }
  }
  violations.sort(compareUtf8);
  return { ok: violations.length === 0, violations };
}

/** 稳定文本：一行一条违规（UTF-8 字节序排序），无违规返回空串。 */
export function formatViolations(violations) {
  if (!Array.isArray(violations) || violations.some((v) => typeof v !== 'string')) {
    throw new Error('formatViolations: 必须是字符串数组');
  }
  return [...violations].sort(compareUtf8).map((v) => `- ${v}`).join('\n');
}

// ---------------- CLI ----------------

const USAGE = '用法: node freedom-ledger.mjs --ledger <file> --before <json> --after <json> '
  + '[--changed-docs a,b] [--exit-before N --exit-after N]\n'
  + '       node freedom-ledger.mjs --ledger <file> --list';

function usageError(message) {
  console.error(`freedom-ledger: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

async function readJsonFile(file, label) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    console.error(`freedom-ledger: 无法读取 ${label} ${file}: ${e.message}`);
    process.exit(2);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    console.error(`freedom-ledger: JSON 解析失败 (${label} ${file}): ${e.message}`);
    process.exit(2);
  }
}

async function cli() {
  const argv = process.argv.slice(2);
  const opts = {};
  const take = (i, name) => {
    if (i + 1 >= argv.length) usageError(`${name} 需要一个参数`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--ledger') {
      opts.ledger = take(i, arg);
      i++;
    } else if (arg === '--before') {
      opts.before = take(i, arg);
      i++;
    } else if (arg === '--after') {
      opts.after = take(i, arg);
      i++;
    } else if (arg === '--changed-docs') {
      opts.changedDocs = take(i, arg).split(',').map((s) => s.trim()).filter(Boolean);
      i++;
    } else if (arg === '--exit-before' || arg === '--exit-after') {
      const raw = take(i, arg);
      const value = Number(raw);
      if (!Number.isInteger(value)) usageError(`${arg} 需要整数（得到 "${raw}"）`);
      opts[arg === '--exit-before' ? 'exitBefore' : 'exitAfter'] = value;
      i++;
    } else if (arg === '--list') {
      opts.list = true;
    } else {
      usageError(`未知参数 "${arg}"`);
    }
  }
  if (!opts.ledger) usageError('缺少 --ledger');
  let ledger;
  try {
    ledger = defineLedger(await readJsonFile(opts.ledger, 'ledger'));
  } catch (e) {
    console.error(`freedom-ledger: 账本声明非法: ${e.message}`);
    process.exit(2);
  }
  if (opts.list) {
    console.log('id\tgroup\tmatch\tmode\tcarrier');
    for (const dim of ledger.dimensions) {
      console.log([dim.id, dim.group, dim.match, dim.subtree ? 'subtree' : 'exact', dim.carrier ?? '-'].join('\t'));
    }
    process.exit(0);
  }
  if (!opts.before || !opts.after) usageError('缺少 --before 或 --after');
  const before = await readJsonFile(opts.before, 'before');
  const after = await readJsonFile(opts.after, 'after');
  let result;
  try {
    result = enforceChange(ledger, {
      before,
      after,
      changedDocs: opts.changedDocs ?? [],
      exitBefore: opts.exitBefore,
      exitAfter: opts.exitAfter,
    });
  } catch (e) {
    console.error(`freedom-ledger: ${e.message}`);
    process.exit(2);
  }
  if (result.ok) process.exit(0);
  console.log(formatViolations(result.violations));
  process.exit(1);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isMain) await cli();
