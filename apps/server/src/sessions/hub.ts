import type { Server } from 'socket.io';
import type {
  ClientToServerEvents,
  PresenceEntry,
  PresenceState,
  ServerToClientEvents,
  SessionSnapshot,
  VoiceFlags,
} from '@zirzircord/shared';
import { env } from '../env';
import { prisma } from '../lib/db';
import { forbidden, notFound } from '../lib/errors';
import { redis, withLock } from '../lib/redis';
import { memberInclude, toChannelDTO, toMemberDTO, toRoleDTO, toSessionDTO } from '../lib/serializers';
import { deleteKeys, deletePrefix } from '../lib/storage';
import { deleteRoom, roomName } from '../voice/livekit';
import { clearAccessCache, getSessionRoles, isSessionBanned } from './access';
import { botRooms, dropSessionForBots, reopenSessionForBots } from '../bots/gateway';
import { kickBotsFromSessionVoice } from '../bots/voice';
import { deleteWebhookAccountsTx } from '../webhooks/routes';

export interface SocketData {
  userId: string;
  deviceHash: string;
  /** Sessions this socket has entered. */
  sessions: Set<string>;
  /** This socket's app shows notifications itself (mobile apps report false in the background). */
  notifyLocally: boolean;
  /** Set on bot connections (Faz 2 gateway): they never join people's rooms. */
  bot?: { ownerId: string };
}
export type IO = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const decodeFlags = (raw: Record<string, string>): Record<string, VoiceFlags> =>
  Object.fromEntries(Object.entries(raw).map(([uid, v]) => [uid, { muted: v.includes('m'), deafened: v.includes('d') }]));

/** Redis keys */
const K = {
  presence: (sid: string) => `pres:${sid}`, // ZSET userId -> since(ms)
  conns: (sid: string, uid: string) => `conns:${sid}:${uid}`, // SET socketIds
  host: (sid: string) => `host:${sid}`,
  voice: (cid: string) => `voice:${cid}`, // SET userIds in a voice channel
  screens: (cid: string) => `screen:${cid}`, // SET userIds sharing their screen in a voice channel
  // HASH userId -> 'm' (muted) / 'd' (deafened) / 'md' / ''. Not under voice:* (that prefix is scanned for occupants).
  vflags: (cid: string) => `vflags:${cid}`,
};

type CloseReason = 'empty' | 'deleted' | 'expired';

/** Someone (a person: bots never enter) is present in the session. */
export async function hasPeoplePresent(sessionId: string) {
  return (await redis.zcard(K.presence(sessionId))) > 0;
}

/** Whether a user is listed in a voice channel (from LiveKit webhooks and the voice sync). */
export async function isInVoiceChannel(channelId: string, userId: string) {
  return (await redis.sismember(K.voice(channelId), userId)) === 1;
}

export const rooms = {
  session: (sid: string) => `s:${sid}`,
  channel: (cid: string) => `c:${cid}`,
  user: (uid: string) => `u:${uid}`,
};

/**
 * Owns live session state: who is present, who is host, and when a session
 * closes (temporary) or goes dormant (set session).
 *
 * Host = present member with the oldest `since` timestamp. It is purely a label.
 */
export class SessionHub {
  private timers = new Map<string, NodeJS.Timeout>();
  private graceMs = env.PRESENCE_GRACE_SECONDS * 1000;

  constructor(private io: IO) {}

  // ---------------------------------------------------------------- presence

  async getPresence(sessionId: string): Promise<PresenceState> {
    const raw = await redis.zrange(K.presence(sessionId), 0, -1, 'WITHSCORES');
    const present: PresenceEntry[] = [];
    for (let i = 0; i < raw.length; i += 2) present.push({ userId: raw[i], since: Number(raw[i + 1]) });
    return { sessionId, present, hostId: present[0]?.userId ?? null };
  }

  async isPresent(sessionId: string, userId: string) {
    return (await redis.zscore(K.presence(sessionId), userId)) !== null;
  }

  private async broadcastPresence(sessionId: string) {
    const p = await this.getPresence(sessionId);
    await redis.set(K.host(sessionId), p.hostId ?? '');
    this.io.to(rooms.session(sessionId)).emit('presence:update', p);
    return p;
  }

