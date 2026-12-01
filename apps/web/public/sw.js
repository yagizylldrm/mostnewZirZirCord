/* ZirZirCord service worker: shows push notifications while the site is closed, and opens the chat on click. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let n = {};
  try {
    n = event.data ? event.data.json() : {};
  } catch {
    n = { title: 'ZirZirCord', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(n.title || 'ZirZirCord', {
      body: n.body || '',
      icon: n.icon || './icon-192.png',
      badge: './icon-192.png',
      tag: n.tag,
      renotify: !!n.tag,
      data: n.data || {},
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { sessionId, channelId } = event.notification.data || {};
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) {
        await win.focus();
        if (sessionId) win.postMessage({ type: 'zz:open', sessionId, channelId });
        return;
      }
      const url = new URL('./', self.registration.scope);
      if (sessionId) url.searchParams.set('open', `${sessionId}:${channelId}`);
      await self.clients.openWindow(url.href);
    })(),
  );
});
