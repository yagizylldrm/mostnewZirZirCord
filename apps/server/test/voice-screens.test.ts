import { createHash } from 'node:crypto';
import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { env } from '../src/env';
import { roomName } from '../src/voice/livekit';
import { Client, startServer } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
const mk = () => {
  const c = new Client(base);
  clients.push(c);
  return c;
};
beforeAll(async () => ({ app, base } = await startServer()));
afterAll(async () => {
  clients.forEach((c) => c.close());
  await app.close();
});

/** Sends a LiveKit webhook signed the way LiveKit signs it. */
async function webhook(event: Record<string, unknown>) {
  const body = JSON.stringify({ id: `EV_${Math.random()}`, createdAt: String(Math.floor(Date.now() / 1000)), ...event });
  const at = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
  at.sha256 = createHash('sha256').update(body).digest('base64');
  const res = await fetch(base + '/webhooks/livekit', {
    method: 'POST',
    headers: { 'content-type': 'application/webhook+json', authorization: await at.toJwt() },
    body,
  });
  expect(res.status).toBe(200);
}

describe('screen share in the sidebar', () => {
  it('tells everyone in the session who is sharing, also people not in the call', async () => {
    const a = await (await mk().guest('Sharer')).connect();
    const b = await (await mk().guest('Watcher')).connect();
    const s = (await a.req('POST', '/sessions', { name: 'Screens' })).body.session;
    const snapA = await a.enter(s.id);
    await b.req('POST', '/sessions/join', { code: s.code });
    await b.enter(s.id);
    const voice = snapA.channels.find((c) => c.type === 'VOICE')!;
    const room = { name: roomName(s.id, voice.id), sid: 'RM_x' };

    await webhook({ event: 'track_published', room, participant: { identity: a.userId }, track: { sid: 'TR_1', source: TrackSource.SCREEN_SHARE } });
    const on = await b.waitFor('voice:screens', (p) => p.channelId === voice.id && p.sharers.includes(a.userId));
    expect(on.sharers).toEqual([a.userId]);

    // Camera tracks don't count; a late joiner sees the sharer in their snapshot.
    await webhook({ event: 'track_published', room, participant: { identity: b.userId }, track: { sid: 'TR_2', source: TrackSource.CAMERA } });
    const c = await (await mk().guest('Late')).connect();
    await c.req('POST', '/sessions/join', { code: s.code });
    expect((await c.enter(s.id)).screens[voice.id]).toEqual([a.userId]);

    b.clearEvents();
    await webhook({ event: 'track_unpublished', room, participant: { identity: a.userId }, track: { sid: 'TR_1', source: TrackSource.SCREEN_SHARE } });
    const off = await b.waitFor('voice:screens', (p) => p.channelId === voice.id);
    expect(off.sharers).toEqual([]);

    // Leaving the call also clears it.
    await webhook({ event: 'track_published', room, participant: { identity: a.userId }, track: { sid: 'TR_3', source: TrackSource.SCREEN_SHARE } });
    await b.waitFor('voice:screens', (p) => p.sharers.length === 1);
    b.clearEvents();
    await webhook({ event: 'participant_left', room, participant: { identity: a.userId } });
    expect((await b.waitFor('voice:screens', (p) => p.channelId === voice.id)).sharers).toEqual([]);
  });
});

describe('mute and deafen icons', () => {
  it('shows my own mute / deafen to everyone in the session and clears it when I leave', async () => {
    const a = await (await mk().guest('Talker')).connect();
    const b = await (await mk().guest('Listener')).connect();
    const outsider = await (await mk().guest('Outsider')).connect();
    const s = (await a.req('POST', '/sessions', { name: 'Flags' })).body.session;
    const snapA = await a.enter(s.id);
    await b.req('POST', '/sessions/join', { code: s.code });
    await b.enter(s.id);
    const voice = snapA.channels.find((c) => c.type === 'VOICE')!;
    const room = { name: roomName(s.id, voice.id), sid: 'RM_f' };
    await webhook({ event: 'participant_joined', room, participant: { identity: a.userId } });

    a.socket!.emit('voice:self', { channelId: voice.id, muted: true, deafened: false });
    const muted = await b.waitFor('voice:flags', (p) => p.channelId === voice.id && p.flags[a.userId]?.muted);
    expect(muted.flags[a.userId]).toEqual({ muted: true, deafened: false });

    a.socket!.emit('voice:self', { channelId: voice.id, muted: true, deafened: true });
    await b.waitFor('voice:flags', (p) => p.flags[a.userId]?.deafened);

    // A late joiner gets it in the snapshot.
    const c = await (await mk().guest('Latecomer')).connect();
    await c.req('POST', '/sessions/join', { code: s.code });
    expect((await c.enter(s.id)).voiceFlags[voice.id][a.userId]).toEqual({ muted: true, deafened: true });

    // Not a member: ignored. Bad payloads: ignored.
    outsider.socket!.emit('voice:self', { channelId: voice.id, muted: true, deafened: true });
    a.socket!.emit('voice:self', { channelId: voice.id, muted: 'yes', deafened: true } as never);
    await new Promise((r) => setTimeout(r, 300));
    const snap = await c.enter(s.id);
    expect(Object.keys(snap.voiceFlags[voice.id])).toEqual([a.userId]);

    // Leaving the channel clears the icons.
    b.clearEvents();
    await webhook({ event: 'participant_left', room, participant: { identity: a.userId } });
    expect((await b.waitFor('voice:flags', (p) => p.channelId === voice.id)).flags).toEqual({});
  });
});
