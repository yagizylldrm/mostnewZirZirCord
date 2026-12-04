/**
 * Music bot: plays audio files from one folder into a voice channel, per session.
 *
 *   BOT_TOKEN=zzb_… API_URL=http://localhost:4000 MUSIC_DIR=./music npx tsx packages/bot-sdk/examples/music-bot.ts
 *
 * Commands (in a text channel of the session):
 *   !join <voice channel name>   join that voice channel of this session
 *   !play <file>                 queue a file from MUSIC_DIR (any format ffmpeg reads)
 *   !skip / !stop / !queue       skip the current song / stop and clear / show the queue
 *   !leave                       leave voice
 *
 * Needs ffmpeg on PATH and the scopes messages.read, messages.write, voice.connect, voice.speak.
 * The bot can only join voice while a person is in the session, and is removed when its access
 * is revoked. Each session has its own player and queue; commands only affect their session.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { ZirZirBot, type MessageDTO } from '../src';
import { VoiceConnection, dispose } from '../src/voice';

const token = process.env.BOT_TOKEN;
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';
const musicDir = path.resolve(process.env.MUSIC_DIR ?? './music');
if (!token) throw new Error('Set BOT_TOKEN');

const RATE = 48_000;
const CHANNELS = 2;
const MAX_QUEUE = 50;

interface SessionPlayer {
  voice: VoiceConnection;
  player: Awaited<ReturnType<VoiceConnection['createPlayer']>>;
  queue: string[];
  playing: string | null;
  decoder: ChildProcess | null;
}

const bot = new ZirZirBot({ token, apiUrl });
const players = new Map<string, SessionPlayer>();

/**
 * A song name → a regular file directly inside MUSIC_DIR. Plain names only (no paths), no
 * symlinks, and the real path must still be inside the folder.
 */
async function resolveSong(name: string) {
  const base = name.trim();
  if (!base || base !== path.basename(base) || base.startsWith('.')) return null;
  const candidate = path.join(musicDir, base);
  try {
    const st = await lstat(candidate);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    const real = await realpath(candidate);
    const root = await realpath(musicDir);
    return path.dirname(real) === root ? real : null;
  } catch {
    return null;
  }
}

/**
 * Streams a file through ffmpeg as 16-bit PCM. The file is read here and piped in, and ffmpeg
 * may only use pipes: a playlist or concat file can't make it open anything else.
 */
