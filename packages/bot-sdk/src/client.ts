import { EventEmitter } from 'node:events';
import { io, type Socket } from 'socket.io-client';
import type {
  BotCommandDTO,
  BotDTO,
  CommandInvocation,
  BotReady,
  BotSessionAccess,
  ChannelDTO,
  MemberDTO,
  MessageDTO,
  PublicUser,
  ReactionDTO,
  ServerToClientEvents,
} from '@zirzircord/shared';
import { RestClient, ZirZirApiError } from './rest';

export const SDK_VERSION = '0.1.0';

export interface BotOptions {
  /** The bot token (`zzb_…`) from User settings → Bots. Keep it secret. */
  token: string;
  /** API base URL, e.g. `https://api.example.com`. */
  apiUrl: string;
  /** Reconnect delays (ms). Defaults: 1 s first, doubling up to 30 s, with jitter. */
  reconnectDelayMs?: number;
  reconnectDelayMaxMs?: number;
  /** REST retry settings (429/503 with Retry-After; network errors for GET). */
  maxRetries?: number;
  /** For tests: a custom fetch. */
  fetch?: typeof fetch;
}

/** Events a bot can listen to. */
export interface BotEvents {
  /** Connected (also after each reconnect) with the bot's sessions. */
  ready: [BotReady];
  /** Access in a session changed: approved, scopes, channels, name. */
  sessionUpdate: [BotSessionAccess];
  /** The bot can no longer see a session. */
  sessionRemove: [{ sessionId: string }];
  /** Needs `messages.read`. */
  messageCreate: [MessageDTO];
  messageUpdate: [MessageDTO];
  messageDelete: [{ channelId: string; messageId: string }];
  reactionUpdate: [{ channelId: string; messageId: string; reactions: ReactionDTO[] }];
  /** Needs `members.read`. */
  memberUpsert: [{ sessionId: string; member: MemberDTO }];
  memberRemove: [{ sessionId: string; userId: string }];
  userUpdate: [PublicUser];
  /** Needs `voice.connect`. */
  voiceState: [{ sessionId: string; channelId: string; participants: string[] }];
  /** Someone ran one of the bot's commands. Answer with `interaction.reply()` within 15 minutes. */
  commandInvoke: [Interaction];
  /** Lost the connection; it reconnects by itself unless `fatal`. */
  disconnect: [{ reason: string }];
  /** Something went wrong. `fatal` = the bot stopped (bad token, bots disabled). */
  error: [{ error: Error; fatal: boolean }];
}

const FATAL = new Set(['unauthorized', 'bots_disabled', 'app_required', 'bad_origin']);

/** Maps server events to SDK events. */
const EVENT_MAP: Partial<Record<keyof ServerToClientEvents, keyof BotEvents>> = {
  'message:new': 'messageCreate',
  'message:updated': 'messageUpdate',
  'message:deleted': 'messageDelete',
  'reaction:update': 'reactionUpdate',
  'member:upsert': 'memberUpsert',
  'member:removed': 'memberRemove',
  'user:updated': 'userUpdate',
  'voice:state': 'voiceState',
};

/**
 * A ZirZirCord bot: a live connection for events plus REST helpers.
 *
 * ```ts
 * const bot = new ZirZirBot({ token: process.env.BOT_TOKEN!, apiUrl: process.env.API_URL! });
 * bot.on('messageCreate', async (m) => {
 *   if (m.authorId !== bot.user?.id && m.content === '!ping') await bot.send(m.channelId, 'pong');
 * });
 * await bot.connect();
 * ```
 */
export class ZirZirBot extends EventEmitter<BotEvents> {
  readonly rest: RestClient;
  /** The bot's own user, after `ready`. */
  user: PublicUser | null = null;
  /** What the bot can see, kept up to date from gateway events. */
  readonly sessions = new Map<string, BotSessionAccess>();
  private socket: Socket | null = null;
  private stopped = false;

  constructor(private readonly options: BotOptions) {
    super();
    if (!/^zzb_[A-Za-z0-9_-]{43}$/.test(options.token)) throw new Error('That does not look like a bot token (zzb_…)');
    this.rest = new RestClient({
      apiUrl: options.apiUrl,
      token: options.token,
      clientId: `bot/sdk-${SDK_VERSION}`,
      maxRetries: options.maxRetries,
      fetch: options.fetch,
    });
  }

