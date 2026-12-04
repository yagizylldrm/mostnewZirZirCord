import argon2 from 'argon2';
import { HttpError } from './errors';

/**
 * Argon2 with bounded concurrency. Each hash/verify uses ~64 MB of memory (m=65536) and a
 * few CPU threads; the production API runs on 1 CPU / 1 GB, so a burst of logins must not
 * run them all at once. At most MAX_ACTIVE run in parallel, up to MAX_WAITING wait in line,
 * and anything beyond that gets a quick 503 instead of piling up.
 */
const MAX_ACTIVE = 2;
const MAX_WAITING = 32;
let active = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active < MAX_ACTIVE) active++;
  else {
    if (waiting.length >= MAX_WAITING) throw new HttpError(503, 'busy', 'The server is busy, please try again in a moment');
    // The slot is handed over directly on release (active stays the same), so nobody can sneak in between.
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

export const hashPassword = (password: string) => withSlot(() => argon2.hash(password));
export const verifyPassword = (hash: string, password: string) => withSlot(() => argon2.verify(hash, password));

/** For tests: how many argon2 operations are running / queued. */
export const argonLoad = () => ({ active, waiting: waiting.length });
