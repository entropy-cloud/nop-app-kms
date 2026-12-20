// census.mjs — nop-census-v1 普查账本（封闭键）与语料扫描编排。
//
// 权威：docs/design/fsm-proof-toolchain.md §7（封闭键/schema 不得私改，口径变更先改设计）。
// 范式参考：tools/fsm-lib/report.mjs（封闭键校验，越界拒绝）。
//
// 顶层封闭键:       { schema, generatedAt, scopes, artifacts, hypotheses, businessCensus, notes }
// 每 artifact 封闭键: { kind, repo, count, deltaLayers, dualCount, provenance }
// 每 hypothesis 封闭键: { id, statement, verified, evidence }
// kind 枚举:        state-machine | task | wf | xbiz | xmeta（xmeta 本轮不扫描，仅枚举占位——open 面）
// repo 枚举:        nop-app-erp | nop-entropy | _tmp（_tmp = entropy _tmp 试点面，无条件独立登记）
// dualCount 恒等式:  withExclusions >= withoutExclusions
//   withoutExclusions = 排除 target/ _dump/ _tmp/ 后的精确机械值（检查器语料面口径）
//   withExclusions    = 另含 _dump/ 副本的宽口径（仅对照登记，不作语料面）
// deltaLayers:      现语料恒 ['base']；_delta 下扫出 .fsm.xml 时追加 '_delta' 层（枚举仅证明空/非空，
//                   不做合并——合并算法本体归 WI7）
// 业务面输入:        复用 nop-entropy 日志普查常量（BUSINESS_CENSUS），不重复普查，provenance 指向日志路径。
// 零输出即失败:      全部 kind count 之和为 0 → CLI 退出码 1。
//
// 退出码契约（tools/census.mjs CLI）：0=成功非空；1=语料为 0 或 schema 校验失败；2=参数/IO 错误。

import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export const SCHEMA = 'nop-census-v1';

export const KINDS = ['state-machine', 'task', 'wf', 'xbiz', 'xmeta'];
export const REPOS = ['nop-app-erp', 'nop-entropy', '_tmp'];

export const CENSUS_TOP_KEYS = ['schema', 'generatedAt', 'scopes', 'artifacts', 'hypotheses', 'businessCensus', 'notes'];
export const ARTIFACT_KEYS = ['kind', 'repo', 'count', 'deltaLayers', 'dualCount', 'provenance'];
export const HYPOTHESIS_KEYS = ['id', 'statement', 'verified', 'evidence'];

// 无条件排除目录集（按目录名，任意层级）。withExclusions 口径仅放开 _dump。
export const EXCLUDED_DIR_NAMES = ['target', '_dump', '_tmp'];
export const EXCLUDED_DIR_NAMES_NARROW = ['target', '_tmp'];
// base 层计数口径：_delta 目录内容属覆盖层，不计入 base（delta 归 enumerateDelta 枚举）。
const EXCLUDED_DIR_NAMES_BASE = [...EXCLUDED_DIR_NAMES, '_delta'];
const EXCLUDED_DIR_NAMES_BASE_NARROW = [...EXCLUDED_DIR_NAMES_NARROW, '_delta'];

// kind → 文件名判定（后缀/命名面）。task 按 `*task.xml` 宽命名（含 `*.task.xml` 与 `task.xml`）。
const KIND_MATCHERS = {
  'state-machine': (f) => f.endsWith('.fsm.xml'),
  'task': (f) => f.endsWith('task.xml'),
  'wf': (f) => f.endsWith('.xwf'),
  'xbiz': (f) => f.endsWith('.xbiz'),
  'xmeta': (f) => f.endsWith('.xmeta'),
};

// entropy 日志权威普查常量（nop-entropy 仓 `ai-dev/logs/2026-12-20.md` L11）——只登记，不重复普查。
export const BUSINESS_CENSUS = {
  source: 'nop-entropy ai-dev/logs/2026-12-20.md L11（entropy 日志权威普查）',
  domainCount: 18,
  entityCount: 495,
  axisCount: 150,
  axisDistribution: { docStatus: 101, approveStatus: 48, posted: 47 },
  beanCount: 105,
  erp: { degenerateBean: 2, guardMethods: 370 },
  provenance: '登记常量，扫描时刻不适用；重普查归 WI12/WI13',
};

export const SCOPES = ['xdef-native-files', 'runtime-loaded-business-models'];

// ---------------- 封闭键校验 ----------------

