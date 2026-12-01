import { AudioSession } from '@livekit/react-native';
import { memberName } from '@zirzircord/client-core';
import { AppState } from 'react-native';
import { CallBubble, type BubbleState } from '../modules/call-bubble';
import { showActions } from './components/ui';
import { call, storage, zz } from './zz';

const ASKED_KEY = 'zz.bubbleAsked';

/** What the bubble / call notification should show right now. */
function currentState(): BubbleState | null {
  const c = call.state;
  if (c.status === 'idle' || !c.sessionId) return null;
  const view = zz.state.sessions[c.sessionId];
  const channel = view?.channels.find((ch) => ch.id === c.channelId);
  const speaker = c.participants.find((p) => p.id === c.lastSpeakerId) ?? c.participants.find((p) => !p.isLocal) ?? c.participants[0];
  const name = speaker ? memberName(view, speaker.id) : 'Call';
  return {
    title: [channel?.name, view?.session.name].filter(Boolean).join(' · ') || 'Voice call',
    avatarUrl: (speaker && view?.members[speaker.id]?.user.avatarStaticUrl) || null,
    initials: name.slice(0, 2).toUpperCase(),
    muted: !c.micEnabled,
    deafened: c.deafened,
    speaking: c.participants.some((p) => p.speaking),
    ptt: c.pttMode && !c.serverMuted,
  };
}

/**
 * Android: while in a call, a foreground service keeps it running in the background (with a
 * Mute / Leave notification). When the app goes to the background the bubble appears over
 * other apps (if the user allowed it). Does nothing on iOS or builds without the module.
 */
export function startSystemBubble() {
  const native = CallBubble;
  if (!native) return () => {};
  let running = false;
  let last = '';
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sync = () => {
    timer = null;
    const st = currentState();
    if (!st) {
      if (running) native.stop();
      running = false;
      last = '';
      return;
    }
    const key = JSON.stringify(st);
    if (!running) {
      native.start(st);
      running = true;
      native.setBubbleVisible(AppState.currentState !== 'active');
      void askOnce();
    } else if (key !== last) native.update(st);
    last = key;
  };
  // Speaking changes fast: update at most ~3 times a second.
  const schedule = () => {
    if (!timer) timer = setTimeout(sync, 300);
  };

  /** First call: explain the bubble and offer the Android setting (once). */
  const askOnce = async () => {
    if (native.canDrawOverlays() || (await storage.get(ASKED_KEY))) return;
    await storage.set(ASKED_KEY, '1');
    showActions(
      'Show the call bubble over other apps?',
      [{ text: 'Open settings', onPress: () => native.openOverlaySettings() }, { text: 'Not now' }],
      'While you’re in a call and use other apps, a small bubble with the last speaker lets you mute, deafen, leave or come back. Android asks you to allow “Display over other apps” for ZirZirCord.',
    );
  };

  const actions = native.addListener('onAction', ({ action }) => {
    if (action === 'mute') void call.toggleMic();
    else if (action === 'deafen') void call.toggleDeafen();
    else if (action === 'pttDown') void call.setPttPressed(true);
    else if (action === 'pttUp') void call.setPttPressed(false);
    else if (action === 'leave') void call.leave().then(() => AudioSession.stopAudioSession());
  });
  const unsubCall = call.store.subscribe(schedule);
  const unsubApp = zz.store.subscribe((s, prev) => s.sessions !== prev.sessions && schedule());
  const appState = AppState.addEventListener('change', (s) => running && native.setBubbleVisible(s !== 'active'));
  sync();
  return () => {
    actions.remove();
    unsubCall();
    unsubApp();
    appState.remove();
    if (timer) clearTimeout(timer);
  };
}
