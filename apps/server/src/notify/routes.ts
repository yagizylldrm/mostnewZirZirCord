import type { FastifyInstance } from 'fastify';
import { assertNotRevokedTx, withUserAuthLock } from '../auth/tokens';
import { z } from 'zod';
import { env } from '../env';
import { prisma } from '../lib/db';
import { badRequest } from '../lib/errors';
import { fcmEnabled, isTrustedPushEndpoint, webPushEnabled } from './push';

const deviceSchema = z.object({
  platform: z.enum(['web', 'android']),
  token: z.string().min(10).max(4096),
});

/** A browser PushSubscription: only https push services, with the keys Web Push needs. */
const webSubscription = z.object({
  endpoint: z.string().url().refine(isTrustedPushEndpoint, 'Untrusted push endpoint'),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
});

/** Registering this device for push notifications (one row per user + device + platform). */
export async function pushRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };

  app.get('/push/config', auth, async () => ({
    webPushKey: webPushEnabled() ? env.VAPID_PUBLIC_KEY! : null,
    fcm: fcmEnabled(),
  }));

  app.post('/push/devices', { ...auth, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req) => {
    const { platform, token } = deviceSchema.parse(req.body);
    if (platform === 'web') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(token);
      } catch {
        throw badRequest('Invalid push subscription');
      }
      if (!webSubscription.safeParse(parsed).success) throw badRequest('Invalid push subscription');
    }
    const where = { userId_deviceHash_platform: { userId: req.auth.userId, deviceHash: req.auth.deviceHash, platform } };
    // Under the user's auth lock, re-checking this access token: a registration racing a
    // "sign out other devices" must not slip in after it and keep receiving notifications.
    await withUserAuthLock(req.auth.userId, async (tx) => {
      await assertNotRevokedTx(tx, req.auth.userId, req.auth.issuedAt);
      await tx.pushDevice.upsert({
        where,
        create: { userId: req.auth.userId, deviceHash: req.auth.deviceHash, platform, token },
        update: { token, lastUsedAt: new Date() },
      });
    });
    return { ok: true };
  });

  /** Stop pushing to this device (called on logout, or when the user turns notifications off). */
  app.delete('/push/devices', auth, async (req) => {
    await prisma.pushDevice.deleteMany({ where: { userId: req.auth.userId, deviceHash: req.auth.deviceHash } });
    return { ok: true };
  });
}