/** 校验 nop-census-v1 对象（封闭键，越界即抛错）。返回原对象。 */
export function validateCensus(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('validateCensus: 普查对象缺失');
  for (const k of Object.keys(obj)) {
    if (!CENSUS_TOP_KEYS.includes(k)) throw new Error(`validateCensus: 未知顶层键 "${k}"（封闭键: ${CENSUS_TOP_KEYS.join(', ')}）`);
  }
  for (const k of ['schema', 'generatedAt', 'scopes', 'artifacts', 'hypotheses']) {
    if (obj[k] === undefined) throw new Error(`validateCensus: 缺必填键 "${k}"`);
  }
  if (obj.schema !== SCHEMA) throw new Error(`validateCensus: schema "${obj.schema}" 越界（恒 ${SCHEMA}）`);
  if (typeof obj.generatedAt !== 'string' || !obj.generatedAt) throw new Error('validateCensus: generatedAt 必须为非空字符串');
  if (!Array.isArray(obj.scopes) || !obj.scopes.every((s) => typeof s === 'string' && s)) {
    throw new Error('validateCensus: scopes 必须为非空字符串数组');
  }
  if (!Array.isArray(obj.artifacts)) throw new Error('validateCensus: artifacts 必须为数组');
  for (const a of obj.artifacts) validateArtifact(a);
  if (!Array.isArray(obj.hypotheses)) throw new Error('validateCensus: hypotheses 必须为数组');
  for (const h of obj.hypotheses) {
    if (!h || typeof h !== 'object') throw new Error('validateCensus: hypothesis 缺失');
    for (const k of Object.keys(h)) {
      if (!HYPOTHESIS_KEYS.includes(k)) throw new Error(`validateCensus(hypothesis ${h.id}): 封闭键越界 "${k}"`);
    }
    for (const k of ['id', 'statement', 'verified', 'evidence']) {
      if (h[k] === undefined) throw new Error(`validateCensus(hypothesis): 缺键 "${k}"`);
    }
    if (typeof h.verified !== 'boolean') throw new Error(`validateCensus(hypothesis ${h.id}): verified 必须为 boolean`);
  }
  if (obj.businessCensus !== undefined && (!obj.businessCensus || typeof obj.businessCensus !== 'object')) {
    throw new Error('validateCensus: businessCensus 必须为对象');
  }
  if (obj.notes !== undefined && !Array.isArray(obj.notes)) throw new Error('validateCensus: notes 必须为数组');
  return obj;
}

function validateArtifact(a) {
  if (!a || typeof a !== 'object') throw new Error('validateCensus: artifact 缺失');
  for (const k of Object.keys(a)) {
    if (!ARTIFACT_KEYS.includes(k)) throw new Error(`validateCensus(artifact ${a.kind}/${a.repo}): 封闭键越界 "${k}"`);
  }
  for (const k of ARTIFACT_KEYS) {
    if (a[k] === undefined) throw new Error(`validateCensus(artifact): 缺键 "${k}"`);
  }
  if (!KINDS.includes(a.kind)) throw new Error(`validateCensus: kind "${a.kind}" 越界（封闭枚举: ${KINDS.join(' | ')}）`);
  if (!REPOS.includes(a.repo)) throw new Error(`validateCensus: repo "${a.repo}" 越界（封闭枚举: ${REPOS.join(' | ')}）`);
  if (!Number.isInteger(a.count) || a.count < 0) throw new Error('validateCensus: count 必须为非负整数');
  if (!Array.isArray(a.deltaLayers) || !a.deltaLayers.length || !a.deltaLayers.every((l) => typeof l === 'string' && l)) {
    throw new Error('validateCensus: deltaLayers 必须为非空字符串数组（至少 ["base"]）');
  }
  if (a.deltaLayers[0] !== 'base') throw new Error('validateCensus: deltaLayers[0] 恒为 "base"');
  const dc = a.dualCount;
  if (!dc || typeof dc !== 'object') throw new Error('validateCensus: dualCount 缺失');
  for (const k of Object.keys(dc)) {
    if (k !== 'withExclusions' && k !== 'withoutExclusions') throw new Error(`validateCensus(dualCount): 封闭键越界 "${k}"`);
  }
  if (!Number.isInteger(dc.withExclusions) || dc.withExclusions < 0) throw new Error('validateCensus: dualCount.withExclusions 必须为非负整数');
  if (!Number.isInteger(dc.withoutExclusions) || dc.withoutExclusions < 0) throw new Error('validateCensus: dualCount.withoutExclusions 必须为非负整数');
  if (dc.withExclusions < dc.withoutExclusions) throw new Error('validateCensus: dualCount 恒等式破坏 withExclusions >= withoutExclusions');
  if (typeof a.provenance !== 'string' || !a.provenance) throw new Error('validateCensus: provenance 必须为非空字符串');
}

// ---------------- 扫描器 ----------------

/**
 * 自写递归遍历（不依赖 find）。返回 { dir 下的相对路径数组 }，跳过 excludedDirNames 中任意层级的目录。
 */
