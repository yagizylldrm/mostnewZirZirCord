import { EventEmitter } from 'node:events';
import {
  AudioFrame,
  AudioSource,
  AudioStream,
  DisconnectReason,
  LocalAudioTrack,
  Room,
  RoomEvent,
  TrackKind,
  TrackPublishOptions,
  TrackSource,
  type RemoteParticipant,
  type RemoteTrack,
} from '@livekit/rtc-node';
import type { VoiceTokenResponse } from '@zirzircord/shared';
import type { ZirZirBot } from './client';

export { AudioFrame, dispose } from '@livekit/rtc-node';

export interface VoiceEvents {
  /** Left the room: kicked, access revoked, room closed, or leave(). */
  disconnected: [{ reason: string }];
  /** Someone else joined / left the voice channel. */
  participantJoin: [{ userId: string; name: string }];
  participantLeave: [{ userId: string }];
  /** Incoming audio (needs `voice.listen` and `listen: true`): 10 ms PCM frames per speaker. */
  audio: [{ userId: string; frame: AudioFrame }];
}

export interface JoinVoiceOptions {
  /** Subscribe to other people's audio (needs `voice.listen`). Default false. */
  listen?: boolean;
  /** Sample rate / channels for incoming audio frames. Default 48 000 Hz mono. */
  listenSampleRate?: number;
  listenChannels?: number;
}

/**
 * A bot in a voice channel (LiveKit). Needs `voice.connect`; speaking needs `voice.speak`.
 * The server decides what the connection may do and removes the bot when access is revoked.
 *
 * ```ts
 * const vc = await VoiceConnection.join(bot, channelId);
 * const player = await vc.createPlayer();
 * await player.play(pcm); // Int16Array, interleaved, 48 kHz stereo
 * await vc.leave();
 * ```
 */
export class VoiceConnection extends EventEmitter<VoiceEvents> {
  private left = false;

  private constructor(
    readonly room: Room,
    readonly channelId: string,
  ) {
    super();
  }

  static async join(bot: ZirZirBot, channelId: string, opts: JoinVoiceOptions = {}) {
    const t = await bot.rest.request<VoiceTokenResponse>('POST', `/channels/${encodeURIComponent(channelId)}/voice-token`);
    const room = new Room();
    const vc = new VoiceConnection(room, channelId);
    room.on(RoomEvent.Disconnected, (reason: DisconnectReason) => vc.finish(DisconnectReason[reason] ?? String(reason)));
    room.on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => vc.emit('participantJoin', { userId: p.identity, name: p.name ?? '' }));
    room.on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => vc.emit('participantLeave', { userId: p.identity }));
    if (opts.listen) {
      room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: unknown, p: RemoteParticipant) => {
        if (track.kind !== TrackKind.KIND_AUDIO) return;
        void (async () => {
          const stream = new AudioStream(track, opts.listenSampleRate ?? 48_000, opts.listenChannels ?? 1);
          const reader = stream.getReader();
          try {
            while (!vc.left) {
              const { value, done } = await reader.read();
              if (done) break;
              vc.emit('audio', { userId: p.identity, frame: value });
            }
          } finally {
            reader.releaseLock();
          }
        })().catch(() => {});
      });
    }
    await room.connect(t.url, t.token, { autoSubscribe: !!opts.listen, dynacast: false });
    return vc;
  }

  /** User ids of the others in the channel. */
  get participants(): string[] {
    return [...this.room.remoteParticipants.values()].map((p) => p.identity);
  }

  /**
   * Publishes one audio track (needs `voice.speak`) and returns a player that sends PCM to it.
   * Throws if the server didn't allow speaking.
   */
  async createPlayer(sampleRate = 48_000, channels = 2) {
    const lp = this.room.localParticipant;
    if (!lp) throw new Error('Not connected');
    const source = new AudioSource(sampleRate, channels);
    const track = LocalAudioTrack.createAudioTrack('bot-audio', source);
    const opts = new TrackPublishOptions();
    opts.source = TrackSource.SOURCE_MICROPHONE;
    const pub = await lp.publishTrack(track, opts);
    const frameSamples = sampleRate / 100; // 10 ms
    let stopped = false;
    return {
      /** Sends interleaved 16-bit PCM and resolves when it has been queued (stop() interrupts). */
      play: async (pcm: Int16Array) => {
        stopped = false;
        for (let i = 0; i + frameSamples * channels <= pcm.length && !stopped && !this.left; i += frameSamples * channels) {
          await source.captureFrame(new AudioFrame(pcm.subarray(i, i + frameSamples * channels), sampleRate, channels, frameSamples));
        }
        if (!stopped && !this.left) await source.waitForPlayout();
      },
      /** Stops what is playing now. */
      stop: () => {
        stopped = true;
        source.clearQueue();
      },
      /** Unpublishes the track. */
      close: async () => {
        stopped = true;
        if (pub.sid) await lp.unpublishTrack(pub.sid).catch(() => {});
        await source.close();
      },
    };
  }

  async leave() {
    if (this.left) return;
    await this.room.disconnect();
    this.finish('left');
  }

  private finish(reason: string) {
    if (this.left) return;
    this.left = true;
    this.emit('disconnected', { reason });
  }
}
