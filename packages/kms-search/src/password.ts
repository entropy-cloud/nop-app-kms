// src/password.ts — BCrypt password encoding and the minimum password policy
// (design: docs/design/library-registry-and-access-design.md §Accounts, Login And Sessions).
//
// Hashes are the `$2a$` variant that nop-auth's BCryptPasswordEncoder accepts, so a Java
// server swapping in nop-auth verifies the stored hashes with no custom bean. bcryptjs
// emits `$2b$` by default; the prefix is the only difference for our purposes and is
// normalized on write (and tolerated on read by bcryptjs).

import bcrypt from 'bcryptjs';
import { RegistryError } from './registry-db.ts';

export const MIN_PASSWORD_LENGTH = 8;
export const PASSWORD_LENGTH_ERROR = 'nop.err.auth.password-length-too-short';
const BCRYPT_ROUNDS = 10;

function toNopVariant(hash: string): string {
  return hash.replace(/^\$2[aby]\$/, '$2a$');
}

/** Minimum policy only; Nop's richer complexity rules are a non-goal until required. */
export function checkPasswordPolicy(password: unknown): string {
  const value = typeof password === 'string' ? password : '';
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw new RegistryError(
      PASSWORD_LENGTH_ERROR,
      `password must be at least ${MIN_PASSWORD_LENGTH} characters`,
      { minLength: MIN_PASSWORD_LENGTH, length: value.length },
    );
  }
  return value;
}

export function hashPassword(plaintext: string): string {
  return toNopVariant(bcrypt.hashSync(checkPasswordPolicy(plaintext), BCRYPT_ROUNDS));
}

export function verifyPassword(plaintext: unknown, hash: unknown): boolean {
  if (typeof plaintext !== 'string' || !plaintext || typeof hash !== 'string' || !hash)
    return false;
  try {
    return bcrypt.compareSync(plaintext, hash);
  } catch {
    return false;
  }
}

/** Fixed hash verified for unknown users so they cost the same as a known one. */
export const DUMMY_PASSWORD_HASH = toNopVariant(
  bcrypt.hashSync('nop-kms-dummy-password-never-matches', BCRYPT_ROUNDS),
);
