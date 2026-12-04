import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { testDatabaseUrl, testRedisUrl } from './test-env';

const serverDir = fileURLToPath(new URL('..', import.meta.url));

/**
 * Runs once before the whole suite: gives it an empty, migrated test database and an
 * empty Redis database, so leftovers from earlier runs (sessions, presence keys, rate
 * limits, locks) can't leak into this one. Never touches the dev database or Redis index.
 *
 * Only one run at a time may use them: some tests sweep the whole database (sleeping
 * sessions, offline guests), and a second run would also wipe the first one's data.
 * Returns the teardown that releases the run lock.
 */
export default async function setup() {
  const dbUrl = testDatabaseUrl();
  const redisUrl = testRedisUrl();
  const release = acquireRunLock(new URL(dbUrl).pathname.replace(/^\//, ''));

  try {
    await resetDatabase(dbUrl);
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
      cwd: serverDir,
      env: { ...process.env, DATABASE_URL: dbUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
      stdio: ['ignore', 'ignore', 'inherit'],
    });

    const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, lazyConnect: true });
    await redis.connect();
    await redis.flushdb();
    await redis.quit();
  } catch (err) {
    release();
    throw err;
  }
  return release;
}

/** A lock file holding the run's PID; a lock left by a run that died is taken over. */
function acquireRunLock(dbName: string): () => void {
  const file = join(tmpdir(), `zirzircord-server-tests-${dbName}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => rmSync(file, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const pid = Number(readFileSync(file, 'utf8'));
      if (pid && isAlive(pid)) {
        throw new Error(`Another server test run (pid ${pid}) is using ${dbName}. Wait for it to finish; two runs would wipe each other's data.`);
      }
      rmSync(file, { force: true });
    }
  }
  throw new Error(`Could not take the test run lock ${file}`);
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function resetDatabase(dbUrl: string) {
  const url = new URL(dbUrl);
  const name = url.pathname.replace(/^\//, '');

  // Create the test database on first use (from the server's maintenance database).
  const admin = new URL(dbUrl);
  admin.pathname = '/postgres';
  admin.search = '';
  const adminClient = new PrismaClient({ datasourceUrl: admin.toString() });
  try {
    const exists = await adminClient.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (!exists.length) await adminClient.$executeRawUnsafe(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
  } finally {
    await adminClient.$disconnect();
  }

  // Wipe it: dropping the schema removes every table, type and the migration history.
  const client = new PrismaClient({ datasourceUrl: dbUrl });
  try {
    await client.$executeRawUnsafe('DROP SCHEMA IF EXISTS public CASCADE');
    await client.$executeRawUnsafe('CREATE SCHEMA public');
  } finally {
    await client.$disconnect();
  }
}
