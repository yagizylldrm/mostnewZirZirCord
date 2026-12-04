import argon2 from 'argon2';
import { HttpError } from './errors';

/**
 * Argon2 with bounded concurrency. Each hash/verify uses ~64 MB of memory (m=65536) and a
 * few CPU threads; the production API runs on 1 CPU / 1 GB, so a burst of logins must not
 * run them all at once. At most MAX_ACTIVE run in parallel and up to MAX_WAITING wait in
 * line, each for at most MAX_WAIT_MS; anything beyond that gets a quick 503 instead of
 * piling up (and a client that already gave up doesn't keep a place in line for long).
 */
const MAX_ACTIVE = 2;
const MAX_WAITING = 32;
const MAX_WAIT_MS = 10_000;

interface Waiter {
  start: () => void;
}
let active = 0;
const waiting: Waiter[] = [];

const busy = () => new HttpError(503, 'busy', 'The server is busy, please try again in a moment');

/** Runs `fn` in an argon2 slot (exported for tests; `maxWaitMs` only overridden there). */
export async function withArgonSlot<T>(fn: () => Promise<T>, maxWaitMs = MAX_WAIT_MS): Promise<T> {
  if (active < MAX_ACTIVE) active++;
  else {
    if (waiting.length >= MAX_WAITING) throw busy();
    // On release the slot is handed to the next waiter directly (active stays the same), so
    // nobody can sneak in between. A waiter that times out leaves the line and gets a 503.
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        start: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        const i = waiting.indexOf(waiter);
        if (i >= 0) waiting.splice(i, 1);
        reject(busy());
      }, maxWaitMs);
      waiting.push(waiter);
    });
  }
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next.start();
    else active--;
  }
}

export const hashPassword = (password: string) => withArgonSlot(() => argon2.hash(password));
export const verifyPassword = (hash: string, password: string) => withArgonSlot(() => argon2.verify(hash, password));

/** For tests: how many argon2 operations are running / queued. */
export const argonLoad = () => ({ active, waiting: waiting.length });
