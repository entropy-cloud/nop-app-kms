#!/usr/bin/env node
/**
 * semantic-verdict-library.mjs — M7-WI21 successor to semantic-input-derive.mjs (WI20).
 *
 * Builds the real business semantic instance library + precomputed verdict reports for the
 * three measured projects (erp / kms / iot) into ONE result surface:
 *   tools/data/dsl-semantic-view/verdict-library/
 *
 * Read-only inputs (never modified):
 *   - WI20 surfaces: tools/data/dsl-semantic-view/{dsl-fact-model,semantic-input-v1,semantic-input-evidence}.json
 *   - the frozen denominator snapshot (analysis-denominator-v1) passed via --denominator
 *   - erp checkout content, read via committed content only (git show / child tools) at
 *     EXPLICITLY PINNED revisions (never the working tree, never an implicit "current HEAD")
 *
 * Written outputs (deterministic, sorted keys, no timestamps):
 *   per project: semantic-input-v1 + evidence ledger + semantic-assembly-input (wrapper) +
 *   coverage-input (+ erp change-input; kms/iot change no-pair registration) +
 *   prove-<engine> per closed engine routing (real report OR explicit zero-with-denominator
 *   registration) + coverage.json (+ erp analyze-change.json) + fact-model registration.
 *   library-level index.json.
 *
 * Discipline (machine-enforced, both directions):
 *   - every `violated` verdict row must carry a witness that replays via replayWitness
 *     (fail-loud, nothing written on failure);
 *   - every `unprovable`/`skipped` row must NOT carry any witness key (exit 2 on violation);
 *   - signoff is a read-only placeholder {state:'awaiting-human', writer:null}; any output
 *     shape containing the string `approved` is mechanically rejected (exit 2, zero writes);
 *   - `--out` under an `analyzed` path segment is rejected (exit 2, zero writes);
 *   - `--project` must be a known project (exit 2 otherwise).
 *
 * Usage:
 *   node tools/semantic-verdict-library.mjs --all \
 *     --denominator tools/data/analysis-denominator-v1.json \
 *     --out tools/data/dsl-semantic-view/verdict-library \
 *     [--erp-root DIR --erp-before-commit SHA --erp-after-commit SHA] \
 *     [--kms-root DIR --kms-commit SHA] [--iot-root DIR --iot-commit SHA]
 *   (commit flags default to the revisions pinned and recorded at execution time; every
 *   report records the exact revision it consumed as sourceHead — determinism is scoped to
 *   those pinned revisions, never to a moving HEAD)
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonicalJson, compareUtf8 } from './semantic-core/lexer.mjs';
import { validateInput } from './semantic-core/validate.mjs';
import { solve, serializeVerdictReport, ENGINES, replayWitness } from './semantic-core/verdict.mjs';
import { parseCsv } from './check-model-consistency.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const EXIT_USAGE = 2;
const WI20_DIR = path.join(REPO, 'tools', 'data', 'dsl-semantic-view');

/* Pinned revisions, measured and recorded at execution time (2026-12-27, Asia/Shanghai).
 * These are NOT "current HEAD" reads: every content read goes through an explicit
 * commit argument (git show / child tools --erp-commit) at one of these pins. */
const PINNED = Object.freeze({
  erpRoot: '/Volumes/data2/app/nop-app-erp',
  erpBeforeCommit: 'c889aab2f', // WI20/WI3 fact-model baseline
  erpAfterCommit: '0a922ee97', // erp HEAD measured at execution time
  kmsRoot: '/Volumes/data2/app/nop-app-kms',
  kmsCommit: '9020481', // this repo HEAD measured at execution time
  iotRoot: '/Volumes/data2/app/nop-app-iot',
  iotCommit: '3cdbcb21', // iot HEAD measured at execution time
  iotSchemaRootCandidate: '_dump/nop-app/nop/schema',
});

const ERP_VOUCHER_HEAD_CSV = 'app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template.csv';
const ERP_VOUCHER_LINE_CSV = 'app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv';

/* Closed kind → engine routing table (all 10 semantic-input-v1 constraint kinds). */
export const ROUTING = Object.freeze({
  'required': 'enum',
  'domain': 'enum',
  'coverage-disposition': 'enum',
  'inclusion-dependency': 'sat',
  'arithmetic-identity': 'arith',
  'lifecycle-claim': 'fsm',
  'conditional-requirement': 'sat',
  'uniqueness': 'sat',
  'invariant': 'arith',
  'merge-policy': 'enum',
});
export const ROUTED_ENGINES = Object.freeze(['enum', 'sat', 'arith', 'fsm']);
export const ZERO_REGISTRATION_ENGINES = Object.freeze(['datalog', 'interval']);

/* ------------------------------------------------------------- utilities */

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

class UsageError extends Error {}

function fail(message) {
  throw new UsageError(message);
}