  async getVoiceState(channelIds: string[]): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    await Promise.all(channelIds.map(async (cid) => (out[cid] = await redis.smembers(K.voice(cid)))));
    return out;
  }

  async setVoiceParticipant(sessionId: string, channelId: string, userId: string, joined: boolean) {
    if (joined) await redis.sadd(K.voice(channelId), userId);
    else await redis.srem(K.voice(channelId), userId);
    const participants = await redis.smembers(K.voice(channelId));
    this.io.to([rooms.session(sessionId), botRooms.voice(sessionId, channelId)]).emit('voice:state', { sessionId, channelId, participants });
    // Leaving clears their mute / deafen icons there.
    if (!joined && (await redis.hdel(K.vflags(channelId), userId))) await this.broadcastFlags(sessionId, channelId);
  }

  async getVoiceFlags(channelIds: string[]): Promise<Record<string, Record<string, VoiceFlags>>> {
    const out: Record<string, Record<string, VoiceFlags>> = {};
    await Promise.all(channelIds.map(async (cid) => (out[cid] = decodeFlags(await redis.hgetall(K.vflags(cid))))));
    return out;
  }

  /** Someone reports their own mute / deafen in a voice channel. */
  async setVoiceFlags(sessionId: string, channelId: string, userId: string, flags: VoiceFlags) {
    const value = `${flags.muted ? 'm' : ''}${flags.deafened ? 'd' : ''}`;
    if ((await redis.hget(K.vflags(channelId), userId)) === value) return;
    await redis.hset(K.vflags(channelId), userId, value);
    await this.broadcastFlags(sessionId, channelId);
  }

  private async broadcastFlags(sessionId: string, channelId: string) {
    const flags = decodeFlags(await redis.hgetall(K.vflags(channelId)));
    this.io.to(rooms.session(sessionId)).emit('voice:flags', { sessionId, channelId, flags });
  }

  async getScreenState(channelIds: string[]): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    await Promise.all(channelIds.map(async (cid) => (out[cid] = await redis.smembers(K.screens(cid)))));
    return out;
  }

  /** Someone started / stopped sharing their screen (LiveKit webhook). */
  async setScreenSharer(sessionId: string, channelId: string, userId: string, sharing: boolean) {
    const changed = sharing ? await redis.sadd(K.screens(channelId), userId) : await redis.srem(K.screens(channelId), userId);
    if (!changed) return;
    const sharers = await redis.smembers(K.screens(channelId));
    this.io.to(rooms.session(sessionId)).emit('voice:screens', { sessionId, channelId, sharers });
  }

  /** Replaces a channel's screen sharers with what LiveKit reports (no-op if unchanged). */
  async reconcileScreens(sessionId: string, channelId: string, identities: string[]) {
    const current = (await redis.smembers(K.screens(channelId))).sort();
    const next = [...new Set(identities)].sort();
    if (current.length === next.length && current.every((v, i) => v === next[i])) return;
    const multi = redis.multi().del(K.screens(channelId));
    if (next.length) multi.sadd(K.screens(channelId), ...next);
    await multi.exec();
    if (sessionId) this.io.to(rooms.session(sessionId)).emit('voice:screens', { sessionId, channelId, sharers: next });
  }

  /** Replaces a voice channel's occupant list with what LiveKit reports (no-op if unchanged). */
  async reconcileVoice(sessionId: string, channelId: string, identities: string[]) {
    const current = (await redis.smembers(K.voice(channelId))).sort();
    const next = [...new Set(identities)].sort();
    if (current.length === next.length && current.every((v, i) => v === next[i])) return;
    const multi = redis.multi().del(K.voice(channelId));
    if (next.length) multi.sadd(K.voice(channelId), ...next);
    await multi.exec();
    this.io.to([rooms.session(sessionId), botRooms.voice(sessionId, channelId)]).emit('voice:state', { sessionId, channelId, participants: next });
    // Drop the icons of anyone who is gone.
    const gone = (await redis.hkeys(K.vflags(channelId))).filter((uid) => !next.includes(uid));
    if (gone.length) {
      await redis.hdel(K.vflags(channelId), ...gone);
      await this.broadcastFlags(sessionId, channelId);
    }
  }

  /** Channel ids that currently have recorded voice occupants. */
  async occupiedVoiceChannels(): Promise<string[]> {
    return (await scanKeys('voice:*')).map((k) => k.slice('voice:'.length));
  }

  async clearVoiceChannel(sessionId: string, channelId: string) {
    await redis.del(K.voice(channelId), K.screens(channelId), K.vflags(channelId));
    this.io.to(rooms.session(sessionId)).emit('voice:flags', { sessionId, channelId, flags: {} });
    this.io.to(rooms.session(sessionId)).emit('voice:screens', { sessionId, channelId, sharers: [] });
    this.io.to([rooms.session(sessionId), botRooms.voice(sessionId, channelId)]).emit('voice:state', { sessionId, channelId, participants: [] });
  }

  // ------------------------------------------------------------- enter/leave

  /** A socket marks its user present in a session. Returns the full snapshot. */
  async enter(sessionId: string, userId: string, deviceHash: string, socketId: string): Promise<SessionSnapshot> {
    return withLock(`sess:${sessionId}`, async () => {
      const member = await prisma.sessionMember.findUnique({
        where: { sessionId_userId: { sessionId, userId } },
        include: { session: true },
      });
      if (!member) throw notFound('Session');
      if (await isSessionBanned(sessionId, userId, deviceHash)) throw forbidden('You are banned from this session', 'banned');

      let session = member.session;
      if (session.state === 'DORMANT' || session.sleepingSince) {
        clearAccessCache();
        // Reopening (or waking) a set session: the opener becomes the first present member → host.
        session = await prisma.session.update({
          where: { id: sessionId },
          data: { state: 'ACTIVE', sleepingSince: null, lastActiveAt: new Date() },
        });
        this.io.to(rooms.session(sessionId)).emit('session:updated', toSessionDTO(session));
      } else if (Date.now() - session.lastActiveAt.getTime() > 60 * 60 * 1000) {
        await prisma.session.update({ where: { id: sessionId }, data: { lastActiveAt: new Date() } });
      }

      this.cancelTimer(`${sessionId}:${userId}`);
      this.cancelTimer(`${sessionId}:__empty`);
      await redis.sadd(K.conns(sessionId, userId), socketId);
      const added = await redis.zadd(K.presence(sessionId), 'NX', Date.now(), userId);
      await prisma.sessionMember.update({
        where: { sessionId_userId: { sessionId, userId } },
        data: { lastVisitedAt: new Date() },
      });

      // Join socket rooms: session + every text/voice channel the user isn't banned from.
      const [channels, bans, members, mutes, channelNotify] = await Promise.all([
        prisma.channel.findMany({ where: { sessionId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
        prisma.channelBan.findMany({ where: { userId, channel: { sessionId } }, select: { channelId: true } }),
        prisma.sessionMember.findMany({ where: { sessionId }, include: memberInclude }),
        prisma.channelMute.findMany({ where: { userId, channel: { sessionId } } }),
        prisma.channelNotify.findMany({ where: { userId, channel: { sessionId } } }),
      ]);
      const banned = new Set(bans.map((b) => b.channelId));
      const visible = channels.filter((c) => !banned.has(c.id));
      const socket = this.io.sockets.sockets.get(socketId);
      if (socket) {
        socket.join([rooms.session(sessionId), ...visible.map((c) => rooms.channel(c.id))]);
        socket.data.sessions.add(sessionId);
      }

      const presence = added ? await this.broadcastPresence(sessionId) : await this.getPresence(sessionId);
      if (added) {
        const me = members.find((m) => m.userId === userId);
        if (me) this.io.to([rooms.session(sessionId), botRooms.members(sessionId)]).emit('member:upsert', { sessionId, member: toMemberDTO(me) });
      }

      return {
        session: toSessionDTO(session),
        myRole: member.role,
        members: members.map(toMemberDTO),
        roles: (await getSessionRoles(sessionId)).map(toRoleDTO),
        channels: visible.map(toChannelDTO),
        presence,
        voice: await this.getVoiceState(visible.filter((c) => c.type === 'VOICE').map((c) => c.id)),
        screens: await this.getScreenState(visible.filter((c) => c.type === 'VOICE').map((c) => c.id)),
        voiceFlags: await this.getVoiceFlags(visible.filter((c) => c.type === 'VOICE').map((c) => c.id)),
        notify: { level: member.notifyLevel, mutedUntil: member.mutedUntil?.toISOString() ?? null },
        channelMutes: Object.fromEntries(mutes.map((m) => [m.channelId, m.mutedUntil?.toISOString() ?? null])),
        channelNotify: Object.fromEntries(channelNotify.map((c) => [c.channelId, c.level])),
      };
    });
  }

  /** A socket that had entered the session disconnected. Starts the grace timer if it was the user's last one. */
  async socketGone(sessionId: string, userId: string, socketId: string) {
    await redis.srem(K.conns(sessionId, userId), socketId);
    const remaining = await redis.scard(K.conns(sessionId, userId));
    if (remaining === 0 && (await this.isPresent(sessionId, userId))) {
      this.schedule(`${sessionId}:${userId}`, this.graceMs, async () => {
        if ((await redis.scard(K.conns(sessionId, userId))) === 0) await this.leave(sessionId, userId, { ifIdle: true });
      });
    }
  }

  /**
   * Removes a user's presence from a session (explicit leave, grace expiry, kick, ban).
   * Recomputes the host and closes/sleeps the session if it is now empty.
   *
   * Only someone who was actually present can empty a session: whether they were is
   * decided by the removal itself, inside the session lock, so a leave for a user who
   * isn't there (a stranger's session:exit, a kick of an absent member, a second
   * concurrent leave) changes nothing and never closes or sleeps the session.
   *
   * `ifIdle` (grace expiry, restart recovery): only leave if the user still has no live
   * connection, checked inside the lock. Otherwise a reconnect landing between the timer's
   * own check and this lock would be undone (connections wiped, presence removed).
   */
  async leave(sessionId: string, userId: string, opts: { ifIdle?: boolean } = {}) {
    this.cancelTimer(`${sessionId}:${userId}`);
    await withLock(`sess:${sessionId}`, async () => {
      if (opts.ifIdle && (await redis.scard(K.conns(sessionId, userId))) > 0) return;
      await redis.del(K.conns(sessionId, userId));
      const wasPresent = (await redis.zrem(K.presence(sessionId), userId)) === 1;
      await this.detachUserSockets(sessionId, userId);
      if (!wasPresent) return;
      const p = await this.broadcastPresence(sessionId);
      if (p.present.length === 0) await this.closeOrSleep(sessionId, 'empty');
    });
  }

  /** Makes every socket of a user leave a session's rooms. */
  async detachUserSockets(sessionId: string, userId: string) {
    const channels = await prisma.channel.findMany({ where: { sessionId }, select: { id: true } });
    const roomList = [rooms.session(sessionId), ...channels.map((c) => rooms.channel(c.id))];
    const sockets = await this.io.in(rooms.user(userId)).fetchSockets();
    for (const s of sockets) {
      s.leave(rooms.session(sessionId));
      for (const r of roomList) s.leave(r);
      s.data.sessions?.delete(sessionId);
    }
  }

  /**
   * After REST create/join the client should `session:enter` quickly. If nobody
   * ever becomes present, the session must not live forever.
   */
  scheduleEmptyCheck(sessionId: string) {
    this.schedule(`${sessionId}:__empty`, this.graceMs + 5_000, async () => {
      await withLock(`sess:${sessionId}`, async () => {
        const count = await redis.zcard(K.presence(sessionId));
        if (count === 0) await this.closeOrSleep(sessionId, 'empty');
      });
    });
  }

  // ------------------------------------------------------------- lifecycle

  /** Must be called while holding the session lock. */
  private async closeOrSleep(sessionId: string, reason: CloseReason) {
    clearAccessCache();
    const session = await prisma.session.findUnique({ where: { id: sessionId } });
    if (!session) return;
    if (session.isSet && reason === 'empty') {
      if (session.state !== 'DORMANT') {
        const s = await prisma.session.update({ where: { id: sessionId }, data: { state: 'DORMANT' } });
        this.io.to(rooms.session(sessionId)).emit('session:updated', toSessionDTO(s));
      }
      // Bots can't keep a sleeping session's voice going.
      await kickBotsFromSessionVoice(sessionId).catch((e) => console.error('[bots] voice kick on sleep', e));
      return;
    }
    await this.destroy(sessionId, reason);
  }

  /** Deletes a session and everything it owns: messages, files, voice rooms, presence. */
  private async destroy(sessionId: string, reason: CloseReason) {
    const [channels, attachments] = await Promise.all([
      prisma.channel.findMany({ where: { sessionId } }),
      prisma.attachment.findMany({ where: { sessionId }, select: { storageKey: true, thumbnailKey: true } }),
    ]);
    // Tell clients first, then remove them from rooms.
    this.io.to(rooms.session(sessionId)).emit('session:closed', { sessionId, reason });
    const roomList = [rooms.session(sessionId), ...channels.map((c) => rooms.channel(c.id))];
    this.io.in(roomList).socketsLeave(roomList);
    await dropSessionForBots(this.io, sessionId);

    try {
      // Webhook accounts belong to the session only: they go with it, in the same transaction and
      // with its channels locked (webhook creation locks its channel), so none is left behind.
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT 1 FROM "Channel" WHERE "sessionId" = ${sessionId}::uuid FOR UPDATE`;
        await deleteWebhookAccountsTx(tx, { sessionId });
        await tx.session.delete({ where: { id: sessionId } }); // cascades members, channels, messages, bans, attachments
      });
    } catch (err) {
      reopenSessionForBots(sessionId); // the session still exists: don't hide it from its bots forever
      throw err;
    }

    const pipeline = redis.pipeline();
    pipeline.del(K.presence(sessionId), K.host(sessionId));
    for (const c of channels) pipeline.del(K.voice(c.id), K.screens(c.id), K.vflags(c.id));
    await pipeline.exec();
    const connKeys = await scanKeys(`conns:${sessionId}:*`);
    if (connKeys.length) await redis.del(...connKeys);

    await Promise.all(channels.filter((c) => c.type === 'VOICE').map((c) => deleteRoom(roomName(sessionId, c.id))));
    const keys = attachments.flatMap((a) => [a.storageKey, a.thumbnailKey].filter(Boolean) as string[]);
    await deleteKeys(keys).catch(() => {});
    await deletePrefix(`sessions/${sessionId}/`).catch(() => {});
  }

  /** Owner deletes the session outright (also for set sessions), or it expired after sleeping too long. */
  async deleteSession(sessionId: string, reason: 'deleted' | 'expired' = 'deleted') {
    await withLock(`sess:${sessionId}`, () => this.destroy(sessionId, reason));
  }

  // ---------------------------------------------------------------- recovery

  /**
   * On boot, sockets from before the restart are gone. Give every previously
   * present user one grace period to reconnect, and check sessions with nobody.
   */
  async recover() {
    const connKeys = await scanKeys('conns:*');
    if (connKeys.length) await redis.del(...connKeys);
    const presenceKeys = await scanKeys('pres:*');
    for (const key of presenceKeys) {
      const sessionId = key.slice('pres:'.length);
      for (const userId of await redis.zrange(key, 0, -1)) {
        this.schedule(`${sessionId}:${userId}`, this.graceMs, async () => {
          if ((await redis.scard(K.conns(sessionId, userId))) === 0) await this.leave(sessionId, userId, { ifIdle: true });
        });
      }
    }
    const active = await prisma.session.findMany({ where: { state: 'ACTIVE' }, select: { id: true } });
    for (const s of active) {
      if (!presenceKeys.includes(K.presence(s.id))) this.scheduleEmptyCheck(s.id);
    }
  }

  // ---------------------------------------------------------------- timers

  private schedule(key: string, ms: number, fn: () => Promise<void>) {
    this.cancelTimer(key);
    const t = setTimeout(() => {
      this.timers.delete(key);
      fn().catch((err) => console.error(`[hub] timer ${key} failed`, err));
    }, ms);
    t.unref?.();
    this.timers.set(key, t);
  }

  private cancelTimer(key: string) {
    const t = this.timers.get(key);
    if (t) {
      clearTimeout(t);
      this.timers.delete(key);
    }
  }

  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}


/** Non-blocking replacement for KEYS (which stalls Redis while it walks the whole keyspace). */
async function scanKeys(match: string): Promise<string[]> {
  const out: string[] = [];
  let cursor = '0';
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', match, 'COUNT', 200);
    out.push(...batch);
    cursor = next;
  } while (cursor !== '0');
  return [...new Set(out)];
}
