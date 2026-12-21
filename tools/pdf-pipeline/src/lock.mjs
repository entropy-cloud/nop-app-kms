// src/lock.mjs — one writer per data root. The lock file names its owner; a
// foreign host is never stolen, a live owner is refused, and only a dead owner
// on this host can be taken over (rename first, then create with O_EXCL, so
// exactly one contender can win the rename).

import { randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';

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

  for (;;) {
    try {
      await createLock(lockPath, owner);
      return { lockPath, ...owner };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }

    const current = await readOwner(lockPath);
    if (current.absent) continue; // released between EEXIST and the read
    if (current.unreadable) {
      throw new DataRootLockedError({ reason: 'unreadable' });
    }

    const existing = current.owner;
    if (existing.host !== host) {
      throw new DataRootLockedError({ owner: existing, reason: 'foreign-host' });
    }
    if (pidAlive(existing.pid)) {
      throw new DataRootLockedError({ owner: existing, reason: 'held' });
    }

    // Stale: only one process can rename this file, so only one can proceed.
    const stalePath = `${lockPath}.stale.${existing.pid}.${randomBytes(4).toString('hex')}`;
    try {
      await rename(lockPath, stalePath);
    } catch (err) {
      if (err.code === 'ENOENT') continue; // someone else won or released it
      throw err;
    }

    await hooks.afterStaleRename?.({ lockPath, stalePath, owner: existing });

    try {
      await createLock(lockPath, owner);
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
