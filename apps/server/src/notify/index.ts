import type { Channel, Session } from '@prisma/client';
import { formatPlainText, shouldNotify, splitMentions, type MessageDTO, type NotificationDTO, type NotifyLevel } from '@zirzircord/shared';
import { prisma } from '../lib/db';
import { avatarUrl } from '../lib/serializers';
import type { IO } from '../sessions/hub';
import { rooms } from '../sessions/hub';
import { fcmEnabled, pool, pushToDevices, webPushEnabled } from './push';

export interface Recipient {
  userId: string;
  notification: NotificationDTO;
}

/** What a message without text says in a notification. */
function mediaText(m: MessageDTO) {
  if (m.gif) return 'sent a GIF';
  const kind = m.attachments[0]?.kind;
  if (kind === 'STICKER') return 'sent a sticker';
  if (kind === 'VOICE_MESSAGE') return '🎙️ Voice message';
  return '📎 Attachment';
}

/**
 * Decides who gets notified about a new message, using everyone's own settings:
 * session level, per-channel level (overrides the session), session and channel
 * mutes, and channel bans. Works for every member, including people who aren't
 * looking at the session right now.
 */
export async function notificationRecipients(msg: MessageDTO, session: Session, channel: Channel): Promise<Recipient[]> {
  const now = new Date();
  const [members, channelLevels, channelMutes, bans] = await Promise.all([
    prisma.sessionMember.findMany({
      where: { sessionId: session.id, user: { deletedAt: null } },
      select: { userId: true, nickname: true, notifyLevel: true, mutedUntil: true, user: { select: { id: true, displayName: true, avatarKey: true } } },
    }),
    prisma.channelNotify.findMany({ where: { channelId: channel.id } }),
    prisma.channelMute.findMany({ where: { channelId: channel.id } }),
    prisma.channelBan.findMany({ where: { channelId: channel.id }, select: { userId: true } }),
  ]);
  const name = (uid: string) => {
    const m = members.find((x) => x.userId === uid);
    return m?.nickname || m?.user.displayName || 'Someone';
  };
  const levelOf = new Map(channelLevels.map((c) => [c.userId, c.level as NotifyLevel]));
  const channelMuted = new Set(channelMutes.filter((c) => !c.mutedUntil || c.mutedUntil > now).map((c) => c.userId));
  const banned = new Set(bans.map((b) => b.userId));
  const author = members.find((m) => m.userId === msg.authorId);

  // Same text for everyone: mentions shown as @Name, formatting stripped.
  const plain = msg.content
    ? formatPlainText(
        splitMentions(msg.content)
          .map((p) => (p.type === 'text' ? p.text : p.type === 'everyone' ? '@everyone' : `@${name(p.userId)}`))
          .join(''),
      )
    : mediaText(msg);

  const out: Recipient[] = [];
  for (const m of members) {
    if (m.userId === msg.authorId || banned.has(m.userId) || channelMuted.has(m.userId)) continue;
    if (m.mutedUntil && m.mutedUntil > now) continue;
    const level = levelOf.get(m.userId) ?? (m.notifyLevel as NotifyLevel);
    const mentionsMe = msg.mentions.includes(m.userId);
    if (!shouldNotify(level, { mentionsMe, mentionsEveryone: msg.mentionsEveryone })) continue;
    out.push({
      userId: m.userId,
      notification: {
        sessionId: session.id,
        channelId: channel.id,
        messageId: msg.id,
        sessionName: session.name,
        channelName: channel.name,
        authorName: msg.authorId ? name(msg.authorId) : 'Deleted user',
        authorAvatarUrl: author ? avatarUrl(author.user) : null,
        text: plain.slice(0, 180),
        isMention: mentionsMe || msg.mentionsEveryone,
      },
    });
  }
  return out;
}

/**
 * Sends each recipient's notification: to their open apps (which show it themselves), and as a
 * push to every other device they registered. A device with the app open and showing
 * notifications gets no push, so nothing arrives twice.
 */
export async function notifyNewMessage(io: IO, msg: MessageDTO, session: Session, channel: Channel) {
  const recipients = await notificationRecipients(msg, session, channel);
  if (!recipients.length) return recipients;
  for (const r of recipients) io.to(rooms.user(r.userId)).emit('notify', r.notification);
  if (!webPushEnabled() && !fcmEnabled()) return recipients;

  const ids = recipients.map((r) => r.userId);
  const [sockets, devices] = await Promise.all([
    io.in(ids.map((id) => rooms.user(id))).fetchSockets(),
    prisma.pushDevice.findMany({ where: { userId: { in: ids } } }),
  ]);
  if (!devices.length) return recipients;
  // Devices that show the notification themselves right now.
  const showing = new Set(sockets.filter((s) => s.data.notifyLocally).map((s) => `${s.data.userId}:${s.data.deviceHash}`));
  await pool(recipients, 50, (r) => {
    const targets = devices.filter((d) => d.userId === r.userId && !showing.has(`${d.userId}:${d.deviceHash}`));
    return targets.length ? pushToDevices(targets, r.notification) : Promise.resolve();
  });
  return recipients;
}
