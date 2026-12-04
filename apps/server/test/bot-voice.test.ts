import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Room } from '@livekit/rtc-node';
import type { FastifyInstance } from 'fastify';
import { AccessToken } from 'livekit-server-sdk';
import { ZirZirBot } from '../../../packages/bot-sdk/src';
import { VoiceConnection, dispose } from '../../../packages/bot-sdk/src/voice';
import { env } from '../src/env';
import { prisma } from '../src/lib/db';
import { kickBotsFromSessionVoice, metadataSaysBot, reconcileBotParticipant, syncBotVoice } from '../src/bots/voice';
import { roomName, roomService } from '../src/voice/livekit';
import { Client, startServer, validName } from './helpers';

/**
 * Voice bots against the local LiveKit from docker compose (development keys, never a
 * production instance): real connections, real removals.
 */
let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
const bots: ZirZirBot[] = [];
const voices: VoiceConnection[] = [];
const rawRooms: Room[] = [];
beforeAll(async () => {
  ({ app, base } = await startServer());
  env.BOTS_ENABLED = true;
});
afterAll(async () => {
  env.BOTS_ENABLED = false;
  await Promise.all(voices.map((v) => v.leave().catch(() => {})));
  await Promise.all(rawRooms.map((r) => r.disconnect().catch(() => {})));
  bots.forEach((b) => b.destroy());
  clients.forEach((c) => c.close());
  await dispose();
  await app.close();
});

async function setup(name: string, scopes: string[]) {
  const owner = await (await new Client(base).register(name)).connect();
  clients.push(owner);
  const s = (await owner.req('POST', '/sessions', { name: 'VoiceBots', isSet: false })).body.session;
  await owner.enter(s.id);
  await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: true, requireBotApproval: false });
  const voice = (await owner.req('POST', `/sessions/${s.id}/channels`, { type: 'VOICE', name: 'Lounge' })).body.channel;
  const made = await owner.req('POST', '/me/bots', { displayName: validName(`Vb${randomUUID().slice(0, 6)}`), scopes });
  const bot = new ZirZirBot({ token: made.body.token, apiUrl: base });
  bot.on('error', () => {});
  bots.push(bot);
  await bot.join(s.code);
  return { owner, s, voice, bot, botId: made.body.bot.user.id as string, token: made.body.token as string };
}

const decode = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());

async function participants(room: string) {
  return (await roomService.listParticipants(room).catch(() => [])).map((p) => p.identity);
}

