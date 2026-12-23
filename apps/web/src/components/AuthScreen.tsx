import '@fontsource/courier-prime/400.css';
import '@fontsource/courier-prime/700.css';
import '@fontsource/vt323/400.css';
import './auth/phone.css';
import { useEffect, useSyncExternalStore } from 'react';
import { desktop } from '../lib/desktop';
import { useApp, zz } from '../lib/zz';
import { Downloads } from './auth/Downloads';
import { FlipPhone } from './auth/FlipPhone';
import { RotaryDesk } from './auth/RotaryPhone';
import { preloadPhoneSounds, setPhonePrefs, usePhonePrefs } from './auth/phoneSounds';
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
  const prefs = usePhonePrefs();
  // Fetch the sounds ahead of time, but only while Sound is on (and again when it is switched back on).
  useEffect(() => {
    if (prefs.sound) preloadPhoneSounds(narrow ? ['flip-open', 'flip-close', 'ring-cell'] : ['tick', 'pickup', 'hangup', 'ring-bell']);
  }, [narrow, prefs.sound]);
  const { adding, current } = useApp((s) => ({ adding: s.addingAccount && !!s.me, current: s.me?.displayName }));

  return (
    <main className={prefs.motion ? 'phone-desk' : 'phone-desk is-still'}>
      <div className="desk-switches" role="group" aria-label="Login screen effects">
        <button type="button" className="desk-switch" aria-pressed={prefs.sound} onClick={() => setPhonePrefs({ sound: !prefs.sound })}>
          <span className="desk-switch__track" aria-hidden />
          Sound
        </button>
        <button type="button" className="desk-switch" aria-pressed={prefs.motion} onClick={() => setPhonePrefs({ motion: !prefs.motion })}>
          <span className="desk-switch__track" aria-hidden />
          Animations
        </button>
      </div>
      {adding && (
        <button
          type="button"
          // Back drops a sign-in that is still in flight, then returns to the current account. Too late once the new account is being activated.
          onClick={() => {
            if (zz.cancelAddAccount()) form.cancel();
            else zz.notify('Switching accounts: one moment.');
          }}
          className="desk-back"
        >
          ← Back to {current}
        </button>
      )}
      <h1 className="sr-only">Sign in to ZirZirCord</h1>
      {narrow ? <FlipPhone form={form} /> : <RotaryDesk form={form} />}
      {!desktop && <Downloads />}
    </main>
  );
}
