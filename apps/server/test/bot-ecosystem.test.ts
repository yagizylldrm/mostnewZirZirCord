import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ZirZirBot } from '../../../packages/bot-sdk/src';
import { env } from '../src/env';
import { prisma } from '../src/lib/db';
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

const person = async (name: string) => {
  const c = await (await new Client(base).register(name)).connect();
  clients.push(c);
  return c;
};

/** A bot owner (not in the session) and a session with a manager. */
async function setup(name: string, scopes = ['messages.read', 'messages.write']) {
  const dev = await person(`${name}Dev`);
  const made = await dev.req('POST', '/me/bots', { displayName: validName(`Bt${randomUUID().slice(0, 6)}`), scopes });
  const bot = new ZirZirBot({ token: made.body.token, apiUrl: base });
  bot.on('error', () => {});
  bots.push(bot);
  const mgr = await person(`${name}Mgr`);
  const s = (await mgr.req('POST', '/sessions', { name: 'Installs' })).body.session;
  const snap = await mgr.enter(s.id);
  await mgr.req('PATCH', `/sessions/${s.id}`, { allowBots: true });
  const text = snap.channels.find((c: any) => c.type === 'TEXT')!;
  return { dev, mgr, s, text, bot, botId: made.body.bot.user.id as string };
}

describe('bot invites and installs', () => {
  it("a manager installs a bot with its owner's invite, granting a subset; the owner needn't be a member", async () => {
    const { dev, mgr, s, text, bot, botId } = await setup('Inst');
    const inv = await dev.req('POST', `/me/bots/${botId}/invites`);
    expect(inv.body.code).toMatch(/^zzi_/);
    const listed = await dev.req('GET', `/me/bots/${botId}/invites`);
    expect(JSON.stringify(listed.body)).not.toContain(inv.body.code);

    const info = await mgr.req('POST', '/bot-invites/lookup', { code: inv.body.code });
    expect(info.body.scopes).toEqual(['messages.read', 'messages.write']);
    expect((await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code: inv.body.code, scopes: ['moderation'] })).body.error).toBe('scope_not_requested');

    const member = await person('InstMember');
    await member.req('POST', '/sessions/join', { code: s.code });
    expect((await member.req('POST', `/sessions/${s.id}/bots/install`, { code: inv.body.code, scopes: ['messages.read'] })).status).toBe(403);

    expect((await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code: inv.body.code, scopes: ['messages.read'] })).status).toBe(200);
    expect(await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId: s.id, userId: dev.userId } } })).toBeNull();
    expect((await bot.messages(text.id)).messages).toBeDefined();
    await expect(bot.send(text.id, 'hi')).rejects.toMatchObject({ code: 'bot_scope' });

    // Revoked or bogus invites don't work.
    await dev.req('DELETE', `/me/bots/${botId}/invites/${inv.body.invite.id}`);
    expect((await mgr.req('POST', '/bot-invites/lookup', { code: inv.body.code })).status).toBe(404);
    expect((await mgr.req('POST', '/bot-invites/lookup', { code: `zzi_${'a'.repeat(32)}` })).status).toBe(404);
    await mgr.exit(s.id);
  });

  it('bans still win: banning the owner removes installed bots; a banned bot cannot be installed', async () => {
    const { dev, mgr, s, botId } = await setup('InstBan');
    const code = (await dev.req('POST', `/me/bots/${botId}/invites`)).body.code;
    await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code, scopes: ['messages.read'] });
    expect((await mgr.req('POST', `/sessions/${s.id}/bans`, { userId: dev.userId })).status).toBe(200);
    expect(await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: s.id, botId } } })).toBeNull();
    expect((await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code, scopes: ['messages.read'] })).body.error).toBe('banned');

    // Expired invites are refused.
    const other = await setup('InstExp');
    const code2 = (await other.dev.req('POST', `/me/bots/${other.botId}/invites`)).body.code;
    await prisma.botInvite.updateMany({ where: { botId: other.botId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await other.mgr.req('POST', `/sessions/${other.s.id}/bots/install`, { code: code2, scopes: [] })).status).toBe(404);
    await mgr.exit(s.id);
    await other.mgr.exit(other.s.id);
  });
});

