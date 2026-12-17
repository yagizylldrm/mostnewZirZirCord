import type {
  AuthResponse,
  AuthTokens,
  BanDTO,
  BotDTO,
  SessionBotDTO,
  SessionCommandDTO,
  BotInviteDTO,
  BotInviteInfo,
  WebhookDTO,
  WebhookSecrets,
  ChannelDTO,
  CreateChannelInput,
  CreateUploadInput,
  GifPage,
  MemberDTO,
  MessageDTO,
  NotifyLevel,
  NotifySettings,
  NotifySettingsInput,
  PublicUser,
  ReactionDTO,
  RoleDTO,
  SelfUser,
  SendMessageInput,
  SessionDTO,
  SetSessionListItem,
  StickerDTO,
  UpdateChannelInput,
  UpdateProfileInput,
  UpdateSessionInput,
  UploadTicket,
  VoiceTokenResponse,
} from '@zirzircord/shared';
import { CLIENT_HEADER } from '@zirzircord/shared';
import type { KeyValueStorage } from './platform';
import { randomId } from './platform';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const K_TOKENS = 'zz.tokens'; // legacy single-account storage (migrated)
const K_ACCOUNTS = 'zz.accounts';
const K_ACTIVE = 'zz.activeAccount';
const K_DEVICE = 'zz.deviceId';

/** What we remember about each signed-in account on this device. */
export interface AccountSummary {
  id: string;
  displayName: string;
  publicId: string;
  avatarUrl: string | null;
  avatarStaticUrl: string | null;
  isGuest: boolean;
}
interface SavedAccount {
  user: AccountSummary;
  tokens: AuthTokens;
}

export type MediaPurpose = 'avatar' | 'banner' | 'sticker' | 'sessionIcon';

/** Unauthenticated auth endpoints: a 401 there means wrong credentials, not an expired access token. */
const PUBLIC_AUTH_PATHS = new Set(['/auth/guest', '/auth/register', '/auth/login', '/auth/refresh', '/auth/logout']);

/** When an access token was issued (ms), 0 if unreadable: newer pairs always win over older ones. */
function issuedAtOf(token: string | undefined): number {
  if (!token) return 0;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.iatms === 'number' ? payload.iatms : typeof payload.iat === 'number' ? payload.iat * 1000 : 0;
  } catch {
    return 0;
  }
}
const newer = (a: AuthTokens | null | undefined, b: AuthTokens | null | undefined) => issuedAtOf(a?.accessToken) > issuedAtOf(b?.accessToken);

/** Whether an access token expires within a minute (or can't be read). */
function accessTokenExpiring(token: string) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.exp * 1000 - Date.now() < 60_000;
  } catch {
    return true;
  }
}

/**
 * Thin typed REST client. Refreshes the access token automatically on 401 and
 * persists tokens in the platform storage.
 */
export class ApiClient {
  private tokens: AuthTokens | null = null;
  private saved: SavedAccount[] = [];
  private activeId: string | null = null;
  private refreshing: Promise<boolean> | null = null;
  /** The account the in-flight refresh belongs to. */
  private refreshingFor: string | null = null;
  deviceId = '';
  onAuthLost: () => void = () => {};

  constructor(
    public baseUrl: string,
    private storage: KeyValueStorage,
    /** X-ZZ-Client value, e.g. "web/0.1.0". */
    public client: string,
  ) {}

  async init() {
    this.deviceId = (await this.storage.get(K_DEVICE)) ?? '';
    if (!this.deviceId) {
      this.deviceId = randomId();
      await this.storage.set(K_DEVICE, this.deviceId);
    }
    try {
      this.saved = JSON.parse((await this.storage.get(K_ACCOUNTS)) ?? '[]');
    } catch {
      this.saved = [];
    }
    this.activeId = await this.storage.get(K_ACTIVE);
    this.tokens = this.saved.find((a) => a.user.id === this.activeId)?.tokens ?? null;
    if (!this.tokens) {
      // Migrate the old single-account storage; the account summary is filled in after /me.
      const legacy = await this.storage.get(K_TOKENS);
      this.tokens = legacy ? JSON.parse(legacy) : null;
      this.activeId = null;
    }
    return !!this.tokens;
  }

