import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma, Session } from '@prisma/client';
import {
  BOT_INVITE_DAYS,
  BOT_INVITE_RE,
  type BotInviteDTO,
  type BotInviteInfo,
  MAX_BOT_INVITES,
  installBotSchema,
  sessionBotSettingsSchema,
  type BotDTO,
  type SessionBotDTO,
  MAX_BOTS_PER_USER,
  can,
  createBotSchema,
  generatePublicId,
  grantBotSchema,
  updateBotSchema,
} from '@zirzircord/shared';
import { withUserAuthLock } from '../auth/tokens';
import { env } from '../env';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { memberInclude, toMemberDTO, toPublicUser } from '../lib/serializers';
import { clearAccessCache, requireMember } from '../sessions/access';
import { rooms } from '../sessions/hub';
import { deleteUserAccount } from '../users/deletion';
import { forgetBot, hashBotToken, newBotToken } from './auth';
import { randomBytes } from 'node:crypto';
import { botAccessAll, botRooms, refreshBotAccess } from './gateway';
import { requireBotScope } from './access';
import { kickFromSessionVoice } from '../voice/livekit';

const botInclude = { user: true, token: { select: { last4: true } } } as const;
type BotRow = Awaited<ReturnType<typeof loadOwnBot>>;

function toBotDTO(b: NonNullable<BotRow>): BotDTO {
  return {
    user: toPublicUser(b.user),
    ownerId: b.ownerId,
    description: b.description,
    scopes: b.scopes,
    tokenLast4: b.token?.last4 ?? null,
    createdAt: b.createdAt.toISOString(),
  };
}

async function loadOwnBot(ownerId: string, botId: string) {
  return prisma.bot.findFirst({ where: { userId: botId, ownerId, user: { deletedAt: null } }, include: botInclude });
}

const botParam = z.object({ id: z.string().uuid() });
const sessionBotParam = z.object({ id: z.string().uuid(), botId: z.string().uuid() });

/**
 * A bot asking to join a session with its code. Allowed only when the session allows bots,
 * the bot's owner is a member and not banned there, and the bot isn't banned. With approval
 * required it waits as PENDING; otherwise it gets the scopes it requested right away.
 */
export async function joinSessionAsBot(app: FastifyInstance, session: Session, botId: string, owner: { ownerId: string; scopes: string[] }) {
  if (!session.allowBots) throw forbidden('This session does not allow bots', 'bots_not_allowed');
  const approved = !session.requireBotApproval;
  // Checked and written under the (session, owner) lock that owner cleanup also takes, so a
  // ban, kick or leave of the owner can't slip between the checks and the insert.
  const result = await withBotOwnerLock(session.id, owner.ownerId, async (tx) => {
    const banned = await tx.sessionBan.findFirst({ where: { sessionId: session.id, userId: { in: [owner.ownerId, botId] } }, select: { id: true } });
    if (banned) throw forbidden('This bot or its owner is banned from this session', 'banned');
    const ownerMember = await tx.sessionMember.findUnique({ where: { sessionId_userId: { sessionId: session.id, userId: owner.ownerId } }, select: { userId: true } });
    if (!ownerMember) throw forbidden("The bot's owner must be a member of this session", 'owner_not_member');
    const existing = await tx.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: session.id, botId } } });
    if (existing) {
      // The owner may have asked for more (or less) since: the request follows the bot's scopes,
      // grants never grow on their own.
      const requested = owner.scopes;
      if (existing.requestedScopes.join() !== requested.join()) {
        await tx.sessionBot.update({
          where: { sessionId_botId: { sessionId: session.id, botId } },
          data: { requestedScopes: requested, grantedScopes: existing.grantedScopes.filter((g) => requested.includes(g)) },
        });
      }
      return { status: existing.status === 'APPROVED' ? ('joined' as const) : ('pending' as const), created: false };
    }
    await tx.sessionBot.create({
      data: { sessionId: session.id, botId, status: approved ? 'APPROVED' : 'PENDING', requestedScopes: owner.scopes, grantedScopes: approved ? owner.scopes : [] },
    });
    if (approved) await tx.sessionMember.create({ data: { sessionId: session.id, userId: botId } });
    return { status: approved ? ('joined' as const) : ('pending' as const), created: true };
  });
  if (!result.created) return { status: result.status };
  await audit({ sessionId: session.id, actorId: botId, action: approved ? 'bot.joined' : 'bot.requested', targetId: botId, meta: { scopes: owner.scopes } });
  if (approved) {
    await emitMember(app, session.id, botId);
    await refreshBotAccess(app.io, session.id, botId);
  }
  return { status: result.status };
}

