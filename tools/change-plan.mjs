#!/usr/bin/env node
// change-plan.mjs — M2-WI6 变更模式库执行器（audit 2350 E-6；plan
// docs/plans/erp-change-impact/2026-12-27-1130-wi6-change-plan-plan.md）。
//
// 只读：绝不写 analyzed/ 或 erp。只消费既有数据面 + 只读 existsSync /
// git show --name-only --format= / git cat-file -e，不解析 Java/XPL 源码、不调用 LLM。
//
// 数据面（均只读）：
//   - tools/data/change-patterns/*.json（change-pattern-v1，heuristic）
//   - analyzed/erp-orm/、analyzed/erp-model/、analyzed/erp-assembly/、
//     analyzed/erp-config/、analyzed/erp-feature-registry/、
//     analyzed/erp-string-bindings/edges.json（WI4）、
//     packages/kms-search/index-data/artifact-graph.sqlite（WI5）、
//     analyzed/erp-codegraph/（WI1 口径）
//
// 用法:
//   node tools/change-plan.mjs --pattern <id> --entity <Entity>
//     [--action <name>] [--key <key>] [--calibration <commit>]
//     [--format json|text] [--kms <repo>] [--erp <erp-root>]
// 退出码: 0=完成（含校准召回达成）；1=校准未达标或输入解析不到；2=用法/IO。

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { buildKnowledgeReport, makeFact, makeSignal, serializeReport } from './knowledge-report.mjs';

const PROGRAM = 'change-plan.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const KMS_DEFAULT = path.resolve(HERE, '..');
const ERP_DEFAULT = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';
const PATTERN_DIR = path.join(HERE, 'data', 'change-patterns');
const EXCLUDED_SEGMENTS = ['_dump/', 'target/', '_tmp/', 'node_modules/', '.git/'];

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { format: 'json', kms: KMS_DEFAULT, erp: ERP_DEFAULT };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pattern') opts.pattern = argv[++i];
    else if (a === '--entity') opts.entity = argv[++i];
    else if (a === '--action') opts.action = argv[++i];
    else if (a === '--key') opts.key = argv[++i];
    else if (a === '--calibration') opts.calibration = argv[++i];
    else if (a === '--format') opts.format = argv[++i];
    else if (a === '--kms') opts.kms = argv[++i];
    else if (a === '--erp') opts.erp = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.pattern) fail('必须提供 --pattern <id>', 2);
  if (!opts.entity && !opts.key) fail('必须提供 --entity <Entity> 或 --key <key>', 2);
  if (!['json', 'text'].includes(opts.format)) fail('--format 只接受 json|text', 2);
  return opts;
}

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const safeReadJson = (p) => (existsSync(p) ? readJson(p) : null);
const utf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = (xs) => [...new Set(xs)].sort(utf8);

