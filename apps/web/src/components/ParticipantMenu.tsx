import { can, canModerate } from '@zirzircord/shared';
import { MAX_USER_VOLUME, type CallParticipant, myActor, actorOf } from '@zirzircord/client-core';
import { Volume2, VolumeX } from 'lucide-react';
import { useState } from 'react';
import { call, useApp, useCall, zz } from '../lib/zz';

/**
 * Volume and moderation for one person in a voice channel. Used by call tiles and the
 * channel sidebar. Works for people in another call too: the volume is saved and used
 * once you're in a call with them.
 */
export function ParticipantMenu({ sessionId, userId, channelId, onDone }: { sessionId: string; userId: string; channelId: string; onDone: () => void }) {
  const view = useApp((s) => s.sessions[sessionId]);
  const p = useCall((c) => (c.channelId === channelId ? c.participants.find((x) => x.id === userId) : undefined)) as CallParticipant | undefined;
  const [savedVolume, setSavedVolume] = useState(() => call.getUserVolume(userId));
  const member = view?.members[userId];
  const me = myActor(view, zz.state.me?.id);
  const canMod = !!view && canModerate(me, actorOf(view, userId)) && can(me, 'voice.serverMute') && userId !== zz.state.me?.id;
  const volume = p ? p.volume : savedVolume;

  return (
    <div className="w-60 space-y-2 rounded-lg bg-elev p-3 text-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
      {p && (
        <button className="flex w-full items-center justify-between rounded px-2 py-1.5 hover:bg-hover" onClick={() => call.setUserMuted(p.id, !p.userMuted)}>
          {p.userMuted ? 'Unmute for me' : 'Mute for me'}
          {p.userMuted ? <VolumeX size={14} className="text-danger" /> : <Volume2 size={14} />}
        </button>
      )}
      <label className="block text-xs text-muted">
        User volume · {Math.round(volume * 100)}%
        <input
          type="range"
          min={0}
          max={MAX_USER_VOLUME}
          step={0.05}
          value={volume}
          onChange={(e) => {
            const v = Number(e.target.value);
            call.setUserVolume(userId, v);
            setSavedVolume(v);
          }}
          className="mt-1 w-full accent-brand"
        />
      </label>
      {p?.screenHasAudio && (
        <label className="block text-xs text-muted">
          Stream volume · {Math.round((p.screenAudioMuted ? 0 : p.screenVolume) * 100)}%
          <input
            type="range"
            min={0}
            max={MAX_USER_VOLUME}
            step={0.05}
            value={p.screenAudioMuted ? 0 : p.screenVolume}
            onChange={(e) => {
              const v = Number(e.target.value);
              call.setScreenVolume(p.id, v);
              if (p.screenAudioMuted && v > 0) call.setScreenAudioMuted(p.id, false);
            }}
            className="mt-1 w-full accent-brand"
          />
        </label>
      )}
      {!p && <p className="text-[11px] text-faint">Saved for when you’re in a call with them.</p>}
      {canMod && (
        <div className="space-y-1 border-t border-line pt-2">
          <button
            className="w-full rounded px-2 py-1.5 text-left hover:bg-hover"
            onClick={() => (onDone(), zz.attempt(() => zz.api.serverMute(sessionId, userId, !member?.serverMuted)))}
          >
            {member?.serverMuted ? 'Remove server mute' : 'Server mute (in this session)'}
          </button>
          <button
            className="w-full rounded px-2 py-1.5 text-left text-danger hover:bg-danger hover:text-white"
            onClick={() => (onDone(), zz.attempt(() => zz.api.channelKick(channelId, userId)))}
          >
            Disconnect from channel
          </button>
        </div>
      )}
    </div>
  );
}
