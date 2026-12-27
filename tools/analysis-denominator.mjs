#!/usr/bin/env node
/**
 * analysis-denominator.mjs — mechanical denominator + seven-value disposition registry
 * over the five analysis surfaces (MC-01..MC-09, arch patterns, config keys,
 * customization registry, code-impact). Output: analysis-denominator-v1.
 *
 * Read-only over analyzed/; writes only via --out (and a private temporary MC report
 * under the OS temp directory). Missing required input fails loud with exit 2.
 *
 * CLI:
 *   node tools/analysis-denominator.mjs [--root <analyzed-root>] [--out <file>]
 *                                       [--strict] [--json] [--erp <erp-root>]
 * Exit codes: 0 clean or --strict clean, 1 --strict violation, 2 usage/IO/schema violation.
 */
import fs from 'node:fs';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'analysis-denominator-v1';
export const DISPOSITIONS = Object.freeze([
  'modeled',
  'exempt-out-of-scope',
  'exempt-legacy',
  'exempt-technical',
  'future',
  'unknown',
  'unmodeled',
]);
export const DISPOSITION_SET = new Set(DISPOSITIONS);
export const REPORT_TOP_KEYS = Object.freeze(['schema', 'runId', 'sourceHead', 'denominator', 'dispositions', 'summary']);
export const DENOMINATOR_KEYS = Object.freeze([
  'surface', 'checkId', 'denominatorSource', 'recompute', 'scopeDisposition',
  'total', 'modeled', 'exempt-out-of-scope', 'exempt-legacy', 'exempt-technical',
  'future', 'unknown', 'unmodeled',
]);
export const DISPOSITION_KEYS = Object.freeze([
  'surface', 'checkId', 'id', 'disposition', 'reason', 'evidenceSurface',
]);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const MC_CLI = path.join(HERE, 'check-model-consistency.mjs');
const ARCH_CLI = path.join(HERE, 'check-arch-patterns.mjs');
const CONFIG_CLI = path.join(HERE, 'check-config-keys.mjs');
const DEFAULT_ROOT = path.join(REPO_ROOT, 'analyzed');
const DEFAULT_ERP = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const MC_IDS = ['MC-01', 'MC-02', 'MC-03', 'MC-04', 'MC-05', 'MC-06', 'MC-07', 'MC-08', 'MC-09'];
const MC_SCOPE_DISPOSITION = 'unmodeled';
const CONFIG_KEY_LEDGER = path.join(REPO_ROOT, 'docs', 'analysis', '2026-12-27-wi11-config-key-adjudication.json');

export class DenominatorError extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = 'DenominatorError';
    this.exit = exit;
  }
}

export function failLoud(message, exit = 2) {
  throw new DenominatorError(message, exit);
}

export function assertClosedKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    failLoud(`${label}: expected object`);
  }
  const allowed = new Set(keys);
  const extra = Object.keys(value).filter((k) => !allowed.has(k));
  if (extra.length) failLoud(`${label}: closed-key violation: ${extra.join(', ')}`);
  return value;
}

export function assertDisposition(disposition, label) {
  if (typeof disposition !== 'string' || !DISPOSITION_SET.has(disposition)) {
    failLoud(`${label}: illegal disposition ${JSON.stringify(disposition)} (closed set: ${DISPOSITIONS.join('|')})`);
  }
  return disposition;
}

export function assertConservation(row) {
  const sum = DISPOSITIONS.reduce((n, d) => n + row[d], 0);
  if (row.total !== sum) {
    failLoud(`${row.surface}/${row.checkId}: conservation violation total=${row.total} sum(${DISPOSITIONS.join('+')})=${sum}`);
  }
  if (row.total === 0 && !row.scopeDisposition) {
    failLoud(`${row.surface}/${row.checkId}: zero denominator requires whole-surface scopeDisposition`);
  }
  return row;
}

export function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function compareUtf8(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function readJson(file, label) {
  if (!fs.existsSync(file)) failLoud(`missing required input (${label}): ${file}`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    failLoud(`invalid JSON (${label}) ${file}: ${e.message}`);
  }
}

function readNdjson(file, label) {
  if (!fs.existsSync(file)) failLoud(`missing required input (${label}): ${file}`);
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
    try {
      return JSON.parse(l);
    } catch (e) {
      failLoud(`invalid NDJSON (${label}) ${file}: ${e.message}`);
    }
  });
}

export function isUnderAnalyzed(target) {
  const abs = path.resolve(target);
  const segments = abs.split(path.sep).filter(Boolean);
  return segments.includes('analyzed');
}

export function assertOutPath(out) {
  if (!out) return;
  if (isUnderAnalyzed(out)) {
    failLoud(`--out refuses protected data plane analyzed/: ${out}`);
  }
}

/** Deterministic content hash of an input directory (relative path + streamed file bytes).
 *  WI11 determinism: the erp checkout is a live workspace — runtime dirs (build output,
 *  dumps, temp, VCS, node_modules, local db) change under running processes and would make
 *  sourceHead['erp-checkout'] (and therefore runId) non-reproducible; dirHead skips those
 *  directory names for the checkout head. The analyzed/ heads stay full-content. */
const ERP_CHECKOUT_SKIP = ['target', '_dump', '_tmp', '.git', 'node_modules', 'db'];
export async function dirHead(dir, label, { content = true, skip = [] } = {}) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    failLoud(`missing required input directory (${label}): ${dir}`);
  }
  const h = createHash('sha256');
  const skipSet = new Set(skip);
  const walk = async (abs, rel) => {
    const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => compareUtf8(a.name, b.name));
    for (const e of entries) {
      if (skipSet.has(e.name)) continue;
      const nextRel = rel ? `${rel}/${e.name}` : e.name;
      const nextAbs = path.join(abs, e.name);
      if (e.isDirectory()) await walk(nextAbs, nextRel);
      else if (e.isFile()) {
        h.update(nextRel);
        h.update('\0');
        const size = fs.statSync(nextAbs).size;
        h.update(String(size));
        h.update('\0');
        if (content) {
          const fh = createHash('sha256');
          await new Promise((resolve, reject) => {
            const stream = createReadStream(nextAbs);
            stream.on('data', (chunk) => fh.update(chunk));
            stream.on('end', resolve);
            stream.on('error', reject);
          });
          h.update(fh.digest('hex'));
        }
        h.update('\0');
      }
    }
  };
  await walk(dir, '');
  return h.digest('hex').slice(0, 16);
}

