#!/usr/bin/env node
// build-artifact-graph.mjs — M2-WI5 unified artifact graph `erp-artifact-graph-v1`
// (plan docs/plans/erp-change-impact/2026-12-27-1100-wi5-artifact-graph-plan.md;
// ruling docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md 裁决二;
// owner doc docs/architecture/knowledge-query.md §Derived Artifact Graph).
//
// Join-only builder over the registered analyzed/ data faces — ZERO source parsing
// (ruling condition 3). Deterministic: content-addressed edge ids, sorted outputs,
// no timestamps. Every edge carries provenance (structural | name-match |
// platform-rule) and epistemic (measured | heuristic; structural edges are ≤
// measured; name-match edges are ALWAYS heuristic and query-filterable). Unresolved
// joins are recorded explicitly per edge (unresolved=1), never guessed (ruling 3).
//
// Storage: wholesale replace into the artifact graph tables
// (packages/kms-search ARTIFACT_GRAPH_SCHEMA) through Store.replaceArtifactGraph.
// The builder opens the db via openStore (never bare DatabaseSync) and never writes
// nop_resources / nop_resource_edges (ruling condition 6). The db file is a separate
// artifact-graph.sqlite next to the index db: the index build swaps kb.sqlite
// wholesale (store.ts rebuildAtomically), which would wipe artifact tables living
// inside it — see plan prereqs and knowledge-query.md §Derived Artifact Graph.
//
//   node tools/build-artifact-graph.mjs --analyzed analyzed [--db <sqlite>] [--verify] [--json]
//
// Exit codes: 0 clean; 1 usage/config error; 2 verification failure.

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { openStore } from '../packages/kms-search/src/store.ts';
import { ARTIFACT_GRAPH_SCHEMA_VERSION } from '../packages/kms-search/src/tables.ts';

export const TOOL = { name: 'build-artifact-graph', version: '1.0.0' };

// ---- closed vocabularies (owner doc §Derived Artifact Graph; audit §2.11) -------

export const ARTIFACT_NODE_TYPES = [
  'orm-entity',
  'orm-field',
  'xmeta-prop',
  'xbiz-action',
  'bean',
  'java-class',
  'java-method',
  'state-transition',
  'dict',
  'config-key',
  'view-col',
  'page',
  'i18n-key',
  'auth-label',
  'test',
  'feature',
];

export const ARTIFACT_EDGE_KINDS = [
  'derives-from',
  'binds-by-name',
  'injects',
  'calls',
  'overrides',
  'delta-overrides',
  'displays',
  'validates-by-dict',
  'grants',
  'tested-by',
  'covers',
];

export const ARTIFACT_PROVENANCE = ['structural', 'name-match', 'platform-rule'];
export const ARTIFACT_EPISTEMIC = ['measured', 'heuristic'];

// ---- epistemic decision table (plan Phase 1; knowledge-surface-epistemics §2/§3) --
//
// string-binding source edges: resolutionTier maps to (provenance, epistemic). The
// map must be EXHAUSTIVE over observed tiers; any unmapped tier refuses the build
// (fail-fast) so `measured` can never leak from an unmapped provenance channel.
// Tier-less literal edges (action-action / action-bean / feature-action: 311 of 636)
// are measured literal references → structural/measured. Name joins this builder
// performs ACROSS faces are name-match/heuristic (honest downgrade of the 13 audit
// §4.1 name-match alignment points); declared structural references carried inside a
// source record (dict ormRefs, meta/view source.entity+field, feature→tc lists) are
// structural/measured per the plan decision table.

const SB_TIER_MAP = {
  'xbiz-declared': { provenance: 'structural', epistemic: 'measured' },
  'bizmodel-annotation': { provenance: 'name-match', epistemic: 'heuristic' },
  'codegen-crud': { provenance: 'platform-rule', epistemic: 'heuristic' },
};

// tier-less literal string-binding edge types → structural/measured (plan Phase 1)
const SB_TIERLESS_TYPES = new Set(['action-action', 'action-bean', 'feature-action']);

