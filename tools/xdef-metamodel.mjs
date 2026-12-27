/**
 * xdef-metamodel.mjs — 权威 xdef 元模型加载器与 std domain 注册表（只读，确定性）。
 *
 * 复用 ./xml-loose.mjs 的 loose XML 解析，对 entropy `_vfs/nop/schema/` 下 117 个权威
 * `.xdef` 全量加载，产出封闭键集、键排序、无时钟戳的 XDefinition / XDefNode 元模型与
 * std domain 分类目录。只读 entropy 与 analyzed/；输出仅落允许的输出面，
 * `--out` 含 `analyzed` 路径段时拒绝（exit 2，零写入）。
 *
 * 边界（M1-WI1）：不实现 x:extends/x:override/_delta 合并（WI2），不实现 P1–P8 绑定（WI3）；
 * xdef:transform / xdef:transformer-class / xdef:parser-class / x:post-parse / x:config
 * 标 UNMODELED(platform-java-extension)；x:validated / x:dump 仅登记为 pre-merge fast-path hint；
 * 未登记的 domain 标 UNMODELED(unknown-std-domain)，不猜型。
 *
 * CLI:
 *   node xdef-metamodel.mjs --schema-root <dir> --out <file>
 *   node xdef-metamodel.mjs --std-domains [--schema-root <dir>]
 *
 * 零依赖，Node >= 25。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseXmlLoose } from './xml-loose.mjs';

export const UNMODELED_PLATFORM_JAVA_EXTENSION = 'UNMODELED(platform-java-extension)';
export const UNMODELED_UNKNOWN_STD_DOMAIN = 'UNMODELED(unknown-std-domain)';
export const DOMAIN_CATEGORIES = Object.freeze(['primitive', 'enum', 'xpl', 'struct', 'custom']);

const EXCLUDED_DIR_SEGMENTS = new Set(['_dump', '_tmp', 'target']);

// 权威 XDefinition 根属性（xdef.xdef:27-40）
export const XDEFINITION_ROOT_ATTRS = Object.freeze([
  'xdef:allow-unknown-std-domain',
  'xdef:base',
  'xdef:bean-package',
  'xdef:check-ns',
  'xdef:default-extends',
  'xdef:model-name-prop',
  'xdef:model-version-prop',
  'xdef:parse-for-html',
  'xdef:parse-keep-comment',
  'xdef:parser-class',
  'xdef:prop-ns',
  'xdef:transform',
  'xdef:transformer-class',
  'xdef:version',
]);

// 权威 XDefNode 片段关键属性（xdef.xdef:56-76）
export const XDEF_NODE_META_ATTRS = Object.freeze([
  'xdef:allow-multiple', 'xdef:body-type', 'xdef:default-override', 'xdef:deprecated',
  'xdef:id', 'xdef:internal', 'xdef:key-attr', 'xdef:mandatory', 'xdef:name',
  'xdef:order-attr', 'xdef:ref', 'xdef:ref-resolved', 'xdef:support-extends',
  'xdef:unique-attr', 'xdef:unknown-attr', 'xdef:value',
  'xdef:bean-body-prop', 'xdef:bean-body-type', 'xdef:bean-child-name',
  'xdef:bean-class', 'xdef:bean-comment-prop', 'xdef:bean-extends-type',
  'xdef:bean-implements-types', 'xdef:bean-package', 'xdef:bean-prop',
  'xdef:bean-ref-prop', 'xdef:bean-sub-type-prop', 'xdef:bean-tag-prop',
  'xdef:bean-unknown-attrs-prop', 'xdef:bean-unknown-children-prop',
  'xdef:bean-value-prop',
]);

export const PLATFORM_JAVA_EXTENSION_KEYS = Object.freeze([
  'xdef:transform', 'xdef:transformer-class', 'xdef:parser-class', 'x:post-parse', 'x:config',
]);
export const PRE_MERGE_FAST_PATH_HINTS = Object.freeze(['x:validated', 'x:dump']);

const XDEF_ROOT_ATTR_SET = new Set(XDEFINITION_ROOT_ATTRS);
const XDEF_NODE_META_SET = new Set(XDEF_NODE_META_ATTRS);
const PLATFORM_EXT_SET = new Set(PLATFORM_JAVA_EXTENSION_KEYS);
// 片段命名元属性（与「被定义 XDefNode 的属性规格」同名时按双角色分别登记）
const DEFINE_OWN_META = new Set([
  'xdef-meta:name', 'xdef-meta:ref', 'xdef-meta:unique-attr', 'xdef:bean-package',
  ...XDEF_NODE_META_ATTRS, 'xdef-meta:value',
]);

// 被定义 XDefNode 的元属性键：在 define 节点上它们的值描述该节点自身的元属性类型规格，
// 不是被定义模型的 XML 属性，不计入 std domain 使用面。

// XDefNode 元属性中，值本身是 std domain / def-type 规格的键
const XDEF_NODE_DOMAIN_SPEC_META = new Set(['xdef:value', 'xdef:unknown-attr', 'xdef:id']);
const NON_DOMAIN_META_ATTRS = new Set([
  ...XDEFINITION_ROOT_ATTRS, 'xdef:transformer-class', 'xdef:parser-class',
  'xdef:bean-class', 'xdsl:schema',
]);
// -------- std domain 注册表（源自 XDefConstants / StdDomainRegistry / XplStdDomainHandlers / StdDataType） --------

// primitive: StdDataType.java:52-138 + string 别名 text
export const PRIMITIVE_DOMAINS = Object.freeze([
  'any', 'boolean', 'char', 'byte', 'short', 'int', 'long', 'float', 'double',
  'decimal', 'bigint', 'string', 'date', 'datetime', 'timestamp', 'time',
  'duration', 'map', 'list', 'file', 'files', 'point', 'geometry', 'bytes',
  'void', 'null', 'unknown', 'never', 'text',
]);

// enum: EnumStdDomainHandler / DictStdDomainHandler
export const ENUM_DOMAINS = Object.freeze(['enum', 'dict']);

// xpl: XplStdDomainHandlers + StdDomainRegistry:152-173
export const XPL_DOMAINS = Object.freeze([
  'xpl', 'xpl-predicate', 'xpl-text', 'xpl-xml', 'xpl-html', 'xpl-node',
  'xpl-sql', 'xpl-xjson', 'xpl-fn', 'eval-code', 'report-expr', 't-report-expr',
  'expr', 's-expr', 't-expr', 'xt-expr', 'xt-value', 'flags-expr',
  'peek-match-rule', 'prompt-syntax', 'vue-node',
]);

// struct: 结构化/集合/序列化域
export const STRUCT_DOMAINS = Object.freeze([
  'json', 'json-map', 'xml', 'xml-body', 'xjson', 'xjson-list', 'xjson-map', 'xjson-node',
  'csv-set', 'csv-list', 'multi-csv-set', 'tag-set', 'word-set', 'prop-name-set',
  'string-map', 'int-list', 'generic-type-list', 'std-sql-type-list', 'v-path-list',
  'class-name-set', 'file-list', 'filter-bean', 'slot-scope', 'field-selection',
  'int-range', 'long-range', 'form-layout',
]);

// custom: SimpleStdDomainHandlers / CustomStringStdDomainHandler 命名格式域
export const CUSTOM_DOMAINS = Object.freeze([
  'v-path', 'full-path', 'name-or-v-path', 'xdef-ref', 'xml-name', 'var-name',
  'prop-name', 'prop-path', 'bean-name', 'java-name', 'class-name', 'package-name',
  'conf-name', 'token-name', 'ns-name', 'file-type', 'file-path', 'file',
  'url', 'email', 'generic-type', 'def-type', 'std-type', 'std-data-type',
  'std-domain', 'std-sql-type', 'method-ref', 'value-mapper', 'regex',
  'xpath', 'jpath', 'xdef-attr', 'boolFlag', 'boolean-or-number',
  'boolean-or-string', 'int-or-string', 'number', 'sql-obj', 'sql-order-by',
  'int-size', 'long-size', 'double-pt', 'double-deg', 'double-percent',
  'base64-bytes', 'encoded-bytes', 'cell-pos', 'cell-range',
  'nop-module-id', 'nop-module-name',
]);

const DOMAIN_OWNER = new Map();
for (const [category, list] of [
  ['primitive', PRIMITIVE_DOMAINS], ['enum', ENUM_DOMAINS],
  ['xpl', XPL_DOMAINS], ['struct', STRUCT_DOMAINS], ['custom', CUSTOM_DOMAINS],
]) {
  for (const name of list) DOMAIN_OWNER.set(name, category);
}

export const STD_DOMAIN_REGISTRY = Object.freeze(
  Object.fromEntries([...DOMAIN_OWNER.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, category]) => [name, { category }])),
);

/** 分类单个类型/域声明串；未知域标 UNMODELED(unknown-std-domain)，绝不猜型。 */
export function classifyStdDomain(rawSpec) {
  const raw = String(rawSpec ?? '').trim();
  if (!raw) return { raw, token: '', category: null, disposition: 'NOT-A-DOMAIN', options: null };
  const effective = raw.replace(/^[~!&#]+/, '');
  if (effective.startsWith('@attr:')) return { raw, token: effective, category: null, disposition: 'NOT-A-DOMAIN', options: null };
  const eq = effective.indexOf('=');
  const base = (eq >= 0 ? effective.slice(0, eq) : effective).trim();
  const options = eq >= 0 ? effective.slice(eq + 1) : null;
  const colon = base.indexOf(':');
  const token = colon >= 0 ? base.slice(0, colon) : base;
  if (token === 'enum' || token === 'dict') {
    return { raw, token, category: 'enum', disposition: 'MODELED', options: colon >= 0 ? base.slice(colon + 1) : options };
  }
  if (DOMAIN_OWNER.has(token)) {
    return { raw, token, category: DOMAIN_OWNER.get(token), disposition: 'MODELED', options };
  }
  if (raw.endsWith('-string')) {
    // StdDomainRegistry.getStdDomainHandler: 后缀 -string 回落到 string
    return { raw, token, category: 'custom', disposition: 'MODELED', options };
  }
  return { raw, token, category: null, disposition: UNMODELED_UNKNOWN_STD_DOMAIN, options };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}
const stableStringify = (value) => JSON.stringify(canonical(value));
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** 输出路径安全门禁：任何路径段等于 analyzed 均拒绝（exit 2，零写入）。 */
export function assertOutputPathAllowed(outPath) {
  const segments = String(outPath ?? '').replace(/\\/g, '/').split('/');
  if (segments.includes('analyzed')) {
    throw Object.assign(new Error(`output path refused: contains 'analyzed' segment: ${outPath}`), { exitCode: 2 });
  }
}

/** 递归枚举权威 .xdef，排除 _dump/_tmp/target；按相对 VFS 路径排序。 */
export function enumerateAuthorityXdefs(schemaRoot) {
  const root = path.resolve(schemaRoot);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw Object.assign(new Error(`schema root not found: ${root}`), { exitCode: 2 });
  }
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIR_SEGMENTS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith('.xdef')) {
        found.push(path.join(dir, entry.name));
      }
    }
  };
  walk(root);
  return found.sort((a, b) => path.relative(root, a).localeCompare(path.relative(root, b)));
}