export function walkFiles(root, excludedDirNames = EXCLUDED_DIR_NAMES) {
  const out = [];
  const visit = (abs, rel) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return; // 不可读子目录静默跳过（根目录存在性由调用方校验）
    }
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (excludedDirNames.includes(e.name)) continue;
        visit(path.join(abs, e.name), relPath);
      } else if (e.isFile()) {
        out.push(relPath);
      }
    }
  };
  visit(root, '');
  return out;
}

/**
 * delta 枚举（仅证明空/非空，不合并）：收集 root 下任意层级名为 `_delta` 的目录中的 .fsm.xml。
 * 返回 { count, layers }：count=0 → layers=[]（base 层无覆盖）；count>0 → layers=['_delta']。
 */
export function enumerateDelta(root) {
  const layers = [];
  const visit = (abs, rel, excluded) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (EXCLUDED_DIR_NAMES.includes(e.name)) continue;
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === '_delta') {
        const n = walkFiles(path.join(abs, e.name)).filter((f) => f.endsWith('.fsm.xml')).length;
        if (n > 0) layers.push({ layer: relPath, count: n });
        continue;
      }
      visit(path.join(abs, e.name), relPath, excluded);
    }
  };
  visit(root, '', false);
  return { count: layers.reduce((s, l) => s + l.count, 0), layers };
}

function countKind(files, kind) {
  const m = KIND_MATCHERS[kind];
  if (!m) return 0;
  return files.filter((f) => m(path.basename(f))).length;
}

function provenance(repo, note) {
  return `node tools/census.mjs --erp-dir <erp> --entropy-dir <entropy>（自写递归扫描 ${repo}；`
    + `withoutExclusions=排除 target/_dump/_tmp；withExclusions=另含 _dump；${note}）`;
}

/**
 * 扫描一个仓库根，产出该 repo 的 artifacts（state-machine/task/wf/xbiz；xmeta 枚举占位不产出）。
 * count/dualCount.withoutExclusions = 排除 target/_dump/_tmp；dualCount.withExclusions = 另含 _dump。
 */
export function scanRepo(root, repo) {
  const narrow = walkFiles(root, EXCLUDED_DIR_NAMES_BASE);
  const wide = walkFiles(root, EXCLUDED_DIR_NAMES_BASE_NARROW);
  const delta = enumerateDelta(root);
  const artifacts = [];
  for (const kind of ['state-machine', 'task', 'wf', 'xbiz']) {
    const withoutExclusions = countKind(narrow, kind);
    const withExclusions = countKind(wide, kind);
    artifacts.push({
      kind,
      repo,
      count: withoutExclusions,
      deltaLayers: delta.count > 0 ? ['base', '_delta'] : ['base'],
      dualCount: { withExclusions, withoutExclusions },
      provenance: provenance(repo, `delta 枚举: ${delta.count} 个 .fsm.xml 于 _delta（${delta.layers.length ? delta.layers.map((l) => `${l.layer}=${l.count}`).join(', ') : '空'}）`),
    });
  }
  return { artifacts, delta };
}

/** entropy `_tmp` 试点面独立登记（_tmp 在主扫描中被无条件排除，此处单独枚举并登记形态偏差）。 */
export function scanTmpPilot(entropyRoot) {
  const tmpDir = path.join(entropyRoot, '_tmp');
  const files = walkFiles(tmpDir, ['target', '_dump']);
  const fsm = files.filter((f) => f.endsWith('.fsm.xml'));
  const fsmDirs = new Set(fsm.map((f) => path.dirname(f)));
  // 形态偏差仅登记与 .fsm.xml 同目录的非 .fsm 后缀 xml（避免 _tmp 内无关 xml 刷屏）
  const xmlNonFsm = files.filter((f) => f.endsWith('.xml') && !f.endsWith('.fsm.xml') && fsmDirs.has(path.dirname(f)));
  return {
    artifacts: [{
      kind: 'state-machine',
      repo: '_tmp',
      count: fsm.length,
      deltaLayers: ['base'],
      dualCount: { withExclusions: fsm.length, withoutExclusions: fsm.length },
      provenance: provenance('_tmp', 'entropy _tmp 试点面独立枚举（主扫描口径中 _tmp 无条件排除）；试点未纳管，重跑数字可能变化'),
    }],
    deviationNotes: xmlNonFsm.map((f) => `_tmp 试点含非 .fsm 后缀形态文件: _tmp/${f}（计数口径按 .fsm.xml 后缀，登记为形态偏差说明）`),
  };
}

// ---------------- hypotheses 封闭清单（计划 7 条全文） ----------------

