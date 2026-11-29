// lib/claims.mjs — verify claims.yaml records through the local evidence adapters
// and apply sparse human rulings. Read-only: nothing in the wiki directory is
// mutated, and no model or network call is made.

import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseYaml } from './yaml.mjs';
import { resolveEvidenceUri, verifyEvidence } from './evidence.mjs';
import {
  contentHashForRepoUri,
  degrade,
  REPO_DEGRADE_CODE,
  resolveRepoEvidence,
} from './repo-evidence.mjs';

export const CLAIMS_FILE = 'claims.yaml';
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const VALID_RULINGS = new Set(['accepted', 'rejected', 'confirm', 'revise', 'retract']);
const BLOCKING_RELOCATIONS = new Set(['changed', 'missing']);

export const CLAIM_FINDING_CODES = Object.freeze({
  summary: 'EV001',
  unsafeKey: 'EV002',
  invalidRuling: 'EV003',
  unruled: 'EV004',
  unsupported: 'EV005',
});

function isSafeClaimKey(key) {
  return typeof key === 'string' && SAFE_KEY.test(key);
}

function isSummaryEvidence(entry) {
  if (typeof entry === 'string') return /^summary:/i.test(entry);
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  if (entry.summary === true) return true;
  return ['kind', 'type', 'label'].some((field) => {
    const value = entry[field];
    return typeof value === 'string' && value.trim().toLowerCase() === 'summary';
  });
}

function evidenceUri(entry) {
  return typeof entry === 'string' ? entry : entry?.uri;
}

function evidenceQuote(entry, statement) {
  if (entry && typeof entry === 'object') {
    if (typeof entry.quote === 'string' && entry.quote) return entry.quote;
    if (typeof entry.text === 'string' && entry.text) return entry.text;
  }
  return statement;
}

function degradeRepoAnchor(uri, reason) {
  try {
    const downgraded = degrade(uri, reason);
    return { link: downgraded.link, finding: downgraded.finding };
  } catch {
    return {
      finding: {
        code: REPO_DEGRADE_CODE,
        severity: 'warning',
        key: uri,
        message: `${reason}; unparseable repo anchor could not be degraded`,
      },
    };
  }
}

function unresolvedEvidence(uri, reason, extra = {}) {
  return {
    uri,
    status: 'unresolved',
    relocation: 'unverified',
    mode: 'none',
    ratio: 0,
    verified: false,
    reason,
    ...extra,
  };
}

function resolveOneEvidenceBase(entry, context) {
  const uri = evidenceUri(entry);
  const quote = evidenceQuote(entry, context.statement);
  const base = { uri: typeof uri === 'string' ? uri : '', quote };

  if (isSummaryEvidence(entry)) {
    return {
      ...base,
      status: 'unresolved',
      relocation: 'unverified',
      mode: 'none',
      ratio: 0,
      verified: false,
      valid: false,
      reason: 'summary is not valid evidence',
    };
  }
  if (typeof uri !== 'string' || !uri) {
    return { ...unresolvedEvidence(uri ?? '', 'missing evidence URI'), valid: false };
  }
  if (uri.startsWith('analyzed://')) {
    const options = entry && typeof entry === 'object' && entry.textHash !== undefined
      ? { textHash: entry.textHash }
      : {};
    return { ...base, ...verifyEvidence(uri, context.corpusRoot, quote, options), valid: true };
  }
  if (uri.startsWith('repo://')) {
    const options = entry && typeof entry === 'object' && entry.contentHash !== undefined
      ? { contentHash: entry.contentHash }
      : {};
    const resolved = resolveRepoEvidence(uri, context.repoRoot, options);
    const record = {
      ...base,
      status: resolved.status,
      relocation: resolved.relocation,
      mode: 'none',
      ratio: 0,
      verified: false,
      reason: resolved.reason,
      valid: true,
    };
    if (resolved.status === 'resolved') {
      Object.assign(record, {
        page: resolved.path,
        start: resolved.start,
        end: resolved.end,
        text: resolved.text,
      });
    } else {
      // Unresolvable remote links are never silently dropped: keep a
      // repository-relative link and record a finding for the human gate.
      const downgraded = degradeRepoAnchor(uri, resolved.reason);
      record.degraded = downgraded.link;
      record.degradeFinding = downgraded.finding;
    }
    return record;
  }
  return { ...unresolvedEvidence(uri, 'unsupported evidence scheme'), valid: false };
}