const sortedAttrMap = (node) => Object.fromEntries([...node.attrs].sort(([a], [b]) => a.localeCompare(b)));
const sourceLocation = (sourcePath, node, rootRel) => ({
  file: `${rootRel}:${node.line ?? 1}`, line: node.line ?? 1, sourcePath,
});

function collectUnmodeled(attrs, elements) {
  const unmodeled = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (PLATFORM_EXT_SET.has(k)) unmodeled.push({ key: k, reason: UNMODELED_PLATFORM_JAVA_EXTENSION, value: v });
  }
  for (const child of elements) {
    if (PLATFORM_EXT_SET.has(child.tag)) {
      unmodeled.push({ key: child.tag, reason: UNMODELED_PLATFORM_JAVA_EXTENSION, value: child.texts().trim(), line: child.line ?? 1 });
    }
  }
  return unmodeled.sort((a, b) => a.key.localeCompare(b.key) || (a.line ?? 0) - (b.line ?? 0));
}
const collectFastPathHints = (attrs) => PRE_MERGE_FAST_PATH_HINTS
  .filter((k) => Object.hasOwn(attrs, k))
  .map((k) => ({ key: k, value: attrs[k], role: 'pre-merge-fast-path-hint-only' }));

function buildXDefNode(node, rootRel, sourcePath, domainUses, unmodeledAll, hintsAll, isDefineNode) {
  const attrs = sortedAttrMap(node);
  const elements = node.elements();
  const loc = `${rootRel}:${node.line ?? 1}`;
  const unmodeled = collectUnmodeled(attrs, elements);
  const hints = collectFastPathHints(attrs);
  if (unmodeled.length) unmodeledAll.push(...unmodeled.map((u) => ({ ...u, file: loc })));
  if (hints.length) hintsAll.push(...hints.map((h) => ({ ...h, file: loc })));

  const metaAttrs = {};
  const declaredAttrs = {};
  const recordAttr = (k, v) => {
    const classified = classifyStdDomain(v);
    declaredAttrs[k] = classified;
    domainUses.push({ ...classified, file: loc, attr: k, nodeTag: node.tag });
  };
  for (const [k, v] of Object.entries(attrs)) {
    if (isDefineNode) {
      // <xdef:define> / <xdef-meta:define> 的片段标识键；其余 xdef:* / xdef-meta:* 是被定义 XDefNode 的属性规格
      if (DEFINE_OWN_META.has(k)) {
        metaAttrs[k] = v;
      } else if (k.startsWith('xdef:') || k.startsWith('xdef-meta:')) {
        recordAttr(k, v);
      }
    } else if (XDEF_NODE_META_SET.has(k) || k.startsWith('xdef-meta:')) {
      metaAttrs[k] = v;
    } else if (!k.startsWith('x:') && !k.startsWith('xmlns') && k !== 'x:schema' && !NON_DOMAIN_META_ATTRS.has(k)) {
      recordAttr(k, v);
    }
  }

  const defines = [];
  const refs = [];
  const children = [];
  let valueSpec = null;
  for (const child of elements) {
    if (child.tag === 'xdef:define' || child.tag === 'xdef-meta:define') {
      const name = child.tag === 'xdef-meta:define'
        ? child.attr('xdef-meta:name')
        : child.attr('xdef:name');
      if (name) {
        defines.push({
          name: String(name).replace(/^[~!]/, ''),
          node: buildXDefNode(child, rootRel, sourcePath, domainUses, unmodeledAll, hintsAll, true),
        });
      }
      continue;
    }
    if (child.tag === 'xdef:meta' || child.tag === 'xdef:def-type' || child.tag === 'xdef:prop') continue;
    const ref = child.attr('xdef:ref') ?? child.attr('xdef-meta:ref');
    if (ref) refs.push({ tag: child.tag, ref, ...sourceLocation(sourcePath, child, rootRel) });
    children.push(buildXDefNode(child, rootRel, sourcePath, domainUses, unmodeledAll, hintsAll, false));
  }
  const bodyText = node.texts().trim();
  if (bodyText && elements.length === 0) valueSpec = classifyStdDomain(bodyText);

  return {
    tag: node.tag,
    ...sourceLocation(sourcePath, node, rootRel),
    metaAttrs,
    attrs: declaredAttrs,
    valueSpec,
    defines,
    refs,
    children,
    unmodeled,
    preMergeFastPathHints: hints,
  };
}

