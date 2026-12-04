import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  LIMITS,
  MAX_WEBHOOKS_PER_CHANNEL,
  type WebhookDTO,
  type WebhookSecrets,
  can,
  createWebhookSchema,
  executeWebhookSchema,
  generatePublicId,
  neutralizeEveryone,
  updateWebhookSchema,
  webhookSigningSchema,
} from '@zirzircord/shared';
import type { Prisma } from '@prisma/client';
import { env } from '../env';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { HttpError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { memberInclude, toMemberDTO, toPublicUser } from '../lib/serializers';
import { clearAccessCache, requireChannelAccess, requireMember } from '../sessions/access';
import { type IO, rooms } from '../sessions/hub';
import { botRooms } from '../bots/gateway';
import { postTextMessage } from '../messages/routes';
import { formatGithubEvent } from './github';
import {
  URL_SECRET_RE,
  decryptSecret,
  encryptSecret,
  hashSecret,
  newSigningSecret,
  newUrlSecret,
  sameHash,
  validGithubSignature,
} from './secrets';

type WebhookRow = Prisma.WebhookGetPayload<{ include: { user: true } }>;

const toWebhookDTO = (w: WebhookRow): WebhookDTO => ({
  id: w.id,
  channelId: w.channelId,
  user: toPublicUser(w.user),
  urlLast4: w.urlSecretLast4,
  signing: !!w.signingSecretEnc,
  signingLast4: w.signingSecretLast4,
  createdById: w.createdById,
  createdAt: w.createdAt.toISOString(),
  lastUsedAt: w.lastUsedAt?.toISOString() ?? null,
});

const webhookUrl = (id: string, secret: string) => `${env.PUBLIC_API_URL.replace(/\/$/, '')}/hooks/${id}/${secret}`;

const EXECUTE_MAX = 30;
const executions = new Map<string, number[]>();
function executeAllowed(id: string) {
  const now = Date.now();
  const recent = (executions.get(id) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= EXECUTE_MAX) return false;
  recent.push(now);
  if (executions.size > 10_000) executions.clear();
  executions.set(id, recent);
  return true;
}

/** Invalid webhook URLs per IP: 30 a minute (guessing costs a database read). */
const misses = new Map<string, { n: number; start: number }>();
function missBlocked(ip: string) {
  const e = misses.get(ip);
  return !!e && Date.now() - e.start < 60_000 && e.n >= 30;
}
function missHit(ip: string) {
  const now = Date.now();
  const e = misses.get(ip);
  if (!e || now - e.start >= 60_000) {
    if (misses.size > 10_000) misses.clear();
    misses.set(ip, { n: 1, start: now });
  } else e.n++;
}

/** Deletes the accounts of these webhooks inside a transaction (cascades the webhooks and memberships). */
export async function deleteWebhookAccountsTx(tx: Prisma.TransactionClient, where: Prisma.WebhookWhereInput) {
  const hooks = await tx.webhook.findMany({ where, select: { userId: true, sessionId: true } });
  if (hooks.length) await tx.user.deleteMany({ where: { id: { in: hooks.map((h) => h.userId) }, isWebhook: true } });
  return hooks;
}

/**
 * Deletes webhooks (and their accounts). Their messages stay, shown as "Deleted user".
 * For a channel or session being deleted, use deleteWebhookAccountsTx in the same transaction.
 */
export async function deleteWebhookAccounts(io: IO, where: Prisma.WebhookWhereInput) {
  emitWebhooksRemoved(io, await prisma.$transaction((tx) => deleteWebhookAccountsTx(tx, where)));
}

/** Tells sessions their webhook accounts are gone. */
export function emitWebhooksRemoved(io: IO, hooks: { userId: string; sessionId: string }[]) {
  if (!hooks.length) return;
  clearAccessCache();
  for (const h of hooks) {
    const to = [rooms.session(h.sessionId), botRooms.members(h.sessionId)];
    io.to(to).emit('user:deleted', { sessionId: h.sessionId, userId: h.userId });
    io.to(to).emit('member:removed', { sessionId: h.sessionId, userId: h.userId });
  }
}

export async function webhookRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };
  const requireWebhooksEnabled = () => {
    if (!env.BOTS_ENABLED) throw forbidden('Webhooks are not enabled on this server', 'bots_disabled');
  };
  const peopleOnly = (req: { auth: { kind: string } }) => {
    if (req.auth.kind !== 'user') throw forbidden('Only people can manage webhooks', 'bot_forbidden');
  };
  async function requireManager(sessionId: string, userId: string) {
    const m = await requireMember(sessionId, userId);
    if (!can(m.actor, 'session.manageWebhooks')) throw forbidden();
    return m;
  }
  async function loadWebhook(id: string, userId: string) {
    const w = await prisma.webhook.findUnique({ where: { id }, include: { user: true } });
    if (!w) throw notFound('Webhook');
    await requireChannelAccess(w.channelId, userId); // channel-banned managers can't use it either
    await requireManager(w.sessionId, userId);
    return w;
  }
  const idParam = z.object({ id: z.string().uuid() });

  // ------------------------------------------------------------- managing (people)

  app.get('/channels/:id/webhooks', auth, async (req) => {
    peopleOnly(req);
    const { id } = idParam.parse(req.params);
    const { channel } = await requireChannelAccess(id, req.auth.userId);
    await requireManager(channel.sessionId, req.auth.userId);
    const rows = await prisma.webhook.findMany({ where: { channelId: id }, include: { user: true }, orderBy: { createdAt: 'asc' } });
    return { webhooks: rows.map(toWebhookDTO) };
  });

  app.post('/channels/:id/webhooks', { ...auth, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req): Promise<WebhookSecrets> => {
    peopleOnly(req);
    requireWebhooksEnabled();
    const { id } = idParam.parse(req.params);
    const body = createWebhookSchema.parse(req.body);
    const { channel } = await requireChannelAccess(id, req.auth.userId);
    if (channel.type !== 'TEXT') throw badRequest('Webhooks post into text channels');
    await requireManager(channel.sessionId, req.auth.userId);
    const urlSecret = newUrlSecret();
    const signingSecret = body.signing ? newSigningSecret() : undefined;
    const hook = await prisma.$transaction(async (tx) => {
      // Lock order session → channel (same as session and channel deletion).
      await tx.$queryRaw`SELECT 1 FROM "Session" WHERE id = ${channel.sessionId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT 1 FROM "Channel" WHERE id = ${id}::uuid FOR UPDATE`;
      if ((await tx.webhook.count({ where: { channelId: id } })) >= MAX_WEBHOOKS_PER_CHANNEL) throw conflict(`At most ${MAX_WEBHOOKS_PER_CHANNEL} webhooks per channel`, 'webhook_limit');
      // Its own account: a member of the session (so messages show its name), never able to sign in.
      const user = await tx.user.create({ data: { displayName: body.name, publicId: generatePublicId(), isGuest: false, isBot: true, isWebhook: true } });
      await tx.sessionMember.create({ data: { sessionId: channel.sessionId, userId: user.id } });
      return tx.webhook.create({
        data: {
          userId: user.id,
          sessionId: channel.sessionId,
          channelId: id,
          createdById: req.auth.userId,
          urlSecretHash: hashSecret(urlSecret),
          urlSecretLast4: urlSecret.slice(-4),
          ...(signingSecret ? { signingSecretEnc: encryptSecret(signingSecret), signingSecretLast4: signingSecret.slice(-4) } : {}),
        },
        include: { user: true },
      });
    });
    clearAccessCache();
    await audit({ sessionId: channel.sessionId, actorId: req.auth.userId, action: 'webhook.created', targetId: hook.id, meta: { channelId: id, signing: !!signingSecret } });
    const m = await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId: channel.sessionId, userId: hook.userId } }, include: memberInclude });
    if (m) app.io.to([rooms.session(channel.sessionId), botRooms.members(channel.sessionId)]).emit('member:upsert', { sessionId: channel.sessionId, member: toMemberDTO(m) });
    return { webhook: toWebhookDTO(hook), url: webhookUrl(hook.id, urlSecret), signingSecret };
  });

  app.patch('/webhooks/:id', auth, async (req) => {
    peopleOnly(req);
    const { id } = idParam.parse(req.params);
    const { name } = updateWebhookSchema.parse(req.body);
    const w = await loadWebhook(id, req.auth.userId);
    const user = await prisma.user.update({ where: { id: w.userId }, data: { displayName: name } });
    app.io.to([rooms.session(w.sessionId), botRooms.members(w.sessionId)]).emit('user:updated', toPublicUser(user));
    return { webhook: toWebhookDTO({ ...w, user }) };
  });

  /** A new URL secret: the old URL stops working at once. */
  app.post('/webhooks/:id/url', { ...auth, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req): Promise<WebhookSecrets> => {
    peopleOnly(req);
    const { id } = idParam.parse(req.params);
    const w = await loadWebhook(id, req.auth.userId);
    const urlSecret = newUrlSecret();
    const hook = await prisma.webhook.update({ where: { id }, data: { urlSecretHash: hashSecret(urlSecret), urlSecretLast4: urlSecret.slice(-4) }, include: { user: true } });
    await audit({ sessionId: w.sessionId, actorId: req.auth.userId, action: 'webhook.url_rotated', targetId: id });
    return { webhook: toWebhookDTO(hook), url: webhookUrl(id, urlSecret) };
  });

  /** Creates a new signing secret (enabled) or removes it. */
  app.post('/webhooks/:id/signing', { ...auth, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req): Promise<WebhookSecrets> => {
    peopleOnly(req);
    const { id } = idParam.parse(req.params);
    const { enabled } = webhookSigningSchema.parse(req.body);
    const w = await loadWebhook(id, req.auth.userId);
    const signingSecret = enabled ? newSigningSecret() : undefined;
    const hook = await prisma.webhook.update({
      where: { id },
      data: signingSecret ? { signingSecretEnc: encryptSecret(signingSecret), signingSecretLast4: signingSecret.slice(-4) } : { signingSecretEnc: null, signingSecretLast4: null },
      include: { user: true },
    });
    await audit({ sessionId: w.sessionId, actorId: req.auth.userId, action: enabled ? 'webhook.signing_rotated' : 'webhook.signing_removed', targetId: id });
    return { webhook: toWebhookDTO(hook), signingSecret };
  });

  app.delete('/webhooks/:id', auth, async (req) => {
    peopleOnly(req);
    const { id } = idParam.parse(req.params);
    const w = await loadWebhook(id, req.auth.userId);
    await deleteWebhookAccounts(app.io, { id: w.id });
    await audit({ sessionId: w.sessionId, actorId: req.auth.userId, action: 'webhook.deleted', targetId: id });
    return { ok: true };
  });

  // ------------------------------------------------------------- outside services post here

  /** The webhook a URL points to, or 404 (wrong id, wrong secret and deleted look the same). */
  async function resolveHook(req: FastifyRequest) {
    if (!env.BOTS_ENABLED) throw notFound('Webhook');
    const { id, secret } = z.object({ id: z.string().uuid(), secret: z.string() }).parse(req.params);
    if (missBlocked(req.ip)) throw new HttpError(429, 'rate_limited', 'Too many invalid webhook URLs, slow down');
    const w = URL_SECRET_RE.test(secret) ? await prisma.webhook.findUnique({ where: { id } }) : null;
    if (!w || !sameHash(w.urlSecretHash, hashSecret(secret))) {
      missHit(req.ip);
      throw notFound('Webhook');
    }
    // One counter per webhook (its stored id), shared by both URLs, whatever the id's spelling.
    if (!executeAllowed(w.id)) throw new HttpError(429, 'rate_limited', `At most ${EXECUTE_MAX} posts a minute per webhook`);
    return w;
  }

  /** Posts as the webhook, under the same rules as anyone (bans, timeouts, spam limits). @everyone never. */
  async function post(w: { id: string; userId: string; channelId: string }, content: string) {
    const access = await requireChannelAccess(w.channelId, w.userId);
    const safe = neutralizeEveryone(content);
    const message = await postTextMessage(app, { access, authorId: w.userId, content: safe });
    void prisma.webhook.update({ where: { id: w.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    return message;
  }


  await app.register(async (scope) => {
    // Raw bodies here: the GitHub signature is over the exact bytes.
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));

    scope.post('/hooks/:id/:secret', async (req) => {
      const w = await resolveHook(req);
      let parsed: unknown;
      try {
        parsed = JSON.parse((req.body as Buffer).toString('utf8'));
      } catch {
        throw badRequest('Send JSON: { "content": "…" }');
      }
      const { content } = executeWebhookSchema.parse(parsed);
      const message = await post(w, content);
      return { id: message.id };
    });

    scope.post('/hooks/:id/:secret/github', async (req, reply) => {
      const w = await resolveHook(req);
      if (!w.signingSecretEnc) throw forbidden('Set a signing secret for this webhook to receive GitHub deliveries', 'signing_required');
      const raw = req.body as Buffer;
      const sig = req.headers['x-hub-signature-256'];
      if (!validGithubSignature(decryptSecret(w.signingSecretEnc), raw, typeof sig === 'string' ? sig : undefined)) {
        throw new HttpError(401, 'bad_signature', 'Signature does not match');
      }
      const event = String(req.headers['x-github-event'] ?? '');
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(raw.toString('utf8'));
      } catch {
        throw badRequest('Not JSON');
      }
      const text = formatGithubEvent(event, payload);
      if (!text) return reply.code(204).send();
      // Text from GitHub is outside content: no mention tokens.
      // Neutralise mentions first, then bound what is actually stored.
      const safe = text.replace(/<@/g, '<​@');
      await post(w, safe.length > LIMITS.message ? `${safe.slice(0, LIMITS.message - 1)}…` : safe);
      return { ok: true };
    });
  });
}
