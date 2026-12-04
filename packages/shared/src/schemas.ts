import { z } from 'zod';
import { ROLE_PERMISSION_ACTIONS } from './permissions';
import { nameProblem } from './names';
import { BOT_SCOPES, ATTACHMENT_KINDS, AUDIO_PRESETS, LIMITS, NOTIFY_LEVELS, PROFILE_IMAGE_MAX_BYTES, PROFILE_IMAGE_MIMES, GIF_RATINGS, STATUSES, TIMEOUT_MINUTES } from './constants';

const name = (max: number) => z.string().trim().min(1).max(max);
/** A name people call themselves: at least 6 characters, no spaces or invisible characters. */
const personName = (max: number) => z.string().trim().max(max).superRefine((v, ctx) => {
  const problem = nameProblem(v);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

export const deviceIdSchema = z.string().min(8).max(128);

export const guestAuthSchema = z.object({
  displayName: personName(LIMITS.displayName),
  deviceId: deviceIdSchema,
});

export const registerSchema = z.object({
  displayName: personName(LIMITS.displayName),
  email: z.email().max(254),
  password: z.string().min(8).max(200),
  deviceId: deviceIdSchema,
});

export const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
  deviceId: deviceIdSchema,
});

export const upgradeSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(8).max(200),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(8).max(200),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(10),
  deviceId: deviceIdSchema,
});

export const updateProfileSchema = z.object({
  displayName: name(LIMITS.displayName).optional(),
  bio: z.string().max(LIMITS.bio).optional(),
  bannerColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  status: z.enum(STATUSES).optional(),
  avatarUploadId: z.string().uuid().nullable().optional(),
  bannerUploadId: z.string().uuid().nullable().optional(),
});

/** Registered accounts confirm with their password; guests send nothing. */
export const deleteAccountSchema = z.object({
  password: z.string().min(1).max(200).optional(),
});

export const mediaUploadSchema = z.object({
  purpose: z.enum(['avatar', 'banner', 'sticker', 'sessionIcon']),
  mime: z.enum(PROFILE_IMAGE_MIMES),
  size: z.number().int().positive().max(PROFILE_IMAGE_MAX_BYTES),
});

export const createStickerSchema = z.object({ uploadId: z.string().uuid() });
export const stickerFromAttachmentSchema = z.object({ attachmentId: z.string().uuid() });

export const notifySettingsSchema = z.object({
  level: z.enum(NOTIFY_LEVELS).optional(),
  mutedUntil: z.iso.datetime().nullable().optional(),
});

export const channelMuteSchema = z.object({
  mutedUntil: z.iso.datetime().nullable(),
});

/** Per-channel notification level; null = follow the session setting. */
export const channelNotifySchema = z.object({ level: z.enum(NOTIFY_LEVELS).nullable() });

export const serverMuteSchema = z.object({ muted: z.boolean() });

export const createSessionSchema = z.object({
  name: name(LIMITS.sessionName),
  isSet: z.boolean().optional(),
});

export const joinSessionSchema = z.object({
  code: z.string().min(4).max(20),
});

export const updateSessionSchema = z.object({
  name: name(LIMITS.sessionName).optional(),
  isSet: z.boolean().optional(),
  membersCanCreateText: z.boolean().optional(),
  membersCanCreateVoice: z.boolean().optional(),
  accountsOnly: z.boolean().optional(),
  membersCanMentionEveryone: z.boolean().optional(),
  /** Finished `/me/media-upload` (purpose sessionIcon); null removes the picture. Set sessions only. */
  iconUploadId: z.string().uuid().nullable().optional(),
  /** Highest GIF rating allowed (owner only). */
  gifRating: z.enum(GIF_RATINGS).optional(),
  allowBots: z.boolean().optional(),
  requireBotApproval: z.boolean().optional(),
});

export const timeoutSchema = z.object({
  /** null removes the timeout. */
  minutes: z
    .number()
    .int()
    .refine((m) => (TIMEOUT_MINUTES as readonly number[]).includes(m), 'Unsupported timeout length')
    .nullable(),
});