/** 加载单个权威 xdef 文件为封闭键集 XDefinition。 */
export function loadXDefinition(filePath, schemaRoot) {
  const root = path.resolve(schemaRoot);
  const rootRel = path.relative(root, filePath).split(path.sep).join('/');
  const doc = parseXmlLoose(fs.readFileSync(filePath, 'utf8'), { loose: true, onDuplicate: () => {} });
  const attrs = sortedAttrMap(doc);
  const domainUses = [];
  const unmodeledAll = [];
  const hintsAll = [];

  const rootAttrs = {};
  const parseOptions = {};
  const otherRootAttrs = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (XDEF_ROOT_ATTR_SET.has(k)) rootAttrs[k] = v;
    else if (k.startsWith('xdef:') || k.startsWith('x:') || k.startsWith('xdef-meta:')) parseOptions[k] = v;
    else if (!k.startsWith('xmlns') && k !== 'x:schema' && !k.startsWith('xsi:')) otherRootAttrs[k] = v;
  }

  const defTree = buildXDefNode(doc, rootRel, rootRel, domainUses, unmodeledAll, hintsAll, false);
  const defines = {};
  for (const d of defTree.defines) defines[d.name] = d.node;
  for (const c of defTree.children) for (const d of c.defines) defines[d.name] = d.node;

  return {
    schema: attrs['x:schema'] ?? attrs['xdsl:schema'] ?? null,
    sourcePath: rootRel,
    rootTag: doc.tag,
    file: `${rootRel}:${doc.line ?? 1}`,
    rootAttrs,
    parseOptions,
    otherRootAttrs,
    defines,
    refs: defTree.refs,
    nodes: defTree.children,
    unmodeled: defTree.unmodeled,
    preMergeFastPathHints: defTree.preMergeFastPathHints,
    stdDomainUses: domainUses,
  };
}

