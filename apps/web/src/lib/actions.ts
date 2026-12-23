/** What keyboard shortcuts do. Shared by the in-window handler and the desktop global shortcuts. */
import { isChannelMuted, isSessionMuted } from '@zirzircord/client-core';
import type { ChannelDTO, ShortcutId } from '@zirzircord/shared';
import { adjacentChannel } from './navigation';
import { call, closeModal, openModal, ui, zz } from './zz';

/** Shows a text channel, or joins a voice channel and shows the call. */
export async function openChannel(channel: Pick<ChannelDTO, 'id' | 'sessionId' | 'type'>) {
  const { sessionId, id } = channel;
  const voice = channel.type === 'VOICE';
  if (zz.store.getState().activeSessionId !== sessionId) zz.setActiveSession(sessionId);
  if (!voice) zz.setActiveChannel(sessionId, id);
  ui.setState((u) => ({ callView: { ...u.callView, [sessionId]: voice }, drawerOpen: false }));
  if (voice && call.state.channelId !== id) await call.join(sessionId, id);
}

/** Moves to the previous / next text channel of the server on screen. */
function step(dir: 1 | -1, unreadOnly: boolean) {
  const s = zz.store.getState();
  const sessionId = s.activeSessionId;
  const view = sessionId ? s.sessions[sessionId] : undefined;
  if (!sessionId || !view) return;
  const unread = (id: string) => !!s.unread[id]?.count && !isSessionMuted(s, sessionId) && !isChannelMuted(s, sessionId, id);
  const ids = view.channels.filter((c) => c.type === 'TEXT').map((c) => c.id);
  const id = adjacentChannel(ids, s.activeChannel[sessionId], dir, unreadOnly ? unread : undefined);
  if (id) void openChannel({ id, sessionId, type: 'TEXT' });
}

export function markSessionRead() {
  const s = zz.store.getState();
  for (const c of s.sessions[s.activeSessionId ?? '']?.channels ?? []) zz.markRead(c.id);
}

export function runShortcut(id: ShortcutId) {
  const modal = ui.getState().modal;
  const inCall = call.state.status !== 'idle';
  switch (id) {
    case 'toggleMic':
      if (inCall) void call.toggleMic();
      return;
    case 'toggleDeafen':
      if (inCall) void call.toggleDeafen();
      return;
    case 'toggleCamera':
      if (inCall) void call.toggleCamera();
      return;
    case 'leaveCall':
      if (inCall) void call.leave();
      return;
    case 'toggleMembers':
      ui.setState((u) => ({ membersOpen: !u.membersOpen }));
      return;
  }
  // The rest open or move things: they need a signed-in app with no other dialog in front.
  if (!zz.store.getState().me) return;
  if (id === 'quickSwitcher' || id === 'shortcutsHelp') {
    const type = id === 'quickSwitcher' ? 'quickSwitcher' : 'shortcuts';
    if (modal?.type === type) closeModal();
    else if (!modal || modal.type === 'quickSwitcher' || modal.type === 'shortcuts') openModal({ type });
    return;
  }
  if (modal) return;
  if (id === 'prevChannel' || id === 'nextChannel') step(id === 'nextChannel' ? 1 : -1, false);
  else step(id === 'nextUnread' ? 1 : -1, true);
}
