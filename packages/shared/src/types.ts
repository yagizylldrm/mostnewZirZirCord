import type { SessionAction } from './permissions';
import type { AttachmentKind, AudioPreset, ChannelType, GifRating, NotifyLevel, Role, SessionState, UserStatus } from './constants';

/** What everyone else can see about a user. Never contains email or IP. */
export interface PublicUser {
  id: string;
  publicId: string;
  displayName: string;
  /** Animated (if the avatar is a GIF) — show only on hover / while speaking / in profile cards. */
  avatarUrl: string | null;
  /** First frame of the avatar (same as avatarUrl for still images). */
  avatarStaticUrl: string | null;
  bannerUrl: string | null;
  bannerStaticUrl: string | null;
  bio: string;
  bannerColor: string;
  status: UserStatus;
  isGuest: boolean;
  /** A closed guest account: kept only so its old messages still show a name. Hide it from member lists. */
  isDeleted: boolean;
  /** A bot account (shown with a BOT badge). Missing on servers before bots. */
  isBot?: boolean;
  /** A channel webhook's account (also isBot): posts come from an outside service. */
  isWebhook?: boolean;
}

/** The signed-in user's own profile (includes private fields). */
export interface SelfUser extends PublicUser {
  email: string | null;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResponse extends AuthTokens {
  user: SelfUser;
}

export interface SessionSettings {
  membersCanCreateText: boolean;
  membersCanCreateVoice: boolean;
  accountsOnly: boolean;
  membersCanMentionEveryone: boolean;
  /** Bots may ask to join with the session code (off by default). */
  allowBots?: boolean;
  /** A bot that asks to join waits for a session manager's approval (on by default). */
  requireBotApproval?: boolean;
}

export interface SessionDTO extends SessionSettings {
  id: string;
  name: string;
  /** Raw 8-char code; display with formatSessionCode(). */
  code: string;
  ownerId: string;
  isSet: boolean;
  state: SessionState;
  createdAt: string;
  /** Set sessions only. Null = show initials. */
  iconUrl: string | null;
  iconStaticUrl: string | null;
  /** Set when a set session went to sleep after SLEEP.afterDays without activity (ISO). */
  sleepingSince: string | null;
  /** Highest GIPHY rating allowed in this session (owner's choice). */
  gifRating: GifRating;
}

export interface MemberDTO {
  user: PublicUser;
  role: Role;
  nickname: string | null;
  firstVisitedAt: string;
  /** Muted by a moderator: cannot publish a microphone anywhere in the session. */
  serverMuted: boolean;
  /** Timed out (spam or by a moderator) until this ISO date: can read, can't send or react. */
  timeoutUntil: string | null;
  /** Custom roles this member holds (see SessionSnapshot.roles). */
  roleIds: string[];
}

/** A custom role made by the session owner. Higher `position` = higher in the list (outranks lower ones). */
export interface RoleDTO {
  id: string;
  name: string;
  /** #rrggbb, or null for no colour. */
  color: string | null;
  permissions: SessionAction[];
  position: number;
}

export interface PresenceEntry {
  userId: string;
  /** ms epoch when this stint of presence started — used for host order. */
  since: number;
}

export interface PresenceState {
  sessionId: string;
  present: PresenceEntry[];
  hostId: string | null;
}

export interface ChannelDTO {
  id: string;
  sessionId: string;
  type: ChannelType;
  name: string;
  position: number;
  createdById: string | null;
  audioPreset: AudioPreset;
  userLimit: number;
}

export interface AttachmentDTO {
  id: string;
  kind: AttachmentKind;
  filename: string;
  mime: string;
  size: number;
  url: string;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  waveform: number[] | null;
}

export interface MessageDTO {
  id: string;
  channelId: string;
  /** Null when the author deleted their account ("Deleted user"). */
  authorId: string | null;
  content: string;
  replyToId: string | null;
  /** User ids mentioned with <@id> tokens. */
  mentions: string[];
  mentionsEveryone: boolean;
  /** Echo of the sender's client nonce (only on the realtime/POST response of a new message). */
  nonce?: string;
  attachments: AttachmentDTO[];
  /** In order of first use. A null user id = a reaction from a deleted account (never stored that way; kept for type safety). */
  reactions: ReactionDTO[];
  /** A GIPHY GIF (hotlinked from GIPHY's servers). */
  gif: GifDTO | null;
  createdAt: string;
  editedAt: string | null;
}

export interface GifDTO {
  id: string;
  title: string;
  /** Animated GIF (plays everywhere). */
  url: string;
  /** Same GIF as a much smaller MP4 (web plays it as a muted loop). */
  mp4Url: string | null;
  /** Small animated preview for pickers. */
  previewUrl: string;
  width: number;
  height: number;
}

export interface GifPage {
  gifs: GifDTO[];
  /** Pass as `offset` to load more; null at the end. */
  nextOffset: number | null;
}

export interface ReactionDTO {
  emoji: string;
  userIds: string[];
}

export interface BanDTO {
  user: PublicUser;
  reason: string | null;
  bannedById: string;
  createdAt: string;
}

/** Full snapshot sent when a user enters a session. */
export interface SessionSnapshot {
  session: SessionDTO;
  myRole: Role;
  members: MemberDTO[];
  /** Custom roles, highest first. */
  roles: RoleDTO[];
  channels: ChannelDTO[];
  presence: PresenceState;
  voice: Record<string, string[]>;
  /** channelId -> user ids sharing their screen there */
  screens: Record<string, string[]>;
  /** channelId -> userId -> whether they muted / deafened themselves there */
  voiceFlags: Record<string, Record<string, VoiceFlags>>;
  notify: NotifySettings;
  /** channelId -> muted until (ISO, null = indefinitely) */
  channelMutes: Record<string, string | null>;
  /** channelId -> my notification level for that channel (missing = use the session level) */
  channelNotify: Record<string, NotifyLevel>;
}

/** A notification the server decided I should get (sent to my sockets, or as a push). */
export interface NotificationDTO {
  sessionId: string;
  channelId: string;
  messageId: string;
  sessionName: string;
  channelName: string;
  authorName: string;
  authorAvatarUrl: string | null;
  text: string;
  isMention: boolean;
}

export interface NotifySettings {
  level: NotifyLevel;
  /** ISO date; null = not muted. */
  mutedUntil: string | null;
}

export interface StickerDTO {
  id: string;
  url: string;
  staticUrl: string | null;
  width: number;
  height: number;
  animated: boolean;
}

export interface SetSessionListItem {
  session: SessionDTO;
  live: boolean;
  presentCount: number;
  lastVisitedAt: string;
}

export interface UploadTicket {
  attachmentId: string;
  uploadUrl: string;
  headers: Record<string, string>;
}

export interface VoiceTokenResponse {
  url: string;
  token: string;
  room: string;
  audioPreset: AudioPreset;
}

export interface ApiErrorBody {
  error: string;
  message: string;
}

/** Someone's own mute / deafen in a voice channel (shown next to their name). A moderator's mute is MemberDTO.serverMuted. */
export interface VoiceFlags {
  muted: boolean;
  deafened: boolean;
}

/** One of my bots (owner's view). The token itself is only ever shown once, when made. */
export interface BotDTO {
  user: PublicUser;
  ownerId: string;
  description: string;
  /** Scopes the owner asks for. Sessions grant a subset. */
  scopes: string[];
  /** Last 4 characters of the current token, to tell tokens apart. */
  tokenLast4: string | null;
  createdAt: string;
}

/** A bot in a session (managers' view). */
export interface BotCommandOptionDTO {
  name: string;
  description: string;
  type: 'string' | 'integer' | 'boolean' | 'user';
  required: boolean;
}

export interface BotCommandDTO {
  name: string;
  description: string;
  options: BotCommandOptionDTO[];
}

/** A command people can run in a session: which bot it belongs to. */
export interface SessionCommandDTO extends BotCommandDTO {
  bot: PublicUser;
}

/** Sent to a bot when someone runs one of its commands. */
export interface CommandInvocation {
  interactionId: string;
  sessionId: string;
  channelId: string;
  /** Who ran it. */
  user: PublicUser;
  name: string;
  options: Record<string, string | number | boolean>;
  /** Respond within this time (ISO). */
  expiresAt: string;
}

/** An ephemeral answer, shown only to the person who ran the command. */
export interface CommandResponse {
  interactionId: string;
  channelId: string;
  bot: PublicUser;
  content: string;
}

/** A channel webhook (its secrets are only ever shown once, when created or rotated). */
export interface WebhookDTO {
  id: string;
  channelId: string;
  user: PublicUser;
  /** Last 4 characters of the URL secret. */
  urlLast4: string;
  /** GitHub-style HMAC signing secret configured (checked on the /github URL). */
  signing: boolean;
  signingLast4: string | null;
  createdById: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Answer to create/rotate: the secret parts, shown this once. */
export interface WebhookSecrets {
  webhook: WebhookDTO;
  url?: string;
  signingSecret?: string;
}

/** A bot invite as its owner sees it (the code itself is shown once). */
export interface BotInviteDTO {
  id: string;
  codeLast4: string;
  expiresAt: string;
  createdAt: string;
}

/** What a session manager sees before installing a bot with an invite code. */
export interface BotInviteInfo {
  bot: PublicUser;
  description: string;
  /** What the bot asks for; the manager grants a subset. */
  scopes: string[];
  expiresAt: string;
}

/** What a bot can see in one session (sent on connect and whenever it changes). */
export interface BotSessionAccess {
  sessionId: string;
  name: string;
  /** Effective scopes: requested by the owner ∩ granted by the session. */
  scopes: string[];
  /** Channels the bot can see (not banned from). */
  channels: ChannelDTO[];
}

/** First event on a bot connection. */
export interface BotReady {
  user: PublicUser;
  sessions: BotSessionAccess[];
}

export interface SessionBotDTO {
  bot: PublicUser;
  ownerId: string;
  status: 'PENDING' | 'APPROVED';
  requestedScopes: string[];
  grantedScopes: string[];
  createdAt: string;
  /** Installed by a session manager with an invite (its owner needn't be a member). */
  installed: boolean;
  /** Commands turned off in this session. */
  disabledCommands: string[];
  /** The bot's commands (for the toggles). */
  commands: BotCommandDTO[];
  /** Its nickname in this session. */
  nickname: string | null;
}