async function* decode(file: string, sp: SessionPlayer): AsyncGenerator<Int16Array> {
  const ff = spawn(
    'ffmpeg',
    ['-v', 'error', '-protocol_whitelist', 'pipe', '-i', 'pipe:0', '-f', 's16le', '-ac', String(CHANNELS), '-ar', String(RATE), 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  sp.decoder = ff;
  const input = createReadStream(file);
  input.pipe(ff.stdin!).on('error', () => {});
  input.on('error', () => ff.kill('SIGKILL'));
  let odd: Buffer | null = null;
  try {
    for await (const chunk of ff.stdout! as AsyncIterable<Buffer>) {
      const buf: Buffer = odd ? Buffer.concat([odd, chunk]) : chunk;
      const even = buf.length - (buf.length % 2);
      odd = even < buf.length ? buf.subarray(even) : null;
      const copy = Buffer.from(buf.subarray(0, even)); // aligned copy of this chunk only
      yield new Int16Array(copy.buffer, copy.byteOffset, even / 2);
    }
  } finally {
    input.destroy();
    ff.kill('SIGKILL');
    if (sp.decoder === ff) sp.decoder = null;
  }
}

function stopDecoding(sp: SessionPlayer) {
  sp.decoder?.kill('SIGKILL');
  sp.decoder = null;
  sp.player.stop();
}

async function playNext(sessionId: string, say: (text: string) => Promise<unknown>) {
  const sp = players.get(sessionId);
  if (!sp || sp.playing) return;
  const next = sp.queue.shift();
  if (!next) return;
  sp.playing = next;
  try {
    await say(`▶️ ${path.basename(next)}`);
    await sp.player.play(decode(next, sp));
  } catch (err) {
    await say(`Couldn't play ${path.basename(next)}: ${(err as Error).message}`);
  } finally {
    sp.playing = null;
  }
  if (players.get(sessionId) === sp) await playNext(sessionId, say);
}

async function leaveVoice(sessionId: string) {
  const sp = players.get(sessionId);
  if (!sp) return;
  players.delete(sessionId);
  sp.queue.length = 0;
  stopDecoding(sp);
  await sp.player.close().catch(() => {});
  await sp.voice.leave().catch(() => {});
}

/** Join/leave run one at a time per session, so two quick !join can't leave a connection behind. */
const transitions = new Map<string, Promise<unknown>>();
function inOrder<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const run = (transitions.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(fn);
  transitions.set(sessionId, run.catch(() => {}));
  return run;
}

async function onCommand(m: MessageDTO) {
  const session = bot.sessionOf(m.channelId);
  if (!session) return; // a channel the bot doesn't know: ignore
  const sessionId = session.sessionId;
  const [cmd, ...rest] = m.content.trim().split(/\s+/);
  const arg = rest.join(' ');
  const say = (text: string) => bot.send(m.channelId, text);
  const sp = players.get(sessionId);
  switch (cmd) {
    case '!join': {
      const target = session.channels.find((c) => c.type === 'VOICE' && c.name.toLowerCase() === arg.toLowerCase());
      if (!target) return say(`No voice channel called "${arg}" here.`);
      const entry = await inOrder(sessionId, async () => {
        await leaveVoice(sessionId);
        const voice = await VoiceConnection.join(bot, target.id);
        try {
          const player = await voice.createPlayer(RATE, CHANNELS);
          const e: SessionPlayer = { voice, player, queue: [], playing: null, decoder: null };
          players.set(sessionId, e);
          return e;
        } catch (err) {
          await voice.leave().catch(() => {});
          throw err;
        }
      });
      const { voice } = entry;
      voice.on('disconnected', ({ reason }) => {
        if (players.get(sessionId) !== entry) return;
        players.delete(sessionId);
        stopDecoding(entry);
        void say(`Left voice (${reason}).`).catch(() => {});
      });
      return say(`Joined ${target.name}.`);
    }
    case '!play': {
      if (!sp) return say('Use !join <voice channel> first.');
      const file = await resolveSong(arg);
      if (!file) return say(`No such file in the music folder: ${arg}`);
      if (sp.queue.length >= MAX_QUEUE) return say('The queue is full.');
      sp.queue.push(file);
      if (sp.playing) return say(`Queued ${path.basename(file)} (#${sp.queue.length}).`);
      return playNext(sessionId, say);
    }
    case '!skip':
      if (sp) stopDecoding(sp);
      return;
    case '!stop':
      if (!sp) return;
      sp.queue.length = 0;
      stopDecoding(sp);
      return say('Stopped.');
    case '!queue':
      if (!sp) return;
      return say(sp.queue.length ? sp.queue.map((f, i) => `${i + 1}. ${path.basename(f)}`).join('\n') : 'The queue is empty.');
    case '!leave':
      await inOrder(sessionId, () => leaveVoice(sessionId));
      return say('Bye!');
  }
}

bot.on('messageCreate', (m) => {
  if (!bot.user || m.authorId === bot.user.id || !m.content.startsWith('!')) return;
  onCommand(m).catch((err) => console.error('command failed:', err));
});
bot.on('sessionRemove', ({ sessionId }) => void leaveVoice(sessionId));
bot.on('ready', ({ user }) => console.log(`Music bot ready as ${user.displayName}; files from ${musicDir}`));
bot.on('error', ({ error, fatal }) => console.error(fatal ? 'stopped:' : 'error:', error.message));

await bot.connect();
process.on('SIGINT', async () => {
  await Promise.all([...players.keys()].map(leaveVoice));
  bot.destroy();
  await dispose();
  process.exit(0);
});
