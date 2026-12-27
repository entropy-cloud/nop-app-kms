#!/usr/bin/env node
/**
 * wf-task-real-derive.mjs — erp + entropy 真实 xwf/task 语料只读派生 `wf-task-differential-input-v1`。
 *
 * 契约权威：docs/design/fsm-proof-toolchain.md「真实真值输入与 provenance（M7-WI23）」；
 * 输入封闭契约 `wf-task-differential-input-v1` 照录 WI10，不私改。
 *
 * 用法:
 *   node tools/fsm-lib/wf-task-real-derive.mjs --erp <dir> --entropy <dir> \
 *     --out tools/data/fsm-runtime/wftask-real-input.json \
 *     --evidence-out tools/data/fsm-runtime/wftask-real-evidence.json \
 *     [--guard-table tools/data/fsm-runtime/bean-guard-table-v1.json] \
 *     [--expect-erp-head <sha-prefix>] [--expect-entropy-head <sha-prefix>]
 *
 * 行为（契约钉死）:
 *   - 只读遍历两个 sibling 仓（唯一进程内命令 = `git rev-parse HEAD`；绝不 mvn、绝不写 sibling 仓）；
 *   - 语料口径 = 各仓 `src/main/resources` + `src/test/resources` 下的 `*.xwf` / `*.task.xml`，
 *     排除 `target/`、`_dump/`、`_tmp/`、`.git/`；按 `resources/` 后身份键去重（同身份保留 UTF-8 序最小全路径）；
 *   - observed-HEAD 溯源：实测 HEAD 与 pin 前缀不一致 → exit 2（E_HEAD_PIN）；
 *   - ④–⑨ 声明面机械派生：expected 为声明面完全性期望（显式声明 ↔ 图推导互证，真实缺陷如实 violated）；
 *     WFD-04/TFD-09 approx=over（运行时一致性子句 harness-pending，B2）、WFD-05 exact（or 多目标由引擎升 over）、
 *     WFD-06 exact（发出面 0 → 引擎忠实 skipped(no-signal-emitters)）、WFD-07 approx=over（heuristic）；
 *   - 模型 facts 落 `<out 目录>/models/<id>.facts.json`（canonicalJson，确定性）；input 内嵌真实 bean-guard-table-v1；
 *   - 证据侧账（file:sha256 + observed-HEAD + 推导规则 + B2 边界）落 --evidence-out；
 *   - 无时间戳、输出确定性、拒写 analyzed/。
 *
 * 退出码: 0 = 成功；2 = usage / HEAD pin 不一致 / guard 表缺失 / 语料遍历失败 / --out 写 analyzed/。
 */

import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { canonicalJson, sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import { parseXmlLoose, XNode } from '../xml-loose.mjs';
import {
  validateInput, validateGuardTable, runIdFromInput, isProtectedOut, MODEL_SCHEMA,
} from './wf-task-differential.mjs';

const execFileP = promisify(execFile);

const USAGE = '用法: node tools/fsm-lib/wf-task-real-derive.mjs --erp <dir> --entropy <dir> --out <input.json> --evidence-out <evidence.json> [--guard-table <gt.json>] [--expect-erp-head <prefix>] [--expect-entropy-head <prefix>]';

const EVIDENCE_SCHEMA = 'wftask-real-derive-evidence-v1';
// Survey Ruling 实测 pin（2026-12-28 起草时）；可用 --expect-*-head 覆盖，不一致 fail-loud。
const PIN_ERP = '0a922ee97036fe9db8cfc6186b6d277273b58743';
const PIN_ENTROPY = '5b0e96ca2489a6df411fd9bd87d782e1d67149e2';
const EXCLUDED_DIRS = new Set(['target', '_dump', '_tmp', '.git', 'node_modules']);
const RESOURCE_MARKERS = ['src/main/resources/', 'src/test/resources/'];

class DeriveError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WfTaskRealDeriveError';
    this.code = code;
  }
}

function parseArgs(argv) {
  const opts = {
    erp: null, entropy: null, out: null, evidenceOut: null,
    guardTable: 'tools/data/fsm-runtime/bean-guard-table-v1.json',
    expectErpHead: PIN_ERP, expectEntropyHead: PIN_ENTROPY,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--erp' || a === '--entropy' || a === '--out' || a === '--evidence-out' || a === '--guard-table' || a === '--expect-erp-head' || a === '--expect-entropy-head') {
      if (i + 1 >= argv.length) return null;
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      opts[key] = argv[++i];
      continue;
    }
    return null;
  }
  if (!opts.erp || !opts.entropy || !opts.out || !opts.evidenceOut) return null;
  return opts;
}