/** 从权威 xdef 集合汇总 std domain 分类与未知域。 */
export function buildStdDomainCatalog(definitions, registry = STD_DOMAIN_REGISTRY) {
  const byCategory = Object.fromEntries(DOMAIN_CATEGORIES.map((c) => [c, []]));
  for (const [name, info] of Object.entries(registry)) byCategory[info.category].push(name);
  for (const list of Object.values(byCategory)) list.sort((a, b) => a.localeCompare(b));

  const declaredInAuthority = new Map();
  const unknown = new Map();
  for (const def of definitions) {
    for (const use of def.stdDomainUses) {
      if (use.disposition === UNMODELED_UNKNOWN_STD_DOMAIN) {
        const key = use.token || use.raw;
        if (!unknown.has(key)) unknown.set(key, { token: key, disposition: UNMODELED_UNKNOWN_STD_DOMAIN, occurrences: [] });
        unknown.get(key).occurrences.push({ file: use.file, sourcePath: def.sourcePath, attr: use.attr, raw: use.raw });
      } else {
        if (!declaredInAuthority.has(use.token)) declaredInAuthority.set(use.token, { token: use.token, category: use.category, count: 0 });
        declaredInAuthority.get(use.token).count++;
      }
    }
  }
  return {
    categories: [...DOMAIN_CATEGORIES],
    registry: canonical(registry),
    byCategory,
    declaredInAuthority: Object.fromEntries([...declaredInAuthority.entries()].sort(([a], [b]) => a.localeCompare(b))),
    unknown: Object.fromEntries([...unknown.entries()].sort(([a], [b]) => a.localeCompare(b))),
    unknownCount: unknown.size,
    unmodeledPolicy: UNMODELED_UNKNOWN_STD_DOMAIN,
  };
}

