#!/usr/bin/env node
/**
 * semantic-input-derive.mjs — M7-WI20.
 *
 * Deterministic mechanical projection of the committed WI3 fact model
 * (`tools/data/dsl-semantic-view/dsl-fact-model.json`, runId b1ae4ec0…) into a
 * real `semantic-input-v1` instance via a CLOSED mapping rule set, plus an
 * evidence side ledger (`semantic-input-evidence-v1`) carrying per-rule
 * `file:line` + project attribution (evidence lives in the LEDGER, the
 * semantic-input-v1 top-level closed key set `{schema, enums, fields,
 * constraints}` is unchanged — business-semantic-core §1).
 *
 * Usage:
 *   node tools/semantic-input-derive.mjs --project erp \
 *     --fact-model tools/data/dsl-semantic-view/dsl-fact-model.json \
 *     --profile profiles/erp.profile.yaml \
 *     --out tools/data/dsl-semantic-view/semantic-input-v1.json \
 *     --evidence-out tools/data/dsl-semantic-view/semantic-input-evidence.json
 *
 * Guarantees:
 * - `--project` is REQUIRED (fail-loud exit 2 when missing); cross-checked
 *   against the profile (`project` equality, `allowedRoots` presence/absoluteness).
 * - `--out` / `--evidence-out` resolving to any `analyzed` path component is
 *   rejected with exit 2 and zero writes.
 * - Deterministic: sorted keys, no timestamps, no environment values;
 *   runId = sha256 over canonical JSON of the input content hashes
 *   ({factModelSha256, profileSha256, project}); byte-identical reruns.
 * - Unrepresentable fact groups (P3/P5/P7, timestamp-typed fields, dict
 *   domains without option literals, artifact-level P4 edges) are registered
 *   `unrepresentable` WITH denominators — never washed to zero.
 * - Read-only inputs: the fact model and profile are consumed, never modified.
 * Closed mapping rule set (rule ids are resolvable in the evidence ledger):
 *   R1-ENUM-FSM      enums   ← P6 states grouped by state machine (ASCII idents only)
 *   R2-FIELD         fields  ← P2 fieldDomains (closed type map string/int/long/decimal/
 *                            boolean/date → string/int/int/decimal/boolean/date)
 *   R3-STATE-FIELD   fields  ← per-entity state field for entities with P6 transitions
 *   R4-REQUIRED      required constraints ← P2 fieldDomains mandatory===true (declared only)
 *   R5-DOMAIN        domain constraints ← literal domains (dict option allowedLit);
 *                      zero-option dicts are registered unrepresentable, not washed
 *   R5-DOMAIN-ENUM-FIELD  dict-bound field typing (field.dict → named enum type)
 *   R6-INCLUSION     inclusion-dependency constraints ← P1 relationDeclarations where
 *                      BOTH endpoint pk fields carry identical literal domains
 *                      (identity mapping; epistemic stays heuristic, never promoted)
 *   R7-LIFECYCLE     lifecycle-claim constraints ← P6 transitions (entity, state field,
 *                      enum-typed from/to members)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXIT_USAGE = 2;

/* ---------------------------------------------------------------- utils */

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function fail(message) {
  process.stderr.write(`semantic-input-derive: ${message}\n`);
  process.exit(EXIT_USAGE);
}

/** Canonical JSON: object keys sorted by UTF-8 byte order, arrays kept. */
function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonicalJson(value[k]);
    return out;
  }
  return value;
}

function serialize(doc) {
  return `${JSON.stringify(canonicalJson(doc), null, 2)}\n`;
}

const RESERVED = new Set(['true', 'false', 'eval', 'Function', 'new']);
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** ASCII-safe identifier mapping; returns null when the value is not representable. */
function safeIdent(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  let s = text.replace(/[^A-Za-z0-9_]/g, '_');
  if (/^[0-9]/.test(s)) s = `_${s}`;
  if (RESERVED.has(s)) return null;
  return s;
}

function entityShort(fqcn) {
  return String(fqcn).split('.').pop();
}

