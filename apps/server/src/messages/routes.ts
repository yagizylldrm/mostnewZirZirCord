import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { z } from 'zod';
import { LIMITS, MAX_REACTIONS_PER_MESSAGE, can, canDeleteMessage, canMentionEveryone, editMessageSchema, neutralizeEveryone, parseMentions, reactionEmojiSchema, sendMessageSchema } from '@zirzircord/shared';
import { prisma } from '../lib/db';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { toMessageDTO, toReactionDTOs } from '../lib/serializers';
import { getGif } from '../lib/giphy';
import { notifyNewMessage } from '../notify';
import { assertNotTimedOut, hitMessageLimit, hitReactionLimit } from '../lib/spam';
import { randomUUID } from 'node:crypto';
import { copyObject, deleteKeys, getObjectBuffer, headObject, putObject } from '../lib/storage';
import { findMemberActor, requireChannelAccess } from '../sessions/access';
import { botScopesIn, requireBotScope } from '../bots/access';
import { rooms } from '../sessions/hub';
import { channelTargets } from '../bots/gateway';
import type { AuthContext } from '../auth/tokens';

const cid = z.object({ id: z.string().uuid() });
const include = { attachments: true, reactions: true } as const;
const ACTIVITY_BUMP_MS = 60 * 60 * 1000;
const THUMBNAIL_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Resolves mention tokens: keeps only real session members, and honours
 * @everyone only for people allowed to use it (otherwise it's neutralised).
 */
async function resolveMentions(content: string, sessionId: string, actor: Parameters<typeof canMentionEveryone>[0], session: { membersCanMentionEveryone: boolean }) {
  const { userIds, everyone } = parseMentions(content);
  const members = userIds.length
    ? await prisma.sessionMember.findMany({ where: { sessionId, userId: { in: userIds } }, select: { userId: true } })
    : [];
  const allowedEveryone = everyone && canMentionEveryone(actor, session);
  return {
    content: everyone && !allowedEveryone ? neutralizeEveryone(content) : content,
    mentions: members.map((m) => m.userId),
    mentionsEveryone: allowedEveryone,
  };
}

/** Checks that uploaded attachments belong to this user/session and finished uploading. */
async function validateUploads(ids: string[], userId: string, sessionId: string) {
  if (!ids.length) return [];
  const rows = await prisma.attachment.findMany({ where: { id: { in: ids } } });
  if (rows.length !== ids.length) throw badRequest('Unknown attachment');
  await Promise.all(
    rows.map(async (a) => {
      if (a.uploaderId !== userId || a.sessionId !== sessionId || a.messageId) throw badRequest('Invalid attachment');
      const head = await headObject(a.storageKey);
      if (!head) throw badRequest(`Upload of ${a.filename} did not finish`, 'upload_missing');
      if (head.size !== a.size) throw badRequest(`Upload of ${a.filename} is incomplete`, 'upload_size');
    }),
  );
  return rows;
}

/** Copies a sticker from the sender's collection into the session (so it's deleted with the session). */
async function copyStickerIntoSession(stickerId: string, userId: string, sessionId: string) {
  const st = await prisma.sticker.findUnique({ where: { id: stickerId } });
  if (!st || st.ownerId !== userId) throw badRequest('Unknown sticker');
  const attId = randomUUID();
  const key = `sessions/${sessionId}/${attId}/sticker.webp`;
  const stillKey = st.animated ? `${key}.still.webp` : null;
  const [size] = await Promise.all([
    copyObject(st.storageKey, key),
    stillKey ? copyObject(`${st.storageKey}.still.webp`, stillKey).catch(() => 0) : Promise.resolve(0),
  ]);
  return prisma.attachment.create({
    data: {
      id: attId,
      sessionId,
      uploaderId: userId,
      kind: 'STICKER',
      filename: 'sticker.webp',
      mime: 'image/webp',
      size,
      storageKey: key,
      thumbnailKey: stillKey,
      width: st.width,
      height: st.height,
    },
  });
}

/**
 * Posts a plain text message as `authorId` (used for bot command answers): same mention rules,
 * spam limits, broadcast and notifications as the normal send route.
 */
export async function postTextMessage(
  app: FastifyInstance,
  opts: { access: Awaited<ReturnType<typeof requireChannelAccess>>; authorId: string; content: string; replyToId?: string },
) {
  const { channel, session, member, actor } = opts.access;
  if (channel.type !== 'TEXT') throw badRequest('Not a text channel');
  if (session.state !== 'ACTIVE') throw forbidden('Session is not active');
  assertNotTimedOut(member);
  await hitMessageLimit(app.io, session.id, opts.authorId);
  const resolved = await resolveMentions(opts.content, session.id, actor, session);
  const msg = await prisma.message.create({
    data: { channelId: channel.id, authorId: opts.authorId, content: resolved.content, mentions: resolved.mentions, mentionsEveryone: resolved.mentionsEveryone, replyToId: opts.replyToId },
  });
  const dto = await toMessageDTO({ ...msg, attachments: [] });
  app.io.to(channelTargets(session.id, channel.id, rooms.channel(channel.id))).emit('message:new', dto);
  void notifyNewMessage(app.io, dto, session, channel).catch(() => {});
  return dto;
}

/** People always; bots only with `messages.read` (other people's reactions are message content). */
async function mayRead(auth: AuthContext, sessionId: string) {
  return auth.kind !== 'bot' || (await botScopesIn(auth, sessionId)).has('messages.read');
}

export async function messageRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };

  app.get('/channels/:id/messages', { ...auth, config: { bot: true } }, async (req) => {
    const { id } = cid.parse(req.params);
    const q = z
      .object({ before: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(LIMITS.messagePageSize) })
      .parse(req.query);
    const { channel } = await requireChannelAccess(id, req.auth.userId);
    await requireBotScope(req.auth, channel.sessionId, 'messages.read');
    if (channel.type !== 'TEXT') throw badRequest('Not a text channel');
    // One query: cursor lookup + messages + their attachments (relation join).
    const rows = await prisma.message.findMany({
      relationLoadStrategy: 'join',
      where: { channelId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit,
      ...(q.before ? { cursor: { id: q.before }, skip: 1 } : {}),
      include,
    });
    return { messages: await Promise.all(rows.reverse().map(toMessageDTO)), hasMore: rows.length === q.limit };
  });

  app.post('/channels/:id/messages', { ...auth, config: { bot: true, rateLimit: { max: 30, timeWindow: '10 seconds' } } }, async (req) => {
    const { id } = cid.parse(req.params);
    const body = sendMessageSchema.parse(req.body);
    const { channel, session, member, actor } = await requireChannelAccess(id, req.auth.userId);
    await requireBotScope(req.auth, session.id, 'messages.write');
    if (channel.type !== 'TEXT') throw badRequest('Not a text channel');
    if (session.state !== 'ACTIVE') throw forbidden('Session is not active');
    assertNotTimedOut(member);
    await hitMessageLimit(app.io, session.id, req.auth.userId);

    // Everything below is independent, so run it in parallel (each step is a
    // network round trip to the database or storage).
    const [uploads, stickerAtt, resolved, gif] = await Promise.all([
      validateUploads(body.attachmentIds, req.auth.userId, session.id),
      body.stickerId ? copyStickerIntoSession(body.stickerId, req.auth.userId, session.id) : Promise.resolve(null),
      resolveMentions(body.content, session.id, actor, session),
      body.gifId ? getGif(body.gifId, session.gifRating) : Promise.resolve(null),
      body.replyToId
        ? prisma.message.findUnique({ where: { id: body.replyToId }, select: { channelId: true } }).then((r) => {
            if (r?.channelId !== id) throw badRequest('Invalid reply');
          })
        : Promise.resolve(),
    ]);
    const attachments = stickerAtt ? [...uploads, stickerAtt] : uploads;

    // A plain INSERT … RETURNING (no nested writes → no transaction, one round trip).
    const msg = await prisma.message.create({
      data: {
        channelId: id,
        authorId: req.auth.userId,
        content: resolved.content,
        mentions: resolved.mentions,
        mentionsEveryone: resolved.mentionsEveryone,
        replyToId: body.replyToId,
        ...(gif ? { gif: { ...gif } } : {}),
      },
    });
    if (attachments.length) {
      const claimed = await prisma.attachment.updateMany({
        where: { id: { in: attachments.map((a) => a.id) }, messageId: null },
        data: { messageId: msg.id },
      });
      if (claimed.count !== attachments.length) {
        await prisma.message.delete({ where: { id: msg.id } }).catch(() => {});
        throw badRequest('Invalid attachment');
      }
      attachments.forEach((a) => (a.messageId = msg.id));
    }
    const dto = { ...(await toMessageDTO({ ...msg, attachments })), nonce: body.nonce };
    app.io.to(channelTargets(session.id, id, rooms.channel(id))).emit('message:new', dto);
    void notifyNewMessage(app.io, dto, session, channel).catch((err) => req.log.warn({ err }, 'notify failed'));
    // Keeps set sessions awake (at most one write per hour per session).
    void prisma.session
      .updateMany({ where: { id: session.id, lastActiveAt: { lt: new Date(Date.now() - ACTIVITY_BUMP_MS) } }, data: { lastActiveAt: new Date() } })
      .catch(() => {});

    // Generate thumbnails in the background, then push the updated message.
    // Thumbnails are made in memory, so skip very large images (they're shown as-is).
    const images = attachments.filter((a) => a.kind === 'IMAGE' && a.size <= THUMBNAIL_MAX_BYTES && /^image\/(png|jpe?g|webp|gif|avif)$/.test(a.mime));
    if (images.length) {
      void (async () => {
        for (const a of images) {
          try {
            const buf = await getObjectBuffer(a.storageKey);
            const img = sharp(buf, { animated: false, limitInputPixels: 80_000_000, sequentialRead: true });
            const meta = await img.metadata();
            const thumb = await img.rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
            const thumbnailKey = `${a.storageKey}.thumb.webp`;
            await putObject(thumbnailKey, thumb, 'image/webp');
            await prisma.attachment.update({
              where: { id: a.id },
              data: { thumbnailKey, width: a.width ?? meta.width, height: a.height ?? meta.height },
            });
          } catch (err) {
            req.log.warn({ err }, 'thumbnail failed');
          }
        }
        const fresh = await prisma.message.findUnique({ where: { id: msg.id }, include });
        if (fresh) app.io.to(channelTargets(session.id, id, rooms.channel(id))).emit('message:updated', await toMessageDTO(fresh));
      })();
    }
    return { message: dto };
  });

  app.patch('/messages/:id', { ...auth, config: { bot: true } }, async (req) => {
    const { id } = cid.parse(req.params);
    const body = editMessageSchema.parse(req.body);
    const msg = await prisma.message.findUnique({ where: { id } });
    if (!msg) throw notFound('Message');
    const { session, member, actor } = await requireChannelAccess(msg.channelId, req.auth.userId);
    await requireBotScope(req.auth, session.id, 'messages.write');
    if (msg.authorId !== req.auth.userId) throw forbidden('You can only edit your own messages');
    assertNotTimedOut(member);
    const resolved = await resolveMentions(body.content, session.id, actor, session);
    const updated = await prisma.message.update({
      where: { id },
      data: { content: resolved.content, mentions: resolved.mentions, mentionsEveryone: resolved.mentionsEveryone, editedAt: new Date() },
      include,
    });
    const dto = await toMessageDTO(updated);
    app.io.to(channelTargets(session.id, msg.channelId, rooms.channel(msg.channelId))).emit('message:updated', dto);
    return { message: (await mayRead(req.auth, session.id)) ? dto : { ...dto, reactions: [] } };
  });

  app.delete('/messages/:id', { ...auth, config: { bot: true } }, async (req) => {
    const { id } = cid.parse(req.params);
    const msg = await prisma.message.findUnique({ where: { id }, include });
    if (!msg) throw notFound('Message');
    const { actor, session } = await requireChannelAccess(msg.channelId, req.auth.userId);
    // Bots: their own messages with messages.write; anyone else's also needs moderation (and the role's rank).
    await requireBotScope(req.auth, session.id, msg.authorId === req.auth.userId ? 'messages.write' : 'moderation');
    // Someone else's message: also check rank against its author (if they're still a member).
    const author = msg.authorId && msg.authorId !== req.auth.userId ? await findMemberActor(session.id, msg.authorId) : null;
    if (!canDeleteMessage(actor, req.auth.userId, msg.authorId, author)) throw forbidden();
    await prisma.message.delete({ where: { id } });
    await deleteKeys(msg.attachments.flatMap((a) => [a.storageKey, a.thumbnailKey].filter(Boolean) as string[])).catch(() => {});
    app.io.to(channelTargets(session.id, msg.channelId, rooms.channel(msg.channelId))).emit('message:deleted', { channelId: msg.channelId, messageId: id });
    return { ok: true };
  });

  // -------------------------------------------------------------- reactions

  const reactParams = z.object({ id: z.string().uuid(), emoji: z.string() });

  async function reactionTarget(params: unknown, auth: AuthContext) {
    const userId = auth.userId;
    const { id, emoji: raw } = reactParams.parse(params);
    const emoji = reactionEmojiSchema.parse(raw); // Fastify already percent-decodes params
    const msg = await prisma.message.findUnique({ where: { id }, select: { id: true, channelId: true } });
    if (!msg) throw notFound('Message');
    const { member, session } = await requireChannelAccess(msg.channelId, userId);
    await requireBotScope(auth, session.id, 'messages.write');
    assertNotTimedOut(member);
    await hitReactionLimit(userId);
    return { msg, emoji, sessionId: session.id };
  }

  async function broadcastReactions(messageId: string, channelId: string, sessionId: string) {
    const rows = await prisma.reaction.findMany({ where: { messageId } });
    const reactions = toReactionDTOs(rows);
    app.io.to(channelTargets(sessionId, channelId, rooms.channel(channelId))).emit('reaction:update', { channelId, messageId, reactions });
    return reactions;
  }

  app.put('/messages/:id/reactions/:emoji', { ...auth, config: { bot: true } }, async (req) => {
    const { msg, emoji, sessionId } = await reactionTarget(req.params, req.auth);
    const existing = await prisma.reaction.findMany({ where: { messageId: msg.id }, select: { emoji: true }, distinct: ['emoji'] });
    if (!existing.some((r) => r.emoji === emoji) && existing.length >= MAX_REACTIONS_PER_MESSAGE) {
      throw badRequest(`A message can have at most ${MAX_REACTIONS_PER_MESSAGE} different reactions`, 'too_many_reactions');
    }
    await prisma.reaction.upsert({
      where: { messageId_userId_emoji: { messageId: msg.id, userId: req.auth.userId, emoji } },
      create: { messageId: msg.id, userId: req.auth.userId, emoji },
      update: {},
    });
    const reactions = await broadcastReactions(msg.id, msg.channelId, sessionId);
    return (await mayRead(req.auth, sessionId)) ? { reactions } : { ok: true };
  });

  app.delete('/messages/:id/reactions/:emoji', { ...auth, config: { bot: true } }, async (req) => {
    const { msg, emoji, sessionId } = await reactionTarget(req.params, req.auth);
    await prisma.reaction.deleteMany({ where: { messageId: msg.id, userId: req.auth.userId, emoji } });
    const reactions = await broadcastReactions(msg.id, msg.channelId, sessionId);
    return (await mayRead(req.auth, sessionId)) ? { reactions } : { ok: true };
  });
}
