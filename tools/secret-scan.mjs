#!/usr/bin/env node
/**
 * secret-scan.mjs - deterministic secret classification and redaction for runtime artifacts.
 *
 * Zero-dependency Node ESM. The rule set is versioned (`RULES_VERSION`) and every
 * rule carries an id, a severity and a default decision:
 *
 *   allow       record the match, keep the value (advisory or allowlisted false positive)
 *   redact      replace the value with `[REDACTED:<ruleId>]`, keep the key
 *   drop        remove the field
 *   quarantine  replace the value with `[QUARANTINED:<ruleId>]`; indexing stays blocked
 *               until a human rules on it
 *
 * The scanner never returns the original value: a match carries only its rule id,
 * JSON path, decision and the sha256 of the value. `classifyAndRedact` is the only
 * way to obtain a redacted copy of a payload, and runtime artifacts are persisted
 * through `writeSecureJson` so that no artifact path bypasses the rules.
 *
 * Written files keep the shape of the input; only matched values change. A match on
 * a container (for example `credentials: {...}`) redacts the whole subtree, which is
 * deliberate: a container that matches a sensitive key name is not partially kept.
 *
 * CLI (inspection only, prints paths/decisions, never values):
 *   node tools/secret-scan.mjs <file.json> [more.json ...]
 *
 * Exit codes: 0 no quarantine, 1 quarantine found, 2 usage/input error.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const TOOL = { name: 'secret-scan', version: '1.0.0' };

/** Rule-set version recorded in every manifest; bump when a rule changes meaning. */
export const RULES_VERSION = 'secret-rules-v1';

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

const normalizeKey = (key) => String(key).replace(/[^A-Za-z0-9]/g, '').toLowerCase();

/** Shannon entropy in bits per character. */
export function shannonEntropy(value) {
  const text = String(value);
  if (text.length === 0) return 0;
  const counts = new Map();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * High-entropy heuristic: long, whitespace-free, base64/hex-ish ASCII strings that
 * mix letters and digits. This is advisory only (`allow` by default) because a long
 * random-looking identifier is not proof of a secret; a sensitive key name or a
 * known secret shape is what raises the decision.
 */
export function looksHighEntropy(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text.length < 32 || text.length > 512) return false;
  if (/\s/.test(text)) return false;
  if (!/^[A-Za-z0-9+/=_.~-]+$/.test(text)) return false;
  if (!/[A-Za-z]/.test(text) || !/[0-9]/.test(text)) return false;
  return shannonEntropy(text) >= 4.0;
}

/**
 * Sensitive key names. Matching is done on the normalized key (camelCase, kebab and
 * snake forms collapse to lowercase alphanumerics), so `client_secret`,
 * `clientSecret` and `CLIENT-SECRET` share one rule.
 */
export const KEY_RULES = Object.freeze([
  {
    id: 'SEC-KEY-PASSWORD',
    severity: 'high',
    decision: 'redact',
    description: 'password/passphrase key name',
    test: (key) => /(password|passwd|passphrase)/.test(normalizeKey(key))
  },
  {
    id: 'SEC-KEY-SECRET',
    severity: 'high',
    decision: 'redact',
    description: 'secret/credential/private-key key name',
    test: (key) => /(secret|credential|privatekey)/.test(normalizeKey(key))
  },
  {
    id: 'SEC-KEY-TOKEN',
    severity: 'high',
    decision: 'redact',
    description: 'token/jwt/authorization/api-key key name',
    test: (key) => /(token|jwt|authorization|apikey|accesskey|sessionkey)$/.test(normalizeKey(key))
  }
]);

/**
 * Secret value shapes. These are the high-confidence rules: their default decision
 * is `quarantine`, not `redact`, because a shape match means the artifact cannot be
 * trusted for indexing until a human rules (the value is still redacted on write).
 */
