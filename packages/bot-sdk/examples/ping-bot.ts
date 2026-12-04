/**
 * Minimal message bot: answers `!ping`, echoes `!echo <text>`, and says hi when mentioned.
 *
 *   BOT_TOKEN=zzb_… API_URL=http://localhost:4000 npx tsx packages/bot-sdk/examples/ping-bot.ts
 *
 * Needs the scopes `messages.read` and `messages.write`, granted in the session.
 */
import { ZirZirBot } from '../src';

const token = process.env.BOT_TOKEN;
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';
if (!token) throw new Error('Set BOT_TOKEN');

const bot = new ZirZirBot({ token, apiUrl });

bot.on('ready', ({ user, sessions }) => {
  console.log(`Ready as ${user.displayName}, in ${sessions.length} session(s)`);
});

bot.on('messageCreate', async (m) => {
  if (!bot.user || m.authorId === bot.user.id) return; // never answer yourself
  try {
    if (m.content === '!ping') await bot.reply(m, 'pong');
    else if (m.content.startsWith('!echo ')) await bot.send(m.channelId, m.content.slice(6));
    else if (bot.isMentioned(m)) await bot.react(m.id, '👋');
  } catch (err) {
    console.error('reply failed:', err);
  }
});

bot.on('error', ({ error, fatal }) => console.error(fatal ? 'stopped:' : 'error:', error.message));
bot.on('disconnect', ({ reason }) => console.warn('disconnected, reconnecting:', reason));

const code = process.env.JOIN_CODE;
if (code) console.log('join:', await bot.join(code));
await bot.connect();
process.on('SIGINT', () => {
  bot.destroy();
  process.exit(0);
});
