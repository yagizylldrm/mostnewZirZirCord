import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client, resetSpam, sleep, startServer } from './helpers';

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

async function setup() {
  const a = await (await mk().guest('Author')).connect();
  const b = await (await mk().guest('Reader')).connect();
  const s = (await a.req('POST', '/sessions', { name: 'Notify' })).body.session;
  const snap = await a.enter(s.id);
  await b.req('POST', '/sessions/join', { code: s.code });
  const text = snap.channels.find((c) => c.type === 'TEXT')!;
  return { a, b, s, text };
}

/** Sends a message and returns the notifications B got for it (after a short wait). */
async function sendAndCollect(a: Client, b: Client, channelId: string, content: string) {
  b.clearEvents();
  const msg = (await a.req('POST', `/channels/${channelId}/messages`, { content })).body.message;
  await resetSpam(a.userId);
  await sleep(250);
  return b.events.filter(([e, p]) => e === 'notify' && p.messageId === msg.id).map(([, p]) => p);
}

describe('notifications', () => {
  it('reach members who are not looking at the session, with readable text', async () => {
    const { a, b, text } = await setup(); // b joined but never entered (no session room)
    const got = await sendAndCollect(a, b, text.id, `hello <@${b.userId}>!`);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ channelId: text.id, channelName: 'general', authorName: 'Author', text: 'hello @Reader!', isMention: true });
    // The author never notifies themselves.
    expect(a.events.some(([e]) => e === 'notify')).toBe(false);
  });

  it('“only my mentions” ignores @everyone; “only @mentions” does not', async () => {
    const { a, b, s, text } = await setup();
    await b.req('PATCH', `/sessions/${s.id}/notifications`, { level: 'USER_MENTIONS' });
    expect(await sendAndCollect(a, b, text.id, 'plain')).toHaveLength(0);
    expect(await sendAndCollect(a, b, text.id, 'hey @everyone')).toHaveLength(0);
    expect(await sendAndCollect(a, b, text.id, `hey <@${b.userId}>`)).toHaveLength(1);
    await b.req('PATCH', `/sessions/${s.id}/notifications`, { level: 'MENTIONS' });
    expect(await sendAndCollect(a, b, text.id, 'hey @everyone')).toHaveLength(1);
    expect(await sendAndCollect(a, b, text.id, 'plain')).toHaveLength(0);
  });

  it('a channel setting overrides the session; mutes silence everything', async () => {
    const { a, b, s, text } = await setup();
    await b.req('PATCH', `/sessions/${s.id}/notifications`, { level: 'MENTIONS' });
    expect((await b.req('PUT', `/channels/${text.id}/notify`, { level: 'ALL' })).status).toBe(200);
    expect(await sendAndCollect(a, b, text.id, 'plain')).toHaveLength(1);
    await b.req('PUT', `/channels/${text.id}/notify`, { level: 'NONE' });
    expect(await sendAndCollect(a, b, text.id, `hey <@${b.userId}>`)).toHaveLength(0);
    await b.req('PUT', `/channels/${text.id}/notify`, { level: null }); // back to the session level
    expect(await sendAndCollect(a, b, text.id, `hey <@${b.userId}>`)).toHaveLength(1);
    expect((await b.req('PUT', `/channels/${text.id}/notify`, { level: 'LOUD' })).status).toBe(400);

    await b.req('PUT', `/channels/${text.id}/mute`, { mutedUntil: null });
    expect(await sendAndCollect(a, b, text.id, `hey <@${b.userId}>`)).toHaveLength(0);
    await b.req('DELETE', `/channels/${text.id}/mute`);
    await b.req('PATCH', `/sessions/${s.id}/notifications`, { mutedUntil: new Date(Date.now() + 60_000).toISOString() });
    expect(await sendAndCollect(a, b, text.id, `hey <@${b.userId}>`)).toHaveLength(0);
  });

  it('the snapshot carries my channel levels', async () => {
    const { b, s, text } = await setup();
    await b.req('PUT', `/channels/${text.id}/notify`, { level: 'USER_MENTIONS' });
    expect((await b.enter(s.id)).channelNotify).toEqual({ [text.id]: 'USER_MENTIONS' });
  });
});
