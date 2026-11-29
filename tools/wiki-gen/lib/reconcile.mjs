// lib/reconcile.mjs — G4.5 sparse claim reconciliation. Applies human rulings
// from decisions/claim-ruling-<safe-key>.yaml to claims.yaml: `confirm` keeps
// the stored text, `revise` substitutes a reviewed statement with located
// evidence, `retract` removes the claim. Every field not owned by the ruling
// is retained by code. Refusals are read-only: no partial write, no retry.

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { atomicWrite, CLAIMS_FILE } from './finish.mjs';
import { verifyEvidence } from './evidence.mjs';
import {
  contentHashForRepoUri,
  resolveRepoEvidence,
} from './repo-evidence.mjs';
import { parseYaml, stringifyYaml } from './yaml.mjs';
import { isPlainObject } from './schema.mjs';

export const RECONCILE_STATUSES = Object.freeze(['confirm', 'revise', 'retract']);
export const RECONCILE_CODES = Object.freeze({
  unsafeKey: 'RC001',
  invalidRuling: 'RC002',
  unknownClaim: 'RC003',
  unresolvedEvidence: 'RC004',
});

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const RULING_FILE = /^claim-ruling-([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.yaml$/;

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

async function readClaimsDoc(wikiDir) {
  const doc = parseYaml(await readFile(path.join(wikiDir, CLAIMS_FILE), 'utf8'));
  if (Array.isArray(doc)) return doc;
  if (doc && Array.isArray(doc.claims)) return doc.claims;
  throw new Error(`${CLAIMS_FILE}: expected a list of claim records`);
}

async function readDecisionFiles(wikiDir) {
  const decisions = {};
  let names;
  try {
    names = await readdir(path.join(wikiDir, 'decisions'));
  } catch (error) {
    if (error.code === 'ENOENT') return decisions;
    throw error;
  }
  for (const name of names.sort()) {
    const match = RULING_FILE.exec(name);
    if (!match || !SAFE_KEY.test(match[1])) continue;
    decisions[match[1]] = parseYaml(await readFile(path.join(wikiDir, 'decisions', name), 'utf8'));
  }
  return decisions;
}

/**
 * Locate a reviewed evidence entry through the SAME adapters the gate uses.
 * A revise ruling never invents an anchor: an unresolved or summary evidence
 * entry is a refusal and leaves claims.yaml untouched.
 */
async function locateEvidence(entry, statement, { corpusRoot, repoRoot }) {
  if (!isPlainObject(entry) || !nonEmpty(entry.uri)) return null;
  const uri = entry.uri.trim();
  const quote = nonEmpty(entry.quote) ? entry.quote.trim() : statement;
  if (uri.startsWith('analyzed://')) {
    const resolved = verifyEvidence(uri, corpusRoot, quote);
    if (resolved.status !== 'resolved') return null;
    return { uri, quote, textHash: resolved.textHash };
  }
  if (uri.startsWith('repo://')) {
    const resolved = resolveRepoEvidence(uri, repoRoot);
    if (resolved.status !== 'resolved') return null;
    const contentHash = contentHashForRepoUri(uri, repoRoot);
    if (!contentHash) return null;
    return { uri, quote, contentHash };
  }
  return null;
}

/**
 * Apply sparse rulings to `<wikiDir>/claims.yaml` in claim-key order.
 *
 * `decisions` may be a `{claimKey: decisionDoc}` mapping (used by callers that
 * already parsed rulings); when omitted, `decisions/claim-ruling-*.yaml` files
 * are read. Returns a deterministic report with applied/skipped/refused lists
 * and the resulting claims; claims.yaml is written atomically only when a
 * revise or retract actually changed it.
 */
export async function reconcileClaims(wikiDir, decisions, { corpusRoot, repoRoot } = {}) {
  if (!wikiDir) throw new Error('reconcileClaims: wikiDir is required');
  const root = path.resolve(wikiDir);
  const claims = await readClaimsDoc(root);
  const byKey = new Map();
  for (const claim of claims) {
    if (isPlainObject(claim) && SAFE_KEY.test(String(claim.claimKey ?? ''))) {
      byKey.set(claim.claimKey, claim);
    }
  }
  const docs = isPlainObject(decisions)
    ? decisions
    : await readDecisionFiles(root);
  const effectiveCorpus = corpusRoot ? path.resolve(corpusRoot) : path.resolve(root, '..', '..');
  const effectiveRepo = repoRoot ? path.resolve(repoRoot) : undefined;

  const applied = [];
  const skipped = [];
  const refused = [];
  const retracted = new Set();
  const keys = Object.keys(docs).sort();
  for (const key of keys) {
    if (!SAFE_KEY.test(key)) {
      refused.push({ key, code: RECONCILE_CODES.unsafeKey, reason: 'unsafe claim key refused without path escape' });
      continue;
    }
    const decision = docs[key];
    if (!byKey.has(key)) {
      skipped.push({ key, reason: 'no matching claim' });
      continue;
    }
    if (!isPlainObject(decision) || !RECONCILE_STATUSES.includes(decision.status)) {
      refused.push({ key, code: RECONCILE_CODES.invalidRuling, reason: 'status must be confirm|revise|retract' });
      continue;
    }
    const claim = byKey.get(key);
    if (decision.status === 'confirm') {
      // Keep the stored text and every other field; the ruling file settles it.
      applied.push({ key, verb: 'confirm' });
      continue;
    }
    if (decision.status === 'retract') {
      retracted.add(key);
      applied.push({ key, verb: 'retract' });
      continue;
    }
    if (!nonEmpty(decision.statement) || !Array.isArray(decision.evidence) || decision.evidence.length === 0) {
      refused.push({ key, code: RECONCILE_CODES.invalidRuling, reason: 'revise requires a statement and located evidence' });
      continue;
    }
    const located = [];
    for (const entry of decision.evidence) {
      const record = await locateEvidence(entry, decision.statement.trim(), {
        corpusRoot: effectiveCorpus,
        repoRoot: effectiveRepo,
      });
      if (!record) {
        refused.push({
          key,
          code: RECONCILE_CODES.unresolvedEvidence,
          reason: 'reviewed evidence could not be located through the gate adapter',
        });
        break;
      }
      located.push(record);
    }
    if (refused.some((item) => item.key === key && item.code === RECONCILE_CODES.unresolvedEvidence)) continue;
    Object.assign(claim, { statement: decision.statement.trim(), evidence: located });
    applied.push({ key, verb: 'revise', evidence: located });
  }

  if (refused.length) {
    // Refusal is trust-read-only: no claims.yaml write for any part of the batch.
    const nextClaims = claims.filter((claim) => !retracted.has(claim?.claimKey));
    return {
      ok: false,
      exitCode: 2,
      wrote: false,
      changed: 0,
      applied: [],
      skipped,
      refused,
      claims: nextClaims,
    };
  }

  const changed = applied.filter((item) => item.verb !== 'confirm').length;
  const nextClaims = claims.filter((claim) => !retracted.has(claim?.claimKey));
  let wrote = false;
  if (changed) {
    await atomicWrite(path.join(root, CLAIMS_FILE), `${stringifyYaml({ claims: nextClaims })}\n`);
    wrote = true;
  }
  return {
    ok: true,
    exitCode: 0,
    wrote,
    changed,
    applied,
    skipped,
    refused,
    claims: nextClaims,
  };
}

/** Stable single-surface text report for the CLI. */
export function formatReconcileReport(result) {
  const lines = [];
  for (const item of result.applied) lines.push(`applied ${item.verb} ${item.key}`);
  for (const item of result.skipped) lines.push(`skipped ${item.key}: ${item.reason}`);
  for (const item of result.refused) lines.push(`[${item.code}] ${item.key}: ${item.reason}`);
  lines.push(`reconcile: ${result.changed} claim(s) changed; wrote=${result.wrote}`);
  return lines.join('\n');
}
