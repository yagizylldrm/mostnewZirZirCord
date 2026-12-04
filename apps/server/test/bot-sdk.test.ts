import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { RestClient, ZirZirApiError, ZirZirBot, parseRetryAfter } from '../../../packages/bot-sdk/src';
import { env } from '../src/env';
import { Client, startServer, validName } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
const bots: ZirZirBot[] = [];
beforeAll(async () => {
  ({ app, base } = await startServer());
  env.BOTS_ENABLED = true;
});
afterAll(async () => {
  env.BOTS_ENABLED = false;
  bots.forEach((b) => b.destroy());
  clients.forEach((c) => c.close());
  await app.close();
});

describe('bot SDK (unit)', () => {
  it('reads Retry-After as seconds or a date', () => {
    expect(parseRetryAfter('3')).toBe(3);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });

  it('waits out 429s, gives up after maxRetries, never repeats failed writes', async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: 'rate_limited', message: 'Slow down' }), { status: 429, headers: { 'retry-after': '0' } });
    }) as typeof fetch;
    const rest = new RestClient({ apiUrl: 'http://x', token: 't', clientId: 'bot/test', maxRetries: 2, fetch: fake });
    const err = (await rest.request('GET', '/a').catch((e: unknown) => e)) as ZirZirApiError;
    expect(err).toBeInstanceOf(ZirZirApiError);
    expect(err.code).toBe('rate_limited');
    expect(calls).toBe(3);

    calls = 0;
    const down = (async () => {
      calls++;
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const rest2 = new RestClient({ apiUrl: 'http://x', token: 't', clientId: 'bot/test', maxRetries: 2, fetch: down });
    expect(((await rest2.request('POST', '/a', {}).catch((e: unknown) => e)) as ZirZirApiError).code).toBe('network');
    expect(calls).toBe(1);
  });

  it('a broken success body is an error, an empty one is not', async () => {
    const broken = (async () => new Response('{"message": {"id"', { status: 200 })) as typeof fetch;
    const rest = new RestClient({ apiUrl: 'http://x', token: 't', clientId: 'bot/test', fetch: broken });
    expect(((await rest.request('POST', '/a', {}).catch((e: unknown) => e)) as ZirZirApiError).code).toBe('bad_response');
    const empty = (async () => new Response(null, { status: 204 })) as typeof fetch;
    expect(await new RestClient({ apiUrl: 'http://x', token: 't', clientId: 'bot/test', fetch: empty }).request('DELETE', '/a')).toEqual({});
  });

  it('refuses something that is not a bot token', () => {
    expect(() => new ZirZirBot({ token: 'abc', apiUrl: 'http://x' })).toThrow();
  });
});

describe('bot SDK against the server', () => {
  it('connects, receives messages, replies, and follows access changes', async () => {
    const owner = await (await new Client(base).register('SdkOwner')).connect();
    clients.push(owner);
    const s = (await owner.req('POST', '/sessions', { name: 'SdkSession' })).body.session;
    const snap = await owner.enter(s.id);
    const text = snap.channels.find((c: any) => c.type === 'TEXT')!;
    await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: true });
    const made = await owner.req('POST', '/me/bots', { displayName: validName(`Sdk${randomUUID().slice(0, 5)}`), scopes: ['messages.read', 'messages.write'] });

    const bot = new ZirZirBot({ token: made.body.token, apiUrl: base });
    bots.push(bot);
    expect((await bot.join(s.code)).status).toBe('pending');
    const ready = await bot.connect();
    expect(ready.sessions).toHaveLength(0);

    const approved = new Promise((res) => bot.once('sessionUpdate', res));
    await owner.req('POST', `/sessions/${s.id}/bots/${made.body.bot.user.id}/grant`, { scopes: ['messages.read', 'messages.write'] });
    await approved;
    expect(bot.sessionOf(text.id)?.sessionId).toBe(s.id);

    bot.on('messageCreate', async (m) => {
      if (m.authorId !== bot.user!.id && m.content === '!ping') await bot.reply(m, 'pong');
    });
    const ping = await owner.req('POST', `/channels/${text.id}/messages`, { content: '!ping' });
    const pong = await owner.waitFor('message:new', (m) => m.replyToId === ping.body.message.id);
    expect(pong.content).toBe('pong');
    expect(pong.authorId).toBe(bot.user!.id);

    const history = await bot.messages(text.id, { limit: 5 });
    expect(history.messages.some((m) => m.id === pong.id)).toBe(true);
    await expect(bot.members(s.id)).rejects.toMatchObject({ status: 403, code: 'bot_scope' });
    expect(Array.isArray(await bot.react(ping.body.message.id, '👍'))).toBe(true);

    // Write-only: reaction helpers still return an array (empty).
    const w = await owner.req('POST', '/me/bots', { displayName: validName(`Wo${randomUUID().slice(0, 5)}`), scopes: ['messages.write'] });
    const wbot = new ZirZirBot({ token: w.body.token, apiUrl: base });
    await owner.req('PATCH', `/sessions/${s.id}`, { requireBotApproval: false });
    await wbot.join(s.code);
    expect(await wbot.react(ping.body.message.id, '👍')).toEqual([]);

    const removed = new Promise((res) => bot.once('sessionRemove', res));
    await owner.req('DELETE', `/sessions/${s.id}/bots/${made.body.bot.user.id}`);
    await removed;
    expect(bot.sessions.size).toBe(0);
    await owner.exit(s.id);
  });

  it('a third connection is refused and connect() rejects', async () => {
    const owner = await new Client(base).register('SdkThird');
    clients.push(owner);
    const made = await owner.req('POST', '/me/bots', { displayName: validName(`Trd${randomUUID().slice(0, 5)}`), scopes: [] });
    const mk = () => {
      const b = new ZirZirBot({ token: made.body.token, apiUrl: base });
      b.on('error', () => {});
      bots.push(b);
      return b;
    };
    await mk().connect();
    await mk().connect();
    await expect(mk().connect()).rejects.toMatchObject({ code: 'too_many_connections' });
  });

  it('a bad token is a fatal error on connect', async () => {
    const bot = new ZirZirBot({ token: 'zzb_' + 'a'.repeat(43), apiUrl: base });
    bots.push(bot);
    await expect(bot.connect()).rejects.toMatchObject({ code: 'unauthorized' });
  });
});