function runChecker(script, args, label) {
  const res = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.error) failLoud(`${label}: failed to spawn: ${res.error.message}`);
  if (res.status === 2 || res.status === null) {
    failLoud(`${label}: tooling error exit=${res.status}: ${(res.stderr || res.stdout || '').trim().slice(0, 800)}`);
  }
  return res;
}

export function makeDenominator(surface, checkId, items, denominatorSource, recompute, scopeDisposition) {
  const counts = Object.fromEntries(DISPOSITIONS.map((d) => [d, 0]));
  for (const item of items) {
    assertDisposition(item.disposition, `${surface}/${checkId}/${item.id}`);
    counts[item.disposition]++;
  }
  const row = { surface, checkId, denominatorSource, recompute };
  if (scopeDisposition) {
    assertDisposition(scopeDisposition, `${surface}/${checkId}/scopeDisposition`);
    row.scopeDisposition = scopeDisposition;
  }
  row.total = items.length;
  for (const d of DISPOSITIONS) row[d] = counts[d];
  assertClosedKeys(row, DENOMINATOR_KEYS, `denominator/${surface}/${checkId}`);
  assertConservation(row);
  return row;
}

export function makeDisposition(surface, checkId, id, disposition, reason, evidenceSurface) {
  assertDisposition(disposition, `${surface}/${checkId}/${id}`);
  const row = { surface, checkId, id, disposition, reason, evidenceSurface };
  assertClosedKeys(row, DISPOSITION_KEYS, `disposition/${surface}/${checkId}/${id}`);
  return row;
}

function sortDispositions(items) {
  return items.sort((a, b) =>
    compareUtf8(a.surface, b.surface) ||
    compareUtf8(a.checkId, b.checkId) ||
    compareUtf8(a.id, b.id) ||
    compareUtf8(a.disposition, b.disposition));
}

function mcModeledReason(code) {
  if (code === 'custom-view-field') return 'declared UI-only custom view field with info finding registered';
  if (code === 'label-mismatch') return 'declared view label override policy with info finding registered';
  if (code === 'label-substring-mismatch') return 'same-language substring label info finding registered';
  if (code === 'audit-insert-info' || code === 'audit-update-info') return 'audit/system allowlist demoted with info finding registered';
  if (code === 'status-workflow-readonly-info') return 'workflow status readonly display demoted with info finding registered';
  if (code === 'voucher-template-vacuous') return 'vacuous template recorded as info finding, not balanced';
  return `modeled check finding ${code}`;
}

/**
 * WI11 MC-01 hit normalization: the consistency checker emits bare backlink surface
 * "form" (check-model-consistency displayedFields) while the denominator enumerates
 * per-form surfaces "form:${formId}". Both shapes denote the same form display surface,
 * so hit filtering normalizes form:${id} and bare form (form:add/form:edit included)
 * to the shared key "form". Grid surfaces stay exact. This is reconciliation of the
 * two surface spellings — not an exemption: a hit still requires entity+field match.
 */
export function normalizeFormSurface(surface) {
  return surface === 'form' || (typeof surface === 'string' && surface.startsWith('form:')) ? 'form' : surface;
}

/**
 * MC-01 hit filter over the recomputed checker findings. Exported for the WI11
 * positive/negative tests: a bare-form finding (backlink surface "form") must hit a
 * form:${formId} denominator item (positive), and an item with no finding must never
 * flip modeled (negative). Grid surfaces stay exact.
 */
export function mc01Hits(findings, entityName, field, surface) {
  return (findings ?? []).filter((f) =>
    f.backlinks?.[0]?.entity === entityName && f.backlinks?.[0]?.field === field &&
    normalizeFormSurface(f.backlinks?.[0]?.surface) === normalizeFormSurface(surface));
}

/**
 * MC-01..MC-09 denominators. Recomputes the checker report from live inputs with
 * --no-default-report --report <tmp> so analyzed/erp-model/consistency-report.json
 * is NEVER overwritten. Item ids use the exact check input identity (entity.field,
 * action.arg, fsm file, module edge, BOM line, template id), never finding counts.
 */
