#!/usr/bin/env node
// derived-family.mjs — M5-WI12 read-only derived family + shadow entity explicit model
// and P/D/F/V projection over the three WI10 reports + optional unified artifact graph.
//
//   node tools/derived-family.mjs --model <derived-family-report.json>
//     --shadows <shadow-entities-report.json> --layouts <layout-override-report.json>
//     --change <change.json> [--graph <artifact-graph.sqlite>] [--strict] [--out <path>]
//
// Exit codes: 0 normal; 1 --strict with empty P or D (zero denominator);
// 2 usage / missing input / closed-key violation / --out under analyzed/.
// Deterministic `derived-family-model-v1` (runId = df- + sha256(canonicalJson(input))[0:16]),
// no clock timestamps, never writes analyzed/ or the sibling ERP checkout.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const PROGRAM = 'derived-family.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const DEFAULT_GRAPH = path.join(REPO, 'packages', 'kms-search', 'index-data', 'artifact-graph.sqlite');

export const MODEL_TOP_KEYS = ['schema', 'runId', 'sourceHeads', 'nodes', 'edges', 'sets'];
export const NODE_KEYS = ['id', 'kind', 'generation', 'derivable', 'provenance'];
export const EDGE_KEYS = ['from', 'to', 'kind', 'provenance', 'epistemic'];
export const SETS_KEYS = ['P', 'D', 'F', 'V'];
export const SET_ITEM_KEYS = ['id', 'reason', 'evidence'];
export const CHANGE_INPUT_KEYS = ['schema', 'familyModelPath', 'change'];
export const CHANGE_KEYS = ['kind', 'entity', 'field'];
export const NODE_KINDS = ['codegen', 'hand-override', 'shadow', 'vfs-delta'];
export const GENERATIONS = ['once', 'every-regen', 'not-generated'];
export const EDGE_KINDS = ['derives-from', 'overrides', 'shadows', 'delta-overrides'];
export const EPISTEMICS = ['measured', 'heuristic'];
export const CHANGE_KINDS = [
  'add-column', 'add-state-transition', 'add-action', 'override-delta-bean', 'add-config-key',
];

export class DerivedFamilyError extends Error {
  constructor(message, code = 'E_INPUT', exit = 2) {
    super(message);
    this.name = 'DerivedFamilyError';
    this.code = code;
    this.exit = exit;
  }
}

const utf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortDeep = (v) => Array.isArray(v) ? v.map(sortDeep)
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort(utf8).map((k) => [k, sortDeep(v[k])]))
    : v;
export const canonicalJson = (v) => JSON.stringify(sortDeep(v));
export const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const shortEntity = (fqcn) => String(fqcn || '').split('.').pop();
const uniqSorted = (xs) => [...new Set(xs)].sort(utf8);

function assertClosedKeys(obj, expected, label, optional = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new DerivedFamilyError(`${label}: expected object`, 'E_CLOSED_KEYS');
  }
  const want = [...expected].sort(utf8);
  const optionalSet = new Set(optional);
  const got = Object.keys(obj).sort(utf8);
  for (const k of got) {
    if (!want.includes(k) && !optionalSet.has(k)) {
      throw new DerivedFamilyError(`${label}: unknown key ${k}`, 'E_CLOSED_KEYS');
    }
  }
  for (const k of want) {
    if (!optionalSet.has(k) && !Object.hasOwn(obj, k)) {
      throw new DerivedFamilyError(`${label}: missing key ${k}`, 'E_CLOSED_KEYS');
    }
  }
}

function readJson(file, label) {
  if (!file || !existsSync(file)) throw new DerivedFamilyError(`missing ${label}: ${file}`, 'E_IO');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new DerivedFamilyError(`invalid JSON ${label} ${file}: ${e.message}`, 'E_IO');
  }
}

