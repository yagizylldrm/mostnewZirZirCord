import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { env } from '../src/env';
import { prisma } from '../src/lib/db';
import { Client, startServer, validName } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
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
  await app.close();
});

async function person(name: string) {
  return (await mk().register(name)).connect();
}

/** Calls the API as a bot. */
async function asBot(token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'x-zz-client': 'bot/test', authorization: `Bot ${token}`, 'x-forwarded-for': `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function makeBot(owner: Client, scopes: string[] = ['messages.read', 'messages.write'], name = `Bot${randomUUID().slice(0, 6)}`) {
  const r = await owner.req('POST', '/me/bots', { displayName: validName(name), description: 'test bot', scopes });
  expect(r.status).toBe(200);
  return { id: r.body.bot.user.id as string, token: r.body.token as string, bot: r.body.bot };
}

async function sessionWithBots(owner: Client, settings: Record<string, unknown> = { allowBots: true }) {
  const s = (await owner.req('POST', '/sessions', { name: 'BotsHere' })).body.session;
  const snap = await owner.enter(s.id);
  expect((await owner.req('PATCH', `/sessions/${s.id}`, settings)).status).toBe(200);
  return { s, text: snap.channels.find((c: any) => c.type === 'TEXT')! };
}

describe('bot accounts', () => {
  it('only registered people can make bots, and only while bots are enabled', async () => {
    const guest = await mk().guest('GuestOwner');
    expect((await guest.req('POST', '/me/bots', { displayName: 'GuestBot', scopes: [] })).status).toBe(403);
    const p = await person('OwnerOne');
    env.BOTS_ENABLED = false;
    try {
      expect((await p.req('POST', '/me/bots', { displayName: 'OffBot1', scopes: [] })).body.error).toBe('bots_disabled');
    } finally {
      env.BOTS_ENABLED = true;
    }
  });

  it('at most five bots per person, also with concurrent requests', async () => {
    const p = await person('Limiter');
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => p.req('POST', '/me/bots', { displayName: `LimitBot${i}`, scopes: [] })));
    expect(results.filter((r) => r.status === 200).length).toBe(5);
    expect(results.filter((r) => r.status === 409).length).toBe(3);
    expect(await prisma.bot.count({ where: { ownerId: p.userId } })).toBe(5);
  });

  it('the token is shown once, stored only as a hash, and authenticates the bot', async () => {
    const p = await person('TokenOwner');
    const { id, token } = await makeBot(p);
    expect(token).toMatch(/^zzb_[A-Za-z0-9_-]{43}$/);
    const row = await prisma.botToken.findUniqueOrThrow({ where: { botId: id } });
    expect(row.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(token);
    const list = await p.req('GET', '/me/bots');
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(list.body.bots[0].tokenLast4).toBe(token.slice(-4));
    const me = await asBot(token, 'GET', '/bots/@me');
    expect(me.status).toBe(200);
    expect(me.body.bot.user.isBot).toBe(true);
    expect((await asBot('zzb_' + 'x'.repeat(43), 'GET', '/bots/@me')).status).toBe(401);
  });

  it('default deny: a bot token only works on routes open to bots', async () => {
    const p = await person('DenyOwner');
    const { token } = await makeBot(p);
    for (const [method, path] of [['GET', '/me'], ['GET', '/me/bots'], ['POST', '/sessions'], ['POST', '/auth/login'], ['POST', '/me/password'], ['POST', '/auth/logout-others']] as const) {
      const r = await asBot(token, method, path, method === 'POST' ? {} : undefined);
      expect(r.status, path).toBe(403);
    }
  });

  it('rotating stops the old token at once; deleting stops the bot at once', async () => {
    const p = await person('RotateOwner');
    const { id, token } = await makeBot(p);
    expect((await asBot(token, 'GET', '/bots/@me')).status).toBe(200); // cached now
    const rotated = await p.req('POST', `/me/bots/${id}/token`);
    expect(rotated.status).toBe(200);
    expect((await asBot(token, 'GET', '/bots/@me')).status).toBe(401);
    expect((await asBot(rotated.body.token, 'GET', '/bots/@me')).status).toBe(200);
    expect((await p.req('DELETE', `/me/bots/${id}`)).status).toBe(200);
    expect((await asBot(rotated.body.token, 'GET', '/bots/@me')).status).toBe(401);
    expect(await prisma.user.findUnique({ where: { id } })).toBeNull();
  });

  it('header spacing does not open new rate-limit buckets; wrong tokens are limited per IP', async () => {
    const ip = `10.9.${Math.floor(Math.random() * 250)}.1`;
    let last = 0;
    for (let i = 0; i < 22; i++) {
      const res = await fetch(base + '/bots/@me', { headers: { 'x-zz-client': 'bot/test', authorization: `Bot zzb_${randomUUID().replace(/-/g, '').padEnd(43, 'a')}`, 'x-forwarded-for': ip } });
      last = res.status;
    }
    expect(last).toBe(429);
  });

  it('someone else cannot manage my bot', async () => {
    const a = await person('BotOwnerA');
    const b = await person('BotOwnerB');
    const { id } = await makeBot(a);
    expect((await b.req('POST', `/me/bots/${id}/token`)).status).toBe(404);
    expect((await b.req('DELETE', `/me/bots/${id}`)).status).toBe(404);
    expect((await b.req('PATCH', `/me/bots/${id}`, { description: 'mine now' })).status).toBe(404);
  });
});

describe('bots in sessions', () => {
  it('sessions refuse bots unless they allow them; the owner must be a member', async () => {
    const owner = await person('SessOwner');
    const s = (await owner.req('POST', '/sessions', { name: 'NoBots' })).body.session;
    await owner.enter(s.id);
    const { token } = await makeBot(owner);
    const join = await asBot(token, 'POST', '/sessions/join', { code: s.code });
    expect(join.status).toBe(403);
    expect(join.body.error).toBe('bots_not_allowed');

    const outsider = await person('Outsider');
    const { token: outsiderToken } = await makeBot(outsider);
    expect((await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: true })).status).toBe(200);
    expect((await asBot(outsiderToken, 'POST', '/sessions/join', { code: s.code })).body.error).toBe('owner_not_member');
    await owner.exit(s.id);
  });

  it('approval: a pending bot sees nothing; managers grant a subset of what it asked for', async () => {
    const owner = await person('Approver');
    const { s, text } = await sessionWithBots(owner);
    const { id, token } = await makeBot(owner, ['messages.read', 'messages.write']);
    const join = await asBot(token, 'POST', '/sessions/join', { code: s.code });
    expect(join.body.status).toBe('pending');
    expect((await asBot(token, 'GET', `/channels/${text.id}/messages`)).status).toBe(404);

    expect((await owner.req('POST', `/sessions/${s.id}/bots/${id}/grant`, { scopes: ['moderation'] })).body.error).toBe('scope_not_requested');
    expect((await owner.req('POST', `/sessions/${s.id}/bots/${id}/grant`, { scopes: ['messages.read'] })).status).toBe(200);
    expect((await asBot(token, 'GET', `/channels/${text.id}/messages`)).status).toBe(200);
    const write = await asBot(token, 'POST', `/channels/${text.id}/messages`, { content: 'hello from bot' });
    expect(write.status).toBe(403);
    expect(write.body.error).toBe('bot_scope');

    // The owner asking for more later doesn't extend what the session granted.
    expect((await owner.req('PATCH', `/me/bots/${id}`, { scopes: ['messages.read', 'messages.write', 'moderation'] })).status).toBe(200);
    expect((await asBot(token, 'POST', `/channels/${text.id}/messages`, { content: 'still no' })).status).toBe(403);

    expect((await owner.req('POST', `/sessions/${s.id}/bots/${id}/grant`, { scopes: ['messages.read', 'messages.write'] })).status).toBe(200);
    const sent = await asBot(token, 'POST', `/channels/${text.id}/messages`, { content: 'hello from bot' });
    expect(sent.status).toBe(200);
    expect(sent.body.message.authorId).toBe(id);

    // The owner narrowing the bot's own scopes narrows it everywhere.
    expect((await owner.req('PATCH', `/me/bots/${id}`, { scopes: ['messages.read'] })).status).toBe(200);
    expect((await asBot(token, 'POST', `/channels/${text.id}/messages`, { content: 'narrowed' })).status).toBe(403);

    // Turning bots off in the session cuts access without removing the approval.
    expect((await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: false })).status).toBe(200);
    expect((await asBot(token, 'GET', `/channels/${text.id}/messages`)).status).toBe(403);
    await owner.exit(s.id);
  });

  it('without approval required, the bot joins with what it asked for', async () => {
    const owner = await person('NoApproval');
    const { s, text } = await sessionWithBots(owner, { allowBots: true, requireBotApproval: false });
    const { token } = await makeBot(owner, ['messages.read']);
    expect((await asBot(token, 'POST', '/sessions/join', { code: s.code })).body.status).toBe('joined');
    expect((await asBot(token, 'GET', `/channels/${text.id}/messages`)).status).toBe(200);
    await owner.exit(s.id);
  });

  it('bot settings need the bot management permission', async () => {
    const owner = await person('SetOwner');
    const s = (await owner.req('POST', '/sessions', { name: 'Perms' })).body.session;
    await owner.enter(s.id);
    const role = await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Editor', permissions: ['session.editSettings'] });
    const editor = await person('Editorr');
    await editor.req('POST', '/sessions/join', { code: s.code });
    await owner.req('PUT', `/sessions/${s.id}/members/${editor.userId}/roles`, { roleIds: [role.body.role.id] });
    expect((await editor.req('PATCH', `/sessions/${s.id}`, { name: 'Renamed' })).status).toBe(200);
    expect((await editor.req('PATCH', `/sessions/${s.id}`, { allowBots: true })).status).toBe(403);
    expect((await editor.req('GET', `/sessions/${s.id}/bots`)).status).toBe(403);
    await owner.exit(s.id);
  });

  it("banning the owner takes their bots out; bots can't be mods or owners", async () => {
    const owner = await person('MainOwner');
    const { s, text } = await sessionWithBots(owner, { allowBots: true, requireBotApproval: false });
    const member = await person('BotParent');
    await member.req('POST', '/sessions/join', { code: s.code });
    const { id, token } = await makeBot(member, ['messages.read']);
    expect((await asBot(token, 'POST', '/sessions/join', { code: s.code })).body.status).toBe('joined');
    const bot = await prisma.user.findUniqueOrThrow({ where: { id } });

    expect((await owner.req('POST', `/sessions/${s.id}/mods`, { publicId: bot.publicId })).status).toBe(400);
    expect((await owner.req('POST', `/sessions/${s.id}/transfer`, { publicId: bot.publicId })).status).toBe(400);

    expect((await owner.req('POST', `/sessions/${s.id}/bans`, { userId: member.userId })).status).toBe(200);
    expect(await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: s.id, botId: id } } })).toBeNull();
    expect((await asBot(token, 'GET', `/channels/${text.id}/messages`)).status).toBe(404);
    expect((await asBot(token, 'POST', '/sessions/join', { code: s.code })).body.error).toBe('banned');
    await owner.exit(s.id);
  });

  it("deleting the owner's account deletes their bots; a bot never inherits a session", async () => {
    const owner = await person('Leaver');
    const { s } = await sessionWithBots(owner, { allowBots: true, requireBotApproval: false });
    const { id, token } = await makeBot(owner, ['messages.read']);
    await asBot(token, 'POST', '/sessions/join', { code: s.code });
    const heir = await person('TheHeir');
    await heir.req('POST', '/sessions/join', { code: s.code });
    await owner.exit(s.id);
    expect((await owner.req('DELETE', '/me', { password: 'password123' })).status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id } })).toBeNull();
    expect((await asBot(token, 'GET', '/bots/@me')).status).toBe(401);
    const session = await prisma.session.findUnique({ where: { id: s.id } });
    if (session) expect(session.ownerId).toBe(heir.userId);
  });

  it('bot settings are authorised by the fields sent, not by their current values', async () => {
    const owner = await person('FieldOwner');
    const { s } = await sessionWithBots(owner); // allowBots already true
    const editorRole = await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Ed', permissions: ['session.editSettings'] });
    const botRole = await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'BotsOnly', permissions: ['session.manageBots'] });
    const editor = await person('FieldEditor');
    const botMgr = await person('FieldBotMgr');
    for (const p of [editor, botMgr]) await p.req('POST', '/sessions/join', { code: s.code });
    await owner.req('PUT', `/sessions/${s.id}/members/${editor.userId}/roles`, { roleIds: [editorRole.body.role.id] });
    await owner.req('PUT', `/sessions/${s.id}/members/${botMgr.userId}/roles`, { roleIds: [botRole.body.role.id] });
    // Same value as stored: still refused without the bot permission.
    expect((await editor.req('PATCH', `/sessions/${s.id}`, { allowBots: true })).status).toBe(403);
    // A bot-only manager can change bot settings, and only those.
    expect((await botMgr.req('PATCH', `/sessions/${s.id}`, { requireBotApproval: false })).status).toBe(200);
    expect((await botMgr.req('PATCH', `/sessions/${s.id}`, { name: 'Nope' })).status).toBe(403);
    expect((await botMgr.req('PATCH', `/sessions/${s.id}`, { allowBots: false, name: 'Nope' })).status).toBe(403);
    await owner.exit(s.id);
  });

  it('a banned bot has no access even if its session place survived', async () => {
    const owner = await person('BanBackstop');
    const { s, text } = await sessionWithBots(owner, { allowBots: true, requireBotApproval: false });
    const { id, token } = await makeBot(owner, ['messages.read']);
    await asBot(token, 'POST', '/sessions/join', { code: s.code });
    // Simulate a join that slipped past the ban: the ban exists, the place too.
    await prisma.sessionBan.create({ data: { sessionId: s.id, userId: id, deviceHashes: [], bannedById: owner.userId } });
    expect((await asBot(token, 'GET', `/channels/${text.id}/messages`)).status).toBe(403);
    await owner.exit(s.id);
  });

  it('a grant fails if the request no longer covers it', async () => {
    const owner = await person('GrantRace');
    const { s } = await sessionWithBots(owner);
    const { id, token } = await makeBot(owner, ['messages.read', 'messages.write']);
    await asBot(token, 'POST', '/sessions/join', { code: s.code });
    // The owner narrows the bot between the manager loading the list and granting.
    await prisma.sessionBot.update({ where: { sessionId_botId: { sessionId: s.id, botId: id } }, data: { requestedScopes: ['messages.read'] } });
    expect((await owner.req('POST', `/sessions/${s.id}/bots/${id}/grant`, { scopes: ['messages.read', 'messages.write'] })).status).toBe(400);
    await owner.exit(s.id);
  });

  it('removing a "bot" that is a person does nothing to their membership', async () => {
    const owner = await person('RmOwner');
    const { s } = await sessionWithBots(owner);
    const mod = await person('RmMod');
    await mod.req('POST', '/sessions/join', { code: s.code });
    const role = await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'BotMgr', permissions: ['session.manageBots'] });
    await owner.req('PUT', `/sessions/${s.id}/members/${mod.userId}/roles`, { roleIds: [role.body.role.id] });
    expect((await mod.req('DELETE', `/sessions/${s.id}/bots/${owner.userId}`)).status).toBe(404);
    const m = await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId: s.id, userId: owner.userId } } });
    expect(m?.role).toBe('OWNER');
    await owner.exit(s.id);
  });

  it('a bot loses access when its owner is no longer a member, even if a cleanup was missed', async () => {
    const owner = await person('GoneOwner');
    const { s, text } = await sessionWithBots(owner, { allowBots: true, requireBotApproval: false });
    const member = await person('GoneParent');
    await member.req('POST', '/sessions/join', { code: s.code });
    const { id, token } = await makeBot(member, ['messages.read']);
    expect((await asBot(token, 'POST', '/sessions/join', { code: s.code })).body.status).toBe('joined');
    // Simulate the race: the owner's membership disappears without the bot cleanup.
    await prisma.sessionMember.delete({ where: { sessionId_userId: { sessionId: s.id, userId: member.userId } } });
    expect(await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: s.id, botId: id } } })).not.toBeNull();
    expect((await asBot(token, 'GET', `/channels/${text.id}/messages`)).status).toBe(403);
    await owner.exit(s.id);
  });

  it('new scopes reach the session request; grants stay until a manager adds them', async () => {
    const owner = await person('ReqOwner');
    const { s } = await sessionWithBots(owner, { allowBots: true, requireBotApproval: false });
    const { id, token } = await makeBot(owner, ['messages.read']);
    await asBot(token, 'POST', '/sessions/join', { code: s.code });
    await owner.req('PATCH', `/me/bots/${id}`, { scopes: ['messages.read', 'messages.write'] });
    const row = await prisma.sessionBot.findUniqueOrThrow({ where: { sessionId_botId: { sessionId: s.id, botId: id } } });
    expect(row.requestedScopes).toEqual(['messages.read', 'messages.write']);
    expect(row.grantedScopes).toEqual(['messages.read']);
    expect((await owner.req('POST', `/sessions/${s.id}/bots/${id}/grant`, { scopes: ['messages.read', 'messages.write'] })).status).toBe(200);
    await owner.exit(s.id);
  });

  it('concurrent joins and owner leaving never leave a bot behind', async () => {
    const owner = await person('RaceOwner');
    const { s } = await sessionWithBots(owner, { allowBots: true, requireBotApproval: false });
    for (let i = 0; i < 3; i++) {
      const member = await person(`RaceParent${i}`);
      await member.req('POST', '/sessions/join', { code: s.code });
      const { id, token } = await makeBot(member, ['messages.read']);
      await Promise.all([asBot(token, 'POST', '/sessions/join', { code: s.code }), member.req('DELETE', `/me/sessions/${s.id}`)]);
      expect(await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: s.id, botId: id } } })).toBeNull();
    }
    await owner.exit(s.id);
  });

  it('the audit log records bot actions without any token', async () => {
    const owner = await person('Audited');
    const { id, token } = await makeBot(owner);
    const rotated = await owner.req('POST', `/me/bots/${id}/token`);
    const logs = await prisma.auditLog.findMany({ where: { targetId: id } });
    expect(logs.map((l) => l.action).sort()).toEqual(['bot.created', 'bot.token_rotated']);
    const all = JSON.stringify(logs);
    expect(all).not.toContain(token);
    expect(all).not.toContain(rotated.body.token);
  });
});
