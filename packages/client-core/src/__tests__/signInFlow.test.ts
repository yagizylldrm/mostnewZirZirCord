import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIGNED_OUT_DURING_SIGN_IN, type SignInFlowDeps, type SignInFlowView, createSignInFlow } from '../signInFlow';

/** A controllable stand-in for the app: account state, the "ringing" hold, the ring sound and the screen's view. */
function rig(over: Partial<SignInFlowDeps> = {}) {
  const s = { signedIn: false, ringing: false, still: false, views: [] as SignInFlowView[], listeners: new Set<() => void>(), played: 0, stopped: 0, ringingLog: [] as boolean[] };
  const deps: SignInFlowDeps = {
    ringMs: 2000,
    isSignedIn: () => s.signedIn,
    subscribe: (l) => {
      s.listeners.add(l);
      return () => s.listeners.delete(l);
    },
    setRinging: (on) => {
      s.ringing = on;
      s.ringingLog.push(on);
    },
    still: () => s.still,
    playRing: () => {
      s.played++;
      return { stop: () => void s.stopped++ };
    },
    onChange: (v) => s.views.push(v),
    ...over,
  };
  const flow = createSignInFlow(deps);
  const last = () => s.views[s.views.length - 1];
  const authChanged = () => s.listeners.forEach((l) => l());
  return { s, flow, last, authChanged };
}