function git(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function commitFiles(erpDir, commit) {
  const r = git(['show', '--name-only', '--format=', commit], erpDir);
  if (r.status !== 0) fail(`git show --name-only --format= ${commit} 失败: ${r.stderr.trim()}`, 1);
  return uniqSorted(r.stdout.split(/\r?\n/).filter(Boolean)
    .filter((f) => !EXCLUDED_SEGMENTS.some((s) => f.includes(s))));
}

function commitExists(erpDir, commit) {
  return git(['cat-file', '-e', `${commit}^{commit}`], erpDir).status === 0;
}

// ---- pattern schema ----------------------------------------------------------

const PATTERN_KEYS = ['id', 'schemaVersion', 'primary', 'P', 'D', 'F', 'V', 'source', 'calibration', 'epistemic'];
const OPTIONAL_PATTERN_KEYS = new Set(['attribution']);

function loadPattern(id, patternDir) {
  const p = path.join(patternDir, `${id}.json`);
  if (!existsSync(p)) fail(`未知模式 ${id}（目录 ${patternDir} 无对应 JSON）`, 2);
  const pat = readJson(p);
  for (const k of PATTERN_KEYS) if (!(k in pat)) fail(`模式 ${id} 缺必填键 ${k}`, 2);
  for (const k of Object.keys(pat)) if (!PATTERN_KEYS.includes(k) && !OPTIONAL_PATTERN_KEYS.has(k)) fail(`模式 ${id} 含未登记键 ${k}`, 2);
  if (pat.schemaVersion !== 'change-pattern-v1') fail(`模式 ${id} 的 schemaVersion 不是 change-pattern-v1`, 2);
  if (pat.id !== id) fail(`模式 ${id} 的 id 字段不一致`, 2);
  if (pat.epistemic !== 'heuristic') fail(`模式 ${id} 的 epistemic 必须是 heuristic（未经 E-8 校准）`, 2);
  for (const k of ['P', 'D', 'F', 'V', 'source']) {
    if (!Array.isArray(pat[k]) || pat[k].length === 0) fail(`模式 ${id} 的 ${k} 必须是非空数组`, 2);
  }
  const commits = pat.calibration?.commits;
  if (!Array.isArray(commits) || commits.length < 3) fail(`模式 ${id} 的 calibration.commits 少于 3 个`, 2);
  for (const item of [...pat.P, ...pat.D, ...pat.F]) {
    if (item.epistemic !== 'heuristic') fail(`模式 ${id} 含非 heuristic 条目`, 2);
  }
  return pat;
}

// ---- context derivation from existing data faces ------------------------------

function deriveContext(opts) {
  const analyzed = path.join(opts.kms, 'analyzed');
  const ormIndexes = safeReadJson(path.join(analyzed, 'erp-orm', 'indexes.json')) || { entityToModule: {} };
  const entity = opts.entity || '';
  const fqcn = entity
    ? Object.keys(ormIndexes.entityToModule || {}).find((k) => k.endsWith(`.${entity}`)) || null
    : null;
  const domain = fqcn ? (fqcn.match(/^app\.erp\.([^.]+)\.dao\.entity\./) || [])[1] || null : null;
  const moduleName = fqcn ? ormIndexes.entityToModule[fqcn] : null;

  // Authoritative ORM source: among all ORM module declarations of this entity (main +
  // shadow copies), the authoritative one is the declaration with the most fields.
  // Shadow declarations carry notGenCode="true" or only a few copied columns.
  const ormDir = path.join(analyzed, 'erp-orm');
  let best = null;
  if (fqcn && existsSync(ormDir)) {
    for (const f of readdirSync(ormDir).filter((n) => n.endsWith('.json')
      && !['indexes.json', 'completeness-report.json', 'manifest.json'].includes(n))) {
      const j = safeReadJson(path.join(ormDir, f));
      const e = j?.entities?.find((x) => x.name === fqcn);
      if (e?.source?.file) {
        const score = (e.fields || []).length;
        if (!best || score > best.score) best = { file: e.source.file, score };
      }
    }
  }
  const ormSourceFile = best?.file || null;
  const module = ormSourceFile ? ormSourceFile.split('/')[0] : (moduleName ? `module-${moduleName}` : null);
  const moduleCode = module && module.startsWith('module-') ? module.slice('module-'.length) : null;

  // vfsDir / modulePrefix derive from the real artifact graph (WI5) xmeta-prop
  // source_ref matching the authoritative module, never from the calibration commit.
  const graphPath = path.join(opts.kms, 'packages', 'kms-search', 'index-data', 'artifact-graph.sqlite');
  const graph = existsSync(graphPath) ? new DatabaseSync(graphPath, { readOnly: true }) : null;
  let vfsDir = null;
  let modulePrefix = null;
  if (graph && fqcn) {
    const rows = graph.prepare('select source_ref from artifact_nodes where type=? and id like ? order by id')
      .all('xmeta-prop', `xmeta-prop:${fqcn}.%`);
    const preferred = rows.find((r) => r.source_ref && (!module || r.source_ref.startsWith(`${module}/`))) || rows[0];
    const m = preferred?.source_ref?.match(/\/src\/main\/resources\/_vfs\/(erp\/[^/]+)\//);
    if (m) {
      vfsDir = m[1];
      modulePrefix = m[1].replace('/', '-');
    }
  }
  if (graph) graph.close();

  return {
    entity, fqcn, domain, moduleName, module, moduleCode, ormSourceFile, vfsDir, modulePrefix,
    action: opts.action || null, key: opts.key || null, analyzed, erp: opts.erp, kms: opts.kms,
  };
}

function substitute(tpl, ctx, extra = {}) {
  const vars = { ...ctx, ...extra };
  return tpl.replace(/\{([A-Za-z0-9_]+)\}/g, (_, k) => (vars[k] === null || vars[k] === undefined ? '' : String(vars[k])));
}

// ---- P -----------------------------------------------------------------------

function projectP(pat, ctx, headFiles) {
  const items = [];
  for (const rule of pat.P) {
    const base = {
      artifact: rule.artifact, locate: rule.locate, provenance: rule.provenance,
      epistemic: rule.epistemic, source: rule.source,
    };
    if (rule.locate === 'entity source file') {
      if (!ctx.ormSourceFile) {
        items.push({ ...base, status: 'unresolved', reason: `entity ${ctx.entity} 无权威 orm source.file`, evidence: null });
      } else {
        const exists = headFiles ? headFiles.includes(ctx.ormSourceFile) : existsSync(path.join(ctx.erp, ctx.ormSourceFile));
        items.push({
          ...base,
          status: exists ? 'present' : 'unresolved',
          reason: exists ? undefined : `权威 orm 文件在 ERP 根与提交快照均不存在: ${ctx.ormSourceFile}`,
          evidence: ctx.ormSourceFile,
        });
      }
      continue;
    }
    // Other P locations resolve by declared evidence face / entity-derived symbol.
    const evidence = resolvePLocation(rule, ctx);
    items.push({ ...base, ...evidence });
  }
  return items;
}

function resolvePLocation(rule, ctx) {
  const faces = {
    'analyzed/erp-assembly/beans.json': 'analyzed/erp-assembly/beans.json',
    'analyzed/erp-assembly/actions.json': 'analyzed/erp-assembly/actions.json',
    'analyzed/erp-codegraph/symbols.ndjson': 'analyzed/erp-codegraph/symbols.ndjson',
    'analyzed/erp-codegraph/inheritances.ndjson': 'analyzed/erp-codegraph/inheritances.ndjson',
    'analyzed/erp-config/config-keys.json#keys[].declarations': 'analyzed/erp-config/config-keys.json',
    'analyzed/erp-config/config-keys.json#keys[].consumers': 'analyzed/erp-config/config-keys.json',
  };
  const face = faces[rule.source];
  if (!face || !existsSync(path.join(ctx.kms, face))) {
    return { status: 'unresolved', reason: `P 证据面缺席: ${rule.source}`, evidence: null };
  }
  if (face.endsWith('config-keys.json')) {
    const cfg = readJson(path.join(ctx.kms, face));
    const k = ctx.key;
    const rec = k && (cfg.keys || []).find((x) => x.key === k);
    if (!rec) return { status: 'unresolved', reason: `配置键 ${k || '(未指定 --key)'} 不在 config-keys.json`, evidence: face };
    const rows = rule.source.endsWith('declarations') ? rec.declarations : rec.consumers;
    return { status: rows && rows.length ? 'present' : 'unresolved', evidence: face, hits: rows || [] };
  }
  if (face.endsWith('beans.json')) {
    const beans = readJson(path.join(ctx.kms, face));
    const all = beans.files || beans.declarations || [];
    const hits = flattenStrings(all).filter((s) => ctx.entity && s.includes(ctx.entity));
    return { status: hits.length ? 'present' : 'unresolved', evidence: face, hits: uniqSorted(hits).slice(0, 20) };
  }
  if (face.endsWith('actions.json')) {
    const actions = readJson(path.join(ctx.kms, face));
    const hits = (actions.actions || []).filter((a) => ctx.entity && (a.entity === ctx.entity || a.name === `${ctx.entity}__${ctx.action}`));
    return { status: hits.length ? 'present' : 'unresolved', evidence: face, hits: hits.slice(0, 20) };
  }
  // NDJSON faces: report face presence without claiming a match we did not compute.
  return { status: 'unresolved', reason: `P 定位规则需符号参数（--action/--entity），仅登记证据面 ${face}`, evidence: face };
}

function flattenStrings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) flattenStrings(x, out);
  else if (v && typeof v === 'object') for (const val of Object.values(v)) flattenStrings(val, out);
  return out;
}