async function measureHead(repoRoot) {
  try {
    const { stdout } = await execFileP('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });
    return stdout.trim();
  } catch (e) {
    throw new DeriveError('E_HEAD', `cannot measure HEAD of ${repoRoot}: ${e.message}`);
  }
}

function assertHeadPin(repoLabel, repoRoot, measured, pin) {
  if (!measured.startsWith(pin.slice(0, 12))) {
    throw new DeriveError('E_HEAD_PIN', `${repoLabel} observed-HEAD ${measured} does not match pinned ${pin} (fail-loud, not silently rebaselined): ${repoRoot}`);
  }
}

async function walkModels(repoRoot) {
  const found = [];
  async function walk(dir, depth) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (EXCLUDED_DIRS.has(ent.name)) continue;
        if (depth > 24) continue;
        await walk(path.join(dir, ent.name), depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      if (!ent.name.endsWith('.xwf') && !ent.name.endsWith('.task.xml')) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(repoRoot, full).split(path.sep).join('/');
      if (!RESOURCE_MARKERS.some((m) => rel.includes(m))) continue;
      found.push({ rel, full });
    }
  }
  await walk(repoRoot, 0);
  // 身份键 = resources/ 之后路径；同身份去重，保留 UTF-8 序最小全路径。
  const byIdentity = new Map();
  for (const m of found) {
    const marker = RESOURCE_MARKERS.find((x) => m.rel.includes(x));
    const identity = m.rel.slice(m.rel.indexOf(marker) + marker.length);
    const prev = byIdentity.get(identity);
    if (!prev || compareUtf8(m.rel, prev.rel) < 0) byIdentity.set(identity, { ...m, identity });
  }
  return [...byIdentity.values()].sort((a, b) => compareUtf8(a.rel, b.rel));
}

const trimSplit = (s) => String(s).split(',').map((x) => x.trim()).filter((x) => x);

function targetsOf(transition) {
  const targets = [];
  for (const t of transition.elements('to-step')) {
    const n = t.attr('stepName');
    if (n) targets.push(n);
  }
  return targets;
}

/** 从一个 xwf XNode 提取 WFD-04..07 声明面 facts 组件。 */
function extractXwf(root, prefix) {
  const q = (name) => `${prefix}#${name}`;
  const nodes = [];
  const joins = [];
  const splits = [];
  const signalEmitters = [];
  const waitSignals = [];
  const steps = [];
  let splitExcludedNoTargets = 0;
  const actions = new Map();
  const collectActions = (rootNode) => {
    const containers = [rootNode, ...rootNode.elements('actions')];
    for (const a of containers.flatMap((c) => c.elements('action'))) {
      const name = a.attr('name');
      if (!name) continue;
      const tgts = [];
      for (const tr of a.elements('transition')) tgts.push(...targetsOf(tr));
      actions.set(q(name), tgts);
    }
  };
  const transitionEntries = (ownerTag, ownerName, node) => {
    node.elements('transition').forEach((tr, i) => {
      const tgts = targetsOf(tr).map(q);
      const st = tr.attr('splitType');
      if (st === 'and' || st === 'or') {
        if (tgts.length) {
          splits.push({ name: `${q(ownerName)}#t${i}`, splitType: st, targets: tgts });
        } else {
          splitExcludedNoTargets += 1;
        }
      }
      for (const t of tgts) edges.push([q(ownerName), t]);
    });
  };
  const edges = [];
  collectActions(root);
  for (const [name, tgts] of actions) {
    nodes.push(name);
    for (const t of tgts) edges.push([name, t]);
  }
  const stepsRoot = root.elements('steps')[0] ?? root;
  const owners = [...stepsRoot.elements('step'), ...stepsRoot.elements('join')];
  for (const node of owners) {
    const name = node.attr('name');
    if (!name) continue;
    const qn = q(name);
    nodes.push(qn);
    transitionEntries(node.tag, name, node);
    if (node.tag === 'join') {
      const wsn = node.attr('waitStepNames');
      const join = { name: qn };
      if (wsn !== undefined) join.waitStepNames = [...new Set(trimSplit(wsn))].sort(compareUtf8).map((x) => q(x));
      joins.push(join);
      for (const tr of node.elements('transition')) {
        const s = tr.attr('waitStepNames') ?? tr.attr('waitSignals');
        if (s !== undefined) waitSignals.push(...trimSplit(s).map((x) => q(x)));
      }
    }
    // WFD-06 发出面：步骤内的显式 <signal>/<emit-signal> 元素（现真实语料 0）。
    for (const tag of ['signal', 'emit-signal']) {
      for (const el of node.elements(tag)) {
        const n = el.attr('name');
        if (n) signalEmitters.push(q(n));
      }
    }
    // ref-actions 间接边（对齐 WI14 wf 图口径）。
    for (const ra of node.elements('ref-action')) {
      const rn = ra.attr('name');
      if (!rn) continue;
      for (const t of actions.get(q(rn)) ?? []) edges.push([qn, t]);
    }
    // WFD-07 assignment 面。
    const assignment = node.elements('assignment')[0];
    const actorIds = (assignment?.elements('actors')[0]?.elements('actor') ?? [])
      .map((a) => a.attr('actorModelId'))
      .filter((x) => typeof x === 'string' && x);
    const human = node.tag === 'step' && node.attr('specialType') === undefined && root.attr('x:extends') === undefined;
    steps.push({ name: qn, human, assignment: actorIds });
  }
  const dedupEdges = [...new Set(edges.map((e) => e.join('\u0000')))].map((s) => s.split('\u0000'));
  dedupEdges.sort((a, b) => compareUtf8(a[0], b[0]) || compareUtf8(a[1], b[1]));
  nodes.sort(compareUtf8);
  joins.sort((a, b) => compareUtf8(a.name, b.name));
  splits.sort((a, b) => compareUtf8(a.name, b.name));
  return {
    nodes, edges: dedupEdges, joins, splits,
    signalEmitters: signalEmitters.sort(compareUtf8), waitSignals: [...new Set(waitSignals)].sort(compareUtf8),
    steps, splitExcludedNoTargets,
  };
}

