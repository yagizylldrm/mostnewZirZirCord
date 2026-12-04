import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  type BotCommandDTO,
  type BotCommandOptionDTO,
  type CommandInvocation,
  type SessionCommandDTO,
  interactionRespondSchema,
  invokeCommandSchema,
  setBotCommandsSchema,
} from '@zirzircord/shared';
import { prisma } from '../lib/db';
import { redis } from '../lib/redis';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { toPublicUser } from '../lib/serializers';
import { assertNotTimedOut } from '../lib/spam';
import { requireChannelAccess, requireMember } from '../sessions/access';
import { rooms } from '../sessions/hub';
import { postTextMessage } from '../messages/routes';
import { botScopesIn } from './access';
import { botRooms, botSessionAccess } from './gateway';
import { audit } from '../lib/audit';

/** How long a bot may answer an invocation, and how many answers it may give. */
const INTERACTION_TTL_S = 15 * 60;
const MAX_RESPONSES = 5;
const ixKey = (id: string) => `ix:${id}`;

interface StoredInteraction {
  botId: string;
  sessionId: string;
  channelId: string;
  userId: string;
  responses: number;
}

const toCommandDTO = (c: { name: string; description: string; options: unknown }): BotCommandDTO => ({
  name: c.name,
  description: c.description,
  options: (Array.isArray(c.options) ? c.options : []) as BotCommandOptionDTO[],
});

/**
 * Checks invocation values against the command: every value has the declared type, required
 * ones are present, nothing unknown. `user` values must be members of the session.
 */
export async function validateOptions(sessionId: string, options: BotCommandOptionDTO[], values: Record<string, string | number | boolean>) {
  const known = new Map(options.map((o) => [o.name, o]));
  for (const k of Object.keys(values)) if (!known.has(k)) throw badRequest(`Unknown option "${k}"`, 'bad_option');
  // No prototype: option names like "constructor" are plain keys here.
  const out: Record<string, string | number | boolean> = Object.create(null);
  for (const o of options) {
    const v = Object.hasOwn(values, o.name) ? values[o.name] : undefined;
    if (v === undefined || v === '') {
      if (o.required) throw badRequest(`"${o.name}" is required`, 'bad_option');
      continue;
    }
    if (o.type === 'string') {
      if (typeof v !== 'string') throw badRequest(`"${o.name}" must be text`, 'bad_option');
      out[o.name] = v;
    } else if (o.type === 'integer') {
      const n = typeof v === 'string' && /^-?\d{1,15}$/.test(v.trim()) ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw badRequest(`"${o.name}" must be a whole number`, 'bad_option');
      out[o.name] = n;
    } else if (o.type === 'boolean') {
      const b = v === 'true' ? true : v === 'false' ? false : v;
      if (typeof b !== 'boolean') throw badRequest(`"${o.name}" must be true or false`, 'bad_option');
      out[o.name] = b;
    } else {
      const id = typeof v === 'string' ? v.trim() : '';
      if (!z.string().uuid().safeParse(id).success) throw badRequest(`"${o.name}" must be a member`, 'bad_option');
      const m = await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId, userId: id } }, select: { userId: true } });
      if (!m) throw badRequest(`"${o.name}" must be a member of this session`, 'bad_option');
      out[o.name] = id;
    }
  }
  return out;
}

