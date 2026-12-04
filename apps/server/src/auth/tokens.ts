import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { env } from '../env';
import { prisma } from '../lib/db';
import { HttpError, unauthorized } from '../lib/errors';
import type { Prisma } from '@prisma/client';
import { redis } from '../lib/redis';

const secret = new TextEncoder().encode(env.JWT_SECRET);
const ACCESS_TTL = '15m';
const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

export interface AuthContext {
  /** 'user' for people; bot accounts (Faz 1) authenticate with bot tokens. */
  kind: 'user' | 'bot';
  userId: string;
  deviceHash: string;
  /** Access token issue time (ms since epoch). */
  issuedAt: number;
  /** Bots only: owner and the scopes the owner requested (sessions grant a subset). */
  /** Bots: the owner, requested scopes, and the id of the API token used (its generation). */
  bot?: { ownerId: string; scopes: string[]; tokenId: string };
}

/** Device ids are never stored raw; only an HMAC (used for ban-evasion checks). */
export function hashDevice(deviceId: string): string {
  return createHmac('sha256', env.JWT_SECRET).update(`device:${deviceId}`).digest('hex');
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function signAccessToken(ctx: Pick<AuthContext, 'userId' | 'deviceHash'>): Promise<string> {
  // `iatms`: millisecond issue time, so a token minted just before a revocation is refused
  // even within the same second (the standard `iat` only has whole seconds).
  return new SignJWT({ did: ctx.deviceHash, iatms: Date.now() })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(ctx.userId)
    .setIssuedAt()
    .setExpirationTime(ACCESS_TTL)
    .sign(secret);
}

export async function verifyAccessToken(token: string): Promise<AuthContext> {
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
    if (!payload.sub || typeof payload.did !== 'string' || typeof payload.iat !== 'number') throw new Error('bad token');
    const issuedAt = typeof payload.iatms === 'number' ? payload.iatms : payload.iat * 1000;
    return { kind: 'user' as const, userId: payload.sub, deviceHash: payload.did, issuedAt };
  } catch {
    throw unauthorized('Session expired, please sign in again');
  }
}

/**
 * Short cache so every request doesn't hit the DB: closed/deleted accounts stop working within
 * seconds. Revocations made by this server apply at once and can't be undone by a stale cache
 * entry: `revokedHere` is checked on every request, besides the cached database value.
 */
const activeCache = new Map<string, { until: number; revokedBefore: number }>();
const revokedHere = new Map<string, number>();
export function forgetActiveUser(userId: string) {
  activeCache.delete(userId);
}
function markRevoked(userId: string, at: number) {
  if (revokedHere.size > 10_000) revokedHere.clear(); // the database value still holds after this
  revokedHere.set(userId, Math.max(at, revokedHere.get(userId) ?? 0));
  forgetActiveUser(userId);
}
/** Throws if the account is closed, or (with `issuedAt`) if that access token was revoked. */
export async function assertUserActive(userId: string, issuedAt?: number) {
  let entry = activeCache.get(userId);
  if (!entry || entry.until <= Date.now()) {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { deletedAt: true, tokensRevokedAt: true } });
    if (!u || u.deletedAt) {
      activeCache.delete(userId);
      throw unauthorized('Session expired, please sign in again');
    }
    if (activeCache.size > 5000) activeCache.clear();
    entry = { until: Date.now() + 10_000, revokedBefore: u.tokensRevokedAt?.getTime() ?? 0 };
    activeCache.set(userId, entry);
  }
  const revokedBefore = Math.max(entry.revokedBefore, revokedHere.get(userId) ?? 0);
  if (issuedAt !== undefined && issuedAt < revokedBefore) throw unauthorized('Session expired, please sign in again');
}

/** Spent refresh tokens are kept this long so a replay from another device can still be recognised. */
const SPENT_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

type Tx = Prisma.TransactionClient;

/**
 * Per-user serialisation in the database: a row lock on the user (SELECT … FOR UPDATE) held until
 * the transaction commits. Every change to a user's refresh tokens, revocation state or password
 * runs in here, all its writes commit (or roll back) together, and the lock can't run out while
 * the work is still going (unlike a lease). E.g. a rotation can't finish after "sign out other
 * devices" and hand the revoked device a fresh token.
 */