/** Decision table for one string-binding edge. Unknown tier → refuse (fail-fast). */
export function stringBindingEpistemic(edge) {
  if (edge.resolutionTier === undefined || edge.resolutionTier === null) {
    if (SB_TIERLESS_TYPES.has(edge.type))
      return { provenance: 'structural', epistemic: 'measured' };
    throw new Error(
      `stringBindingEpistemic: unmapped tier-less string-binding type '${edge.type}' — refusing (fail-fast tier map)`,
    );
  }
  const mapped = SB_TIER_MAP[edge.resolutionTier];
  if (!mapped)
    throw new Error(
      `stringBindingEpistemic: unmapped resolutionTier '${edge.resolutionTier}' — refusing (fail-fast tier map)`,
    );
  return mapped;
}

/** Content-addressed edge id: sha256(from|type|to|via)[0:16] (rowHash precedent). */
export function artifactEdgeId(from, kind, to, via) {
  return (
    'ag-' +
    createHash('sha256')
      .update(`${from}\u0000${kind}\u0000${to}\u0000${via ?? ''}`, 'utf8')
      .digest('hex')
      .slice(0, 16)
  );
}

// ---- input face loading (read-only; a face file set absent → honest absence) ----

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** All *.json files in a face dir whose parsed body has `key` as an own property. */
function faceJsonFiles(dir, key) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    try {
      const doc = readJson(path.join(dir, ent.name));
      if (doc && typeof doc === 'object' && key in doc) out.push(path.join(dir, ent.name));
    } catch {
      /* unreadable face file: skip, reported via face counts */
    }
  }
  return out;
}

// ---- graph build ----------------------------------------------------------------

class GraphBuilder {
  constructor() {
    this.nodes = new Map(); // id -> { id, type, label, sourceRef }
    this.edges = new Map(); // id -> { id, fromId, toId, edgeKind, via, provenance, epistemic, unresolved }
    this.unresolved = new Map(); // `${kind}\u0000${reason}` -> count
    this.faceCounts = {};
  }

  node(id, type, label, sourceRef = null) {
    if (!this.nodes.has(id)) this.nodes.set(id, { id, type, label: label ?? id, sourceRef });
    return id;
  }

  /** Record an unresolved join explicitly (never guessed, never dropped silently). */
  unresolvedJoin(kind, reason) {
    const key = `${kind}\u0000${reason}`;
    this.unresolved.set(key, (this.unresolved.get(key) ?? 0) + 1);
  }

  edge(fromId, toId, edgeKind, via, prov, epi, unresolved = false) {
    const id = artifactEdgeId(fromId, edgeKind, toId, via);
    if (this.edges.has(id)) return id;
    this.edges.set(id, {
      id,
      fromId,
      toId,
      edgeKind,
      via: via ?? '',
      provenance: prov,
      epistemic: epi,
      unresolved: unresolved ? 1 : 0,
    });
    return id;
  }
}

function entityShortName(qualified) {
  const idx = qualified.lastIndexOf('.');
  return idx >= 0 ? qualified.slice(idx + 1) : qualified;
}