  get accessToken() {
    return this.tokens?.accessToken ?? null;
  }

  /** Accounts signed in on this device (active one first). */
  accounts(): AccountSummary[] {
    const list = this.saved.map((a) => a.user);
    return [...list.filter((u) => u.id === this.activeId), ...list.filter((u) => u.id !== this.activeId)];
  }

  get activeAccountId() {
    return this.activeId;
  }

  private async persist() {
    // Other tabs share this storage: keep any account's tokens that a tab saved more recently
    // than what this tab holds (e.g. a profile update here must not write back an old pair).
    try {
      const stored: SavedAccount[] = JSON.parse((await this.storage.get(K_ACCOUNTS)) ?? '[]');
      for (const acc of this.saved) {
        const theirs = stored.find((a) => a.user.id === acc.user.id)?.tokens;
        if (theirs && newer(theirs, acc.tokens)) {
          acc.tokens = theirs;
          if (acc.user.id === this.activeId) this.tokens = theirs;
        }
      }
    } catch {}
    await this.storage.set(K_ACCOUNTS, JSON.stringify(this.saved));
    if (this.activeId) await this.storage.set(K_ACTIVE, this.activeId);
    else await this.storage.remove(K_ACTIVE);
    await this.storage.remove(K_TOKENS);
  }

  /** Makes `user` the active account with these tokens (adds it if new). */
  async activate(user: AccountSummary, tokens: AuthTokens) {
    this.saved = [{ user: summarize(user), tokens }, ...this.saved.filter((a) => a.user.id !== user.id)];
    this.activeId = user.id;
    this.tokens = tokens;
    await this.persist();
  }

  /** Refreshes the stored name/avatar of the active account (after /me or a profile edit). */
  async rememberUser(user: AccountSummary) {
    if (!this.tokens) return;
    if (!this.activeId || this.activeId === user.id) await this.activate(user, this.tokens);
  }

  /** Switches to another saved account. Returns false if it isn't saved. */
  async switchTo(userId: string) {
    const acc = this.saved.find((a) => a.user.id === userId);
    if (!acc) return false;
    this.activeId = userId;
    this.tokens = acc.tokens;
    await this.persist();
    return true;
  }

  async removeAccount(userId: string) {
    this.saved = this.saved.filter((a) => a.user.id !== userId);
    if (this.activeId === userId) {
      this.activeId = null;
      this.tokens = null;
    }
    await this.persist();
  }

  async setTokens(t: AuthTokens | null) {
    if (!t) {
      if (this.activeId) return this.removeAccount(this.activeId);
      this.tokens = null;
      await this.storage.remove(K_TOKENS);
      return;
    }
    this.tokens = t;
    const acc = this.saved.find((a) => a.user.id === this.activeId);
    if (acc) acc.tokens = t;
    await this.persist();
  }

  /** Returns a valid access token (refreshing if it is about to expire). */
  async freshAccessToken(): Promise<string | null> {
    if (!this.tokens) return null;
    // Another tab may have replaced the pair (refresh, password change, sign out other devices).
    await this.adoptStoredTokens();
    if (accessTokenExpiring(this.tokens.accessToken)) await this.refresh();
    return this.tokens?.accessToken ?? null;
  }

  /**
   * Refresh tokens are single-use, and another tab or window of this app may have rotated ours
   * already and saved the new pair. Picks that up. Returns true if newer tokens were adopted.
   */
  private async adoptStoredTokens(): Promise<boolean> {
    if (!this.tokens || !this.activeId) return false;
    let saved: SavedAccount[];
    try {
      saved = JSON.parse((await this.storage.get(K_ACCOUNTS)) ?? '[]');
    } catch {
      return false;
    }
    const stored = saved.find((a) => a.user.id === this.activeId)?.tokens;
    // Only a strictly newer pair (another tab refreshed later); never go back to an older one.
    if (!stored || !newer(stored, this.tokens)) return false;
    this.tokens = stored;
    const mine = this.saved.find((a) => a.user.id === this.activeId);
    if (mine) mine.tokens = stored;
    return true;
  }

