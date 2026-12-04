import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as ioc, type Socket } from 'socket.io-client';
import { env } from '../src/env';
import { prisma } from '../src/lib/db';
import { botRooms, dropSessionForBots, refreshBotAccess, refreshSessionBots } from '../src/bots/gateway';
import { deleteUserAccount } from '../src/users/deletion';
import { Client, startServer, validName } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
const bots: BotConn[] = [];
const mk = () => {
  const c = new Client(base);
  clients.push(c);
  return c;
};
beforeAll(async () => {
  ({ app, base } = await startServer());
  env.BOTS_ENABLED = true;
});
afterAll(async () => {
  env.BOTS_ENABLED = false;
  clients.forEach((c) => c.close());
  bots.forEach((b) => b.socket.disconnect());
  await app.close();
});

const person = async (name: string) => (await mk().register(name)).connect();

async function asBot(token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'x-zz-client': 'bot/test', authorization: `Bot ${token}`, 'x-forwarded-for': `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function makeBot(owner: Client, scopes: string[]) {
  const r = await owner.req('POST', '/me/bots', { displayName: validName(`Gw${randomUUID().slice(0, 6)}`), scopes });
  expect(r.status).toBe(200);
  return { id: r.body.bot.user.id as string, token: r.body.token as string };
}

/** A session with bots allowed (no approval) and the owner present. */
async function setup(ownerName: string, scopes: string[], settings: Record<string, unknown> = { allowBots: true, requireBotApproval: false }) {
  const owner = await person(ownerName);
  const s = (await owner.req('POST', '/sessions', { name: 'Gateway' })).body.session;
  const snap = await owner.enter(s.id);
  expect((await owner.req('PATCH', `/sessions/${s.id}`, settings)).status).toBe(200);
  const text = snap.channels.find((c: any) => c.type === 'TEXT')!;
  const bot = await makeBot(owner, scopes);
  await asBot(bot.token, 'POST', '/sessions/join', { code: s.code });
  return { owner, s, text, bot };
}

class BotConn {
  events: Array<[string, any]> = [];
  constructor(public socket: Socket) {
    socket.onAny((ev, p) => this.events.push([ev, p]));
  }
  waitFor(event: string, pred: (p: any) => boolean = () => true, timeout = 5000): Promise<any> {
    const found = this.events.find(([e, p]) => e === event && pred(p));
    if (found) return Promise.resolve(found[1]);
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`timeout waiting for ${event}`)), timeout);
      const h = (ev: string, p: any) => {
        if (ev === event && pred(p)) {
          clearTimeout(t);
          this.socket.offAny(h);
          res(p);
        }
      };
      this.socket.onAny(h);
    });
  }
  /** Waits a moment and returns the events of this type that arrived. */
  async seen(event: string, ms = 400) {
    await new Promise((r) => setTimeout(r, ms));
    return this.events.filter(([e]) => e === event).map(([, p]) => p);
  }
}

function connectBot(token: string, client = 'bot/test'): Promise<BotConn> {
  const socket = ioc(base, { auth: { token, client }, transports: ['websocket'], forceNew: true, reconnection: false });
  const conn = new BotConn(socket);
  bots.push(conn);
  return new Promise((res, rej) => {
    socket.once('connect', () => res(conn));
    socket.once('connect_error', rej);
  });
}

describe('bot gateway', () => {
  it('a bot connects with its token only and gets what it can see', async () => {
    const { owner, s, text, bot } = await setup('GwReady', ['messages.read']);
    const b = await connectBot(bot.token);
    const ready = await b.waitFor('bot:ready');
    expect(ready.user.id).toBe(bot.id);
    expect(ready.user.isBot).toBe(true);
    expect(ready.sessions).toHaveLength(1);
    expect(ready.sessions[0]).toMatchObject({ sessionId: s.id, scopes: ['messages.read'] });
    expect(ready.sessions[0].channels.map((c: any) => c.id)).toContain(text.id);

    // A person's token on a bot connection, and a bot token on a person's connection: refused.
    await expect(connectBot(owner.token)).rejects.toThrow('unauthorized');
    await expect(connectBot(bot.token, 'web/test')).rejects.toThrow('unauthorized');
    await expect(connectBot('zzb_' + 'x'.repeat(43))).rejects.toThrow('unauthorized');
    env.BOTS_ENABLED = false;
    try {
      await expect(connectBot(bot.token)).rejects.toThrow('bots_disabled');
    } finally {
      env.BOTS_ENABLED = true;
    }
    await owner.exit(s.id);
  });

  it('events follow scopes: messages with messages.read, nothing of people-only events', async () => {
    const { owner, s, text, bot } = await setup('GwScopes', ['messages.read']);
    const noRead = await makeBot(owner, ['messages.write']);
    await asBot(noRead.token, 'POST', '/sessions/join', { code: s.code });
    const reader = await connectBot(bot.token);
    const blind = await connectBot(noRead.token);
    await reader.waitFor('bot:ready');
    await blind.waitFor('bot:ready');

    owner.socket!.emit('typing', text.id);
    const sent = await owner.req('POST', `/channels/${text.id}/messages`, { content: 'hello bots' });
    const got = await reader.waitFor('message:new', (m) => m.id === sent.body.message.id);
    expect(got.content).toBe('hello bots');
    expect(await blind.seen('message:new')).toHaveLength(0);
    for (const ev of ['typing', 'presence:update', 'notify', 'member:upsert', 'session:updated']) expect(await reader.seen(ev, 0)).toHaveLength(0);

    // Edits, deletes and reactions reach the reader too.
    await owner.req('PUT', `/messages/${sent.body.message.id}/reactions/${encodeURIComponent('👍')}`);
    await reader.waitFor('reaction:update', (p) => p.messageId === sent.body.message.id);
    await owner.req('DELETE', `/messages/${sent.body.message.id}`);
    await reader.waitFor('message:deleted', (p) => p.messageId === sent.body.message.id);
    await owner.exit(s.id);
  });

  it('a pending bot and a bot from another session see nothing', async () => {
    const { owner, s, text, bot } = await setup('GwPending', ['messages.read'], { allowBots: true });
    const other = await setup('GwOther', ['messages.read']);
    const pending = await connectBot(bot.token);
    const outsider = await connectBot(other.bot.token);
    expect((await pending.waitFor('bot:ready')).sessions).toHaveLength(0);
    await outsider.waitFor('bot:ready');
    await owner.req('POST', `/channels/${text.id}/messages`, { content: 'secret' });
    expect(await pending.seen('message:new')).toHaveLength(0);
    expect(await outsider.seen('message:new', 0)).toHaveLength(0);

    // Approval opens the stream at once, without reconnecting.
    expect((await owner.req('POST', `/sessions/${s.id}/bots/${bot.id}/grant`, { scopes: ['messages.read'] })).status).toBe(200);
    await pending.waitFor('bot:session', (a) => a.sessionId === s.id && a.scopes.includes('messages.read'));
    const m = await owner.req('POST', `/channels/${text.id}/messages`, { content: 'now visible' });
    await pending.waitFor('message:new', (x) => x.id === m.body.message.id);
    await owner.exit(s.id);
    await other.owner.exit(other.s.id);
  });

  it('revoking a scope, removing the bot or turning bots off stops events at once', async () => {
    const { owner, s, text, bot } = await setup('GwRevoke', ['messages.read', 'members.read']);
    const b = await connectBot(bot.token);
    await b.waitFor('bot:ready');

    await owner.req('POST', `/sessions/${s.id}/bots/${bot.id}/grant`, { scopes: ['members.read'] });
    await b.waitFor('bot:session', (a) => a.sessionId === s.id && !a.scopes.includes('messages.read'));
    await owner.req('POST', `/channels/${text.id}/messages`, { content: 'after revoke' });
    expect(await b.seen('message:new')).toHaveLength(0);

    await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: false });
    await b.waitFor('bot:session_removed', (p) => p.sessionId === s.id);
    const joiner = await person('GwJoiner');
    await joiner.req('POST', '/sessions/join', { code: s.code });
    expect(await b.seen('member:upsert')).toHaveLength(0);

    await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: true });
    await b.waitFor('bot:session', (a) => a.sessionId === s.id && a.scopes.includes('members.read'));
    b.events = [];
    await owner.req('DELETE', `/sessions/${s.id}/bots/${bot.id}`);
    await b.waitFor('bot:session_removed', (p) => p.sessionId === s.id);
    const joiner2 = await person('GwJoiner2');
    await joiner2.req('POST', '/sessions/join', { code: s.code });
    expect(await b.seen('member:upsert')).toHaveLength(0);
    await owner.exit(s.id);
  });

  it('members.read gets member events; a channel ban hides that channel', async () => {
    const { owner, s, text, bot } = await setup('GwMembers', ['messages.read', 'members.read']);
    const b = await connectBot(bot.token);
    await b.waitFor('bot:ready');
    const joiner = await person('GwMember');
    await joiner.req('POST', '/sessions/join', { code: s.code });
    await joiner.enter(s.id);
    await b.waitFor('member:upsert', (p) => p.member.user.id === joiner.userId);
    expect((await asBot(bot.token, 'GET', `/sessions/${s.id}/members`)).body.members.length).toBeGreaterThanOrEqual(3);

    expect((await owner.req('POST', `/channels/${text.id}/bans/${bot.id}`, {})).status).toBe(200);
    await b.waitFor('bot:session', (a) => !a.channels.some((c: any) => c.id === text.id));
    await owner.req('POST', `/channels/${text.id}/messages`, { content: 'not for the bot' });
    expect(await b.seen('message:new')).toHaveLength(0);
    await joiner.exit(s.id);
    await owner.exit(s.id);
  });

  it('voice events only for voice channels the bot may see', async () => {
    const { owner, s, bot } = await setup('GwVoice', ['voice.connect']);
    const v1 = (await owner.req('POST', `/sessions/${s.id}/channels`, { type: 'VOICE', name: 'Allowed' })).body.channel;
    const v2 = (await owner.req('POST', `/sessions/${s.id}/channels`, { type: 'VOICE', name: 'Banned' })).body.channel;
    const b = await connectBot(bot.token);
    await b.waitFor('bot:session', (a) => a.channels.some((c: any) => c.id === v2.id)).catch(() => b.waitFor('bot:ready'));
    expect((await owner.req('POST', `/channels/${v2.id}/bans/${bot.id}`, {})).status).toBe(200);
    await b.waitFor('bot:session', (a) => !a.channels.some((c: any) => c.id === v2.id));
    await app.hub.setVoiceParticipant(s.id, v2.id, owner.userId, true);
    await app.hub.setVoiceParticipant(s.id, v1.id, owner.userId, true);
    await b.waitFor('voice:state', (p) => p.channelId === v1.id);
    expect((await b.seen('voice:state')).some((p) => p.channelId === v2.id)).toBe(false);
    await app.hub.setVoiceParticipant(s.id, v1.id, owner.userId, false);
    await app.hub.setVoiceParticipant(s.id, v2.id, owner.userId, false);
    await owner.exit(s.id);
  });

  it("a write-only bot can't read reactions through REST answers", async () => {
    const { owner, s, text, bot } = await setup('GwWriteOnly', ['messages.write']);
    const theirs = await owner.req('POST', `/channels/${text.id}/messages`, { content: 'react to me' });
    await owner.req('PUT', `/messages/${theirs.body.message.id}/reactions/${encodeURIComponent('🔥')}`);
    const del = await asBot(bot.token, 'DELETE', `/messages/${theirs.body.message.id}/reactions/${encodeURIComponent('🔥')}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
    const mine = await asBot(bot.token, 'POST', `/channels/${text.id}/messages`, { content: 'mine' });
    await owner.req('PUT', `/messages/${mine.body.message.id}/reactions/${encodeURIComponent('🔥')}`);
    const edited = await asBot(bot.token, 'PATCH', `/messages/${mine.body.message.id}`, { content: 'mine, edited' });
    expect(edited.body.message.reactions).toEqual([]);
    await owner.exit(s.id);
  });

  it('wrong bot tokens on the socket are limited per IP', async () => {
    const ip = `10.66.${Math.floor(Math.random() * 250)}.9`;
    let last = '';
    for (let i = 0; i < 22; i++) {
      const socket = ioc(base, { auth: { token: `zzb_${randomUUID().replace(/-/g, '').padEnd(43, 'b')}`, client: 'bot/test' }, extraHeaders: { 'x-forwarded-for': ip }, transports: ['websocket'], forceNew: true, reconnection: false });
      last = await new Promise<string>((res) => {
        socket.once('connect', () => res('connected'));
        socket.once('connect_error', (e) => res(e.message));
      });
      socket.disconnect();
    }
    expect(last).toBe('rate_limited');
  });

  it('a failed access refresh disconnects the bot instead of keeping old rooms', async () => {
    const { owner, s, bot } = await setup('GwFault', ['messages.read']);
    const b = await connectBot(bot.token);
    await b.waitFor('bot:ready');
    const gone = new Promise((res) => b.socket.once('disconnect', res));
    const spy = vi.spyOn(prisma.sessionBot, 'findUnique').mockRejectedValueOnce(new Error('db down'));
    try {
      await refreshBotAccess(app.io, s.id, bot.id);
    } finally {
      spy.mockRestore();
    }
    await gone;
    await owner.exit(s.id);
  });

  it("a failed session-wide refresh disconnects the session's bots", async () => {
    const { owner, s, bot } = await setup('GwSessFault', ['messages.read']);
    const b = await connectBot(bot.token);
    await b.waitFor('bot:ready');
    const gone = new Promise((res) => b.socket.once('disconnect', res));
    const spy = vi.spyOn(prisma.sessionBot, 'findMany').mockRejectedValueOnce(new Error('db down'));
    try {
      await refreshSessionBots(app.io, s.id);
    } finally {
      spy.mockRestore();
    }
    await gone;
    await owner.exit(s.id);
  });

  it('deleting a bot disconnects it even if the cleanup fails', async () => {
    const { owner, s, bot } = await setup('GwDelFault', ['messages.read']);
    const b = await connectBot(bot.token);
    await b.waitFor('bot:ready');
    const gone = new Promise((res) => b.socket.once('disconnect', res));
    const spy = vi.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('db down'));
    try {
      await expect(deleteUserAccount(app, bot.id)).rejects.toThrow('db down');
    } finally {
      spy.mockRestore();
    }
    await gone;
    await owner.exit(s.id);
  });

  it('a refresh overlapping a session close cannot rejoin its rooms', async () => {
    const { owner, s, bot } = await setup('GwOverlap', ['messages.read']);
    const b = await connectBot(bot.token);
    await b.waitFor('bot:ready');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = prisma.channel.findMany.bind(prisma.channel);
    const spy = vi.spyOn(prisma.channel, 'findMany').mockImplementationOnce((async (args: any) => {
      await gate;
      return real(args);
    }) as any);
    try {
      const refresh = refreshBotAccess(app.io, s.id, bot.id); // reads access, paused mid-way
      await new Promise((r) => setTimeout(r, 50));
      const drop = dropSessionForBots(app.io, s.id);
      release();
      await Promise.all([refresh, drop]);
    } finally {
      spy.mockRestore();
    }
    const [sock] = await app.io.in(botRooms.bot(bot.id)).fetchSockets();
    expect([...sock.rooms].filter((r) => r.includes(s.id))).toEqual([]);
    const order = b.events.filter(([e]) => e === 'bot:session' || e === 'bot:session_removed').map(([e]) => e);
    expect(order.at(-1)).toBe('bot:session_removed');
    await owner.exit(s.id);
  });

  it('connection attempts per bot are limited', async () => {
    const { owner, s, bot } = await setup('GwChurn', []);
    let last = '';
    for (let i = 0; i < 12; i++) {
      const socket = ioc(base, { auth: { token: bot.token, client: 'bot/test' }, transports: ['websocket'], forceNew: true, reconnection: false });
      last = await new Promise<string>((res) => {
        socket.once('connect', () => res('connected'));
        socket.once('connect_error', (e) => res(e.message));
      });
      socket.disconnect();
    }
    expect(last).toBe('rate_limited');
    await owner.exit(s.id);
  });

  it("bots can't send people's events, have at most two connections, and rotation disconnects them", async () => {
    const { owner, s, bot } = await setup('GwLimits', ['messages.read']);
    const a = await connectBot(bot.token);
    await a.waitFor('bot:ready');
    // No handler answers a bot: session:enter never acks.
    const acked = await new Promise((res) => {
      a.socket.emit('session:enter', s.id, () => res(true));
      setTimeout(() => res(false), 400);
    });
    expect(acked).toBe(false);

    const b2 = await connectBot(bot.token);
    await b2.waitFor('bot:ready');
    const third = await connectBot(bot.token);
    await third.waitFor('bot:error', (p) => p.error === 'too_many_connections');
    await new Promise((r) => setTimeout(r, 200));
    expect(third.socket.connected).toBe(false);

    const gone = new Promise((res) => a.socket.once('disconnect', res));
    expect((await owner.req('POST', `/me/bots/${bot.id}/token`)).status).toBe(200);
    await gone;
    await owner.exit(s.id);
  });

  it('bot REST: own messages with messages.write; others only with moderation', async () => {
    const { owner, s, text, bot } = await setup('GwRest', ['messages.read', 'messages.write']);
    const mine = await asBot(bot.token, 'POST', `/channels/${text.id}/messages`, { content: 'bot says hi' });
    expect(mine.status).toBe(200);
    expect((await asBot(bot.token, 'PATCH', `/messages/${mine.body.message.id}`, { content: 'edited' })).status).toBe(200);
    expect((await asBot(bot.token, 'PUT', `/messages/${mine.body.message.id}/reactions/${encodeURIComponent('🎉')}`)).status).toBe(200);
    const theirs = await owner.req('POST', `/channels/${text.id}/messages`, { content: 'owner message' });
    expect((await asBot(bot.token, 'DELETE', `/messages/${theirs.body.message.id}`)).status).toBe(403);
    expect((await asBot(bot.token, 'DELETE', `/messages/${mine.body.message.id}`)).status).toBe(200);
    // members.read not granted.
    expect((await asBot(bot.token, 'GET', `/sessions/${s.id}/members`)).status).toBe(403);
    const sessions = await asBot(bot.token, 'GET', '/bots/@me/sessions');
    expect(sessions.body.sessions[0].sessionId).toBe(s.id);
    await owner.exit(s.id);
  });
});
