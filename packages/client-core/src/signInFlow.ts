/**
 * The sign-in sequence shared by the web and the mobile sign-in screens:
 * request -> (phone rings) -> app opens.
 *
 * It is plain TypeScript with every platform detail injected, so both screens run
 * the same rules and the rules can be tested without a browser or a phone:
 *  - one attempt at a time, decided synchronously (a second Enter / tap in the same tick is dropped),
 *  - Back (cancel) throws the attempt away: no timer, ring sound or "ringing" hold outlives it,
 *  - if the session is lost while the phone rings, the form is released with an error instead of staying "Connected".
 */

export interface SignInFlowView {
  /** An attempt is under way (request in flight or phone ringing); the form is locked. */
  busy: boolean;
  /** Signed in; the phone is ringing before the app opens. */
  connected: boolean;
  error: string;
}

export interface SignInFlowDeps {
  /** How long the phone rings after a successful sign-in. */
  ringMs: number;
  /** Is an account active right now? */
  isSignedIn(): boolean;
  /** Called whenever the app's account state may have changed; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Holds the app on the sign-in screen (true) or lets it open (false). */
  setRinging(on: boolean): void;
  /** Animations are off (the user's switch or the system's reduced-motion setting): no ring, straight in. */
  still(): boolean;
  /** Starts the ring sound; the returned handle silences it (also when the sound has not started yet). */
  playRing(): { stop(): void } | void;
  onChange(view: SignInFlowView): void;
}

export const SIGNED_OUT_DURING_SIGN_IN = 'You were signed out before the app could open. Please sign in again.';

export interface SignInFlow {
  /** An attempt is in flight or ringing. */
  readonly active: boolean;
  /**
   * Starts an attempt. `run` resolves true when the account became active and false when the
   * attempt was cancelled; `signal` aborts when the user cancels.
   */
  submit(run: (signal: AbortSignal) => Promise<boolean>): Promise<void>;
  /** Drops the current attempt (Back, or the screen going away). Safe to call at any time. */
  cancel(): void;
}

const IDLE: SignInFlowView = { busy: false, connected: false, error: '' };

export function createSignInFlow(deps: SignInFlowDeps): SignInFlow {
  type Phase = 'idle' | 'requesting' | 'ringing';
  let phase: Phase = 'idle';
  let attempt = 0;
  let abort: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;
  let playback: { stop(): void } | null = null;

  const emit = (v: Partial<SignInFlowView>) => deps.onChange({ ...IDLE, ...v });

  /** Releases everything an attempt holds: the timer, the subscription, the ring sound (also one that has not started yet) and the hold on the app. */
  function release() {
    if (timer) clearTimeout(timer);
    timer = null;
    unsubscribe?.();
    unsubscribe = null;
    try {
      playback?.stop();
    } catch {
      /* a sound that cannot be stopped is not worth failing the sign-in */
    }
    playback = null;
    abort = null;
    phase = 'idle';
    deps.setRinging(false);
  }

  function fail(message: string) {
    release();
    emit({ error: message });
  }

  /** The ring is over: the app opens, and a ring that is still loading must not start inside it. */
  function finish() {
    release();
    emit({});
  }

  async function submit(run: (signal: AbortSignal) => Promise<boolean>) {
    if (phase !== 'idle') return;
    const id = ++attempt;
    const ctl = new AbortController();
    abort = ctl;
    phase = 'requesting';
    emit({ busy: true });
    // Hold the app back so the phone can ring once the account is active.
    deps.setRinging(true);

    let signedIn: boolean;
    try {
      signedIn = await run(ctl.signal);
    } catch (err) {
      if (id !== attempt) return; // cancelled meanwhile: the user has moved on
      return fail(err instanceof Error ? err.message : String(err));
    }
    if (id !== attempt) return;
    if (!signedIn) {
      // The client discarded the answer (Back was pressed): nothing to ring for.
      release();
      return emit({});
    }    if (!deps.isSignedIn()) return fail(SIGNED_OUT_DURING_SIGN_IN);

    if (deps.still()) return finish();

    phase = 'ringing';
    emit({ busy: true, connected: true });
    unsubscribe = deps.subscribe(() => {
      if (id === attempt && phase === 'ringing' && !deps.isSignedIn()) fail(SIGNED_OUT_DURING_SIGN_IN);
    });
    try {
      playback = deps.playRing() ?? null;
    } catch {
      /* no sound (blocked or unsupported audio): the phone still "rings" silently and the app still opens */
    }
    timer = setTimeout(() => {
      if (id !== attempt) return;
      if (!deps.isSignedIn()) return fail(SIGNED_OUT_DURING_SIGN_IN);
      finish();
    }, deps.ringMs);
  }

  function cancel() {
    if (phase === 'idle') return;
    attempt++; // the attempt's late results are ignored from here on
    abort?.abort();
    release();
    emit({});
  }

  return {
    get active() {
      return phase !== 'idle';
    },
    submit,
    cancel,
  };
}