  /**
   * Refreshes the active account's tokens. The work is bound to the account it started for:
   * if the user switches account at any await, it stops instead of touching the other account.
   */
  private refresh(): Promise<boolean> {
    if (!this.refreshing || this.refreshingFor !== this.activeId) {
      const sentFor = this.activeId;
      this.refreshingFor = sentFor;
      let run!: Promise<boolean>;
      run = (async () => {
        const switched = () => this.activeId !== sentFor;
        if (!this.tokens) return false;
        try {
          // Another tab may already hold a fresh pair: use it instead of a spent refresh token.
          const adopted = await this.adoptStoredTokens();
          if (switched() || !this.tokens) return false;
          if (adopted && !accessTokenExpiring(this.tokens.accessToken)) return true;
          const sent = this.tokens.refreshToken;
          const res = await fetch(`${this.baseUrl}/auth/refresh`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', [CLIENT_HEADER]: this.client },
            body: JSON.stringify({ refreshToken: sent, deviceId: this.deviceId }),
          });
          if (res.status === 401) {
            if (switched()) return false;
            // Lost a race with another tab that refreshed at the same moment: use its tokens.
            // The winner may not have saved them yet, so look again after a moment before giving up.
            if (await this.adoptStoredTokens()) return true;
            await new Promise((r) => setTimeout(r, 1500));
            if (switched()) return false;
            if (await this.adoptStoredTokens()) return true;
            // This tab got a newer pair meanwhile (e.g. it changed the password): the refused
            // token is no longer the one in use, so keep what we have.
            if (switched() || (this.tokens && this.tokens.refreshToken !== sent)) return true;
            await this.setTokens(null);
            this.onAuthLost();
            return false;
          }
          if (!res.ok) return false; // network/server hiccup: keep tokens, try later
          const fresh: AuthTokens = await res.json();
          // A newer pair may have arrived meanwhile (password change, sign out other devices):
          // a late answer from before that must not overwrite it.
          if (this.activeId !== sentFor) {
            await this.setTokensFor(sentFor, fresh); // the user switched account meanwhile
            return true;
          }
          if (newer(this.tokens, fresh)) return true;
          await this.setTokens(fresh);
          return true;
        } catch {
          return false;
        } finally {
          if (this.refreshing === run) {
            this.refreshing = null;
            this.refreshingFor = null;
          }
        }
      })();
      this.refreshing = run;
    }
    return this.refreshing;
  }

  async request<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
    const accountId = this.activeId; // a retry after refreshing must be for this same account
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        method,
        headers: {
          [CLIENT_HEADER]: this.client,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(this.tokens ? { authorization: `Bearer ${this.tokens.accessToken}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError(0, 'network', 'Cannot reach the ZirZirCord server');
    }
    // Sign-in endpoints answer 401 for wrong credentials: no refresh for those. Authenticated
    // ones (like /auth/logout-others) do refresh an expired access token and retry.
    if (res.status === 401 && retry && this.tokens && !PUBLIC_AUTH_PATHS.has(path) && this.activeId === accountId) {
      if ((await this.refresh()) && this.activeId === accountId) return this.request<T>(method, path, body, false);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? `Request failed (${res.status})`);
    return data as T;
  }

  // ---------------------------------------------------------------- auth
  // These return the new account WITHOUT activating it, so the caller can first
  // leave the current account's sessions, then call activate().
  guest(displayName: string) {
    return this.request<AuthResponse>('POST', '/auth/guest', { displayName, deviceId: this.deviceId });
  }
  register(displayName: string, email: string, password: string) {
    return this.request<AuthResponse>('POST', '/auth/register', { displayName, email, password, deviceId: this.deviceId });
  }
  login(email: string, password: string) {
    return this.request<AuthResponse>('POST', '/auth/login', { email, password, deviceId: this.deviceId });
  }
  async upgrade(email: string, password: string) {
    return (await this.request<{ user: SelfUser }>('POST', '/auth/upgrade', { email, password })).user;
  }
  /** Signs the active account out on the server and forgets it on this device. */
  // ---------------------------------------------------------------- push
  pushConfig() {
    return this.request<{ webPushKey: string | null; fcm: boolean }>('GET', '/push/config');
  }
  /** web: token = PushSubscription JSON; android: token = FCM registration token. */
  registerPushDevice(platform: 'web' | 'android', token: string) {
    return this.request('POST', '/push/devices', { platform, token });
  }
  unregisterPushDevice() {
    return this.request('DELETE', '/push/devices');
  }

  /** Changes the password; the server signs out every other device and returns new tokens for this one. */
  async changePassword(currentPassword: string, newPassword: string) {
    const userId = this.activeId;
    await this.setTokensFor(userId, await this.request<AuthTokens>('POST', '/me/password', { currentPassword, newPassword }));
  }
  /** Signs out every other device of the active account (this one gets new tokens). */
  async logoutOthers() {
    const userId = this.activeId;
    await this.setTokensFor(userId, await this.request<AuthTokens>('POST', '/auth/logout-others'));
  }

  /** Stores a new pair for the account a request was made for, even if the user switched account meanwhile. */
  private async setTokensFor(userId: string | null, t: AuthTokens) {
    if (!userId || userId === this.activeId) return this.setTokens(t);
    const acc = this.saved.find((a) => a.user.id === userId);
    if (!acc) return; // that account was removed meanwhile
    acc.tokens = t;
    await this.persist();
  }

  /** Ends a session that was created but never activated here (a sign-in the user cancelled). Best effort. */
  async revoke(refreshToken: string) {
    await this.request('POST', '/auth/logout', { refreshToken }).catch(() => {});
  }

  async logout() {
    const rt = this.tokens?.refreshToken;
    // This device shouldn't get pushes for an account that left it.
    if (this.tokens) await this.unregisterPushDevice().catch(() => {});
    if (rt) await this.request('POST', '/auth/logout', { refreshToken: rt }).catch(() => {});
    if (this.activeId) await this.removeAccount(this.activeId);
    else await this.setTokens(null);
  }

  /**
   * Permanently deletes the active account (password required for registered
   * accounts), then forgets it on this device.
   */
  async deleteMe(password?: string) {
    await this.request('DELETE', '/me', password ? { password } : {});
    if (this.activeId) await this.removeAccount(this.activeId);
    else await this.setTokens(null);
  }

  // --------------------------------------------------------------- users
  async me() {
    return (await this.request<{ user: SelfUser }>('GET', '/me')).user;
  }
  async updateProfile(input: UpdateProfileInput) {
    return (await this.request<{ user: SelfUser }>('PATCH', '/me', input)).user;
  }
  mediaUploadTicket(purpose: MediaPurpose, mime: string, size: number) {
    return this.request<UploadTicket>('POST', '/me/media-upload', { purpose, mime, size });
  }

  // ------------------------------------------------------------ stickers
  async stickers() {
    return (await this.request<{ stickers: StickerDTO[] }>('GET', '/me/stickers')).stickers;
  }
  async createSticker(uploadId: string) {
    return (await this.request<{ sticker: StickerDTO }>('POST', '/me/stickers', { uploadId })).sticker;
  }
  deleteSticker(id: string) {
    return this.request('DELETE', `/me/stickers/${id}`);
  }
  async saveSticker(attachmentId: string) {
    return (await this.request<{ sticker: StickerDTO }>('POST', '/me/stickers/from-attachment', { attachmentId })).sticker;
  }

  // ------------------------------------------------------- notifications
  async setSessionNotify(sessionId: string, input: NotifySettingsInput) {
    return (await this.request<{ notify: NotifySettings }>('PATCH', `/sessions/${sessionId}/notifications`, input)).notify;
  }
  /** null = follow the session level. */
  setChannelNotify(channelId: string, level: NotifyLevel | null) {
    return this.request('PUT', `/channels/${channelId}/notify`, { level });
  }
  muteChannel(channelId: string, mutedUntil: string | null) {
    return this.request('PUT', `/channels/${channelId}/mute`, { mutedUntil });
  }
  unmuteChannel(channelId: string) {
    return this.request('DELETE', `/channels/${channelId}/mute`);
  }
  async userByPublicId(publicId: string) {
    return (await this.request<{ user: PublicUser }>('GET', `/users/by-public-id/${encodeURIComponent(publicId)}`)).user;
  }

  // ------------------------------------------------------------ sessions
  mySessions() {
    return this.request<{ setSessions: SetSessionListItem[]; openSessions: SetSessionListItem[] }>('GET', '/me/sessions');
  }
  async createSession(name: string, isSet = false) {
    return (await this.request<{ session: SessionDTO }>('POST', '/sessions', { name, isSet })).session;
  }
  async joinSession(code: string) {
    return (await this.request<{ session: SessionDTO }>('POST', '/sessions/join', { code })).session;
  }
  // --------------------------------------------------------------- bots
  listBots() {
    return this.request<{ bots: BotDTO[] }>('GET', '/me/bots').then((r) => r.bots);
  }
  /** The token is only in this answer: show it once and let the owner copy it. */
  createBot(input: { displayName: string; description?: string; scopes: string[] }) {
    return this.request<{ bot: BotDTO; token: string }>('POST', '/me/bots', input);
  }
  updateBot(id: string, input: { displayName?: string; description?: string; scopes?: string[] }) {
    return this.request<{ bot: BotDTO }>('PATCH', `/me/bots/${id}`, input).then((r) => r.bot);
  }
  rotateBotToken(id: string) {
    return this.request<{ bot: BotDTO; token: string }>('POST', `/me/bots/${id}/token`);
  }
  deleteBot(id: string) {
    return this.request('DELETE', `/me/bots/${id}`);
  }
  sessionBots(sessionId: string) {
    return this.request<{ bots: SessionBotDTO[] }>('GET', `/sessions/${sessionId}/bots`).then((r) => r.bots);
  }
  /** Approves a waiting bot or changes what it may do (a subset of what it asked for). */
  grantSessionBot(sessionId: string, botId: string, scopes: string[]) {
    return this.request('POST', `/sessions/${sessionId}/bots/${botId}/grant`, { scopes });
  }
  removeSessionBot(sessionId: string, botId: string) {
    return this.request('DELETE', `/sessions/${sessionId}/bots/${botId}`);
  }
  /** Slash commands of the bots that work in this session. */
  sessionCommands(sessionId: string) {
    return this.request<{ commands: SessionCommandDTO[] }>('GET', `/sessions/${sessionId}/commands`).then((r) => r.commands);
  }
  createBotInvite(botId: string) {
    return this.request<{ code: string; invite: BotInviteDTO }>('POST', `/me/bots/${botId}/invites`);
  }
  listBotInvites(botId: string) {
    return this.request<{ invites: BotInviteDTO[] }>('GET', `/me/bots/${botId}/invites`).then((r) => r.invites);
  }
  revokeBotInvite(botId: string, inviteId: string) {
    return this.request('DELETE', `/me/bots/${botId}/invites/${inviteId}`);
  }
  lookupBotInvite(code: string) {
    return this.request<BotInviteInfo>('POST', '/bot-invites/lookup', { code });
  }
  installBot(sessionId: string, code: string, scopes: string[]) {
    return this.request('POST', `/sessions/${sessionId}/bots/install`, { code, scopes });
  }
  updateSessionBot(sessionId: string, botId: string, input: { nickname?: string | null; disabledCommands?: string[] }) {
    return this.request('PATCH', `/sessions/${sessionId}/bots/${botId}`, input);
  }
  listWebhooks(channelId: string) {
    return this.request<{ webhooks: WebhookDTO[] }>('GET', `/channels/${channelId}/webhooks`).then((r) => r.webhooks);
  }
  createWebhook(channelId: string, input: { name: string; signing: boolean }) {
    return this.request<WebhookSecrets>('POST', `/channels/${channelId}/webhooks`, input);
  }
  renameWebhook(id: string, name: string) {
    return this.request<{ webhook: WebhookDTO }>('PATCH', `/webhooks/${id}`, { name });
  }
  rotateWebhookUrl(id: string) {
    return this.request<WebhookSecrets>('POST', `/webhooks/${id}/url`);
  }
  setWebhookSigning(id: string, enabled: boolean) {
    return this.request<WebhookSecrets>('POST', `/webhooks/${id}/signing`, { enabled });
  }
  deleteWebhook(id: string) {
    return this.request('DELETE', `/webhooks/${id}`);
  }
  runCommand(channelId: string, input: { botId: string; name: string; options: Record<string, string | number | boolean> }) {
    return this.request<{ interactionId: string }>('POST', `/channels/${channelId}/commands`, input);
  }

  async updateSession(id: string, input: UpdateSessionInput) {
    return (await this.request<{ session: SessionDTO }>('PATCH', `/sessions/${id}`, input)).session;
  }
  async rotateCode(id: string) {
    return (await this.request<{ session: SessionDTO }>('POST', `/sessions/${id}/rotate-code`)).session;
  }
  deleteSession(id: string) {
    return this.request('DELETE', `/sessions/${id}`);
  }
  forgetSession(id: string) {
    return this.request('DELETE', `/me/sessions/${id}`);
  }
  setNickname(id: string, nickname: string | null) {
    return this.request('PATCH', `/sessions/${id}/members/me`, { nickname });
  }
  addMod(id: string, publicId: string) {
    return this.request('POST', `/sessions/${id}/mods`, { publicId });
  }
  // ---------------------------------------------------------------- roles (owner)
  async createRole(sessionId: string, input: { name: string; color?: string | null; permissions?: string[] }) {
    return this.request<{ role: RoleDTO; roles: RoleDTO[] }>('POST', `/sessions/${sessionId}/roles`, input);
  }
  async updateRole(roleId: string, input: { name?: string; color?: string | null; permissions?: string[] }) {
    return this.request<{ role: RoleDTO; roles: RoleDTO[] }>('PATCH', `/roles/${roleId}`, input);
  }
  deleteRole(roleId: string) {
    return this.request<{ roles: RoleDTO[] }>('DELETE', `/roles/${roleId}`);
  }
  /** Role ids, highest first. */
  orderRoles(sessionId: string, roleIds: string[]) {
    return this.request<{ roles: RoleDTO[] }>('PUT', `/sessions/${sessionId}/roles/order`, { roleIds });
  }
  async setMemberRoles(sessionId: string, userId: string, roleIds: string[]) {
    return (await this.request<{ member: MemberDTO }>('PUT', `/sessions/${sessionId}/members/${userId}/roles`, { roleIds })).member;
  }
  removeMod(id: string, userId: string) {
    return this.request('DELETE', `/sessions/${id}/mods/${userId}`);
  }
  transferOwnership(id: string, publicId: string) {
    return this.request('POST', `/sessions/${id}/transfer`, { publicId });
  }
  kick(id: string, userId: string) {
    return this.request('POST', `/sessions/${id}/kick/${userId}`);
  }
  async sessionBans(id: string) {
    return (await this.request<{ bans: BanDTO[] }>('GET', `/sessions/${id}/bans`)).bans;
  }
  ban(id: string, target: { userId?: string; publicId?: string }, reason?: string) {
    return this.request('POST', `/sessions/${id}/bans`, { ...target, reason });
  }
  unban(id: string, userId: string) {
    return this.request('DELETE', `/sessions/${id}/bans/${userId}`);
  }

  // ------------------------------------------------------------ channels
  async createChannel(sessionId: string, input: CreateChannelInput) {
    return (await this.request<{ channel: ChannelDTO }>('POST', `/sessions/${sessionId}/channels`, input)).channel;
  }
  async updateChannel(id: string, input: UpdateChannelInput) {
    return (await this.request<{ channel: ChannelDTO }>('PATCH', `/channels/${id}`, input)).channel;
  }
  deleteChannel(id: string) {
    return this.request('DELETE', `/channels/${id}`);
  }
  voiceToken(channelId: string) {
    return this.request<VoiceTokenResponse>('POST', `/channels/${channelId}/voice-token`);
  }
  /** Moderator timeout: `minutes` null removes it. */
  async timeoutMember(sessionId: string, userId: string, minutes: number | null) {
    return (await this.request<{ member: MemberDTO }>('POST', `/sessions/${sessionId}/members/${userId}/timeout`, { minutes })).member;
  }
  /** Session-wide moderator mute (removes the right to use a microphone). */
  serverMute(sessionId: string, userId: string, muted: boolean) {
    return this.request('POST', `/sessions/${sessionId}/server-mute/${userId}`, { muted });
  }
  channelKick(channelId: string, userId: string) {
    return this.request('POST', `/channels/${channelId}/kick/${userId}`);
  }
  async channelBans(channelId: string) {
    return (await this.request<{ bans: BanDTO[] }>('GET', `/channels/${channelId}/bans`)).bans;
  }
  channelBan(channelId: string, userId: string, reason?: string) {
    return this.request('POST', `/channels/${channelId}/bans/${userId}`, { reason });
  }
  channelUnban(channelId: string, userId: string) {
    return this.request('DELETE', `/channels/${channelId}/bans/${userId}`);
  }

  // ------------------------------------------------------------ messages
  messages(channelId: string, before?: string) {
    const q = before ? `?before=${before}` : '';
    return this.request<{ messages: MessageDTO[]; hasMore: boolean }>('GET', `/channels/${channelId}/messages${q}`);
  }
  async sendMessage(channelId: string, input: SendMessageInput) {
    return (await this.request<{ message: MessageDTO }>('POST', `/channels/${channelId}/messages`, input)).message;
  }
  editMessage(id: string, content: string) {
    return this.request('PATCH', `/messages/${id}`, { content });
  }
  deleteMessage(id: string) {
    return this.request('DELETE', `/messages/${id}`);
  }
  trendingGifs(sessionId: string, offset = 0) {
    return this.request<GifPage>('GET', `/sessions/${sessionId}/gifs/trending?offset=${offset}`);
  }
  searchGifs(sessionId: string, q: string, offset = 0) {
    return this.request<GifPage>('GET', `/sessions/${sessionId}/gifs/search?q=${encodeURIComponent(q)}&offset=${offset}`);
  }
  async react(messageId: string, emoji: string) {
    return (await this.request<{ reactions: ReactionDTO[] }>('PUT', `/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`)).reactions;
  }
  async unreact(messageId: string, emoji: string) {
    return (await this.request<{ reactions: ReactionDTO[] }>('DELETE', `/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`)).reactions;
  }
  uploadTicket(sessionId: string, input: CreateUploadInput) {
    return this.request<UploadTicket>('POST', `/sessions/${sessionId}/uploads`, input);
  }
}

/** PUTs bytes to a presigned URL with progress (XHR works on web, Electron and React Native). */
export function putWithProgress(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, 'upload_failed', 'Upload failed')));
    xhr.onerror = () => reject(new ApiError(0, 'network', 'Upload failed (network)'));
    xhr.send(body);
  });
}

function summarize(u: AccountSummary): AccountSummary {
  return {
    id: u.id,
    displayName: u.displayName,
    publicId: u.publicId,
    avatarUrl: u.avatarUrl,
    avatarStaticUrl: u.avatarStaticUrl ?? u.avatarUrl,
    isGuest: u.isGuest,
  };
}