/** 从一个 task XNode 提取 TFD-08/09 声明面 facts 组件。 */
function extractTask(root, prefix) {
  const q = (name) => `${prefix}#${name}`;
  const chooses = [];
  const ifs = [];
  const retryCounts = [];
  const persistVars = [];
  let saveState = root.attr('defaultSaveState') === 'true';
  const visit = (node) => {
    if (!(node instanceof XNode)) return;
    if (node.tag === 'choose') {
      const name = node.attr('name');
      if (name) {
        chooses.push({
          name: q(name),
          cases: node.elements('case').map((c) => c.attr('match')).filter((x) => x !== undefined),
          hasOtherwise: node.elements('otherwise').length > 0,
        });
      }
    }
    if (node.tag === 'if') {
      const name = node.attr('name');
      if (name) ifs.push({ name: q(name), hasElse: node.elements('else').length > 0 });
    }
    for (const [n, v] of node.attrs) {
      if (n === 'retry:maxRetryCount' || n === 'maxRetryCount') {
        const parsed = Number(v);
        if (Number.isFinite(parsed)) retryCounts.push(parsed);
      }
      if (n === 'persistVars') persistVars.push(...trimSplit(v));
      if (n === 'saveState' && v === 'true') saveState = true;
    }
    for (const c of node.children) visit(c);
  };
  visit(root);
  const declaredInputs = root.elements('input').map((i) => i.attr('name')).filter((x) => x !== undefined);
  chooses.sort((a, b) => compareUtf8(a.name, b.name));
  ifs.sort((a, b) => compareUtf8(a.name, b.name));
  return {
    chooses, ifs,
    retryCounts: retryCounts.sort((a, b) => a - b),
    persistVars: [...new Set(persistVars)].sort(compareUtf8),
    saveState,
    declaredInputs: declaredInputs.sort(compareUtf8),
  };
}