function buildGraph(analyzedDir) {
  const g = new GraphBuilder();

  // ---- face: erp-orm (entities / fields / dicts / i18n) ------------------------
  const ormDir = path.join(analyzedDir, 'erp-orm');
  const ormFieldIds = new Map(); // `${qualifiedEntity}.${field}` -> node id
  for (const file of faceJsonFiles(ormDir, 'entities')) {
    const doc = readJson(file);
    g.faceCounts[`orm:${path.basename(file)}`] = doc.entities.length;
    for (const ent of doc.entities) {
      g.node(`orm-entity:${ent.name}`, 'orm-entity', ent.displayName || entityShortName(ent.name), ent.source?.file ?? null);
      for (const [i18nKey] of Object.entries(ent.i18n ?? {}))
        g.node(`i18n-key:${ent.name}#${i18nKey}`, 'i18n-key', `${entityShortName(ent.name)}#${i18nKey}`, ent.source?.file ?? null);
      for (const f of ent.fields ?? []) {
        const fId = g.node(`orm-field:${ent.name}.${f.name}`, 'orm-field', f.displayName || f.name, f.source?.file ?? null);
        ormFieldIds.set(`${ent.name}.${f.name}`, fId);
        // view/meta faces reference the SHORT entity name — index both spellings
        ormFieldIds.set(`${entityShortName(ent.name)}.${f.name}`, fId);
      }
    }
    for (const dict of doc.dicts ?? []) {
      g.node(`dict:${dict.name}`, 'dict', dict.label || dict.name, dict.source?.file ?? null);
    }
  }

  // ---- face: erp-config (dictionaries with ormRefs, config keys with consumers) --
  const cfgDir = path.join(analyzedDir, 'erp-config');
  for (const file of faceJsonFiles(cfgDir, 'dictionaries')) {
    const doc = readJson(file);
    for (const dict of doc.dictionaries ?? []) {
      g.node(`dict:${dict.name}`, 'dict', dict.label || dict.name, dict.source?.file ?? null);
      // dict→field: declared structural references inside the dict record
      // (plan decision table: dict→field = structural/measured)
      for (const ref of dict.ormRefs ?? []) {
        const fId = ormFieldIds.get(`${ref.entity}.${ref.prop}`);
        if (!fId) {
          g.unresolvedJoin('validates-by-dict', `${dict.name}→${ref.entity}.${ref.prop}`);
          continue;
        }
        g.edge(`dict:${dict.name}`, fId, 'validates-by-dict', 'orm-ref', 'structural', 'measured');
      }
    }
  }
  const keyFiles = faceJsonFiles(cfgDir, 'keys');
  const javaClassByPath = new Map(); // filled later from codegraph; config edges deferred
  const pendingConfigConsumers = [];
  for (const file of keyFiles) {
    const doc = readJson(file);
    for (const key of doc.keys ?? []) {
      const kId = g.node(`config-key:${key.key}`, 'config-key', key.key, null);
      for (const c of key.consumers ?? []) {
        if (typeof c.file === 'string' && c.file.includes('/test/'))
          pendingConfigConsumers.push({ kId, file: c.file, symbol: c.symbol });
      }
    }
  }

  // ---- face: erp-model (xmeta props, view pages/cols) ---------------------------
  const modelDir = path.join(analyzedDir, 'erp-model');
  // delta pairing is two-pass: base cols and their delta overrides live in different
  // module files, so all cols are collected first and paired afterwards
  const viewColsByKey = new Map(); // `${entity}\u0000${gridId}\u0000${colId}` -> { baseId, deltas[] }
  for (const file of faceJsonFiles(modelDir, 'meta')) {
    const doc = readJson(file);
    for (const [entName, meta] of Object.entries(doc.meta ?? {})) {
      const qualified = meta.entityName ?? entName;
      for (const f of meta.fields ?? []) {
        const pId = g.node(`xmeta-prop:${qualified}.${f.name}`, 'xmeta-prop', f.displayName || f.name, f.source?.file ?? null);
        // declared structural reference (source.entity + source.field) inside the
        // xmeta record — same rationale as dict→field (structural/measured); a
        // record without the declared reference falls back to the honest name join.
        const srcField = f.source?.field ?? null;
        const targetId = srcField ? ormFieldIds.get(`${f.source.entity ?? qualified}.${srcField}`) : null;
        if (!targetId) {
          const nameKey = `${qualified}.${f.name}`;
          const fallback = ormFieldIds.get(nameKey);
          if (fallback) g.edge(pId, fallback, 'derives-from', 'name-join', 'name-match', 'heuristic');
          else g.unresolvedJoin('derives-from', `xmeta-prop:${qualified}.${f.name}`);
        } else {
          g.edge(pId, targetId, 'derives-from', 'xmeta-source', 'structural', 'measured');
        }
      }
    }
    for (const [entName, view] of Object.entries(doc.view ?? {})) {
      const seenPages = new Set();
      for (const grid of view.grids ?? []) {
        for (const col of grid.cols ?? []) {
          const viewFile = col.source?.file;
          if (!viewFile) continue;
          const pId = g.node(`page:${viewFile}`, 'page', path.basename(viewFile), viewFile);
          seenPages.add(pId);
          const cId = g.node(
            `view-col:${viewFile}#${grid.id}/${col.id}`,
            'view-col',
            col.label ?? col.id,
            viewFile,
          );
          const fieldRef = col.source?.field ? `${col.source.entity ?? entName}.${col.source.field}` : null;
          const fId = fieldRef ? ormFieldIds.get(fieldRef) : null;
          if (fId) {
            // declared structural reference inside the view col record
            g.edge(cId, fId, 'displays', 'col-source', 'structural', 'measured');
            // page-level displays: the page shows the field through this grid col
            g.edge(pId, fId, 'displays', 'grid-col', 'structural', 'measured');
          } else if (fieldRef) {
            g.unresolvedJoin('displays', `${viewFile}#${grid.id}/${col.id}→${fieldRef}`);
          }
          // delta pairing deferred to the second pass below
          const layer = col.source?.layer ?? 'base';
          const key = `${entName}\u0000${grid.id}\u0000${col.id}`;
          const slot = viewColsByKey.get(key) ?? { baseId: null, deltas: [] };
          if (layer === 'base') {
            if (!slot.baseId) slot.baseId = cId;
          } else if (!slot.deltas.includes(cId)) slot.deltas.push(cId);
          viewColsByKey.set(key, slot);
        }
      }
    }
  }
  // second pass: a non-base layer col overrides the same (entity, grid, col id) base
  // col — pairing across delta layers is a name join within the view face (honest:
  // name-match/heuristic; the source.layer delta chain is the evidence)
  let unpairedDeltaCols = 0;
  for (const slot of viewColsByKey.values()) {
    if (!slot.baseId) {
      unpairedDeltaCols += slot.deltas.length;
      continue;
    }
    for (const d of slot.deltas) {
      if (d !== slot.baseId) g.edge(d, slot.baseId, 'delta-overrides', 'layer-pair', 'name-match', 'heuristic');
    }
  }
  if (unpairedDeltaCols)
    g.unresolvedJoin('delta-overrides', 'unpaired-delta-col(s): no (entity, grid, col) base key in the model face');

  // ---- face: erp-assembly (xbiz actions, beans) --------------------------------
  const asmDir = path.join(analyzedDir, 'erp-assembly');
  const beanIds = new Map(); // bean id or class -> node id
  const pendingBeanClasses = []; // bean→java-class edges deferred until codegraph loads
  for (const file of faceJsonFiles(asmDir, 'files')) {
    const doc = readJson(file);
    for (const rec of doc.files ?? []) {
      for (const bean of rec.beans ?? []) {
        const key = bean.class ?? bean.id;
        if (!key) continue;
        const bId = g.node(`bean:${bean.id ?? bean.class}`, 'bean', bean.id ?? bean.class, rec.file ?? null);
        if (!beanIds.has(bean.id)) beanIds.set(bean.id, bId);
        if (!beanIds.has(key)) beanIds.set(key, bId);
        // bean → java-class: the declared bean class joined by exact qualified name
        // across faces is a name join (honest downgrade); resolution is deferred to
        // the post-codegraph pass below
        if (bean.class) pendingBeanClasses.push({ bId, clsId: `java-class:${bean.class}`, beanId: bean.id ?? bean.class });
      }
    }
  }
  const actionIds = new Map(); // `${entity}#${name}` -> node id
  for (const file of faceJsonFiles(asmDir, 'actions')) {
    const doc = readJson(file);
    for (const action of doc.actions ?? []) {
      if (!action.entity || !action.name) continue;
      const aId = g.node(`xbiz-action:${action.entity}#${action.name}`, 'xbiz-action', `${action.entity}#${action.name}`, action.file ?? null);
      actionIds.set(`${action.entity}#${action.name}`, aId);
      // view-face string bindings use the `Entity__action` spelling — index both
      actionIds.set(`${action.entity}__${action.name}`, aId);
      // declared permission labels inside the xbiz record → grants (structural)
      for (const perm of action.permissions ?? []) {
        const lId = g.node(`auth-label:${perm}`, 'auth-label', perm, action.file ?? null);
        g.edge(lId, aId, 'grants', 'xbiz-permission', 'structural', 'measured');
      }
    }
  }

  // ---- face: erp-string-bindings (636 edges → tier-mapped projections) ----------
  const sbDir = path.join(analyzedDir, 'erp-string-bindings');
  for (const file of faceJsonFiles(sbDir, 'edges')) {
    const doc = readJson(file);
    for (const sb of doc.edges ?? []) {
      const { provenance, epistemic } = stringBindingEpistemic(sb);
      let fromId = null;
      let toId = null;
      let unresolved = false;
      if (sb.type === 'view-action') {
        // from = `<viewFile>:<line>` literal reference → page node by file path
        const viewFile = String(sb.from ?? '').replace(/:\d+$/, '');
        fromId = g.nodes.has(`page:${viewFile}`) ? `page:${viewFile}` : null;
        if (!fromId) {
          fromId = g.node(`page:${viewFile}`, 'page', path.basename(viewFile), viewFile);
          unresolved = true; // page not seen in the model face: dangling reference
        }
        toId = actionIds.get(sb.to) ?? null;
        if (!toId) {
          g.unresolvedJoin('binds-by-name', `view-action→${sb.to}`);
          unresolved = true;
          toId = `xbiz-action:${sb.to}`;
        }
        g.edge(fromId, toId, 'binds-by-name', sb.via, provenance, epistemic, unresolved || !actionIds.has(sb.to));
      } else if (sb.type === 'action-action') {
        fromId = actionIds.get(sb.from) ?? null;
        toId = actionIds.get(sb.to) ?? null;
        if (!fromId || !toId) {
          g.unresolvedJoin('binds-by-name', `action-action ${sb.from}→${sb.to}`);
          unresolved = true;
        }
        g.edge(
          fromId ?? `xbiz-action:${sb.from}`,
          toId ?? `xbiz-action:${sb.to}`,
          'binds-by-name',
          sb.via,
          provenance,
          epistemic,
          unresolved,
        );
      } else if (sb.type === 'action-bean') {
        fromId = actionIds.get(sb.from) ?? null;
        toId = beanIds.get(sb.to) ?? null;
        if (!fromId || !toId) {
          g.unresolvedJoin('injects', `action-bean ${sb.from}→${sb.to}`);
          unresolved = true;
        }
        g.edge(
          fromId ?? `xbiz-action:${sb.from}`,
          toId ?? `bean:${sb.to}`,
          'injects',
          sb.via,
          provenance,
          epistemic,
          unresolved,
        );
      } else if (sb.type === 'feature-action') {
        fromId = g.nodes.has(`feature:${sb.from}`) ? `feature:${sb.from}` : g.node(`feature:${sb.from}`, 'feature', sb.from, sb.file ?? null);
        toId = actionIds.get(sb.to) ?? null;
        if (!toId) {
          g.unresolvedJoin('binds-by-name', `feature-action→${sb.to}`);
          unresolved = true;
          toId = `xbiz-action:${sb.to}`;
        }
        g.edge(fromId, toId, 'binds-by-name', sb.via, provenance, epistemic, unresolved);
      } else {
        throw new Error(
          `buildGraph: unmapped string-binding type '${sb.type}' — refusing (fail-fast vocabulary)`,
        );
      }
    }
  }

  // ---- face: erp-feature-registry (features, test cases → covers) ---------------
  const frDir = path.join(analyzedDir, 'erp-feature-registry');
  let featuresFaceLoaded = false;
  for (const file of faceJsonFiles(frDir, 'features')) {
    const doc = readJson(file);
    featuresFaceLoaded = featuresFaceLoaded || (doc.features ?? []).length > 0;
    for (const f of doc.features ?? [])
      g.node(`feature:${f.id}`, 'feature', f.title || f.id, f.source ?? null);
  }
  for (const file of faceJsonFiles(frDir, 'testCases')) {
    const doc = readJson(file);
    for (const tc of doc.testCases ?? []) {
      const tId = g.node(`test:${tc.id}`, 'test', tc.id, null);
      // feature→tc: declared structural list inside the test-case record
      // (plan decision table: feature→tc = structural/measured)
      for (const featId of tc.features ?? []) {
        const fId = g.nodes.has(`feature:${featId}`) ? `feature:${featId}` : g.node(`feature:${featId}`, 'feature', featId, null);
        // a feature id outside the features face is an unresolved endpoint (recorded,
        // not guessed) — the declared list itself stays structural/measured
        g.edge(fId, tId, 'covers', 'tc-feature-list', 'structural', 'measured', !g.nodes.has(`feature:${featId}`));
      }
    }
  }

  // ---- face: erp-knowledge (state transitions) ----------------------------------
  const knDir = path.join(analyzedDir, 'erp-knowledge');
  for (const file of faceJsonFiles(knDir, 'objects')) {
    const doc = readJson(file);
    for (const obj of doc.objects ?? []) {
      const stateId = obj.anchors?.stateId;
      if (!stateId) continue;
      const src = obj.anchors?.sourceFile ?? obj.id;
      g.node(`state-transition:${src}#${stateId}`, 'state-transition', `${src}#${stateId}`, src);
    }
  }

  // ---- face: erp-codegraph (java classes/methods, calls, inheritances) ----------
  const cgDir = path.join(analyzedDir, 'erp-codegraph');
  const symbolsFile = path.join(cgDir, 'symbols.ndjson');
  const classQns = new Set();
  const pendingMethodParents = []; // method→class containment resolved after the scan
  if (existsSync(symbolsFile)) {
    for (const line of readFileSync(symbolsFile, 'utf8').split('\n')) {
      if (!line) continue;
      const s = JSON.parse(line);
      if (s.kind === 'CLASS') {
        g.node(`java-class:${s.qualifiedName}`, 'java-class', s.name, s.filePath ?? null);
        classQns.add(s.qualifiedName);
        javaClassByPath.set(s.filePath, `java-class:${s.qualifiedName}`);
      } else if (s.kind === 'METHOD') {
        g.node(`java-method:${s.qualifiedName}`, 'java-method', s.name, s.filePath ?? null);
        // method → declaring class: same-face containment, derived from the
        // `Class.method` qualified-name prefix (parentId is null on the export);
        // structural, resolved after the full class scan below
        pendingMethodParents.push(s.qualifiedName);
      }
    }
    // longest-prefix containment: strip trailing `.name` segments until the prefix
    // is a declared CLASS qualified name
    for (const mq of pendingMethodParents) {
      let qn = mq;
      for (;;) {
        const idx = qn.lastIndexOf('.');
        if (idx <= 0) { g.unresolvedJoin('derives-from', `java-method:${mq} has no declaring class in the codegraph export`); break; }
        qn = qn.slice(0, idx);
        if (classQns.has(qn)) {
          g.edge(`java-method:${mq}`, `java-class:${qn}`, 'derives-from', 'symbol-parent', 'structural', 'measured');
          break;
        }
      }
    }
  }
  // deferred bean→java-class edges now that java classes are known
  for (const { bId, clsId, beanId } of pendingBeanClasses) {
    if (g.nodes.has(clsId)) g.edge(bId, clsId, 'derives-from', 'bean-class', 'name-match', 'heuristic');
    else g.unresolvedJoin('derives-from', `bean:${beanId}→${clsId.slice('java-class:'.length)}`);
  }

  // deferred config-key tested-by edges now that java classes are known
  for (const { kId, file: consumerFile } of pendingConfigConsumers) {
    const clsId = javaClassByPath.get(consumerFile) ?? javaClassByPath.get(`./${consumerFile}`);
    if (!clsId) {
      g.unresolvedJoin('tested-by', `${kId}→${consumerFile}`);
      continue;
    }
    // cross-face path join → honest name-match/heuristic
    g.edge(kId, clsId, 'tested-by', 'consumer-path', 'name-match', 'heuristic');
  }
  const callsFile = path.join(cgDir, 'calls.ndjson');
  let skippedCallEndpoints = 0;
  if (existsSync(callsFile)) {
    for (const line of readFileSync(callsFile, 'utf8').split('\n')) {
      if (!line) continue;
      const c = JSON.parse(line);
      const caller = methodIndexGet(symbolsFile, c.callerId);
      const callee = methodIndexGet(symbolsFile, c.calleeId);
      if (!caller?.qualifiedName || !callee?.qualifiedName || caller.qualifiedName === callee.qualifiedName) continue;
      const fromId = `java-method:${caller.qualifiedName}`;
      const toId = `java-method:${callee.qualifiedName}`;
      // only materialized java-method endpoints participate; TS/flux FUNCTION and
      // non-class symbols are outside the artifact node vocabulary — the skip is
      // counted (explicit, never silent) rather than per-edge noise
      if (!g.nodes.has(fromId) || !g.nodes.has(toId)) {
        skippedCallEndpoints++;
        continue;
      }
      g.edge(fromId, toId, 'calls', 'codegraph-call', 'structural', 'measured');
    }
  }
  if (skippedCallEndpoints) g.unresolvedJoin('calls', 'non-materialized-call-endpoint(s)');
  const inhFile = path.join(cgDir, 'inheritances.ndjson');
  let skippedInheritanceTargets = 0;
  if (existsSync(inhFile)) {
    for (const line of readFileSync(inhFile, 'utf8').split('\n')) {
      if (!line) continue;
      const r = JSON.parse(line);
      const sub = symbolIndexGet(symbolsFile, r.subTypeId);
      if (!sub?.qualifiedName || !g.nodes.has(`java-class:${sub.qualifiedName}`)) continue;
      // superTypeId may be a symbol id or a bare name (unresolved export edge)
      const sup = symbolIndexGet(symbolsFile, r.superTypeId);
      const supQn = sup?.qualifiedName ?? (typeof r.superTypeQualifiedName === 'string' ? r.superTypeQualifiedName : null);
      if (!supQn || supQn === sub.qualifiedName) continue;
      const supId = `java-class:${supQn}`;
      if (!g.nodes.has(supId)) {
        skippedInheritanceTargets++;
        continue;
      }
      g.edge(`java-class:${sub.qualifiedName}`, supId, 'overrides', 'inheritance', 'structural', 'measured');
    }
  }
  if (skippedInheritanceTargets) g.unresolvedJoin('overrides', 'non-materialized-superclass(es)');

  return {
    nodes: [...g.nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...g.edges.values()].sort(
      (a, b) => a.id.localeCompare(b.id) || a.fromId.localeCompare(b.fromId),
    ),
    unresolved: [...g.unresolved.entries()]
      .map(([k, count]) => {
        const [kind, reason] = k.split('\u0000');
        return { kind, reason, count };
      })
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.reason.localeCompare(b.reason)),
    faceCounts: g.faceCounts,
  };
}