/** 加载整个权威 schema 根，产出确定性 catalog。 */
export function loadAuthorityCatalog(schemaRoot, { exclude = [] } = {}) {
  const files = enumerateAuthorityXdefs(schemaRoot)
    .filter((f) => !exclude.includes(path.relative(path.resolve(schemaRoot), f).split(path.sep).join('/')));
  const definitions = [];
  const parseErrors = [];
  for (const filePath of files) {
    try {
      definitions.push(loadXDefinition(filePath, schemaRoot));
    } catch (err) {
      parseErrors.push({ sourcePath: path.relative(path.resolve(schemaRoot), filePath).split(path.sep).join('/'), error: err.message });
    }
  }
  definitions.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));

  const rootAttrCounts = {};
  const unmodeled = [];
  const preMergeFastPathHints = [];
  for (const def of definitions) {
    for (const k of Object.keys(def.rootAttrs)) rootAttrCounts[k] = (rootAttrCounts[k] ?? 0) + 1;
    unmodeled.push(...def.unmodeled);
    preMergeFastPathHints.push(...def.preMergeFastPathHints);
  }
  const stdDomains = buildStdDomainCatalog(definitions);
  const contentHash = sha256(stableStringify({ definitions, parseErrors, stdDomains }));

  return {
    catalogKind: 'xdef-metamodel-catalog-v1',
    domain: 'dsl-semantic-analysis',
    workItem: 'M1-WI1',
    schemaRoot: 'entropy:nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema',
    expectedFileCount: 117,
    fileCount: files.length,
    loadedCount: definitions.length,
    parseErrorCount: parseErrors.length,
    parseErrors,
    runId: contentHash,
    xdefinitionRootAttrs: [...XDEFINITION_ROOT_ATTRS],
    xdefNodeMetaAttrs: [...XDEF_NODE_META_ATTRS],
    rootAttrCounts: canonical(rootAttrCounts),
    unmodeledPolicy: {
      platformJavaExtension: UNMODELED_PLATFORM_JAVA_EXTENSION,
      keys: [...PLATFORM_JAVA_EXTENSION_KEYS],
    },
    unmodeled,
    preMergeFastPathHints: {
      keys: [...PRE_MERGE_FAST_PATH_HINTS],
      policy: 'registered-only-no-merge-logic',
      occurrences: preMergeFastPathHints,
    },
    stdDomains: {
      ...stdDomains,
      declaredInAuthorityCount: Object.keys(stdDomains.declaredInAuthority).length,
    },
    definitions,
  };
}

