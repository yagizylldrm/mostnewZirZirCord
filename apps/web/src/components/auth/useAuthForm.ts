import { nameProblem } from '@zirzircord/shared';
import { type FormEvent, useState } from 'react';
import { zz } from '../../lib/zz';
import { type PhoneSound, RING_MS, phoneStill, playPhone, setRinging } from './phoneSounds';

export type Method = 'guest' | 'login' | 'register';
export const METHODS: Method[] = ['guest', 'login', 'register'];

/** What the label tape / phone keys say for each method. */
export const methodName: Record<Method, string> = { guest: 'Guest', login: 'Login', register: 'Register' };
/** The submit action, named for what it does. */
export const submitName: Record<Method, string> = {
  guest: 'Continue as guest',
  login: 'Sign in',
  register: 'Create account',
};

/** Form state + submit for the sign-in screen; both phones share it. */
export function useAuthForm(ring: PhoneSound) {
  const [method, setMethod] = useState<Method>('guest');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Signed in; the phone is ringing before the app opens. */
  const [connected, setConnected] = useState(false);

  /** Catches empty or short fields here, so the error shows on the card / screen instead of a browser bubble. */
  function check(): string | null {
    if (method !== 'login') {
      const p = nameProblem(name);
      if (p) return p;
    }
    if (method === 'guest') return null;
    if (!email.trim()) return 'Enter your email.';
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return 'That email address looks incomplete.';
    if (!password) return 'Enter your password.';
    if (method === 'register' && password.length < 8) return 'Use at least 8 characters for the password.';
    return null;
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    const problem = check();
    if (problem) return setError(problem);
    setBusy(true);
    setError('');
    // Hold the app back until the phone has rung.
    setRinging(true);
    try {
      if (method === 'guest') await zz.guest(name.trim());
      else if (method === 'login') await zz.login(email, password);
      else await zz.register(name.trim(), email, password);
    } catch (err) {
      setRinging(false);
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    // Animations off: straight into the app, no ring.
    if (phoneStill()) return setRinging(false);
    setConnected(true);
    playPhone(ring, 0.7);
    window.setTimeout(() => setRinging(false), RING_MS);
  }

  return {
    method,
    setMethod: (m: Method) => {
      setMethod(m);
      setError('');
    },
    name,
    setName,
    email,
    setEmail,
    password,
    setPassword,
    busy,
    connected,
    error,
    setError,
    submit,
  };
}

export type AuthForm = ReturnType<typeof useAuthForm>;