// symbol lookups: symbols.ndjson is streamed twice (definition + call/inheritance
// resolution). A full in-memory index of ~158k rows is fine (~tens of MB) and keeps
// the builder single-pass deterministic.
const symbolIndexCache = new Map();
function symbolIndex(file) {
  let idx = symbolIndexCache.get(file);
  if (!idx) {
    idx = new Map();
    if (existsSync(file))
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue;
        const s = JSON.parse(line);
        idx.set(s.id, s);
        if (s.symbolId) idx.set(s.symbolId, s);
      }
    symbolIndexCache.set(file, idx);
  }
  return idx;
}
function symbolIndexGet(file, id) {
  return symbolIndex(file).get(id) ?? null;
}
function methodIndexGet(file, id) {
  return symbolIndexGet(file, id);
}

// ---- verify (schema self-check) ---------------------------------------------------

export function verifyGraph({ nodes, edges }) {
  const errors = [];
  const nodeIds = new Set(nodes.map((n) => n.id));
  const seenNodeIds = new Set();
  for (const n of nodes) {
    if (!ARTIFACT_NODE_TYPES.includes(n.type)) errors.push(`node ${n.id}: unknown type ${n.type}`);
    if (seenNodeIds.has(n.id)) errors.push(`node id duplicated: ${n.id}`);
    seenNodeIds.add(n.id);
  }
  const seenEdgeIds = new Set();
  for (const e of edges) {
    if (!ARTIFACT_EDGE_KINDS.includes(e.edgeKind)) errors.push(`edge ${e.id}: unknown kind ${e.edgeKind}`);
    if (!ARTIFACT_PROVENANCE.includes(e.provenance)) errors.push(`edge ${e.id}: unknown provenance ${e.provenance}`);
    if (!ARTIFACT_EPISTEMIC.includes(e.epistemic)) errors.push(`edge ${e.id}: unknown epistemic ${e.epistemic}`);
    if (e.provenance === 'name-match' && e.epistemic !== 'heuristic')
      errors.push(`edge ${e.id}: name-match must be heuristic (ruling 5)`);
    if (e.epistemic === 'measured' && !['structural', 'platform-rule'].includes(e.provenance))
      errors.push(`edge ${e.id}: measured requires structural or platform-rule provenance`);
    if (seenEdgeIds.has(e.id)) errors.push(`edge id duplicated: ${e.id}`);
    seenEdgeIds.add(e.id);
    if (artifactEdgeId(e.fromId, e.edgeKind, e.toId, e.via) !== e.id)
      errors.push(`edge ${e.id}: content-addressed id mismatch`);
    if (!nodeIds.has(e.fromId) && !e.unresolved) errors.push(`edge ${e.id}: missing from-node ${e.fromId}`);
  }
  return { ok: errors.length === 0, errors };
}