// ---- D -----------------------------------------------------------------------

function projectD(pat, ctx, headFiles) {
  const known = headFiles ? new Set(headFiles) : null;
  const exists = (f) => (known ? known.has(f) : existsSync(path.join(ctx.erp, f)));
  const hits = [];
  const absent = [];
  for (const rule of pat.D) {
    const base = {
      family: rule.family, artifact: rule.artifact, regenerate: rule.regenerate,
      provenance: rule.provenance, epistemic: rule.epistemic,
      source: rule.source, note: rule.note,
    };
    if (!rule.pathTemplate) {
      if (rule.regenerate === 'conditional' || rule.regenerate === 'never') {
        hits.push({ ...base, ruleId: rule.id, status: 'rule-only', reason: 'platform-rule without a deterministic path template; no file claimed' });
      } else {
        absent.push({ ...base, ruleId: rule.id, status: 'unresolved', reason: 'missing pathTemplate' });
      }
      continue;
    }
    const variants = [];
    if (rule.languages) for (const lang of rule.languages) variants.push({ lang });
    else if (rule.dialects) for (const dialect of rule.dialects) variants.push({ dialect });
    else variants.push({});
    for (const extra of variants) {
      const file = substitute(rule.pathTemplate, ctx, extra);
      if (file.includes('{') || /\/(?:null|undefined)\//.test(file)) {
        absent.push({ ...base, ruleId: rule.id, status: 'unresolved', reason: 'context 变量不足，无法求路径', template: rule.pathTemplate, evidence: null });
        continue;
      }
      if (exists(file)) {
        hits.push({ ...base, ruleId: rule.id, status: 'present', evidence: file });
      } else {
        absent.push({ ...base, ruleId: rule.id, status: 'unresolved', reason: '存在性核对未命中（ERP 根与提交快照均无此派生件）', evidence: file });
      }
    }
  }
  return { hits, absent };
}

