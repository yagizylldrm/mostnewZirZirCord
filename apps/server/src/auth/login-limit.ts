import { redis } from '../lib/redis';

/**
 * Failed-login limits, as reservations:
 * - an attempt reserves a slot in both counters *before* the password check (atomic, so
 *   parallel requests can't get more guesses than the limit);
 * - a request that is blocked, or that never reaches the password check (server busy,
 *   error), gives its reservation back, so only real wrong passwords stay counted;
 * - a successful login clears its IP counter and gives back its per-email slot.
 * Windows are fixed: the expiry is set when a counter is created and never pushed back,
 * so an attacker who keeps sending requests can't extend a lock indefinitely.
 */
export const LOGIN_MAX_FAILURES_PER_IP = 10;
export const LOGIN_MAX_FAILURES_PER_EMAIL = 50;
export const LOGIN_WINDOW_SECONDS = 15 * 60;

export const loginKeys = (email: string, ip: string) => ({ ip: `loginfail:${email}:${ip}`, email: `loginfail:${email}` });

// KEYS: ip, email. ARGV: window seconds, max per IP, max per email (-1 = no email ceiling for this device).
const RESERVE_LUA = `
local ip = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local em = redis.call('INCR', KEYS[2])
if redis.call('TTL', KEYS[2]) < 0 then redis.call('EXPIRE', KEYS[2], ARGV[1]) end
local maxEmail = tonumber(ARGV[3])
if ip > tonumber(ARGV[2]) or (maxEmail >= 0 and em > maxEmail) then
  redis.call('DECR', KEYS[1])
  redis.call('DECR', KEYS[2])
  return 0
end
return 1`;

// Gives one slot back per key without touching the expiry (never below zero).
const REFUND_LUA = `
for _, k in ipairs(KEYS) do
  local v = tonumber(redis.call('GET', k) or '0')
  if v > 0 then redis.call('DECR', k) end
end
return 1`;

/** Reserves one attempt; false = over a limit (nothing is kept counted). Redis errors propagate (fail closed). */
export async function reserveLoginAttempt(keys: { ip: string; email: string }, skipEmailCeiling: boolean): Promise<boolean> {
  const ok = await redis.eval(RESERVE_LUA, 2, keys.ip, keys.email, LOGIN_WINDOW_SECONDS, LOGIN_MAX_FAILURES_PER_IP, skipEmailCeiling ? -1 : LOGIN_MAX_FAILURES_PER_EMAIL);
  return ok === 1;
}

/** The attempt never reached the password check (busy, error): give both slots back. */
export async function refundLoginAttempt(keys: { ip: string; email: string }) {
  await redis.eval(REFUND_LUA, 2, keys.ip, keys.email);
}

/** Successful login: clear this IP's counter, give back the per-email slot (others' failures stay counted). */
export async function loginSucceeded(keys: { ip: string; email: string }) {
  await redis.del(keys.ip);
  await redis.eval(REFUND_LUA, 1, keys.email);
}