/**
 * Attach the stored evidence version and the difference against the currently
 * resolved source. Reviewers see the exact hash pair that made a claim stale.
 */
function resolveOneEvidence(entry, context) {
  const base = resolveOneEvidenceBase(entry, context);
  const version = { uri: typeof entry === 'object' ? entry?.uri : entry };
  if (entry && typeof entry === 'object') {
    if (typeof entry.textHash === 'string' && entry.textHash) version.textHash = entry.textHash;
    if (typeof entry.contentHash === 'string' && entry.contentHash) version.contentHash = entry.contentHash;
  }
  let versionDifference = null;
  const stored = version.textHash ?? version.contentHash;
  if (stored && typeof version.uri === 'string' && version.uri) {
    let current = null;
    if (version.uri.startsWith('analyzed://')) {
      const resolved = resolveEvidenceUri(version.uri, context.corpusRoot);
      current = resolved.status === 'resolved' ? resolved.textHash : null;
    } else if (version.uri.startsWith('repo://')) {
      current = contentHashForRepoUri(version.uri, context.repoRoot);
    }
    if (current && current.toLowerCase() !== stored.toLowerCase()) {
      versionDifference = {
        field: version.textHash ? 'textHash' : 'contentHash',
        stored,
        current,
      };
    }
  }
  return { ...base, evidenceVersion: version, versionDifference };
}

function claimPage(claim, evidenceRecords) {
  if (typeof claim.page === 'string' && claim.page) return claim.page;
  for (const record of evidenceRecords) {
    if (typeof record.page === 'number') return `pdf-page-${record.page}`;
    if (typeof record.page === 'string') return record.page;
  }
  return '(claim)';
}

function readClaimsDoc(wikiDir) {
  return readFile(path.join(wikiDir, CLAIMS_FILE), 'utf8').then((text) => {
    const doc = parseYaml(text);
    if (Array.isArray(doc)) return doc;
    if (doc && Array.isArray(doc.claims)) return doc.claims;
    throw new Error(`${CLAIMS_FILE}: expected a list of claim records`);
  });
}

