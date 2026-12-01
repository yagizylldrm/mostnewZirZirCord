import { memberName } from '@zirzircord/client-core';
import { ChevronDown, ChevronUp, Headphones, HeadphoneOff, Maximize2, Mic, MicOff, MonitorUp, PhoneOff } from 'lucide-react';
import { useRef, useState } from 'react';
import { call, ui, useApp, useCall, useUi, zz } from '../lib/zz';
import { ScreenMuteButton } from './CallView';
import { Avatar, cx } from './ui';
import { VideoEl } from './VideoEl';

type Corner = 'tl' | 'tr' | 'bl' | 'br';
const POS_KEY = 'zz.miniCallCorner';
const SMALL_KEY = 'zz.miniCallCollapsed';
// Keep clear of the header (top) and the message composer (bottom).
const MARGIN = { x: 16, top: 64, bottom: 96 };

const load = <T,>(key: string, ok: (v: string) => boolean, fallback: T, map: (v: string) => T): T => {
  try {
    const v = localStorage.getItem(key);
    return v !== null && ok(v) ? map(v) : fallback;
  } catch {
    return fallback;
  }
};
const save = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {}
};

const cornerStyle = (c: Corner): React.CSSProperties => ({
  [c[0] === 't' ? 'top' : 'bottom']: c[0] === 't' ? MARGIN.top : MARGIN.bottom,
  [c[1] === 'l' ? 'left' : 'right']: MARGIN.x,
});

/**
 * Google Meet-style mini call: shows up whenever you're in a call but looking at something
 * else (chat, another session, home). It shows a screen share if there is one, otherwise the
 * last person who spoke, with mic / deafen / back-to-call / leave. Drag it to any corner, or
 * collapse it to a slim bar.
 */
