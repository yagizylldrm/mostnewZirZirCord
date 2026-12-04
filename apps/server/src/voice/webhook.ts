import type { FastifyInstance } from 'fastify';
import { TrackSource } from 'livekit-server-sdk';
import { parseRoomName, webhookReceiver } from './livekit';
import { prisma } from '../lib/db';
import { syncBotVoice } from '../bots/voice';

/** LiveKit tells us who joins/leaves voice rooms → we broadcast voice occupancy. */
export async function voiceWebhookRoutes(app: FastifyInstance) {
  app.addContentTypeParser('application/webhook+json', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  app.post('/webhooks/livekit', async (req, reply) => {
    let event;
    try {
      event = await webhookReceiver.receive(req.body as string, req.headers.authorization);
    } catch {
      return reply.code(401).send({ error: 'unauthorized', message: 'Bad webhook signature' });
    }
    const parsed = event.room?.name ? parseRoomName(event.room.name) : null;
    if (!parsed) return { ok: true };
    const { sessionId, channelId } = parsed;
    const identity = event.participant?.identity;
    switch (event.event) {
      case 'participant_joined':
        if (identity) {
          await app.hub.setVoiceParticipant(sessionId, channelId, identity, true);
          // Bots: re-check access now that they're connected (a token can outlive a revocation
          // by up to its 2-minute lifetime). Removed at once if they may no longer be here.
          if (event.participant?.metadata?.includes('"bot":true') || (await prisma.bot.findUnique({ where: { userId: identity }, select: { userId: true } }).catch(() => null))) {
            await syncBotVoice(sessionId, identity, channelId);
          }
        }
        break;
      case 'participant_left':
        if (identity) {
          await app.hub.setVoiceParticipant(sessionId, channelId, identity, false);
          await app.hub.setScreenSharer(sessionId, channelId, identity, false);
        }
        break;
      case 'track_published':
      case 'track_unpublished':
        if (identity && event.track?.source === TrackSource.SCREEN_SHARE) {
          await app.hub.setScreenSharer(sessionId, channelId, identity, event.event === 'track_published');
        }
        break;
      case 'room_finished':
        await app.hub.clearVoiceChannel(sessionId, channelId);
        break;
    }
    return { ok: true };
  });
}