// ---- report -----------------------------------------------------------------------

function countsBy(list, key) {
  const out = {};
  for (const item of list) out[item[key]] = (out[item[key]] ?? 0) + 1;
  return out;
}

// ---- CLI ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { analyzed: null, db: null, verify: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--analyzed') args.analyzed = argv[++i];
    else if (a === '--db') args.db = argv[++i];
    else if (a === '--verify') args.verify = true;
    else if (a === '--json') args.json = true;
    else throw new Error(`build-artifact-graph: unknown argument ${a}`);
  }
  if (!args.analyzed) throw new Error('build-artifact-graph: --analyzed <dir> is required');
  return args;
}

export function buildArtifactGraph({ analyzedDir, dbPath = null, verify = false } = {}) {
  const graph = buildGraph(analyzedDir);
  const inputsAbsent = [];
  for (const [face, dir] of Object.entries({
    'erp-orm': 'erp-orm',
    'erp-model': 'erp-model',
    'erp-assembly': 'erp-assembly',
    'erp-config': 'erp-config',
    'erp-string-bindings': 'erp-string-bindings',
    'erp-feature-registry': 'erp-feature-registry',
    'erp-codegraph': 'erp-codegraph',
    'erp-knowledge': 'erp-knowledge',
  })) {
    if (!existsSync(path.join(analyzedDir, dir))) inputsAbsent.push(face);
  }
  const nodeTypes = countsBy(graph.nodes, 'type');
  for (const t of ARTIFACT_NODE_TYPES) if (!nodeTypes[t]) inputsAbsent.push(`node-type:${t}`);
  const edgeKinds = countsBy(graph.edges, 'edgeKind');
  for (const k of ARTIFACT_EDGE_KINDS) if (!edgeKinds[k]) inputsAbsent.push(`edge-kind:${k}`);

  // fail-before-replace: an empty extraction never reaches the store (nop-resources
  // precedent) — a face regression must not wholesale-clear a good graph.
  if (!graph.nodes.length)
    throw new Error(`buildArtifactGraph: no nodes extracted under ${analyzedDir} — refusing to replace`);

  let verification = null;
  if (verify) {
    verification = verifyGraph(graph);
    if (!verification.ok) {
      const err = new Error(
        `buildArtifactGraph: --verify failed:\n${verification.errors.slice(0, 20).join('\n')}`,
      );
      err.verification = verification;
      throw err;
    }
  }

  if (dbPath) {
    // openStore (never bare DatabaseSync): schema init + busy_timeout semantics.
    // The store method touches ONLY the artifact_* tables (ruling condition 6).
    const store = openStore(dbPath);
    try {
      store.replaceArtifactGraph(graph.nodes, graph.edges);
      store.setMeta('artifact_graph_schema_version', ARTIFACT_GRAPH_SCHEMA_VERSION);
      store.setMeta('artifact_graph_source', analyzedDir);
    } finally {
      store.close();
    }
  }

  const report = {
    tool: TOOL,
    schemaVersion: ARTIFACT_GRAPH_SCHEMA_VERSION,
    analyzed: analyzedDir,
    db: dbPath,
    nodes: { total: graph.nodes.length, byType: nodeTypes },
    edges: {
      total: graph.edges.length,
      byKind: edgeKinds,
      byProvenance: countsBy(graph.edges, 'provenance'),
      byEpistemic: countsBy(graph.edges, 'epistemic'),
      unresolved: graph.edges.filter((e) => e.unresolved).length,
    },
    inputsAbsent,
    unresolvedJoins: graph.unresolved,
    faceCounts: graph.faceCounts,
    verification,
  };
  return { graph, report };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message));
    process.exit(1);
  }
  try {
    const { report } = buildArtifactGraph({
      analyzedDir: args.analyzed,
      dbPath: args.db,
      verify: args.verify,
    });
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(
        `build-artifact-graph: nodes=${report.nodes.total} edges=${report.edges.total} ` +
          `unresolved=${report.edges.unresolved} db=${report.db ?? '(none)'}`,
      );
      for (const [k, v] of Object.entries(report.edges.byKind)) console.log(`  edge ${k}: ${v}`);
      for (const [k, v] of Object.entries(report.nodes.byType)) console.log(`  node ${k}: ${v}`);
      if (report.inputsAbsent.length) console.log(`  inputs-absent: ${report.inputsAbsent.join(', ')}`);
      if (report.unresolvedJoins.length)
        console.log(`  unresolved-joins: ${report.unresolvedJoins.reduce((n, u) => n + u.count, 0)}`);
    }
  } catch (e) {
    console.error(String(e.message));
    process.exit(e.verification ? 2 : 1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname)
  main();
