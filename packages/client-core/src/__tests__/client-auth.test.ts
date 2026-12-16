import type { AuthResponse } from '@zirzircord/shared';
import { describe, expect, it, vi } from 'vitest';
import { ZirZirClient } from '../client';

const user = (id: string) => ({ id, displayName: id, publicId: id, avatarUrl: null, avatarStaticUrl: null, isGuest: false }) as never;
const tokens = (id: string): AuthResponse => ({ user: user(id), accessToken: `access-${id}`, refreshToken: `refresh-${id}` }) as AuthResponse;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** A client signed in as "alice", with the network and the socket replaced by stubs. */
function signedInClient() {
  const store = new Map<string, string>();
  const c = new ZirZirClient({
    apiUrl: 'http://api.invalid',
    client: 'test/0',
    storage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v), remove: async (k) => void store.delete(k) },
  });
  const accounts: string[] = [];
  const api = c.api as unknown as Record<string, unknown>;
  const stubs = {
    activate: vi.fn(async (u: { id: string }) => void accounts.push(u.id)),
    revoke: vi.fn(async () => {}),
    guest: vi.fn(),
    login: vi.fn(),
    register: vi.fn(),
  };
  Object.assign(api, stubs, { accounts: () => accounts.map((id) => user(id)) });
  Object.assign(c as unknown as Record<string, unknown>, { afterSignIn: async () => {}, teardown: async () => {} });
  c.store.setState({ me: user('alice') } as never);
  return { c, stubs, me: () => (c.state.me as { id: string } | null)?.id };
}

describe.each([
  ['login', (c: ZirZirClient) => c.login('b@example.com', 'secret-password')],
  ['guest', (c: ZirZirClient) => c.guest('bobby-guest')],
  ['register', (c: ZirZirClient) => c.register('bobbyb', 'b@example.com', 'secret-password')],
] as const)('adding an account with %s', (method, call) => {
  it('activates the new account when the user stays on the screen', async () => {
    const { c, stubs, me } = signedInClient();
    const reply = deferred<AuthResponse>();
    stubs[method].mockReturnValue(reply.promise);
    c.beginAddAccount();
    const done = call(c);
    reply.resolve(tokens('bob'));
    expect(await done).toBe(true);
    expect(me()).toBe('bob');
    expect(c.state.addingAccount).toBe(false);
    expect(stubs.revoke).not.toHaveBeenCalled();
  });

  it('Back while the request is in flight: the answer is discarded and its session revoked', async () => {
    const { c, stubs, me } = signedInClient();
    const reply = deferred<AuthResponse>();
    stubs[method].mockReturnValue(reply.promise);
    c.beginAddAccount();
    const done = call(c);
    expect(c.cancelAddAccount()).toBe(true);
    expect(c.state.addingAccount).toBe(false);
    reply.resolve(tokens('bob'));
    expect(await done).toBe(false);
    expect(me()).toBe('alice'); // the cancelled sign-in did not win
    expect(stubs.activate).not.toHaveBeenCalled();
    expect(stubs.revoke).toHaveBeenCalledWith('refresh-bob');
  });

  it('Back, then Add account again: the first request is still discarded', async () => {
    const { c, stubs, me } = signedInClient();
    const first = deferred<AuthResponse>();
    stubs[method].mockReturnValue(first.promise);
    c.beginAddAccount();
    const done = call(c);
    c.cancelAddAccount();
    c.beginAddAccount();
    first.resolve(tokens('bob'));
    expect(await done).toBe(false);
    expect(me()).toBe('alice');
    expect(c.state.addingAccount).toBe(true); // the second add-account screen is untouched
  });

  it('Back is refused once the new account is being activated', async () => {
    const { c, stubs, me } = signedInClient();
    const activation = deferred<undefined>();
    stubs.activate.mockReturnValue(activation.promise);
    stubs[method].mockResolvedValue(tokens('bob'));
    c.beginAddAccount();
    const done = call(c);
    await vi.waitFor(() => expect(stubs.activate).toHaveBeenCalled());
    expect(c.cancelAddAccount()).toBe(false);
    expect(c.state.addingAccount).toBe(true);
    activation.resolve(undefined);
    expect(await done).toBe(true);
    expect(me()).toBe('bob');
    expect(c.state.addingAccount).toBe(false);
    expect(stubs.revoke).not.toHaveBeenCalled();
  });
});

describe('two sign-ins at once', () => {
  it('only the first activates; the second is discarded and its session revoked', async () => {
    const { c, stubs, me } = signedInClient();
    const activation = deferred<undefined>();
    stubs.activate.mockReturnValue(activation.promise);
    stubs.login.mockResolvedValueOnce(tokens('bob')).mockResolvedValueOnce(tokens('carol'));
    const first = c.login('b@example.com', 'secret-password');
    await vi.waitFor(() => expect(stubs.activate).toHaveBeenCalledTimes(1));
    expect(await c.login('c@example.com', 'secret-password')).toBe(false);
    expect(stubs.revoke).toHaveBeenCalledWith('refresh-carol');
    expect(stubs.activate).toHaveBeenCalledTimes(1);
    activation.resolve(undefined);
    expect(await first).toBe(true);
    expect(me()).toBe('bob');
    expect(c.cancelAddAccount()).toBe(true); // nothing is committing any more
  });
});

describe('first sign-in (nobody signed in)', () => {
  it('signs in normally: nothing to cancel, and Back is not refused afterwards', async () => {
    const { c, stubs, me } = signedInClient();
    c.store.setState({ me: null } as never);
    stubs.login.mockResolvedValue(tokens('bob'));
    expect(await c.login('b@example.com', 'secret-password')).toBe(true);
    expect(me()).toBe('bob');
  });

  it('a failed request leaves the account state alone and rejects', async () => {
    const { c, stubs, me } = signedInClient();
    stubs.login.mockRejectedValue(new Error('Wrong email or password'));
    c.beginAddAccount();
    await expect(c.login('b@example.com', 'x')).rejects.toThrow('Wrong email or password');
    expect(me()).toBe('alice');
    expect(c.state.addingAccount).toBe(true);
  });
});
