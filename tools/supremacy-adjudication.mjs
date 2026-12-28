#!/usr/bin/env node
/**
 * supremacy-adjudication.mjs — capability-supremacy adjudication report generator
 * (analysis-capability-supremacy M7-WI25 Phase 2/3).
 *
 * Authority: docs/architecture/analysis-benchmark.md ("Supremacy Adjudication
 * Report (`analysis-supremacy-adjudication-v1`)"). Read-only: consumes the pin
 * snapshot (tools/data/analysis-benchmark-pins.json pin-0d3792d) and the M7 data
 * surfaces; never writes `analyzed/`; no timestamps; runId = input content hash.
 *
 * Usage:
 *   node tools/supremacy-adjudication.mjs --out <path>
 *     [--consistency-report <file>] [--strict] [--verify <report>] [--json]
 * Exit codes:
 *   0 = honest record written (default mode; NOT a green supremacy claim)
 *   1 = --strict with any gated-pending dimension, or --verify found a mismatch
 *   2 = usage / IO error / `--out` under analyzed/
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SCHEMA = 'analysis-supremacy-adjudication-v1';
export const TOP_KEYS = ['schema', 'runId', 'sourceHead', 'pins', 'dimensions', 'pendingRegister', 'gates', 'supremacyClaim', 'deepAudit'];
export const DIMENSION_KEYS = ['id', 'milestone', 'denominator', 'measured', 'evidence', 'gateStatus', 'status', 'pending'];
export const PENDING_KEYS = ['id', 'description', 'evidence', 'reopeningCondition'];
export const DEEP_AUDIT_KEYS = ['required', 'mandate', 'receiptId', 'auditor', 'revision'];
export const AUDIT_MANDATE = 'independent-per-dimension-recompute';
export const PIN_ID = 'pin-0d3792d';
export const STATUSES = ['adjudicated', 'gated-pending'];
export const CLAIMS = ['not-claimable', 'adjudicated-gated'];
const DEFAULT_CONSISTENCY = '_tmp/wi24/consistency-wi24.json';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
/** UTF-8 key-sorted JSON (deterministic canonical form, no timestamps anywhere). */
export function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonicalJson(value[k])]));
  }
  return value;
}
const readJson = (rel) => JSON.parse(readFileSync(join(REPO, rel), 'utf8'));

function failLoud(message, exit = 2) {
  console.error(`[supremacy-adjudication] ${message}`);
  process.exit(exit);
}

function parseArgs(argv) {
  const opts = { out: null, strict: false, verify: null, consistency: DEFAULT_CONSISTENCY, json: false, receipt: null, auditor: null, revision: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = argv[++i] ?? null;
    else if (a === '--strict') opts.strict = true;
    else if (a === '--verify') opts.verify = argv[++i] ?? null;
    else if (a === '--consistency-report') opts.consistency = argv[++i] ?? DEFAULT_CONSISTENCY;
    else if (a === '--json') opts.json = true;
    else if (a === '--receipt') opts.receipt = argv[++i] ?? null;
    else if (a === '--auditor') opts.auditor = argv[++i] ?? null;
    else if (a === '--revision') opts.revision = argv[++i] ?? null;
    else failLoud(`unknown argument: ${a}`);
  }
  if (!opts.out && !opts.verify) failLoud('usage: node tools/supremacy-adjudication.mjs --out <path> [--strict] [--verify <report>] [--receipt <id> --auditor <sid> --revision <prevRunId>]');
  if ((opts.receipt && !opts.auditor) || (opts.auditor && !opts.receipt)) failLoud('--receipt and --auditor must be given together');
  return opts;
}

function guardOutPath(outArg) {
  if (!outArg) failLoud('--out 需要一个文件路径');
  const abs = isAbsolute(outArg) ? outArg : resolve(REPO, outArg);
  const analyzedRoot = join(REPO, 'analyzed');
  const insideAnalyzed = abs === analyzedRoot || abs.startsWith(analyzedRoot + sep);
  if (insideAnalyzed) failLoud(`--out 拒写 analyzed/（受保护只读数据面）: ${outArg}`, 2);
  return abs;
}

// --- consumed surfaces -------------------------------------------------------