async function readRuling(wikiDir, claimKey) {
  const file = path.join(wikiDir, 'decisions', `claim-ruling-${claimKey}.yaml`);
  try {
    await access(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const doc = parseYaml(await readFile(file, 'utf8'));
  const status = doc && typeof doc === 'object' ? doc.status : undefined;
  if (!VALID_RULINGS.has(status)) return null;
  const ruling = { status };
  for (const field of ['reviewer', 'statement', 'evidence']) {
    if (doc[field] !== undefined) ruling[field] = doc[field];
  }
  return ruling;
}

/**
 * Verify every claim in `<wikiDir>/claims.yaml`. Returns per-claim outcomes,
 * accumulated findings and a deterministic rework queue ordered by page then
 * stable claim key. A stale/unresolved claim without a valid ruling sets exit 2.
 */
export async function verifyClaims({ wikiDir, corpusRoot, repoRoot } = {}) {
  if (!wikiDir) throw new Error('verifyClaims: wikiDir is required');
  const claims = await readClaimsDoc(wikiDir);
  const results = [];
  const findings = [];
  const addFinding = (code, severity, key, message, page) => {
    findings.push({ code, severity, key, message, page });
  };

  for (const claim of claims) {
    const entry = claim && typeof claim === 'object' && !Array.isArray(claim) ? claim : {};
    const claimKey = String(entry.claimKey ?? '');
    const statement = typeof entry.statement === 'string' ? entry.statement : '';
    const records = (Array.isArray(entry.evidence) ? entry.evidence : [])
      .map((item) => resolveOneEvidence(item, { corpusRoot, repoRoot, statement }));
    const page = claimPage(entry, records);

    for (const record of records) {
      if (record.degradeFinding) {
        findings.push({ ...record.degradeFinding, page });
      }
      if (!record.valid) {
        const code = /summary/i.test(record.reason ?? '')
          ? CLAIM_FINDING_CODES.summary
          : CLAIM_FINDING_CODES.unsupported;
        addFinding(code, 'warning', claimKey, record.reason, page);
      }
    }

    const staleByStatus = /^(stale|conflict)$/i.test(String(entry.status ?? ''));
    const staleByEvidence = records.some((record) => BLOCKING_RELOCATIONS.has(record.relocation) || !record.valid);
    const needsRuling = staleByStatus || staleByEvidence;
    const safeKey = isSafeClaimKey(claimKey);

    let ruling = null;
    if (needsRuling) {
      if (!safeKey) {
        addFinding(CLAIM_FINDING_CODES.unsafeKey, 'warning', claimKey, 'unsafe claim key refused without path escape', page);
      } else {
        ruling = await readRuling(wikiDir, claimKey);
        if (!ruling) {
          addFinding(CLAIM_FINDING_CODES.invalidRuling, 'warning', claimKey, 'ruling file missing or has invalid status', page);
        }
      }
    }

    let outcome;
    if (!needsRuling) outcome = 'verified';
    else if (ruling?.status === 'accepted') outcome = 'ruled-accepted';
    else if (ruling?.status === 'rejected') outcome = 'ruled-rejected';
    else if (ruling?.status === 'confirm') outcome = 'ruled-confirmed';
    else if (ruling?.status === 'revise') outcome = 'ruled-revised';
    else if (ruling?.status === 'retract') outcome = 'ruled-retracted';
    else {
      outcome = 'stale-unruled';
      addFinding(CLAIM_FINDING_CODES.unruled, 'error', claimKey, 'stale/unresolved claim has no valid ruling', page);
    }

    results.push({
      claimKey,
      page,
      statement,
      status: typeof entry.status === 'string' ? entry.status : '',
      label: typeof entry.label === 'string' ? entry.label : '',
      compileKey: typeof entry.compileKey === 'string' ? entry.compileKey : '',
      evidence: records.map(({ degradeFinding, ...rest }) => rest),
      evidenceVersions: records.map((record) => record.evidenceVersion),
      versionDifferences: records.map((record) => record.versionDifference).filter(Boolean),
      versionDifference: records.find((record) => record.versionDifference)?.versionDifference ?? null,
      needsRuling,
      ruling,
      outcome,
    });
  }

  const reworkQueue = results
    .filter((result) => result.needsRuling)
    .map(({ page, claimKey, outcome, status, versionDifferences }) => ({
      page, claimKey, outcome, status, versionDifferences,
    }))
    .sort((a, b) => (a.page < b.page ? -1 : a.page > b.page ? 1 : a.claimKey < b.claimKey ? -1 : a.claimKey > b.claimKey ? 1 : 0));
  findings.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const exitCode = results.some((result) => result.outcome === 'stale-unruled') ? 2 : 0;
  return { results, findings, reworkQueue, exitCode };
}

export function formatClaimReport(result) {
  const lines = [];
  for (const claim of result.results) {
    const relocations = claim.evidence.map((item) => item.relocation).join(',');
    lines.push(`[${claim.outcome}] ${claim.claimKey} ${claim.page} ${claim.status} relocations=${relocations}`);
  }
  for (const finding of result.findings) {
    lines.push(`[${finding.severity}] ${finding.code} ${finding.key}: ${finding.message}`);
  }
  lines.push(`rework-queue: ${JSON.stringify(result.reworkQueue)}`);
  return lines.join('\n');
}