async function until(check: () => Promise<boolean>, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function joinVoice(bot: ZirZirBot, channelId: string) {
  const vc = await VoiceConnection.join(bot, channelId);
  voices.push(vc);
  return vc;
}

describe('voice bots', () => {
  it('voice tokens follow scopes, live 2 minutes, and need a person in the session', async () => {
    const { owner, s, voice, bot } = await setup('VbToken', ['voice.connect', 'voice.listen']);
    const t = await bot.rest.request<{ token: string; room: string }>('POST', `/channels/${voice.id}/voice-token`);
    const claims = decode(t.token);
    expect(claims.exp - claims.nbf).toBeLessThanOrEqual(120);
    expect(claims.video).toMatchObject({ room: roomName(s.id, voice.id), roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false });
    expect(claims.video.canPublishSources ?? []).toEqual([]);
    expect(JSON.parse(claims.metadata).bot).toBe(true);

    const mute = await setup('VbNoVoice', ['messages.read']);
    await expect(mute.bot.rest.request('POST', `/channels/${mute.voice.id}/voice-token`)).rejects.toMatchObject({ code: 'bot_scope' });
    await mute.owner.exit(mute.s.id);

    // Nobody present: bots can't keep the session's voice going (a set session, so it stays).
    await owner.req('PATCH', `/sessions/${s.id}`, { isSet: true });
    await owner.exit(s.id);
    await expect(bot.rest.request('POST', `/channels/${voice.id}/voice-token`)).rejects.toMatchObject({ code: 'not_present' });
  });

  it('speaking needs voice.speak; revoking it takes the right away in LiveKit', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbSpeak', ['voice.connect', 'voice.speak']);
    const t = decode((await bot.rest.request<{ token: string }>('POST', `/channels/${voice.id}/voice-token`)).token);
    expect(t.video).toMatchObject({ canPublish: true, canSubscribe: false });
    const vc = await joinVoice(bot, voice.id);
    const room = roomName(s.id, voice.id);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    const player = await vc.createPlayer();
    await player.play(new Int16Array(48_000 * 2 * 0.05)); // 50 ms of silence
    expect((await roomService.getParticipant(room, botId)).permission?.canPublish).toBe(true);

    await owner.req('POST', `/sessions/${s.id}/bots/${botId}/grant`, { scopes: ['voice.connect'] });
    expect(await until(async () => (await roomService.getParticipant(room, botId)).permission?.canPublish === false)).toBe(true);
    await owner.exit(s.id);
  });

  it('revoking voice.connect, removing the bot or rotating its token removes it from voice', async () => {
    const a = await setup('VbRevoke', ['voice.connect']);
    const vc = await joinVoice(a.bot, a.voice.id);
    const gone = new Promise((res) => vc.once('disconnected', res));
    const room = roomName(a.s.id, a.voice.id);
    expect(await until(async () => (await participants(room)).includes(a.botId))).toBe(true);
    await a.owner.req('POST', `/sessions/${a.s.id}/bots/${a.botId}/grant`, { scopes: [] });
    await gone;
    expect(await until(async () => !(await participants(room)).includes(a.botId))).toBe(true);

    const b = await setup('VbRemove', ['voice.connect']);
    await joinVoice(b.bot, b.voice.id);
    const roomB = roomName(b.s.id, b.voice.id);
    expect(await until(async () => (await participants(roomB)).includes(b.botId))).toBe(true);
    await b.owner.req('DELETE', `/sessions/${b.s.id}/bots/${b.botId}`);
    expect(await until(async () => !(await participants(roomB)).includes(b.botId))).toBe(true);

    const c = await setup('VbRotate', ['voice.connect']);
    await joinVoice(c.bot, c.voice.id);
    const roomC = roomName(c.s.id, c.voice.id);
    expect(await until(async () => (await participants(roomC)).includes(c.botId))).toBe(true);
    await c.owner.req('POST', `/me/bots/${c.botId}/token`);
    expect(await until(async () => !(await participants(roomC)).includes(c.botId))).toBe(true);
    for (const x of [a, b, c]) await x.owner.exit(x.s.id);
  });

  it('participant_joined re-checks a bot whose token outlived its access', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbWebhook', ['voice.connect']);
    await joinVoice(bot, voice.id);
    const room = roomName(s.id, voice.id);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    // Revoked behind the server's back (no refresh ran), as if the token was issued just before.
    await prisma.sessionBot.update({ where: { sessionId_botId: { sessionId: s.id, botId } }, data: { grantedScopes: [] } });

    const body = JSON.stringify({ event: 'participant_joined', room: { name: room }, participant: { identity: botId }, id: randomUUID(), createdAt: Math.floor(Date.now() / 1000) });
    const at = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    const res = await fetch(`${base}/webhooks/livekit`, { method: 'POST', headers: { 'content-type': 'application/webhook+json', authorization: await at.toJwt() }, body });
    expect(res.status).toBe(200);
    expect(await until(async () => !(await participants(room)).includes(botId))).toBe(true);

    // Unsigned webhooks are refused.
    const bad = await fetch(`${base}/webhooks/livekit`, { method: 'POST', headers: { 'content-type': 'application/webhook+json', authorization: 'nope' }, body });
    expect(bad.status).toBe(401);
    await owner.exit(s.id);
  });

  /** Connects with a voice token the bot fetched earlier (as a client holding it could). */
  async function connectRaw(url: string, token: string) {
    const r = new Room();
    rawRooms.push(r);
    await r.connect(url, token, { autoSubscribe: false, dynacast: false });
    return r;
  }

  /** What LiveKit's participant_joined webhook would carry, signed with the dev keys. */
  async function sendJoinedWebhook(room: string, identity: string) {
    const p = await roomService.getParticipant(room, identity);
    const body = JSON.stringify({ event: 'participant_joined', room: { name: room }, participant: { identity, metadata: p.metadata, permission: p.permission }, id: randomUUID(), createdAt: Math.floor(Date.now() / 1000) });
    const at = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    return fetch(`${base}/webhooks/livekit`, { method: 'POST', headers: { 'content-type': 'application/webhook+json', authorization: await at.toJwt() }, body });
  }

  it('a voice token from before a token rotation is refused on join', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbGen', ['voice.connect']);
    const t = await bot.rest.request<{ url: string; token: string }>('POST', `/channels/${voice.id}/voice-token`);
    await owner.req('POST', `/me/bots/${botId}/token`);
    const room = roomName(s.id, voice.id);
    await connectRaw(t.url, t.token); // the old credential still opens LiveKit…
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    expect((await sendJoinedWebhook(room, botId)).status).toBe(200); // …but the join check removes it
    expect(await until(async () => !(await participants(room)).includes(botId))).toBe(true);
    await owner.exit(s.id);
  });

  it('a voice token of a deleted bot is refused, by the join check and the periodic check', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbDeleted', ['voice.connect']);
    const t = await bot.rest.request<{ url: string; token: string }>('POST', `/channels/${voice.id}/voice-token`);
    expect(JSON.parse(decode(t.token).metadata).gen).toBe((await prisma.botToken.findUniqueOrThrow({ where: { botId } })).id);
    expect((await owner.req('DELETE', `/me/bots/${botId}`)).status).toBe(200);
    const room = roomName(s.id, voice.id);
    await connectRaw(t.url, t.token);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    // The periodic check (voice/sync.ts) finds it by its signed metadata although its row is gone.
    for (const p of await roomService.listParticipants(room)) if (metadataSaysBot(p.metadata)) await reconcileBotParticipant(s.id, voice.id, p);
    expect(await until(async () => !(await participants(room)).includes(botId))).toBe(true);
    await connectRaw(t.url, t.token);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    await sendJoinedWebhook(room, botId);
    expect(await until(async () => !(await participants(room)).includes(botId))).toBe(true);
    await owner.exit(s.id);
  });

  it('a failing room call waits for the others before the next change runs', async () => {
    const { owner, s, bot, botId } = await setup('VbSettle', ['voice.connect']);
    const v1 = (await owner.req('POST', `/sessions/${s.id}/channels`, { type: 'VOICE', name: 'One' })).body.channel;
    const v2 = (await owner.req('POST', `/sessions/${s.id}/channels`, { type: 'VOICE', name: 'Two' })).body.channel;
    for (const v of [v1, v2]) await bot.rest.request('POST', `/channels/${v.id}/voice-token`); // the bot could be in both
    let slowDone = 0;
    const spy = vi
      .spyOn(roomService, 'updateParticipant')
      .mockImplementation((async (room: string) => {
        if (room === roomName(s.id, v1.id)) throw Object.assign(new Error('livekit down'), { status: 503 });
        await new Promise((r) => setTimeout(r, 300));
        slowDone = Date.now();
        return {} as any;
      }) as any);
    try {
      const err = await syncBotVoice(s.id, botId).then(() => null, (e: Error) => e);
      expect(err?.message).toBe('livekit down');
      expect(slowDone).toBeGreaterThan(0); // settled before the queue moved on
    } finally {
      spy.mockRestore();
    }
    await owner.exit(s.id);
  });

  it('a voice token for a deleted channel is refused on join', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbGoneCh', ['voice.connect']);
    const t = await bot.rest.request<{ url: string; token: string }>('POST', `/channels/${voice.id}/voice-token`);
    await owner.req('DELETE', `/channels/${voice.id}`);
    const room = roomName(s.id, voice.id);
    await connectRaw(t.url, t.token);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    await sendJoinedWebhook(room, botId);
    expect(await until(async () => !(await participants(room)).includes(botId))).toBe(true);
    await owner.exit(s.id);
  });

  it('the periodic check repairs a removal that never reached LiveKit', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbRepair', ['voice.connect', 'voice.listen']);
    await joinVoice(bot, voice.id);
    const room = roomName(s.id, voice.id);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    // The revocation is in the database, but LiveKit was never told (as if it had been down).
    await prisma.sessionBot.update({ where: { sessionId_botId: { sessionId: s.id, botId } }, data: { grantedScopes: ['voice.connect'] } });
    // What voice/sync.ts does for each bot participant it lists:
    for (const p of await roomService.listParticipants(room)) if (p.identity === botId) await reconcileBotParticipant(s.id, voice.id, p);
    expect((await roomService.getParticipant(room, botId)).permission?.canSubscribe).toBe(false);
    await owner.exit(s.id);
  });

  it('an older access read never overwrites a newer revocation', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbRace', ['voice.connect', 'voice.listen']);
    await joinVoice(bot, voice.id);
    const room = roomName(s.id, voice.id);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    const info = await roomService.getParticipant(room, botId);
    // Hold the join check's first access read, revoke meanwhile, then let it go.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = prisma.sessionBot.findUnique.bind(prisma.sessionBot);
    const spy = vi.spyOn(prisma.sessionBot, 'findUnique').mockImplementationOnce((async (args: any) => {
      await gate;
      return real(args);
    }) as any);
    try {
      const check = reconcileBotParticipant(s.id, voice.id, info);
      await new Promise((r) => setTimeout(r, 150)); // the check is now holding its (old) read
      expect(spy).toHaveBeenCalledTimes(1);
      const revoke = owner.req('POST', `/sessions/${s.id}/bots/${botId}/grant`, { scopes: ['voice.connect'] });
      await new Promise((r) => setTimeout(r, 100));
      release();
      await Promise.all([check, revoke]);
    } finally {
      spy.mockRestore();
    }
    expect(await until(async () => (await roomService.getParticipant(room, botId)).permission?.canSubscribe === false)).toBe(true);
    await new Promise((r) => setTimeout(r, 300));
    expect((await roomService.getParticipant(room, botId)).permission?.canSubscribe).toBe(false);
    await owner.exit(s.id);
  });

  it("people's voice tokens keep the general rate limit", async () => {
    const owner = await (await new Client(base).register('VbPeople')).connect();
    clients.push(owner);
    const s = (await owner.req('POST', '/sessions', { name: 'PeopleVoice' })).body.session;
    await owner.enter(s.id);
    const v = (await owner.req('POST', `/sessions/${s.id}/channels`, { type: 'VOICE', name: 'Talk' })).body.channel;
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await owner.req('POST', `/channels/${v.id}/voice-token`)).status;
    expect(last).toBe(200);
    await owner.exit(s.id);
  });

  it('bots leave voice when no person is left in the session', async () => {
    const { owner, s, voice, bot, botId } = await setup('VbEmpty', ['voice.connect']);
    await owner.req('PATCH', `/sessions/${s.id}`, { isSet: true }); // set sessions go to sleep instead of closing
    await joinVoice(bot, voice.id);
    const room = roomName(s.id, voice.id);
    expect(await until(async () => (await participants(room)).includes(botId))).toBe(true);
    await owner.exit(s.id);
    // The empty check (grace period + a few seconds) puts the session to sleep and removes the bot.
    expect(await until(async () => !(await participants(room)).includes(botId), 20_000)).toBe(true);
    expect((await prisma.session.findUniqueOrThrow({ where: { id: s.id } })).state).toBe('DORMANT');
    await kickBotsFromSessionVoice(s.id); // idempotent
  });
});
