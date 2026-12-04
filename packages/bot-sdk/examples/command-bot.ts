/**
 * Slash command bot: registers /ping, /roll and /whoami.
 *
 *   BOT_TOKEN=zzb_… API_URL=http://localhost:4000 npx tsx packages/bot-sdk/examples/command-bot.ts
 *
 * Public answers need `messages.write`; ephemeral ones (only the caller sees them) need nothing more.
 */
import { ZirZirBot } from '../src';

const token = process.env.BOT_TOKEN;
if (!token) throw new Error('Set BOT_TOKEN');
const bot = new ZirZirBot({ token, apiUrl: process.env.API_URL ?? 'http://localhost:4000' });

bot.on('commandInvoke', async (i) => {
  try {
    if (i.name === 'ping') await i.reply('pong');
    else if (i.name === 'roll') {
      const sides = typeof i.options.sides === 'number' ? Math.min(Math.max(i.options.sides, 2), 1000) : 6;
      await i.reply(`🎲 ${i.user.displayName} rolled ${1 + Math.floor(Math.random() * sides)} (d${sides})`);
    } else if (i.name === 'whoami') await i.reply(`You are ${i.user.displayName} (${i.user.publicId}).`, { ephemeral: true });
  } catch (err) {
    console.error('answer failed:', err);
  }
});

bot.on('error', ({ error }) => console.error(error.message));
await bot.connect();
await bot.setCommands([
  { name: 'ping', description: 'Check that the bot is alive', options: [] },
  { name: 'roll', description: 'Roll a die', options: [{ name: 'sides', description: 'How many sides (default 6)', type: 'integer', required: false }] },
  { name: 'whoami', description: 'Shows who you are (only to you)', options: [] },
]);
console.log('Commands registered.');
