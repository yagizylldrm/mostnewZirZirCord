// Must stay the first import: configures zod before any schema is created.
import './lib/zod-csp';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import { openNotification, showNotification, startBadgeSync } from './lib/notify';
import { listenForPushClicks, registerWebPush } from './lib/push';
import './lib/sounds';
import { call, zz } from './lib/zz';

zz.onNotify = showNotification;
zz.start();
startBadgeSync();
listenForPushClicks(openNotification);
// Keep this browser's push subscription registered for whoever is signed in (also after switching accounts).
let pushedFor: string | null = null;
zz.store.subscribe((s) => {
  const id = s.me?.id ?? null;
  if (id && id !== pushedFor && s.connected) {
    pushedFor = id;
    void registerWebPush().catch(() => {});
  }
});
// Dev-only handle for debugging and end-to-end tests.
if (import.meta.env.DEV) (window as any).__zz = { zz, call };
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