/** One emoji (with skin tones / ZWJ sequences / flags), never plain text. */
export const reactionEmojiSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Component}|\p{Emoji_Modifier}|\u200d|\ufe0f|\u20e3)+$/u, 'Not an emoji')
  .refine((e) => /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|\u20e3/u.test(e), 'Not an emoji');

export const updateMemberSchema = z.object({
  nickname: z.string().trim().max(LIMITS.nickname).nullable().optional(),
});

export const byPublicIdSchema = z.object({
  publicId: z.string().trim().min(3).max(16),
});

export const banSchema = z.object({
  reason: z.string().max(200).optional(),
});

export const createChannelSchema = z.object({
  name: name(LIMITS.channelName),
  type: z.enum(['TEXT', 'VOICE']),
  audioPreset: z.enum(Object.keys(AUDIO_PRESETS) as [keyof typeof AUDIO_PRESETS]).optional(),
  userLimit: z.number().int().min(0).max(500).optional(),
});

export const updateChannelSchema = createChannelSchema.omit({ type: true }).partial();

export const sendMessageSchema = z
  .object({
    content: z.string().max(LIMITS.message).default(''),
    replyToId: z.string().uuid().optional(),
    attachmentIds: z.array(z.string().uuid()).max(LIMITS.attachmentsPerMessage).default([]),
    stickerId: z.string().uuid().optional(),
    /** A GIPHY GIF id; the server looks the GIF up itself. */
    gifId: z.string().regex(/^[A-Za-z0-9]{1,64}$/).optional(),
    /** Client-generated id echoed back so the sender can match its optimistic message. */
    nonce: z.string().max(64).optional(),
  })
  .refine((m) => m.content.trim().length > 0 || m.attachmentIds.length > 0 || !!m.stickerId || !!m.gifId, {
    message: 'Message must have text, attachments, a sticker or a GIF',
  });

export const gifSearchSchema = z.object({
  q: z.string().trim().max(100).optional(),
  offset: z.coerce.number().int().min(0).max(4999).default(0),
});

export const editMessageSchema = z.object({
  content: z.string().trim().min(1).max(LIMITS.message),
});