function aggregateXwf(extractions) {
  const nodes = [];
  const edges = [];
  const joins = [];
  const splits = [];
  const signalEmitters = [];
  const waitSignals = [];
  const steps = [];
  let splitExcludedNoTargets = 0;
  for (const ex of extractions) {
    nodes.push(...ex.nodes);
    edges.push(...ex.edges);
    joins.push(...ex.joins);
    splits.push(...ex.splits);
    signalEmitters.push(...ex.signalEmitters);
    waitSignals.push(...ex.waitSignals);
    steps.push(...ex.steps);
    splitExcludedNoTargets += ex.splitExcludedNoTargets;
  }
  const preds = new Map(nodes.map((n) => [n, []]));
  for (const [from, to] of edges) if (preds.has(to)) preds.get(to).push(from);
  const uniq = (a) => [...new Set(a)].sort(compareUtf8);
  for (const j of joins) {
    if (j.waitStepNames === undefined) delete j.waitStepNames;
    else j.waitStepNames = uniq(j.waitStepNames);
  }
  return {
    nodes: uniq(nodes),
    edges,
    joins: joins.sort((a, b) => compareUtf8(a.name, b.name)),
    splits: splits.sort((a, b) => compareUtf8(a.name, b.name)),
    signalEmitters: uniq(signalEmitters),
    waitSignals: uniq(waitSignals),
    steps: steps.sort((a, b) => compareUtf8(a.name, b.name)),
    scheduled: {},
    splitExcludedNoTargets,
  };
}

function aggregateTask(extractions) {
  const retryCounts = [];
  const persistVars = [];
  const declaredInputs = [];
  let saveState = false;
  const chooses = [];
  const ifs = [];
  for (const ex of extractions) {
    retryCounts.push(...ex.retryCounts);
    persistVars.push(...ex.persistVars);
    declaredInputs.push(...ex.declaredInputs);
    saveState = saveState || ex.saveState;
    chooses.push(...ex.chooses);
    ifs.push(...ex.ifs);
  }
  const uniq = (a) => [...new Set(a)].sort(compareUtf8);
  const facts = { chooses, ifs };
  if (retryCounts.length) facts.maxRetryCount = Math.min(...retryCounts);
  facts.persistVars = uniq(persistVars);
  facts.saveState = saveState;
  facts.declaredInputs = uniq(declaredInputs);
  facts.mandatoryInputs = []; // 运行时调用面未知（B2：⑨ 运行时子句 harness-pending），声明面不冒充。
  facts.persistedInputs = [];
  return facts;
}

function sortedUniqueCompare(arr) {
  return [...new Set(arr)].sort(compareUtf8);
}

/** 声明面完全性期望（独立于引擎 recomputation 的机械推导）。 */
function deriveExpected(kind, facts) {
  if (kind === 'WFD-04') {
    const preds = new Map(facts.nodes.map((n) => [n, []]));
    for (const [from, to] of facts.edges) if (preds.has(to)) preds.get(to).push(from);
    const joins = [];
    for (const j of facts.joins) {
      const derived = sortedUniqueCompare(preds.get(j.name) ?? []);
      const effective = j.waitStepNames == null ? derived : sortedUniqueCompare(j.waitStepNames);
      joins.push({ name: j.name, waitStepNames: effective });
    }
    joins.sort((a, b) => compareUtf8(a.name, b.name));
    return { joins };
  }
  if (kind === 'WFD-05') {
    const splits = facts.splits.map((s) => ({
      name: s.name,
      splitType: s.splitType,
      effectiveTargets: s.splitType === 'or' ? s.targets.slice(0, 1) : [...s.targets],
      shadowed: s.splitType === 'or' ? s.targets.slice(1) : [],
    }));
    return { splits };
  }
  if (kind === 'WFD-06') {
    return {};
  }
  if (kind === 'WFD-07') {
    return { danglingActorRefs: [], missingAssignment: [] };
  }
  if (kind === 'TFD-08') {
    return { missingOtherwise: [], missingElse: [], shadowedMatches: [] };
  }
  // TFD-09
  return { retryValid: true, recoveryConsistent: true, recoveryIssues: [] };
}

const ITEM_SPEC = [
  { id: 'WFD-04', kind: 'xwf', approx: 'over', polarity: 'safety' },
  { id: 'WFD-05', kind: 'xwf', approx: 'exact', polarity: 'reach' },
  { id: 'WFD-06', kind: 'xwf', approx: 'exact', polarity: 'safety' },
  { id: 'WFD-07', kind: 'xwf', approx: 'over', polarity: 'safety' },
  { id: 'TFD-08', kind: 'task', approx: 'exact', polarity: 'safety' },
  { id: 'TFD-09', kind: 'task', approx: 'over', polarity: 'safety' },
];

function extractByKind(kind, root, prefix) {
  return kind === 'xwf' ? extractXwf(root, prefix) : extractTask(root, prefix);
}

