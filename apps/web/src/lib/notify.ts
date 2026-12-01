import { sessionUnread, type IncomingNotification } from '@zirzircord/client-core';
import { desktop } from './desktop';
import { registerWebPush } from './push';
import { ui, zz } from './zz';

export async function ensureNotificationPermission() {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}

/** Shows the chat a notification is about. */
export function openNotification(sessionId: string, channelId: string) {
  ui.setState((u) => ({ callView: { ...u.callView, [sessionId]: false } }));
  void zz.attempt(() => zz.openFromNotification(sessionId, channelId));
}

/**
 * Desktop app notifications can't report clicks on every OS (macOS), so a click that brings
 * the window to the front within a short time opens the chat of the latest notification.
 */
let pendingOpen: { sessionId: string; channelId: string; at: number } | null = null;
if (typeof window !== 'undefined' && desktop?.notifications) {
  window.addEventListener('focus', () => {
    if (pendingOpen && Date.now() - pendingOpen.at < 30_000) openNotification(pendingOpen.sessionId, pendingOpen.channelId);
    pendingOpen = null;
  });
}

/** Called by the client for every notification the server sends to this device. */
export function showNotification(n: IncomingNotification) {
  const hidden = document.visibilityState !== 'visible' || !document.hasFocus();
  const title = `${n.authorName} · #${n.channelName}`;
  if (hidden && desktop?.notifications) {
    desktop.notifications.show(title, `${n.sessionName}: ${n.text.slice(0, 180)}`);
    pendingOpen = { sessionId: n.sessionId, channelId: n.channelId, at: Date.now() };
  } else if (hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const note = new Notification(title, {
      body: `${n.sessionName}: ${n.text.slice(0, 180)}`,
      icon: n.authorAvatarUrl ?? './icon-192.png',
      tag: n.channelId,
      silent: true, // we play our own ping
    });
    note.onclick = () => {
      window.focus();
      openNotification(n.sessionId, n.channelId);
      note.close();
    };
  } else if (!hidden) {
    zz.notify(`${n.isMention ? '🔔 ' : ''}${n.authorName} in ${n.sessionName} › #${n.channelName}: ${n.text.slice(0, 80)}`);
  }
}

/** Current permission for notifications on this platform ('unsupported' when there are none). */
export async function notificationPermission(): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  if (desktop?.notifications) return desktop.notifications.permission();
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

/** Asks for permission (must run from a click on the web) and sets up push for this browser. */
export async function enableNotifications(): Promise<boolean> {
  if (desktop?.notifications) return desktop.notifications.request();
  const ok = await ensureNotificationPermission();
  if (ok) await registerWebPush().catch(() => false);
  return ok;
}

/** Keeps the tab title and the desktop badge in sync with unread mentions/messages. */
export function startBadgeSync() {
  const update = () => {
    const s = zz.state;
    let mentions = 0;
    let any = false;
    for (const sid of Object.keys(s.sessions)) {
      const u = sessionUnread(s, sid);
      mentions += u.mentions;
      if (u.count) any = true;
    }
    document.title = mentions ? `(${mentions}) ZirZirCord` : any ? '• ZirZirCord' : 'ZirZirCord';
    desktop?.setBadge(mentions);
  };
  update();
  return zz.store.subscribe((st, prev) => {
    if (st.unread !== prev.unread || st.sessions !== prev.sessions || st.channelMutes !== prev.channelMutes) update();
  });
}