export function parseArgs(argv) {
  const opts = {
    model: null, shadows: null, layouts: null, change: null,
    graph: null, strict: false, out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--model') opts.model = argv[++i];
    else if (a === '--shadows') opts.shadows = argv[++i];
    else if (a === '--layouts') opts.layouts = argv[++i];
    else if (a === '--change') opts.change = argv[++i];
    else if (a === '--graph') opts.graph = argv[++i];
    else if (a === '--strict') opts.strict = true;
    else if (a === '--out') opts.out = argv[++i];
    else throw new DerivedFamilyError(`usage: unknown argument ${a}`, 'E_USAGE');
  }
  for (const k of ['model', 'shadows', 'layouts', 'change']) {
    if (!opts[k]) throw new DerivedFamilyError(`usage: --${k} is required`, 'E_USAGE');
  }
  assertOutPath(opts.out);
  return opts;
}

// One protected-path refusal shared by every output channel.
export function assertOutPath(out) {
  if (!out) return;
  const rel = path.relative(REPO, path.resolve(out)).split(path.sep).join('/');
  const segments = rel.split('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new DerivedFamilyError(`--out must stay inside repo: ${out}`, 'E_OUT');
  }
  if (segments.includes('analyzed')) {
    throw new DerivedFamilyError(`refuse to write protected analyzed/: ${out}`, 'E_OUT');
  }
}

function validateInputs(changeInput) {
  assertClosedKeys(changeInput, CHANGE_INPUT_KEYS, 'derived-change-input-v1');
  if (changeInput.schema !== 'derived-change-input-v1') {
    throw new DerivedFamilyError('change.schema must be derived-change-input-v1', 'E_SCHEMA');
  }
  if (typeof changeInput.familyModelPath !== 'string' || !changeInput.familyModelPath) {
    throw new DerivedFamilyError('familyModelPath must be a non-empty string', 'E_CLOSED_KEYS');
  }
  const c = changeInput.change;
  assertClosedKeys(c, CHANGE_KEYS, 'change', ['field']);
  if (!CHANGE_KINDS.includes(c.kind)) {
    throw new DerivedFamilyError(`unknown change.kind ${c.kind}`, 'E_CLOSED_KEYS');
  }
  if (typeof c.entity !== 'string' || !c.entity) {
    throw new DerivedFamilyError('change.entity must be a non-empty string', 'E_CLOSED_KEYS');
  }
  if ('field' in c && (typeof c.field !== 'string' || !c.field)) {
    throw new DerivedFamilyError('change.field must be a non-empty string', 'E_CLOSED_KEYS');
  }
  return c;
}

const genViewFor = (evidence) => String(evidence || '').replace(/\/([^/]+)\.view\.xml$/, '/_gen/_$1.view.xml');

