import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ZirZirBot, type Interaction } from '../../../packages/bot-sdk/src';
import { env } from '../src/env';
import { prisma } from '../src/lib/db';
import { redis } from '../src/lib/redis';
import { clearAccessCache } from '../src/sessions/access';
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

async function setup(name: string, scopes: string[], connect = true) {
  const owner = await person(name);
  const s = (await owner.req('POST', '/sessions', { name: 'Commands' })).body.session;
  const snap = await owner.enter(s.id);
  await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: true, requireBotApproval: false });
  const text = snap.channels.find((c: any) => c.type === 'TEXT')!;
  const made = await owner.req('POST', '/me/bots', { displayName: validName(`Cmd${randomUUID().slice(0, 5)}`), scopes });
  const bot = new ZirZirBot({ token: made.body.token, apiUrl: base });
  bot.on('error', () => {});
  bots.push(bot);
  await bot.join(s.code);
  if (connect) await bot.connect();
  await bot.setCommands([
    { name: 'roll', description: 'Roll a die', options: [{ name: 'sides', description: 'Sides', type: 'integer', required: true }, { name: 'label', description: 'Label', type: 'string', required: false }] },
    { name: 'poke', description: 'Poke someone', options: [{ name: 'who', description: 'Who', type: 'user', required: true }] },
  ]);
  return { owner, s, text, bot, botId: made.body.bot.user.id as string, token: made.body.token as string };
}

const nextInvoke = (bot: ZirZirBot) => new Promise<Interaction>((res) => bot.once('commandInvoke', res));

