import { createECDH, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import webpush from 'web-push';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { env } from '../src/env';
import { prisma } from '../src/lib/db';
import { Client, resetSpam, sleep, startServer } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
const mk = () => {
  const c = new Client(base);
  clients.push(c);
  return c;
};

// Fake Google: OAuth token endpoint + FCM send endpoint.
let google: Server;
const fcmCalls: any[] = [];
let fcmReply: { status: number; body: unknown } = { status: 200, body: { name: 'projects/p/messages/1' } };

beforeAll(async () => {
  google = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/token') return res.end(JSON.stringify({ access_token: 'fake-access', expires_in: 3600 }));
      fcmCalls.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.statusCode = fcmReply.status;
      res.end(JSON.stringify(fcmReply.body));
    });
  });
  await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
  const g = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  env.FCM_SERVICE_ACCOUNT_JSON = Buffer.from(JSON.stringify({ project_id: 'zz-test', client_email: 'push@zz-test.iam', private_key: privateKey })).toString('base64');
  env.FCM_API_URL = g;
  env.FCM_TOKEN_URL = `${g}/token`;
  const vapid = webpush.generateVAPIDKeys();
  env.VAPID_PUBLIC_KEY = vapid.publicKey;
  env.VAPID_PRIVATE_KEY = vapid.privateKey;
  ({ app, base } = await startServer());
});
afterAll(async () => {
  clients.forEach((c) => c.close());
  await app.close();
  google.close();
  vi.restoreAllMocks();
});
beforeEach(() => {
  fcmCalls.length = 0;
  fcmReply = { status: 200, body: { name: 'ok' } };
});

/** A browser-like PushSubscription (real key shapes, fake https endpoint). */
function subscription() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return JSON.stringify({ endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(8).toString('hex')}`, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } });
}

async function setup() {
  const a = await (await mk().guest('Sender')).connect();
  const b = await (await mk().guest('Phoneowner')).connect();
  const s = (await a.req('POST', '/sessions', { name: 'Push' })).body.session;
  const text = (await a.enter(s.id)).channels.find((c) => c.type === 'TEXT')!;
  await b.req('POST', '/sessions/join', { code: s.code });
  return { a, b, s, text };
}
const send = async (a: Client, channelId: string, content: string) => {
  await a.req('POST', `/channels/${channelId}/messages`, { content });
  await resetSpam(a.userId);
  await sleep(300);
};

describe('push notifications', () => {
  it('config tells the apps what is available', async () => {
    const u = await mk().guest('Configgg');
    expect((await u.req('GET', '/push/config')).body).toEqual({ webPushKey: env.VAPID_PUBLIC_KEY, fcm: true });
  });

  it('web push only goes to devices that are not showing the notification themselves', async () => {
    const spy = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, body: '', headers: {} });
    const { a, b, text } = await setup();
    expect((await b.req('POST', '/push/devices', { platform: 'web', token: 'not json at all' })).status).toBe(400);
    expect((await b.req('POST', '/push/devices', { platform: 'web', token: JSON.stringify({ endpoint: 'http://insecure.example/x', keys: { p256dh: 'aaaaaaaaaaaa', auth: 'bbbbbbbbbb' } }) })).status).toBe(400);
    for (const endpoint of ['https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://user@fcm.googleapis.com/x']) {
      const sub = JSON.parse(subscription());
      sub.endpoint = endpoint;
      expect((await b.req('POST', '/push/devices', { platform: 'web', token: JSON.stringify(sub) })).status).toBe(400);
    }
    expect((await b.req('POST', '/push/devices', { platform: 'web', token: subscription() })).status).toBe(200);

    await send(a, text.id, 'tab is open');
    expect(spy).not.toHaveBeenCalled(); // b's app is open and shows it itself

    b.socket!.emit('client:state', { notifyLocally: false }); // e.g. phone in the background
    await sleep(100);
    await send(a, text.id, 'now in the background');
    expect(spy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(spy.mock.calls[0][1] as string);
    expect(payload).toMatchObject({ title: 'Sender · #general', body: 'Push: now in the background', data: { channelId: text.id } });

    b.close(); // app closed
    await sleep(200);
    await send(a, text.id, 'app closed');
    expect(spy).toHaveBeenCalledTimes(2);

    // The browser dropped the subscription: we forget it.
    spy.mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }));
    await send(a, text.id, 'one more');
    expect(await prisma.pushDevice.count({ where: { userId: b.userId } })).toBe(0);
    spy.mockRestore();
  });

  it('android push goes through FCM with the chat in the data; dead tokens are removed', async () => {
    const { a, b, text } = await setup();
    await b.req('POST', '/push/devices', { platform: 'android', token: 'fcm-token-123456' });
    b.close();
    await sleep(200);
    await send(a, text.id, `hi <@${b.userId}>`);
    expect(fcmCalls).toHaveLength(1);
    expect(fcmCalls[0].url).toBe('/v1/projects/zz-test/messages:send');
    expect(fcmCalls[0].auth).toBe('Bearer fake-access');
    expect(fcmCalls[0].body.message).toMatchObject({
      token: 'fcm-token-123456',
      notification: { title: 'Sender · #general', body: 'Push: hi @Phoneowner' },
      data: { channelId: text.id },
      android: { priority: 'high', notification: { channel_id: 'mentions' } },
    });

    fcmReply = { status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } };
    await send(a, text.id, 'again');
    expect(await prisma.pushDevice.count({ where: { userId: b.userId, platform: 'android' } })).toBe(0);
  });

  it('logging out a device stops its pushes', async () => {
    const { b } = await setup();
    await b.req('POST', '/push/devices', { platform: 'android', token: 'fcm-token-abcdef' });
    expect(await prisma.pushDevice.count({ where: { userId: b.userId } })).toBe(1);
    await b.req('DELETE', '/push/devices');
    expect(await prisma.pushDevice.count({ where: { userId: b.userId } })).toBe(0);
  });
});