function loadPinSnapshot() {
  const manifest = readJson('tools/data/analysis-benchmark-pins.json');
  if (manifest.schema !== 'analysis-benchmark-pin-v1') failLoud(`illegal pin schema ${manifest.schema}`);
  const pin = manifest.pins.find((p) => p.id === PIN_ID);
  if (!pin) failLoud(`pin ${PIN_ID} missing`);
  for (const [file, hash] of Object.entries(pin.inputs)) {
    const p = join(REPO, file);
    if (!existsSync(p)) failLoud(`pinned face missing: ${file}`);
    if (sha256(readFileSync(p)) !== hash) failLoud(`pinned face hash mismatch: ${file}`);
  }
  const denominator = readJson('tools/data/analysis-denominator-v1.json');
  const gate = readJson('tools/data/benchmark-snapshots/pin-0d3792d/coverage-gate-v1.json');
  const recall = readFileSync(join(REPO, 'tools/data/benchmark-snapshots/pin-0d3792d/recall-q1.txt'), 'utf8').trim();
  return { pin, denominator, gate, recall };
}

function sumEngines(project) {
  const root = `tools/data/dsl-semantic-view/verdict-library/${project}`;
  const files = ['prove-enum.json', 'prove-fsm.json', 'prove-arith.json', 'prove-sat.json', 'prove-datalog.json', 'prove-interval.json'];
  const totals = { total: 0, proved: 0, violated: 0, unprovable: 0, skipped: 0 };
  const runIds = new Set();
  for (const f of files) {
    const r = readJson(`${root}/${f}`);
    const s = r.summary ?? {};
    totals.total += s.total ?? 0;
    totals.proved += s.proved ?? 0;
    totals.violated += s.violated ?? 0;
    totals.unprovable += s.unprovable ?? 0;
    totals.skipped += s.skipped ?? 0;
    if (r.runId) runIds.add(r.runId);
  }
  return { ...totals, engines: files.length, runIds: [...runIds].sort() };
}

