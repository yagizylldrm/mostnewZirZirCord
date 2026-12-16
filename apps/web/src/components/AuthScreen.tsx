import '@fontsource/courier-prime/400.css';
import '@fontsource/courier-prime/700.css';
import '@fontsource/vt323/400.css';
import './auth/phone.css';
import { useEffect, useSyncExternalStore } from 'react';
import { useApp, zz } from '../lib/zz';
import { FlipPhone } from './auth/FlipPhone';
import { RotaryDesk } from './auth/RotaryPhone';
import { preloadPhoneSounds } from './auth/phoneSounds';
import { useAuthForm } from './auth/useAuthForm';

const NARROW = '(max-width: 639px)';
function useNarrow() {
  return useSyncExternalStore(
    (cb) => {
      const mq = matchMedia(NARROW);
      mq.addEventListener('change', cb);
      return () => mq.removeEventListener('change', cb);
    },
    () => matchMedia(NARROW).matches,
  );
}

/** Sign-in screen: a rotary phone on wide screens, a flip phone on narrow ones. */
export function AuthScreen() {
  const narrow = useNarrow();
  const form = useAuthForm(narrow ? 'ring-cell' : 'ring-bell');
  useEffect(() => {
    preloadPhoneSounds(narrow ? ['flip-open', 'flip-close', 'ring-cell'] : ['tick', 'dial', 'pickup', 'hangup', 'ring-bell']);
  }, [narrow]);
  const { adding, current } = useApp((s) => ({ adding: s.addingAccount && !!s.me, current: s.me?.displayName }));

  return (
    <main className="phone-desk">
      {adding && (
        <button type="button" onClick={() => zz.cancelAddAccount()} className="desk-back">
          ← Back to {current}
        </button>
      )}
      <h1 className="sr-only">Sign in to ZirZirCord</h1>
      {narrow ? <FlipPhone form={form} /> : <RotaryDesk form={form} />}
    </main>
  );
}
