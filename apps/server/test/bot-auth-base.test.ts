import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { io as ioc } from 'socket.io-client';
import { env } from '../src/env';
import { Client, startServer } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
beforeAll(async () => ({ app, base } = await startServer()));
afterAll(async () => {
  clients.forEach((c) => c.close());
  await app.close();
});
afterEach(() => {
  env.BOTS_ENABLED = false;
});

/** A raw request with our own client header and authorization (the test Client always says web/test). */
async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

function socketError(auth: Record<string, unknown>) {
  return new Promise<string>((resolve) => {
    const s = ioc(base, { auth, transports: ['websocket'], forceNew: true, reconnection: false });
    s.once('connect', () => (s.close(), resolve('connected')));
    s.once('connect_error', (e) => (s.close(), resolve(e.message)));
  });
}

describe('bot authentication groundwork (Faz 0D)', () => {
  it('with bots disabled (the default), the bot client id is refused everywhere, even when the client check only logs', async () => {
    expect(env.BOTS_ENABLED).toBe(false);
    const original = env.CLIENT_CHECK;
    env.CLIENT_CHECK = 'log';
    try {
      for (const [method, path] of [['GET', '/me'], ['POST', '/auth/login'], ['POST', '/auth/guest']] as const) {
        const r = await call(method, path, { 'x-zz-client': 'bot/1.0.0' }, method === 'POST' ? {} : undefined);
        expect(r.status, path).toBe(403);
        expect(r.body.error).toBe('bots_disabled');
      }
    } finally {
      env.CLIENT_CHECK = original;
    }
  });

  it('a bot token is refused while bots are off, and only reaches bot routes when on', async () => {
    const r = await call('GET', '/me', { 'x-zz-client': 'web/test', authorization: 'Bot zzb_' + 'a'.repeat(43) });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe('bots_disabled');
    env.BOTS_ENABLED = true;
    expect((await call('GET', '/me', { 'x-zz-client': 'web/test', authorization: 'Bot zzb_' + 'a'.repeat(43) })).body.error).toBe('bot_forbidden');
    expect((await call('GET', '/bots/@me', { 'x-zz-client': 'web/test', authorization: 'Bot zzb_' + 'a'.repeat(43) })).status).toBe(401); // unknown token
  });

  it('with bots enabled, the bot client id alone opens nothing: no route allows bots yet, and a user token is refused', async () => {
    env.BOTS_ENABLED = true;
    const user = await new Client(base).guest('BotProbe');
    clients.push(user);
    const asBot = await call('GET', '/me', { 'x-zz-client': 'bot/1.0.0', authorization: `Bearer ${user.token}` });
    expect(asBot.status).toBe(403);
    expect(asBot.body.error).toBe('bot_forbidden');
    expect((await call('POST', '/auth/login', { 'x-zz-client': 'bot/1.0.0' }, { email: 'x@y.z', password: 'password1', deviceId: 'dev-12345678' })).status).toBe(403);
  });

  it("bot sockets are refused while bots are off, and never accept a person's token", async () => {
    const user = await new Client(base).guest('BotSocket');
    clients.push(user);
    expect(await socketError({ token: user.token, client: 'bot/1.0.0' })).toBe('bots_disabled');
    env.BOTS_ENABLED = true;
    expect(await socketError({ token: user.token, client: 'bot/1.0.0' })).toBe('unauthorized');
  });

  it('an allowed web Origin or an open route does not let a bot client skip its rules', async () => {
    const user = await new Client(base).guest('BotOrigin');
    clients.push(user);
    const origin = env.CORS_ORIGINS.split(',')[0].trim();
    const viaOrigin = await call('GET', '/me', { origin, 'x-zz-client': 'bot/1.0.0', authorization: `Bearer ${user.token}` });
    expect(viaOrigin.status).toBe(403);
    expect((await call('GET', '/health', { 'x-zz-client': 'bot/1.0.0' })).status).toBe(403);
    expect(await socketError({ token: user.token, client: 'bot/1.0.0' })).toBe('bots_disabled');
    env.BOTS_ENABLED = true;
    expect((await call('GET', '/me', { origin, 'x-zz-client': 'bot/1.0.0', authorization: `Bearer ${user.token}` })).body.error).toBe('bot_forbidden');
    expect((await call('GET', '/health', { 'x-zz-client': 'bot/1.0.0' })).body.error).toBe('bot_forbidden');
  });

  it('the Bot authorization scheme is refused on routes that do not authenticate too', async () => {
    for (const path of ['/auth/guest', '/auth/login', '/auth/refresh']) {
      const r = await call('POST', path, { 'x-zz-client': 'web/test', authorization: 'Bot zzb_' + 'b'.repeat(43) }, { displayName: 'BotGuest', deviceId: 'dev-12345678' });
      expect(r.status, path).toBe(401); // bots off
      env.BOTS_ENABLED = true;
      expect((await call('POST', path, { 'x-zz-client': 'web/test', authorization: 'Bot zzb_' + 'b'.repeat(43) }, { displayName: 'BotGuest', deviceId: 'dev-12345678' })).status, path).toBe(403);
      env.BOTS_ENABLED = false;
    }
  });

  it('people are not affected', async () => {
    const user = await new Client(base).guest('Regular');
    clients.push(user);
    expect((await user.req('GET', '/me')).status).toBe(200);
    expect(await socketError({ token: user.token, client: 'web/test' })).toBe('connected');
  });
});