  /** Opens the gateway. Resolves on the first `ready`; rejects if the server refuses the bot. */
  connect(): Promise<BotReady> {
    if (this.socket) throw new Error('Already connected');
    this.stopped = false;
    const socket = io(this.options.apiUrl, {
      auth: { token: this.options.token, client: `bot/sdk-${SDK_VERSION}` },
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: this.options.reconnectDelayMs ?? 1000,
      reconnectionDelayMax: this.options.reconnectDelayMaxMs ?? 30_000,
      randomizationFactor: 0.5,
    });
    this.socket = socket;

    for (const [server, sdk] of Object.entries(EVENT_MAP)) {
      socket.on(server as 'message:new', (payload: unknown) => this.emit(sdk as 'messageCreate', payload as MessageDTO));
    }
    socket.on('command:invoke', (inv) => this.emit('commandInvoke', new Interaction(this, inv)));
    socket.on('bot:session', (a) => {
      this.sessions.set(a.sessionId, a);
      this.emit('sessionUpdate', a);
    });
    socket.on('bot:session_removed', (p) => {
      this.sessions.delete(p.sessionId);
      this.emit('sessionRemove', p);
    });
    return new Promise((resolve, reject) => {
      let first = true;
      /** The server refused or closed the bot for good: stop, settle connect(), report. */
      const fail = (error: ZirZirApiError) => {
        this.destroy();
        this.report(error, true);
        if (first) {
          first = false;
          reject(error);
        }
      };
      let retry = 0;
      const scheduleReconnect = () => {
        const base = this.options.reconnectDelayMs ?? 1000;
        const delay = Math.min(this.options.reconnectDelayMaxMs ?? 30_000, base * 2 ** retry++) * (0.5 + Math.random());
        setTimeout(() => {
          if (!this.stopped && this.socket === socket && !socket.connected) socket.connect();
        }, delay);
      };
      socket.on('bot:error', (p) => fail(new ZirZirApiError(0, p.error, p.message)));
      socket.on('connect', () => (retry = 0));
      socket.on('disconnect', (reason) => {
        if (this.stopped) return;
        this.emit('disconnect', { reason });
        // socket.io doesn't come back by itself after a server-side close: retry with backoff;
        // a revoked token then fails the handshake and stops the bot.
        if (reason === 'io server disconnect') scheduleReconnect();
      });
      socket.on('bot:ready', (r) => {
        this.user = r.user;
        this.sessions.clear();
        for (const s of r.sessions) this.sessions.set(s.sessionId, s);
        this.emit('ready', r);
        if (first) {
          first = false;
          resolve(r);
        }
      });
      socket.on('connect_error', (err) => {
        if (FATAL.has(err.message)) return fail(new ZirZirApiError(401, err.message, `The server refused the bot: ${err.message}`));
        // Temporary refusals (rate_limited, …) stop socket.io's own retries: retry with backoff here.
        if (!socket.active) scheduleReconnect();
      });
    });
  }

  /** 'error' without a listener would throw from inside socket handlers: log instead. */
  private report(error: Error, fatal: boolean) {
    if (this.listenerCount('error')) this.emit('error', { error, fatal });
    else console.error(`[zirzircord-bot] ${fatal ? 'stopped' : 'error'}: ${error.message}`);
  }

  /** Closes the connection for good. */
  destroy() {
    this.stopped = true;
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
  }

  // ---------------------------------------------------------------- helpers

  /** True when the message mentions this bot (`<@botId>`). */
  isMentioned(m: MessageDTO) {
    return !!this.user && m.mentions.includes(this.user.id);
  }

  /** The session a channel belongs to, from what the bot can see. */
  sessionOf(channelId: string): BotSessionAccess | undefined {
    for (const s of this.sessions.values()) if (s.channels.some((c: ChannelDTO) => c.id === channelId)) return s;
    return undefined;
  }

  // ---------------------------------------------------------------- REST

  me() {
    return this.rest.request<{ bot: BotDTO; sessions: { id: string; name: string; status: string; grantedScopes: string[] }[] }>('GET', '/bots/@me');
  }

