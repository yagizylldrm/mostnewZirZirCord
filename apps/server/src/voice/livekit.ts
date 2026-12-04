import { AccessToken, RoomServiceClient, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import { env } from '../env';
import { prisma } from '../lib/db';

const httpUrl = env.LIVEKIT_URL.replace(/^ws/, 'http');
// Bounded (the SDK default is 10 s per call): moderation routes wait for these calls, so a
// stalled LiveKit must not hold a mute/kick/ban response, or the broadcast after it, for long.
export const roomService = new RoomServiceClient(httpUrl, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, { requestTimeout: 5 });
export const webhookReceiver = new WebhookReceiver(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);

export const roomName = (sessionId: string, channelId: string) => `s_${sessionId}_c_${channelId}`;

export function parseRoomName(name: string): { sessionId: string; channelId: string } | null {
  const m = /^s_([0-9a-f-]{36})_c_([0-9a-f-]{36})$/.exec(name);
  return m ? { sessionId: m[1], channelId: m[2] } : null;
}

/** Sources a participant may publish. Server-muted users lose the microphone. */
export function publishSources(micAllowed: boolean) {
  return [
    ...(micAllowed ? [TrackSource.MICROPHONE] : []),
    TrackSource.CAMERA,
    TrackSource.SCREEN_SHARE,
    TrackSource.SCREEN_SHARE_AUDIO,
  ];
}

/** What a bot may do in a voice room: listen = subscribe, speak = publish a microphone track only. */
export interface BotVoiceRights {
  listen: boolean;
  speak: boolean;
}

/** LiveKit permission for a bot (no camera, screen or data; nothing it wasn't granted). */
export function botPermission(rights: BotVoiceRights, micAllowed: boolean) {
  const speak = rights.speak && micAllowed;
  return {
    canSubscribe: rights.listen,
    canPublish: speak,
    canPublishData: false,
    canPublishSources: speak ? [TrackSource.MICROPHONE] : [],
  };
}

export async function createVoiceToken(opts: {
  room: string;
  userId: string;
  name: string;
  metadata: Record<string, unknown>;
  micAllowed: boolean;
  /** Set for bots: their scopes decide the grant, and the token lives 2 minutes. */
  bot?: BotVoiceRights;
}) {
  const at = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
    identity: opts.userId,
    name: opts.name,
    metadata: JSON.stringify(opts.metadata),
    // Short-lived: the token is only needed to connect (LiveKit refreshes it for
    // connected participants). A kicked/banned/muted user can't reuse an old one.
    ttl: opts.bot ? '2m' : '10m',
  });
  at.addGrant({
    room: opts.room,
    roomJoin: true,
    canUpdateOwnMetadata: false,
    ...(opts.bot
      ? botPermission(opts.bot, opts.micAllowed)
      : { canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: publishSources(opts.micAllowed) }),
  });
  return at.toJwt();
}

/** Applies a bot's current rights to a room it may be in (best effort: it may not be there). */
export async function setBotPermission(room: string, botId: string, rights: BotVoiceRights, micAllowed: boolean, strict = false) {
  await roomService.updateParticipant(room, botId, { permission: botPermission(rights, micAllowed) }).catch((err) => {
    if (strict && !isNotFound(err)) throw err;
  });
}

/** Best-effort helpers: LiveKit being briefly unavailable must not break moderation. */
export async function kickFromRoom(room: string, userId: string, strict = false) {
  await roomService.removeParticipant(room, userId).catch((err) => {
    // strict (bot enforcement): "not in the room" is success, anything else must be retried.
    if (strict && !isNotFound(err)) throw err;
  });
}

/** LiveKit's answer for a participant or room that doesn't exist. */
function isNotFound(err: unknown) {
  const e = err as { status?: number; code?: string; message?: string } | null;
  return e?.status === 404 || e?.code === 'not_found' || /not.?found|does not exist/i.test(e?.message ?? '');
}

/** Removes a user from every voice room of a session. */
export async function kickFromSessionVoice(sessionId: string, userId: string) {
  const voice = await prisma.channel.findMany({ where: { sessionId, type: 'VOICE' }, select: { id: true } });
  await Promise.all(voice.map((c) => kickFromRoom(roomName(sessionId, c.id), userId)));
}

export async function deleteRoom(room: string) {
  await roomService.deleteRoom(room).catch(() => {});
}

/**
 * Grants or revokes the right to publish a microphone. Revoking makes LiveKit
 * unpublish the mic and reject any attempt to republish it (push-to-talk included).
 */
export async function setMicAllowed(room: string, userId: string, allowed: boolean) {
  await roomService
    .updateParticipant(room, userId, {
      permission: {
        canSubscribe: true,
        canPublish: true,
        canPublishData: false,
        canPublishSources: publishSources(allowed),
      },
    })
    .catch(() => {
      /* not in this room */
    });
}

export async function serverMuteMic(room: string, userId: string): Promise<boolean> {
  try {
    const p = await roomService.getParticipant(room, userId);
    const mic = p.tracks.find((t) => t.source === TrackSource.MICROPHONE);
    if (!mic) return false;
    await roomService.mutePublishedTrack(room, userId, mic.sid, true);
    return true;
  } catch {
    return false;
  }
}
