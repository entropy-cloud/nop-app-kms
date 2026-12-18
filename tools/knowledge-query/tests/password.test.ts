// tests/password.test.ts — BCrypt encoding for NopAuthUser.password
// (design: docs/design/project-registry-and-access-design.md §Accounts, Login And Sessions).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPasswordPolicy,
  DUMMY_PASSWORD_HASH,
  hashPassword,
  MIN_PASSWORD_LENGTH,
  verifyPassword,
} from '../src/password.ts';

void test('bcrypt round-trip produces the $2a$ variant nop-auth accepts', () => {
  const hash = hashPassword('correct horse battery');
  assert.match(hash, /^\$2a\$10\$[./A-Za-z0-9]{53}$/);
  assert.equal(verifyPassword('correct horse battery', hash), true);
  assert.equal(verifyPassword('wrong password', hash), false);
  assert.notEqual(hashPassword('same input'), hashPassword('same input'), 'random salt per hash');
});

void test('password policy is minimum 8 with the Nop error code', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  assert.equal(checkPasswordPolicy('12345678'), '12345678');
  assert.throws(
    () => checkPasswordPolicy('1234567'),
    (e: any) =>
      e.code === 'nop.err.auth.password-length-too-short' &&
      e.detail?.minLength === 8 &&
      e.detail?.length === 7,
  );
  assert.throws(() => hashPassword(''), /at least 8 characters/);
});

void test('dummy hash is a real bcrypt hash used for unknown users', () => {
  assert.match(DUMMY_PASSWORD_HASH, /^\$2a\$10\$/);
  assert.equal(verifyPassword('hunter2', DUMMY_PASSWORD_HASH), false);
  assert.equal(verifyPassword('', DUMMY_PASSWORD_HASH), false);
  assert.equal(verifyPassword('hunter2', null), false);
});
