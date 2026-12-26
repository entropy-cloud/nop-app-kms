// src/lock.mjs — one writer per data root. The lock file names its owner; a
// foreign host is never stolen, a live owner is refused, and only a dead owner
// on this host can be taken over. A takeover renames the file first and then
// inspects what it actually renamed: a stale decision from an earlier read may
// race another contender's fresh lock, which is restored instead of stolen.
// Creating the lock is not proof of ownership either: the acquirer re-reads the
// file and only succeeds when it carries exactly its own owner.

import { randomBytes } from 'node:crypto';
import { link, open, readFile, rename, unlink } from 'node:fs/promises';

export class DataRootLockedError extends Error {
  constructor({ owner = null, reason } = {}) {
    const where = owner ? ` (pid ${owner.pid} on ${owner.host})` : '';
    super(`Data root is locked${where}: ${reason}`);
    this.name = 'DataRootLockedError';
    this.code = 'data-root-locked';
    this.details = { owner, reason };
  }
}

function isIsoTimestamp(value) {
  if (typeof value !== 'string') return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

function validOwner(owner) {
  return (
    owner !== null &&
    typeof owner === 'object' &&
    Number.isInteger(owner.pid) &&
    owner.pid > 0 &&
    typeof owner.host === 'string' &&
    owner.host !== '' &&
    isIsoTimestamp(owner.startedAt) &&
    typeof owner.version === 'string'
  );
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to another user.
    return err?.code === 'EPERM';
  }
}

async function readOwner(lockPath) {
  let text;
  try {
    text = await readFile(lockPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { absent: true };
    throw err;
  }
  try {
    const owner = JSON.parse(text);
    if (!validOwner(owner)) return { unreadable: true };
    return { owner };
  } catch {
    return { unreadable: true };
  }
}

async function createLock(lockPath, owner) {
  const handle = await open(lockPath, 'wx');
  try {
    await handle.writeFile(JSON.stringify(owner));
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => {});
    await unlink(lockPath).catch(() => {});
    throw err;
  }
  await handle.close();
}

function sameOwner(a, b) {
  return (
    a !== null &&
    b !== null &&
    a.pid === b.pid &&
    a.host === b.host &&
    a.startedAt === b.startedAt &&
    a.version === b.version
  );
}

// Put a lock we renamed away back under its name, without ever overwriting a
// newer lock. Returns false when another owner already installed one.
async function restoreLock(stalePath, lockPath) {
  try {
    await link(stalePath, lockPath);
  } catch (err) {
    if (err.code === 'EEXIST') {
      // A newer lock already owns the name; the renamed copy is ours to clean.
      await unlink(stalePath).catch(() => {});
      return false;
    }
    throw err;
  }
  await unlink(stalePath).catch(() => {});
  return true;
}

export async function acquireDataRootLock({
  lockPath,
  pid,
  host,
  now = Date.now,
  version,
  hooks = {},
}) {
  if (typeof lockPath !== 'string' || lockPath === '') throw new TypeError('lockPath is required');
  if (!Number.isInteger(pid) || pid <= 0) throw new TypeError('pid must be a positive integer');
  if (typeof host !== 'string' || host === '') throw new TypeError('host is required');
  if (typeof version !== 'string' || version === '') throw new TypeError('version is required');
  const clock = typeof now === 'function' ? now : () => now;
  const owner = { pid, host, startedAt: new Date(clock()).toISOString(), version };
  // Two takeovers can disturb each other's ownership confirmation: both see a
  // rival's intermediate state and both refuse, leaving zero winners. A bounded
  // retry lets one contender settle instead of treating a transient state as a
  // permanent live lock.
  const MAX_OWNERSHIP_RETRIES = 64;
  let retries = 0;
  let createdByThisCall = false;

  for (;;) {
    try {
      await createLock(lockPath, owner);
      createdByThisCall = true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;

      const current = await readOwner(lockPath);
      if (current.absent) continue; // released between EEXIST and the read
      if (current.unreadable) {
        throw new DataRootLockedError({ reason: 'unreadable' });
      }

      const existing = current.owner;
      // Only after this call itself created the lock is a re-read of our own
      // owner proof of ownership; an identical pre-existing owner is a rival
      // to refuse (tests inject exactly that shape for a live owner).
      if (createdByThisCall && sameOwner(existing, owner)) return { lockPath, ...owner };
      if (existing.host !== host) {
        throw new DataRootLockedError({ owner: existing, reason: 'foreign-host' });
      }
      if (pidAlive(existing.pid)) {
        throw new DataRootLockedError({ owner: existing, reason: 'held' });
      }

      // Stale decision from the read above: rename first, then inspect what was
      // actually renamed. Another contender may have installed a fresh lock in
      // between, and that lock must be restored, not unlinked.
      const stalePath = `${lockPath}.stale.${existing.pid}.${randomBytes(4).toString('hex')}`;
      await hooks.beforeStaleRename?.({ lockPath, owner: existing });
      try {
        await rename(lockPath, stalePath);
      } catch (err) {
        if (err.code === 'ENOENT') continue; // someone else won or released it
        throw err;
      }

      await hooks.afterStaleRename?.({ lockPath, stalePath, owner: existing });

      const taken = await readOwner(stalePath);
      if (taken.unreadable) {
        await restoreLock(stalePath, lockPath);
        throw new DataRootLockedError({ reason: 'unreadable' });
      }
      if (taken.owner !== undefined) {
        if (taken.owner.host !== host) {
          await restoreLock(stalePath, lockPath);
          throw new DataRootLockedError({ owner: taken.owner, reason: 'foreign-host' });
        }
        if (pidAlive(taken.owner.pid)) {
          await restoreLock(stalePath, lockPath);
          throw new DataRootLockedError({ owner: taken.owner, reason: 'held' });
        }
      }

      try {
        await createLock(lockPath, owner);
        createdByThisCall = true;
      } catch (err) {
        // A competing process created the lock while we held the stale file.
        await unlink(stalePath).catch(() => {});
        if (err.code === 'EEXIST') {
          const winner = await readOwner(lockPath);
          throw new DataRootLockedError({
            owner: winner.owner ?? null,
            reason: 'held',
          });
        }
        throw err;
      }
      await unlink(stalePath).catch(() => {});
    }

    // createLock returning is not proof of ownership: another contender may
    // have renamed this lock away and installed its own. Only proceed when the
    // file still carries exactly this caller's owner.
    const confirmed = await readOwner(lockPath);
    if (!sameOwner(confirmed.owner ?? null, owner)) {
      if (retries < MAX_OWNERSHIP_RETRIES) {
        retries += 1;
        await new Promise((resolve) => setImmediate(resolve));
        continue;
      }
      throw new DataRootLockedError({ owner: confirmed.owner ?? null, reason: 'held' });
    }
    return { lockPath, ...owner };
  }
}

export async function releaseDataRootLock({ lockPath, pid, startedAt }) {
  const current = await readOwner(lockPath);
  if (current.absent || current.unreadable) return false;
  if (current.owner.pid !== pid || current.owner.startedAt !== startedAt) return false;
  try {
    await unlink(lockPath);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}
