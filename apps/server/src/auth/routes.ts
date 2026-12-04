import { hashPassword, verifyPassword } from '../lib/argon';
import type { FastifyInstance } from 'fastify';
import { guestAuthSchema, loginSchema, refreshSchema, registerSchema, upgradeSchema } from '@zirzircord/shared';
import type { AuthResponse } from '@zirzircord/shared';
import { prisma } from '../lib/db';
import { HttpError, badRequest, conflict, unauthorized } from '../lib/errors';
import { redis } from '../lib/redis';
import { deleteUserAccount } from '../users/deletion';
import { toSelfUser } from '../lib/serializers';
import { createUserWithPublicId } from '../lib/users';
import { findRefreshTokenOwner, hashDevice, isKnownDevice, issueTokens, revokeRefreshToken, rotateRefreshToken } from './tokens';

/** Verified against for unknown emails, so a login takes the same time either way. */
const DUMMY_HASH = hashPassword('zirzircord-timing-equaliser');
/**
 * Failed-login lockout. Counted per (email, IP), so a stranger can't lock someone out of
 * their own account just by knowing the email. A per-email ceiling stops slow guessing
 * spread over many IPs; devices that signed in to the account before skip that ceiling,
 * so such an attack can't lock the owner out either.
 */
const LOGIN_MAX_FAILURES_PER_IP = 10;
const LOGIN_MAX_FAILURES_PER_EMAIL = 50;
const LOGIN_LOCK_SECONDS = 15 * 60;

export async function authRoutes(app: FastifyInstance) {
  const limited = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  // Guests are free to make, so creating them is limited harder (ban evasion, spam).
  app.post('/auth/guest', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req): Promise<AuthResponse> => {
    const body = guestAuthSchema.parse(req.body);
    const user = await createUserWithPublicId({ displayName: body.displayName, isGuest: true });
    const tokens = await issueTokens(user.id, hashDevice(body.deviceId));
    return { ...tokens, user: toSelfUser(user) };
  });

  app.post('/auth/register', limited, async (req): Promise<AuthResponse> => {
    const body = registerSchema.parse(req.body);
    const email = body.email.toLowerCase();
    if (await prisma.user.findUnique({ where: { email } })) throw conflict('That email is already registered', 'email_taken');
    const user = await createUserWithPublicId({
      displayName: body.displayName,
      isGuest: false,
      email,
      passwordHash: await hashPassword(body.password),
    });
    const tokens = await issueTokens(user.id, hashDevice(body.deviceId));
    return { ...tokens, user: toSelfUser(user) };
  });

  app.post('/auth/login', limited, async (req): Promise<AuthResponse> => {
    const body = loginSchema.parse(req.body);
    const email = body.email.toLowerCase();
    const ipKey = `loginfail:${email}:${req.ip}`;
    const emailKey = `loginfail:${email}`;
    const deviceHash = hashDevice(body.deviceId);
    // Count the attempt *before* checking the password (atomic INCR), so parallel requests
    // can't all read "under the limit" and get more guesses than allowed.
    const counts = await redis.multi().incr(ipKey).expire(ipKey, LOGIN_LOCK_SECONDS).incr(emailKey).expire(emailKey, LOGIN_LOCK_SECONDS).exec();
    const ipAttempts = Number(counts?.[0]?.[1]);
    const emailAttempts = Number(counts?.[2]?.[1]);
    // Fail closed: if Redis didn't answer properly, don't fall through to the password check.
    if (!Number.isFinite(ipAttempts) || !Number.isFinite(emailAttempts)) throw new Error('login attempt counter unavailable');
    const user = await prisma.user.findUnique({ where: { email } });
    const emailLocked = emailAttempts > LOGIN_MAX_FAILURES_PER_EMAIL && !(user && (await isKnownDevice(user.id, deviceHash)));
    if (ipAttempts > LOGIN_MAX_FAILURES_PER_IP || emailLocked) {
      throw new HttpError(429, 'too_many_attempts', 'Too many failed attempts. Try again in 15 minutes.');
    }
    const ok = await verifyPassword(user?.passwordHash ?? (await DUMMY_HASH), body.password);
    if (!user?.passwordHash || !ok) throw unauthorized('Wrong email or password');
    // Success clears this IP's counter only. The per-email one keeps counting (a distributed
    // attack's failures must not be reset by the owner signing in); it expires on its own, and a
    // known device isn't held back by it anyway.
    await redis.del(ipKey);
    const tokens = await issueTokens(user.id, deviceHash);
    return { ...tokens, user: toSelfUser(user) };
  });

  /** Guest → full account. Keeps the same id and public id, so sessions/roles carry over. */
  app.post('/auth/upgrade', { ...limited, preHandler: app.authenticate }, async (req) => {
    const body = upgradeSchema.parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.auth.userId } });
    if (!user.isGuest) throw badRequest('This account is already registered');
    const email = body.email.toLowerCase();
    if (await prisma.user.findUnique({ where: { email } })) throw conflict('That email is already registered', 'email_taken');
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { isGuest: false, email, passwordHash: await hashPassword(body.password) },
    });
    return { user: toSelfUser(updated) };
  });

  app.post('/auth/refresh', limited, async (req) => {
    const body = refreshSchema.parse(req.body);
    const { userId, accessToken, refreshToken } = await rotateRefreshToken(body.refreshToken, hashDevice(body.deviceId));
    await prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } }).catch(() => {});
    return { accessToken, refreshToken };
  });

  app.post('/auth/logout', async (req) => {
    const body = (req.body ?? {}) as { refreshToken?: string };
    if (typeof body.refreshToken === 'string') {
      // Guests have nothing to come back to: logging out deletes the guest account.
      const owner = await findRefreshTokenOwner(body.refreshToken);
      if (owner?.isGuest) await deleteUserAccount(app, owner.id);
      else await revokeRefreshToken(body.refreshToken);
    }
    return { ok: true };
  });
}
