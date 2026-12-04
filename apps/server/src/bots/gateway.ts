import type { BotScope, BotSessionAccess } from '@zirzircord/shared';
import { prisma } from '../lib/db';
import { toChannelDTO } from '../lib/serializers';
import type { IO } from '../sessions/hub';

/**
 * Bot gateway rooms. Bot sockets never join the people's rooms (`s:`, `c:`, `u:`), so every
 * existing broadcast skips them by default. A bot only receives an event when the emit site
 * also names one of these rooms, and it is only in a room while its effective scopes
 * (requested ∩ granted, session allows bots, bot approved) cover that event.
 */
export const botRooms = {
  /** Every socket of one bot. */
  bot: (botId: string) => `b:${botId}`,
  /** Approved bots in a session (session lifecycle events). */
  session: (sid: string) => `bs:${sid}`,
  /** Bots with `messages.read` that can see this channel. */
  messages: (sid: string, cid: string) => `bm:${sid}:${cid}`,
  /** Bots with `members.read`. */
  members: (sid: string) => `bmem:${sid}`,
  /** Bots with `voice.connect` that can see this voice channel. */
  voice: (sid: string, cid: string) => `bv:${sid}:${cid}`,
};

const sessionPrefixes = (sid: string) => [`bs:${sid}`, `bm:${sid}:`, `bmem:${sid}`, `bv:${sid}:`];

/** What one bot may see in one session right now; null = nothing. */
export async function botSessionAccess(botId: string, sessionId: string): Promise<BotSessionAccess | null> {
  const sb = await prisma.sessionBot.findUnique({
    where: { sessionId_botId: { sessionId, botId } },
    include: { session: { select: { allowBots: true, name: true } }, bot: { select: { scopes: true, ownerId: true, user: { select: { deletedAt: true } } } } },
  });
  if (!sb || sb.status !== 'APPROVED' || !sb.session.allowBots || sb.bot.user.deletedAt) return null;
  // Same rules as REST (bots/access.ts): the owner must still be a member, nobody banned.
  const [owner, banned] = await Promise.all([
    prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId, userId: sb.bot.ownerId } }, select: { userId: true } }),
    prisma.sessionBan.findFirst({ where: { sessionId, userId: { in: [botId, sb.bot.ownerId] } }, select: { id: true } }),
  ]);
  if (!owner || banned) return null;
  const requested = new Set(sb.bot.scopes);
  const scopes = sb.grantedScopes.filter((s) => requested.has(s)) as BotScope[];
  const [channels, bans] = await Promise.all([
    prisma.channel.findMany({ where: { sessionId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
    prisma.channelBan.findMany({ where: { userId: botId, channel: { sessionId } }, select: { channelId: true } }),
  ]);
  const bannedChannels = new Set(bans.map((b) => b.channelId));
  return { sessionId, name: sb.session.name, scopes, channels: channels.filter((c) => !bannedChannels.has(c.id)).map(toChannelDTO) };
}

function roomsFor(a: BotSessionAccess): string[] {
  const out = [botRooms.session(a.sessionId)];
  const has = (s: BotScope) => a.scopes.includes(s);
  if (has('messages.read')) for (const c of a.channels) if (c.type === 'TEXT') out.push(botRooms.messages(a.sessionId, c.id));
  if (has('members.read')) out.push(botRooms.members(a.sessionId));
  if (has('voice.connect')) for (const c of a.channels) if (c.type === 'VOICE') out.push(botRooms.voice(a.sessionId, c.id));
  return out;
}

/**
 * Recomputes a bot's rooms in one session on every socket it has, and tells it what changed.
 * Call after anything that can change what a bot sees: grant, approval, removal, allowBots,
 * channel create/delete/ban, bot deletion.
 */
export function refreshBotAccess(io: IO, sessionId: string, botId: string) {
  return serialised(botId, () => applyAccess(io, sessionId, botId));
}

/**
 * Room changes for one bot run one at a time (in this process), each reading the database
 * fresh: an older computation can never be applied after a newer one.
 */
const queues = new Map<string, Promise<unknown>>();
export function serialised<T>(botId: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(botId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  queues.set(botId, tail);
  void tail.then(() => {
    if (queues.get(botId) === tail) queues.delete(botId);
  });
  return run;
}

async function applyAccess(io: IO, sessionId: string, botId: string) {
  const sockets = await io.in(botRooms.bot(botId)).fetchSockets();
  if (!sockets.length) return;
  const access = await botSessionAccess(botId, sessionId);
  const prefixes = sessionPrefixes(sessionId);
  const next = access ? roomsFor(access) : [];
  for (const s of sockets) {
    const stale = [...s.rooms].filter((r) => prefixes.some((p) => r === p || (p.endsWith(':') && r.startsWith(p))) && !next.includes(r));
    for (const r of stale) s.leave(r);
    if (next.length) s.join(next);
  }
  if (access) io.to(botRooms.bot(botId)).emit('bot:session', access);
  else io.to(botRooms.bot(botId)).emit('bot:session_removed', { sessionId });
}

/** Same, for every bot that has a row in the session (approved or not). */
export async function refreshSessionBots(io: IO, sessionId: string) {
  const bots = await prisma.sessionBot.findMany({ where: { sessionId }, select: { botId: true } });
  await Promise.all(bots.map((b) => refreshBotAccess(io, sessionId, b.botId)));
}

/** Every session a bot can see right now (for `bot:ready`). */
export async function botAccessAll(botId: string): Promise<BotSessionAccess[]> {
  const rows = await prisma.sessionBot.findMany({ where: { botId, status: 'APPROVED' }, select: { sessionId: true } });
  const all = await Promise.all(rows.map((r) => botSessionAccess(botId, r.sessionId)));
  return all.filter((a): a is BotSessionAccess => !!a);
}

/** Joins a freshly connected bot socket to its rooms (in the bot's queue) and returns what it sees. */
export function connectBotSocket(socket: { join: (r: string[]) => void }, botId: string) {
  return serialised(botId, async () => {
    const access = await botAccessAll(botId);
    const all = access.flatMap(roomsFor);
    if (all.length) socket.join(all);
    return access;
  });
}

/** A session closed or was deleted: tell its bots and take them out of its rooms. */
export async function dropSessionForBots(io: IO, sessionId: string) {
  io.to(botRooms.session(sessionId)).emit('bot:session_removed', { sessionId });
  const sockets = await io.in(botRooms.session(sessionId)).fetchSockets();
  const prefixes = sessionPrefixes(sessionId);
  for (const s of sockets) for (const r of [...s.rooms]) if (prefixes.some((p) => r === p || (p.endsWith(':') && r.startsWith(p)))) s.leave(r);
}

/** Rooms for a channel event: its people and the bots that may read it. */
export const channelTargets = (sessionId: string, channelId: string, peopleRoom: string) => [peopleRoom, botRooms.messages(sessionId, channelId)];
