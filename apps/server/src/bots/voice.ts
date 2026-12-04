import { prisma } from '../lib/db';
import { hasPeoplePresent, isInVoiceChannel } from '../sessions/hub';
import type { ParticipantInfo } from 'livekit-server-sdk';
import { botPermission, kickFromRoom, roomName, setBotPermission } from '../voice/livekit';
import { botSessionAccess, serialised } from './gateway';

/**
 * (session, bot) pairs that got a voice token since this process started. With the voice
 * occupancy in Redis (LiveKit webhooks + the periodic sync) they decide which rooms a bot may
 * be in, so access changes only call LiveKit for bots that could actually be connected.
 */
const issued = new Set<string>();
export function noteBotVoiceToken(sessionId: string, botId: string) {
  issued.add(`${sessionId}:${botId}`);
  if (issued.size > 20_000) issued.clear();
}

/** A bot's voice rights in a session right now; null = it may not be in voice there. */
export async function botVoiceRights(sessionId: string, botId: string, channelId?: string) {
  const access = await botSessionAccess(botId, sessionId);
  if (!access?.scopes.includes('voice.connect')) return null;
  const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { state: true, sleepingSince: true } });
  // Bots never keep a session alive: no voice without a person present.
  if (!session || session.state !== 'ACTIVE' || session.sleepingSince || !(await hasPeoplePresent(sessionId))) return null;
  const visible = new Set(access.channels.filter((c) => c.type === 'VOICE').map((c) => c.id));
  if (channelId && !visible.has(channelId)) return null;
  const member = await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId, userId: botId } }, select: { serverMuted: true } });
  if (!member) return null;
  return {
    visible,
    rights: { listen: access.scopes.includes('voice.listen'), speak: access.scopes.includes('voice.speak') },
    micAllowed: !member.serverMuted,
  };
}

/** The id of the bot's current API token: voice credentials carry it and die with it. */
export async function currentTokenId(botId: string) {
  return (await prisma.botToken.findUnique({ where: { botId }, select: { id: true } }))?.id ?? null;
}

/** The token generation a LiveKit participant joined with (from its metadata). */
function generationOf(metadata: string | undefined): string | null {
  try {
    const m = JSON.parse(metadata || '{}') as { gen?: unknown };
    return typeof m.gen === 'string' ? m.gen : null;
  } catch {
    return null;
  }
}

/**
 * Makes LiveKit match a bot's current access in a session: removed from rooms it may no longer
 * be in, permissions updated (listen/speak/server mute) where it may stay. Queued with the bot's
 * other access changes, so an older read can never be applied after a newer one.
 */
export function syncBotVoice(sessionId: string, botId: string, onlyChannelId?: string) {
  return serialised(botId, () => syncBotVoiceNow(sessionId, botId, onlyChannelId));
}

/** Same, for callers already in the bot's queue. Throws if LiveKit can't be told. */
export async function syncBotVoiceNow(sessionId: string, botId: string, onlyChannelId?: string) {
  const voice = await prisma.channel.findMany({ where: { sessionId, type: 'VOICE', ...(onlyChannelId ? { id: onlyChannelId } : {}) }, select: { id: true } });
  // A room whose channel (or session) is gone: nobody may be in it.
  if (onlyChannelId && !voice.length) return kickFromRoom(roomName(sessionId, onlyChannelId), botId, true);
  const tokenIssued = issued.has(`${sessionId}:${botId}`);
  const candidates: string[] = [];
  for (const c of voice) if (onlyChannelId || tokenIssued || (await isInVoiceChannel(c.id, botId))) candidates.push(c.id);
  if (!candidates.length) return;
  const now = await botVoiceRights(sessionId, botId);
  // Every room call settles before the queue moves on (no older update landing after a newer
  // one); the first failure is reported afterwards.
  const results = await Promise.allSettled(
    candidates.map((cid) => {
      const room = roomName(sessionId, cid);
      if (!now || !now.visible.has(cid)) return kickFromRoom(room, botId, true);
      return setBotPermission(room, botId, now.rights, now.micAllowed, true);
    }),
  );
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}

/** A LiveKit participant that is (or was) a bot: our signed metadata says so, or a bot row exists. */
export function metadataSaysBot(metadata: string | undefined) {
  try {
    return (JSON.parse(metadata || '{}') as { bot?: unknown }).bot === true;
  } catch {
    return false;
  }
}

export async function isBotParticipant(p: Pick<ParticipantInfo, 'identity' | 'metadata'>) {
  if (metadataSaysBot(p.metadata)) return true;
  return !!(await prisma.bot.findUnique({ where: { userId: p.identity }, select: { userId: true } }).catch(() => null));
}

/**
 * Checks one bot participant LiveKit reports (webhook or the periodic sync) against current
 * access: wrong token generation, no access, or a channel/session that's gone → removed;
 * a permission that differs from what it should have → corrected. Queued per bot.
 */
export function reconcileBotParticipant(sessionId: string, channelId: string, p: Pick<ParticipantInfo, 'identity' | 'metadata' | 'permission'>) {
  const botId = p.identity;
  return serialised(botId, async () => {
    const room = roomName(sessionId, channelId);
    const [exists, gen] = await Promise.all([
      prisma.channel.findFirst({ where: { id: channelId, sessionId, type: 'VOICE' }, select: { id: true } }),
      currentTokenId(botId),
    ]);
    if (!exists || !gen || generationOf(p.metadata) !== gen) return kickFromRoom(room, botId, true);
    const now = await botVoiceRights(sessionId, botId, channelId);
    if (!now) return kickFromRoom(room, botId, true);
    const want = botPermission(now.rights, now.micAllowed);
    const have = p.permission;
    const same =
      !!have &&
      have.canSubscribe === want.canSubscribe &&
      have.canPublish === want.canPublish &&
      have.canPublishData === false &&
      [...(have.canPublishSources ?? [])].sort().join() === [...want.canPublishSources].sort().join();
    if (!same) await setBotPermission(room, botId, now.rights, now.micAllowed, true);
  });
}

/** Bots leave every voice room of a session (it went to sleep, or no person is left). */
export async function kickBotsFromSessionVoice(sessionId: string) {
  const bots = await prisma.sessionBot.findMany({ where: { sessionId }, select: { botId: true } });
  await Promise.all(bots.map((b) => syncBotVoice(sessionId, b.botId).catch((err) => console.error('[bots] voice kick failed (the periodic sync retries)', err))));
}
