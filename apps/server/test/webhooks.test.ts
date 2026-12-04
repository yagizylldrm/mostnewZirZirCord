import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { env } from '../src/env';
import { prisma } from '../src/lib/db';
import { decryptSecret, encryptSecret, maskWebhookUrl } from '../src/webhooks/secrets';
import { Client, startServer } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
beforeAll(async () => {
  ({ app, base } = await startServer());
  env.BOTS_ENABLED = true;
});
afterAll(async () => {
  env.BOTS_ENABLED = false;
  clients.forEach((c) => c.close());
  await app.close();
});

const person = async (name: string) => {
  const c = await (await new Client(base).register(name)).connect();
  clients.push(c);
  return c;
};

/** An outside service: no app header, no auth, its own IP. */
async function deliver(url: string, body: unknown, headers: Record<string, string> = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(url.replace(env.PUBLIC_API_URL.replace(/\/$/, ''), base), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.77.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...headers },
    body: raw,
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function setup(name: string) {
  const owner = await person(name);
  const s = (await owner.req('POST', '/sessions', { name: 'Hooks' })).body.session;
  const snap = await owner.enter(s.id);
  const text = snap.channels.find((c: any) => c.type === 'TEXT')!;
  return { owner, s, text };
}

describe('webhooks', () => {
  it('managers create webhooks; the secret URL is shown once and never listed', async () => {
    const { owner, s, text } = await setup('HookMgr');
    const member = await person('HookMember');
    await member.req('POST', '/sessions/join', { code: s.code });
    expect((await member.req('POST', `/channels/${text.id}/webhooks`, { name: 'NopeHook' })).status).toBe(403);

    const made = await owner.req('POST', `/channels/${text.id}/webhooks`, { name: 'Deployer' });
    expect(made.status).toBe(200);
    expect(made.body.url).toMatch(/\/hooks\/[0-9a-f-]{36}\/zzw_[A-Za-z0-9_-]{43}$/);
    expect(made.body.webhook.user.isWebhook).toBe(true);
    const list = await owner.req('GET', `/channels/${text.id}/webhooks`);
    const dump = JSON.stringify(list.body);
    expect(dump).not.toContain(made.body.url.split('/').pop());
    expect(dump).not.toContain('Hash');
    expect(list.body.webhooks[0].urlLast4).toBe(made.body.url.slice(-4));
    await owner.exit(s.id);
  });

  it('posting: right URL works without any app header; wrong ones look missing; @everyone never pings', async () => {
    const { owner, s, text } = await setup('HookPost');
    await owner.req('PATCH', `/sessions/${s.id}`, { membersCanMentionEveryone: true });
    const made = await owner.req('POST', `/channels/${text.id}/webhooks`, { name: 'CiBotHook' });
    const ok = await deliver(made.body.url, { content: '@everyone build passed' });
    expect(ok.status).toBe(200);
    const msg = await owner.waitFor('message:new', (m) => m.id === ok.body.id);
    expect(msg.authorId).toBe(made.body.webhook.user.id);
    expect(msg.mentionsEveryone).toBe(false);

    const id = made.body.webhook.id;
    expect((await deliver(`${base}/hooks/${id}/zzw_${'a'.repeat(43)}`, { content: 'x' })).status).toBe(404);
    expect((await deliver(`${base}/hooks/${randomUUID()}/${made.body.url.split('/').pop()}`, { content: 'x' })).status).toBe(404);
    expect((await deliver(made.body.url, 'not json')).status).toBe(400);
    expect((await deliver(made.body.url, { content: '' })).status).toBe(400);

    // Rotating the URL: the old one stops at once.
    const rotated = await owner.req('POST', `/webhooks/${id}/url`);
    expect((await deliver(made.body.url, { content: 'old' })).status).toBe(404);
    expect((await deliver(rotated.body.url, { content: 'new' })).status).toBe(200);
    await owner.exit(s.id);
  });

  it('GitHub deliveries need a valid HMAC signature with the separate signing secret', async () => {
    const { owner, s, text } = await setup('HookGh');
    const made = await owner.req('POST', `/channels/${text.id}/webhooks`, { name: 'GitHub' });
    const gh = `${made.body.url}/github`;
    const push = { ref: 'refs/heads/main', repository: { full_name: 'acme/app' }, sender: { login: 'dev' }, commits: [{ id: 'abcdef123456', message: 'Fix it <@x> @everyone' }] };
    expect((await deliver(gh, push, { 'x-github-event': 'push' })).body.error).toBe('signing_required');

    const signing = await owner.req('POST', `/webhooks/${made.body.webhook.id}/signing`, { enabled: true });
    const secret: string = signing.body.signingSecret;
    expect(secret).toMatch(/^zzs_/);
    // Stored encrypted, not in plain text.
    const row = await prisma.webhook.findUniqueOrThrow({ where: { id: made.body.webhook.id } });
    expect(row.signingSecretEnc).not.toContain(secret);
    expect(decryptSecret(row.signingSecretEnc!)).toBe(secret);

    const raw = JSON.stringify(push);
    const sig = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
    expect((await deliver(gh, raw, { 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).status).toBe(401);
    expect((await deliver(gh, raw, { 'x-github-event': 'push', 'x-hub-signature-256': sig.replace(/.$/, (c) => (c === '0' ? '1' : '0')) })).status).toBe(401);
    // The URL secret alone (as a signing key) doesn't work either.
    const urlSecret = made.body.url.split('/').pop();
    expect((await deliver(gh, raw, { 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${createHmac('sha256', urlSecret).update(raw).digest('hex')}` })).status).toBe(401);

    owner.clearEvents();
    expect((await deliver(gh, raw, { 'x-github-event': 'push', 'x-hub-signature-256': sig })).status).toBe(200);
    const msg = await owner.waitFor('message:new', (m) => m.channelId === text.id);
    expect(msg.content).toContain('pushed 1 commit to acme/app:main');
    expect(msg.mentions).toEqual([]);
    expect(msg.mentionsEveryone).toBe(false);

    const ping = JSON.stringify({ zen: 'hi' });
    expect((await deliver(gh, ping, { 'x-github-event': 'ping', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(ping).digest('hex')}` })).status).toBe(204);

    await owner.req('POST', `/webhooks/${made.body.webhook.id}/signing`, { enabled: false });
    expect((await deliver(gh, raw, { 'x-github-event': 'push', 'x-hub-signature-256': sig })).body.error).toBe('signing_required');
    await owner.exit(s.id);
  });

  it('moderation and cleanup: a banned webhook is silenced; deleting the webhook or its channel removes its account', async () => {
    const { owner, s, text } = await setup('HookMod');
    const made = await owner.req('POST', `/channels/${text.id}/webhooks`, { name: 'Spammy' });
    expect((await owner.req('POST', `/sessions/${s.id}/bans`, { userId: made.body.webhook.user.id })).status).toBe(200);
    expect((await deliver(made.body.url, { content: 'still here?' })).status).toBe(404);

    const made2 = await owner.req('POST', `/channels/${text.id}/webhooks`, { name: 'Second' });
    expect((await owner.req('DELETE', `/webhooks/${made2.body.webhook.id}`)).status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: made2.body.webhook.user.id } })).toBeNull();
    expect((await deliver(made2.body.url, { content: 'x' })).status).toBe(404);

    const ch = (await owner.req('POST', `/sessions/${s.id}/channels`, { type: 'TEXT', name: 'tmp' })).body.channel;
    const made3 = await owner.req('POST', `/channels/${ch.id}/webhooks`, { name: 'ThirdHook' });
    expect((await owner.req('DELETE', `/channels/${ch.id}`)).status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: made3.body.webhook.user.id } })).toBeNull();
    await owner.exit(s.id);
  });

  it('guessing webhook URLs is limited per IP', async () => {
    const ip = `10.78.${Math.floor(Math.random() * 250)}.3`;
    let last = 0;
    for (let i = 0; i < 32; i++) {
      const res = await fetch(`${base}/hooks/${randomUUID()}/zzw_${'b'.repeat(43)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: '{"content":"x"}' });
      last = res.status;
    }
    expect(last).toBe(429);
  });

  it('review fixes: channel bans, kicks, roles, one counter per webhook, bounded GitHub text', async () => {
    const { owner, s, text } = await setup('HookFix');
    const made = await owner.req('POST', `/channels/${text.id}/webhooks`, { name: 'Fixhook', signing: true });
    const id: string = made.body.webhook.id;
    const hookUser: string = made.body.webhook.user.id;

    // A manager banned from the channel can't touch its webhooks.
    const role = await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Hooker', permissions: ['session.manageWebhooks'] });
    const mgr = await person('HookFixMgr');
    await mgr.req('POST', '/sessions/join', { code: s.code });
    await owner.req('PUT', `/sessions/${s.id}/members/${mgr.userId}/roles`, { roleIds: [role.body.role.id] });
    expect((await mgr.req('POST', `/webhooks/${id}/url`)).status).toBe(200);
    await owner.req('POST', `/channels/${text.id}/bans/${mgr.userId}`, {});
    expect((await mgr.req('POST', `/webhooks/${id}/url`)).status).toBe(403);

    // Webhooks can't get roles.
    expect((await owner.req('PUT', `/sessions/${s.id}/members/${hookUser}/roles`, { roleIds: [role.body.role.id] })).body.error).toBe('webhook_roles');

    // One counter per webhook: other spellings of the id and the /github URL share it.
    const url = (await owner.req('POST', `/webhooks/${id}/url`)).body.url as string;
    const secret = (await owner.req('POST', `/webhooks/${id}/signing`, { enabled: true })).body.signingSecret as string;
    // (Empty posts still count: the counter is checked before the body; and they don't hit spam limits.)
    for (let i = 0; i < 29; i++) expect((await deliver(url, { content: '' })).status).toBe(400);
    const upper = url.replace(id, id.toUpperCase());
    expect((await deliver(upper, { content: '' })).status).toBe(400);
    const raw = JSON.stringify({ action: 'created', repository: { full_name: 'x/y' }, sender: { login: 'z' } });
    const sig = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
    expect((await deliver(`${upper}/github`, raw, { 'x-github-event': 'star', 'x-hub-signature-256': sig })).status).toBe(429);
    await prisma.$executeRawUnsafe('SELECT 1'); // keep the connection warm

    // Kicking a webhook deletes it.
    expect((await owner.req('POST', `/sessions/${s.id}/kick/${hookUser}`)).status).toBe(200);
    expect(await prisma.webhook.findUnique({ where: { id } })).toBeNull();
    await owner.exit(s.id);
  });

  it('GitHub text is bounded', async () => {
    const { formatGithubEvent } = await import('../src/webhooks/github');
    const t = formatGithubEvent('push', { ref: 'refs/heads/' + 'b'.repeat(5000), repository: { full_name: 'r'.repeat(200_000) }, sender: { login: 's'.repeat(5000) }, commits: Array.from({ length: 9 }, () => ({ id: 'abc', message: 'm'.repeat(5000) })) })!;
    expect(t.length).toBeLessThan(2000);
    expect(formatGithubEvent('issues', { action: 'opened', issue: { number: '<@'.repeat(5000), title: 'x' } })!.length).toBeLessThan(400);
  });

  it('secrets never appear in logs or at rest', () => {
    const id = randomUUID();
    expect(maskWebhookUrl(`/hooks/${id}/zzw_${'c'.repeat(43)}/github?x=1`)).toBe(`/hooks/${id}/[secret]/github?x=1`);
    expect(maskWebhookUrl(`/hooks/%61${id.slice(1)}/zzw_${'c'.repeat(43)}`)).toBe(`/hooks/%61${id.slice(1)}/[secret]`);
    const enc = encryptSecret('zzs_topsecret');
    expect(enc).not.toContain('topsecret');
    expect(decryptSecret(enc)).toBe('zzs_topsecret');
  });
});
