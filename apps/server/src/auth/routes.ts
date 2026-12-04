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
import { loginKeys, loginSucceeded, refundLoginAttempt, reserveLoginAttempt } from './login-limit';
import { findRefreshTokenOwner, hashDevice, isKnownDevice, issueTokens, revokeRefreshToken, rotateRefreshToken } from './tokens';

/** Verified against for unknown emails, so a login takes the same time either way. */
const DUMMY_HASH = hashPassword('zirzircord-timing-equaliser');
/** Stands in for unknown accounts' known-device lookup, so both paths do the same work. */
const NO_USER = '00000000-0000-0000-0000-000000000000';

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
    const keys = loginKeys(email, req.ip);
    const deviceHash = hashDevice(body.deviceId);
    const user = await prisma.user.findUnique({ where: { email } });
    // Devices that signed in to the account before skip the per-email ceiling (never the per-IP one).
    const knownDevice = await isKnownDevice(user?.id ?? NO_USER, deviceHash);
    if (!(await reserveLoginAttempt(keys, knownDevice))) {
      throw new HttpError(429, 'too_many_attempts', 'Too many failed attempts. Try again in 15 minutes.');
    }
    let ok: boolean;
    try {
      ok = await verifyPassword(user?.passwordHash ?? (await DUMMY_HASH), body.password);
    } catch (err) {
      await refundLoginAttempt(keys); // busy / error: no password was checked
      throw err;
    }
    if (!user?.passwordHash || !ok) throw unauthorized('Wrong email or password');
    await loginSucceeded(keys);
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