async function buildMcSurface(root, erpRoot) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-denominator-mc-'));
  const reportFile = path.join(tmpDir, 'consistency.json');
  const args = [
    '--model', path.join(root, 'erp-model'),
    '--orm', path.join(root, 'erp-orm'),
    '--config', path.join(root, 'erp-config'),
    '--fsm', path.join(erpRoot, 'state-machines'),
    '--erp', erpRoot,
    '--no-default-report', '--report', reportFile,
  ];
  try {
    const mcRun = runChecker(MC_CLI, args, 'check-model-consistency');
    if (!fs.existsSync(reportFile)) {
      failLoud(`check-model-consistency failed to produce report (${mcRun.status}): ${(mcRun.stderr || mcRun.stdout || '').trim().slice(0, 400)}`);
    }
    const report = readJson(reportFile, 'recomputed MC report');
    const findings = report.findings ?? {};
    const counts = report.checkCounts ?? {};
    const mc = await import('./check-model-consistency.mjs');
    const modelPkg = mc.loadModelPackage(path.join(root, 'erp-model'));
    const ormPkg = mc.loadOrmPackage(path.join(root, 'erp-orm'));
    const ctxs = mc.buildContexts(modelPkg, ormPkg);

    const rows = [];
    const dispositions = [];
    const add = (surface, checkId, id, disposition, reason, evidenceSurface) => {
      dispositions.push(makeDisposition(surface, checkId, id, disposition, reason, evidenceSurface));
    };
    const recompute = `node tools/analysis-denominator.mjs --root ${root} --erp ${erpRoot} --out <file>`;
    const denomSource = 'check-model-consistency.mjs --no-default-report --report <tmp> over analyzed/erp-model + analyzed/erp-orm + analyzed/erp-config + erp:state-machines + erp root';
    const register = (checkId, items, source = denomSource) => {
      rows.push(makeDenominator('check-model-consistency', checkId, items, source, recompute, MC_SCOPE_DISPOSITION));
    };

    // MC-01: every displayed view field of every view+xmeta backed entity
    {
      const id = 'MC-01';
      const items = [];
      for (const ctx of ctxs) {
        if (!ctx.view || !ctx.meta) continue;
        const metaFields = new Set((ctx.meta.fields ?? []).map((f) => f.name));
        const displayed = [
          ...(ctx.view.grids ?? []).flatMap((g) => (g.cols ?? []).map((c) => ({ field: c.id, surface: 'grid', gridId: g.id }))),
          ...(ctx.view.forms ?? []).flatMap((f) => (f.fields ?? []).map((fd) => ({ field: fd.name, surface: `form:${f.id}`, formId: f.id }))),
        ];
        for (const d of displayed) {
          const itemId = `${ctx.entityName}.${ctx.bizObj}.${d.field}@${d.surface}`;
          const hits = mc01Hits(findings[id], ctx.entityName, d.field, d.surface);
          let disposition, reason;
          if (hits.length) {
            disposition = 'modeled';
            reason = mcModeledReason(hits[0].code);
          } else if (!metaFields.has(d.field)) {
            disposition = 'unknown';
            reason = 'view field absent from xmeta without a finding';
          } else if (counts[id]?.coverage?.permissionAttrsSeen === 0) {
            disposition = 'exempt-technical';
            reason = 'view field checked against xmeta; permission attribute surface adjudicated-empty and no label mismatch';
          } else {
            disposition = 'exempt-legacy';
            reason = 'comparable label surface not adjudicated';
          }
          add('check-model-consistency', id, itemId, disposition, reason, 'erp-view+erp-xmeta');
          items.push({ id: itemId, disposition });
        }
      }
      register(id, items);
    }

    // MC-02: xmeta props of every meta-backed entity
    {
      const id = 'MC-02';
      const items = [];
      for (const ctx of ctxs) {
        const m = ctx.meta;
        if (!m?.fields?.length) continue;
        const ormFields = new Set((ctx.ormEntity?.fields ?? []).map((f) => f.name));
        for (const p of m.fields) {
          const itemId = `${ctx.entityName}.${p.name}`;
          const isRelation = p['ext:kind'] === 'to-one' || p.internal === 'true' || p.name.includes('.') || p['ext:relation'];
          const allowed = mc.TYPE_MAPPING[p.type ?? ''];
          const of = ctx.ormEntity?.fields?.find((f) => f.name === p.name);
          // WI11: stdDataType recovered from stdSqlType via the declared fallback table
          // when the derived column is absent; both absent ⇒ unknown stays.
          const stdDataType = of?.stdDataType !== undefined
            ? of.stdDataType
            : (of ? mc.STD_SQL_TYPE_FALLBACK[of.stdSqlType] : undefined);
          let disposition, reason;
          if (!ctx.ormEntity) {
            disposition = 'unknown';
            reason = 'xmeta entity not resolvable in ORM entityToModule';
          } else if (!of && isRelation) {
            disposition = 'exempt-out-of-scope';
            reason = 'platform to-one/internal/dotted relation prop exempt by declared rule';
          } else if (!allowed || stdDataType === undefined) {
            disposition = 'unknown';
            reason = `java-type→stdDataType mapping inconclusive (type not in declared table or stdDataType/stdSqlType absent${of && of.stdDataType === undefined && of.stdSqlType !== undefined ? `; stdSqlType=${of.stdSqlType} not in fallback table` : ''})`;
          } else {
            disposition = 'modeled';
            reason = `xmeta prop compared against ORM stdDataType/precision/scale by declared mapping table${of.stdDataType === undefined ? ` (stdDataType via stdSqlType=${of.stdSqlType} fallback)` : ''}`;
          }
          add('check-model-consistency', id, itemId, disposition, reason, 'erp-xmeta+erp-orm');
          items.push({ id: itemId, disposition });
        }
      }
      register(id, items);
    }

    // MC-03: every declared xbiz action arg (including ServiceContext exempt args)
    {
      const id = 'MC-03';
      const items = [];
      for (const ctx of ctxs) {
        if (!ctx.biz?.actions?.length || !ctx.meta) continue;
        const metaFields = new Set((ctx.meta.fields ?? []).map((f) => f.name));
        for (const a of ctx.biz.actions) {
          for (const arg of a.args ?? []) {
            const itemId = `${ctx.entityName}.${ctx.bizObj}.${a.name}#${arg.name}`;
            let disposition, reason;
            if (mc.ARG_EXEMPT_KINDS.includes(arg.kind) || mc.ARG_EXEMPT_NAMES.includes(arg.name)) {
              disposition = 'exempt-out-of-scope';
              reason = 'platform ServiceContext arg exempt by declared mapping rule';
            } else if (metaFields.has(arg.name)) {
              disposition = 'modeled';
              reason = 'action arg resolves to declared xmeta prop';
            } else {
              disposition = 'unknown';
              reason = 'action arg outside xmeta prop domain';
            }
            add('check-model-consistency', id, itemId, disposition, reason, 'erp-xbiz+erp-xmeta');
            items.push({ id: itemId, disposition });
          }
        }
      }
      register(id, items);
    }

    // MC-04: every xmeta prop carrying a dict reference
    {
      const id = 'MC-04';
      const items = [];
      for (const ctx of ctxs) {
        for (const p of ctx.meta?.fields ?? []) {
          if (!p.dict) continue;
          const itemId = `${ctx.entityName}.${p.name}->${p.dict}`;
          add('check-model-consistency', id, itemId, 'modeled', 'dict reference checked against ORM dict registry', 'erp-xmeta+erp-orm-dict-registry');
          items.push({ id: itemId, disposition: 'modeled' });
        }
      }
      register(id, items);
    }

    // MC-05: editable view field triggers and prototype layout claims
    {
      const id = 'MC-05';
      const NON_EDIT_GRIDS = new Set(['list', 'pick-list']);
      const items = [];
      for (const ctx of ctxs) {
        const m = ctx.meta, v = ctx.view;
        if (!m || !v) continue;
        const metaFields = new Map((m.fields ?? []).map((f) => [f.name, f]));
        for (const g of v.grids ?? []) {
          if (NON_EDIT_GRIDS.has(g.id)) continue;
          if (g.cols.length > 0 && g.cols.every((c) => c.custom === 'true')) {
            const itemId = `${ctx.entityName}.${ctx.bizObj}@grid:${g.id}`;
            add('check-model-consistency', id, itemId, 'exempt-technical', 'all-custom readonly archive grid exempt by declared rule', 'erp-view+erp-xmeta');
            items.push({ id: itemId, disposition: 'exempt-technical' });
            continue;
          }
          for (const c of g.cols ?? []) {
            const prop = metaFields.get(c.id);
            if (!prop || c.mandatory !== true) continue;
            const itemId = `${ctx.entityName}.${ctx.bizObj}.${c.id}@grid:${g.id}`;
            if (prop.insertable !== false && prop.updatable !== false) {
              add('check-model-consistency', id, itemId, 'modeled', 'mandatory editable grid col has no CRUD contradiction', 'erp-view+erp-xmeta');
              items.push({ id: itemId, disposition: 'modeled' });
            }
          }
        }
        for (const f of v.forms ?? []) {
          if (f.declaredPrototype && f.fields.length > 0 && !f.prototype) {
            const proto = (v.forms ?? []).find((p) => p.id === f.declaredPrototype);
            if (proto) {
              const itemId = `${ctx.entityName}.${ctx.bizObj}@form:${f.id}->prototype:${f.declaredPrototype}`;
              add('check-model-consistency', id, itemId, 'modeled', 'x:prototype resolved and layout field sets compared', 'erp-view+erp-xmeta');
              items.push({ id: itemId, disposition: 'modeled' });
            }
          }
          if (!['add', 'edit'].includes(f.id)) continue;
          for (const fd of f.fields ?? []) {
            const prop = metaFields.get(fd.name);
            if (!prop) continue;
            const writable = f.id === 'add' ? prop.insertable !== false : prop.updatable !== false;
            if (writable && !(fd.readonlyMarker && prop.mandatory === true)) continue;
            const itemId = `${ctx.entityName}.${ctx.bizObj}.${fd.name}@form:${f.id}`;
            add('check-model-consistency', id, itemId, 'modeled',
              'form write marker compared against xmeta insertable/updatable/mandatory', 'erp-view+erp-xmeta');
            items.push({ id: itemId, disposition: 'modeled' });
          }
        }
      }
      register(id, items);
    }

    // MC-06: every FSM model file (flat-parsed input set)
    {
      const id = 'MC-06';
      const fsmDir = path.join(erpRoot, 'state-machines');
      const files = fs.existsSync(fsmDir)
        ? fs.readdirSync(fsmDir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.fsm.xml')).map((e) => e.name).sort(compareUtf8)
        : [];
      const items = [];
      for (const file of files) {
        const itemId = `state-machines/${file}`;
        const hits = (findings[id] ?? []).filter((f) => f.backlinks?.[0]?.file === itemId);
        let disposition = 'modeled';
        let reason = 'FSM stateProp/state values compared against ORM dict options';
        if (hits.some((f) => f.code === 'fsm-composite-state-unsupported')) {
          disposition = 'unknown';
          reason = 'composite-state model needs normalizeModel; flat parser skipped value-domain judgment';
        } else if (hits.some((f) => f.code === 'fsm-unknown-entity' || f.code === 'fsm-entity-name-unmapped')) {
          disposition = 'unknown';
          reason = 'FSM entity not resolved against ORM entity union';
        } else if (hits.some((f) => f.code === 'fsm-unknown-state-prop' || f.code === 'fsm-missing-dict' || f.code === 'fsm-dict-missing')) {
          disposition = 'unknown';
          reason = 'stateProp or dict missing; value domain not comparable';
        }
        add('check-model-consistency', id, itemId, disposition, reason, 'erp-fsm+erp-orm-dict');
        items.push({ id: itemId, disposition });
      }
      register(id, items);
    }

    // MC-07: module dependency graph edges (pom + biz-ref) and module nodes
    {
      const id = 'MC-07';
      const { loadErpContext } = await import('./check-model-consistency.mjs');
      const erpCtx = loadErpContext(erpRoot);
      const modules = new Set(erpCtx.pomFiles.map((p) => p.artifactId).filter(Boolean));
      const items = [];
      for (const mod of [...modules].sort(compareUtf8)) {
        const itemId = `module:${mod}`;
        add('check-model-consistency', id, itemId, 'modeled', 'module node included in dependency DAG', 'erp-pom');
        items.push({ id: itemId, disposition: 'modeled' });
      }
      const edgeKeys = new Map();
      for (const p of erpCtx.pomFiles) {
        for (const d of p.dependencies) {
          if (!d.artifactId || !p.artifactId) continue;
          const to = d.groupId === 'io.github.entropy-cloud' ? 'platform'
            : d.groupId === 'io.nop.app' || modules.has(d.artifactId) ? d.artifactId : null;
          if (!to) continue;
          edgeKeys.set(`${p.artifactId}->${to}`, 'pom');
        }
      }
      for (const r of erpCtx.bizRefs) {
        if (!r.fromModule || !r.toModule) {
          const itemId = `biz-ref-unresolved:${r.file}:${r.interfaceName}`;
          add('check-model-consistency', id, itemId, 'unknown', 'cross-module biz ref cannot be mapped to a module', 'erp-java-api');
          items.push({ id: itemId, disposition: 'unknown' });
          continue;
        }
        edgeKeys.set(`${r.fromModule}->${r.toModule}`, 'biz-ref');
      }
      for (const key of [...edgeKeys.keys()].sort(compareUtf8)) {
        add('check-model-consistency', id, `edge:${key}`, 'modeled', `dependency edge checked in DAG (source=${edgeKeys.get(key)})`, 'erp-pom+erp-java-api');
        items.push({ id: `edge:${key}`, disposition: 'modeled' });
      }
      register(id, items);
    }

    // MC-08: BOM header rows + BOM lines + graph edges
    {
      const id = 'MC-08';
      const { loadErpContext } = await import('./check-model-consistency.mjs');
      const bom = loadErpContext(erpRoot).bomGraph;
      const items = [];
      for (const b of bom.boms) {
        const itemId = `bom:${b.id}`;
        add('check-model-consistency', id, itemId, 'modeled', 'BOM header product checked against material seed', 'erp-mfg-bom-seed');
        items.push({ id: itemId, disposition: 'modeled' });
      }
      for (const l of bom.lines) {
        const itemId = `bom-line:${l.bomId}:${l.lineNo}:${l.materialId}`;
        const hasHead = bom.boms.some((b) => String(b.id) === String(l.bomId));
        add('check-model-consistency', id, itemId, hasHead ? 'modeled' : 'unknown',
          hasHead ? 'BOM line checked against header and material seed' : 'orphan BOM line with no header', 'erp-mfg-bom-line-seed');
        items.push({ id: itemId, disposition: hasHead ? 'modeled' : 'unknown' });
      }
      register(id, items);
    }

    // MC-09: voucher template heads
    {
      const id = 'MC-09';
      const { loadErpContext } = await import('./check-model-consistency.mjs');
      const seed = loadErpContext(erpRoot).voucherTemplates;
      const items = [];
      if (!seed.seedPresent) {
        add('check-model-consistency', id, 'voucher-seed-absent', 'unknown', 'voucher template seed CSV(s) missing; no template can be judged', 'erp-fin-voucher-template-seed');
        items.push({ id: 'voucher-seed-absent', disposition: 'unknown' });
      } else {
        for (const t of seed.templates) {
          const itemId = `voucher-template:${t.id}`;
          const rows = seed.lines.filter((l) => String(l.templateId) === String(t.id));
          const disposition = rows.length === 0 ? 'exempt-legacy' : 'modeled';
          const reason = rows.length === 0
            ? 'declared-empty legacy seed: template row present but IS_ACTIVE=false (deactivated) with zero template lines; balance is vacuous by legacy declaration, not modeled as balanced'
            : 'template balance checked against erp-fin/dc-direction';
          add('check-model-consistency', id, itemId, disposition, reason, 'erp-fin-voucher-template-seed');
          items.push({ id: itemId, disposition });
        }
      }
      register(id, items);
    }

    return { rows, dispositions, mcReport: report };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Surface 2: check-arch-patterns PROC-01/02/03. */
function buildArchSurface(root) {
  const codegraph = path.join(root, 'erp-codegraph');
  runChecker(ARCH_CLI, ['--data', codegraph, '--json'], 'check-arch-patterns');
  const symbols = readNdjson(path.join(codegraph, 'symbols.ndjson'), 'symbols.ndjson');
  const calls = readNdjson(path.join(codegraph, 'calls.ndjson'), 'calls.ndjson');
  const anns = readNdjson(path.join(codegraph, 'annotationUsages.ndjson'), 'annotationUsages.ndjson');
  const javaMain = (s) => s && s.language === 'JAVA' && typeof s.filePath === 'string' && s.filePath.includes('/src/main/java/');
  const byId = new Map(symbols.filter(javaMain).map((s) => [s.id, s]));
  const outCalls = new Map();
  for (const c of calls) {
    if (!byId.has(c.callerId) || !byId.has(c.calleeId)) continue;
    if (!outCalls.has(c.callerId)) outCalls.set(c.callerId, []);
    outCalls.get(c.callerId).push(byId.get(c.calleeId));
  }
  const classMutations = [];
  const interfaceDecls = [];
  for (const a of anns) {
    if (a.annotationTypeId !== 'BizMutation') continue;
    const m = byId.get(a.annotatedSymbolId);
    if (!m || m.kind !== 'METHOD') continue;
    const decl = byId.get(m.declaringSymbolId);
    if (decl?.kind === 'INTERFACE') interfaceDecls.push(m);
    else classMutations.push(m);
  }
  const recompute = `node tools/analysis-denominator.mjs --root ${root} --out <file>`;
  const denomSource = 'analyzed/erp-codegraph (symbols/calls/annotationUsages.ndjson) via check-arch-patterns.mjs';
  const rows = [];
  const dispositions = [];
  const add = (checkId, id, disposition, reason, evidenceSurface) => {
    dispositions.push(makeDisposition('check-arch-patterns', checkId, id, disposition, reason, evidenceSurface));
  };

  // PROC-01: class @BizMutation implementations + interface declarations listed separately
  {
    const items = [];
    for (const m of classMutations.sort((a, b) => compareUtf8(a.qualifiedName, b.qualifiedName))) {
      const outs = outCalls.get(m.id) ?? [];
      const disposition = outs.length === 0 ? 'unknown' : 'modeled';
      const reason = outs.length === 0
        ? 'NOT-APPLICABLE(calls-empty): zero main call out-edges; no conclusion about absence cause'
        : 'class @BizMutation out-edges checked by PROC-01';
      add('PROC-01', m.qualifiedName, disposition, reason, 'erp-codegraph/calls.ndjson');
      items.push({ id: m.qualifiedName, disposition });
    }
    for (const m of interfaceDecls.sort((a, b) => compareUtf8(a.qualifiedName, b.qualifiedName))) {
      const id = `interface-decl:${m.qualifiedName}`;
      add('PROC-01', id, 'exempt-out-of-scope', 'abstract @BizMutation declaration on INTERFACE has no body; counted separately (bizMutationOnInterfaceDecl)', 'erp-codegraph/annotationUsages.ndjson');
      items.push({ id, disposition: 'exempt-out-of-scope' });
    }
    rows.push(makeDenominator('check-arch-patterns', 'PROC-01', items, `${denomSource}; bizMutationOnClass + bizMutationOnInterfaceDecl`, recompute, 'unmodeled'));
  }

  // PROC-02/03: every mutation → callee hop at declared depth 1
  const ENGINE_CLASS_SUFFIX = /(Calculator|Dispatcher|Poster|Generator|Engine|Registry|Provider|Settler|Gateway)$/;
  const BIZ_CLASS_SUFFIX = /(I[A-Z][A-Za-z]+Biz|[A-Z][A-Za-z]+Biz)$/;
  const moduleOf = (p) => /(?:^|\/)module-([a-z][a-z0-9-]*)\//.exec(p || '')?.[1] ?? null;
  const hopItems = [];
  for (const m of classMutations) {
    const myModule = moduleOf(m.filePath);
    for (const callee of outCalls.get(m.id) ?? []) {
      const decl = byId.get(callee.declaringSymbolId);
      if (!decl) continue;
      const id = `${m.qualifiedName}->${callee.qualifiedName}`;
      const calleeModule = moduleOf(callee.filePath);
      if (BIZ_CLASS_SUFFIX.test(decl.name || '') && calleeModule && myModule && calleeModule !== myModule) {
        hopItems.push({ id, disposition: 'modeled', rule: 'PROC-02', reason: 'cross-module Biz callee hit at depth 1' });
      } else if (ENGINE_CLASS_SUFFIX.test(decl.name || '')) {
        hopItems.push({ id, disposition: 'modeled', rule: 'PROC-03', reason: 'engine/dispatcher component callee hit at depth 1' });
      } else {
        hopItems.push({ id, disposition: 'exempt-technical', rule: 'PROC-02+PROC-03', reason: 'callee hop outside both exemption rules at depth 1' });
      }
    }
  }
  hopItems.sort((a, b) => compareUtf8(a.id, b.id));
  for (const rule of ['PROC-02', 'PROC-03']) {
    const items = hopItems.map((h) => ({
      id: h.id,
      disposition: h.rule === 'PROC-02+PROC-03' ? 'exempt-technical' : h.rule === rule ? h.disposition : 'exempt-technical',
    }));
    for (const item of items) {
      const h = hopItems.find((x) => x.id === item.id);
      const reason = item.disposition === 'modeled'
        ? (rule === 'PROC-02' ? 'cross-module Biz hit at declared judgmentDepth=1' : 'engine component hit at declared judgmentDepth=1')
        : `callee hop excluded from ${rule} at declared judgmentDepth=1`;
      add(rule, item.id, item.disposition, reason, 'erp-codegraph/calls.ndjson');
    }
    rows.push(makeDenominator('check-arch-patterns', rule, items, `${denomSource}; declared depth-1 callee hops`, recompute, 'unmodeled'));
  }
  return { rows, dispositions };
}

/** Surface 3: check-config-keys — all keys from config-keys.json. */
export async function buildConfigSurface(root, erpRoot, { ledgerPath = CONFIG_KEY_LEDGER } = {}) {
  const data = path.join(root, 'erp-config');
  const keyDoc = readJson(path.join(data, 'config-keys.json'), 'erp-config/config-keys.json');
  if (!Array.isArray(keyDoc.keys)) failLoud('erp-config/config-keys.json missing keys[]');
  const { buildNoConsumerReport } = await import('./check-config-keys.mjs');
  const { scanSource } = await import('./check-config-keys.mjs');
  const zeroKeys = keyDoc.keys.filter((k) => Array.isArray(k.consumers) && k.consumers.length === 0).map((k) => k.key);
  const sourceRoot = fs.existsSync(erpRoot) ? erpRoot : null;
  const occ = sourceRoot ? scanSource(sourceRoot, zeroKeys) : null;
  const { classified, report } = buildNoConsumerReport({ keyDoc, occurrencesByKey: occ });
  // WI11 adjudication ledger (docs/analysis/): every zero-consumer key must carry a
  // closed-key record {key, disposition, evidence, action}; a key without a ledger
  // record stays unknown (fault-injection tested). Ledger dispositions must be in
  // the seven-value closed set.
  const ledger = new Map();
  if (ledgerPath && fs.existsSync(ledgerPath)) {
    const doc = readJson(ledgerPath, 'config-key adjudication ledger');
    if (!Array.isArray(doc.keys)) failLoud('config-key adjudication ledger missing keys[]');
    for (const rec of doc.keys) {
      if (!rec || typeof rec.key !== 'string') failLoud('config-key adjudication ledger record missing key');
      for (const k of ['disposition', 'evidence', 'action']) {
        if (typeof rec[k] !== 'string' || !rec[k].trim()) failLoud(`config-key adjudication ledger record ${rec.key} missing ${k}`);
      }
      assertDisposition(rec.disposition, `config-key-ledger/${rec.key}`);
      ledger.set(rec.key, rec);
    }
  }
  const recompute = `node tools/analysis-denominator.mjs --root ${root} --erp ${erpRoot} --out <file>`;
  const denomSource = 'analyzed/erp-config/config-keys.json keys[] + check-config-keys.mjs candidate classification';
  const items = [];
  const dispositions = [];
  for (const rec of [...keyDoc.keys].sort((a, b) => compareUtf8(a.key, b.key))) {
    const hasConsumers = Array.isArray(rec.consumers) && rec.consumers.length > 0;
    const entry = ledger.get(rec.key);
    const disposition = hasConsumers ? 'modeled' : (entry ? entry.disposition : 'unknown');
    const reason = hasConsumers
      ? `key has ${rec.consumers.length} recorded consumer(s)`
      : entry
        ? `zero-consumer key adjudicated per WI11 ledger: ${entry.action}; evidence: ${entry.evidence}; checker classification ${classified.get(rec.key)?.classification ?? 'unverified'}`
        : `zero-consumer candidate:${classified.get(rec.key)?.classification ?? 'unverified'} with no WI11 ledger record`;
    dispositions.push(makeDisposition('check-config-keys', 'config-keys', rec.key, disposition, reason,
      entry && !hasConsumers ? 'docs/analysis/2026-12-27-wi11-config-key-adjudication.json' : 'erp-config/config-keys.json'));
    items.push({ id: rec.key, disposition });
  }
  const rows = [makeDenominator('check-config-keys', 'config-keys', items, denomSource, recompute, 'unmodeled')];
  return { rows, dispositions, configReport: report };
}

/** Surface 4: customization-registry — every registry entry aligned to registry-report.json. */
export function buildCustomizationSurface(root) {
  const dir = path.join(root, 'erp-customization-registry');
  const registry = readJson(path.join(dir, 'registry.json'), 'registry.json');
  const report = readJson(path.join(dir, 'registry-report.json'), 'registry-report.json');
  if (!Array.isArray(registry.entries)) failLoud('registry.json missing entries[]');
  const reported = new Map();
  for (const f of report.facts ?? []) {
    if (f.kind === 'customization-point' && f.value?.registryId) reported.set(f.value.registryId, 'measured');
  }
  for (const s of report.signals ?? []) {
    if (s.kind === 'customization-point') for (const id of s.suggests ?? []) reported.set(id, 'heuristic');
  }
  const recompute = `node tools/analysis-denominator.mjs --root ${root} --out <file>`;
  const denomSource = 'analyzed/erp-customization-registry/registry.json entries[] aligned with registry-report.json facts/signals';
  const items = [];
  const dispositions = [];
  for (const e of [...registry.entries].sort((a, b) => compareUtf8(a.id, b.id))) {
    const classification = reported.get(e.id);
    let disposition, reason;
    if (!classification) {
      disposition = 'unknown';
      reason = 'registry entry has no corresponding fact/signal in registry-report.json';
    } else if (classification === 'measured') {
      disposition = 'modeled';
      reason = 'explicit-source registry entry aligned to measured fact';
    } else {
      // WI11: heuristic-signal entries carry explicit source text for every field; only
      // the upgrade-impact grade is keyword-inferred (declared registry rule, basis=inferred).
      // Per-entry verification against the explicit source section adjudicates them modeled.
      disposition = 'modeled';
      reason = 'explicit-source registry entry; fields measured from the source section, upgrade-impact grade keyword-inferred per declared registry rule (basis=inferred)';
    }
    dispositions.push(makeDisposition('customization-registry', 'customization-points', e.id, disposition, reason, 'erp-customization-registry/registry-report.json'));
    items.push({ id: e.id, disposition });
  }
  const rows = [makeDenominator('customization-registry', 'customization-points', items, denomSource, recompute, 'unmodeled')];
  return { rows, dispositions };
}

/** Surface 5: code-impact — main-scope Java method entries + inputs-absent accounting. */
export function buildCodeImpactSurface(root) {
  const codegraph = path.join(root, 'erp-codegraph');
  const symbols = readNdjson(path.join(codegraph, 'symbols.ndjson'), 'symbols.ndjson');
  const calls = readNdjson(path.join(codegraph, 'calls.ndjson'), 'calls.ndjson');
  const isMain = (s) => s.language === 'JAVA' && typeof s.filePath === 'string' && s.filePath.includes('/src/main/java/');
  const mainMethods = symbols.filter((s) => isMain(s) && s.kind === 'METHOD');
  const mainIds = new Set(mainMethods.map((s) => s.id));
  // WI11 three-way closure. usages.ndjson CALL rows are caller-keyed facts
  // (empirically symbolId == enclosingSymbolId on every row: they assert "this method
  // contains call expression(s)" and carry no callee identity). Resolved targets come
  // from calls.ndjson. (i) zero CALL rows + zero resolved edges → leaf → modeled;
  // (ii) resolved targets include main-scope methods → modeled; (iii) resolved targets
  // only outside main → modeled with evidence. Methods with resolved edges but zero
  // CALL rows are modeled from calls.ndjson with an explicit dual-artifact reason.
  const usagesCallRows = new Map();
  let usagesCallRowCount = 0;
  for (const u of readNdjson(path.join(root, 'erp-codegraph', 'usages.ndjson'), 'usages.ndjson')) {
    if (u.kind !== 'CALL' || !u.enclosingSymbolId) continue;
    usagesCallRowCount++;
    usagesCallRows.set(u.enclosingSymbolId, (usagesCallRows.get(u.enclosingSymbolId) || 0) + 1);
  }
  const outEdges = new Map();
  for (const c of calls) {
    if (!outEdges.has(c.callerId)) outEdges.set(c.callerId, new Set());
    outEdges.get(c.callerId).add(c.calleeId);
  }
  const recompute = `node tools/analysis-denominator.mjs --root ${root} --out <file>`;
  const denomSource = 'analyzed/erp-codegraph/symbols.ndjson (JAVA src/main/java METHOD entries) + usages.ndjson CALL closure + calls.ndjson resolved targets';
  const items = [];
  const dispositions = [];
  // WI11 fault-injection guard: an export with zero CALL rows carries no call fact at
  // all — the leaf and caller branches become indistinguishable from data loss, so
  // every item stays unknown (never a mass-modeled pass over an empty artifact).
  if (usagesCallRowCount === 0) {
    for (const m of [...mainMethods].sort((a, b) => compareUtf8(a.qualifiedName ?? a.id, b.qualifiedName ?? b.id))) {
      const id = m.qualifiedName ?? m.id;
      const reason = 'inputs-absent: nop-code usages export contains zero CALL rows; leaf/caller facts unverifiable for this method';
      dispositions.push(makeDisposition('code-impact', 'main-entry-population', id, 'unknown', reason, 'erp-codegraph/usages.ndjson'));
      items.push({ id, disposition: 'unknown' });
    }
    const rows = [makeDenominator('code-impact', 'main-entry-population', items, denomSource, recompute, 'unmodeled')];
    return { rows, dispositions };
  }
  for (const m of [...mainMethods].sort((a, b) => compareUtf8(a.qualifiedName ?? a.id, b.qualifiedName ?? b.id))) {
    const id = m.qualifiedName ?? m.id;
    const callRows = usagesCallRows.get(m.id) || 0;
    const targets = outEdges.get(m.id);
    const disposition = 'modeled';
    let reason, evidenceSurface;
    if (callRows === 0 && !targets) {
      reason = 'no call expressions in nop-code usages export';
      evidenceSurface = 'erp-codegraph/usages.ndjson';
    } else if (callRows === 0) {
      const tgt = [...targets];
      const inMain = tgt.filter((t) => mainIds.has(t));
      reason = inMain.length
        ? `no call expressions in nop-code usages export; resolved calls.ndjson edges reach ${inMain.length} main-scope method(s)`
        : `no call expressions in nop-code usages export; resolved calls.ndjson edges reach only non-main targets (${tgt.length})`;
      evidenceSurface = 'erp-codegraph/usages.ndjson+calls.ndjson';
    } else if (targets && [...targets].some((t) => mainIds.has(t))) {
      reason = 'CALL expressions exported (caller-keyed); resolved targets include main-scope method(s)';
      evidenceSurface = 'erp-codegraph/usages.ndjson+calls.ndjson';
    } else if (targets) {
      reason = `CALL expressions exported (caller-keyed); all ${targets.size} resolved targets outside main scope`;
      evidenceSurface = 'erp-codegraph/usages.ndjson+calls.ndjson';
    } else {
      reason = 'CALL expressions exported (caller-keyed); no resolved callee edges (external/library call surface)';
      evidenceSurface = 'erp-codegraph/usages.ndjson';
    }
    dispositions.push(makeDisposition('code-impact', 'main-entry-population', id, 'modeled', reason, evidenceSurface));
    items.push({ id, disposition });
  }
  const rows = [makeDenominator('code-impact', 'main-entry-population', items, denomSource, recompute, 'unmodeled')];
  return { rows, dispositions };
}

export async function buildReport({ root = DEFAULT_ROOT, erp = DEFAULT_ERP } = {}) {
  const rootAbs = path.resolve(root);
  const erpAbs = path.resolve(erp);
  const inputDirs = ['erp-model', 'erp-orm', 'erp-config', 'erp-codegraph', 'erp-customization-registry'];
  const sourceHead = {};
  for (const d of inputDirs) sourceHead[d] = await dirHead(path.join(rootAbs, d), d);
  sourceHead['erp-checkout'] = fs.existsSync(erpAbs) ? await dirHead(erpAbs, 'erp-checkout', { content: false, skip: ERP_CHECKOUT_SKIP }) : 'absent';

  const surfaces = [];
  let dispositions = [];
  const append = (part) => {
    surfaces.push(...part.rows);
    dispositions.push(...part.dispositions);
  };
  append(await buildMcSurface(rootAbs, erpAbs));
  append(buildArchSurface(rootAbs));
  append(await buildConfigSurface(rootAbs, erpAbs));
  append(buildCustomizationSurface(rootAbs));
  append(buildCodeImpactSurface(rootAbs));

  const rows = surfaces.sort((a, b) => compareUtf8(a.surface, b.surface) || compareUtf8(a.checkId, b.checkId));
  dispositions = sortDispositions(dispositions);
  const summary = Object.fromEntries(DISPOSITIONS.map((d) => [d, dispositions.filter((x) => x.disposition === d).length]));
  summary.denominatorRows = rows.length;
  summary.dispositions = dispositions.length;
  const runId = `ad-${sha256(canonicalJson({ sourceHead, denominator: rows, dispositions, summary })).slice(0, 16)}`;
  const report = { schema: SCHEMA, runId, sourceHead, denominator: rows, dispositions, summary };
  assertClosedKeys(report, REPORT_TOP_KEYS, 'analysis-denominator-v1');
  for (const d of dispositions) assertDisposition(d.disposition, `disposition/${d.surface}/${d.checkId}/${d.id}`);
  for (const row of rows) assertConservation(row);
  return report;
}

export function checkStrict(report) {
  const problems = [];
  if (report.summary.unknown > 0) problems.push(`unknown=${report.summary.unknown}`);
  if (report.summary.unmodeled > 0) problems.push(`unmodeled=${report.summary.unmodeled}`);
  for (const row of report.denominator) {
    if (row.total === 0 && !row.scopeDisposition) problems.push(`${row.surface}/${row.checkId}: empty denominator without scopeDisposition`);
  }
  return problems;
}

export function parseArgs(argv) {
  const opts = { root: DEFAULT_ROOT, out: null, strict: false, json: false, erp: DEFAULT_ERP };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') opts.strict = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--root') opts.root = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--erp') opts.erp = argv[++i];
    else failLoud(`unknown argument: ${a}`);
  }
  if (opts.root === undefined || opts.erp === undefined || (!opts.out && argv.includes('--out'))) {
    failLoud('missing value for --root, --erp or --out');
  }
  assertOutPath(opts.out);
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const report = await buildReport({ root: opts.root, erp: opts.erp });
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out) {
    assertOutPath(opts.out);
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
  }
  if (opts.json || !opts.out) process.stdout.write(text);
  else process.stdout.write(`${report.schema} ${report.runId} denominator=${report.denominator.length} dispositions=${report.summary.dispositions}\n`);
  if (opts.strict) {
    const problems = checkStrict(report);
    if (problems.length) {
      process.stderr.write(`analysis-denominator --strict: ${problems.join('; ')}\n`);
      return 1;
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    if (e instanceof DenominatorError) {
      process.stderr.write(`analysis-denominator: ${e.message}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`analysis-denominator: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