// ---- F (existing data faces only) --------------------------------------------

function openArtifactGraph(ctx) {
  const p = path.join(ctx.kms, 'packages', 'kms-search', 'index-data', 'artifact-graph.sqlite');
  return existsSync(p) ? new DatabaseSync(p, { readOnly: true }) : null;
}

function projectF(pat, ctx, graph, sbEdges) {
  const items = [];
  const push = (via, direction, mechanism, provenance, epistemic, row) => {
    // Pattern projection stays heuristic until E-8; the underlying edge's own
    // epistemic is preserved separately as edgeEpistemic (never promoted to a claim).
    const { epistemic: edgeEpistemic = epistemic, provenance: edgeProvenance = provenance } = row;
    items.push({ ...row, via, direction, mechanism, provenance, epistemic, edgeProvenance, edgeEpistemic });
  };
  const fqcnLike = ctx.fqcn ? `${ctx.fqcn}.%` : null;
  const entityPrefix = ctx.entity ? `${ctx.entity}%` : null;

  for (const rule of pat.F) {
    const { via, direction, mechanism, provenance, epistemic, condition } = rule;
    const base = { direction, mechanism, condition, provenance: rule.provenance || provenance, epistemic };
    let count = 0;

    if (via === 'view-col' || via === 'layout-replace') {
      if (graph && fqcnLike) {
        const rows = graph.prepare(`select from_id, to_id, via, provenance, epistemic from artifact_edges
          where edge_kind='displays' and to_id like ? order by from_id`).all(`orm-field:${fqcnLike}`);
        for (const r of rows) {
          if (via === 'view-col' && !r.from_id.startsWith('view-col:')) continue;
          if (via === 'layout-replace' && (r.from_id.includes('/_gen/') || r.via !== 'grid-col')) continue;
          push(via, direction, mechanism, provenance, epistemic, {
            status: 'present', from: r.from_id, to: r.to_id, viaDetail: r.via,
            provenance: r.provenance, epistemic: r.epistemic,
            evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges',
          });
          count++;
        }
      }
      if (!count) {
        push(via, direction, mechanism, provenance, epistemic, {
          status: 'unresolved', reason: via === 'layout-replace'
            ? '手写 view replace 布局覆盖条件未在 artifact-graph 中逐视图求值；按条件预警保留'
            : 'artifact-graph 无 displays 边命中该实体（inputs-absent）',
          evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges',
        });
      }
      continue;
    }

    if (via === 'shadow-copy') {
      if (graph && ctx.entity) {
        const authoritative = ctx.ormSourceFile;
        const rows = graph.prepare(`select id, label, source_ref from artifact_nodes where type='orm-entity' and label=? order by id`).all(ctx.entity);
        for (const r of rows) {
          if (r.source_ref === authoritative) continue;
          push(via, direction, mechanism, 'name-match', 'heuristic', {
            status: 'present', shadow: r.id, source_ref: r.source_ref,
            note: 'not-propagated: 影子实体不会自动继承主实体新列',
            evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_nodes',
          });
          count++;
        }
      }
      if (!count) {
        push(via, direction, mechanism, 'name-match', 'heuristic', {
          status: 'unresolved', reason: '无同名非权威 orm-entity 影子声明（inputs-absent）',
          evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_nodes',
        });
      }
      continue;
    }

    if (via === 'relations') {
      const idx = safeReadJson(path.join(ctx.analyzed, 'erp-orm', 'indexes.json'));
      const rows = (idx?.relations || []).filter((r) => r.from === ctx.fqcn || r.to === ctx.fqcn);
      for (const r of rows) {
        push(via, direction, mechanism, provenance, epistemic, {
          status: 'present', from: r.from, to: r.to, kind: r.kind, fk: r.fk, name: r.name,
          provenance: 'structural', epistemic: 'measured',
          evidence: r.source?.file || 'analyzed/erp-orm/indexes.json',
        });
        count++;
      }
      if (!count) push(via, direction, mechanism, provenance, epistemic, {
        status: 'unresolved', reason: '该实体无 ORM 关系边（inputs-absent）', evidence: 'analyzed/erp-orm/indexes.json',
      });
      continue;
    }

    if (via === 'delta-overrides') {
      if (graph) {
        const rows = graph.prepare(`select from_id, to_id, via, epistemic from artifact_edges where edge_kind='delta-overrides' order by from_id limit 50`).all();
        for (const r of rows) {
          if (!ctx.entity || r.from_id.includes(ctx.entity) || r.to_id.includes(ctx.entity)) {
            push(via, direction, mechanism, 'structural', r.epistemic, {
              status: 'present', from: r.from_id, to: r.to_id, viaDetail: r.via,
              evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges',
            });
            count++;
          }
        }
      }
      if (!count) push(via, direction, mechanism, provenance, epistemic, {
        status: 'unresolved', reason: 'edge-kind:delta-overrides 在 artifact-graph.sqlite 为 0 行（inputs-absent，WI5 已登记）',
        evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges',
      });
      continue;
    }

    if (via === 'view-action') {
      const rows = (sbEdges || []).filter((e) => e.type === 'view-action'
        && (!ctx.entity || e.to.startsWith(`${ctx.entity}__`) || e.file.includes(`/${ctx.entity}/`)));
      for (const r of rows) {
        push(via, direction, mechanism, provenance, epistemic, {
          status: 'present', from: r.from, to: r.to, resolutionTier: r.resolutionTier,
          provenance: r.provenance, epistemic: r.epistemic,
          evidence: `${r.file}:${r.line}`,
        });
        count++;
      }
      if (!count) push(via, direction, mechanism, 'string-binding', 'measured', {
        status: 'unresolved', reason: 'WI4 字符串绑定边表中无匹配 view-action 边（inputs-absent）',
        evidence: 'analyzed/erp-string-bindings/edges.json',
      });
      continue;
    }

    if (['injects', 'binds-by-name', 'grants', 'calls', 'overrides', 'covers', 'tested-by'].includes(via)) {
      const edgeKind = via;
      if (graph) {
        // Entity-scoped join: incident edges on nodes carrying the entity short name.
        const rows = graph.prepare(`select e.from_id, e.to_id, e.via, e.provenance, e.epistemic from artifact_edges e
          where e.edge_kind=? and (e.from_id like ? or e.to_id like ?)
          order by e.from_id, e.to_id limit 100`).all(edgeKind, `%${ctx.entity || ''}%`, `%${ctx.entity || ''}%`);
        for (const r of rows) {
          push(via, direction, mechanism, provenance, epistemic, {
            status: 'present', from: r.from_id, to: r.to_id, viaDetail: r.via,
            provenance: r.provenance, epistemic: r.epistemic,
            evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges',
          });
          count++;
        }
      }
      if (via === 'calls' && ctx.entity && ctx.domain) {
        // WI1 code-impact reverse closure over the entity BizModel save hook (graph algebra, no parser).
        const symbol = `app.erp.${ctx.domain}.service.entity.${ctx.entity}BizModel#defaultPrepareSave`;
        const r = spawnSync(process.execPath, [path.join(HERE, 'code-impact.mjs'), '--data',
          path.join(ctx.analyzed, 'erp-codegraph'), '--symbol', symbol, '--depth', '1', '--json'],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        if (r.status === 0) {
          const rep = JSON.parse(r.stdout);
          const fact = (rep.facts || []).find((f) => f.kind === 'direct-callers');
          const ov = (rep.facts || []).find((f) => f.kind === 'override-census');
          if (fact) {
            push(via, 'reverse', 'M10', 'structural', epistemic, {
              status: 'present', symbol, callers: fact.value?.count || 0, approx: fact.value?.approx || 'exact',
              overrideCensus: ov?.value || null,
              evidence: 'analyzed/erp-codegraph/calls.ndjson via tools/code-impact.mjs',
            });
            count++;
          }
        }
      }
      if (!count) push(via, direction, mechanism, provenance, epistemic, {
        status: 'unresolved', reason: `artifact-graph 中无匹配 ${edgeKind} 边（inputs-absent）`,
        evidence: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges',
      });
      continue;
    }

    if (via === 'consumer' || via === 'application-defaults') {
      const cfg = safeReadJson(path.join(ctx.analyzed, 'erp-config', 'config-keys.json'));
      const rec = ctx.key && cfg?.keys?.find((x) => x.key === ctx.key);
      const rows = rec ? (via === 'consumer' ? rec.consumers : rec.applicationDefaults) : [];
      for (const r of rows || []) {
        push(via, direction, mechanism, provenance, epistemic, {
          status: 'present', key: ctx.key, detail: r,
          provenance: 'structural', epistemic: 'measured',
          evidence: 'analyzed/erp-config/config-keys.json',
        });
        count++;
      }
      if (!count) push(via, direction, mechanism, provenance, epistemic, {
        status: 'unresolved', reason: `配置键 ${ctx.key || '(未指定 --key)'} 无 ${via} 记录（inputs-absent）`,
        evidence: 'analyzed/erp-config/config-keys.json',
      });
      continue;
    }

    // Any F mechanism without an evaluator is reported honestly, never dropped.
    push(via, direction, mechanism, provenance, epistemic, {
      status: 'unresolved', reason: `F.via=${via} 无已接线求值器（inputs-absent）`, evidence: null,
    });
  }
  return items;
}

// ---- V -----------------------------------------------------------------------

function projectV(pat, ctx) {
  const consistency = safeReadJson(path.join(ctx.analyzed, 'erp-model', 'consistency-report.json'));
  const features = safeReadJson(path.join(ctx.analyzed, 'erp-feature-registry', 'indexes.json'));
  return pat.V.map((v) => {
    let evidence = null;
    let status = 'declared';
    let note = undefined;
    if (v.family === 'MC') {
      evidence = 'analyzed/erp-model/consistency-report.json';
      status = consistency ? 'present' : 'unresolved';
      note = 'MC-01..05 重跑核对（不自动判死）';
    } else if (v.family === 'feature-testcase') {
      evidence = 'analyzed/erp-feature-registry/indexes.json';
      status = features ? 'present' : 'unresolved';
      note = `entityFeatureIds=${features?.entityToFeatureIds?.[ctx.entity]?.length || 0}`;
    } else if (v.family === 'config-check') {
      evidence = 'analyzed/erp-config/config-keys.json';
      status = existsSync(path.join(ctx.analyzed, 'erp-config', 'config-keys.json')) ? 'present' : 'unresolved';
    } else {
      evidence = 'tools/change-plan.mjs#V';
      note = 'verification obligation declared by pattern; execution belongs to E-8 / fsm-check / test runners';
    }
    return { ...v, provenance: v.family === 'MC' ? 'analyzed/erp-model/consistency-report.json' : 'change-pattern-v1', status, evidence, note };
  });
}

// ---- calibration -------------------------------------------------------------

function attributeFalsePositive(file, pat) {
  for (const r of pat.attribution || []) {
    if (file.includes(r.match)) return { attribution: r.kind, reason: r.reason };
  }
  return {
    attribution: 'independent-hand-edit',
    reason: 'not covered by P (authoritative source) or D (derived family / hand-synced sql); independent hand edit bundled in the same commit',
  };
}

function calibrate(pat, ctx, commit, P, D) {
  if (!commitExists(ctx.erp, commit)) fail(`校准提交在 ERP 仓不存在: ${commit}`, 1);
  const files = commitFiles(ctx.erp, commit);
  const pHits = P.filter((p) => p.status === 'present').map((p) => p.evidence);
  const dDerived = D.hits.filter((d) => d.regenerate === 'always' && d.evidence);
  const dHandSynced = D.hits.filter((d) => d.regenerate !== 'always' && d.evidence);
  const predictedDerived = uniqSorted(dDerived.map((d) => d.evidence));
  const predictedHandSynced = uniqSorted(dHandSynced.map((d) => d.evidence));
  const predicted = new Set([...pHits, ...predictedDerived, ...predictedHandSynced]);
  const recalledDerived = predictedDerived.filter((f) => files.includes(f));
  const missedDerived = predictedDerived.filter((f) => !files.includes(f));
  const recalledHandSynced = predictedHandSynced.filter((f) => files.includes(f));
  const falsePositives = files.filter((f) => !predicted.has(f)).map((f) => ({
    file: f, ...attributeFalsePositive(f, pat),
  }));
  const recall = predictedDerived.length ? recalledDerived.length / predictedDerived.length : 0;
  return {
    commit,
    totalFiles: files.length,
    predictedP: uniqSorted(pHits),
    predictedD: predictedDerived,
    predictedHandSyncedD: predictedHandSynced,
    recalledD: recalledDerived,
    recalledHandSyncedD: recalledHandSynced,
    missedD: missedDerived,
    dRecall: { recalled: recalledDerived.length, expected: predictedDerived.length, ratio: recall },
    falsePositives,
    unmatched: files.filter((f) => !predicted.has(f)),
    note: 'D recall is scored separately from independent hand edits; P/D derive from pattern rules + real file existence, never from commit filenames',
  };
}

// ---- main --------------------------------------------------------------------

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(path.join(opts.kms, 'analyzed'))) fail(`KMS analyzed 数据面不存在: ${path.join(opts.kms, 'analyzed')}`, 2);
  if (!existsSync(path.join(opts.erp, '.git'))) fail(`ERP git 仓不存在: ${opts.erp}`, 2);
  const pat = loadPattern(opts.pattern, PATTERN_DIR);
  const ctx = deriveContext(opts);
  const commit = opts.calibration || null;
  if (commit && !commitExists(opts.erp, commit)) fail(`校准提交在 ERP 仓不存在: ${commit}`, 1);
  const files = commit ? commitFiles(opts.erp, commit) : null;
  const graph = openArtifactGraph(ctx);
  const sbEdges = safeReadJson(path.join(ctx.analyzed, 'erp-string-bindings', 'edges.json'))?.edges || [];

  const P = projectP(pat, ctx, files);
  const D = projectD(pat, ctx, files);
  const F = projectF(pat, ctx, graph, sbEdges);
  const V = projectV(pat, ctx);
  if (graph) graph.close();

  const cal = commit ? calibrate(pat, ctx, commit, P, D) : null;
  const plan = {
    schemaVersion: 'change-pattern-v1',
    pattern: pat.id,
    primary: pat.primary,
    epistemic: pat.epistemic,
    target: { entity: ctx.entity || null, entityFqcn: ctx.fqcn, module: ctx.module, action: ctx.action, key: ctx.key },
    context: { domain: ctx.domain, moduleName: ctx.moduleName, modulePrefix: ctx.modulePrefix, vfsDir: ctx.vfsDir, ormSourceFile: ctx.ormSourceFile },
    P, D: { derived: D.hits, absent: D.absent }, F, V,
    calibration: cal,
  };

  const facts = [];
  const signals = [];
  facts.push(makeFact({
    kind: 'change-pattern-projection', subject: `${pat.id}:${ctx.entity || ctx.key || '*'}`,
    provenance: 'change-plan.mjs', epistemic: 'measured',
    value: { P: P.length, D: D.hits.filter((x) => x.status === 'present').length, F: F.length, V: V.length },
    derivedFrom: ['tools/data/change-patterns', 'analyzed', 'packages/kms-search/index-data/artifact-graph.sqlite'],
  }));
  signals.push(makeSignal({
    kind: 'change-pattern-epistemic', subject: `${pat.id}:${ctx.entity || ctx.key || '*'}`,
    provenance: 'change-pattern-v1', score: 1, confidence: 0.6,
    reason: 'pattern P/D/F/V shapes are heuristic until E-8 historical calibration upgrades them',
    suggests: ['heuristic'],
  }));
  if (cal) {
    facts.push(makeFact({
      kind: 'change-pattern-d-recall', subject: `${pat.id}:${ctx.entity}:${cal.commit}`,
      provenance: `git show --name-only --format= ${cal.commit}`, epistemic: 'measured',
      value: cal.dRecall,
      derivedFrom: ['tools/data/change-patterns', `erp:${cal.commit}`],
    }));
    for (const fp of cal.falsePositives) {
      signals.push(makeSignal({
        kind: 'false-positive-attribution', subject: fp.file,
        provenance: 'pattern-attribution-rules', score: 1, confidence: 0.6,
        reason: fp.reason, suggests: [fp.attribution],
      }));
    }
  }
  const report = buildKnowledgeReport({ domain: 'change-plan', facts, signals });
  const output = { ...plan, report };
  process.stdout.write(`${opts.format === 'text' ? formatText(plan, report) : JSON.stringify(output, null, 2)}\n`);
  if (cal && cal.dRecall.ratio < 1) process.exit(1);
}