const DEFAULT_SCHEMA_ROOT = '/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema';

function parseArgs(argv) {
  const opts = { schemaRoot: DEFAULT_SCHEMA_ROOT, out: null, stdDomains: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--schema-root') opts.schemaRoot = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--std-domains') opts.stdDomains = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw Object.assign(new Error(`unknown option: ${a}`), { exitCode: 2 });
  }
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write('usage: node tools/xdef-metamodel.mjs [--schema-root <dir>] [--out <file> | --std-domains]\n');
    return 0;
  }
  if (opts.out) assertOutputPathAllowed(opts.out);
  const catalog = loadAuthorityCatalog(opts.schemaRoot);
  const ok = catalog.loadedCount === catalog.expectedFileCount && catalog.parseErrorCount === 0 ? 0 : 1;
  if (opts.stdDomains) {
    const s = catalog.stdDomains;
    process.stdout.write(`${stableStringify({
      runId: catalog.runId,
      fileCount: catalog.fileCount,
      parseErrorCount: catalog.parseErrorCount,
      categories: s.categories,
      counts: Object.fromEntries(s.categories.map((c) => [c, s.byCategory[c].length])),
      declaredInAuthorityCount: Object.keys(s.declaredInAuthority).length,
      unknownCount: s.unknownCount,
      unknown: s.unknown,
    })}\n`);
    return ok;
  }
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, `${stableStringify(catalog)}\n`, 'utf8');
  }
  process.stdout.write(`${stableStringify({
    loadedCount: catalog.loadedCount,
    expectedFileCount: catalog.expectedFileCount,
    parseErrorCount: catalog.parseErrorCount,
    runId: catalog.runId,
    ...(opts.out ? { out: opts.out } : {}),
  })}\n`);
  return ok;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[xdef-metamodel] ${err.message}\n`);
    process.exitCode = err.exitCode ?? 1;
  }
}