function aggregateByKind(kind, extractions) {
  return kind === 'xwf' ? aggregateXwf(extractions) : aggregateTask(extractions);
}

const DERIVATION_RULES = Object.freeze([
  'WFD-04: join waitStepNames 显式声明（逗号分隔）与直接图前驱（step/join/action + to-step + ref-actions 间接边，去重）互证；expected = effective（显式 ?? 推导）；不一致即声明面 violated。',
  'WFD-05: transition splitType and/or；targets = to-step 目标（限定名）；splitType 且零 to-step 目标的过渡不入 facts（no-op，逐条计数于 evidence）；expected = effectiveTargets/shadowed 机械推导。',
  'WFD-06: signalEmitters = 步骤内显式 <signal>/<emit-signal> name；waitSignals = join/transition waitStepNames/waitSignals；发出面 0 → 引擎忠实 skipped(no-signal-emitters)。',
  'WFD-07: declaredActors = 全语料 actorModelId 并集（声明面注册表）；steps[].assignment = 步骤 assignment 内 actorModelId；human = 无 specialType 的 <step> 且模型无 x:extends（有基座默认值的模型排除，approx=over 如实近似）；expected = 完全性期望（dangling=[]、missingAssignment=[]）。',
  'TFD-08: choose 有 otherwise、if 有 else、case match 无重复（恒遮蔽声明面）；expected = 完全性期望（全空），真实缺陷如实 violated。',
  'TFD-09: retry:maxRetryCount/maxRetryCount 逐元素数值化，facts.maxRetryCount = 语料最小值（负值即 violated）；persistVars ⊆ declared <input>；saveState = defaultSaveState 或显式 saveState=true；mandatoryInputs/persistedInputs = []（运行时调用面未知，B2 边界）。',
  '限定名口径: `${repo}/${modelIdentity}#${原名}`（跨模型聚合去碰撞）。',
]);

