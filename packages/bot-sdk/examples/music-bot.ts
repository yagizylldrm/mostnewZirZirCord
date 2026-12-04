/**
 * Music bot: plays audio files from a folder into a voice channel.
 *
 *   BOT_TOKEN=zzb_… API_URL=http://localhost:4000 MUSIC_DIR=./music npx tsx packages/bot-sdk/examples/music-bot.ts
 *
 * Commands (in any text channel the bot can read):
 *   !join <voice channel name>   join that voice channel
 *   !play <file>                 queue a file from MUSIC_DIR (any format ffmpeg reads)
 *   !skip / !stop / !queue       skip the current song / stop and clear / show the queue
 *   !leave                       leave voice
 *
 * Needs ffmpeg on PATH and the scopes messages.read, messages.write, voice.connect, voice.speak.
 * The bot can only join voice while a person is in the session, and is removed when its access
 * is revoked.
 */
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { ZirZirBot, type MessageDTO } from '../src';
import { VoiceConnection, dispose } from '../src/voice';

const token = process.env.BOT_TOKEN;
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';
const musicDir = path.resolve(process.env.MUSIC_DIR ?? './music');
if (!token) throw new Error('Set BOT_TOKEN');

const RATE = 48_000;
const CHANNELS = 2;

const bot = new ZirZirBot({ token, apiUrl });
let voice: VoiceConnection | null = null;
let player: Awaited<ReturnType<VoiceConnection['createPlayer']>> | null = null;
const queue: string[] = [];
let playing: string | null = null;

/** Only plain file names inside MUSIC_DIR (no paths, no "..", no URLs). */
async function resolveSong(name: string) {
  const base = path.basename(name.trim());
  if (!base || base !== name.trim()) return null;
  const files = await readdir(musicDir).catch(() => [] as string[]);
  return files.includes(base) ? path.join(musicDir, base) : null;
}

/** Decodes a file to 16-bit PCM, 48 kHz stereo, with ffmpeg. */
function decode(file: string): Promise<Int16Array> {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-f', 's16le', '-ac', String(CHANNELS), '-ar', String(RATE), 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const chunks: Buffer[] = [];
    ff.stdout.on('data', (c: Buffer) => chunks.push(c));
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg exited with ${code}`));
      const buf = Buffer.concat(chunks);
      resolve(new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)));
    });
  });
}

async function playNext(say: (text: string) => Promise<unknown>) {
  if (playing || !player) return;
  const next = queue.shift();
  if (!next) return;
  playing = next;
  try {
    await say(`▶️ ${path.basename(next)}`);
    await player.play(await decode(next));
  } catch (err) {
    await say(`Couldn't play ${path.basename(next)}: ${(err as Error).message}`);
  } finally {
    playing = null;
  }
  await playNext(say);
}

async function leaveVoice() {
  queue.length = 0;
  player?.stop();
  await player?.close().catch(() => {});
  await voice?.leave().catch(() => {});
  player = null;
  voice = null;
}

async function onCommand(m: MessageDTO) {
  const [cmd, ...rest] = m.content.trim().split(/\s+/);
  const arg = rest.join(' ');
  const say = (text: string) => bot.send(m.channelId, text);
  switch (cmd) {
    case '!join': {
      const session = bot.sessionOf(m.channelId);
      const target = session?.channels.find((c) => c.type === 'VOICE' && c.name.toLowerCase() === arg.toLowerCase());
      if (!target) return say(`No voice channel called "${arg}" that I can see.`);
      await leaveVoice();
      voice = await VoiceConnection.join(bot, target.id);
      voice.on('disconnected', ({ reason }) => {
        if (voice) void say(`Left voice (${reason}).`);
        player = null;
        voice = null;
        queue.length = 0;
      });
      player = await voice.createPlayer(RATE, CHANNELS);
      return say(`Joined ${target.name}.`);
    }
    case '!play': {
      if (!player) return say('Use !join <voice channel> first.');
      const file = await resolveSong(arg);
      if (!file) return say(`No such file in the music folder: ${arg}`);
      queue.push(file);
      if (playing) return say(`Queued ${path.basename(file)} (#${queue.length}).`);
      return playNext(say);
    }
    case '!skip':
      player?.stop();
      return;
    case '!stop':
      queue.length = 0;
      player?.stop();
      return say('Stopped.');
    case '!queue':
      return say(queue.length ? queue.map((f, i) => `${i + 1}. ${path.basename(f)}`).join('\n') : 'The queue is empty.');
    case '!leave':
      await leaveVoice();
      return say('Bye!');
  }
}

bot.on('messageCreate', (m) => {
  if (!bot.user || m.authorId === bot.user.id || !m.content.startsWith('!')) return;
  onCommand(m).catch((err) => console.error('command failed:', err));
});
bot.on('ready', ({ user }) => console.log(`Music bot ready as ${user.displayName}; files from ${musicDir}`));
bot.on('error', ({ error, fatal }) => console.error(fatal ? 'stopped:' : 'error:', error.message));

await bot.connect();
process.on('SIGINT', async () => {
  await leaveVoice();
  bot.destroy();
  await dispose();
  process.exit(0);
});