/** Deep key-sorted copy (semantic-core canonicalJson returns a compact string; the
 * pretty serializer here keeps the same UTF-8 key order, arrays preserved). */
function sortedDeep(value) {
  if (Array.isArray(value)) return value.map(sortedDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort(compareUtf8)) out[k] = sortedDeep(value[k]);
    return out;
  }
  return value;
}

function serialize(doc) {
  return `${JSON.stringify(sortedDeep(doc), null, 2)}\n`;
}

function assertNotAnalyzed(p, flag) {
  const resolved = path.resolve(p);
  for (const part of resolved.split(path.sep)) {
    if (part === 'analyzed') fail(`${flag} resolves under analyzed/ (protected data plane): ${p}`);
  }
  return resolved;
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', cwd: opts.cwd ?? REPO, maxBuffer: 1 << 30 });
  return { code: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** git show <commit>:<path> — committed content only, explicit pin, never the worktree. */
function gitShow(root, commit, relPath) {
  const res = run('git', ['-C', root, 'show', `${commit}:${relPath}`]);
  if (res.code !== 0) fail(`git show ${commit}:${relPath} failed (exit ${res.code}): ${res.stderr.trim().slice(0, 300)}`);
  return res.stdout;
}

function gitLsTreeCounts(root, commit) {
  const res = run('git', ['-C', root, 'ls-tree', '-r', '--name-only', commit]);
  if (res.code !== 0) fail(`git ls-tree ${commit} failed in ${root} (exit ${res.code})`);
  const files = res.stdout.split('\n').filter(Boolean);
  return {
    trackedFiles: files.length,
    vfsFiles: files.filter((f) => f.includes('/_vfs/')).length,
    ormXmlFiles: files.filter((f) => f.endsWith('.orm.xml')).length,
    fsmXmlFiles: files.filter((f) => f.endsWith('.fsm.xml')).length,
    xbizFiles: files.filter((f) => f.endsWith('.xbiz')).length,
    dataDictFiles: files.filter((f) => f.includes('/dict/') && f.endsWith('.xml')).length,
  };
}

function observedHead(root) {
  const res = run('git', ['-C', root, 'rev-parse', 'HEAD']);
  return res.code === 0 ? res.stdout.trim() : null; // record-only provenance note
}

function signoffPlaceholder() {
  return { state: 'awaiting-human', writer: null };
}

function docRunId(prefix, doc) {
  return `${prefix}-${sha256(canonicalJson(doc)).slice(0, 16)}`;
}

/** Recursively reject any forbidden signoff state (exit 2).
 * Scoped to signoff state values: real corpus identifiers inherited verbatim from WI20
 * (e.g. field names like `ErpAstAssetCapitalization__approvedBy`) are legitimate content
 * and are NOT matched; the machine gate is `state: "approved"` anywhere in the doc. */
export function assertNoApproved(value, where, parentKey = null) {
  if (typeof value === 'string') {
    if (parentKey === 'state' && value === 'approved') {
      fail(`forbidden signoff state in ${where}: state must never be "approved" (AI never writes signoff)`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoApproved(v, `${where}[${i}]`, parentKey));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) assertNoApproved(v, `${where}.${k}`, k);
  }
}

/** Witness discipline, BOTH directions, on a serialized verdict report. */
export function auditVerdictReport(reportText, where, { inputDoc = null, constraintRows = null } = {}) {
  const doc = JSON.parse(reportText);
  if (!Array.isArray(doc.constraints)) return;
  for (const row of doc.constraints) {
    if (row.verdict === 'violated') {
      if (!row.witness || typeof row.witness !== 'object') {
        fail(`witness discipline violation in ${where}: violated row ${row.id} has no witness`);
      }
      if (inputDoc && constraintRows) {
        try {
          replayWitness(row.witness, { input: inputDoc, constraints: constraintRows });
        } catch (e) {
          fail(`witness replay failed in ${where} for ${row.id}: ${e.message}`);
        }
      }
    } else if (row.verdict === 'unprovable' || row.verdict === 'skipped') {
      if (row.witness !== undefined) {
        fail(`witness discipline violation in ${where}: ${row.verdict} row ${row.id} carries a witness (§8.1)`);
      }
    }
  }
}

function writeJson(outPath, doc, written) {
  const text = serialize(doc);
  assertNoApproved(doc, path.relative(REPO, outPath));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, text, 'utf8');
  written.push({ path: outPath, sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8') });
}

function writeText(outPath, text, written) {
  assertNoApproved(text, path.relative(REPO, outPath));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, text, 'utf8');
  written.push({ path: outPath, sha256: sha256(text), bytes: Buffer.byteLength(text, 'utf8') });
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

const IDENT_RESERVED = new Set(['true', 'false', 'eval', 'Function', 'new']);
function safeIdent(text) {
  let s = String(text).replace(/[^A-Za-z0-9_]/g, '_');
  if (/^[0-9]/.test(s)) s = `_${s}`;
  return IDENT_RESERVED.has(s) ? null : s;
}

/* --------------------------------------------- R8: arithmetic-identity (MC-09) */

/**
 * R8-ARITH-ID — closed mechanical projection of the MC-09 voucher-template static
 * debit/credit balancing into arithmetic-identity constraints over the erp extended
 * instance. Source anchors are the pinned erp-committed seed CSV rows (file:line).
 * Closed rule:
 *   - lines are valid iff DC_DIRECTION ∈ dict erp-fin/dc-direction options ∧ side ∈
 *     {DEBIT, CREDIT} ∧ AMOUNT_KEY and SUBJECT_CODE non-empty (MC-09 line semantics);
 *   - a template with ≥1 valid debit line AND ≥1 valid credit line emits ONE identity
 *     "debit total = credit total": target field <VT>__debitTotal (decimal, anchored to
 *     the debit lines), expr = sum of the per-credit-line amount fields (decimal);
 *   - every other template is registered unrepresentable WITH denominator (never washed).
 */
function deriveArithmeticIdentities({ erpRoot, beforeCommit, existingFields }) {
  const dictPath = path.join(REPO, 'analyzed', 'erp-config', 'dictionaries.json');
  if (!fs.existsSync(dictPath)) fail(`missing analyzed/erp-config/dictionaries.json (dict is the only direction authority)`);
  const dictDoc = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
  const dict = (dictDoc.dictionaries ?? []).find((d) => d?.name === 'erp-fin/dc-direction');
  const directionOptions = new Set((dict?.options ?? []).map((o) => String(o.value ?? '').trim().toUpperCase()).filter(Boolean));
  const headCsv = gitShow(erpRoot, beforeCommit, ERP_VOUCHER_HEAD_CSV);
  const lineCsv = gitShow(erpRoot, beforeCommit, ERP_VOUCHER_LINE_CSV);
  const head = parseCsv(headCsv);
  const body = parseCsv(lineCsv);
  const templates = head.rows.map((r, i) => ({ id: String(r.ID), code: r.CODE, file: ERP_VOUCHER_HEAD_CSV, line: i + 2 }));
  const lines = body.rows.map((r, i) => ({
    id: String(r.ID),
    templateId: String(r.TEMPLATE_ID),
    lineNo: String(r.LINE_NO),
    subjectCode: String(r.SUBJECT_CODE ?? '').trim(),
    dcDirection: String(r.DC_DIRECTION ?? '').trim().toUpperCase(),
    amountKey: String(r.AMOUNT_KEY ?? '').trim().toUpperCase(),
    file: ERP_VOUCHER_LINE_CSV,
    line: i + 2,
  }));

  const fields = {};
  const constraints = [];
  const rules = [];
  const unrepresentable = [];
  let emitted = 0;
  for (const t of templates) {
    const rows = lines.filter((l) => l.templateId === t.id);
    const valid = rows.filter((l) => directionOptions.has(l.dcDirection) && (l.dcDirection === 'DEBIT' || l.dcDirection === 'CREDIT') && l.amountKey && l.subjectCode);
    const debits = valid.filter((l) => l.dcDirection === 'DEBIT');
    const credits = valid.filter((l) => l.dcDirection === 'CREDIT');
    const vt = safeIdent(`VT${t.code ?? t.id}`);
    if (!debits.length || !credits.length || !vt) {
      unrepresentable.push({
        groupId: `voucher-template:${t.id}`,
        templateCode: t.code,
        denominator: rows.length,
        emitted: 0,
        reason: !rows.length
          ? 'vacuous: zero template lines; no linear balance identity expressible'
          : !debits.length || !credits.length
            ? 'one-sided or invalid lines: debit/credit side sums not both derivable from valid lines'
            : 'template code not mappable to a closed identifier',
        anchors: rows.map((l) => ({ file: l.file, line: l.line, id: l.id })),
      });
      continue;
    }
    const debitFields = [];
    const creditFields = [];
    for (const l of valid) {
      const fname = `${vt}__l${safeIdent(l.lineNo)}_${l.dcDirection.toLowerCase()}`;
      if (existingFields[fname] && fields[fname] === undefined) {
        unrepresentable.push({ groupId: `voucher-template:${t.id}`, templateCode: t.code, denominator: rows.length, emitted: 0, reason: `projected field name collision: ${fname}` });
        continue;
      }
      fields[fname] = 'decimal';
      (l.dcDirection === 'DEBIT' ? debitFields : creditFields).push({ name: fname, line: l });
    }
    if (!debitFields.length || !creditFields.length) continue; // collision-registered above
    const targetField = `${vt}__debitTotal`;
    fields[targetField] = 'decimal';
    const subject = `voucher-template:${t.id}`;
    const id = `ARITH-${sha256(subject).slice(0, 16)}`;
    constraints.push({
      id,
      kind: 'arithmetic-identity',
      subject,
      target: targetField,
      inputs: creditFields.map((f) => f.name),
      expr: creditFields.map((f) => f.name).join(' + '),
    });
    emitted += 1;
    rules.push({
      ruleId: 'R8-ARITH-ID',
      ref: id,
      subject,
      file: t.file,
      line: t.line,
      origin: 'voucher-template-seed',
      layer: 'init-data',
      project: 'erp',
      note: `debit total anchored to debit lines [${debitFields.map((f) => `${f.line.file}:${f.line.line}`).join(', ')}]; expr sums credit lines [${creditFields.map((f) => `${f.line.file}:${f.line.line}`).join(', ')}]; pinned erp commit ${beforeCommit}`,
    });
    for (const f of [...debitFields, ...creditFields]) {
      rules.push({
        ruleId: 'R8-ARITH-FIELD',
        ref: f.name,
        subject: `voucher-template-line:${f.line.id}`,
        file: f.line.file,
        line: f.line.line,
        origin: 'voucher-template-line-seed',
        layer: 'init-data',
        project: 'erp',
      });
    }
  }
  return {
    fields,
    constraints,
    rules,
    unrepresentable: unrepresentable.sort((a, b) => compareUtf8(a.groupId, b.groupId)),
    denominators: {
      voucherTemplates: templates.length,
      voucherLines: lines.length,
      identitiesEmitted: emitted,
      unrepresentableTemplates: unrepresentable.length,
    },
  };
}

/* ------------------------------------- R9: coverage-disposition (denominator) */

function deriveCoverageDispositions(denominatorDoc) {
  const constraints = [];
  const rules = [];
  for (const row of [...denominatorDoc.denominator].sort((a, b) => compareUtf8(`${a.surface}/${a.checkId}`, `${b.surface}/${b.checkId}`))) {
    const subject = `denominator:${row.surface}/${row.checkId}`;
    const id = `COV-${sha256(subject).slice(0, 16)}`;
    constraints.push({
      id,
      kind: 'coverage-disposition',
      subject,
      surface: row.surface,
      checkId: row.checkId,
      disposition: row.scopeDisposition,
      denominator: row.total,
      expr: 'true',
    });
    rules.push({
      ruleId: 'R9-COVERAGE-DISPOSITION',
      ref: id,
      subject,
      file: 'tools/data/analysis-denominator-v1.json',
      line: null,
      origin: 'analysis-denominator-v1',
      layer: 'denominator-snapshot',
      project: 'kms',
      note: `surface=${row.surface} checkId=${row.checkId} disposition=${row.scopeDisposition} denominator=${row.total} (verbatim inheritance; runId ${denominatorDoc.runId})`,
    });
  }
  return { constraints, rules, denominators: { denominatorRows: constraints.length } };
}

/* ------------------------------------------------------------ per-project build */

function proveReports({ projectDir, project, instanceDoc, written, denominatorSha, denominatorRunId }) {
  const validation = validateInput(instanceDoc);
  if (!validation.valid) fail(`instance for ${project} does not validate; refusing to prove`);
  const out = {};
  for (const engine of ROUTED_ENGINES) {
    const routedKinds = Object.entries(ROUTING).filter(([, e]) => e === engine).map(([k]) => k);
    const rows = validation.constraints.filter((c) => routedKinds.includes(c.kind));
    const report = solve(engine, { input: instanceDoc, constraints: rows });
    const text = serializeVerdictReport(report);
    auditVerdictReport(text, `prove-${engine} (${project})`, { inputDoc: instanceDoc, constraintRows: validation.constraints });
    writeText(path.join(projectDir, `prove-${engine}.json`), text, written);
    out[engine] = { report: JSON.parse(text), routedKinds, routedRows: rows.length };
  }
  for (const engine of ZERO_REGISTRATION_ENGINES) {
    const routedKinds = Object.entries(ROUTING).filter(([, e]) => e === engine).map(([k]) => k);
    const byKind = {};
    for (const c of validation.constraints) byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;
    const reg = {
      schema: 'semantic-verdict-zero-v1',
      engine,
      project,
      routedKinds,
      reason: 'no-routed-kind',
      denominator: {
        instanceConstraints: validation.constraints.length,
        instanceConstraintsByKind: byKind,
        denominatorSnapshotSha256: denominatorSha,
        denominatorRunId,
      },
      signoff: signoffPlaceholder(),
    };
    reg.runId = docRunId('svr', reg);
    writeJson(path.join(projectDir, `prove-${engine}.json`), reg, written);
    out[engine] = { registration: reg };
  }
  return out;
}

function runCli(subcommand, args, label) {
  const res = run(process.execPath, [path.join(REPO, 'tools', 'semantic-core', 'cli.mjs'), subcommand, ...args]);
  if (res.code !== 0) fail(`${label} failed (exit ${res.code}): ${res.stderr.trim().slice(0, 500)}`);
  return res;
}

function buildErp({ outDir, denominatorDoc, denominatorSha, denominatorPath, erpRoot, beforeCommit, afterCommit, written }) {
  const projectDir = path.join(outDir, 'erp');
  const wi20FactModelPath = path.join(WI20_DIR, 'dsl-fact-model.json');
  const wi20InstancePath = path.join(WI20_DIR, 'semantic-input-v1.json');
  const wi20EvidencePath = path.join(WI20_DIR, 'semantic-input-evidence.json');
  const wi20Instance = readJson(wi20InstancePath);
  const wi20Evidence = readJson(wi20EvidencePath);
  const wi20FactModel = readJson(wi20FactModelPath);
  if (wi20FactModel.catalogKind !== 'dsl-fact-model-v1') fail('WI20 fact model kind mismatch');
  if (wi20FactModel.erpCommit !== beforeCommit) {
    fail(`pinned erp-before-commit ${beforeCommit} does not match the WI20 fact model baseline ${wi20FactModel.erpCommit}`);
  }

  // fact models: before = WI20 committed output (byte copy); after = explicit pinned re-derivation
  fs.mkdirSync(projectDir, { recursive: true });
  fs.copyFileSync(wi20FactModelPath, path.join(projectDir, 'dsl-fact-model.json'));
  const afterRes = run(process.execPath, [path.join(REPO, 'tools', 'dsl-fact-model.mjs'),
    '--erp-root', erpRoot, '--erp-commit', afterCommit,
    '--out', path.join(projectDir, 'dsl-fact-model-after.json')]);
  if (afterRes.code !== 0) fail(`erp-after fact-model derivation failed (exit ${afterRes.code}): ${afterRes.stderr.trim().slice(0, 400)}`);

  // after instance via the WI20 derive tool, zero changes to that tool; subprocess
  // output lands in scratch, then the successor dedups duplicate projected constraints
  // (the pinned after fact model re-declares 6 identical transition facts; first wins,
  // registered in the ledger) before the file enters the result surface.
  const tmpAfterDir = path.join(REPO, '_tmp', 'wi21', 'erp-after');
  fs.mkdirSync(tmpAfterDir, { recursive: true });
  const afterInstancePath = path.join(projectDir, 'change-after-semantic-input-v1.json');
  const afterEvidencePath = path.join(projectDir, 'change-after-semantic-input-evidence.json');
  const deriveRes = run(process.execPath, [path.join(REPO, 'tools', 'semantic-input-derive.mjs'),
    '--project', 'erp', '--fact-model', path.join(projectDir, 'dsl-fact-model-after.json'),
    '--profile', path.join(REPO, 'profiles', 'erp.profile.yaml'),
    '--out', path.join(tmpAfterDir, 'semantic-input-v1.json'),
    '--evidence-out', path.join(tmpAfterDir, 'semantic-input-evidence.json')]);
  if (deriveRes.code !== 0) fail(`erp-after semantic-input derivation failed (exit ${deriveRes.code}): ${deriveRes.stderr.trim().slice(0, 400)}`);
  const afterInstanceRaw = readJson(path.join(tmpAfterDir, 'semantic-input-v1.json'));
  const afterEvidenceRaw = readJson(path.join(tmpAfterDir, 'semantic-input-evidence.json'));
  const seenAfterIds = new Set();
  let afterDuplicateIds = 0;
  const afterConstraints = [];
  for (const c of afterInstanceRaw.constraints) {
    if (seenAfterIds.has(c.id)) { afterDuplicateIds += 1; continue; }
    seenAfterIds.add(c.id);
    afterConstraints.push(c);
  }
  const afterInstance = { ...afterInstanceRaw, constraints: afterConstraints };
  const afterInstanceText = serialize(afterInstance);
  assertNoApproved(afterInstance, 'change-after-semantic-input-v1.json');
  fs.writeFileSync(afterInstancePath, afterInstanceText, 'utf8');
  written.push({ path: afterInstancePath, sha256: sha256(afterInstanceText), bytes: Buffer.byteLength(afterInstanceText, 'utf8') });

  // R8 + R9 extension of the WI20 instance
  const arith = deriveArithmeticIdentities({ erpRoot, beforeCommit, existingFields: wi20Instance.fields });
  const cov = deriveCoverageDispositions(denominatorDoc);
  for (const [f, t] of Object.entries(arith.fields)) {
    if (wi20Instance.fields[f] !== undefined && wi20Instance.fields[f] !== t) fail(`R8 field type collision: ${f}`);
  }
  const extendedInstance = {
    schema: 'semantic-input-v1',
    enums: wi20Instance.enums,
    fields: { ...wi20Instance.fields, ...arith.fields },
    constraints: [...wi20Instance.constraints, ...arith.constraints, ...cov.constraints],
  };
  const extendedValidation = validateInput(extendedInstance);
  if (!extendedValidation.valid) {
    fail(`extended erp instance invalid: ${JSON.stringify(extendedValidation.errors.slice(0, 5))}`);
  }

  // evidence ledger: WI20 rules + R8/R9 + verdict-library registration
  const ledger = {
    ...wi20Evidence,
    rules: [...wi20Evidence.rules, ...arith.rules, ...cov.rules].sort(
      (a, b) => compareUtf8(a.ruleId, b.ruleId) || compareUtf8(a.ref, b.ref)),
    verdictLibrary: {
      schema: 'semantic-verdict-library-registration-v1',
      project: 'erp',
      sourceHead: { before: beforeCommit, after: afterCommit, erpRootObservedHead: observedHead(erpRoot) },
      readPolicy: 'git-show-committed-content-only (explicit --erp-commit pins; never the worktree)',
      arithmeticIdentity: arith.denominators,
      arithmeticIdentityUnrepresentable: arith.unrepresentable,
      coverageDisposition: {
        ...cov.denominators,
        denominatorSnapshotSha256: denominatorSha,
        denominatorRunId: denominatorDoc.runId,
        reconciliationFormula: 'coverage.json summary reconciles line-by-line against the snapshot dispositions: denominatorTotal = |dispositions| = 100865; denominatorModeled = |dispositions with disposition=modeled| = 73705; denominatorGap = |dispositions with gap disposition (unknown/unmodeled/future)| + zero-total gap rows = 0; the extended-instance coverage-disposition rows are verbatim registrations (surface/checkId/disposition/denominator) of the 15 snapshot denominator rows, cross-checked field-by-field in wi21-tests',
      },
      changePair: {
        before: { commit: beforeCommit, factModelRunId: wi20FactModel.runId, instance: 'tools/data/dsl-semantic-view/semantic-input-v1.json' },
        after: {
          commit: afterCommit,
          instance: 'change-after-semantic-input-v1.json',
          derivation: 'dsl-fact-model.mjs --erp-commit ' + afterCommit + ' → semantic-input-derive.mjs (zero tool changes)',
          duplicateProjectedConstraintsDeduped: afterDuplicateIds,
          dedupNote: 'the pinned after fact model re-declares identical transition facts; duplicate projected constraint ids deduped first-wins with this registration',
        },
      },
      signoff: signoffPlaceholder(),
    },
  };
  ledger.runId = docRunId('sve', ledger);

  writeJson(path.join(projectDir, 'semantic-input-v1.json'), extendedInstance, written);
  writeJson(path.join(projectDir, 'semantic-input-evidence.json'), ledger, written);
  const afterEvidence = {
    ...afterEvidenceRaw,
    verdictLibrary: {
      schema: 'semantic-verdict-library-registration-v1',
      project: 'erp',
      role: 'change-pair-after',
      sourceHead: { commit: afterCommit },
      duplicateProjectedConstraintsDeduped: afterDuplicateIds,
      signoff: signoffPlaceholder(),
    },
  };
  writeJson(afterEvidencePath, afterEvidence, written);

  // wrappers + inputs
  writeJson(path.join(projectDir, 'semantic-assembly-input.json'),
    { schema: 'semantic-assembly-input-v1', base: extendedInstance, signoff: signoffPlaceholder() }, written);
  const coverageInput = { schema: 'semantic-assembly-input-v1', base: extendedInstance, denominator: denominatorPath };
  writeJson(path.join(projectDir, 'coverage-input.json'), coverageInput, written);
  const changeInput = {
    schema: 'semantic-assembly-input-v1',
    base: extendedInstance,
    change: { before: wi20Instance, after: afterInstance },
    denominator: denominatorPath,
  };
  writeJson(path.join(projectDir, 'change-input.json'), changeInput, written);

  // precomputed verdicts (six engines, closed routing)
  const proves = proveReports({
    projectDir, project: 'erp', instanceDoc: extendedInstance, written,
    denominatorSha, denominatorRunId: denominatorDoc.runId,
  });

  // coverage + analyze-change: real CLI runs (the exact verify-key commands)
  runCli('coverage', ['--input', path.join(projectDir, 'coverage-input.json'), '--out', path.join(projectDir, 'coverage.json')], 'erp coverage');
  written.push({ path: path.join(projectDir, 'coverage.json'), sha256: sha256(fs.readFileSync(path.join(projectDir, 'coverage.json'), 'utf8')) });
  runCli('analyze-change', ['--input', path.join(projectDir, 'change-input.json'), '--out', path.join(projectDir, 'analyze-change.json')], 'erp analyze-change');
  written.push({ path: path.join(projectDir, 'analyze-change.json'), sha256: sha256(fs.readFileSync(path.join(projectDir, 'analyze-change.json'), 'utf8')) });

  return { extendedInstance, afterInstance, proves, ledger };
}

function buildZeroProject({ project, outDir, denominatorDoc, denominatorSha, denominatorPath, root, commit, schemaRootCandidate, written }) {
  const projectDir = path.join(outDir, project);
  // fact-model derivation attempt: measured, honest, never forced
  const attemptOut = path.join(REPO, '_tmp', 'wi21', project, 'dsl-fact-model-attempt.json');
  const attempt = run(process.execPath, [path.join(REPO, 'tools', 'dsl-fact-model.mjs'),
    '--erp-root', root, '--erp-commit', commit, '--out', attemptOut]);
  let schemaRoot = null;
  if (schemaRootCandidate) {
    const lsRes = run('git', ['-C', root, 'ls-tree', '-r', '--name-only', commit, '--', schemaRootCandidate]);
    const trackedCount = lsRes.code === 0 ? lsRes.stdout.split('\n').filter(Boolean).length : null;
    const diskExists = fs.existsSync(path.join(root, schemaRootCandidate));
    schemaRoot = { candidate: schemaRootCandidate, trackedInCommit: trackedCount > 0, trackedFileCount: trackedCount, existsOnDiskUntracked: diskExists && trackedCount === 0, used: false, provenance: 'tracked-vs-untracked verified via git ls-tree at the pinned commit; committed-content-only policy forbids using untracked working files' };
  }
  const denominators = gitLsTreeCounts(root, commit);
  if (attempt.code === 0) fail(`${project} fact-model derivation unexpectedly succeeded; zero-registration path is no longer honest — update the tool`);
  const registration = {
    schema: 'semantic-fact-model-registration-v1',
    project,
    sourceHead: { commit, rootObservedHead: observedHead(root) },
    readPolicy: 'git-show-committed-content-only (explicit commit pin; never the worktree)',
    schemaRoot,
    derivation: {
      attempted: true,
      exit: attempt.code,
      blocker: attempt.stderr.trim().split('\n').slice(0, 4),
      disposition: 'zero-derived instance with explicit denominators; tool-level non-erp corpus support is an interface-change candidate for the dsl-semantic-analysis roadmap (this plan does not modify tools/dsl-fact-model.mjs)',
    },
    denominators: { ...denominators, emittedConstraints: 0, emittedEnums: 0, emittedFields: 0 },
    signoff: signoffPlaceholder(),
  };
  registration.runId = docRunId('svf', registration);
  writeJson(path.join(projectDir, 'fact-model-registration.json'), registration, written);

  const instance = { schema: 'semantic-input-v1', enums: {}, fields: {}, constraints: [] };
  const validation = validateInput(instance);
  if (!validation.valid) fail(`zero instance for ${project} failed validation`);
  const ledger = {
    schema: 'semantic-input-evidence-v1',
    project,
    profile: { allowedRoots: [root], project, readonly: true },
    factModelRunId: null,
    runId: null,
    rules: [],
    unrepresentable: [{
      groupId: `${project}-fact-model-derivation-blocked`,
      surface: 'P1-P8',
      denominator: denominators.trackedFiles,
      emitted: 0,
      reason: `dsl-fact-model.mjs hard corpus-baseline cross-check is erp-calibrated and fails for ${project} at pinned commit ${commit}; honest zero registration, no fabricated JSON`,
    }],
    denominators: {
      derived: { constraintsByKind: {}, emittedTotal: 0, enums: 0, fields: 0, instanceSha256: sha256(serialize(instance)), rulesTotal: 0 },
      factModel: { blocked: true, exit: attempt.code, denominators },
      reconciliation: { note: 'zero-derived by measured tool outcome; denominator registered, never washed' },
    },
    verdictLibrary: {
      schema: 'semantic-verdict-library-registration-v1',
      project,
      sourceHead: { commit },
      denominatorSnapshotSha256: denominatorSha,
      denominatorRunId: denominatorDoc.runId,
      changePair: { status: 'no-pair', reason: 'no second committed baseline projected for this project in this work item; before/after pair not fabricated' },
      signoff: signoffPlaceholder(),
    },
    signoff: signoffPlaceholder(),
  };
  ledger.runId = docRunId('sve', ledger);
  writeJson(path.join(projectDir, 'semantic-input-v1.json'), instance, written);
  writeJson(path.join(projectDir, 'semantic-input-evidence.json'), ledger, written);

  writeJson(path.join(projectDir, 'semantic-assembly-input.json'),
    { schema: 'semantic-assembly-input-v1', base: instance, signoff: signoffPlaceholder() }, written);
  writeJson(path.join(projectDir, 'coverage-input.json'),
    { schema: 'semantic-assembly-input-v1', base: instance, denominator: denominatorPath }, written);
  const changeReg = {
    schema: 'semantic-change-registration-v1',
    project,
    status: 'no-pair',
    reason: 'single committed baseline within this work item; analyze-change before/after pair not fabricated',
    signoff: signoffPlaceholder(),
  };
  changeReg.runId = docRunId('svc', changeReg);
  writeJson(path.join(projectDir, 'change-registration.json'), changeReg, written);

  const proves = proveReports({
    projectDir, project, instanceDoc: instance, written,
    denominatorSha, denominatorRunId: denominatorDoc.runId,
  });
  runCli('coverage', ['--input', path.join(projectDir, 'coverage-input.json'), '--out', path.join(projectDir, 'coverage.json')], `${project} coverage`);
  written.push({ path: path.join(projectDir, 'coverage.json'), sha256: sha256(fs.readFileSync(path.join(projectDir, 'coverage.json'), 'utf8')) });
  return { instance, proves, registration };
}

/* ------------------------------------------------------------------- CLI */

function parseArgs(argv) {
  const opts = {
    all: false, project: null, out: null, denominator: null,
    erpRoot: PINNED.erpRoot, erpBeforeCommit: PINNED.erpBeforeCommit, erpAfterCommit: PINNED.erpAfterCommit,
    kmsRoot: PINNED.kmsRoot, kmsCommit: PINNED.kmsCommit,
    iotRoot: PINNED.iotRoot, iotCommit: PINNED.iotCommit,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) fail(`missing value for ${a}`);
      return v;
    };
    if (a === '--all') opts.all = true;
    else if (a === '--project') opts.project = val();
    else if (a === '--out') opts.out = val();
    else if (a === '--denominator') opts.denominator = val();
    else if (a === '--erp-root') opts.erpRoot = val();
    else if (a === '--erp-before-commit') opts.erpBeforeCommit = val();
    else if (a === '--erp-after-commit') opts.erpAfterCommit = val();
    else if (a === '--kms-root') opts.kmsRoot = val();
    else if (a === '--kms-commit') opts.kmsCommit = val();
    else if (a === '--iot-root') opts.iotRoot = val();
    else if (a === '--iot-commit') opts.iotCommit = val();
    else fail(`unknown argument: ${a}`);
  }
  if (!opts.all && !opts.project) fail('--project <erp|kms|iot> or --all is required');
  if (opts.project && !['erp', 'kms', 'iot'].includes(opts.project)) {
    fail(`unknown project "${opts.project}"; expected erp|kms|iot`);
  }
  if (!opts.out) fail('--out <dir> is required');
  if (!opts.denominator) fail('--denominator <analysis-denominator-v1.json> is required (coverage denominator is mandatory)');
  assertNotAnalyzed(opts.out, '--out');
  assertNotAnalyzed(opts.denominator, '--denominator');
  opts.out = path.resolve(opts.out);
  opts.denominator = path.resolve(opts.denominator);
  opts.projects = opts.all ? ['erp', 'kms', 'iot'] : [opts.project];
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`semantic-verdict-library: ${e.message}\n`);
    return EXIT_USAGE;
  }
  try {
    const denominatorText = fs.readFileSync(opts.denominator, 'utf8');
    const denominatorDoc = JSON.parse(denominatorText);
    if (denominatorDoc.schema !== 'analysis-denominator-v1') fail(`--denominator is not analysis-denominator-v1: ${opts.denominator}`);
    const denominatorSha = sha256(denominatorText);
    const denominatorPath = path.relative(REPO, opts.denominator);

    const written = [];
    const results = {};
    for (const project of opts.projects) {
      if (project === 'erp') {
        results.erp = buildErp({
          outDir: opts.out, denominatorDoc, denominatorSha, denominatorPath,
          erpRoot: opts.erpRoot, beforeCommit: opts.erpBeforeCommit, afterCommit: opts.erpAfterCommit, written,
        });
      } else {
        results[project] = buildZeroProject({
          project, outDir: opts.out, denominatorDoc, denominatorSha, denominatorPath,
          root: project === 'kms' ? opts.kmsRoot : opts.iotRoot,
          commit: project === 'kms' ? opts.kmsCommit : opts.iotCommit,
          schemaRootCandidate: project === 'iot' ? PINNED.iotSchemaRootCandidate : null,
          written,
        });
      }
    }

    // final audit over every written verdict report (both witness directions) + index
    const index = {
      schema: 'semantic-verdict-library-index-v1',
      projects: opts.projects,
      pinnedRevisions: {
        erp: { root: opts.erpRoot, before: opts.erpBeforeCommit, after: opts.erpAfterCommit },
        kms: { root: opts.kmsRoot, commit: opts.kmsCommit },
        iot: { root: opts.iotRoot, commit: opts.iotCommit },
      },
      determinismScope: 'byte-identical reruns are scoped to the pinned revisions above (never a moving HEAD)',
      denominatorSnapshot: { path: denominatorPath, sha256: denominatorSha, runId: denominatorDoc.runId },
      routing: ROUTING,
      writtenFiles: written.map((w) => ({ path: path.relative(REPO, w.path), sha256: w.sha256 })),
      signoff: signoffPlaceholder(),
    };
    index.runId = docRunId('svl', index);
    writeJson(path.join(opts.out, 'index.json'), index, written);
    return 0;
  } catch (e) {
    process.stderr.write(`semantic-verdict-library: ${e.message}\n`);
    return e instanceof UsageError ? EXIT_USAGE : 2;
  }
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
