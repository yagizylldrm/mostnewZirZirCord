import { desktop } from './desktop';
import { zz } from './zz';

/**
 * Browser push (Web Push): notifications while ZirZirCord isn't open. The desktop apps
 * don't use it: their webviews can't receive pushes; they notify while running in the tray.
 */
export const webPushSupported = () =>
  !desktop && typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';

const toKey = (b64: string) => {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

/** Subscribes this browser and registers it for the signed-in account (needs notification permission). */
export async function registerWebPush(): Promise<boolean> {
  if (!webPushSupported() || Notification.permission !== 'granted') return false;
  const { webPushKey } = await zz.api.pushConfig();
  if (!webPushKey) return false;
  const reg = await navigator.serviceWorker.register('./sw.js');
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made for another server key can't be reused.
  const current = sub?.options.applicationServerKey;
  if (sub && current && btoa(String.fromCharCode(...new Uint8Array(current))).replace(/=+$/, '') !== btoa(String.fromCharCode(...toKey(webPushKey))).replace(/=+$/, '')) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(webPushKey) });
  await zz.api.registerPushDevice('web', JSON.stringify(sub));
  return true;
}

/** Clicking a push notification while a tab is open: the service worker asks the tab to open the chat. */
export function listenForPushClicks(open: (sessionId: string, channelId: string) => void) {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data as { type?: string; sessionId?: string; channelId?: string };
    if (d?.type === 'zz:open' && d.sessionId && d.channelId) open(d.sessionId, d.channelId);
  });
  // Opened from a notification while no tab was open: ?open=<sessionId>:<channelId>
  const m = /^([0-9a-f-]{36}):([0-9a-f-]{36})$/.exec(new URLSearchParams(location.search).get('open') ?? '');
  if (m) {
    history.replaceState(null, '', location.pathname + location.hash);
    const run = () => (zz.state.me && zz.state.connected ? open(m[1], m[2]) : setTimeout(run, 300));
    setTimeout(run, 300);
  }
}
