/**
 * Where the server tests keep their data, derived from the dev `.env`:
 *
 * - Postgres: a separate database on the same local server, named `<dev db>_test`
 *   (override with TEST_DATABASE_URL). It is wiped and migrated before every run.
 * - Redis: a separate database index on the same local server, 15 by default
 *   (override with TEST_REDIS_URL). It is flushed before every run.
 *
 * Both must be on this machine and the database name must end in `_test`: the reset
 * is destructive, so it refuses to run against anything that could be shared or real.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class UnsafeTestTargetError extends Error {}

function requireLocal(url: URL, what: string) {
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new UnsafeTestTargetError(`${what} must point at this machine (localhost), got host "${url.hostname}". Tests wipe it.`);
  }
}

export function testDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.TEST_DATABASE_URL;
  const source = explicit ?? env.DATABASE_URL;
  if (!source) throw new Error('DATABASE_URL (or TEST_DATABASE_URL) is not set; run the tests through `npm test`, which loads ../../.env');
  const url = new URL(source);
  requireLocal(url, 'The test database');
  if (!explicit) url.pathname = `${url.pathname.replace(/^\//, '') || 'zirzircord'}_test`;
  const name = url.pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) throw new UnsafeTestTargetError(`The test database name must end in "_test", got "${name}". Tests wipe it.`);
  return url.toString();
}

export function testRedisUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.TEST_REDIS_URL;
  const url = new URL(explicit ?? env.REDIS_URL ?? 'redis://localhost:6379');
  requireLocal(url, 'The test Redis');
  if (!explicit) url.pathname = '/15';
  const db = Number(url.pathname.replace(/^\//, '') || '0');
  if (!Number.isInteger(db) || db === 0) throw new UnsafeTestTargetError('The test Redis must use its own database index (not 0, which dev uses). Tests flush it.');
  return url.toString();
}
