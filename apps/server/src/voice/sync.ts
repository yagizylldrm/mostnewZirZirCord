import { prisma } from '../lib/db';
import type { SessionHub } from '../sessions/hub';
import { TrackSource, type ParticipantInfo } from 'livekit-server-sdk';
import { parseRoomName, roomName, roomService } from './livekit';
import { metadataSaysBot, reconcileBotParticipant } from '../bots/voice';

const sharing = (ps: ParticipantInfo[]) => ps.filter((p) => p.tracks.some((t) => t.source === TrackSource.SCREEN_SHARE)).map((p) => p.identity);

/**
 * Keeps voice-channel occupancy in sync with LiveKit by polling its API.
 * Works without webhooks (e.g. when the API's public URL changes, as with a
 * temporary tunnel) and repairs anything a missed webhook left behind.
 */
export function startVoiceSync(hub: SessionHub, intervalMs = 5000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const rooms = await roomService.listRooms();
      const live = new Set<string>();
      for (const room of rooms) {
        const parsed = parseRoomName(room.name);
        if (!parsed) continue;
        live.add(parsed.channelId);
        const ps = room.numParticipants > 0 ? await roomService.listParticipants(room.name) : [];
        await hub.reconcileVoice(parsed.sessionId, parsed.channelId, ps.map((p) => p.identity));
        // Bots: re-check every one against current access (repairs failed removals and missed webhooks).
        if (ps.length) {
          // Bots by row, or by our signed metadata (a deleted bot has no row but may still be connected).
          const bots = new Set((await prisma.bot.findMany({ where: { userId: { in: ps.map((p) => p.identity) } }, select: { userId: true } })).map((b) => b.userId));
          for (const p of ps) {
            if (bots.has(p.identity) || metadataSaysBot(p.metadata)) await reconcileBotParticipant(parsed.sessionId, parsed.channelId, p).catch((err) => console.warn('[voice-sync] bot check', (err as Error).message));
          }
        }
        await hub.reconcileScreens(parsed.sessionId, parsed.channelId, sharing(ps));
      }
      for (const channelId of await hub.occupiedVoiceChannels()) {
        if (live.has(channelId)) continue;
        const ch = await prisma.channel.findUnique({ where: { id: channelId }, select: { sessionId: true } });
        await hub.reconcileVoice(ch?.sessionId ?? '', channelId, []);
        await hub.reconcileScreens(ch?.sessionId ?? '', channelId, []);
      }
    } catch (err) {
      console.warn('[voice-sync]', (err as Error).message);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}

/** Re-checks one room shortly after someone gets a voice token, so the sidebar updates fast. */
export function syncRoomSoon(hub: SessionHub, sessionId: string, channelId: string) {
  for (const delay of [1500, 4000]) {
    setTimeout(async () => {
      try {
        const ps = await roomService.listParticipants(roomName(sessionId, channelId));
        await hub.reconcileVoice(sessionId, channelId, ps.map((p) => p.identity));
        await hub.reconcileScreens(sessionId, channelId, sharing(ps));
      } catch {
        /* room may not exist yet */
      }
    }, delay).unref();
  }
}
