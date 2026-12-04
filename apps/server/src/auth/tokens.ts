import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { env } from '../env';
import { prisma } from '../lib/db';
import { unauthorized } from '../lib/errors';
import { redis } from '../lib/redis';

const secret = new TextEncoder().encode(env.JWT_SECRET);
const ACCESS_TTL = '15m';
const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

export interface AuthContext {
  userId: string;
  deviceHash: string;
  /** Access token issue time (ms since epoch). */
  issuedAt: number;
}

/** Device ids are never stored raw; only an HMAC (used for ban-evasion checks). */
export function hashDevice(deviceId: string): string {
  return createHmac('sha256', env.JWT_SECRET).update(`device:${deviceId}`).digest('hex');
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function signAccessToken(ctx: Omit<AuthContext, 'issuedAt'>): Promise<string> {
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
    return { userId: payload.sub, deviceHash: payload.did, issuedAt };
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

export async function issueTokens(userId: string, deviceHash: string, familyId: string = randomUUID()) {
  const refreshToken = randomBytes(48).toString('base64url');
  // Housekeeping: drop expired rows and old spent ones, keep at most 20 live tokens per user (oldest go first).
  await prisma.refreshToken.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
  await prisma.spentRefreshToken.deleteMany({ where: { userId, usedAt: { lt: new Date(Date.now() - SPENT_KEEP_MS) } } });
  const stale = await prisma.refreshToken.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    skip: 19,
    select: { id: true },
  });
  if (stale.length) await prisma.refreshToken.deleteMany({ where: { id: { in: stale.map((r) => r.id) } } });
  await prisma.refreshToken.create({
    data: {
      userId,
      deviceHash,
      familyId,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    },
  });
  await rememberDevice(userId, deviceHash);
  const accessToken = await signAccessToken({ userId, deviceHash });
  return { accessToken, refreshToken };
}

/**
 * Rotates a refresh token. The presented token is consumed (moved to SpentRefreshToken) and a new
 * one is issued in the same family.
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
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash } });
  if (!row) {
    const spent = await prisma.spentRefreshToken.findUnique({ where: { tokenHash } });
    if (spent && spent.deviceHash !== deviceHash) {
      await revokeFamily(spent.familyId);
      console.warn(`[auth] spent refresh token replayed from another device for user ${spent.userId}: token family revoked`);
    }
    throw expired();
  }
  if (row.deviceHash !== deviceHash) {
    await revokeFamily(row.familyId);
    console.warn(`[auth] refresh token presented by another device for user ${row.userId}: token family revoked`);
    throw expired();
  }
  if (row.expiresAt < new Date()) {
    await revokeFamily(row.familyId);
    throw expired();
  }
  // Atomic consume: a concurrent second use of the same token must fail.
  const consumed = await prisma.refreshToken.deleteMany({ where: { id: row.id } });
  if (consumed.count !== 1) throw expired();
  await prisma.spentRefreshToken
    .create({ data: { tokenHash, familyId: row.familyId, userId: row.userId, deviceHash: row.deviceHash } })
    .catch(() => {}); // only for replay detection; never blocks the rotation
  await assertUserActive(row.userId);
  return { userId: row.userId, ...(await issueTokens(row.userId, deviceHash, row.familyId)) };
}

async function revokeFamily(familyId: string) {
  await prisma.refreshToken.deleteMany({ where: { familyId } });
}

/** The user a (valid, unexpired) refresh token belongs to, if any. */
export async function findRefreshTokenOwner(refreshToken: string) {
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    include: { user: { select: { id: true, isGuest: true } } },
  });
  return row && row.expiresAt > new Date() ? row.user : null;
}

/** Signs a device out: revokes the token's whole family. Returns the owner's id (null if unknown). */
export async function revokeRefreshToken(refreshToken: string): Promise<string | null> {
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) }, select: { userId: true, familyId: true } });
  if (!row) return null;
  await revokeFamily(row.familyId);
  return row.userId;
}

/**
 * Signs out every device except the caller's: all refresh tokens go, access tokens issued until
 * now stop working (immediately on this server), and only this device stays "known" for the
 * login lockout. Returns fresh tokens for the caller; the caller disconnects other sockets.
 */
export async function revokeAllSessions(userId: string, keepDeviceHash: string) {
  const now = new Date();
  await prisma.$transaction([
    prisma.refreshToken.deleteMany({ where: { userId } }),
    prisma.user.update({ where: { id: userId }, data: { tokensRevokedAt: now } }),
  ]);
  markRevoked(userId, now.getTime());
  await forgetKnownDevices(userId);
  return issueTokens(userId, keepDeviceHash); // remembers this device again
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
