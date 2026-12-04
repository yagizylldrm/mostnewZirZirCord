import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { checkClient, corsOriginAllowed, enforceClientCheck, isAllowedOrigin, normalizeOrigin } from '../lib/client-check';
import { HttpError } from '../lib/errors';
import { assertUserActive, verifyAccessToken } from '../auth/tokens';
import { prisma } from '../lib/db';
import { type IO, rooms, SessionHub } from '../sessions/hub';
import { botFailures, verifyBotToken } from '../bots/auth';
import { clientIp } from '../lib/client-ip';
import { botRooms, connectBotSocket } from '../bots/gateway';
import { toPublicUser } from '../lib/serializers';

/**
 * Turns a handler failure into an ack. Unexpected ones are logged with the event name and,
 * for Prisma errors, the error code and target (P2025 = row gone, P2002 = unique clash, …),
 * so a one-off failure in the logs says what failed without a stack trace to decode.
 */
export function toAckError(err: unknown, event: string) {
  if (err instanceof HttpError) return { ok: false as const, error: err.code, message: err.message };
  const e = err as { name?: unknown; code?: unknown; meta?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : undefined;
  const detail = code ? ` ${String(e?.name ?? 'Error')} ${code}${e?.meta ? ` ${JSON.stringify(e.meta)}` : ''}` : '';
  console.error(`[socket] unexpected error in ${event}:${detail}`, err);
  return { ok: false as const, error: 'internal', message: 'Something went wrong' };
}

/** Per-socket limits: realtime events bypass the HTTP rate limiter. */
const MAX_EVENTS_PER_SECOND = 50;
const ENTER_MAX = 10;
const ENTER_WINDOW_MS = 10_000;
const TYPING_INTERVAL_MS = 2_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createRealtime(httpServer: HttpServer) {
  const io: IO = new Server(httpServer, {
    cors: { origin: (origin, cb) => cb(null, corsOriginAllowed(origin)), credentials: true },
    // WebSocket upgrades aren't covered by CORS: refuse other websites outright.
    allowRequest: (req, cb) => {
      const origin = normalizeOrigin(req.headers.origin);
      const bad = !!origin && origin !== 'null' && !isAllowedOrigin(origin);
      if (bad && !enforceClientCheck()) console.warn(`[socket] foreign origin ${origin} (log only)`);
      cb(bad && enforceClientCheck() ? 'bad_origin' : null, !(bad && enforceClientCheck()));
    },
    pingInterval: 10_000,
    pingTimeout: 15_000,
    maxHttpBufferSize: 64 * 1024,
  });
  const hub = new SessionHub(io);

  io.use(async (socket, next) => {
    try {
      const verdict = checkClient(socket.handshake.headers.origin, socket.handshake.auth?.client);
      if (!verdict.ok && verdict.always) return next(new Error(verdict.code));
      // Bot connections authenticate with a bot token only (and people never with one).
      if (verdict.ok && verdict.bot) {
        // Wrong tokens count against the IP, like on REST: each guess costs a database read.
        const ip = clientIp(socket.request.socket.remoteAddress, socket.handshake.headers['x-forwarded-for']);
        if (botFailures.blocked(ip)) return next(new Error('rate_limited'));
        const raw = socket.handshake.auth?.token;
        const ctx = typeof raw === 'string' ? await verifyBotToken(raw.trim()) : null;
        if (!ctx?.bot) {
          botFailures.hit(ip);
          return next(new Error('unauthorized'));
        }
        // Each connection costs a full access scan: at most BOT_CONNECTS_PER_MINUTE per bot.
        if (!botConnectAllowed(ctx.userId)) return next(new Error('rate_limited'));
        socket.data.userId = ctx.userId;
        socket.data.deviceHash = ctx.deviceHash;
        socket.data.sessions = new Set();
        socket.data.notifyLocally = false;
        socket.data.bot = { ownerId: ctx.bot.ownerId };
        return next();
      }
      if (!verdict.ok) {
        if (enforceClientCheck()) return next(new Error(verdict.code));
        console.warn(`[socket] client check failed: ${verdict.code} (log only)`);
      }
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string') throw new Error('missing token');
      const ctx = await verifyAccessToken(token);
      await assertUserActive(ctx.userId, ctx.issuedAt);
      socket.data.userId = ctx.userId;
      socket.data.deviceHash = ctx.deviceHash;
      socket.data.sessions = new Set();
      socket.data.notifyLocally = true;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  const MAX_SOCKETS_PER_USER = 10;
  io.on('connection', async (socket) => {
    if (socket.data.bot) return onBotConnection(io, socket);
    const { userId } = socket.data;
    if ((await io.in(rooms.user(userId)).fetchSockets()).length >= MAX_SOCKETS_PER_USER) {
      socket.disconnect(true);
      return;
    }
    // Simple per-socket token bucket for event flooding.
    let tokens = 20;
    let last = Date.now();
    const allow = () => {
      const now = Date.now();
      tokens = Math.min(20, tokens + ((now - last) / 1000) * 5);
      last = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    };
    socket.join(rooms.user(userId));

    // Flood guard: a client sending more than MAX_EVENTS_PER_SECOND is cut off.
    let windowStart = Date.now();
    let eventsInWindow = 0;
    socket.use((_packet, next) => {
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        eventsInWindow = 0;
      }
      if (++eventsInWindow > MAX_EVENTS_PER_SECOND) {
        socket.disconnect(true);
        return;
      }
      next();
    });
    const enterTimes: number[] = [];
    const lastTyping = new Map<string, number>();
    prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } }).catch(() => {});

    socket.on('session:enter', async (sessionId, ack) => {
      if (typeof ack !== 'function') return;
      if (!allow()) return ack({ ok: false, error: 'rate_limited', message: 'Slow down' });
      try {
        const now = Date.now();
        while (enterTimes.length && now - enterTimes[0] > ENTER_WINDOW_MS) enterTimes.shift();
        if (enterTimes.length >= ENTER_MAX) throw new HttpError(429, 'rate_limited', 'Too many attempts, slow down');
        enterTimes.push(now);
        if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) throw new HttpError(400, 'bad_request', 'sessionId required');
        ack({ ok: true, data: await hub.enter(sessionId, userId, socket.data.deviceHash, socket.id) });
      } catch (err) {
        ack(toAckError(err, 'session:enter'));
      }
    });

    socket.on('session:exit', async (sessionId, ack) => {
      if (!allow()) return ack?.({ ok: false, error: 'rate_limited', message: 'Slow down' });
      try {
        // Only real session ids reach the hub (anything else would end up in database filters).
        // hub.leave itself ignores users who aren't present, atomically, so this can't close a session.
        if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) throw new HttpError(400, 'bad_request', 'sessionId required');
        await hub.leave(sessionId, userId);
        ack?.({ ok: true, data: null });
      } catch (err) {
        ack?.(toAckError(err, 'session:exit'));
      }
    });

    socket.on('client:state', (p) => {
      if (p && typeof p.notifyLocally === 'boolean') socket.data.notifyLocally = p.notifyLocally;
    });
    // My own mute / deafen, shown to the whole session next to my name in the voice channel.
    socket.on('voice:self', async (p) => {
      if (!p || typeof p.channelId !== 'string' || typeof p.muted !== 'boolean' || typeof p.deafened !== 'boolean' || !allow()) return;
      try {
        const channel = await prisma.channel.findUnique({ where: { id: p.channelId }, select: { sessionId: true, type: true } });
        if (!channel || channel.type !== 'VOICE') return;
        // Only members of that session (LiveKit's join webhook may not have arrived yet, so no occupancy check;
        // the icons only show next to people who are in the channel, and leaving clears them).
        if (!(await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId: channel.sessionId, userId } }, select: { userId: true } }))) return;
        await hub.setVoiceFlags(channel.sessionId, p.channelId, userId, { muted: p.muted, deafened: p.deafened });
      } catch (e) {
        console.error('[socket] voice:self', e);
      }
    });
    socket.on('typing', (channelId) => {
      if (typeof channelId !== 'string' || !allow()) return;
      const now = Date.now();
      if (now - (lastTyping.get(channelId) ?? 0) < TYPING_INTERVAL_MS) return;
      lastTyping.set(channelId, now);
      if (lastTyping.size > 200) lastTyping.clear();
      const room = rooms.channel(channelId);
      if (socket.rooms.has(room)) socket.to(room).emit('typing', { channelId, userId });
    });

    socket.on('disconnect', async () => {
      // Offline time (guest expiry) counts from the moment the last connection closes.
      const remaining = await io.in(rooms.user(userId)).fetchSockets().catch(() => []);
      if (!remaining.length) prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } }).catch(() => {});
      for (const sessionId of socket.data.sessions) {
        hub.socketGone(sessionId, userId, socket.id).catch((e) => console.error('[socket] socketGone', e));
      }
    });
  });

  return { io, hub };
}

