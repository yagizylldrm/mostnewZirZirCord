import { describe, expect, it } from 'vitest';
import { testDatabaseUrl, testRedisUrl, UnsafeTestTargetError } from './test-env';

describe('test database and Redis targets', () => {
  it('derives a *_test database and Redis index 15 from the dev settings', () => {
    const env = { DATABASE_URL: 'postgresql://zirzir:zirzir@localhost:5432/zirzircord', REDIS_URL: 'redis://localhost:6379' };
    expect(new URL(testDatabaseUrl(env)).pathname).toBe('/zirzircord_test');
    expect(new URL(testRedisUrl(env)).pathname).toBe('/15');
  });

  it('refuses anything that is not on this machine', () => {
    expect(() => testDatabaseUrl({ DATABASE_URL: 'postgresql://u:p@db.example.supabase.co:5432/postgres' })).toThrow(UnsafeTestTargetError);
    expect(() => testRedisUrl({ REDIS_URL: 'redis://10.0.0.5:6379' })).toThrow(UnsafeTestTargetError);
  });

  it('refuses explicit targets that look like real data', () => {
    expect(() => testDatabaseUrl({ TEST_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/zirzircord' })).toThrow(UnsafeTestTargetError);
    expect(() => testRedisUrl({ TEST_REDIS_URL: 'redis://127.0.0.1:6379/0' })).toThrow(UnsafeTestTargetError);
    expect(() => testRedisUrl({ TEST_REDIS_URL: 'redis://127.0.0.1:6379' })).toThrow(UnsafeTestTargetError);
  });

  it('parses the Redis index strictly and never reuses the dev Redis database', () => {
    expect(() => testRedisUrl({ TEST_REDIS_URL: 'redis://localhost:6379/0xF' })).toThrow(UnsafeTestTargetError); // ioredis would select 0
    expect(() => testRedisUrl({ TEST_REDIS_URL: 'redis://localhost:6379/1e1' })).toThrow(UnsafeTestTargetError);
    expect(() => testRedisUrl({ REDIS_URL: 'redis://localhost:6379/15' })).toThrow(UnsafeTestTargetError);
    expect(() => testRedisUrl({ REDIS_URL: 'redis://localhost:6379/3', TEST_REDIS_URL: 'redis://localhost:6379/3' })).toThrow(UnsafeTestTargetError);
    expect(new URL(testRedisUrl({ REDIS_URL: 'redis://localhost:6379/3', TEST_REDIS_URL: 'redis://localhost:6379/07' })).pathname).toBe('/7');
  });

  it('compares Redis targets the way ioredis connects', () => {
    expect(() => testRedisUrl({ REDIS_URL: 'redis://localhost:6379?db=15' })).toThrow(UnsafeTestTargetError); // dev really uses 15
    expect(() => testRedisUrl({ REDIS_URL: 'redis://localhost:6379/15', TEST_REDIS_URL: 'redis://127.0.0.1:6379/15' })).toThrow(UnsafeTestTargetError);
    expect(() => testRedisUrl({ TEST_REDIS_URL: 'redis://localhost:6379/9?db=0' })).toThrow(UnsafeTestTargetError);
    expect(new URL(testRedisUrl({ REDIS_URL: 'redis://127.0.0.1:6379/0' })).pathname).toBe('/15');
  });

  it('uses ioredis precedence: the path and port in the URL win over query options', () => {
    expect(() => testRedisUrl({ REDIS_URL: 'redis://localhost:6379/15?db=0' })).toThrow(UnsafeTestTargetError); // dev is on 15
    expect(() => testRedisUrl({ REDIS_URL: 'redis://localhost?port=6379&db=4', TEST_REDIS_URL: 'redis://localhost:6379/4' })).toThrow(UnsafeTestTargetError);
  });

  it('asks ioredis itself where the dev Redis points (repeated query parameters)', () => {
    expect(() => testRedisUrl({ REDIS_URL: 'redis://localhost:6379?db=0&db=15' })).toThrow(UnsafeTestTargetError);
  });
});