/** Serialises a bot joining with the cleanup of its owner's bots in one session. */
async function withBotOwnerLock<T>(sessionId: string, ownerId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`botowner:${sessionId}:${ownerId}`}))`;
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}

async function emitMember(app: FastifyInstance, sessionId: string, userId: string) {
  const m = await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId, userId } }, include: memberInclude });
  if (m) app.io.to([rooms.session(sessionId), botRooms.members(sessionId)]).emit('member:upsert', { sessionId, member: toMemberDTO(m) });
}

/** Takes a bot out of a session (its membership and its approval). Never touches a person. */
export async function removeBotFromSession(app: FastifyInstance, sessionId: string, botId: string, opts: { keepInstalled?: boolean } = {}) {
  const bot = await prisma.bot.findUnique({ where: { userId: botId }, select: { ownerId: true } });
  if (!bot) return false; // only bots; a person's membership is never touched here
  // Same lock as joining: a join that already checked bans can't insert after this removal.
  const had = await withBotOwnerLock(sessionId, bot.ownerId, async (tx) => {
    // Checked here, under the lock: a manager may have installed it in the meantime.
    if (opts.keepInstalled && (await tx.sessionBot.findUnique({ where: { sessionId_botId: { sessionId, botId } }, select: { installedById: true } }))?.installedById) return false;
    const sb = await tx.sessionBot.deleteMany({ where: { sessionId, botId } });
    const m = await tx.sessionMember.deleteMany({ where: { sessionId, userId: botId } });
    return sb.count + m.count > 0;
  });
  // Rooms are recomputed even when there was nothing to delete: a repeated removal repairs
  // a refresh that failed before.
  await refreshBotAccess(app.io, sessionId, botId);
  if (!had) return false;
  clearAccessCache();
  app.io.to([rooms.session(sessionId), botRooms.members(sessionId)]).emit('member:removed', { sessionId, userId: botId });
  return true;
}

/**
 * When a person is banned from, kicked from or leaves a session, their bots go too. Call it
 * after the person's membership is gone (or the ban is written): under the same lock as
 * joins, so a join either finished before (and is removed here) or sees the change and fails.
 */
export async function removeOwnersBotsFromSession(app: FastifyInstance, sessionId: string, ownerId: string, opts: { includeInstalled?: boolean } = {}) {
  // Leaving only takes the bots that came in through the owner; banning the owner takes all.
  const where = { sessionId, bot: { ownerId }, ...(opts.includeInstalled ? {} : { installedById: null }) };
  const bots = await withBotOwnerLock(sessionId, ownerId, (tx) => tx.sessionBot.findMany({ where, select: { botId: true } }));
  for (const b of bots) {
    if (!(await removeBotFromSession(app, sessionId, b.botId, { keepInstalled: !opts.includeInstalled }))) continue;
    await audit({ sessionId, action: 'bot.removed_with_owner', targetId: b.botId, meta: { ownerId } });
  }
}

export async function botRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };
  const requireBotsEnabled = () => {
    if (!env.BOTS_ENABLED) throw forbidden('Bots are not enabled on this server', 'bots_disabled');
  };
  const requirePerson = (req: { auth: { kind: string } }) => {
    if (req.auth.kind !== 'user') throw forbidden('Only people can manage bots', 'bot_forbidden');
  };

  // ------------------------------------------------------------- owner

  app.get('/me/bots', auth, async (req) => {
    requirePerson(req);
    const bots = await prisma.bot.findMany({ where: { ownerId: req.auth.userId, user: { deletedAt: null } }, include: botInclude, orderBy: { createdAt: 'asc' } });
    return { bots: bots.map(toBotDTO) };
  });

  app.post('/me/bots', { ...auth, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    requirePerson(req);
    requireBotsEnabled();
    const body = createBotSchema.parse(req.body);
    const ownerId = req.auth.userId;
    const token = newBotToken();
    // Under the owner's row lock: concurrent requests can't get past the limit.
    const botId = await withUserAuthLock(ownerId, async (tx) => {
      const owner = await tx.user.findUniqueOrThrow({ where: { id: ownerId }, select: { isGuest: true, isBot: true, deletedAt: true } });
      if (owner.isGuest || owner.isBot || owner.deletedAt) throw forbidden('Create an account to make bots', 'account_required');
      const count = await tx.bot.count({ where: { ownerId, user: { deletedAt: null } } });
      if (count >= MAX_BOTS_PER_USER) throw conflict(`You can have at most ${MAX_BOTS_PER_USER} bots`, 'bot_limit');
      const user = await tx.user.create({ data: { displayName: body.displayName, publicId: generatePublicId(), isGuest: false, isBot: true } });
      await tx.bot.create({ data: { userId: user.id, ownerId, description: body.description, scopes: body.scopes } });
      await tx.botToken.create({ data: { botId: user.id, tokenHash: hashBotToken(token), last4: token.slice(-4) } });
      await audit({ actorId: ownerId, action: 'bot.created', targetId: user.id, meta: { scopes: body.scopes } }, tx);
      return user.id;
    });
    const bot = await loadOwnBot(ownerId, botId);
    return { bot: toBotDTO(bot!), token };
  });

  app.patch('/me/bots/:id', auth, async (req) => {
    requirePerson(req);
    const { id } = botParam.parse(req.params);
    const body = updateBotSchema.parse(req.body);
    const bot = await loadOwnBot(req.auth.userId, id);
    if (!bot) throw notFound('Bot');
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Bot" WHERE "userId" = ${id}::uuid FOR UPDATE`; // serialised with installs
      if (body.displayName !== undefined) await tx.user.update({ where: { id }, data: { displayName: body.displayName } });
      // Scopes the owner adds never extend what sessions already granted (effective = requested ∩ granted).
      await tx.bot.update({ where: { userId: id }, data: { description: body.description, scopes: body.scopes } });
      if (body.scopes) {
        // Sessions see the new request; grants shrink with it, additions wait for a manager.
        // One statement against the current rows: a grant changed meanwhile is never overwritten.
        await tx.$executeRaw`
          UPDATE "SessionBot"
             SET "requestedScopes" = ${body.scopes}::text[],
                 "grantedScopes" = ARRAY(SELECT g FROM unnest("grantedScopes") AS g WHERE g = ANY(${body.scopes}::text[]))
           WHERE "botId" = ${id}::uuid`;
      }
    });
    forgetBot(id);
    if (body.scopes) {
      await audit({ actorId: req.auth.userId, action: 'bot.scopes_changed', targetId: id, meta: { scopes: body.scopes } });
      const rows = await prisma.sessionBot.findMany({ where: { botId: id }, select: { sessionId: true } });
      for (const r of rows) await refreshBotAccess(app.io, r.sessionId, id);
    }
    return { bot: toBotDTO((await loadOwnBot(req.auth.userId, id))!) };
  });

  /** New token; the old one stops working at once. */
  app.post('/me/bots/:id/token', { ...auth, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    requirePerson(req);
    requireBotsEnabled();
    const { id } = botParam.parse(req.params);
    const bot = await loadOwnBot(req.auth.userId, id);
    if (!bot) throw notFound('Bot');
    const token = newBotToken();
    await prisma.$transaction(async (tx) => {
      await tx.botToken.deleteMany({ where: { botId: id } });
      await tx.botToken.create({ data: { botId: id, tokenHash: hashBotToken(token), last4: token.slice(-4) } });
    });
    forgetBot(id);
    app.io.in([rooms.user(id), botRooms.bot(id)]).disconnectSockets(true);
    // Voice too: a connected participant would otherwise stay with the old credentials.
    const voiceSessions = await prisma.sessionBot.findMany({ where: { botId: id }, select: { sessionId: true } });
    await Promise.all(voiceSessions.map((v) => kickFromSessionVoice(v.sessionId, id)));
    await audit({ actorId: req.auth.userId, action: 'bot.token_rotated', targetId: id });
    return { bot: toBotDTO((await loadOwnBot(req.auth.userId, id))!), token };
  });

  app.delete('/me/bots/:id', auth, async (req) => {
    requirePerson(req);
    const { id } = botParam.parse(req.params);
    const bot = await loadOwnBot(req.auth.userId, id);
    if (!bot) throw notFound('Bot');
    app.io.in(botRooms.bot(id)).disconnectSockets(true); // live connections first, before anything that can fail
    await prisma.botToken.deleteMany({ where: { botId: id } }); // then the token, before the slower cleanup
    forgetBot(id);
    await deleteUserAccount(app, id);
    await audit({ actorId: req.auth.userId, action: 'bot.deleted', targetId: id });
    return { ok: true };
  });

  // ------------------------------------------------------------- the bot itself

  app.get('/bots/@me', { ...auth, config: { bot: true } }, async (req) => {
    if (req.auth.kind !== 'bot') throw forbidden('Bots only', 'bots_only');
    const bot = await prisma.bot.findUniqueOrThrow({ where: { userId: req.auth.userId }, include: botInclude });
    const sessions = await prisma.sessionBot.findMany({ where: { botId: req.auth.userId }, include: { session: { select: { id: true, name: true, allowBots: true } } } });
    return {
      bot: toBotDTO(bot),
      sessions: sessions.map((s) => ({ id: s.session.id, name: s.session.name, status: s.status, grantedScopes: s.session.allowBots ? s.grantedScopes.filter((g) => bot.scopes.includes(g)) : [] })),
    };
  });

  /** Every session this bot can see right now, with its scopes and channels (same as `bot:ready`). */
  app.get('/bots/@me/sessions', { ...auth, config: { bot: true } }, async (req) => {
    if (req.auth.kind !== 'bot') throw forbidden('Bots only', 'bots_only');
    return { sessions: await botAccessAll(req.auth.userId) };
  });

  /** Member list for bots with `members.read`. */
  app.get('/sessions/:id/members', { ...auth, config: { bot: true } }, async (req) => {
    const { id } = botParam.parse(req.params);
    await requireMember(id, req.auth.userId);
    await requireBotScope(req.auth, id, 'members.read');
    const members = await prisma.sessionMember.findMany({ where: { sessionId: id }, include: memberInclude, orderBy: { firstVisitedAt: 'asc' } });
    return { members: members.map(toMemberDTO) };
  });

  // ------------------------------------------------------------- session managers

  async function requireBotManager(sessionId: string, userId: string) {
    const m = await requireMember(sessionId, userId);
    if (!can(m.actor, 'session.manageBots')) throw forbidden();
    return m;
  }

  app.get('/sessions/:id/bots', auth, async (req) => {
    requirePerson(req);
    const { id } = botParam.parse(req.params);
    await requireBotManager(id, req.auth.userId);
    const rows = await prisma.sessionBot.findMany({
      where: { sessionId: id },
      include: { bot: { include: { user: true, commands: { orderBy: { name: 'asc' } } } } },
      orderBy: { createdAt: 'asc' },
    });
    const members = await prisma.sessionMember.findMany({ where: { sessionId: id, userId: { in: rows.map((r) => r.botId) } }, select: { userId: true, nickname: true } });
    const nick = new Map(members.map((m) => [m.userId, m.nickname]));
    const bots: SessionBotDTO[] = rows.map((r) => ({
      bot: toPublicUser(r.bot.user),
      ownerId: r.bot.ownerId,
      status: r.status,
      requestedScopes: r.requestedScopes,
      grantedScopes: r.grantedScopes,
      createdAt: r.createdAt.toISOString(),
      installed: !!r.installedById,
      disabledCommands: r.disabledCommands,
      commands: r.bot.commands.map((c) => ({ name: c.name, description: c.description, options: (Array.isArray(c.options) ? c.options : []) as never })),
      nickname: nick.get(r.botId) ?? null,
    }));
    return { bots };
  });

  /** Approve a waiting bot (or change what an approved one may do): grant a subset of what it asked for. */
  app.post('/sessions/:id/bots/:botId/grant', auth, async (req) => {
    requirePerson(req);
    const { id, botId } = sessionBotParam.parse(req.params);
    const { scopes } = grantBotSchema.parse(req.body);
    await requireBotManager(id, req.auth.userId);
    const sb = await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: id, botId } } });
    if (!sb) throw notFound('Bot');
    const outside = scopes.filter((s) => !sb.requestedScopes.includes(s));
    if (outside.length) throw badRequest(`Only scopes the bot asked for can be granted (not ${outside.join(', ')})`, 'scope_not_requested');
    const joinsNow = sb.status === 'PENDING';
    await prisma.$transaction(async (tx) => {
      // Written only if the request still covers these scopes (the owner may have narrowed it).
      const done = await tx.sessionBot.updateMany({
        where: { sessionId: id, botId, requestedScopes: { hasEvery: scopes } },
        data: { status: 'APPROVED', grantedScopes: scopes, approvedById: req.auth.userId },
      });
      if (!done.count) throw conflict('The bot changed what it asks for; reload and try again', 'scope_changed');
      if (joinsNow) await tx.sessionMember.upsert({ where: { sessionId_userId: { sessionId: id, userId: botId } }, create: { sessionId: id, userId: botId }, update: {} });
    });
    clearAccessCache();
    await audit({ sessionId: id, actorId: req.auth.userId, action: joinsNow ? 'bot.approved' : 'bot.scopes_granted', targetId: botId, meta: { scopes } });
    if (joinsNow) await emitMember(app, id, botId);
    await refreshBotAccess(app.io, id, botId);
    return { ok: true };
  });

  app.delete('/sessions/:id/bots/:botId', auth, async (req) => {
    requirePerson(req);
    const { id, botId } = sessionBotParam.parse(req.params);
    await requireBotManager(id, req.auth.userId);
    if (!(await removeBotFromSession(app, id, botId))) throw notFound('Bot');
    await audit({ sessionId: id, actorId: req.auth.userId, action: 'bot.removed', targetId: botId });
    return { ok: true };
  });

  // ------------------------------------------------------------- invites (owner) and installs (managers)

  app.get('/me/bots/:id/invites', auth, async (req) => {
    requirePerson(req);
    const { id } = botParam.parse(req.params);
    if (!(await loadOwnBot(req.auth.userId, id))) throw notFound('Bot');
    const rows = await prisma.botInvite.findMany({ where: { botId: id, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } });
    const invites: BotInviteDTO[] = rows.map((r) => ({ id: r.id, codeLast4: r.codeLast4, expiresAt: r.expiresAt.toISOString(), createdAt: r.createdAt.toISOString() }));
    return { invites };
  });

  /** A new invite code (shown once) that session managers can use to install this bot. */
  app.post('/me/bots/:id/invites', { ...auth, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req) => {
    requirePerson(req);
    requireBotsEnabled();
    const { id } = botParam.parse(req.params);
    if (!(await loadOwnBot(req.auth.userId, id))) throw notFound('Bot');
    const code = `zzi_${randomBytes(24).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + BOT_INVITE_DAYS * 86_400_000);
    const invite = await withUserAuthLock(req.auth.userId, async (tx) => {
      await tx.botInvite.deleteMany({ where: { botId: id, expiresAt: { lte: new Date() } } });
      if ((await tx.botInvite.count({ where: { botId: id } })) >= MAX_BOT_INVITES) throw conflict(`At most ${MAX_BOT_INVITES} open invites per bot`, 'invite_limit');
      return tx.botInvite.create({ data: { botId: id, codeHash: hashBotToken(code), codeLast4: code.slice(-4), expiresAt } });
    });
    await audit({ actorId: req.auth.userId, action: 'bot.invite_created', targetId: id, meta: { inviteId: invite.id } });
    return { code, invite: { id: invite.id, codeLast4: invite.codeLast4, expiresAt: expiresAt.toISOString(), createdAt: invite.createdAt.toISOString() } satisfies BotInviteDTO };
  });

  app.delete('/me/bots/:id/invites/:inviteId', auth, async (req) => {
    requirePerson(req);
    const { id, inviteId } = z.object({ id: z.string().uuid(), inviteId: z.string().uuid() }).parse(req.params);
    if (!(await loadOwnBot(req.auth.userId, id))) throw notFound('Bot');
    await prisma.botInvite.deleteMany({ where: { id: inviteId, botId: id } });
    return { ok: true };
  });

  async function findInvite(code: string) {
    const inv = BOT_INVITE_RE.test(code)
      ? await prisma.botInvite.findUnique({ where: { codeHash: hashBotToken(code) }, include: { bot: { include: { user: true } } } })
      : null;
    if (!inv || inv.expiresAt <= new Date() || inv.bot.user.deletedAt) throw notFound('Invite');
    return inv;
  }

  /** What a bot invite installs, so a manager can see what they'd grant. */
  app.post('/bot-invites/lookup', { ...auth, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<BotInviteInfo> => {
    requirePerson(req);
    requireBotsEnabled();
    const { code } = z.object({ code: z.string().trim().max(64) }).parse(req.body);
    const inv = await findInvite(code);
    return { bot: toPublicUser(inv.bot.user), description: inv.bot.description, scopes: inv.bot.scopes, expiresAt: inv.expiresAt.toISOString() };
  });

  /**
   * A session manager installs a bot with its owner's invite: approved at once with the scopes
   * they pick (a subset of what it asks for). Its owner needn't be a member; bans still apply.
   */
  app.post('/sessions/:id/bots/install', { ...auth, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req) => {
    requirePerson(req);
    requireBotsEnabled();
    const { id } = botParam.parse(req.params);
    const body = installBotSchema.parse(req.body);
    const m = await requireBotManager(id, req.auth.userId);
    if (!m.session.allowBots) throw forbidden('Turn on "Allow bots" first', 'bots_not_allowed');
    const inv = await findInvite(body.code);
    const botId = inv.botId;
    await withBotOwnerLock(id, inv.bot.ownerId, async (tx) => {
      // Re-read under locks: the invite may have been revoked and the bot's scopes narrowed since.
      const [live] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BotInvite" WHERE id = ${inv.id}::uuid AND "expiresAt" > now() FOR UPDATE`;
      if (!live) throw notFound('Invite');
      const [cur] = await tx.$queryRaw<{ scopes: string[] }[]>`SELECT scopes FROM "Bot" WHERE "userId" = ${botId}::uuid FOR UPDATE`;
      if (!cur) throw notFound('Invite');
      inv.bot.scopes = cur.scopes;
      const outside = body.scopes.filter((s) => !cur.scopes.includes(s));
      if (outside.length) throw badRequest(`This bot doesn't ask for ${outside.join(', ')}`, 'scope_not_requested');
      const banned = await tx.sessionBan.findFirst({ where: { sessionId: id, userId: { in: [inv.bot.ownerId, botId] } }, select: { id: true } });
      if (banned) throw forbidden('This bot or its owner is banned from this session', 'banned');
      await tx.sessionBot.upsert({
        where: { sessionId_botId: { sessionId: id, botId } },
        create: { sessionId: id, botId, status: 'APPROVED', requestedScopes: inv.bot.scopes, grantedScopes: body.scopes, approvedById: req.auth.userId, installedById: req.auth.userId },
        update: { status: 'APPROVED', requestedScopes: inv.bot.scopes, grantedScopes: body.scopes, approvedById: req.auth.userId, installedById: req.auth.userId },
      });
      await tx.sessionMember.upsert({ where: { sessionId_userId: { sessionId: id, userId: botId } }, create: { sessionId: id, userId: botId }, update: {} });
    });
    clearAccessCache();
    await audit({ sessionId: id, actorId: req.auth.userId, action: 'bot.installed', targetId: botId, meta: { scopes: body.scopes, inviteId: inv.id } });
    await emitMember(app, id, botId);
    await refreshBotAccess(app.io, id, botId);
    return { bot: toPublicUser(inv.bot.user) };
  });

  /** Session managers: the bot's nickname here, and which of its commands are off. */
  app.patch('/sessions/:id/bots/:botId', auth, async (req) => {
    requirePerson(req);
    const { id, botId } = sessionBotParam.parse(req.params);
    const body = sessionBotSettingsSchema.parse(req.body);
    await requireBotManager(id, req.auth.userId);
    const sb = await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: id, botId } } });
    if (!sb) throw notFound('Bot');
    if (body.disabledCommands) {
      await prisma.sessionBot.update({ where: { sessionId_botId: { sessionId: id, botId } }, data: { disabledCommands: [...new Set(body.disabledCommands)] } });
    }
    if (body.nickname !== undefined) {
      await prisma.sessionMember.updateMany({ where: { sessionId: id, userId: botId }, data: { nickname: body.nickname || null } });
      await emitMember(app, id, botId);
    }
    await audit({ sessionId: id, actorId: req.auth.userId, action: 'bot.session_settings', targetId: botId, meta: body });
    return { ok: true };
  });

}