  /** Every session the bot can see now (the same data as `ready`). */
  async listSessions() {
    return (await this.rest.request<{ sessions: BotSessionAccess[] }>('GET', '/bots/@me/sessions')).sessions;
  }

  /** Asks to join a session with its invite code; `pending` until a manager approves. */
  join(code: string) {
    return this.rest.request<{ status: 'joined' | 'pending' }>('POST', '/sessions/join', { code });
  }

  /** Needs `messages.read`. Newest last; `before` pages backwards. */
  async messages(channelId: string, opts: { before?: string; limit?: number } = {}) {
    const q = new URLSearchParams();
    if (opts.before) q.set('before', opts.before);
    if (opts.limit) q.set('limit', String(opts.limit));
    const qs = q.size ? `?${q}` : '';
    return this.rest.request<{ messages: MessageDTO[]; hasMore: boolean }>('GET', `/channels/${encodeURIComponent(channelId)}/messages${qs}`);
  }

  /** Needs `messages.write`. */
  async send(channelId: string, content: string | { content: string; replyToId?: string; gifId?: string }) {
    const body = typeof content === 'string' ? { content } : content;
    return (await this.rest.request<{ message: MessageDTO }>('POST', `/channels/${encodeURIComponent(channelId)}/messages`, body)).message;
  }

  /** Replies to a message in its channel. */
  reply(to: MessageDTO, content: string) {
    return this.send(to.channelId, { content, replyToId: to.id });
  }

  /** Edits one of the bot's own messages. */
  async edit(messageId: string, content: string) {
    return (await this.rest.request<{ message: MessageDTO }>('PATCH', `/messages/${encodeURIComponent(messageId)}`, { content })).message;
  }

  /** The bot's own messages need `messages.write`; anyone else's also `moderation`. */
  async delete(messageId: string) {
    await this.rest.request('DELETE', `/messages/${encodeURIComponent(messageId)}`);
  }

  /** Needs `messages.write`. Returns the message's reactions, or [] when the bot lacks `messages.read`. */
  async react(messageId: string, emoji: string): Promise<ReactionDTO[]> {
    const r = await this.rest.request<{ reactions?: ReactionDTO[] }>('PUT', `/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(emoji)}`);
    return r.reactions ?? [];
  }

  /** Same as react(). */
  async unreact(messageId: string, emoji: string): Promise<ReactionDTO[]> {
    const r = await this.rest.request<{ reactions?: ReactionDTO[] }>('DELETE', `/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(emoji)}`);
    return r.reactions ?? [];
  }

  /** Replaces the bot's slash commands (at most 25). People see them where the bot works. */
  async setCommands(commands: BotCommandDTO[]) {
    return (await this.rest.request<{ commands: BotCommandDTO[] }>('PUT', '/bots/@me/commands', { commands })).commands;
  }

  async commands() {
    return (await this.rest.request<{ commands: BotCommandDTO[] }>('GET', '/bots/@me/commands')).commands;
  }

  /** Needs `members.read`. */
  async members(sessionId: string) {
    return (await this.rest.request<{ members: MemberDTO[] }>('GET', `/sessions/${encodeURIComponent(sessionId)}/members`)).members;
  }
}

/** One run of a bot command. */
export class Interaction implements CommandInvocation {
  readonly interactionId: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly user: PublicUser;
  readonly name: string;
  readonly options: Record<string, string | number | boolean>;
  readonly expiresAt: string;

  constructor(
    private readonly bot: ZirZirBot,
    inv: CommandInvocation,
  ) {
    this.interactionId = inv.interactionId;
    this.sessionId = inv.sessionId;
    this.channelId = inv.channelId;
    this.user = inv.user;
    this.name = inv.name;
    this.options = inv.options;
    this.expiresAt = inv.expiresAt;
  }

  /**
   * Answers: a message in the channel (needs `messages.write`), or with `ephemeral` only to the
   * person who ran the command. Up to 5 answers per run.
   */
  async reply(content: string, opts: { ephemeral?: boolean } = {}): Promise<MessageDTO | null> {
    const r = await this.bot.rest.request<{ message?: MessageDTO }>('POST', `/interactions/${encodeURIComponent(this.interactionId)}/respond`, { content, ephemeral: !!opts.ephemeral });
    return r.message ?? null;
  }
}