describe('installed bots: enforcement', () => {
  it('stay when their owner leaves, and lose access live on scope revoke and on a bot ban', async () => {
    const { dev, mgr, s, text, bot, botId } = await setup('InstLive');
    await dev.req('POST', '/sessions/join', { code: s.code }); // the owner was a member…
    const code = (await dev.req('POST', `/me/bots/${botId}/invites`)).body.code;
    await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code, scopes: ['messages.read'] });
    await bot.connect();
    expect(await dev.req('DELETE', `/me/sessions/${s.id}`).then((r) => r.status)).toBe(200); // …and leaves
    expect(await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: s.id, botId } } })).not.toBeNull();
    const got = new Promise((res) => bot.once('messageCreate', res));
    await mgr.req('POST', `/channels/${text.id}/messages`, { content: 'still here' });
    await got;

    const narrowed = new Promise<any>((res) => bot.once('sessionUpdate', res));
    await mgr.req('POST', `/sessions/${s.id}/bots/${botId}/grant`, { scopes: [] });
    expect((await narrowed).scopes).toEqual([]);

    const removed = new Promise((res) => bot.once('sessionRemove', res));
    expect((await mgr.req('POST', `/sessions/${s.id}/bans`, { userId: botId })).status).toBe(200);
    await removed;
    expect(await prisma.sessionBot.findUnique({ where: { sessionId_botId: { sessionId: s.id, botId } } })).toBeNull();
    await mgr.exit(s.id);
  });

  it('an install checks the bot\'s current scopes, not the ones seen at lookup', async () => {
    const { dev, mgr, s, botId } = await setup('InstNarrow');
    const code = (await dev.req('POST', `/me/bots/${botId}/invites`)).body.code;
    expect((await mgr.req('POST', '/bot-invites/lookup', { code })).body.scopes).toContain('messages.write');
    await dev.req('PATCH', `/me/bots/${botId}`, { scopes: ['messages.read'] });
    expect((await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code, scopes: ['messages.write'] })).body.error).toBe('scope_not_requested');
    await mgr.exit(s.id);
  });
});

describe('session admin of bots', () => {
  it('managers turn commands off and set a nickname', async () => {
    const { dev, mgr, s, text, bot, botId } = await setup('Admin');
    await mgr.req('PATCH', `/sessions/${s.id}`, { requireBotApproval: false });
    const code = (await dev.req('POST', `/me/bots/${botId}/invites`)).body.code;
    await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code, scopes: ['messages.read', 'messages.write'] });
    await bot.connect();
    await bot.setCommands([{ name: 'roll', description: 'Roll', options: [] }, { name: 'ping', description: 'Ping', options: [] }]);

    expect((await mgr.req('PATCH', `/sessions/${s.id}/bots/${botId}`, { disabledCommands: ['roll'] })).status).toBe(200);
    expect((await mgr.req('GET', `/sessions/${s.id}/commands`)).body.commands.map((c: any) => c.name)).toEqual(['ping']);
    expect((await mgr.req('POST', `/channels/${text.id}/commands`, { botId, name: 'roll' })).status).toBe(404);
    const listed = await mgr.req('GET', `/sessions/${s.id}/bots`);
    expect(listed.body.bots[0]).toMatchObject({ installed: true, disabledCommands: ['roll'] });
    expect(listed.body.bots[0].commands.map((c: any) => c.name)).toEqual(['ping', 'roll']);

    mgr.clearEvents();
    await mgr.req('PATCH', `/sessions/${s.id}/bots/${botId}`, { nickname: 'Dice' });
    const up = await mgr.waitFor('member:upsert', (p) => p.member.user.id === botId);
    expect(up.member.nickname).toBe('Dice');
    await mgr.exit(s.id);
  });

  it('bot roles: deleting others needs moderation scope and a role that allows it', async () => {
    const { dev, mgr, s, text, bot, botId } = await setup('Roles', ['messages.read', 'messages.write', 'moderation']);
    const code = (await dev.req('POST', `/me/bots/${botId}/invites`)).body.code;
    await mgr.req('POST', `/sessions/${s.id}/bots/install`, { code, scopes: ['messages.read', 'messages.write', 'moderation'] });
    const member = await person('RolesMember');
    await member.req('POST', '/sessions/join', { code: s.code });
    const msg = (await member.req('POST', `/channels/${text.id}/messages`, { content: 'delete me' })).body.message;
    await expect(bot.delete(msg.id)).rejects.toMatchObject({ status: 403 });

    const role = await mgr.req('POST', `/sessions/${s.id}/roles`, { name: 'Cleaner', permissions: ['message.deleteAny'] });
    expect((await mgr.req('PUT', `/sessions/${s.id}/members/${botId}/roles`, { roleIds: [role.body.role.id] })).status).toBe(200);
    await bot.delete(msg.id);

    // Without the moderation scope the role alone isn't enough.
    const msg2 = (await member.req('POST', `/channels/${text.id}/messages`, { content: 'again' })).body.message;
    await mgr.req('POST', `/sessions/${s.id}/bots/${botId}/grant`, { scopes: ['messages.read', 'messages.write'] });
    await expect(bot.delete(msg2.id)).rejects.toMatchObject({ code: 'bot_scope' });
    await mgr.exit(s.id);
  });
});
