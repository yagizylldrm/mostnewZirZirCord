export const APP_NAME = 'ZirZirCord';

/** Join codes: 8 chars of Crockford base32 (no I, L, O, U) shown as XXXX-XXXX. */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 8;

/** Public user ids look like ZZ-7F3K9Q. */
export const PUBLIC_ID_PREFIX = 'ZZ-';
export const PUBLIC_ID_LENGTH = 6;

export const LIMITS = {
  displayName: 32,
  sessionName: 48,
  channelName: 32,
  message: 4000,
  bio: 300,
  nickname: 32,
  attachmentsPerMessage: 10,
  voiceMessageMaxSeconds: 300,
  messagePageSize: 50,
} as const;

/** Set sessions with no activity go to sleep, then get deleted (days). */
export const SLEEP = { afterDays: 5, deleteAfterDays: 30, warnDays: 7 } as const;
/** Shown wherever set sessions are described: they are kept, but not forever when unused. */
export const SET_SESSION_EXPIRY_NOTE = `If nobody opens it for ${SLEEP.afterDays + SLEEP.deleteAfterDays} days, it is deleted with all its messages and files. This can't be undone.`;

/** Spam protection: messages allowed per window, and the escalating automatic timeouts. */
export const SPAM = {
  sessionMax: 5,
  sessionWindowMs: 5_000,
  globalMax: 15,
  globalWindowMs: 10_000,
  /** Timeout for the 1st, 2nd, 3rd+ strike within an hour (ms). */
  timeoutsMs: [60_000, 5 * 60_000, 15 * 60_000],
  reactionMax: 10,
  reactionWindowMs: 5_000,
} as const;

/** Manual timeout lengths a moderator can pick (minutes). */
export const TIMEOUT_MINUTES = [1, 5, 10, 60, 1440, 10080] as const;

export const MAX_REACTIONS_PER_MESSAGE = 20;

/** GIFs (GIPHY). The session owner picks the highest rating allowed in their session. */
export const GIF_PAGE_SIZE = 24;
export const GIF_RATINGS = ['G', 'PG', 'PG13', 'R'] as const;
export type GifRating = (typeof GIF_RATINGS)[number];
export const GIF_RATING_INFO: Record<GifRating, { label: string; giphy: 'g' | 'pg' | 'pg-13' | 'r'; desc: string }> = {
  G: { label: 'G', giphy: 'g', desc: 'Safe for everyone.' },
  PG: { label: 'PG', giphy: 'pg', desc: 'Mild content, like a family film.' },
  PG13: { label: 'PG-13', giphy: 'pg-13', desc: 'Mild language and innuendo, no nudity.' },
  R: { label: 'R', giphy: 'r', desc: 'Strong language and adult themes. No nudity (GIPHY never allows it).' },
};
/** Quick picks shown next to the full emoji picker. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀'] as const;

/** Header every official client sends (`<platform>/<version>`). */
export const CLIENT_HEADER = 'x-zz-client';

/** The one production API. Release builds of every client fall back to it; dev builds use localhost. */
export const PRODUCTION_API_URL = 'https://api.yagizylldrm.dev';
/** Local API for development builds only (never a fallback in a release build). */
export const DEV_API_URL = 'http://localhost:4000';
export const CLIENT_PLATFORMS = ['web', 'desktop', 'tauri', 'mobile'] as const;
export type ClientPlatform = (typeof CLIENT_PLATFORMS)[number];

export const STATUSES = ['ONLINE', 'IDLE', 'DND', 'INVISIBLE'] as const;
export type UserStatus = (typeof STATUSES)[number];

export const ROLES = ['OWNER', 'MOD', 'MEMBER'] as const;
export type Role = (typeof ROLES)[number];

