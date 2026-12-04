import { prisma } from '../lib/db';
import { hasPeoplePresent, isInVoiceChannel } from '../sessions/hub';
import { kickFromRoom, roomName, setBotPermission } from '../voice/livekit';
import { botSessionAccess } from './gateway';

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

/**
 * Makes LiveKit match a bot's current access in a session: removed from rooms it may no longer
 * be in, permissions updated (listen/speak/server mute) where it may stay. Best effort per room.
 */
export async function syncBotVoice(sessionId: string, botId: string, onlyChannelId?: string) {
  const voice = await prisma.channel.findMany({ where: { sessionId, type: 'VOICE', ...(onlyChannelId ? { id: onlyChannelId } : {}) }, select: { id: true } });
  const tokenIssued = issued.has(`${sessionId}:${botId}`);
  const candidates: string[] = [];
  for (const c of voice) if (onlyChannelId || tokenIssued || (await isInVoiceChannel(c.id, botId))) candidates.push(c.id);
  if (!candidates.length) return;
  const now = await botVoiceRights(sessionId, botId);
  await Promise.all(
    candidates.map((cid) => {
      const room = roomName(sessionId, cid);
      if (!now || !now.visible.has(cid)) return kickFromRoom(room, botId);
      return setBotPermission(room, botId, now.rights, now.micAllowed);
    }),
  );
}

/** Bots leave every voice room of a session (it went to sleep, or no person is left). */
export async function kickBotsFromSessionVoice(sessionId: string) {
  const bots = await prisma.sessionBot.findMany({ where: { sessionId }, select: { botId: true } });
  await Promise.all(bots.map((b) => syncBotVoice(sessionId, b.botId)));
}