const MAX_SOCKETS_PER_BOT = 2;
const BOT_CONNECTS_PER_MINUTE = 10;
const botConnects = new Map<string, number[]>();
function botConnectAllowed(botId: string) {
  const now = Date.now();
  const recent = (botConnects.get(botId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= BOT_CONNECTS_PER_MINUTE) return false;
  recent.push(now);
  if (botConnects.size > 10_000) botConnects.clear();
  botConnects.set(botId, recent);
  return true;
}
const BOT_MAX_EVENTS_PER_SECOND = 20;

/**
 * A bot connection: receive-only. It joins only bot rooms (bots/gateway.ts), so none of the
 * people's broadcasts reach it, and it has no event handlers: anything it sends is dropped, and
 * a flood disconnects it.
 */
async function onBotConnection(io: IO, socket: Parameters<Parameters<IO['on']>[1]>[0]) {
  const botId = socket.data.userId;
  let windowStart = Date.now();
  let events = 0;
  socket.use(() => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      events = 0;
    }
    if (++events > BOT_MAX_EVENTS_PER_SECOND) socket.disconnect(true);
    // never next(): bots can't call people's events
  });
  try {
    // Join first, then count: two connections arriving together can't both slip under the limit.
    socket.join(botRooms.bot(botId));
    if ((await io.in(botRooms.bot(botId)).fetchSockets()).length > MAX_SOCKETS_PER_BOT) {
      socket.emit('bot:error', { error: 'too_many_connections', message: `At most ${MAX_SOCKETS_PER_BOT} connections per bot` });
      socket.disconnect(true);
      return;
    }
    const user = await prisma.user.findUnique({ where: { id: botId } });
    if (!user || user.deletedAt) return void socket.disconnect(true);
    const sessions = await connectBotSocket(socket, botId);
    if (socket.connected) socket.emit('bot:ready', { user: toPublicUser(user), sessions });
  } catch (err) {
    console.error('[socket] bot connect', err);
    socket.disconnect(true);
  }
}