export function MiniCall() {
  const c = useCall((c) => ({
    status: c.status,
    sessionId: c.sessionId,
    channelId: c.channelId,
    participants: c.participants,
    mic: c.micEnabled,
    deaf: c.deafened,
    ptt: c.pttMode,
    pttPressed: c.pttPressed,
    serverMuted: c.serverMuted,
    lastSpeakerId: c.lastSpeakerId,
  }));
  const { onCallScreen, miniScreen } = useUi((u) => ({
    onCallScreen: !!c.sessionId && u.callView[c.sessionId] === true,
    miniScreen: u.miniScreen,
  }));
  const activeSessionId = useApp((s) => s.activeSessionId);
  const view = useApp((s) => (c.sessionId ? s.sessions[c.sessionId] : undefined));
  const [corner, setCorner] = useState<Corner>(() => load<Corner>(POS_KEY, (v) => ['tl', 'tr', 'bl', 'br'].includes(v), 'br', (v) => v as Corner));
  const [small, setSmall] = useState(() => load(SMALL_KEY, () => true, false, (v) => v === '1'));
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const grab = useRef({ dx: 0, dy: 0, moved: false });

  if (c.status === 'idle' || !c.sessionId || !view) return null;
  if (onCallScreen && activeSessionId === c.sessionId) return null; // the full call is on screen

  // What to show: the screen I minimized, else anyone's screen, else whoever spoke last.
  const sharers = c.participants.filter((p) => p.screenSharing);
  const screen =
    sharers.find((p) => p.id === miniScreen?.identity && miniScreen.sessionId === c.sessionId) ?? sharers.find((p) => !p.isLocal) ?? sharers[0];
  const others = c.participants.filter((p) => !p.isLocal);
  const speaker =
    c.participants.find((p) => p.id === c.lastSpeakerId) ?? c.participants.find((p) => p.speaking) ?? others[0] ?? c.participants[0];
  const channel = view.channels.find((ch) => ch.id === c.channelId);
  const speakerMember = speaker ? view.members[speaker.id] : undefined;

  const expand = () => {
    if (zz.state.activeSessionId !== c.sessionId) zz.setActiveSession(c.sessionId);
    ui.setState((u) => ({ callView: { ...u.callView, [c.sessionId!]: true } }));
  };
  const toggleSmall = () => {
    setSmall((s) => (save(SMALL_KEY, s ? '0' : '1'), !s));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = box.current!.getBoundingClientRect();
    grab.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ x: r.left, y: r.top });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    grab.current.moved = true;
    const r = box.current!.getBoundingClientRect();
    setDrag({
      x: Math.min(Math.max(e.clientX - grab.current.dx, 0), window.innerWidth - r.width),
      y: Math.min(Math.max(e.clientY - grab.current.dy, 0), window.innerHeight - r.height),
    });
  };
  const onPointerUp = () => {
    if (!drag) return;
    const r = box.current!.getBoundingClientRect();
    const next: Corner = `${r.top + r.height / 2 < window.innerHeight / 2 ? 't' : 'b'}${r.left + r.width / 2 < window.innerWidth / 2 ? 'l' : 'r'}`;
    setDrag(null);
    setCorner(next);
    save(POS_KEY, next);
    if (!grab.current.moved && !small) expand(); // a plain click on the picture opens the call
  };

  const ctrl = 'grid size-8 place-items-center rounded-full transition';
  const controls = (
    <div className="flex items-center gap-1.5">
      <button
        className={cx(ctrl, !c.mic ? 'bg-white text-danger' : 'bg-white/15 hover:bg-white/25')}
        onClick={() => call.toggleMic()}
        aria-label={c.serverMuted ? 'Muted by a moderator' : c.mic ? 'Mute' : 'Unmute'}
        title={c.serverMuted ? 'Muted by a moderator' : c.mic ? 'Mute' : 'Unmute'}
      >
        {c.mic ? <Mic size={15} /> : <MicOff size={15} />}
      </button>
      <button
        className={cx(ctrl, c.deaf ? 'bg-white text-danger' : 'bg-white/15 hover:bg-white/25')}
        onClick={() => call.toggleDeafen()}
        aria-label={c.deaf ? 'Undeafen' : 'Deafen'}
        title={c.deaf ? 'Undeafen' : 'Deafen'}
      >
        {c.deaf ? <HeadphoneOff size={15} /> : <Headphones size={15} />}
      </button>
      {c.ptt && !c.serverMuted && (
        <button
          className={cx('h-8 rounded-full px-3 text-xs font-semibold transition select-none', c.pttPressed ? 'bg-ok text-white' : 'bg-white/15 hover:bg-white/25')}
          onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), call.setPttPressed(true))}
          onPointerUp={() => call.setPttPressed(false)}
          onPointerCancel={() => call.setPttPressed(false)}
          aria-label="Hold to talk"
        >
          Hold to talk
        </button>
      )}
      <button className={cx(ctrl, 'bg-white/15 hover:bg-white/25')} onClick={expand} aria-label="Back to the call" title="Back to the call">
        <Maximize2 size={15} />
      </button>
      <button className={cx(ctrl, 'bg-danger text-white hover:brightness-110')} onClick={() => call.leave()} aria-label="Leave call" title="Leave call">
        <PhoneOff size={15} />
      </button>
    </div>
  );

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Call (mini panel)"
      className={cx(
        'group fixed z-40 touch-none overflow-hidden rounded-xl bg-[#111214] text-white shadow-2xl ring-1 ring-white/10 select-none',
        small ? 'w-auto' : 'w-80 max-w-[70vw]',
        drag ? 'cursor-grabbing' : 'cursor-grab',
      )}
      style={drag ? { left: drag.x, top: drag.y } : cornerStyle(corner)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {!small && (
        <div className="relative aspect-video bg-black">
          {screen ? (
            <VideoEl identity={screen.id} source="screen" contain />
          ) : speaker?.cameraOn ? (
            <VideoEl identity={speaker.id} source="camera" />
          ) : (
            <div className="grid size-full place-items-center bg-side">
              {speaker && (
                <Avatar
                  name={memberName(view, speaker.id)}
                  url={speakerMember?.user.avatarUrl}
                  staticUrl={speakerMember?.user.avatarStaticUrl}
                  size={72}
                  speaking={speaker.speaking}
                />
              )}
            </div>
          )}
          <div className="pointer-events-none absolute bottom-1.5 left-1.5 flex max-w-[75%] items-center gap-1 truncate rounded bg-black/60 px-1.5 py-0.5 text-xs">
            {screen ? (
              <>
                <MonitorUp size={12} className="shrink-0 text-ok" />
                <span className="truncate">{screen.isLocal ? 'Your screen' : `${memberName(view, screen.id)}'s screen`}</span>
              </>
            ) : (
              speaker && <span className="truncate">{speaker.isLocal ? 'You' : memberName(view, speaker.id)}</span>
            )}
          </div>
          {screen && (
            <div className="absolute top-1.5 right-1.5 opacity-0 transition group-hover:opacity-100 max-md:opacity-100">
              <ScreenMuteButton p={screen} className="rounded-md bg-black/60 p-1.5 hover:bg-black/80" />
            </div>
          )}
        </div>
      )}
      <div className="flex items-center gap-2 px-2.5 py-2">
        {small && speaker && (
          <Avatar name={memberName(view, speaker.id)} url={speakerMember?.user.avatarUrl} staticUrl={speakerMember?.user.avatarStaticUrl} size={28} speaking={speaker.speaking} />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold">{channel?.name ?? 'Voice'}</div>
          <div className="truncate text-[11px] text-white/60">
            {view.session.name} · {c.status === 'connected' ? `${c.participants.length} in call` : 'Reconnecting…'}
          </div>
        </div>
        {controls}
        <button
          className="grid size-6 place-items-center rounded text-white/60 hover:bg-white/10 hover:text-white"
          onClick={toggleSmall}
          aria-label={small ? 'Show picture' : 'Collapse'}
          title={small ? 'Show picture' : 'Collapse'}
        >
          {small ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>
    </div>
  );
}