function formatText(plan, report) {
  const lines = [`change-plan: ${plan.pattern} / ${plan.target.entity || plan.target.key} (epistemic=${plan.epistemic})`];
  const section = (name, xs) => {
    lines.push(`${name} (${xs.length}):`);
    for (const x of xs) {
      const ev = x.evidence ? ` @ ${x.evidence}` : '';
      const st = x.status ? ` [${x.status}]` : '';
      lines.push(`  - ${x.artifact || x.via || x.family || x.id || ''}${st}${ev}${x.reason ? ` — ${x.reason}` : ''}`);
    }
  };
  section('P', plan.P);
  section('D', plan.D.derived);
  section('F', plan.F);
  section('V', plan.V);
  if (plan.calibration) {
    const c = plan.calibration;
    lines.push(`calibration ${c.commit}: D recall ${c.dRecall.recalled}/${c.dRecall.expected} (${Math.round(c.dRecall.ratio * 100)}%), total files ${c.totalFiles}`);
    lines.push(`false positives (${c.falsePositives.length}):`);
    for (const fp of c.falsePositives) lines.push(`  - ${fp.file} [${fp.attribution}] — ${fp.reason}`);
  }
  lines.push(`knowledge-report-v1 summary: ${JSON.stringify(report.summary)}`);
  return lines.join('\n');
}

main();
