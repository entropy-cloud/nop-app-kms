import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RULES_VERSION,
  shannonEntropy,
  looksHighEntropy,
  classifyAndRedact,
  scanJson,
  countDecisions,
  createSecurityRecorder,
  writeSecureJson,
  redactInline,
  assertNoSecretShapes
} from '../secret-scan.mjs';

const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
const PEM = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAx7\n-----END RSA PRIVATE KEY-----';
const CONNECTION = 'jdbc:mysql://root:pa55w0rd@db.internal:3306/erp?useSSL=false';
const HIGH_ENTROPY = 'Zx9Qw2Er8Ty4Ui6Op1As3Df5Gh7Jk0Lm';
const SHA256 = '0123456789abcdef'.repeat(4);

function fixture() {
  return {
    user: { name: 'alice', password: 'hunter2' },
    headers: { authorization: `Bearer ${'A'.repeat(24)}` },
    payload: { token: JWT },
    tls: { privateKey: PEM },
    db: { url: CONNECTION },
    digests: { sha256: SHA256 },
    opaque: { blob: HIGH_ENTROPY },
    list: [{ password: 'nested' }]
  };
}

test('entropy helpers are deterministic and conservative', () => {
  assert.equal(shannonEntropy('aaaa'), 0);
  assert.equal(Math.round(shannonEntropy('abcd') * 100) / 100, 2);
  assert.equal(looksHighEntropy(HIGH_ENTROPY), true);
  assert.equal(looksHighEntropy('short'), false);
  assert.equal(looksHighEntropy('has spaces in the middle of a long value 123'), false);
  assert.equal(looksHighEntropy('中文内容不应该被当成高熵密钥即使它很长很长很长很长'), false);
});

test('classifies password, JWT, bearer, PEM, connection string, entropy, nested arrays', () => {
  const { value, matches } = classifyAndRedact(fixture());
  const byPath = (p) => matches.filter((m) => m.path === p);

  assert.equal(byPath('$.user.password')[0].ruleId, 'SEC-KEY-PASSWORD');
  assert.equal(byPath('$.user.password')[0].decision, 'redact');
  assert.equal(byPath('$.headers.authorization')[0].ruleId, 'SEC-VALUE-BEARER');
  assert.equal(byPath('$.headers.authorization')[0].decision, 'quarantine');
  assert.ok(byPath('$.payload.token').some((m) => m.ruleId === 'SEC-VALUE-JWT' && m.decision === 'quarantine'));
  assert.ok(byPath('$.tls.privateKey').some((m) => m.ruleId === 'SEC-VALUE-PEM-PRIVATE-KEY'));
  assert.equal(byPath('$.db.url')[0].ruleId, 'SEC-VALUE-CONNECTION-STRING');
  assert.equal(byPath('$.db.url')[0].decision, 'quarantine');
  assert.equal(byPath('$.list[0].password')[0].ruleId, 'SEC-KEY-PASSWORD');
  assert.equal(byPath('$.digests.sha256')[0].decision, 'allow');
  assert.equal(byPath('$.digests.sha256')[0].allowlist, 'ALW-HEX-DIGEST');
  assert.equal(byPath('$.opaque.blob')[0].ruleId, 'SEC-VALUE-HIGH-ENTROPY');
  assert.equal(byPath('$.opaque.blob')[0].decision, 'allow');

  // every match carries a hash, never a value
  for (const match of matches) {
    assert.match(match.valueSha256, /^[0-9a-f]{64}$/);
    assert.equal('value' in match, false);
  }

  const decisions = countDecisions(matches);
  assert.equal(decisions.quarantine, 4); // authorization, token(JWT), privateKey(PEM), db url
  assert.equal(decisions.redact, 2); // user.password, list[0].password

  // no secret text survives in the redacted copy
  const text = JSON.stringify(value);
  for (const secret of ['hunter2', 'nested', 'pa55w0rd', JWT, 'BEGIN RSA PRIVATE KEY', 'Bearer A']) {
    assert.equal(text.includes(secret), false, `leaked: ${secret}`);
  }
  // markers keep the location readable
  assert.match(text, /\[REDACTED:SEC-KEY-PASSWORD\]/);
  assert.match(text, /\[QUARANTINED:SEC-VALUE-JWT\]/);
  // benign content survives
  assert.equal(value.user.name, 'alice');
  assert.equal(value.digests.sha256, SHA256);
});

test('scanJson returns the same matches without exposing values', () => {
  const matches = scanJson({ password: 'x' });
  assert.equal(matches.length, 1);
  assert.deepEqual(Object.keys(matches[0]).sort(), ['decision', 'path', 'ruleId', 'valueSha256']);
});

