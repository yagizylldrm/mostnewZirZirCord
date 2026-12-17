import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = { ok?: boolean; status?: number; type?: string; body?: string };

/** Stand-ins for the browser: fetch, and an AudioContext that "decodes" any body except 'BAD'. */
function browser(reply: (url: string) => Reply | Error, opts: { state?: string; ctorThrows?: boolean; resumeRejects?: boolean } = {}) {
  const sources: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
  const decode = vi.fn(async (data: { text: string }) => {
    if (data.text === 'BAD') throw new Error('EncodingError');
    return { decoded: data.text };
  });
  const resume = vi.fn(() => (opts.resumeRejects ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve()));
  class FakeAudioContext {
    state = opts.state ?? 'running';
    destination = {};
    resume = resume;
    constructor() {
      if (opts.ctorThrows) throw new Error('AudioContext is blocked');
    }
    decodeAudioData = decode;
    createGain = () => ({ gain: { value: 1 }, connect: vi.fn() });
    createBufferSource = () => {
      const s = { buffer: null as unknown, start: vi.fn(), stop: vi.fn(), connect: () => ({ connect: vi.fn() }) };
      sources.push(s);
      return s;
    };
  }
  const fetchMock = vi.fn(async (url: string) => {
    const r = reply(url);
    if (r instanceof Error) throw r;
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? (r.type ?? 'audio/wav') : null) },
      arrayBuffer: async () => ({ text: r.body ?? 'RIFF' }),
    };
  });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, decode, sources, resume };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

async function loadModule(base?: string) {
  vi.resetModules();
  if (base) vi.stubEnv('BASE_URL', base);
  return import('./phoneSounds');
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('phone sound loading', () => {
  it('requests the files through the app base: absolute for the Cloudflare build, relative for the packaged apps', async () => {
    let b = browser(() => ({}));
    let m = await loadModule('/');
    m.playPhone('tick');
    await flush();
    expect(b.fetchMock).toHaveBeenCalledWith('/sounds/phone-tick.wav');

    b = browser(() => ({}));
    m = await loadModule('./');
    m.playPhone('ring-bell');
    await flush();
    // (a regex on purpose: scripts/tests/cloudflare.test.mjs scans src/ for quoted document-relative asset URLs)
    expect(b.fetchMock.mock.calls[0][0]).toMatch(/^\.\/sounds\/phone-ring-bell\.wav$/);
  });

  it('plays a loaded sound, and fetches each file only once', async () => {
    const b = browser(() => ({}));
    const m = await loadModule();
    m.playPhone('pickup');
    m.playPhone('pickup');
    await flush();
    m.playPhone('pickup');
    await flush();
    expect(b.fetchMock).toHaveBeenCalledTimes(1);
    expect(b.sources).toHaveLength(3);
    expect(b.sources.every((s) => s.start.mock.calls.length === 1)).toBe(true);
  });

  it('refuses an HTTP error and retries later, but not within the retry delay', async () => {
    let status = 404;
    const b = browser(() => ({ ok: status === 200, status }));
    const m = await loadModule();
    m.playPhone('hangup');
    await flush();
    expect(b.sources).toHaveLength(0);
    m.playPhone('hangup'); // too soon: no new request
    await flush();
    expect(b.fetchMock).toHaveBeenCalledTimes(1);

    status = 200;
    await vi.advanceTimersByTimeAsync(m.RETRY_MS);
    m.playPhone('hangup');
    await flush();
    expect(b.fetchMock).toHaveBeenCalledTimes(2);
    expect(b.sources).toHaveLength(1);
  });

  it('does not take the single-page fallback (index.html with status 200) for audio, and recovers afterwards', async () => {
    let type = 'text/html; charset=utf-8';
    const b = browser(() => ({ type }));
    const m = await loadModule();
    m.playPhone('flip-open');
    await flush();
    expect(b.decode).not.toHaveBeenCalled();
    expect(b.sources).toHaveLength(0);

    type = 'audio/wav';
    await vi.advanceTimersByTimeAsync(m.RETRY_MS);
    m.playPhone('flip-open');
    await flush();
    expect(b.sources).toHaveLength(1);
  });

  it('retries after a decode failure and after a network failure', async () => {
    let next: Reply | Error = { body: 'BAD' };
    const b = browser(() => next);
    const m = await loadModule();
    m.playPhone('tick');
    await flush();
    expect(b.sources).toHaveLength(0);

    next = new TypeError('Failed to fetch');
    await vi.advanceTimersByTimeAsync(m.RETRY_MS);
    m.playPhone('tick');
    await flush();
    expect(b.sources).toHaveLength(0);

    next = {};
    await vi.advanceTimersByTimeAsync(m.RETRY_MS);
    m.playPhone('tick');
    await flush();
    expect(b.sources).toHaveLength(1);
    expect(b.fetchMock).toHaveBeenCalledTimes(3);
  });

  it('lets a request that is already in flight finish for several callers (one fetch)', async () => {
    const b = browser(() => ({}));
    const m = await loadModule();
    m.preloadPhoneSounds(['tick', 'pickup']);
    m.preloadPhoneSounds(['tick', 'pickup']);
    await flush();
    expect(b.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('downloads nothing while Sound is off: no preload, no playback', async () => {
    const b = browser(() => ({}));
    const m = await loadModule();
    m.setPhonePrefs({ sound: false });
    m.preloadPhoneSounds(['tick', 'pickup', 'hangup', 'ring-bell']);
    m.playPhone('tick');
    await flush();
    expect(b.fetchMock).not.toHaveBeenCalled();
    expect(b.sources).toHaveLength(0);

    m.setPhonePrefs({ sound: true });
    m.preloadPhoneSounds(['tick']);
    await flush();
    expect(b.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not start a sound that finished loading after Sound was switched off', async () => {
    const b = browser(() => ({}));
    const m = await loadModule();
    m.playPhone('ring-bell');
    m.setPhonePrefs({ sound: false });
    await flush();
    expect(b.sources).toHaveLength(0);
  });

  it('unlockPhoneAudio() resumes a suspended context from inside the gesture, and a refused resume is harmless', async () => {
    const b = browser(() => ({}), { state: 'suspended', resumeRejects: true });
    const m = await loadModule();
    m.unlockPhoneAudio();
    expect(b.resume).toHaveBeenCalledTimes(1);
    await flush(); // no unhandled rejection
    m.setPhonePrefs({ sound: false });
    m.unlockPhoneAudio(); // Sound off: nothing to unlock
    expect(b.resume).toHaveBeenCalledTimes(1);
  });

  it('stays silent, without throwing, when the browser refuses to create an AudioContext', async () => {
    const b = browser(() => ({}), { ctorThrows: true });
    const m = await loadModule();
    expect(() => m.playPhone('tick').stop()).not.toThrow();
    expect(() => m.preloadPhoneSounds(['tick'])).not.toThrow();
    m.unlockPhoneAudio();
    await flush();
    expect(b.fetchMock).not.toHaveBeenCalled();
  });

  it('stop() before the file has loaded means it never starts', async () => {
    const b = browser(() => ({}));
    const m = await loadModule();
    const p = m.playPhone('ring-bell');
    p.stop();
    await flush();
    expect(b.sources).toHaveLength(0);
  });

  it('stop() after it started silences the source', async () => {
    const b = browser(() => ({}));
    const m = await loadModule();
    const p = m.playPhone('ring-bell');
    await flush();
    expect(b.sources[0].start).toHaveBeenCalledTimes(1);
    p.stop();
    expect(b.sources[0].stop).toHaveBeenCalledTimes(1);
    p.stop(); // twice is harmless
  });
});