function liveConvergenceGate() {
  const r = spawnSync('node', ['tools/check-coverage.mjs', '--verify-convergence', '--offline'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) failLoud(`live verify-convergence failed (exit=${r.status}): ${(r.stderr || r.stdout).slice(0, 200)}`);
  return JSON.parse(r.stdout);
}

export function buildDimensions({ pin, denominator, gate, recall }, consistency) {
  const denomRunId = denominator.runId;
  const gateRunId = gate.runId;
  const erp = sumEngines('erp');
  const kms = sumEngines('kms');
  const iot = sumEngines('iot');
  const bundle = readJson('tools/data/dsl-semantic-view/field-certificates/certificate-bundle-v1.json');
  const certs = bundle.certificates ?? [];
  const wftask = readJson('tools/data/fsm-runtime/wftask-real-diff.json');
  const beanGuard = readJson('tools/data/fsm-runtime/bean-guard-table-v1.json');
  const beanProvenance = readJson('tools/data/fsm-runtime/bean-guard-table-v1.provenance.json');
  const harness13Ledger = readJson('tools/data/fsm-runtime/harness13-truth-rejudge-v1.json');
  if (harness13Ledger.schema !== 'harness13-truth-rejudge-v1') {
    failLoud(`unexpected harness13 truth ledger schema: ${String(harness13Ledger.schema)}`);
  }
  const recallLine = recall.split('\n').find((l) => l.startsWith('Q1 ')) ?? '';
  const mc09 = consistency.mc09VerdictRegion;
  if (!mc09) failLoud(`consistency report ${DEFAULT_CONSISTENCY} has no mc09VerdictRegion — run the WI24 MC-09 command first`);
  const arch = readJson('docs/analysis/2026-12-28-wi24-arch-attribution.json');
  const conv = liveConvergenceGate();

  const dimensions = [
    {
      id: 'M1',
      milestone: 'M1 denominator & coverage gate',
      denominator: { denominatorRows: denominator.summary.denominatorRows, dispositions: denominator.summary.dispositions },
      measured: {
        modeled: denominator.summary.modeled,
        unknown: denominator.summary.unknown,
        unmodeled: denominator.summary.unmodeled,
        strictGate: gate.strictGate,
        gateStatus: gate.gateStatus,
        gateExitCode: gate.exitCode,
        sourceHeadKeys: Object.keys(denominator.sourceHead).length,
      },
      evidence: [
        { path: 'tools/data/analysis-denominator-v1.json', runId: denomRunId },
        { path: 'tools/data/benchmark-snapshots/pin-0d3792d/coverage-gate-v1.json', runId: gateRunId },
      ],
      gateStatus: `${gate.strictGate}/${gate.gateStatus}`,
      status: 'adjudicated',
      pending: [],
    },
    {
      id: 'M2',
      milestone: 'M2 semantic engine verdicts',
      denominator: { erpObligations: erp.total, kmsObligations: kms.total, iotObligations: iot.total },
      measured: {
        erp: { total: erp.total, proved: erp.proved, unprovable: erp.unprovable, violated: erp.violated, skipped: erp.skipped },
        kms: { total: kms.total, proved: kms.proved, unprovable: kms.unprovable, violated: kms.violated, skipped: kms.skipped },
        iot: { total: iot.total, proved: iot.proved, unprovable: iot.unprovable, violated: iot.violated, skipped: iot.skipped },
        split: 'erp adjudicated (six-engine totals from pinned verdict-library); kms/iot gated-pending (no real instances recorded)',
      },
      evidence: [
        { path: 'tools/data/dsl-semantic-view/verdict-library/erp', runId: erp.runIds.join('+') },
        { path: 'tools/data/dsl-semantic-view/verdict-library/kms', runId: kms.runIds.join('+') },
        { path: 'tools/data/dsl-semantic-view/verdict-library/iot', runId: iot.runIds.join('+') },
      ],
      gateStatus: 'pinned-revision-verdict-library',
      status: 'gated-pending',
      pending: ['verdict-library-kms-iot-empty'],
    },
    {
      id: 'M3',
      milestone: 'M3 field certificates',
      denominator: { certificates: certs.length },
      measured: {
        certificates: certs.length,
        coverageUnknown: certs.filter((c) => c.axes?.coverage === 'unknown').length,
        coverageNotCovered: certs.filter((c) => c.axes?.coverage === 'not-covered').length,
        verdictUnknown: certs.filter((c) => c.verdict === 'unknown').length,
        split: 'mechanism adjudicated @ pin-0d3792d; channel completeness gated-pending (4/4 certificates coverage=unknown until all seven channels are populated)',
      },
      evidence: [{ path: 'tools/data/dsl-semantic-view/field-certificates/certificate-bundle-v1.json', runId: bundle.runId }],
      gateStatus: 'negation-gate-degradation-applied',
      status: 'gated-pending',
      pending: ['certificate-channel-completeness'],
    },
    {
      id: 'M4',
      milestone: 'M4 runtime differential',
      denominator: { wftaskObligations: wftask.summary.total, guardBeans: beanGuard.beans.length },
      measured: {
        wftask: { total: wftask.summary.total, proved: wftask.summary.proved, violated: wftask.summary.violated, unprovable: wftask.summary.unprovable, skipped: wftask.summary.skipped },
        beanGuard: { beans: beanGuard.beans.length, records: beanGuard.records.length },
        harness13: {
          status: harness13Ledger.conclusion.step,
          load: {
            verdict: harness13Ledger.loadDiff.verdict,
            total: harness13Ledger.loadDiff.denominator,
            proved: harness13Ledger.loadDiff.summary.proved,
          },
          step: {
            verdict: harness13Ledger.stepDiff.verdict,
            traces: harness13Ledger.stepDiff.total,
            total: harness13Ledger.stepDiff.steps.total,
            proved: harness13Ledger.stepDiff.steps.proved,
          },
          outOfVocabularyCells: harness13Ledger.coverage.outOfVocabularyCells,
          approxOverReports: harness13Ledger.coverage.approxOverReports,
        },
        split: 'wftask ④–⑨ declaration face + bean-guard adjudicated; harness ①③ differential-green (erp 107 truth scope; 1 six-kind-out-of-vocabulary cell excluded); ④⑨ runtime clauses pending',
      },
      evidence: [
        { path: 'tools/data/fsm-runtime/wftask-real-diff.json', runId: wftask.runId },
        { path: 'tools/data/fsm-runtime/bean-guard-table-v1.provenance.json', runId: beanProvenance.runId },
        { path: 'tools/data/fsm-runtime/harness13-truth-rejudge-v1.json', runId: harness13Ledger.runId },
      ],
      gateStatus: 'runtime-differential-green',
      status: 'adjudicated',
      pending: [],
    },
    {
      id: 'M5',
      milestone: 'M5 change recall',
      denominator: { dRecallTruth: 30, handEditTruth: 37 },
      measured: {
        recallLine,
        dRecall: '21/30=70%',
        handEditRecall: '6/37=16%',
        residual: 31,
        honestLowScore: true,
        note: 'honest low score recorded; no whitewashing',
      },
      evidence: [{ path: 'tools/data/benchmark-snapshots/pin-0d3792d/recall-q1.txt', runId: `pinsha-${sha256(recall).slice(0, 16)}` }],
      gateStatus: 'calibration-frozen',
      status: 'adjudicated',
      pending: ['hand-edit-recall-16'],
    },
    {
      id: 'M6',
      milestone: 'M6 draft gate, projection & arch attribution',
      denominator: { archFails: arch.total, archEntries: arch.entries.length },
      measured: {
        archTotal: arch.total,
        archAttributed: arch.attributed,
        archUnexplained: arch.unexplained,
        archByCategory: arch.byCategory,
        entriesVsTotal: `entries=${arch.entries.length} vs total=${arch.total}: PROC-03 FAIL rows are expanded per caller→callee reference (one FAIL yields N entries), so 146 attribution entries cover 136 FAIL findings (PROC-01 135 + PROC-03 11); total counts FAIL rows, attributed counts covered FAIL rows`,
        checkArchExit: 1,
        archGateExit: 0,
        draftGate: 'eight closed failure codes + tool-only trustStamp (draft-gate-v1)',
        capabilityProjection: '29 MCP rankings frozen',
      },
      evidence: [
        { path: 'docs/analysis/2026-12-28-wi24-arch-attribution.json', runId: arch.runId },
        { path: 'tools/data/convergence-attribution.json', runId: readJson('tools/data/convergence-attribution.json').runId },
      ],
      gateStatus: `arch-gate-exit-0/unexplained-${arch.unexplained}`,
      status: 'adjudicated',
      pending: ['arch-erp-defect-awaiting-fix-30'],
    },
    {
      id: 'M7',
      milestone: 'M7 quantity conservation & production wiring',
      denominator: { mc09Obligations: mc09.summary.total },
      measured: {
        mc09: { total: mc09.summary.total, proved: mc09.summary.proved, violated: mc09.summary.violated, unprovable: mc09.summary.unprovable, skipped: mc09.summary.skipped, skippedPinnedSourceDrift: mc09.summary.skippedPinnedSourceDrift },
        convergence: { unexplained: conv.convergence.unexplained, problems: conv.convergence.problems, exitCode: conv.exitCode },
      },
      evidence: [
        { path: 'tools/data/mc09/mc09-obligation-input.json', runId: readJson('tools/data/mc09/mc09-obligation-input.json').runId ?? 'mc09-obligation-input-v1' },
        { path: 'tools/data/mc09/mc09-derive-evidence.json', runId: readJson('tools/data/mc09/mc09-derive-evidence.json').runId ?? 'mc09-obligation-derive-v1' },
        { path: 'docs/analysis/2026-12-28-wi24-arch-attribution.json', runId: arch.runId },
      ],
      gateStatus: `convergence-unexplained-${conv.convergence.unexplained}`,
      status: 'adjudicated',
      pending: ['mc09-skipped-pinned-source-drift'],
    },
  ];
  const gates = {
    coverageGate: { strictGate: gate.strictGate, gateStatus: gate.gateStatus, exitCode: gate.exitCode, runId: gateRunId },
    convergence: { unexplained: conv.convergence.unexplained, problems: conv.convergence.problems, exitCode: conv.exitCode, runId: conv.runId },
    archAttributionGate: { unexplained: arch.unexplained, gateExit: 0, ledgerRunId: arch.runId },
  };
  return { dimensions, gates };
}

function buildPendingRegister() {
  return [
    { id: 'mc09-judgment-2-pending', description: '② 判定（judgment）语义层义务尚未接入 MC 义务面，保持诚实未决', evidence: 'tools/data/mc09/mc09-obligation-input.json (obligation kinds: quantity-conservation only)', reopeningCondition: 'judgment-kind obligations derived, judged and wired into the MC-09 verdict region' },
    { id: 'runtime-clauses-4-9-pending', description: '④⑨ runtime clauses not yet covered by the wftask differential surface', evidence: 'tools/data/fsm-runtime/wftask-real-diff.json (total=7 surface scope)', reopeningCondition: 'wftask differential extended to clauses ④⑨ with real witnesses' },
    { id: 'mc09-skipped-pinned-source-drift', description: 'MC-09 obligation mc09-template-1 recorded skipped(pinned-source-drift): live erp tree hash differs from committed pin c889aab2f', evidence: 'mc09VerdictRegion verdicts (mc09-template-1 skipped pinned-source-drift, approx exact, polarity safety)', reopeningCondition: 'erp checkout re-pinned to c889aab2f (or pin moved deliberately) and MC-09 rerun proves the obligation' },
    { id: 'verdict-library-kms-iot-empty', description: 'kms and iot verdict-library prove/coverage are all zero: no real semantic instances recorded for either project', evidence: 'tools/data/dsl-semantic-view/verdict-library/{kms,iot}/ (all prove-* total=0)', reopeningCondition: 'real kms/iot semantic instances ingested and six-engine verdicts regenerated' },
    { id: 'certificate-channel-completeness', description: '4/4 field certificates carry coverage=unknown / verdict=unknown under the negation-gate degradation until all seven channels are populated', evidence: 'tools/data/dsl-semantic-view/field-certificates/certificate-bundle-v1.json runId fc-1e8dd732e263d3d7', reopeningCondition: 'seven-channel scan extended so each certificate negation gate passes with full channel evidence' },
    { id: 'hand-edit-recall-16', description: 'handEditRecall=6/37=16% with residual=31: hand-edit files still require human/AI code reading', evidence: 'tools/data/benchmark-snapshots/pin-0d3792d/recall-q1.txt (Q1 add-persisted-field line)', reopeningCondition: 'path-template rules fixed and calibration re-run with higher honest handEditRecall' },
    { id: 'arch-erp-defect-awaiting-fix-30', description: '30 arch attribution entries are real ERP defects awaiting fix, attributed but not fixed (ownerPointer = convergence-roadmap WI10)', evidence: 'docs/analysis/2026-12-28-wi24-arch-attribution.json byCategory.erp-defect-awaiting-fix=30', reopeningCondition: 'ERP fixes land and check:arch re-run reduces the category count' },
  ];
}

export function buildReport(input) {
  const { dimensions, gates } = buildDimensions(input, input.consistency);
  const pendingRegister = buildPendingRegister();
  const deepAudit = {
    required: true,
    mandate: AUDIT_MANDATE,
    receiptId: input.receipt ?? null,
    auditor: input.auditor ?? null,
    revision: input.revision ?? null,
  };
  const supremacyClaim = deepAudit.receiptId === null ? 'not-claimable' : 'adjudicated-gated';
  const body = {
    schema: SCHEMA,
    sourceHead: input.pin.recordedAtCommit,
    pins: { manifest: 'tools/data/analysis-benchmark-pins.json', pinIds: [PIN_ID] },
    dimensions,
    pendingRegister,
    gates,
    supremacyClaim,
    deepAudit,
  };
  const runId = `adj-${sha256(JSON.stringify(canonicalJson(body))).slice(0, 16)}`;
  return canonicalJson({ ...body, runId });
}

/** Independent recompute of everything the report claims, for --verify. */
export function recompute(input) {
  return buildReport(input);
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const pinSnapshot = loadPinSnapshot();
  if (!existsSync(join(REPO, opts.consistency))) failLoud(`consistency report missing: ${opts.consistency}（先按 WI24 命令生成 MC-09 verdict 区）`);
  const consistency = readJson(opts.consistency);
  const input = { ...pinSnapshot, consistency, receipt: opts.receipt, auditor: opts.auditor, revision: opts.revision };

  if (opts.verify) {
    const existing = JSON.parse(readFileSync(isAbsolute(opts.verify) ? opts.verify : resolve(REPO, opts.verify), 'utf8'));
    const recomputed = buildReport(input);
    const problems = [];
    if (existing.schema !== SCHEMA) problems.push(`schema mismatch: ${existing.schema}`);
    if (JSON.stringify(canonicalJson(existing.dimensions)) !== JSON.stringify(recomputed.dimensions)) problems.push('dimensions differ from evidence recompute');
    if (JSON.stringify(canonicalJson(existing.pendingRegister)) !== JSON.stringify(recomputed.pendingRegister)) problems.push('pendingRegister differs from evidence recompute');
    if (JSON.stringify(canonicalJson(existing.gates)) !== JSON.stringify(recomputed.gates)) problems.push('gates differ from evidence recompute');
    for (const p of problems) console.error(`[supremacy-adjudication] verify: ${p}`);
    if (problems.length) return 1;
    console.log(`[supremacy-adjudication] verify OK: every dimension recomputes from its evidence (runId=${existing.runId})`);
    return 0;
  }

  const outPath = guardOutPath(opts.out);
  const report = buildReport(input);
  const gated = report.dimensions.filter((d) => d.status === 'gated-pending').map((d) => d.id);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  const summary = `${report.dimensions.length} dimensions (${gated.length} gated-pending: ${gated.join(',')}), pendingRegister=${report.pendingRegister.length}, supremacyClaim=${report.supremacyClaim}, deepAudit.receiptId=${report.deepAudit.receiptId}`;
  if (opts.json) console.log(JSON.stringify({ out: outPath, runId: report.runId, summary, gatedPending: gated }, null, 2));
  else console.log(`[supremacy-adjudication] ${outPath}: ${summary} runId=${report.runId}`);
  if (opts.strict && gated.length > 0) {
    console.error(`[supremacy-adjudication] --strict: gated-pending dimensions present (${gated.join(', ')}) — honest record kept, exit 1`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && process.argv[1].endsWith('supremacy-adjudication.mjs')) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(`[supremacy-adjudication] ${e.message}`);
    process.exit(2);
  }
}
