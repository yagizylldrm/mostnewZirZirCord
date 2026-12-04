import { hashPassword, verifyPassword } from '../lib/argon';
import type { FastifyInstance } from 'fastify';
import { changePasswordSchema, guestAuthSchema, loginSchema, refreshSchema, registerSchema, upgradeSchema } from '@zirzircord/shared';
import type { AuthResponse } from '@zirzircord/shared';
import { prisma } from '../lib/db';
import { HttpError, badRequest, conflict, forbidden, unauthorized } from '../lib/errors';
import { redis } from '../lib/redis';
import { deleteUserAccount } from '../users/deletion';
import { toSelfUser } from '../lib/serializers';
import { createUserWithPublicId } from '../lib/users';
import { loginKeys, loginSucceeded, refundLoginAttempt, reserveLoginAttempt } from './login-limit';
import { rooms } from '../sessions/hub';
import { kickFromSessionVoice } from '../voice/livekit';
import { findRefreshTokenOwner, hashDevice, isKnownDevice, issueTokens, revokeAllSessions, revokeRefreshToken, rotateRefreshToken, withUserAuthLock } from './tokens';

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
    // The password may have changed (and every session been revoked) while we were verifying:
    // issue tokens only if the hash we checked is still the account's, under the auth lock.
    const verifiedHash = user.passwordHash;
    const tokens = await withUserAuthLock(user.id, async () => {
      const current = await prisma.user.findUnique({ where: { id: user.id }, select: { passwordHash: true, deletedAt: true } });
      if (!current || current.deletedAt || current.passwordHash !== verifiedHash) throw unauthorized('Wrong email or password');
      return issueTokens(user.id, deviceHash);
    });
    await loginSucceeded(keys);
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

  /**
   * Cuts the other devices off after a revocation: their sockets are disconnected, and the
   * account's voice/video connections end. LiveKit identifies participants by user, not device,
   * so this also ends a call on the caller's own device (it can simply rejoin).
   */
  async function disconnectOtherDevices(userId: string, keepDeviceHash: string) {
    for (const s of await app.io.in(rooms.user(userId)).fetchSockets()) {
      if (s.data.deviceHash !== keepDeviceHash) s.disconnect(true);
    }
    const memberships = await prisma.sessionMember.findMany({ where: { userId }, select: { sessionId: true } });
    await Promise.all(memberships.map((m) => kickFromSessionVoice(m.sessionId, userId)));
  }

  /** Changes the password and signs out every other device. Returns fresh tokens for this one. */
  app.post('/me/password', { preHandler: app.authenticate, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    const body = changePasswordSchema.parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.auth.userId } });
    if (user.isGuest || !user.passwordHash) throw badRequest('Guest accounts have no password', 'guest');
    if (!(await verifyPassword(user.passwordHash, body.currentPassword))) throw forbidden('Wrong password', 'wrong_password');
    // New hash and revocation are stored together (and only if nobody changed the password meanwhile).
    const newHash = await hashPassword(body.newPassword);
    const tokens = await revokeAllSessions(user.id, req.auth.deviceHash, { verifiedHash: user.passwordHash, newHash });
    await disconnectOtherDevices(user.id, req.auth.deviceHash);
    return tokens;
  });

  /** "Sign out other devices". Returns fresh tokens for this one. */
  app.post('/auth/logout-others', { ...limited, preHandler: app.authenticate }, async (req) => {
    const tokens = await revokeAllSessions(req.auth.userId, req.auth.deviceHash);
    await disconnectOtherDevices(req.auth.userId, req.auth.deviceHash);
    return tokens;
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