describe('slash commands', () => {
  it('a bot registers a valid command list; people see the commands of working bots only', async () => {
    const { owner, s, bot, botId } = await setup('CmdList', ['messages.write']);
    await expect(bot.setCommands([{ name: 'Bad Name', description: 'x', options: [] }])).rejects.toMatchObject({ status: 400 });
    expect((await bot.commands()).map((c) => c.name)).toEqual(['poke', 'roll']);
    const list = await owner.req('GET', `/sessions/${s.id}/commands`);
    expect(list.body.commands.map((c: any) => `${c.bot.id}/${c.name}`).sort()).toEqual([`${botId}/poke`, `${botId}/roll`]);

    // Bots off in the session: no commands offered.
    await owner.req('PATCH', `/sessions/${s.id}`, { allowBots: false });
    expect((await owner.req('GET', `/sessions/${s.id}/commands`)).body.commands).toEqual([]);
    await owner.exit(s.id);
  });

  it('running a command sends typed, checked values to the bot only', async () => {
    const { owner, s, text, bot } = await setup('CmdRun', ['messages.write']);
    const got = nextInvoke(bot);
    const run = await owner.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'roll', options: { sides: '20', label: 'big' } });
    expect(run.status).toBe(200);
    const i = await got;
    expect(i).toMatchObject({ interactionId: run.body.interactionId, channelId: text.id, name: 'roll', options: { sides: 20, label: 'big' } });
    expect(i.user.id).toBe(owner.userId);

    for (const [options, why] of [
      [{}, 'missing required'],
      [{ sides: 'many' }, 'wrong type'],
      [{ sides: 6, extra: 'x' }, 'unknown option'],
    ] as const) {
      const r = await owner.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'roll', options });
      expect(r.status, why).toBe(400);
    }
    const outsider = randomUUID();
    expect((await owner.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'poke', options: { who: outsider } })).status).toBe(400);
    expect((await owner.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'nope' })).status).toBe(404);
    await owner.exit(s.id);
  });

  it('answers: in the channel with messages.write, or only to the caller; max five; only by that bot', async () => {
    const { owner, s, text, bot } = await setup('CmdAnswer', ['messages.write']);
    const other = await person('CmdOther');
    await other.req('POST', '/sessions/join', { code: s.code });
    await other.enter(s.id);

    let got = nextInvoke(bot);
    await owner.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'roll', options: { sides: 6 } });
    let i = await got;
    const msg = await i.reply('🎲 4');
    expect(msg?.authorId).toBe(bot.user!.id);
    await other.waitFor('message:new', (m) => m.id === msg!.id);

    owner.clearEvents();
    other.clearEvents();
    await i.reply('secret', { ephemeral: true });
    const eph = await owner.waitFor('command:response', (r) => r.interactionId === i.interactionId);
    expect(eph.content).toBe('secret');
    await new Promise((r) => setTimeout(r, 200));
    expect(other.events.some(([e]) => e === 'command:response')).toBe(false);

    for (let n = 0; n < 3; n++) await i.reply(`more ${n}`, { ephemeral: true });
    await expect(i.reply('sixth', { ephemeral: true })).rejects.toMatchObject({ code: 'too_many_responses' });

    // Another bot can't answer this interaction.
    const intruder = await setup('CmdIntruder', ['messages.write'], false);
    await expect(intruder.bot.rest.request('POST', `/interactions/${i.interactionId}/respond`, { content: 'hijack' })).rejects.toMatchObject({ status: 404 });

    // Without messages.write: only ephemeral answers.
    await owner.req('POST', `/sessions/${s.id}/bots/${bot.user!.id}/grant`, { scopes: [] });
    got = nextInvoke(bot);
    await owner.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'roll', options: { sides: 6 } });
    i = await got;
    await expect(i.reply('public')).rejects.toMatchObject({ code: 'bot_scope' });
    expect(await i.reply('private', { ephemeral: true })).toBeNull();
    await other.exit(s.id);
    await owner.exit(s.id);
    await intruder.owner.exit(intruder.s.id);
  });

  it('public answers follow the normal message rules (mentions, timeouts, spam limits)', async () => {
    const { owner, s, text, bot } = await setup('CmdRules', ['messages.write']);
    const run = async () => {
      const got = nextInvoke(bot);
      await owner.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'roll', options: { sides: 6 } });
      return got;
    };
    let i = await run();
    const m = await i.reply(`@everyone hi <@${randomUUID()}> <@${owner.userId}>`);
    expect(m!.mentionsEveryone).toBe(false); // members can't ping everyone here
    expect(m!.content).not.toContain('@everyone');
    expect(m!.mentions).toEqual([owner.userId]); // outsiders dropped

    await prisma.sessionMember.update({ where: { sessionId_userId: { sessionId: s.id, userId: bot.user!.id } }, data: { timeoutUntil: new Date(Date.now() + 60_000) } });
    clearAccessCache();
    await expect(i.reply('while timed out')).rejects.toMatchObject({ code: 'timed_out' });
    await expect(i.reply('privately', { ephemeral: true })).rejects.toMatchObject({ code: 'timed_out' });
    await prisma.sessionMember.update({ where: { sessionId_userId: { sessionId: s.id, userId: bot.user!.id } }, data: { timeoutUntil: null } });
    clearAccessCache();

    i = await run();
    await redis.set(`spam:msg:${s.id}:${bot.user!.id}`, '100', 'PX', 60_000);
    // 429 + an automatic timeout (the SDK's retry then meets the timeout itself).
    await expect(i.reply('too fast')).rejects.toMatchObject({ code: 'timed_out' });
    expect((await prisma.sessionMember.findUniqueOrThrow({ where: { sessionId_userId: { sessionId: s.id, userId: bot.user!.id } } })).timeoutUntil).not.toBeNull();
    await owner.exit(s.id);
  });

  it('an ephemeral answer never reaches a caller who lost access', async () => {
    const { owner, s, text, bot } = await setup('CmdLost', ['messages.write']);
    const caller = await person('CmdCaller');
    await caller.req('POST', '/sessions/join', { code: s.code });
    await caller.enter(s.id);
    const got = nextInvoke(bot);
    await caller.req('POST', `/channels/${text.id}/commands`, { botId: bot.user!.id, name: 'roll', options: { sides: 6 } });
    const i = await got;
    expect((await owner.req('POST', `/channels/${text.id}/bans/${caller.userId}`, {})).status).toBe(200);
    caller.clearEvents();
    await expect(i.reply('secret', { ephemeral: true })).rejects.toMatchObject({ code: 'caller_gone' });
    await new Promise((r) => setTimeout(r, 200));
    expect(caller.events.some(([e]) => e === 'command:response')).toBe(false);
    await owner.exit(s.id);
  });

  it('concurrent command list replacements never merge', async () => {
    const { owner, s, bot } = await setup('CmdRace', [], false);
    const list = (p: string) => Array.from({ length: 25 }, (_, n) => ({ name: `${p}${n}`, description: 'x', options: [] }));
    await bot.setCommands([]);
    await Promise.all([bot.setCommands(list('a')), bot.setCommands(list('b'))]);
    const names = (await bot.commands()).map((c) => c.name[0]);
    expect(names).toHaveLength(25);
    expect(new Set(names).size).toBe(1);
    await owner.exit(s.id);
  });

  it('offline bots, banned channels and bots calling commands are refused', async () => {
    const { owner, s, text, bot, botId, token } = await setup('CmdRefuse', ['messages.write'], false);
    expect((await owner.req('POST', `/channels/${text.id}/commands`, { botId, name: 'roll', options: { sides: 6 } })).body.error).toBe('bot_offline');
    await bot.connect();
    await owner.req('POST', `/channels/${text.id}/bans/${botId}`, {});
    expect((await owner.req('POST', `/channels/${text.id}/commands`, { botId, name: 'roll', options: { sides: 6 } })).status).toBe(404);
    const asBot = await fetch(`${base}/channels/${text.id}/commands`, {
      method: 'POST',
      headers: { 'x-zz-client': 'bot/test', authorization: `Bot ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ botId, name: 'roll', options: { sides: 6 } }),
    });
    expect(asBot.status).toBe(403);
    await owner.exit(s.id);
  });
});
