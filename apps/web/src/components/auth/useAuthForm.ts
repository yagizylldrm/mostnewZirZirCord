import { createSignInFlow, type SignInFlow, type SignInFlowView } from '@zirzircord/client-core';
import { nameProblem } from '@zirzircord/shared';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { zz } from '../../lib/zz';
import { type PhoneSound, RING_MS, phoneStill, playPhone, setRinging, unlockPhoneAudio } from './phoneSounds';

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
  // busy: request in flight or phone ringing. connected: signed in, the phone is ringing before the app opens.
  const [view, setView] = useState<SignInFlowView>({ busy: false, connected: false, error: '' });

  // The sequence itself (one attempt at a time, cancel, timers, ring) lives in client-core, shared with the mobile app.
  const ringSound = useRef(ring);
  ringSound.current = ring;
  const flowRef = useRef<SignInFlow | null>(null);
  flowRef.current ??= createSignInFlow({
    ringMs: RING_MS,
    isSignedIn: () => !!zz.state.me,
    subscribe: (l) => zz.store.subscribe(l),
    setRinging,
    still: phoneStill,
    playRing: () => playPhone(ringSound.current, 0.7),
    onChange: setView,
  });
  const flow = flowRef.current;
  // Leaving the screen drops an unfinished attempt: no late timer, ring or hold on the app.
  useEffect(() => () => flow.cancel(), [flow]);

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

  const setError = (error: string) => setView((v) => ({ ...v, error }));

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (flow.active) return;
    const problem = check();
    if (problem) return setError(problem);
    unlockPhoneAudio(); // still inside the click / key press: the ring will play after the request answers
    await flow.submit(() => {
      if (method === 'guest') return zz.guest(name.trim());
      if (method === 'login') return zz.login(email, password);
      return zz.register(name.trim(), email, password);
    });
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
    busy: view.busy,
    connected: view.connected,
    error: view.error,
    setError,
    submit,
    /** Drops the sign-in in progress (Back to the previous account). */
    cancel: () => flow.cancel(),
  };
}

export type AuthForm = ReturnType<typeof useAuthForm>;