// Canonical node construction: every node is {id, kind, generation, derivable, provenance}.
function buildModel({ family, shadows, layouts, change, graphRows }) {
  const nodes = new Map();
  const edges = new Map();
  const addNode = (id, kind, generation, derivable, provenance) => {
    if (!id) return id;
    if (nodes.has(id)) {
      const n = nodes.get(id);
      if (n.kind !== kind || n.generation !== generation || n.derivable !== derivable
          || n.provenance !== provenance) {
        throw new DerivedFamilyError(`conflicting node projection for ${id}`, 'E_MODEL');
      }
      return id;
    }
    nodes.set(id, { id, kind, generation, derivable, provenance });
    return id;
  };
  const addEdge = (from, to, kind, provenance, epistemic) => {
    if (!from || !to) return;
    const id = `${from}|${kind}|${to}`;
    if (!edges.has(id)) edges.set(id, { from, to, kind, provenance, epistemic });
  };

  const ormNodeId = (fqcn) => `orm:${fqcn}`;
  const artifactNodeId = (evidence) => `artifact:${evidence}`;

  // 1. Authoritative ORM sources from the derived family report (one per FQCN).
  for (const ent of family.entities) {
    const fqcn = ent.entity;
    const ormId = ormNodeId(fqcn);
    addNode(ormId, 'hand-override', 'not-generated', false, ent.ormSource ? 'structural' : 'platform-rule');
    for (const a of ent.artifacts) {
      if (!a.present || !a.evidence) continue;
      const artId = artifactNodeId(a.evidence);
      // delta-orm-view is a one-time VFS delta layer file preserved across regenerations;
      // the remaining 8 slots are regenerated on every codegen run.
      const isDelta = a.artifact === 'delta-orm-view';
      const kind = isDelta ? 'vfs-delta' : 'codegen';
      const generation = isDelta ? 'once' : 'every-regen';
      addNode(artId, kind, generation, true, a.provenance || family.provenance);
      addEdge(artId, ormId, 'derives-from', a.provenance || family.provenance, ent.epistemic || family.epistemic);
    }
  }

  // 2. Shadow declarations (113 notGenCode="true" -> 23 authoritative targets, noPropagation).
  for (const e of shadows.edges) {
    const shadowId = `shadow:${e.shadow.file}:${e.shadow.line}:${e.shadow.tableName}`;
    const targetId = ormNodeId(e.target.entity);
    addNode(shadowId, 'shadow', 'not-generated', false, e.provenance);
    if (!nodes.has(targetId)) addNode(targetId, 'hand-override', 'not-generated', false, e.provenance);
    addEdge(shadowId, targetId, 'shadows', e.provenance, e.epistemic);
  }

  // 3. Hand-written layout replace views + their generated view counterparts.
  //    `overrides`: hand-override layout -> codegen gen-view; `delta-overrides`:
  //    the delta layout layer -> hand-override view.
  for (const f of layouts.findings) {
    const handId = `artifact:${f.file}`;
    const genId = `artifact:${f.genView}`;
    addNode(handId, 'hand-override', 'not-generated', false, f.provenance);
    if (!nodes.has(genId)) addNode(genId, 'codegen', 'every-regen', true, family.provenance);
    addEdge(handId, genId, 'overrides', f.provenance, f.epistemic);
    const deltaId = `vfs-delta:${f.file}:${(f.replaceLayoutLines || []).join(',')}`;
    addNode(deltaId, 'vfs-delta', 'once', false, f.provenance);
    addEdge(deltaId, handId, 'delta-overrides', f.provenance, f.epistemic);
  }
  // The 241/242 delta attribution (`<table x:override="replace">`, not a layout replace).
  for (const d of layouts.summary.deltaAttribution || []) {
    const deltaId = `vfs-delta:${d.file}:${(d.replaceLines || []).join(',')}`;
    addNode(deltaId, 'vfs-delta', 'once', false, 'structural');
  }

  // 4. Optional unified artifact graph: measured/structural derives-from & overrides
  //    edges over existing nodes only (never fabricate graph-native nodes).
  let graphEdgeCount = 0;
  for (const r of graphRows) {
    if (!nodes.has(r.from_id) || !nodes.has(r.to_id)) continue;
    if (r.edge_kind !== 'derives-from' && r.edge_kind !== 'overrides') continue;
    addEdge(r.from_id, r.to_id, r.edge_kind, r.provenance, r.epistemic);
    graphEdgeCount++;
  }

  const orderedNodes = [...nodes.values()].sort((a, b) => utf8(a.id, b.id));
  const orderedEdges = [...edges.values()].sort((a, b) =>
    utf8(a.from, b.from) || utf8(a.kind, b.kind) || utf8(a.to, b.to));

  for (const n of orderedNodes) {
    if (!NODE_KINDS.includes(n.kind)) throw new DerivedFamilyError(`bad node kind ${n.kind}`, 'E_MODEL');
    if (!GENERATIONS.includes(n.generation)) throw new DerivedFamilyError(`bad generation ${n.generation}`, 'E_MODEL');
  }
  for (const e of orderedEdges) {
    if (!EDGE_KINDS.includes(e.kind)) throw new DerivedFamilyError(`bad edge kind ${e.kind}`, 'E_MODEL');
    if (!EPISTEMICS.includes(e.epistemic)) throw new DerivedFamilyError(`bad epistemic ${e.epistemic}`, 'E_MODEL');
  }

  return {
    nodes: orderedNodes,
    edges: orderedEdges,
    graphEdgeCount,
    byId: nodes,
  };
}