test('a root-level secret string is quarantined', () => {
  const { value, matches } = classifyAndRedact(JWT);
  assert.match(value, /^\[QUARANTINED:SEC-VALUE-JWT\]$/);
  assert.equal(matches[0].path, '$');
});

test('drop decision removes the field', () => {
  const { value, matches } = classifyAndRedact(
    { session: 'abc', keep: 'yes' },
    { keyRules: [{ id: 'T-DROP', decision: 'drop', test: (key) => key === 'session' }], valueRules: [] }
  );
  assert.deepEqual(value, { keep: 'yes' });
  assert.equal(matches[0].decision, 'drop');
});

test('allowlisted pagination-token keys are not redacted', () => {
  const { value, matches } = classifyAndRedact({ nextToken: 'cursor-1', accessToken: 'abc' });
  assert.equal(value.nextToken, 'cursor-1');
  assert.match(String(value.accessToken), /^\[REDACTED:SEC-KEY-TOKEN\]$/);
  assert.equal(matches.filter((m) => m.allowlist === 'ALW-KEY-PAGINATION-TOKEN').length, 1);
});

test('security recorder summarizes files, decisions and quarantine without values', () => {
  const recorder = createSecurityRecorder();
  const { matches } = classifyAndRedact({ password: 'hunter2', key: JWT });
  recorder.record('pages/a.page.json', matches);
  const summary = recorder.summary();

  assert.equal(summary.rulesVersion, RULES_VERSION);
  assert.equal(summary.scannedFiles, 1);
  assert.equal(summary.matches, 3); // password redact, JWT quarantine, JWT high-entropy advisory
  assert.deepEqual(summary.decisions, { allow: 1, redact: 1, drop: 0, quarantine: 1 });
  assert.equal(summary.quarantined.length, 1);
  assert.equal(summary.quarantined[0].file, 'pages/a.page.json');
  assert.equal(summary.quarantined[0].ruleId, 'SEC-VALUE-JWT');
  const text = JSON.stringify(summary);
  assert.equal(text.includes('hunter2'), false);
  assert.equal(text.includes(JWT), false);
});

test('redactInline replaces a whole untrusted scalar when a shape matches', () => {
  assert.equal(redactInline('http://user:pass@host/x').text, '[QUARANTINED:SEC-VALUE-CONNECTION-STRING]');
  assert.equal(redactInline(`${JWT}`).text, '[QUARANTINED:SEC-VALUE-JWT]');
  assert.equal(redactInline('plain menu title').text, 'plain menu title');
  assert.equal(redactInline('plain menu title').matches.length, 0);
});

test('assertNoSecretShapes refuses text with a blocking shape and passes clean text', () => {
  assert.throws(() => assertNoSecretShapes(JWT, 'report.md'), /refusing to write report\.md/);
  assert.throws(() => assertNoSecretShapes('db jdbc:mysql://root:pw@host/x', 'report.md'), /SEC-VALUE-CONNECTION-STRING/);
  assert.doesNotThrow(() => assertNoSecretShapes('# report\ncounts only', 'report.md'));
});

test('writeSecureJson with onQuarantine=throw refuses before writing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-scan-strict-'));
  const file = path.join(dir, 'q.json');
  assert.throws(
    () => writeSecureJson(file, { token: JWT }, null, { name: 'q.json', onQuarantine: 'throw' }),
    /refusing to write q\.json/
  );
  assert.equal(fs.existsSync(file), false, 'nothing may be written when the write is refused');
});

test('writeSecureJson persists only redacted bytes and records the scan', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-scan-'));
  const file = path.join(dir, 'nested', 'artifact.json');
  const recorder = createSecurityRecorder();
  const result = writeSecureJson(file, { ok: true, password: 'hunter2' }, recorder, { name: 'artifact.json' });

  const written = fs.readFileSync(file, 'utf8');
  assert.equal(written, result.text);
  assert.equal(written.includes('hunter2'), false);
  assert.equal(result.bytes, Buffer.byteLength(written));
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(recorder.summary().decisions, { allow: 0, redact: 1, drop: 0, quarantine: 0 });
  assert.equal(result.quarantined, 0);

  const q = writeSecureJson(path.join(dir, 'q.json'), { token: JWT }, recorder, { name: 'q.json' });
  assert.equal(q.quarantined, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'q.json'), 'utf8').includes(JWT), false);
  assert.equal(recorder.summary().quarantined.length, 1);
});
