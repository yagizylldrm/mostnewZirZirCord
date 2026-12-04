import type { Attachment, Channel, Message, Reaction, Session, SessionMember, SessionRole, Sticker, User } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { AttachmentDTO, ChannelDTO, GifDTO, MemberDTO, RoleDTO, SessionAction, MessageDTO, PublicUser, ReactionDTO, SelfUser, SessionDTO, StickerDTO } from '@zirzircord/shared';
import { env } from '../env';
import { presignGet } from './storage';

/** Stable redirect URL for stored media; `v` changes whenever the file does (cache busting). */
function mediaUrl(userId: string, kind: 'avatar' | 'banner', key: string | null, still = false): string | null {
  return keyedUrl(`users/${userId}/${kind}`, key, still);
}

function keyedUrl(path: string, key: string | null, still = false): string | null {
  if (!key) return null;
  const v = createHash('sha1').update(key).digest('hex').slice(0, 10);
  return `${env.PUBLIC_API_URL}/${path}?v=${v}${still ? '&static=1' : ''}`;
}

export function avatarUrl(user: Pick<User, 'id' | 'avatarKey'>): string | null {
  return mediaUrl(user.id, 'avatar', user.avatarKey);
}

/** Strictly whitelisted: never leaks email, password hash, etc. */
export function toPublicUser(u: User): PublicUser {
  return {
    id: u.id,
    publicId: u.publicId,
    displayName: u.displayName,
    avatarUrl: avatarUrl(u),
    avatarStaticUrl: u.avatarStaticKey ? mediaUrl(u.id, 'avatar', u.avatarStaticKey, true) : avatarUrl(u),
    bannerUrl: mediaUrl(u.id, 'banner', u.bannerKey),
    bannerStaticUrl: u.bannerStaticKey ? mediaUrl(u.id, 'banner', u.bannerStaticKey, true) : mediaUrl(u.id, 'banner', u.bannerKey),
    bio: u.bio,
    bannerColor: u.bannerColor,
    status: u.status,
    isGuest: u.isGuest,
    isDeleted: u.deletedAt !== null,
    isBot: u.isBot,
    ...(u.isWebhook ? { isWebhook: true } : {}),
  };
}

export function toSelfUser(u: User): SelfUser {
  return { ...toPublicUser(u), email: u.email };
}

export function toSessionDTO(s: Session): SessionDTO {
  return {
    id: s.id,
    name: s.name,
    code: s.code,
    ownerId: s.ownerId,
    isSet: s.isSet,
    state: s.state,
    membersCanCreateText: s.membersCanCreateText,
    membersCanCreateVoice: s.membersCanCreateVoice,
    accountsOnly: s.accountsOnly,
    membersCanMentionEveryone: s.membersCanMentionEveryone,
    allowBots: s.allowBots,
    requireBotApproval: s.requireBotApproval,
    createdAt: s.createdAt.toISOString(),
    iconUrl: keyedUrl(`sessions/${s.id}/icon`, s.iconKey),
    iconStaticUrl: keyedUrl(`sessions/${s.id}/icon`, s.iconStaticKey ?? s.iconKey, !!s.iconStaticKey),
    sleepingSince: s.sleepingSince?.toISOString() ?? null,
    gifRating: s.gifRating,
  };
}

/** Include for member queries that end up in toMemberDTO (keeps roleIds in every member:upsert). */
export const memberInclude = { user: true, memberRoles: { select: { roleId: true } } } as const;

export function toRoleDTO(r: SessionRole): RoleDTO {
  return { id: r.id, name: r.name, color: r.color, permissions: r.permissions as SessionAction[], position: r.position };
}

export function toMemberDTO(m: SessionMember & { user: User; memberRoles?: { roleId: string }[] }): MemberDTO {
  return {
    user: toPublicUser(m.user),
    role: m.role,
    nickname: m.nickname,
    firstVisitedAt: m.firstVisitedAt.toISOString(),
    serverMuted: m.serverMuted,
    timeoutUntil: m.timeoutUntil && m.timeoutUntil.getTime() > Date.now() ? m.timeoutUntil.toISOString() : null,
    roleIds: m.memberRoles?.map((r) => r.roleId) ?? [],
  };
}

export function toChannelDTO(c: Channel): ChannelDTO {
  return {
    id: c.id,
    sessionId: c.sessionId,
    type: c.type,
    name: c.name,
    position: c.position,
    createdById: c.createdById,
    audioPreset: c.audioPreset,
    userLimit: c.userLimit,
  };
}

export async function toAttachmentDTO(a: Attachment): Promise<AttachmentDTO> {
  return {
    id: a.id,
    kind: a.kind,
    filename: a.filename,
    mime: a.mime,
    size: a.size,
    url: await presignGet(a.storageKey, { filename: a.filename, mime: a.mime }),
    thumbnailUrl: a.thumbnailKey ? await presignGet(a.thumbnailKey) : null,
    width: a.width,
    height: a.height,
    durationMs: a.durationMs,
    waveform: a.waveform.length ? a.waveform : null,
  };
}

/** Groups reaction rows by emoji, in order of first use. */
export function toReactionDTOs(rows: Reaction[]): ReactionDTO[] {
  const out = new Map<string, ReactionDTO>();
  for (const r of [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const entry = out.get(r.emoji) ?? { emoji: r.emoji, userIds: [] };
    entry.userIds.push(r.userId);
    out.set(r.emoji, entry);
  }
  return [...out.values()];
}

export async function toMessageDTO(m: Message & { attachments: Attachment[]; reactions?: Reaction[] }): Promise<MessageDTO> {
  return {
    id: m.id,
    channelId: m.channelId,
    authorId: m.authorId,
    content: m.content,
    replyToId: m.replyToId,
    mentions: m.mentions,
    mentionsEveryone: m.mentionsEveryone,
    attachments: await Promise.all(
      [...m.attachments].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(toAttachmentDTO),
    ),
    reactions: toReactionDTOs(m.reactions ?? []),
    gif: (m.gif as GifDTO | null) ?? null,
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
  };
}

export async function toStickerDTO(st: Sticker): Promise<StickerDTO> {
  return {
    id: st.id,
    url: await presignGet(st.storageKey),
    staticUrl: st.animated ? await presignGet(`${st.storageKey}.still.webp`) : null,
    width: st.width,
    height: st.height,
    animated: st.animated,
  };
}