// Evidence-bearing P/D/F/V item. `reason` and `evidence` are plain strings so
// closed keys stay {id, reason, evidence} and epistemic stays explicit in reason.
function item(id, reason, evidence) {
  return { id, reason, evidence };
}

function projectSets({ family, shadows, layouts, change, model, graphRows, graphHash }) {
  const P = [];
  const D = [];
  const F = [];
  const V = [];
  const seen = { P: new Set(), D: new Set(), F: new Set(), V: new Set() };
  const push = (bucket, id, reason, evidence) => {
    const name = bucket === P ? 'P' : bucket === D ? 'D' : bucket === F ? 'F' : 'V';
    if (seen[name].has(id)) return;
    seen[name].add(id);
    bucket.push(item(id, reason, evidence));
  };

  // Resolve the change entity (FQCN or short name) against the family report.
  const ents = family.entities;
  const target = ents.find((e) => e.entity === change.entity)
    || ents.find((e) => shortEntity(e.entity) === change.entity)
    || null;
  const short = target ? shortEntity(target.entity) : change.entity;
  const layoutFinding = layouts.findings.find((f) => genViewFor(f.genView) === genViewFor(
    (target?.artifacts || []).find((a) => a.artifact === 'gen-view-xml')?.evidence || ''));
  const shadowEdges = shadows.edges.filter((e) => e.target.entity === target?.entity);
  const genView = target?.artifacts.find((a) => a.artifact === 'gen-view-xml')?.evidence || null;
  const deltaOrm = target?.artifacts.find((a) => a.artifact === 'delta-orm-view')?.evidence || null;
  const graphEvidence = `packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges (sha256=${graphHash})`;

  // ---- P: must-hand-edit set ---------------------------------------------------
  if (change.kind === 'add-column') {
    if (target) {
      push(P, `orm:${target.entity}`, 'measured (epistemic=measured): authoritative ORM declaration must be hand-edited to add the column', target.ormSource);
    }
    for (const e of shadowEdges) {
      push(P, `shadow:${e.shadow.file}:${e.shadow.line}:${e.shadow.tableName}`,
        `measured (epistemic=measured): shadow copy declares only ${e.shadow.fieldCount}/${e.target.fieldCount} fields; noPropagation=true, hand-edit required, reason=shadow-copy`,
        `${e.shadow.file}:${e.shadow.line} missingFromShadow=${e.missingFromShadow.join(',')}`);
    }
    if (layoutFinding) {
      const missing = ['delVersion', ...layoutFinding.nonAuditMissing];
      push(P, `hand-override:${layoutFinding.file}`,
        `measured (epistemic=measured): <layout x:override="replace"> at line(s) ${layoutFinding.replaceLayoutLines.join(',')} replaces generated form; new column must be hand-added to the replaced layout (missingProps=${layoutFinding.missingProps.length}, nonAuditMissing=${layoutFinding.nonAuditMissing.length})`,
        `${layoutFinding.file}#layout-replace missing=${missing.join(',') || 'none'}`);
    }
    if (target) {
      push(P, 'hand-synced-sql:deploy/sql',
        'platform-rule: hand-synced DDL is excluded from codegen (regenerate=never); hand-edit mysql/oracle/postgresql create scripts',
        'tools/data/change-patterns/add-persisted-field.json#D[hand-synced-sql]');
    }
  } else if (change.kind === 'add-state-transition') {
    push(P, `hand-override:${short}.StateMachine`,
      'heuristic: state machine bean (assertCan* / *TargetStatus / transitions) is a hand-maintained class, not codegen',
      'tools/data/change-patterns/add-state-transition-policy.json#P[state-machine-bean]');
    push(P, `hand-override:${short}BizModel.java`,
      'heuristic: BizModel / IBiz Java declaration must be hand-edited for the new state transition',
      'tools/data/change-patterns/add-state-transition-policy.json#P[biz-model-java]');
    push(P, `hand-override:${short}Processor.java`,
      'heuristic: Processor + app-service.beans.xml registration are hand-written',
      'tools/data/change-patterns/add-state-transition-policy.json#P[processor-java]');
  } else if (change.kind === 'add-action') {
    push(P, `hand-override:${short}.xbiz`,
      'heuristic: xbiz <mutation> declaration and <source> / BizModel @BizMutation are hand-written',
      'tools/data/change-patterns/add-action-processor.json#P[xbiz-mutation]');
    push(P, `hand-override:${short}Processor.java`,
      'heuristic: new Processor class + app-service.beans.xml registration are hand-written',
      'tools/data/change-patterns/add-action-processor.json#P[processor-java]');
  } else if (change.kind === 'override-delta-bean') {
    push(P, `hand-override:${short}._delta.beans.xml`,
      'heuristic: _vfs/_delta/<layer> bean override is hand-maintained (regenerate=never)',
      'tools/data/change-patterns/override-delta-bean.json#P[delta-beans-xml]');
    push(P, `hand-override:${short}DerivedClass.java`,
      'heuristic: subclass preserving the base bean id is hand-written',
      'tools/data/change-patterns/override-delta-bean.json#P[derived-class-java]');
  } else if (change.kind === 'add-config-key') {
    push(P, `hand-override:${short}Constants`,
      'heuristic: String CONFIG_* declaration is a hand-maintained constant',
      'tools/data/change-patterns/add-config-key-switch.json#P[config-constant]');
    push(P, `hand-override:${short}Configs`,
      'heuristic: AppConfig.var(...) accessor is hand-written',
      'tools/data/change-patterns/add-config-key-switch.json#P[config-accessor]');
  }

  // ---- D: regenerate set (distinguishes every-regen vs once) --------------------
  if (change.kind === 'add-column') {
    const codegenRules = [
      ['derived-gen-entity', 'every-regen'],
      ['derived-gen-view', 'every-regen'],
      ['derived-xmeta', 'every-regen'],
      ['derived-xmeta-template', 'every-regen'],
      ['derived-i18n', 'every-regen'],
      ['derived-input-bean', 'every-regen'],
      ['derived-output-bean', 'every-regen'],
    ];
    if (target) for (const [ruleId, generation] of codegenRules) {
      const a = target.artifacts.find((x) => x.ruleId === ruleId);
      push(D, `regenerate:every-regen:${ruleId}:${short}`,
        `measured (epistemic=measured): codegen node generation=every-regen derives-from authoritative ORM; evidence=${a?.evidence || 'absent-slot'}; epistemic=measured`,
        a?.evidence || `tools/data/derived-family-report.json#missing[${ruleId}]`);
    }
    // once: VFS delta layer + once-created generated layout pair (not every-regen)
    if (deltaOrm) {
      const n = model.byId.get(`artifact:${deltaOrm}`);
      push(D, `regenerate:once:derived-delta-orm:${short}`,
        `measured (epistemic=measured): vfs-delta node generation=once; one-time delta ORM view preserved across regenerations (not every-regen)`,
        `${deltaOrm} epistemic=${n?.provenance || 'platform-rule'}`);
    }
    if (genView) {
      push(D, `regenerate:once:gen-view-layout-pair:${short}`,
        'measured (epistemic=measured): gen-view / hand-override layout-replace pair is refreshed once on layout delta change, not on every ORM regen',
        `${genView} <-> ${layoutFinding?.file || 'no-layout-replace'}`);
    }
  } else if (change.kind === 'add-state-transition') {
    push(D, 'regenerate:every-regen:derived-state-dict',
      'heuristic: new enum state values regenerate dictionary entries (codegen:dict-from-state-machine, conditional)',
      'tools/data/change-patterns/add-state-transition-policy.json#D[derived-state-dict]');
    push(D, 'regenerate:once:i18n-state-labels',
      'heuristic: i18n label rows are a once-created delta layer hand-synced to the new state label',
      'tools/data/derived-family-report.json#summary.byRule[derived-i18n]');
  } else if (change.kind === 'add-action') {
    push(D, 'regenerate:once:derived-auth-label',
      'heuristic: new declared action receives default E:mutation|E:action auth label once (platform-rule:default-auth, regenerate=conditional)',
      'tools/data/change-patterns/add-action-processor.json#D[derived-auth-label]');
  } else if (change.kind === 'override-delta-bean') {
    push(D, 'regenerate:once:derived-delta-override',
      'heuristic: vfs-delta generation=once; delta file replaces or x:extends=super merges the base bean (regenerate=never, not every-regen)',
      'tools/data/change-patterns/override-delta-bean.json#D[derived-delta-override]');
  } else if (change.kind === 'add-config-key') {
    push(D, 'regenerate:once:derived-strict-error',
      'heuristic: STRICT mode registers erp.err.* code once (platform-rule:strict-config, regenerate=conditional)',
      'tools/data/change-patterns/add-config-key-switch.json#D[derived-strict-error]');
  }

  // ---- F: dependency impact set ----------------------------------------------
  const incident = (nodeId) => model.edges.filter((e) => e.from === nodeId || e.to === nodeId);
  if (change.kind === 'add-column' && target) {
    const ormId = `orm:${target.entity}`;
    const relatedEdges = ormId ? incident(ormId) : [];
    const derives = relatedEdges.filter((e) => e.kind === 'derives-from');
    push(F, `F:derives-from:${short}`,
      `measured (epistemic=measured): ${derives.length} codegen/vfs-delta nodes derive-from the authoritative ORM (epistemic=measured)`,
      `tools/data/derived-family-report.json#entities[${short}].artifacts`);
    push(F, `F:view-col:${short}`,
      'measured (epistemic=measured): view-col display dependencies will-show-after-regen (M1) when the generated form refreshes',
      genView || 'tools/data/derived-family-report.json#summary.byRule[derived-gen-view]');
    if (layoutFinding) {
      push(F, `F:layout-replace:${short}`,
        `measured (epistemic=measured): conditional hand layout x:override="replace" hides generated props (missingProps=${layoutFinding.missingProps.length}, nonAuditMissing=${layoutFinding.nonAuditMissing.length})`,
        `${layoutFinding.file}#layout-replace`);
    }
    if (shadowEdges.length) {
      push(F, `F:shadow-copy:${short}`,
        `measured (epistemic=measured): ${shadowEdges.length} notGenCode="true" shadow declarations do not propagate master fields (noPropagation=true)`,
        shadowEdges.map((e) => `${e.shadow.file}:${e.shadow.line}`).join(','));
    }
  } else if (change.kind === 'add-state-transition') {
    for (const via of ['calls', 'overrides', 'binds-by-name', 'injects']) {
      push(F, `F:${via}:${short}`,
        `heuristic: pattern mechanism via=${via} (M11/M10/M5/M6) dependency impact on state transition`,
        `${graphEvidence}; tools/data/change-patterns/add-state-transition-policy.json#F[${via}]`);
    }
  } else if (change.kind === 'add-action') {
    for (const via of ['view-action', 'grants', 'injects', 'calls']) {
      push(F, `F:${via}:${short}`,
        `heuristic: pattern mechanism via=${via} (M6/M12/M6/M11) dependency impact on new action`,
        `${graphEvidence}; tools/data/change-patterns/add-action-processor.json#F[${via}]`);
    }
  } else if (change.kind === 'override-delta-bean') {
    for (const via of ['injects', 'overrides', 'delta-overrides']) {
      push(F, `F:${via}:${short}`,
        `heuristic: reverse dependency impact via=${via} (M9/M10/M8) on the overridden bean`,
        `${graphEvidence}; tools/data/change-patterns/override-delta-bean.json#F[${via}]`);
    }
  } else if (change.kind === 'add-config-key') {
    for (const via of ['consumer', 'application-defaults']) {
      push(F, `F:${via}:${short}`,
        `heuristic: config dependency impact via=${via} (reverse consumer / forward application-defaults)`,
        `tools/data/change-patterns/add-config-key-switch.json#F[${via}]`);
    }
  }
  // Graph-backed incident delta-overrides / overrides evidence when available.
  const graphOverrides = graphRows.filter((r) =>
    r.edge_kind === 'overrides' && (r.from_id.includes(short) || r.to_id.includes(short)));
  if (graphOverrides.length && target) {
    push(F, `F:graph-overrides:${short}`,
      `measured (epistemic=measured): ${graphOverrides.length} graph overrides edge(s) incident to ${short}`,
      `${graphEvidence} sample=${graphOverrides[0].from_id}->${graphOverrides[0].to_id}`);
  }

  // ---- V: verification obligations -------------------------------------------
  const vByKind = {
    'add-column': ['MC-01', 'MC-02', 'MC-03', 'MC-04', 'MC-05', 'matrix-test', 'entity-_cases'],
    'add-state-transition': ['fsm-check', 'MC-06', 'matrix-test', 'entity-_cases'],
    'add-action': ['feat-attr', 'test-cases', 'entity-_cases'],
    'override-delta-bean': ['delta-override-test', 'entity-_cases'],
    'add-config-key': ['config-key-no-consumer', 'test-yaml-override', 'entity-_cases'],
  };
  if (target) for (const v of vByKind[change.kind]) {
    push(V, `V:${v}:${short}`,
      `heuristic: verification obligation ${v} for ${change.kind} on ${short} (epistemic=heuristic; pattern owns the obligation, execution belongs to checkers/test runners)`,
      `tools/data/change-patterns/${{
        'add-column': 'add-persisted-field',
        'add-state-transition': 'add-state-transition-policy',
        'add-action': 'add-action-processor',
        'override-delta-bean': 'override-delta-bean',
        'add-config-key': 'add-config-key-switch',
      }[change.kind]}.json#V`);
  }
  if (change.kind === 'add-column' && layoutFinding) {
    push(V, `V:layout-missing-props:${short}`,
      `measured (epistemic=measured): hand layout replace must be checked for missingProps=${layoutFinding.missingProps.length} (nonAuditMissing=${layoutFinding.nonAuditMissing.length})`,
      `${layoutFinding.file}#missingProps`);
  }
  if (change.kind === 'add-column') {
    const missingSlots = (target?.artifacts || []).filter((a) => !a.present);
    if (missingSlots.length) {
      push(V, `V:missing-derived-slots:${short}`,
        `measured (epistemic=measured): ${missingSlots.length} codegen slot(s) absent on pinned HEAD (InputBean/OutputBean path drift), verify before regenerating`,
        missingSlots.map((a) => a.expected).join(','));
    }
  }

  return { P, D, F, V };
}

