import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { authRoutes } from './auth/routes';
import { BOT_TOKEN_RE, botFailures, hashBotToken, verifyBotToken } from './bots/auth';
import { botRoutes } from './bots/routes';
import { botCommandRoutes } from './bots/commands';
import { webhookRoutes } from './webhooks/routes';
import { maskWebhookUrl } from './webhooks/secrets';
import { verifyAccessToken, assertUserActive } from './auth/tokens';
import { channelRoutes } from './channels/routes';
import { env } from './env';
import { CLIENT_HEADER, checkClient, corsOriginAllowed, enforceClientCheck, isBotClient } from './lib/client-check';
import { HttpError, forbidden, unauthorized } from './lib/errors';
import { clearAccessCache } from './sessions/access';
import { gifRoutes } from './gifs/routes';
import { messageRoutes } from './messages/routes';
import { pushRoutes } from './notify/routes';
import { createRealtime } from './realtime/io';
import { roleRoutes } from './sessions/roles';
import { sessionRoutes } from './sessions/routes';
import { stickerRoutes } from './stickers/routes';
import { uploadRoutes } from './uploads/routes';
import { userRoutes } from './users/routes';
import { voiceWebhookRoutes } from './voice/webhook';

export async function buildApp(opts: { logger?: boolean } = {}) {
  // trustProxy (hop 0 only) = believe exactly one proxy hop (Caddy / cloudflared), so a client
  // can't pick its own IP with a forged X-Forwarded-For and dodge rate limits.
  // A number N trusts the N nearest proxy hops. (Fastify's own numeric form does not honour
  // X-Forwarded-For for N=1, so the same rule is written as a function.)
  const trustProxy = /^\d+$/.test(env.TRUST_PROXY)
    ? (_addr: string, hop: number) => hop < Number(env.TRUST_PROXY)
    : env.TRUST_PROXY !== 'false';
  // Webhook URLs contain their secret: request logs show it masked.
  const logger = (opts.logger ?? true)
    ? { serializers: { req: (r: { method: string; url: string; ip?: string }) => ({ method: r.method, url: maskWebhookUrl(r.url), remoteAddress: r.ip }) } }
    : false;
  const app = Fastify({ logger, trustProxy, bodyLimit: 1024 * 1024 });

  await app.register(helmet, { crossOriginResourcePolicy: { policy: 'cross-origin' } });
  await app.register(cors, {
    origin: (origin, cb) => cb(null, corsOriginAllowed(origin)),
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT'],
    allowedHeaders: ['authorization', 'content-type', CLIENT_HEADER],
  });

  // Only our apps / website (see lib/client-check.ts). Images used in <img> tags,
  // the health check and LiveKit's signed webhook can't send the app header.
  const OPEN_ROUTES = new Set(['/health', '/webhooks/livekit', '/hooks/:id/:secret', '/hooks/:id/:secret/github', '/users/:id/avatar', '/users/:id/banner', '/sessions/:id/icon']);
  app.decorateRequest('botClient', false);
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS') return;
    // Bot tokens: refused everywhere while bots are off, and only for routes open to bots (default deny).
    if (req.headers.authorization?.startsWith('Bot ')) {
      if (!env.BOTS_ENABLED) return reply.code(401).send({ error: 'bots_disabled', message: 'Bots are not enabled on this server' });
      if (!req.routeOptions.config?.bot) return reply.code(403).send({ error: 'bot_forbidden', message: 'Bots cannot use this endpoint' });
    }
    // Bot clients follow their own rules on every route, the open ones included.
    const isBot = isBotClient(req.headers[CLIENT_HEADER]);
    if (!isBot && OPEN_ROUTES.has(req.routeOptions.url ?? '')) return;
    const verdict = checkClient(req.headers.origin, req.headers[CLIENT_HEADER]);
    if (verdict.ok) {
      if (verdict.bot) {
        // Default-deny for bots: only routes marked { config: { bot: true } } (Faz 1+).
        if (!req.routeOptions.config?.bot) return reply.code(403).send({ error: 'bot_forbidden', message: 'Bots cannot use this endpoint' });
        req.botClient = true;
      }
      return;
    }
    if (verdict.always) return reply.code(403).send({ error: verdict.code, message: verdict.message });
    if (!enforceClientCheck()) return void req.log.warn({ origin: req.headers.origin, code: verdict.code }, 'client check failed (log only)');
    return reply.code(403).send({ error: verdict.code, message: verdict.message });
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    // Bots are limited per token (many bots can share one IP); people per IP.
    keyGenerator: (req) => {
      // Keyed by the token itself (normalised), so header spelling can't open new buckets;
      // anything that isn't a well-formed token counts against the IP.
      const h = req.headers.authorization;
      const t = h?.startsWith('Bot ') ? h.slice(4).trim() : '';
      return BOT_TOKEN_RE.test(t) ? `bot:${hashBotToken(t).slice(0, 32)}` : req.ip;
    },
  });

  const { io, hub } = createRealtime(app.server);
  app.decorate('io', io);
  app.decorate('hub', hub);
  app.decorateRequest('auth', null as any);
  app.decorate('authenticate', async (req) => {
    const header = req.headers.authorization;
    // Bot tokens arrive with Faz 1; until then (and whenever BOTS_ENABLED is false) they are refused.
    if (header?.startsWith('Bot ')) {
      // Wrong tokens are limited per IP too: guessing costs a database read each time.
      if (botFailures.blocked(req.ip)) throw new HttpError(429, 'rate_limited', 'Too many invalid bot tokens, slow down');
      const ctx = await verifyBotToken(header.slice(4).trim());
      if (!ctx) {
        botFailures.hit(req.ip);
        throw unauthorized('Invalid bot token');
      }
      if (!req.routeOptions.config?.bot) throw forbidden('Bots cannot use this endpoint', 'bot_forbidden');
      req.auth = ctx;
      return;
    }
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    // A bot client must authenticate as a bot, never with a person's token.
    if (req.botClient) throw unauthorized('Bots must use a bot token');
    req.auth = await verifyAccessToken(header.slice(7));
    await assertUserActive(req.auth.userId, req.auth.issuedAt);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ ...err.extra, error: err.code, message: err.message });
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({ error: 'validation', message: `${first?.path.join('.') || 'input'}: ${first?.message}` });
    }
    const status = (err as any).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: (err as any).code ?? 'internal', message: status >= 500 ? 'Internal server error' : (err as Error).message });
  });

  // Permission checks are briefly cached (see sessions/access.ts). Any state-changing
  // request other than chat traffic may change who can do what, so clear it.
  app.addHook('onResponse', async (req) => {
    if (req.method === 'GET' || req.method === 'OPTIONS' || req.method === 'HEAD') return;
    const route = req.routeOptions.url ?? '';
    if (route === '/channels/:id/messages' || route.startsWith('/messages/:id') || route.startsWith('/auth/') || route === '/channels/:id/voice-token') return;
    clearAccessCache();
  });

  app.get('/health', async () => ({ ok: true }));
  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(sessionRoutes);
  await app.register(roleRoutes);
  await app.register(channelRoutes);
  await app.register(messageRoutes);
  await app.register(gifRoutes);
  await app.register(pushRoutes);
  await app.register(uploadRoutes);
  await app.register(stickerRoutes);
  await app.register(voiceWebhookRoutes);
  await app.register(botRoutes);
  await app.register(botCommandRoutes);
  await app.register(webhookRoutes);

  app.addHook('onClose', async () => {
    hub.stop();
    io.close();
  });
  return app;
}