/** A sign-in request the test resolves by hand. */
function request() {
  let resolve!: (v: boolean) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<boolean>((res, rej) => ((resolve = res), (reject = rej)));
  let signal: AbortSignal | undefined;
  const run = (sig: AbortSignal) => ((signal = sig), promise);
  return { run, resolve, reject, signal: () => signal };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('sign-in flow', () => {
  it('holds the app, rings for ringMs, then opens it', async () => {
    const { s, flow, last } = rig();
    const req = request();
    const done = flow.submit(req.run);
    expect(last()).toEqual({ busy: true, connected: false, error: '' });
    expect(s.ringing).toBe(true);
    s.signedIn = true;
    req.resolve(true);
    await done;
    expect(last()).toEqual({ busy: true, connected: true, error: '' });
    expect(s.played).toBe(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(s.ringing).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.ringing).toBe(false);
    expect(last()).toEqual({ busy: false, connected: false, error: '' });
    expect(s.stopped).toBe(1); // the app opening ends the ring, also one that is still loading
    expect(s.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops a second submit made in the same tick (Enter twice, Enter and click)', async () => {
    const { flow } = rig();
    const run = vi.fn(() => new Promise<boolean>(() => {}));
    void flow.submit(run);
    void flow.submit(run);
    void flow.submit(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('shows the error, releases the app and allows a retry after a failed request', async () => {
    const { s, flow, last } = rig();
    await flow.submit(async () => {
      throw new Error('Wrong email or password');
    });
    expect(last()).toEqual({ busy: false, connected: false, error: 'Wrong email or password' });
    expect(s.ringing).toBe(false);
    expect(flow.active).toBe(false);
    s.signedIn = true;
    await flow.submit(async () => true);
    expect(last().connected).toBe(true);
  });

  it('goes straight in without ringing when animations are off', async () => {
    const { s, flow, last } = rig();
    s.still = true;
    s.signedIn = true;
    await flow.submit(async () => true);
    expect(s.played).toBe(0);
    expect(s.ringing).toBe(false);
    expect(last()).toEqual({ busy: false, connected: false, error: '' });
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('the ring sound', () => {
    it('failing to start does not strand the form: the phone rings silently and the app opens', async () => {
      const { s, flow, last } = rig({
        playRing: () => {
          throw new Error('audio blocked');
        },
      });
      s.signedIn = true;
      await flow.submit(async () => true);
      expect(last()).toEqual({ busy: true, connected: true, error: '' });
      await vi.advanceTimersByTimeAsync(2000);
      expect(s.ringing).toBe(false);
      expect(last()).toEqual({ busy: false, connected: false, error: '' });
    });

    it('is stopped when the app opens, so a ring still loading cannot start inside the app', async () => {
      const stop = vi.fn();
      const { s, flow } = rig({ playRing: () => ({ stop }) });
      s.signedIn = true;
      await flow.submit(async () => true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(stop).toHaveBeenCalledTimes(1);
    });
  });

  describe('the session is lost right after a successful login', () => {
    it('releases the form with an error instead of staying "Connected"', async () => {
      const { s, flow, last } = rig();
      s.signedIn = false; // the follow-up requests came back 401 and signed the user out again
      await flow.submit(async () => true);
      expect(last()).toEqual({ busy: false, connected: false, error: SIGNED_OUT_DURING_SIGN_IN });
      expect(s.ringing).toBe(false);
      expect(s.played).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      // and the user can try again
      s.signedIn = true;
      await flow.submit(async () => true);
      expect(last().connected).toBe(true);
    });

    it('while the phone rings: stops the ring and the timer at once', async () => {
      const { s, flow, last, authChanged } = rig();
      s.signedIn = true;
      await flow.submit(async () => true);
      expect(last().connected).toBe(true);
      s.signedIn = false;
      authChanged();
      expect(last()).toEqual({ busy: false, connected: false, error: SIGNED_OUT_DURING_SIGN_IN });
      expect(s.stopped).toBe(1);
      expect(s.ringing).toBe(false);
      expect(s.listeners.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('if it is noticed only when the ring ends, still refuses to open the app', async () => {
      const { s, flow, last } = rig();
      s.signedIn = true;
      await flow.submit(async () => true);
      s.signedIn = false; // no notification arrives
      await vi.advanceTimersByTimeAsync(2000);
      expect(last().error).toBe(SIGNED_OUT_DURING_SIGN_IN);
      expect(s.ringing).toBe(false);
    });
  });

  describe('Back while the request is in flight', () => {
    it('ignores the late answer: no ring, no timer, no hold on the app', async () => {
      const { s, flow, last } = rig();
      const req = request();
      const done = flow.submit(req.run);
      flow.cancel();
      expect(req.signal()?.aborted).toBe(true);
      expect(s.ringing).toBe(false);
      expect(last()).toEqual({ busy: false, connected: false, error: '' });
      s.signedIn = true; // the other account is still the active one
      req.resolve(true);
      await done;
      expect(s.played).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(s.ringing).toBe(false);
      expect(last().connected).toBe(false);
    });

    it('does not show an error when the cancelled request fails later', async () => {
      const { s, flow, last } = rig();
      const req = request();
      const done = flow.submit(req.run);
      flow.cancel();
      const before = s.views.length;
      req.reject(new Error('network down'));
      await done;
      expect(s.views.length).toBe(before);
      expect(last().error).toBe('');
    });

    it('treats a request the client discarded (false) as a plain cancel', async () => {
      const { s, flow, last } = rig();
      s.signedIn = true;
      await flow.submit(async () => false);
      expect(last()).toEqual({ busy: false, connected: false, error: '' });
      expect(s.ringing).toBe(false);
      expect(s.played).toBe(0);
    });
  });

  describe('cancelling while the phone rings (or the screen going away)', () => {
    it('clears the timer, silences the ring and releases the app', async () => {
      const { s, flow, last } = rig();
      s.signedIn = true;
      await flow.submit(async () => true);
      expect(vi.getTimerCount()).toBe(1);
      flow.cancel();
      expect(vi.getTimerCount()).toBe(0);
      expect(s.stopped).toBe(1);
      expect(s.ringing).toBe(false);
      expect(s.listeners.size).toBe(0);
      expect(last()).toEqual({ busy: false, connected: false, error: '' });
      await vi.advanceTimersByTimeAsync(5000); // nothing fires later
      expect(s.ringingLog.filter((x) => !x).length).toBe(1);
    });

    it('a stale timer from a cancelled attempt cannot release the next attempt', async () => {
      const { s, flow } = rig();
      s.signedIn = true;
      await flow.submit(async () => true);
      await vi.advanceTimersByTimeAsync(1500);
      flow.cancel();
      await flow.submit(async () => true); // second attempt rings from t=1500
      await vi.advanceTimersByTimeAsync(600); // the first attempt's timer would have fired here
      expect(s.ringing).toBe(true);
      await vi.advanceTimersByTimeAsync(1400);
      expect(s.ringing).toBe(false);
      expect(s.played).toBe(2);
    });

    it('a late answer from a cancelled attempt cannot disturb the next attempt', async () => {
      const { s, flow, last } = rig();
      const first = request();
      void flow.submit(first.run);
      flow.cancel();
      const second = request();
      const done = flow.submit(second.run);
      s.signedIn = true;
      first.resolve(true); // the cancelled attempt answers now, while the second is still in flight
      await vi.advanceTimersByTimeAsync(0);
      expect(s.played).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(last()).toEqual({ busy: true, connected: false, error: '' });
      second.resolve(true);
      await done;
      expect(s.played).toBe(1);
      expect(last().connected).toBe(true);
    });

    it('is a harmless no-op when nothing is going on', () => {
      const { s, flow } = rig();
      flow.cancel();
      expect(s.views.length).toBe(0);
      expect(s.ringingLog.length).toBe(0);
    });
  });
});
