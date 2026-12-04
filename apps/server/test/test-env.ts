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

/** The Redis database index a URL selects, parsed strictly (decimal only; ioredis reads it with parseInt). */
function redisDbIndex(url: URL): number {
  const path = url.pathname.replace(/^\//, '');
  if (path === '') return 0;
  if (!/^\d{1,2}$/.test(path)) throw new UnsafeTestTargetError(`The Redis database index must be a plain number, got "${path}".`);
  return Number(path);
}

/**
 * Where a Redis URL points, normalised the way ioredis reads it: loopback aliases are one host,
 * and `?db=` / `?port=` only count when the path / authority don't set them (as in ioredis). Used to make sure tests never flush the app's database.
 */
function redisTarget(url: URL): string {
  const host = LOCAL_HOSTS.has(url.hostname) ? 'loopback' : url.hostname;
  // ioredis: values in the URL itself win over query options, which only fill in what's missing.
  const port = url.port || url.searchParams.get('port') || '6379';
  const queryDb = url.searchParams.get('db');
  const db = url.pathname.replace(/^\//, '') !== '' || queryDb === null ? redisDbIndex(url) : redisDbIndex(new URL(`redis://x/${queryDb}`));
  return `${host}:${port}/${db}`;
}

export function testRedisUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.TEST_REDIS_URL;
  const dev = new URL(env.REDIS_URL ?? 'redis://localhost:6379');
  const url = new URL(explicit ?? dev.toString());
  requireLocal(url, 'The test Redis');
  // Only host, port and path: query options (db, port, …) could make ioredis connect elsewhere than checked here.
  url.search = '';
  if (explicit && new URL(explicit).search) throw new UnsafeTestTargetError('TEST_REDIS_URL must not have query options; put the database index in the path.');
  if (!explicit) url.pathname = '/15';
  const db = redisDbIndex(url);
  if (db === 0) throw new UnsafeTestTargetError('The test Redis must use its own database index (not 0, which dev uses). Tests flush it.');
  // Never the database the app itself uses (e.g. REDIS_URL=redis://localhost:6379/15).
  if (redisTarget(url) === redisTarget(dev)) {
    throw new UnsafeTestTargetError(`The test Redis (${redisTarget(url)}) is the same database as REDIS_URL. Set TEST_REDIS_URL to another index. Tests flush it.`);
  }
  url.pathname = `/${db}`;
  return url.toString();
}
