import { type Participant, RoomEvent, type Room } from 'livekit-client';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from '../api';
import { CallManager } from '../call';

/** Wires a CallManager to a stand-in room and reports which sounds a participant coming and going plays. */
function soundsFor(metadata: string | undefined) {
  const played: string[] = [];
  const call = new CallManager({} as ApiClient, { onSound: (e) => played.push(e) });
  const handlers = new Map<string, (p: Participant) => void>();
  const room = {
    on(event: string, handler: (p: Participant) => void) {
      handlers.set(event, handler);
      return room;
    },
  };
  (call as unknown as { wire(r: Room): void }).wire(room as unknown as Room);
  const p = { identity: 'u1', metadata } as Participant;
  handlers.get(RoomEvent.ParticipantConnected)!(p);
  handlers.get(RoomEvent.ParticipantDisconnected)!(p);
  return played;
}

describe('voice channel join / leave sounds', () => {
  it('plays the bot sounds for a bot', () => {
    expect(soundsFor(JSON.stringify({ publicId: 'x', bot: true }))).toEqual(['botJoin', 'botLeave']);
  });

  it('plays the normal sounds for a person, also with missing or broken metadata', () => {
    for (const metadata of [JSON.stringify({ publicId: 'x' }), undefined, '', 'not json', 'null']) {
      expect(soundsFor(metadata)).toEqual(['join', 'leave']);
    }
  });
});