export const createUploadSchema = z.object({
  filename: z.string().min(1).max(200),
  mime: z
    .string()
    .max(120)
    .regex(/^[\w.+-]+\/[\w.+-]+(\s*;\s*[\w.+-]+=[\w.+"-]+)*$/, 'Invalid file type'),
  size: z.number().int().positive(),
  kind: z.enum(ATTACHMENT_KINDS),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  waveform: z.array(z.number().int().min(0).max(255)).max(256).optional(),
});

export type GuestAuthInput = z.infer<typeof guestAuthSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UpgradeInput = z.infer<typeof upgradeSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type CreateSessionInput = z.infer<typeof createSessionSchema>;
export type UpdateSessionInput = z.infer<typeof updateSessionSchema>;
export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;
export type SendMessageInput = z.input<typeof sendMessageSchema>;
export type CreateUploadInput = z.infer<typeof createUploadSchema>;
export type MediaUploadInput = z.infer<typeof mediaUploadSchema>;
export type TimeoutInput = z.infer<typeof timeoutSchema>;
export type NotifySettingsInput = z.infer<typeof notifySettingsSchema>;

const roleColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .nullable();
const rolePermissions = z.array(z.enum(ROLE_PERMISSION_ACTIONS as [string, ...string[]])).max(ROLE_PERMISSION_ACTIONS.length);

export const createRoleSchema = z.object({
  name: z.string().trim().min(1).max(32),
  color: roleColor.default(null),
  permissions: rolePermissions.default([]),
});
export const updateRoleSchema = createRoleSchema.partial();
/** Role ids, highest first. */
export const roleOrderSchema = z.object({ roleIds: z.array(z.string().uuid()).max(100) });
export const memberRolesSchema = z.object({ roleIds: z.array(z.string().uuid()).max(100) });

const botScopes = z.array(z.enum(BOT_SCOPES)).max(BOT_SCOPES.length).transform((a) => [...new Set(a)]);

export const createBotSchema = z.object({
  displayName: personName(LIMITS.displayName),
  description: z.string().trim().max(200).default(''),
  scopes: botScopes,
});

export const updateBotSchema = z.object({
  displayName: personName(LIMITS.displayName).optional(),
  description: z.string().trim().max(200).optional(),
  scopes: botScopes.optional(),
});

/** Granting scopes to a bot in a session (a subset of what it requested). */
export const grantBotSchema = z.object({ scopes: botScopes });

// ------------------------------------------------------------------ bot slash commands

export const BOT_COMMAND_OPTION_TYPES = ['string', 'integer', 'boolean', 'user'] as const;
export const MAX_BOT_COMMANDS = 25;
export const MAX_COMMAND_OPTIONS = 10;
const commandName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, 'Lowercase letters, digits, - and _ (max 32)');

export const botCommandOptionSchema = z.object({
  name: commandName,
  description: z.string().trim().min(1).max(100),
  type: z.enum(BOT_COMMAND_OPTION_TYPES),
  required: z.boolean().default(false),
});

export const botCommandSchema = z
  .object({
    name: commandName,
    description: z.string().trim().min(1).max(100),
    options: z.array(botCommandOptionSchema).max(MAX_COMMAND_OPTIONS).default([]),
  })
  .refine((c) => new Set(c.options.map((o) => o.name)).size === c.options.length, { message: 'Option names must be unique' })
  .refine((c) => c.options.every((o, i) => o.required || c.options.slice(i + 1).every((p) => !p.required)), { message: 'Required options come first' });

/** A bot replaces its whole command list at once. */
export const setBotCommandsSchema = z
  .object({ commands: z.array(botCommandSchema).max(MAX_BOT_COMMANDS) })
  .refine((b) => new Set(b.commands.map((c) => c.name)).size === b.commands.length, { message: 'Command names must be unique' });

/** A person running a bot's command in a text channel. Values are checked against the command. */
export const invokeCommandSchema = z.object({
  botId: z.string().uuid(),
  name: commandName,
  options: z.record(z.string(), z.union([z.string().max(1000), z.number(), z.boolean()])).default({}),
});

/** A bot answering an invocation: a message in the channel, or (ephemeral) only to the person who ran it. */
export const interactionRespondSchema = z.object({
  content: z.string().trim().min(1).max(LIMITS.message),
  ephemeral: z.boolean().default(false),
});

// ------------------------------------------------------------------ channel webhooks

export const MAX_WEBHOOKS_PER_CHANNEL = 10;
export const createWebhookSchema = z.object({
  name: personName(LIMITS.displayName),
  /** Also create a signing secret for GitHub-style signed deliveries. */
  signing: z.boolean().default(false),
});
export const updateWebhookSchema = z.object({ name: personName(LIMITS.displayName) });
export const webhookSigningSchema = z.object({ enabled: z.boolean() });
/** What an outside service posts to a webhook URL. */
export const executeWebhookSchema = z.object({ content: z.string().trim().min(1).max(LIMITS.message) });

// ------------------------------------------------------------------ bot invites and session admin

export const BOT_INVITE_DAYS = 7;
export const MAX_BOT_INVITES = 10;
export const BOT_INVITE_RE = /^zzi_[A-Za-z0-9_-]{32}$/;
/** A session manager installs a bot with its owner's invite, granting a subset of its scopes. */
export const installBotSchema = z.object({ code: z.string().trim().regex(BOT_INVITE_RE, 'Not a bot invite code'), scopes: botScopes });
/** Session managers: the bot's nickname here, and which of its commands are off. */
export const sessionBotSettingsSchema = z.object({
  nickname: z.string().trim().max(LIMITS.nickname).nullable().optional(),
  disabledCommands: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)).max(25).optional(),
});