async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    for (const p of [opts.out, opts.evidenceOut]) {
      if (isProtectedOut(p)) {
        process.stderr.write(`[wf-task-real-derive] refuses protected analyzed/ path: ${p}\n`);
        return 2;
      }
    }
    const erpRoot = path.resolve(opts.erp);
    const entropyRoot = path.resolve(opts.entropy);
    const [erpHead, entropyHead] = await Promise.all([measureHead(erpRoot), measureHead(entropyRoot)]);
    assertHeadPin('erp', erpRoot, erpHead, opts.expectErpHead);
    assertHeadPin('entropy', entropyRoot, entropyHead, opts.expectEntropyHead);

    const [erpModels, entropyModels] = await Promise.all([walkModels(erpRoot), walkModels(entropyRoot)]);
    const repos = [
      { repo: 'erp', root: erpRoot, head: erpHead, models: erpModels },
      { repo: 'entropy', root: entropyRoot, head: entropyHead, models: entropyModels },
    ];
    const extractionsByKind = new Map(ITEM_SPEC.map((s) => [s.kind, []]));
    const evidenceModels = [];
    let loadExcluded = 0;
    for (const { repo, root, head, models } of repos) {
      for (const m of models) {
        const kind = m.rel.endsWith('.xwf') ? 'xwf' : 'task';
        let bytes;
        try {
          bytes = await readFile(m.full);
        } catch (e) {
          throw new DeriveError('E_TRAVERSE', `cannot read model ${m.full}: ${e.message}`);
        }
        let ex = null;
        let loadError = null;
        try {
          const parsed = parseXmlLoose(bytes.toString('utf8'));
          ex = extractByKind(kind, parsed, `${repo}/${m.identity}`);
        } catch (e) {
          // 装载失败模型（0 字节/解析错误）按 load-failure finding 口径登记并排除出分母，不静默。
          loadExcluded += 1;
          loadError = e.message;
        }
        if (ex && !extractionsByKind.get(kind).includes(ex)) extractionsByKind.get(kind).push(ex);
        evidenceModels.push({
          repo, path: m.rel, identity: m.identity, kind,
          sha256: sha256(bytes),
          gitHead: head,
          extraction: ex
            ? {
              nodes: ex.nodes?.length ?? null, edges: ex.edges?.length ?? null, joins: ex.joins?.length ?? null,
              splits: ex.splits?.length ?? null, signalEmitters: ex.signalEmitters?.length ?? null,
              steps: ex.steps?.length ?? null,
              chooses: ex.chooses?.length ?? null, ifs: ex.ifs?.length ?? null,
            }
            : { loadError },
        });
      }
    }

    const outAbs = path.resolve(opts.out);
    const modelsDir = path.join(path.dirname(outAbs), 'models');
    await mkdir(modelsDir, { recursive: true });
    const items = [];
    for (const spec of ITEM_SPEC) {
      const facts = aggregateByKind(spec.kind, extractionsByKind.get(spec.kind));
      const modelPath = path.relative(process.cwd(), path.join(modelsDir, `${spec.id}.facts.json`)).split(path.sep).join('/');
      const model = { schema: MODEL_SCHEMA, kind: spec.kind, facts };
      await writeFile(path.join(modelsDir, `${spec.id}.facts.json`), `${canonicalJson(model)}\n`, 'utf8');
      const item = {
        id: spec.id,
        modelPath,
        expected: deriveExpected(spec.id, facts),
        approx: spec.approx,
        polarity: spec.polarity,
      };
      items.push(item);
    }

    const guardTableBytes = await readFile(path.resolve(opts.guardTable), 'utf8');
    const guardTable = validateGuardTable(JSON.parse(guardTableBytes));
    const input = validateInput({ schema: 'wf-task-differential-input-v1', items, guardTable });
    const runId = runIdFromInput(input);
    await mkdir(path.dirname(outAbs), { recursive: true });
    await writeFile(outAbs, `${JSON.stringify(input, null, 2)}\n`, 'utf8');

    const counts = {
      erpXwf: erpModels.filter((m) => m.rel.endsWith('.xwf')).length,
      erpTask: erpModels.filter((m) => m.rel.endsWith('.task.xml')).length,
      entropyXwf: entropyModels.filter((m) => m.rel.endsWith('.xwf')).length,
      entropyTask: entropyModels.filter((m) => m.rel.endsWith('.task.xml')).length,
      models: evidenceModels.length,
      loadExcluded,
      splitExcludedNoTargets: aggregateByKind('xwf', extractionsByKind.get('xwf')).splitExcludedNoTargets,
    };
    const evidence = {
      schema: EVIDENCE_SCHEMA,
      runId,
      erp: { head: erpHead, pin: opts.expectErpHead, command: 'git rev-parse HEAD', root: erpRoot },
      entropy: { head: entropyHead, pin: opts.expectEntropyHead, command: 'git rev-parse HEAD', root: entropyRoot },
      scope: 'src/main/resources + src/test/resources 下的 *.xwf / *.task.xml；排除 target/、_dump/、_tmp/、.git/、node_modules/；按 resources/ 后身份键去重（同身份保留 UTF-8 序最小全路径）。',
      counts,
      loadExclusionNote: '装载失败模型（0 字节/解析错误，如 entropy nop-task-core …/test/test/throttle-01/v1.task.xml 0 字节）按 load-failure finding 口径逐文件登记于 models[].extraction.loadError 并排除出 facts 分母，不静默、不冒充可判定。',
      models: evidenceModels,
      derivationRules: DERIVATION_RULES,
      boundary: {
        wfd04RuntimeClause: 'harness-pending',
        tfd09RuntimeClause: 'harness-pending',
        declarationFaceOnly: true,
        approxOverItems: ['WFD-04', 'WFD-07', 'TFD-09'],
        note: '真实 ④–⑨ verdict 只覆盖声明面；④⑨ 运行时一致性子句保持 harness-pending（rev-wi23 B2），绝不声称运行时一致性已差分。',
      },
      guardTable: { path: path.resolve(opts.guardTable), records: guardTable.records.length, beans: guardTable.beans.length },
    };
    await mkdir(path.dirname(path.resolve(opts.evidenceOut)), { recursive: true });
    await writeFile(path.resolve(opts.evidenceOut), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    process.stdout.write(`[wf-task-real-derive] ${runId} models=${counts.models} (erp xwf=${counts.erpXwf} task=${counts.erpTask}; entropy xwf=${counts.entropyXwf} task=${counts.entropyTask}) erpHead=${erpHead.slice(0, 12)} entropyHead=${entropyHead.slice(0, 12)} -> ${outAbs}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`[wf-task-real-derive] ${process.env.WI23_DEBUG ? e.stack : e.message}\n`);
    return 2;
  }
}

const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  process.exitCode = await main(process.argv.slice(2));
}
