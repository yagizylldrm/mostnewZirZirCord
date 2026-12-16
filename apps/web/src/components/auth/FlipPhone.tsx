import { useEffect, useRef, useState } from 'react';
import { playPhone } from './phoneSounds';
import { type AuthForm, type Method, methodName, submitName } from './useAuthForm';

const KEYS: Array<[string, string]> = [
  ['1', ''],
  ['2', 'abc'],
  ['3', 'def'],
  ['4', 'ghi'],
  ['5', 'jkl'],
  ['6', 'mno'],
  ['7', 'pqrs'],
  ['8', 'tuv'],
  ['9', 'wxyz'],
  ['*', ''],
  ['0', '+'],
  ['#', ''],
];

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Mobile sign-in: a closed flip phone with three keys; pressing one flips it open with the form on its screen. */
export function FlipPhone({ form: f }: { form: AuthForm }) {
  const [open, setOpen] = useState(false);
  const firstField = useRef<HTMLInputElement>(null);
  const keyRefs = useRef<Partial<Record<Method, HTMLButtonElement | null>>>({});
  const clock = useClock();
  const m = f.method;

  function openWith(next: Method) {
    f.setMethod(next);
    if (!open) playPhone('flip-open');
    setOpen(true);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.setTimeout(() => firstField.current?.focus({ preventScroll: true }), reduce ? 0 : 560);
  }

  function close() {
    playPhone('flip-close');
    setOpen(false);
    f.setError('');
    window.setTimeout(() => keyRefs.current[m]?.focus({ preventScroll: true }), 0);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <form className={`flip${open ? ' is-open' : ''}${f.connected ? ' is-ringing' : ''}`} onSubmit={f.submit} aria-label="Flip phone" noValidate>
      <div className="flip__body">
        {/* lower half: keypad */}
        <div className="flip__base" inert={!open}>
          <div className="flip__hinge" aria-hidden />
          <div className="flip__nav">
            <button type="submit" className="flip__call" disabled={f.busy} aria-label={submitName[m]}>
              OK
            </button>
            <span className="flip__dpad" aria-hidden>
              <span />
            </span>
            <button type="button" className="flip__end" onClick={close} aria-label="Close phone">
              End
            </button>
          </div>
          <div className="flip__keys" aria-hidden>
            {KEYS.map(([n, l]) => (
              <span key={n} className="flip__key">
                {n}
                <small>{l}</small>
              </span>
            ))}
          </div>
          <div className="flip__mic" aria-hidden />
        </div>

        {/* the lid: outside face when closed, screen face when open */}
        <div className="flip__lid">
          <div className="flip__outer" inert={open}>
            <div className="flip__speaker" aria-hidden />
            <div className="flip__minilcd">
              <span className="flip__time">{clock}</span>
              <span>ZirZirCord</span>
            </div>
            <div className="flip__sidekeys">
              {(['register', 'login', 'guest'] as Method[]).map((k) => (
                <button
                  key={k}
                  ref={(el) => {
                    keyRefs.current[k] = el;
                  }}
                  type="button"
                  className="flip__sidekey"
                  onClick={() => openWith(k)}
                >
                  {methodName[k]}
                </button>
              ))}
            </div>
          </div>
          <div className="flip__inner" inert={!open}>
            <div className="flip__earpiece" aria-hidden />
            <div className="flip__lcd">
              <div className="flip__status" aria-hidden>
                <span>▂▄▆</span>
                <span>{clock}</span>
                <span>▮▮▮</span>
              </div>
              <p className="flip__title">{f.connected ? 'Connected' : f.busy ? 'Calling…' : methodName[m]}</p>
              {m !== 'login' && (
                <label className="flip__field">
                  <span>Name</span>
                  <input
                    ref={firstField}
                    value={f.name}
                    onChange={(e) => f.setName(e.target.value)}
                    maxLength={32}
                    required
                    autoComplete="nickname"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-describedby="flip-name-hint"
                  />
                </label>
              )}
              {m !== 'guest' && (
                <>
                  <label className="flip__field">
                    <span>Email</span>
                    <input
                      ref={m === 'login' ? firstField : undefined}
                      type="email"
                      value={f.email}
                      onChange={(e) => f.setEmail(e.target.value)}
                      required
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </label>
                  <label className="flip__field">
                    <span>Pass</span>
                    <input
                      type="password"
                      value={f.password}
                      onChange={(e) => f.setPassword(e.target.value)}
                      minLength={m === 'register' ? 8 : 1}
                      required
                      autoComplete={m === 'register' ? 'new-password' : 'current-password'}
                      aria-label="Password"
                    />
                  </label>
                </>
              )}
              {f.error ? (
                <p className="flip__msg flip__msg--err" role="alert">
                  {f.error}
                </p>
              ) : (
                <p className="flip__msg" id="flip-name-hint">
                  {m === 'guest'
                    ? 'Temporary ID on this device. Name: 6+ characters, no spaces.'
                    : m === 'register'
                      ? 'Name: 6+ characters, no spaces. Email stays private.'
                      : 'Press OK to sign in.'}
                </p>
              )}
              <div className="flip__softkeys" aria-hidden>
                <span>OK</span>
                <span>End</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <p className="flip__hint">{open ? 'End closes the phone.' : 'Press a key to open the phone.'}</p>
    </form>
  );
}