export async function botCommandRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };
  const botsOnly = (req: { auth: { kind: string } }) => {
    if (req.auth.kind !== 'bot') throw forbidden('Bots only', 'bots_only');
  };
  const peopleOnly = (req: { auth: { kind: string } }) => {
    if (req.auth.kind !== 'user') throw forbidden('Only people can run commands', 'bot_forbidden');
  };

  // ------------------------------------------------------------- the bot registers its commands

  app.get('/bots/@me/commands', { ...auth, config: { bot: true } }, async (req) => {
    botsOnly(req);
    const rows = await prisma.botCommand.findMany({ where: { botId: req.auth.userId }, orderBy: { name: 'asc' } });
    return { commands: rows.map(toCommandDTO) };
  });

  app.put('/bots/@me/commands', { ...auth, config: { bot: true, rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    botsOnly(req);
    const { commands } = setBotCommandsSchema.parse(req.body);
    const botId = req.auth.userId;
    // Under the bot's row lock: concurrent replacements run one after the other (never merged).
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Bot" WHERE "userId" = ${botId}::uuid FOR UPDATE`;
      await tx.botCommand.deleteMany({ where: { botId } });
      await tx.botCommand.createMany({ data: commands.map((c) => ({ botId, name: c.name, description: c.description, options: c.options })) });
    });
    await audit({ actorId: botId, action: 'bot.commands_set', targetId: botId, meta: { names: commands.map((c) => c.name) } });
    return { commands: commands.map(toCommandDTO) };
  });

  // ------------------------------------------------------------- people see and run them

  /** Commands of the bots that can currently work in this session. */
  app.get('/sessions/:id/commands', auth, async (req) => {
    peopleOnly(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await requireMember(id, req.auth.userId);
    const bots = await prisma.sessionBot.findMany({ where: { sessionId: id, status: 'APPROVED' }, select: { botId: true, disabledCommands: true } });
    const off = new Map(bots.map((b) => [b.botId, new Set(b.disabledCommands)]));
    const usable = (await Promise.all(bots.map(async (b) => ((await botSessionAccess(b.botId, id)) ? b.botId : null)))).filter((x): x is string => !!x);
    if (!usable.length) return { commands: [] };
    const rows = await prisma.botCommand.findMany({ where: { botId: { in: usable } }, include: { bot: { include: { user: true } } }, orderBy: [{ name: 'asc' }] });
    // Commands a manager turned off here aren't offered.
    const commands: SessionCommandDTO[] = rows.filter((r) => !off.get(r.botId)?.has(r.name)).map((r) => ({ ...toCommandDTO(r), bot: toPublicUser(r.bot.user) }));
    return { commands };
  });

  app.post('/channels/:id/commands', { ...auth, config: { rateLimit: { max: 20, timeWindow: '10 seconds' } } }, async (req) => {
    peopleOnly(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = invokeCommandSchema.parse(req.body);
    const access = await requireChannelAccess(id, req.auth.userId);
    const { channel, session, member } = access;
    if (channel.type !== 'TEXT') throw badRequest('Not a text channel');
    if (session.state !== 'ACTIVE') throw forbidden('Session is not active');
    assertNotTimedOut(member);

    // The bot must be able to work here right now and see this channel.
    const botAccess = await botSessionAccess(body.botId, session.id);
    if (!botAccess || !botAccess.channels.some((c) => c.id === id)) throw notFound('Command');
    const cmd = await prisma.botCommand.findUnique({ where: { botId_name: { botId: body.botId, name: body.name } } });
    const sb = await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: session.id, botId: body.botId } }, select: { disabledCommands: true } });
    if (!cmd || sb?.disabledCommands.includes(body.name)) throw notFound('Command');
    const options = await validateOptions(session.id, toCommandDTO(cmd).options, body.options);
    if (!(await app.io.in(botRooms.bot(body.botId)).fetchSockets()).length) throw conflict('That bot is offline', 'bot_offline');

    const interactionId = randomUUID();
    const stored: StoredInteraction = { botId: body.botId, sessionId: session.id, channelId: id, userId: req.auth.userId, responses: 0 };
    await redis.set(ixKey(interactionId), JSON.stringify(stored), 'EX', INTERACTION_TTL_S);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.auth.userId } });
    const invocation: CommandInvocation = {
      interactionId,
      sessionId: session.id,
      channelId: id,
      user: toPublicUser(user),
      name: body.name,
      options,
      expiresAt: new Date(Date.now() + INTERACTION_TTL_S * 1000).toISOString(),
    };
    app.io.to(botRooms.bot(body.botId)).emit('command:invoke', invocation);
    return { interactionId };
  });

  // ------------------------------------------------------------- the bot answers

  app.post('/interactions/:id/respond', { ...auth, config: { bot: true, rateLimit: { max: 30, timeWindow: '10 seconds' } } }, async (req) => {
    botsOnly(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = interactionRespondSchema.parse(req.body);
    const raw = await redis.get(ixKey(id));
    const ix = raw ? (JSON.parse(raw) as StoredInteraction) : null;
    // Another bot's interaction looks exactly like an expired one.
    if (!ix || ix.botId !== req.auth.userId) throw notFound('Interaction');
    const count = await redis.eval(
      `local v = redis.call('GET', KEYS[1]); if not v then return -1 end
       local o = cjson.decode(v); o.responses = o.responses + 1
       if o.responses > tonumber(ARGV[1]) then return -2 end
       redis.call('SET', KEYS[1], cjson.encode(o), 'KEEPTTL'); return o.responses`,
      1,
      ixKey(id),
      String(MAX_RESPONSES),
    );
    if (count === -1) throw notFound('Interaction');
    if (count === -2) throw conflict(`At most ${MAX_RESPONSES} answers per command`, 'too_many_responses');

    // Access is checked again now: it may have changed since the command was run.
    const botAccess = await botSessionAccess(ix.botId, ix.sessionId);
    if (!botAccess || !botAccess.channels.some((c) => c.id === ix.channelId)) throw forbidden("This bot can't answer here anymore", 'bot_scope');
    const bot = await prisma.user.findUniqueOrThrow({ where: { id: ix.botId } });

    if (body.ephemeral) {
      // The caller must still be allowed to see this channel (not removed, banned or channel-banned since).
      const caller = await requireChannelAccess(ix.channelId, ix.userId).catch(() => null);
      if (!caller) throw forbidden('The person who ran this command can no longer see this channel', 'caller_gone');
      // A timed-out bot can't answer at all, privately either.
      assertNotTimedOut((await requireChannelAccess(ix.channelId, ix.botId)).member);
      app.io.to(rooms.user(ix.userId)).emit('command:response', { interactionId: id, channelId: ix.channelId, bot: toPublicUser(bot), content: body.content });
      return { ok: true };
    }
    if (!(await botScopesIn(req.auth, ix.sessionId)).has('messages.write')) throw forbidden('Answering in the channel needs messages.write (or answer ephemerally)', 'bot_scope');
    const access = await requireChannelAccess(ix.channelId, ix.botId);
    const message = await postTextMessage(app, { access, authorId: ix.botId, content: body.content });
    return { message };
  });
}