export const CHANNEL_TYPES = ['TEXT', 'VOICE'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const SESSION_STATES = ['ACTIVE', 'DORMANT'] as const;
export type SessionState = (typeof SESSION_STATES)[number];

export const ATTACHMENT_KINDS = ['IMAGE', 'VIDEO', 'AUDIO', 'FILE', 'VOICE_MESSAGE', 'STICKER'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/**
 * ALL: every message · MENTIONS: @me or @everyone · USER_MENTIONS: only @me (ignores @everyone) · NONE: nothing.
 */
export const NOTIFY_LEVELS = ['ALL', 'MENTIONS', 'USER_MENTIONS', 'NONE'] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];

/** Images accepted for avatars, banners and stickers. */
export const PROFILE_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const PROFILE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_STICKERS_PER_USER = 200;

/** Audio quality presets for voice channels (Opus bitrates, bits/s). */
export const AUDIO_PRESETS = {
  VOICE: { label: 'Voice (64 kbps)', maxBitrate: 64_000, stereo: false, music: false },
  HIGH: { label: 'High (96 kbps)', maxBitrate: 96_000, stereo: false, music: false },
  MUSIC: { label: 'Music (128 kbps stereo)', maxBitrate: 128_000, stereo: true, music: true },
} as const;
export type AudioPreset = keyof typeof AUDIO_PRESETS;

/** Screen-share presets. */
export const SCREEN_PRESETS = {
  P720_30: { label: '720p 30fps', width: 1280, height: 720, fps: 30, maxBitrate: 2_000_000 },
  P1080_30: { label: '1080p 30fps', width: 1920, height: 1080, fps: 30, maxBitrate: 4_000_000 },
  P1080_60: { label: '1080p 60fps', width: 1920, height: 1080, fps: 60, maxBitrate: 6_000_000 },
  P1440_60: { label: '1440p 60fps', width: 2560, height: 1440, fps: 60, maxBitrate: 9_000_000 },
  P2160_30: { label: '4K 30fps', width: 3840, height: 2160, fps: 30, maxBitrate: 12_000_000 },
} as const;
export type ScreenPreset = keyof typeof SCREEN_PRESETS;

export const NOTIFY_LEVEL_INFO: Record<NotifyLevel, { title: string; desc: string }> = {
  ALL: { title: 'All messages', desc: 'Every new message.' },
  MENTIONS: { title: 'Only @mentions', desc: 'When someone @mentions me or uses @everyone.' },
  USER_MENTIONS: { title: 'Only my @mentions', desc: 'Only when someone @mentions me by name. @everyone is ignored.' },
  NONE: { title: 'Nothing', desc: 'Never notify me. Unread badges still show.' },
};

/** Whether a message should notify, given the effective level (channel setting, else session setting). */
export function shouldNotify(level: NotifyLevel, m: { mentionsMe: boolean; mentionsEveryone: boolean }): boolean {
  switch (level) {
    case 'ALL':
      return true;
    case 'MENTIONS':
      return m.mentionsMe || m.mentionsEveryone;
    case 'USER_MENTIONS':
      return m.mentionsMe;
    default:
      return false;
  }
}

/**
 * What a bot may do. A bot's effective rights in a session are the scopes its owner requested,
 * intersected with the scopes a session manager granted, intersected with the session's normal
 * role permissions. Default deny: no scope, no access.
 */
export const BOT_SCOPES = ['messages.read', 'messages.write', 'members.read', 'voice.connect', 'voice.listen', 'voice.speak', 'moderation'] as const;
export type BotScope = (typeof BOT_SCOPES)[number];
export const BOT_SCOPE_INFO: Record<BotScope, string> = {
  'messages.read': 'Read messages in the channels it can see',
  'messages.write': 'Send messages',
  'members.read': 'See the member list and who is online',
  'voice.connect': 'Join voice channels',
  'voice.listen': 'Receive what is shared in voice: audio, and cameras or screens if on (it could record them)',
  'voice.speak': 'Talk or play audio in voice',
  moderation: 'Use the moderation permissions its role has',
};
/** How many bots one account can own. */
export const MAX_BOTS_PER_USER = 5;