export function withUserAuthLock<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`;
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}

/** Stores a new refresh token (in `tx`) and signs the access token. */
async function issueTokensTx(tx: Tx, userId: string, deviceHash: string, familyId: string = randomUUID()) {
  const refreshToken = randomBytes(48).toString('base64url');
  await tx.refreshToken.create({
    data: { userId, deviceHash, familyId, tokenHash: sha256(refreshToken), expiresAt: new Date(Date.now() + REFRESH_TTL_MS) },
  });
  const accessToken = await signAccessToken({ userId, deviceHash });
  return { accessToken, refreshToken };
}

/**
 * After a token pair was committed: remember the device and tidy up old rows. Best effort: the
 * client already has working tokens, so a failure here must not turn the request into an error.
 */
async function afterIssue(userId: string, deviceHash: string) {
  await rememberDevice(userId, deviceHash).catch((e) => console.error('[auth] rememberDevice failed', e));
  await pruneTokens(userId).catch((e) => console.error('[auth] token pruning failed', e));
}

/** Drops expired rows and old spent ones, keeps at most 20 live tokens per user (oldest go first). */
async function pruneTokens(userId: string) {
  await prisma.refreshToken.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
  await prisma.spentRefreshToken.deleteMany({ where: { userId, usedAt: { lt: new Date(Date.now() - SPENT_KEEP_MS) } } });
  const stale = await prisma.refreshToken.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, skip: 20, select: { id: true } });
  if (stale.length) await prisma.refreshToken.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
}

/** Issues a new token pair for a user who can't race a revocation (a brand-new guest or account). */
export async function issueTokens(userId: string, deviceHash: string) {
  const tokens = await withUserAuthLock(userId, (tx) => issueTokensTx(tx, userId, deviceHash));
  await afterIssue(userId, deviceHash);
  return tokens;
}

/**
 * Sign-in of an existing account: the password was verified against `verifiedHash` outside the
 * lock (argon2 is slow); tokens are issued only if that is still the account's hash.
 */
export async function issueTokensForLogin(userId: string, deviceHash: string, verifiedHash: string) {
  const tokens = await withUserAuthLock(userId, async (tx) => {
    const u = await tx.user.findUnique({ where: { id: userId }, select: { passwordHash: true, deletedAt: true } });
    if (!u || u.deletedAt || u.passwordHash !== verifiedHash) return null;
    return issueTokensTx(tx, userId, deviceHash);
  });
  if (!tokens) throw unauthorized('Wrong email or password');
  await afterIssue(userId, deviceHash);
  return tokens;
}

/**
 * Rotates a refresh token. The presented token is consumed (moved to SpentRefreshToken) and a new
 * one is issued in the same family, all in one transaction under the user's lock.
 *
 * A spent token presented again from *another* device, or any token presented with the wrong
 * device, means it leaked: the whole family is revoked, so whoever holds the newest token
 * (thief or owner) is signed out. A spent token from the *same* device is just refused: that is
 * what an older tab or a parallel request does (clients before this version can't pick up a
 * newer token another tab stored), and revoking for it would sign the user out of every tab.
 */
export async function rotateRefreshToken(refreshToken: string, deviceHash: string) {
  const tokenHash = sha256(refreshToken);
  const expired = () => unauthorized('Session expired, please sign in again');
  const owner =
    (await prisma.refreshToken.findUnique({ where: { tokenHash }, select: { userId: true } })) ??
    (await prisma.spentRefreshToken.findUnique({ where: { tokenHash }, select: { userId: true } }));
  if (!owner) throw expired();

  // Revocations decided in here must commit, so the transaction returns an outcome instead of throwing.
  const outcome = await withUserAuthLock(owner.userId, async (tx) => {
    const row = await tx.refreshToken.findUnique({ where: { tokenHash } });
    if (!row) {
      // Spent (also by a parallel rotation that won the lock first): same rule as a replay.
      const spent = await tx.spentRefreshToken.findUnique({ where: { tokenHash } });
      if (spent && spent.deviceHash !== deviceHash) {
        await tx.refreshToken.deleteMany({ where: { familyId: spent.familyId } });
        return { kind: 'leaked' as const, userId: spent.userId };
      }
      return { kind: 'refused' as const };
    }
    if (row.deviceHash !== deviceHash) {
      await tx.refreshToken.deleteMany({ where: { familyId: row.familyId } });
      return { kind: 'leaked' as const, userId: row.userId };
    }
    const user = await tx.user.findUnique({ where: { id: row.userId }, select: { deletedAt: true } });
    if (row.expiresAt < new Date() || !user || user.deletedAt) {
      await tx.refreshToken.deleteMany({ where: { familyId: row.familyId } });
      return { kind: 'refused' as const };
    }
    await tx.refreshToken.delete({ where: { id: row.id } });
    await tx.spentRefreshToken.create({ data: { tokenHash, familyId: row.familyId, userId: row.userId, deviceHash: row.deviceHash } });
    const tokens = await issueTokensTx(tx, row.userId, deviceHash, row.familyId);
    return { kind: 'ok' as const, userId: row.userId, tokens };
  });

  if (outcome.kind === 'leaked') console.warn(`[auth] refresh token used from another device for user ${outcome.userId}: token family revoked`);
  if (outcome.kind !== 'ok') throw expired();
  await afterIssue(outcome.userId, deviceHash);
  return { userId: outcome.userId, ...outcome.tokens };
}

/** The user a (valid, unexpired) refresh token belongs to, if any. */
export async function findRefreshTokenOwner(refreshToken: string) {
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    include: { user: { select: { id: true, isGuest: true } } },
  });
  return row && row.expiresAt > new Date() ? row.user : null;
}

/**
 * Signs a device out: revokes the token's whole family (also when the token presented was
 * already rotated by another tab). Returns the owner's id (null if unknown).
 */
export async function revokeRefreshToken(refreshToken: string): Promise<string | null> {
  const tokenHash = sha256(refreshToken);
  const row =
    (await prisma.refreshToken.findUnique({ where: { tokenHash }, select: { userId: true, familyId: true } })) ??
    (await prisma.spentRefreshToken.findUnique({ where: { tokenHash }, select: { userId: true, familyId: true } }));
  if (!row) return null;
  await withUserAuthLock(row.userId, (tx) => tx.refreshToken.deleteMany({ where: { familyId: row.familyId } }));
  return row.userId;
}

/**
 * Signs out every device except the caller's, in one transaction under the user's lock: all
 * refresh tokens go, access tokens issued until now stop working (immediately on this server),
 * other devices' push registrations go, and the caller gets a new token pair. With `password`,
 * the new hash is stored in the same transaction, only if the hash is still the one verified.
 *
 * The caller's own access token is re-checked under the lock: a request that was authenticated
 * just before another device revoked this account (e.g. a password change) must not then revoke
 * the owner's fresh session and walk away with new tokens.
 */
export async function revokeAllSessions(
  userId: string,
  keep: { deviceHash: string; issuedAt: number },
  password?: { verifiedHash: string; newHash: string },
) {
  const { tokens, revokedAt } = await withUserAuthLock(userId, async (tx) => {
    const u = await tx.user.findUnique({ where: { id: userId }, select: { passwordHash: true, tokensRevokedAt: true, deletedAt: true } });
    if (!u || u.deletedAt || (u.tokensRevokedAt && keep.issuedAt < u.tokensRevokedAt.getTime())) {
      throw unauthorized('Session expired, please sign in again');
    }
    if (password && u.passwordHash !== password.verifiedHash) {
      throw new HttpError(409, 'password_changed', 'Your password was just changed elsewhere; try again');
    }
    const now = new Date();
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.pushDevice.deleteMany({ where: { userId, deviceHash: { not: keep.deviceHash } } });
    await tx.user.update({ where: { id: userId }, data: { tokensRevokedAt: now, ...(password ? { passwordHash: password.newHash } : {}) } });
    return { tokens: await issueTokensTx(tx, userId, keep.deviceHash), revokedAt: now.getTime() };
  });
  // Only once committed: a rolled-back revocation must not keep refusing the old access tokens.
  markRevoked(userId, revokedAt);
  await forgetKnownDevices(userId).catch((e) => console.error('[auth] forgetKnownDevices failed', e));
  await afterIssue(userId, keep.deviceHash); // this device stays known
  return tokens;
}

/** Throws unless `issuedAt` (the caller's access token) is still valid, read under the user's lock. */
export async function assertNotRevokedTx(tx: Tx, userId: string, issuedAt: number) {
  const u = await tx.user.findUnique({ where: { id: userId }, select: { tokensRevokedAt: true, deletedAt: true } });
  if (!u || u.deletedAt || (u.tokensRevokedAt && issuedAt < u.tokensRevokedAt.getTime())) throw unauthorized('Session expired, please sign in again');
}

// ------------------------------------------------------------ known devices

/**
 * Devices that signed in to an account recently; they skip the per-email login lockout
 * (never the per-IP one). A sorted set per account: device hash -> last time it got
 * tokens (login, register, or a refresh, which needs a valid refresh token of that device).
 * Each device counts for KNOWN_DEVICE_MAX_AGE_MS after its own last use; one device signing
 * in does not extend the others.
 *
 * The device id is generated by the client and is not a strong authentication factor: a
 * leaked id only gets around the per-email ceiling, still needs the password, and stays
 * under the per-IP limit.
 *
 * Faz 0B: a password change / "log out other devices" should remove every entry except the
 * current device (forgetKnownDevices + rememberDevice for the one that stays).
 */
const knownDevicesKey = (userId: string) => `kdev:${userId}`;
export const KNOWN_DEVICE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
export const KNOWN_DEVICE_MAX = 50;

// Atomically: drop expired entries, add/refresh this device, keep only the newest MAX, set the key TTL.
const REMEMBER_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[3]))
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[2])
local n = redis.call('ZCARD', KEYS[1])
local max = tonumber(ARGV[4])
if n > max then redis.call('ZREMRANGEBYRANK', KEYS[1], 0, n - max - 1) end
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1`;

export async function rememberDevice(userId: string, deviceHash: string, now = Date.now()) {
  await redis.eval(REMEMBER_LUA, 1, knownDevicesKey(userId), now, deviceHash, KNOWN_DEVICE_MAX_AGE_MS, KNOWN_DEVICE_MAX);
}

export async function isKnownDevice(userId: string, deviceHash: string, now = Date.now()) {
  const seen = await redis.zscore(knownDevicesKey(userId), deviceHash);
  return seen !== null && Number(seen) >= now - KNOWN_DEVICE_MAX_AGE_MS;
}

export async function forgetKnownDevices(userId: string) {
  await redis.del(knownDevicesKey(userId));
}