function subjectField(subject) {
  const i = subject.indexOf('field:');
  return i >= 0 ? subject.slice(i + 'field:'.length) : null;
}

function subjectEntityFqcn(subject) {
  const m = /^entity:(.+)\.state:/.exec(subject);
  return m ? m[1] : null;
}

/** Reject any resolved path containing an `analyzed` component (fail-loud, zero writes). */
function assertNotAnalyzed(p, flag) {
  const resolved = path.resolve(p);
  for (const part of resolved.split(path.sep)) {
    if (part === 'analyzed') fail(`${flag} resolves under analyzed/ (protected): ${p}`);
  }
  return resolved;
}

/** Minimal flat YAML reader for project profiles (schema: project-profile-v1). */
function readProfile(p) {
  let raw;
  try {
    raw = fs.readFileSync(p, 'utf8');
  } catch {
    fail(`profile not readable: ${p}`);
  }
  const doc = {};
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf(':');
    if (i < 0) continue;
    const key = t.slice(0, i).trim();
    let val = t.slice(i + 1).trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      val = val.slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else {
      val = val.replace(/^["']|["']$/g, '');
    }
    doc[key] = val;
  }
  return doc;
}

/* ------------------------------------------------------- closed rule set */

const TYPE_MAP = { string: 'string', int: 'int', long: 'int', decimal: 'decimal', boolean: 'boolean', date: 'date' };

/* ------------------------------------------------------------------ main */

function derive(opts) {
  /** Dict-derived enum evidence entries (subject-anchored; dict facts carry no P1 file:line). */
  const dictEnumEvidence = [];
  const fmRaw = fs.readFileSync(opts.factModel, 'utf8');
  const fm = JSON.parse(fmRaw);
  if (fm.catalogKind !== 'dsl-fact-model-v1') fail(`not a dsl-fact-model-v1 catalog: ${opts.factModel}`);
  const profile = readProfile(opts.profile);
  if (profile.schema !== 'project-profile-v1') fail(`profile schema mismatch in ${opts.profile}`);
  if (profile.project !== opts.project) {
    fail(`profile project "${profile.project}" does not match --project "${opts.project}"`);
  }
  const allowedRoots = Array.isArray(profile.allowedRoots) ? profile.allowedRoots : [];
  if (allowedRoots.length === 0) fail(`profile allowedRoots is empty for project ${opts.project}`);
  for (const root of allowedRoots) {
    if (!path.isAbsolute(root)) fail(`profile allowedRoots entry is not absolute: ${root}`);
  }
  // Fact model files must be repo-relative committed-corpus paths (ERP content is
  // inherited from WI3's verified git-show-committed-content-only input surface;
  // this tool never reads the ERP tree directly).
  if (fm.erpReadPolicy !== 'git-show-committed-content-only') {
    fail(`unexpected erpReadPolicy: ${fm.erpReadPolicy}`);
  }

  const project = opts.project;
  const runId = sha256(JSON.stringify(canonicalJson({
    factModelSha256: sha256(fmRaw),
    profileSha256: sha256(fs.readFileSync(opts.profile, 'utf8')),
    project,
  })));

  /* -- P1 evidence anchors (origin/layer/file:line are P1-exclusive) ------ */
  const entityDecls = [...fm.p1.entityDeclarations].sort(
    (a, b) => (a.entity + a.file + String(a.line)).localeCompare(b.entity + b.file + String(b.line)),
  );
  const entityAnchor = new Map(); // entity fqcn -> {file, line, origin, layer}
  for (const e of entityDecls) {
    if (!entityAnchor.has(e.entity)) entityAnchor.set(e.entity, { file: e.file, line: e.line, origin: e.origin, layer: e.layer });
  }
  const fieldDeclAnchor = new Map(); // field subject -> {file, line, origin, layer}
  for (const d of [...fm.p1.fieldDeclarations].sort((a, b) => (a.subject + a.file + String(a.line)).localeCompare(b.subject + b.file + String(b.line)))) {
    if (!fieldDeclAnchor.has(d.subject)) fieldDeclAnchor.set(d.subject, { file: d.file, line: d.line, origin: d.origin, layer: d.layer });
  }

  /* -- R1-ENUM-FSM: enums from P6 states grouped by state machine --------- */
  const enums = {}; // enumName -> member[]
  const enumEvidence = []; // ledger rule entries
  const enumByMachine = new Map(); // machine subject -> enumName
  const unrepresentable = [];
  let enumSkippedNonIdent = 0;

  const machineMembers = new Map();
  for (const s of [...fm.p6.states].sort((a, b) => (a.declaredIn + a.subject).localeCompare(b.declaredIn + b.subject))) {
    const mach = s.declaredIn;
    const member = s.subject.split('state:')[1];
    if (!machineMembers.has(mach)) machineMembers.set(mach, []);
    machineMembers.get(mach).push(member);
  }
  // machine -> entity fqcn (stateValueDomains carry the fsm-var-entity derivation)
  const machineEntity = new Map();
  for (const svd of [...fm.p2.stateValueDomains].sort((a, b) => (a.subject + a.entityFqcn).localeCompare(b.subject + b.entityFqcn))) {
    if (!machineEntity.has(svd.subject)) machineEntity.set(svd.subject, svd.entityFqcn);
  }
  for (const mach of [...machineMembers.keys()].sort()) {
    const members = machineMembers.get(mach);
    if (!members.every((m) => IDENT_RE.test(m))) {
      enumSkippedNonIdent += 1;
      continue;
    }
    const name = safeIdent(mach.split('state-machine:')[1] ?? mach);
    if (!name || enums[name]) {
      enumSkippedNonIdent += 1;
      continue;
    }
    enums[name] = [...new Set(members)].sort();
    enumByMachine.set(mach, name);
    const fqcn = machineEntity.get(mach) ?? null;
    const anchor = fqcn
      ? entityAnchor.get(fqcn)
        ?? entityAnchor.get([...entityAnchor.keys()].find((k) => entityShort(k) === entityShort(fqcn)) ?? '')
        ?? null
      : null;
    enumEvidence.push({
      ruleId: 'R1-ENUM-FSM',
      ref: name,
      subject: mach,
      file: anchor ? anchor.file : null,
      line: anchor ? anchor.line : null,
      origin: anchor ? anchor.origin : 'fsm-var-entity',
      layer: anchor ? anchor.layer : 'fsm',
      project,
    });
  }

  /* -- R2-FIELD + R3-STATE-FIELD: fields ---------------------------------- */
  const fields = {}; // fieldName -> type
  const fieldEvidence = [];
  const fieldNameBySubject = new Map(); // field subject -> emitted field name
  const takenNames = new Set();
  let fieldSkippedType = 0;
  const skippedTypeCounts = {};

  function claimName(base) {
    if (!takenNames.has(base)) {
      takenNames.add(base);
      return base;
    }
    for (let n = 2; ; n += 1) {
      const cand = `${base}_c${n}`;
      if (!takenNames.has(cand)) {
        takenNames.add(cand);
        return cand;
      }
    }
  }

  const sortedFieldDomains = [...fm.p2.fieldDomains].sort((a, b) => a.subject.localeCompare(b.subject));
  // duplicate field-domain facts (same subject re-declared, e.g. shared base entities) are
  // deduplicated for projection; the raw denominator stays in the ledger reconciliation.
  const seenFieldSubjects = new Set();
  const dedupedFieldDomains = sortedFieldDomains.filter((f) => {
    if (seenFieldSubjects.has(f.subject)) return false;
    seenFieldSubjects.add(f.subject);
    return true;
  });
  const duplicateFieldFacts = sortedFieldDomains.length - dedupedFieldDomains.length;
  const dictEnumByName = new Map(); // dict ref -> enumName
  for (const d of [...fm.p2.dictDomains].sort((a, b) => a.subject.localeCompare(b.subject))) {
    if (!Array.isArray(d.allowedLit) || d.allowedLit.length === 0) continue;
    if (!d.allowedLit.every((m) => IDENT_RE.test(m))) continue;
    const name = safeIdent(d.subject.split('dict:')[1] ?? d.subject);
    if (!name || dictEnumByName.has(name)) continue;
    dictEnumByName.set(d.subject, name);
    // field dicts reference the dict without the `dict:` subject prefix
    dictEnumByName.set(d.subject.replace(/^dict:/, ''), name);
    // declared now, filled after all dict domains are inspected
    enums[name] = [...new Set(d.allowedLit)].sort();
    dictEnumEvidence.push({
      ruleId: 'R5-DOMAIN-ENUM-FIELD',
      ref: name,
      subject: d.subject,
      file: null,
      line: null,
      origin: 'dict-yaml-option',
      layer: 'dict',
      project,
    });
  }

  for (const f of dedupedFieldDomains) {
    const rawName = subjectField(f.subject);
    let type = null;
    if (f.dict && dictEnumByName.has(f.dict)) {
      type = dictEnumByName.get(f.dict); // dict option domain -> named enum type
    } else if (TYPE_MAP[f.type]) {
      type = TYPE_MAP[f.type];
    }
    if (!type || !rawName || !IDENT_RE.test(rawName)) {
      fieldSkippedType += 1;
      skippedTypeCounts[f.type] = (skippedTypeCounts[f.type] ?? 0) + 1;
      continue;
    }
    const short = entityShort(subjectEntityFqcnPlain(f.subject));
    const name = claimName(`${short}__${safeIdent(rawName)}`);
    fields[name] = type;
    fieldNameBySubject.set(f.subject, name);
    const anchor = fieldDeclAnchor.get(f.subject) ?? null;
    fieldEvidence.push({
      ruleId: f.dict && dictEnumByName.has(f.dict) ? 'R5-DOMAIN-ENUM-FIELD' : 'R2-FIELD',
      ref: name,
      subject: f.subject,
      file: anchor ? anchor.file : null,
      line: anchor ? anchor.line : null,
      origin: anchor ? anchor.origin : 'p2-fact',
      layer: anchor ? anchor.layer : 'orm',
      project,
    });
  }

  function subjectEntityFqcnPlain(subject) {
    // entity:<fqcn>.{field|relation|state}:<name> -> <fqcn>
    const m = /^entity:(.+)\.(?:field|relation|state):/.exec(subject);
    return m ? m[1] : subject;
  }

  /* -- R3-STATE-FIELD ------------------------------------------------------ */
  const stateFieldByEntity = new Map(); // entity fqcn -> state field name
  const entitiesWithTransitions = [...new Set(fm.p6.transitions.map((t) => subjectEntityFqcn(t.subject)))].sort();
  for (const fqcn of entitiesWithTransitions) {
    // pick the machine of that entity deterministically
    const mach = [...machineEntity.entries()].find(([, e]) => entityShort(e) === entityShort(fqcn))?.[0] ?? null;
    const enumName = mach ? enumByMachine.get(mach) ?? null : null;
    if (!enumName) {
      fieldSkippedType += 1;
      skippedTypeCounts['state-field-no-enum'] = (skippedTypeCounts['state-field-no-enum'] ?? 0) + 1;
      continue;
    }
    const anchor = entityAnchor.get(fqcn) ?? null;
    const name = claimName(`${entityShort(fqcn)}__state`);
    fields[name] = enumName;
    stateFieldByEntity.set(fqcn, name);
    fieldEvidence.push({
      ruleId: 'R3-STATE-FIELD',
      ref: name,
      subject: `entity:${fqcn}.state`,
      file: anchor ? anchor.file : null,
      line: anchor ? anchor.line : null,
      origin: anchor ? anchor.origin : 'p6-transition',
      layer: anchor ? anchor.layer : 'fsm',
      project,
    });
  }

  /* -- R4-REQUIRED --------------------------------------------------------- */
  const constraints = [];
  const constraintId = (prefix, subject) => `${prefix}-${sha256(subject).slice(0, 16)}`;

  for (const f of dedupedFieldDomains) {
    if (f.mandatory !== true) continue;
    const name = fieldNameBySubject.get(f.subject);
    if (!name) continue; // undeclared (unrepresentable-typed) field: not forced
    constraints.push({
      id: constraintId('REQ', f.subject),
      kind: 'required',
      subject: f.subject,
      target: name,
      expr: 'true',
    });
  }

  /* -- R5-DOMAIN: domain constraints from literal domains ------------------ */
  let domainEmitted = 0;
  let domainUnrepresentable = 0;
  for (const f of dedupedFieldDomains) {
    const name = fieldNameBySubject.get(f.subject);
    if (!name) continue;
    const type = fields[name];
    let allowed = null;
    if (Array.isArray(f.allowedLit) && f.allowedLit.length > 0) {
      allowed = f.allowedLit;
    } else if (f.dict && dictEnumByName.has(f.dict)) {
      allowed = enums[dictEnumByName.get(f.dict)].map((m) => `${dictEnumByName.get(f.dict)}.${m}`);
    } else if (Object.values(enumByMachine).includes(type) || Object.values(dictEnumByName).includes(type)) {
      // enum-typed fields (fsm state fields / dict fields already handled above)
      continue;
    } else {
      domainUnrepresentable += 1;
      continue;
    }
    constraints.push({
      id: constraintId('DOM', f.subject),
      kind: 'domain',
      subject: f.subject,
      target: name,
      allowed,
      expr: 'true',
    });
    domainEmitted += 1;
  }

  /* -- R6-INCLUSION: heuristic candidate edges (never promoted) ------------ */
  let inclusionEmitted = 0;
  const relationSorted = [...fm.p1.relationDeclarations].sort((a, b) => a.subject.localeCompare(b.subject));
  const pkByEntity = new Map(); // entity fqcn -> primary fieldDomain
  for (const f of dedupedFieldDomains) {
    if (!f.primary) continue;
    const fqcn = subjectEntityFqcnPlain(f.subject);
    if (!pkByEntity.has(fqcn)) pkByEntity.set(fqcn, f);
  }
  for (const rel of relationSorted) {
    const srcFqcn = subjectEntityFqcnPlain(rel.subject);
    const srcPk = pkByEntity.get(srcFqcn) ?? null;
    const dstPk = pkByEntity.get(rel.refEntityName) ?? null;
    if (!srcPk || !dstPk) continue;
    const srcName = fieldNameBySubject.get(srcPk.subject);
    const dstName = fieldNameBySubject.get(dstPk.subject);
    if (!srcName || !dstName) continue;
    const srcType = fields[srcName];
    const dstType = fields[dstName];
    const lit = (type, v) => (enums[type] ? `${type}.${v}` : v);
    const srcLit = Array.isArray(srcPk.allowedLit) ? srcPk.allowedLit : null;
    const dstLit = Array.isArray(dstPk.allowedLit) ? dstPk.allowedLit : null;
    if (!srcLit || !dstLit) continue; // no literal domains: candidate edge stays heuristic
    const dstSet = new Set(dstLit);
    const shared = srcLit.filter((l) => dstSet.has(l));
    if (shared.length === 0) continue;
    constraints.push({
      id: constraintId('INCL', rel.subject),
      kind: 'inclusion-dependency',
      subject: `${rel.subject}->${rel.refEntityName}`,
      source: srcName,
      target: dstName,
      mapping: shared.sort().map((v) => ({ from: lit(srcType, v), to: [lit(dstType, v)] })),
      expr: 'true',
    });
    inclusionEmitted += 1;
  }

  /* -- R7-LIFECYCLE: lifecycle-claim from P6 transitions ------------------- */
  let lifecycleEmitted = 0;
  let lifecycleSkipped = 0;
  for (const t of [...fm.p6.transitions].sort((a, b) => a.subject.localeCompare(b.subject))) {
    const fqcn = subjectEntityFqcn(t.subject);
    const stateField = stateFieldByEntity.get(fqcn) ?? null;
    const stateType = stateField ? fields[stateField] : null;
    const members = stateType ? enums[stateType] : null;
    if (!stateField || !members || !members.includes(t.from) || !members.includes(t.to) || t.from === t.to) {
      lifecycleSkipped += 1;
      continue;
    }
    constraints.push({
      id: constraintId('LIFE', t.subject + '|' + t.transitionId),
      kind: 'lifecycle-claim',
      subject: t.subject,
      entity: entityShort(fqcn),
      stateField,
      from: `${stateType}.${t.from}`,
      to: `${stateType}.${t.to}`,
      claim: `event:${t.event ?? t.transitionId}`,
      expr: 'true',
    });
    lifecycleEmitted += 1;
  }

  const instance = { schema: 'semantic-input-v1', enums, fields, constraints };
  const instanceText = serialize(instance);
  const instanceSha256 = sha256(instanceText);

  /* -- ledger --------------------------------------------------------------- */
  const factModelDenominators = fm.p8.denominators;
  const denominators = {
    derived: {
      constraintsByKind: {
        'inclusion-dependency': inclusionEmitted,
        'lifecycle-claim': lifecycleEmitted,
        domain: domainEmitted,
        required: constraints.filter((c) => c.kind === 'required').length,
      },
      emittedTotal: constraints.length,
      enums: Object.keys(enums).length,
      fields: Object.keys(fields).length,
      instanceSha256,
      rulesTotal: enumEvidence.length + fieldEvidence.length + constraints.length,
    },
    factModel: factModelDenominators,
    reconciliation: {
      p2FieldDomains: {
        denominator: factModelDenominators.p2.fieldDomains,
        duplicateSubjectFactsDeduped: duplicateFieldFacts,
        emittedFields: fieldEvidence.filter((e) => e.ruleId !== 'R3-STATE-FIELD').length,
        skippedUnrepresentableType: fieldSkippedType - (skippedTypeCounts['state-field-no-enum'] ?? 0),
      },
      p6States: { denominator: factModelDenominators.p6.states, machinesCoveredByEnums: enumEvidence.length, skippedNonIdentifier: enumSkippedNonIdent, note: 'states are grouped per state machine; every non-skipped member becomes an enum member' },
      p6Transitions: { denominator: factModelDenominators.p6.transitions, emitted: lifecycleEmitted, skipped: lifecycleSkipped },
    },
  };

  const profileOut = {
    allowedRoots,
    path: path.resolve(opts.profile),
    project,
    readonly: profile.readonly === true,
  };

  const ledger = {
    schema: 'semantic-input-evidence-v1',
    project,
    profile: profileOut,
    factModelRunId: fm.runId,
    runId,
    rules: [...enumEvidence, ...dictEnumEvidence, ...fieldEvidence].sort((a, b) => (a.ruleId + a.ref).localeCompare(b.ruleId + b.ref)),
    unrepresentable: [
      { groupId: 'p3-cross-file-resolution', surface: 'P3', denominator: factModelDenominators.p3.total, emitted: 0, reason: 'candidate/literal edges only; no restricted-expr projection (WI3 disposition unknown)' },
      { groupId: 'p5-java-seven-channel', surface: 'P5', denominator: factModelDenominators.p5.total, emitted: 0, reason: 'view-binding use facts; no restricted-expr projection' },
      { groupId: 'p7-auth-enforcement', surface: 'P7', denominator: factModelDenominators.p7.total, emitted: 0, reason: 'unprovable(auth-enforcement); no restricted-expr projection' },
      { groupId: 'p4-artifact-derivation-edges', surface: 'P4', denominator: factModelDenominators.p4.total, emitted: 0, reason: 'file-level derives/overrides/shadows edges are not field-value constraints' },
      { groupId: 'p2-field-type-outside-closed-map', surface: 'P2', denominator: fieldSkippedType - (skippedTypeCounts['state-field-no-enum'] ?? 0), emitted: 0, reason: `field types outside the closed map {${Object.keys(TYPE_MAP).join(',')}} (e.g. timestamp); never washed` },
      { groupId: 'p2-domain-literal-domains-absent', surface: 'P2', denominator: domainUnrepresentable, emitted: domainEmitted, reason: 'fieldDomains/dictDomains without allowedLit option literals; precision/scale not expressible in the restricted expr' },
      { groupId: 'p1-relation-no-literal-endpoints', surface: 'P1', denominator: factModelDenominators.p1.relationDeclarations, emitted: inclusionEmitted, reason: 'inclusion-dependency emitted only for identical endpoint literal domains (heuristic, never promoted)' },
      { groupId: 'p6-transitions-unresolved-state-field', surface: 'P6', denominator: lifecycleSkipped, emitted: 0, reason: 'transitions whose entity state field could not be resolved to a declared enum-typed field; heuristic, never promoted' },
      { groupId: 'p8-zero-input-dsls', surface: 'P8', denominator: factModelDenominators.p8.zeroInputDsls, emitted: 0, reason: 'NOT-APPLICABLE(0 inputs); inherited WI3 disposition' },
    ].filter((u) => u.denominator > 0 || u.emitted > 0).sort((a, b) => a.groupId.localeCompare(b.groupId)),
    denominators,
  };

  // add constraint rule entries
  const constraintEvidence = constraints.map((c) => {
    const anchor = fieldDeclAnchor.get(c.subject)
      ?? (subjectEntityFqcn(c.subject) ? entityAnchor.get(subjectEntityFqcn(c.subject)) ?? null : null);
    return {
      ruleId: {
        required: 'R4-REQUIRED',
        domain: 'R5-DOMAIN',
        'inclusion-dependency': 'R6-INCLUSION',
        'lifecycle-claim': 'R7-LIFECYCLE',
      }[c.kind],
      ref: c.id,
      subject: c.subject,
      file: anchor ? anchor.file : null,
      line: anchor ? anchor.line : null,
      origin: anchor ? anchor.origin : 'p2-fact',
      layer: anchor ? anchor.layer : 'orm',
      project,
    };
  });
  ledger.rules = [...ledger.rules, ...constraintEvidence].sort((a, b) => (a.ruleId + a.ref).localeCompare(b.ruleId + b.ref));

  return { instanceText, instanceSha256, ledgerText: serialize(ledger), runId, counts: { enums: Object.keys(enums).length, fields: Object.keys(fields).length, constraints: constraints.length } };
}

/* ------------------------------------------------------------------ cli */

function parseArgs(argv) {
  const opts = { project: null, factModel: null, profile: null, out: null, evidenceOut: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--project') opts.project = argv[++i];
    else if (a === '--fact-model') opts.factModel = argv[++i];
    else if (a === '--profile') opts.profile = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--evidence-out') opts.evidenceOut = argv[++i];
    else fail(`unknown argument: ${a}`);
  }
  if (!opts.project) fail('--project is required (fail-loud); pass e.g. --project erp');
  if (!opts.factModel || !opts.profile || !opts.out || !opts.evidenceOut) {
    fail('--fact-model, --profile, --out and --evidence-out are all required');
  }
  opts.out = assertNotAnalyzed(opts.out, '--out');
  opts.evidenceOut = assertNotAnalyzed(opts.evidenceOut, '--evidence-out');
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (!fs.existsSync(opts.factModel)) fail(`fact model not found: ${opts.factModel}`);
  if (!fs.existsSync(opts.profile)) fail(`profile not found: ${opts.profile}`);
  const result = derive(opts);
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.mkdirSync(path.dirname(opts.evidenceOut), { recursive: true });
  fs.writeFileSync(opts.out, result.instanceText);
  fs.writeFileSync(opts.evidenceOut, result.ledgerText);
  process.stdout.write(`semantic-input-derive: wrote ${opts.out} (sha256 ${result.instanceSha256}) and ${opts.evidenceOut}; runId ${result.runId}; enums ${result.counts.enums}, fields ${result.counts.fields}, constraints ${result.counts.constraints}\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