export const VALUE_RULES = Object.freeze([
  {
    id: 'SEC-VALUE-PEM-PRIVATE-KEY',
    severity: 'critical',
    decision: 'quarantine',
    description: 'PEM private key block',
    test: (value) => /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(value)
  },
  {
    id: 'SEC-VALUE-JWT',
    severity: 'high',
    decision: 'quarantine',
    description: 'JWT compact serialization',
    test: (value) => /^eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*$/.test(value.trim())
  },
  {
    id: 'SEC-VALUE-BEARER',
    severity: 'high',
    decision: 'quarantine',
    description: 'bearer token',
    test: (value) => /(^|[\s"'])Bearer\s+[A-Za-z0-9._~+/=-]{16,}/i.test(value)
  },
  {
    id: 'SEC-VALUE-CONNECTION-STRING',
    severity: 'high',
    decision: 'quarantine',
    description: 'connection string with embedded credentials',
    test: (value) =>
      /\b(?:jdbc:[a-z0-9]+:\/\/|mongodb(?:\+srv)?:\/\/|rediss?:\/\/|postgres(?:ql)?:\/\/|mysql:\/\/|mariadb:\/\/|amqp:\/\/|https?:\/\/)[^\s:/@]+:[^\s/@]+@/i.test(
        value
      )
  },
  {
    id: 'SEC-VALUE-HIGH-ENTROPY',
    severity: 'medium',
    decision: 'allow',
    description: 'high-entropy opaque string (advisory)',
    test: (value) => looksHighEntropy(value)
  }
]);

/**
 * Known false positives. An allowlisted rule match keeps decision `allow` and is
 * recorded with the allowlist id, so the decision stays auditable.
 */
export const ALLOWLIST = Object.freeze([
  {
    id: 'ALW-HEX-DIGEST',
    description: 'content hash (md5/sha1/sha256 hex)',
    rules: ['SEC-VALUE-HIGH-ENTROPY'],
    test: (value) => /^[0-9a-f]{32,128}$/i.test(value)
  },
  {
    id: 'ALW-UUID',
    description: 'UUID identifier',
    rules: ['SEC-VALUE-HIGH-ENTROPY'],
    test: (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  },
  {
    id: 'ALW-SEMVER',
    description: 'semantic version with build metadata',
    rules: ['SEC-VALUE-HIGH-ENTROPY'],
    test: (value) => /^v?\d+\.\d+\.\d+[-+][A-Za-z0-9.+_-]+$/.test(value)
  },
  {
    id: 'ALW-KEY-PAGINATION-TOKEN',
    description: 'pagination cursors named *Token, not credentials',
    rules: ['SEC-KEY-TOKEN'],
    keys: ['nexttoken', 'continuationtoken', 'pagetoken']
  }
]);

function allowlisted(ruleId, { key = null, value = null } = {}) {
  for (const entry of ALLOWLIST) {
    if (!entry.rules.includes(ruleId)) continue;
    if (entry.keys && (key == null || !entry.keys.includes(normalizeKey(key)))) continue;
    if (entry.test && (value == null || !entry.test(value))) continue;
    return entry.id;
  }
  return null;
}

const jsonPathKey = (key) =>
  /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;

const markerFor = (decision, ruleId) =>
  decision === 'quarantine' ? `[QUARANTINED:${ruleId}]` : `[REDACTED:${ruleId}]`;

const hashValue = (value) => sha256(typeof value === 'string' ? value : JSON.stringify(value));

/**
 * Classify every value in a parsed JSON document and return a redacted copy plus
 * the match records `{ruleId, path, decision, valueSha256[, allowlist]}`.
 *
 * Decision precedence for one property: a non-advisory value-shape rule wins over a
 * key-name rule (a JWT under `token` is quarantined, not merely redacted); otherwise
 * a sensitive key name decides; otherwise advisory matches stay `allow`.
 */
export function classifyAndRedact(value, { keyRules = KEY_RULES, valueRules = VALUE_RULES } = {}) {
  const matches = [];

  const record = (rule, matchPath, rawValue, allowlistId) => {
    matches.push({
      ruleId: rule.id,
      path: matchPath,
      decision: allowlistId ? 'allow' : rule.decision,
      valueSha256: hashValue(rawValue),
      ...(allowlistId ? { allowlist: allowlistId } : {})
    });
  };

  const decideProperty = (key, child) => {
    const found = [];
    if (typeof child === 'string') {
      for (const rule of valueRules) {
        if (!rule.test(child)) continue;
        found.push({ rule, allowlist: allowlisted(rule.id, { value: child }) });
      }
    }
    const strongValue = found.find((m) => !m.allowlist && m.rule.decision !== 'allow');
    if (strongValue) return { action: strongValue.rule.decision, primary: strongValue.rule, matches: found };

    const keyFound = [];
    for (const rule of keyRules) {
      if (!rule.test(key)) continue;
      keyFound.push({ rule, allowlist: allowlisted(rule.id, { key }) });
    }
    const strongKey = keyFound.find((m) => !m.allowlist);
    if (strongKey)
      return { action: strongKey.rule.decision, primary: strongKey.rule, matches: [...found, ...keyFound] };
    return { action: 'allow', primary: found[0]?.rule ?? keyFound[0]?.rule ?? null, matches: [...found, ...keyFound] };
  };

  const visit = (node, atPath) => {
    if (Array.isArray(node)) return node.map((item, index) => visit(item, `${atPath}[${index}]`));
    if (node && typeof node === 'object') {
      const out = {};
      for (const [key, child] of Object.entries(node)) {
        const childPath = `${atPath}${jsonPathKey(key)}`;
        const decided = decideProperty(key, child);
        for (const match of decided.matches) record(match.rule, childPath, child, match.allowlist);
        if (decided.action === 'drop') continue;
        if (decided.action === 'redact' || decided.action === 'quarantine') {
          out[key] = markerFor(decided.action, decided.primary.id);
          continue;
        }
        // String leaves were fully classified by decideProperty; visiting them again
        // would record every advisory match twice.
        out[key] = typeof child === 'string' ? child : visit(child, childPath);
      }
      return out;
    }
    if (typeof node === 'string') {
      const found = [];
      let action = 'allow';
      let primary = null;
      for (const rule of valueRules) {
        if (!rule.test(node)) continue;
        const allow = allowlisted(rule.id, { value: node });
        found.push({ rule, allowlist: allow });
        if (!allow && rule.decision !== 'allow' && !primary) {
          action = rule.decision;
          primary = rule;
        }
      }
      for (const match of found) record(match.rule, atPath, node, match.allowlist);
      return primary ? markerFor(action, primary.id) : node;
    }
    return node;
  };

  return { value: visit(value, '$'), matches };
}

/** Match records only; convenience wrapper over `classifyAndRedact`. */
export function scanJson(value, options) {
  return classifyAndRedact(value, options).matches;
}

/**
 * Redact one untrusted scalar that is about to be interpolated into a text
 * report: if any shape rule matches, the whole scalar becomes a marker.
 */
export function redactInline(text) {
  const { value, matches } = classifyAndRedact({ value: String(text ?? '') });
  return { text: String(value.value), matches };
}

/**
 * Fail-closed guard for rendered text artifacts: classify the final text and
 * refuse to write it when any shape rule fires with a blocking decision. The
 * returned allow matches are still recorded by the caller.
 */
export function assertNoSecretShapes(text, name = 'text') {
  const { matches } = classifyAndRedact({ text: String(text) });
  const blocking = matches.filter((match) => match.decision !== 'allow');
  if (blocking.length > 0)
    throw new Error(
      `refusing to write ${name}: secret shape detected (${[...new Set(blocking.map((m) => m.ruleId))].join(', ')})`
    );
  return matches;
}

/** Per-decision counters for a flat match list. */
export function countDecisions(matches) {
  const out = { allow: 0, redact: 0, drop: 0, quarantine: 0 };
  for (const match of matches) out[match.decision] = (out[match.decision] ?? 0) + 1;
  return out;
}

/**
 * Accumulates scan results across every artifact of one capture and produces the
 * manifest `security` block: rule version, scanned file count, match count, decision
 * counts and the quarantine list (file + path + rule + value hash, never the value).
 */
export function createSecurityRecorder({ rulesVersion = RULES_VERSION } = {}) {
  const files = [];
  const decisions = { allow: 0, redact: 0, drop: 0, quarantine: 0 };
  const quarantined = [];
  let matchCount = 0;

  return {
    rulesVersion,
    record(file, matches) {
      const name = String(file);
      const safeMatches = matches.map((match) => ({ ...match }));
      files.push({ file: name, matches: safeMatches });
      for (const match of safeMatches) {
        matchCount += 1;
        decisions[match.decision] = (decisions[match.decision] ?? 0) + 1;
        if (match.decision === 'quarantine')
          quarantined.push({
            file: name,
            path: match.path,
            ruleId: match.ruleId,
            valueSha256: match.valueSha256
          });
      }
    },
    summary() {
      return {
        rulesVersion,
        scannedFiles: files.length,
        matches: matchCount,
        decisions: { ...decisions },
        quarantined,
        // per-file decision counts; clean files are summarized as a count so the
        // manifest does not grow one entry per captured artifact
        files: files
          .filter((entry) => entry.matches.length > 0)
          .map((entry) => ({
            file: entry.file,
            matches: entry.matches.length,
            decisions: countDecisions(entry.matches)
          })),
        cleanFiles: files.filter((entry) => entry.matches.length === 0).length
      };
    },
    files
  };
}

/**
 * Classify, redact and persist one JSON artifact. Returns the written text and its
 * hash so the caller's manifest describes exactly the bytes on disk.
 */
export function writeSecureJson(
  file,
  value,
  recorder = null,
  { name = file, indent = 2, onQuarantine = 'write' } = {}
) {
  const { value: redacted, matches } = classifyAndRedact(value);
  const quarantined = matches.filter((match) => match.decision === 'quarantine');
  // Refuse before touching the filesystem: a "refusing to write" message must not
  // come after the write.
  if (quarantined.length > 0 && onQuarantine === 'throw')
    throw new Error(`refusing to write ${name}: ${quarantined.length} quarantined secret match(es)`);
  const text = JSON.stringify(redacted, null, indent) + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (recorder) recorder.record(name, matches);
  return {
    file,
    name,
    text,
    value: redacted,
    matches,
    bytes: Buffer.byteLength(text),
    sha256: sha256(text),
    quarantined: quarantined.length
  };
}

export function main(argv = process.argv.slice(2)) {
  const files = argv.filter((arg) => arg !== '--');
  if (files.length === 0) {
    console.error('usage: node tools/secret-scan.mjs <file.json> [more.json ...]');
    return 2;
  }
  const recorder = createSecurityRecorder();
  for (const file of files) {
    if (!fs.existsSync(file)) {
      console.error(`not found: ${file}`);
      return 2;
    }
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { matches } = classifyAndRedact(value);
    recorder.record(file, matches);
  }
  const summary = recorder.summary();
  for (const entry of recorder.files) {
    for (const match of entry.matches) {
      console.log(`${entry.file} ${match.path} ${match.ruleId} ${match.decision} sha256=${match.valueSha256.slice(0, 12)}`);
    }
  }
  console.log(
    `secret-scan: ${summary.scannedFiles} files, ${summary.matches} matches ` +
      `(allow=${summary.decisions.allow} redact=${summary.decisions.redact} ` +
      `drop=${summary.decisions.drop} quarantine=${summary.decisions.quarantine})`
  );
  return summary.quarantined.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