function graphEvidenceRows(graphPath) {
  if (!graphPath) return { rows: [], hash: 'absent' };
  if (!existsSync(graphPath)) {
    throw new DerivedFamilyError(`missing graph: ${graphPath}`, 'E_IO');
  }
  const bytes = readFileSync(graphPath);
  const hash = sha256(bytes);
  const db = new DatabaseSync(graphPath, { readOnly: true });
  try {
    const rows = db.prepare(
      'select from_id, to_id, edge_kind, via, provenance, epistemic from artifact_edges where edge_kind in (?, ?)',
    ).all('derives-from', 'overrides').map((r) => ({ ...r }));
    return { rows, hash };
  } finally {
    db.close();
  }
}

export function computeDerivedFamilyModel(opts) {
  const family = readJson(opts.model, 'derived-family-report.json');
  const shadows = readJson(opts.shadows, 'shadow-entities-report.json');
  const layouts = readJson(opts.layouts, 'layout-override-report.json');
  const changeInput = readJson(opts.change, 'derived-change-input-v1');
  const change = validateInputs(changeInput);
  for (const [obj, schema, label] of [
    [family, 'derived-family-report-v1', 'derived-family-report.json'],
    [shadows, 'shadow-entities-report-v1', 'shadow-entities-report.json'],
    [layouts, 'layout-override-report-v1', 'layout-override-report.json'],
  ]) {
    if (obj.schema !== schema) throw new DerivedFamilyError(`${label}.schema must be ${schema}`, 'E_SCHEMA');
  }

  const graphPath = opts.graph === null ? DEFAULT_GRAPH : opts.graph;
  const { rows: graphRows, hash: graphHash } = graphEvidenceRows(graphPath);
  const sources = {
    derivedFamilyReport: readFileSync(opts.model),
    shadowEntitiesReport: readFileSync(opts.shadows),
    layoutOverrideReport: readFileSync(opts.layouts),
    artifactGraphSqlite: graphHash,
  };
  const sourceHeads = Object.fromEntries(
    Object.entries(sources).map(([k, v]) => [k, typeof v === 'string' ? v : sha256(v)]),
  );

  const model = buildModel({ family, shadows, layouts, change, graphRows });
  const sets = projectSets({ family, shadows, layouts, change, model: model, graphRows, graphHash });
  for (const k of SETS_KEYS) {
    for (const entry of sets[k]) {
      assertClosedKeys(entry, SET_ITEM_KEYS, `sets.${k}[]`);
      if (!entry.id || !entry.reason || !entry.evidence) {
        throw new DerivedFamilyError(`sets.${k} item missing id/reason/evidence`, 'E_MODEL');
      }
    }
  }

  // runId = df- + sha256(canonicalJson(input))[0:16], deterministic, no timestamps.
  const input = { changeInput, sourceHeads };
  const report = {
    schema: 'derived-family-model-v1',
    runId: 'df-' + sha256(canonicalJson(input)).slice(0, 16),
    sourceHeads,
    nodes: model.nodes,
    edges: model.edges,
    sets,
  };
  assertClosedKeys(report, MODEL_TOP_KEYS, 'derived-family-model-v1');
  return { report, model, sets };
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
    const { report, sets } = computeDerivedFamilyModel(opts);
    if (opts.strict && (sets.P.length === 0 || sets.D.length === 0)) {
      throw new DerivedFamilyError(
        `strict: zero denominator (P=${sets.P.length}, D=${sets.D.length})`,
        'E_STRICT',
        1,
      );
    }
    const text = JSON.stringify(sortDeep(report), null, 2) + '\n';
    if (opts.out) {
      mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      writeFileSync(opts.out, text, 'utf8');
      console.log(
        `derived-family: ${report.runId} nodes=${report.nodes.length} edges=${report.edges.length} ` +
          `P=${sets.P.length} D=${sets.D.length} F=${sets.F.length} V=${sets.V.length} out=${opts.out}`,
      );
    } else {
      process.stdout.write(text);
    }
    return 0;
  } catch (e) {
    console.error(`${PROGRAM}: ${e instanceof DerivedFamilyError ? e.message : (e?.message || e)}`);
    return e instanceof DerivedFamilyError ? e.exit : 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