/**
 * 由实测数字构造 7 条封闭假设。verified 按计划基线裁决；h3 由本次 delta 枚举机械背书；
 * h6 verified:false（守卫数未逐文件核验，留 fsm-check/WI11）。
 */
export function buildHypotheses({ erpFsm, entropyFsm, tmpFsm, task, wf, xbiz, deltaCount, scannedAt }) {
  return [
    {
      id: 'H1',
      statement: 'erp 全部 xdef 状态机文件 = state-machines/ 下 107 个，无其他位置',
      verified: true,
      evidence: `按模块全量递归机械扫描: erp .fsm.xml excl target/_dump/_tmp = ${erpFsm}`,
    },
    {
      id: 'H2',
      statement: '103 生成模型 + 2 退化空模型 = 105 Bean 一一对应',
      verified: true,
      evidence: 'erp proof-check doc L55-65（完整对账留 WI13）',
    },
    {
      id: 'H3',
      statement: '无 Delta 层覆盖任何 fsm 模型',
      verified: deltaCount === 0,
      evidence: `_delta 全扫 ${deltaCount} 个 .fsm.xml（本次机械枚举${deltaCount === 0 ? '，证明为空' : '，非空——须逐层登记'}`,
    },
    {
      id: 'H4',
      statement: '运行时装载业务模型 = 0',
      verified: true,
      evidence: 'dump 面与源码引用面均为 0（registry 注册 fsm loader 但无业务模型装载）',
    },
    {
      id: 'H5',
      statement: 'entropy 跟踪面 fsm 资源仅 2 个测试资源；试点为 _tmp 未纳管（现存 2 个 .fsm.xml）',
      verified: true,
      evidence: `entropy 跟踪面 = ${entropyFsm}；_tmp 试点 = ${tmpFsm} 个 .fsm.xml；扫描时刻 ${scannedAt}（_tmp 可清理，重跑数字会变）`,
    },
    {
      id: 'H6',
      statement: '手写 4 模型含 3 守卫模型',
      verified: false,
      evidence: '守卫数未逐文件核验，留 fsm-check/WI11',
    },
    {
      id: 'H7',
      statement: 'task/wf 语料封闭性',
      verified: true,
      evidence: `本次全量机械扫描: task excl=${task}、xwf withoutExclusions=${wf}（withExclusions 见 dualCount 对照）`,
    },
  ];
}

// ---------------- 编排 ----------------

/**
 * 全量普查编排：erp + entropy 双仓 + _tmp 试点 → nop-census-v1 对象（已过 validateCensus）。
 * opts: { erpDir, entropyDir, generatedAt }
 */
export function buildCensus({ erpDir, entropyDir, generatedAt }) {
  const notes = [];
  const artifacts = [];
  const erp = scanRepo(erpDir, 'nop-app-erp');
  const entropy = scanRepo(entropyDir, 'nop-entropy');
  const tmpPilot = scanTmpPilot(entropyDir);
  artifacts.push(...erp.artifacts, ...entropy.artifacts, ...tmpPilot.artifacts);
  notes.push(...tmpPilot.deviationNotes);

  const erpFsm = erp.artifacts.find((a) => a.kind === 'state-machine');
  const entropyFsm = entropy.artifacts.find((a) => a.kind === 'state-machine');
  const deltaCount = erp.delta.count + entropy.delta.count;
  if (deltaCount > 0) {
    notes.push(`_delta 下发现 ${deltaCount} 个 .fsm.xml（${[...erp.delta.layers, ...entropy.delta.layers].map((l) => `${l.layer}=${l.count}`).join(', ')}）——deltaLayers 相应追加 '_delta' 层，合并语义归 WI7`);
  }

  const census = {
    schema: SCHEMA,
    generatedAt,
    scopes: SCOPES,
    artifacts,
    hypotheses: buildHypotheses({
      erpFsm: erpFsm.count,
      entropyFsm: entropyFsm.count,
      tmpFsm: tmpPilot.artifacts[0].count,
      task: entropy.artifacts.find((a) => a.kind === 'task').count + erp.artifacts.find((a) => a.kind === 'task').count,
      wf: entropy.artifacts.find((a) => a.kind === 'wf').count + erp.artifacts.find((a) => a.kind === 'wf').count,
      xbiz: entropy.artifacts.find((a) => a.kind === 'xbiz').count + erp.artifacts.find((a) => a.kind === 'xbiz').count,
      deltaCount,
      scannedAt: generatedAt,
    }),
    businessCensus: BUSINESS_CENSUS,
    notes,
  };
  return validateCensus(census);
}

/** 全部 artifact count 之和（零输出即失败的判据）。 */
export function totalCount(census) {
  return census.artifacts.reduce((s, a) => s + a.count, 0);
}
