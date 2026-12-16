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
  let active = 'alice';
  const api = c.api as unknown as Record<string, unknown>;
  Object.defineProperty(api, 'activeAccountId', { get: () => active, configurable: true });
  const stubs = {
    activate: vi.fn(async (u: { id: string }) => {
      active = u.id;
      accounts.push(u.id);
    }),
    switchTo: vi.fn(async (id: string) => ((active = id), true)),
    removeAccount: vi.fn(async () => {}),
    me: vi.fn(),
    rememberUser: vi.fn(async () => {}),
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
  it('a sign-in that starts while another is taking over is refused without a request', async () => {
    const { c, stubs } = signedInClient();
    const activation = deferred<undefined>();
    stubs.activate.mockReturnValue(activation.promise);
    stubs.login.mockResolvedValue(tokens('bob'));
    const first = c.login('b@example.com', 'secret-password');
    await vi.waitFor(() => expect(stubs.activate).toHaveBeenCalledTimes(1));
    expect(await c.login('c@example.com', 'secret-password')).toBe(false);
    expect(await c.guest('carol-guest')).toBe(false);
    expect(await c.register('carolc', 'c@example.com', 'secret-password')).toBe(false);
    expect(stubs.login).toHaveBeenCalledTimes(1); // no second request was made
    expect(stubs.guest).not.toHaveBeenCalled();
    expect(stubs.register).not.toHaveBeenCalled();
    activation.resolve(undefined);
    expect(await first).toBe(true);
  });

  it('a slower sign-in whose answer arrives after the first one finished is discarded, not applied on top', async () => {
    const { c, stubs, me } = signedInClient();
    const r1 = deferred<AuthResponse>();
    const r2 = deferred<AuthResponse>();
    stubs.login.mockReturnValueOnce(r1.promise).mockReturnValueOnce(r2.promise);
    c.beginAddAccount();
    const first = c.login('b@example.com', 'secret-password');
    const second = c.login('c@example.com', 'secret-password'); // both requests are in flight
    r1.resolve(tokens('bob'));
    expect(await first).toBe(true);
    r2.resolve(tokens('carol'));
    expect(await second).toBe(false);
    expect(me()).toBe('bob');
    expect(stubs.revoke).toHaveBeenCalledWith('refresh-carol');
    expect(stubs.activate).toHaveBeenCalledTimes(1);
  });

  it('only the first activates; an answer that arrives while it is taking over is discarded and its session revoked', async () => {
    const { c, stubs, me } = signedInClient();
    const activation = deferred<undefined>();
    stubs.activate.mockReturnValue(activation.promise);
    const r1 = deferred<AuthResponse>();
    const r2 = deferred<AuthResponse>();
    stubs.login.mockReturnValueOnce(r1.promise).mockReturnValueOnce(r2.promise);
    c.beginAddAccount();
    const first = c.login('b@example.com', 'secret-password');
    const second = c.login('c@example.com', 'secret-password'); // both requests are in flight
    r1.resolve(tokens('bob'));
    await vi.waitFor(() => expect(stubs.activate).toHaveBeenCalledTimes(1));
    r2.resolve(tokens('carol')); // arrives during bob's activation
    expect(await second).toBe(false);
    expect(stubs.revoke).toHaveBeenCalledWith('refresh-carol');
    expect(stubs.activate).toHaveBeenCalledTimes(1);
    activation.resolve(undefined);
    expect(await first).toBe(true);
    expect(me()).toBe('bob');
    c.beginAddAccount();
    expect(c.cancelAddAccount()).toBe(true); // nothing is committing any more
  });
});

describe('when activating the new account fails', () => {
  it('ends signed out with a clear state (no account on screen that does not match the credentials), and Back works', async () => {
    const { c, stubs } = signedInClient();
    stubs.activate.mockRejectedValue(new Error('secure storage refused the write'));
    stubs.login.mockResolvedValue(tokens('bob'));
    c.beginAddAccount();
    await expect(c.login('b@example.com', 'secret-password')).rejects.toThrow('secure storage refused the write');
    expect(c.state.me).toBeNull();
    expect(c.state.addingAccount).toBe(false);
    expect(stubs.removeAccount).toHaveBeenCalledWith('bob'); // the half-activated account is forgotten
    expect(stubs.revoke).toHaveBeenCalledWith('refresh-bob'); // and its session ended
    c.beginAddAccount();
    expect(c.cancelAddAccount()).toBe(true); // the commit guard was released
  });

  it('the screen is reset before the slow clean-up of the stored account finishes', async () => {
    const { c, stubs } = signedInClient();
    const cleanup = deferred<undefined>();
    stubs.removeAccount.mockReturnValue(cleanup.promise);
    stubs.activate.mockRejectedValue(new Error('secure storage refused the write'));
    stubs.login.mockResolvedValue(tokens('bob'));
    c.beginAddAccount();
    const attempt = c.login('b@example.com', 'secret-password');
    const failed = expect(attempt).rejects.toThrow();
    await vi.waitFor(() => expect(stubs.removeAccount).toHaveBeenCalled());
    expect(c.state.me).toBeNull(); // already signed out on screen while the write is still pending
    cleanup.resolve(undefined);
    await failed;
  });

  it('a switch to a saved account waits for the clean-up write instead of overlapping it', async () => {
    const { c, stubs } = signedInClient();
    const cleanup = deferred<undefined>();
    stubs.removeAccount.mockReturnValue(cleanup.promise);
    stubs.activate.mockRejectedValue(new Error('secure storage refused the write'));
    stubs.login.mockResolvedValue(tokens('bob'));
    stubs.me.mockResolvedValue(user('alice'));
    c.beginAddAccount();
    const failed = expect(c.login('b@example.com', 'secret-password')).rejects.toThrow();
    await vi.waitFor(() => expect(stubs.removeAccount).toHaveBeenCalled());
    const switching = c.switchAccount('alice');
    await new Promise((r) => setTimeout(r, 20));
    expect(stubs.switchTo).not.toHaveBeenCalled(); // still waiting for the storage write
    cleanup.resolve(undefined);
    await failed;
    await switching;
    expect(stubs.switchTo).toHaveBeenCalledWith('alice');
  });

  it('a sign-in still in flight when activation failed is discarded too', async () => {
    const { c, stubs, me } = signedInClient();
    const r1 = deferred<AuthResponse>();
    const r2 = deferred<AuthResponse>();
    stubs.activate.mockRejectedValue(new Error('secure storage refused the write'));
    stubs.login.mockReturnValueOnce(r1.promise).mockReturnValueOnce(r2.promise);
    c.beginAddAccount();
    const first = c.login('b@example.com', 'secret-password');
    const second = c.login('c@example.com', 'secret-password');
    r1.resolve(tokens('bob'));
    await expect(first).rejects.toThrow();
    r2.resolve(tokens('carol'));
    expect(await second).toBe(false);
    expect(stubs.activate).toHaveBeenCalledTimes(1);
    expect(stubs.revoke).toHaveBeenCalledWith('refresh-carol');
    expect(me()).toBeUndefined();
  });
});

describe('losing the session while the add-account screen is open', () => {
  it('closes the add-account state with it (Back has nothing left to cancel)', () => {
    const { c } = signedInClient();
    c.beginAddAccount();
    (c.api as unknown as { onAuthLost: () => void }).onAuthLost();
    expect(c.state.me).toBeNull();
    expect(c.state.addingAccount).toBe(false);
    expect(c.cancelAddAccount()).toBe(false);
  });
});

describe('switching account while a sign-in activates another', () => {
  it('a profile that finishes loading for the account that is no longer active is not shown', async () => {
    const { c, stubs, me } = signedInClient();
    const carolProfile = deferred<{ id: string }>();
    stubs.me.mockReturnValue(carolProfile.promise);
    stubs.login.mockResolvedValue(tokens('bob'));
    const switching = c.switchAccount('carol'); // waits for carol's /me
    await vi.waitFor(() => expect(stubs.me).toHaveBeenCalled());
    expect(await c.login('b@example.com', 'secret-password')).toBe(true); // bob becomes the active account meanwhile
    carolProfile.resolve(user('carol') as never);
    await switching;
    expect(me()).toBe('bob'); // the UI follows the account the credentials belong to
  });
});

describe('switching account: the profile is saved slowly while a sign-in activates another account', () => {
  it('the slow save does not put the old account on screen', async () => {
    const { c, stubs, me } = signedInClient();
    const saving = deferred<undefined>();
    stubs.me.mockResolvedValue(user('carol'));
    stubs.rememberUser.mockReturnValue(saving.promise);
    stubs.login.mockResolvedValue(tokens('bob'));
    const switching = c.switchAccount('carol');
    await vi.waitFor(() => expect(stubs.rememberUser).toHaveBeenCalled());
    expect(await c.login('b@example.com', 'secret-password')).toBe(true);
    saving.resolve(undefined);
    await switching;
    expect(me()).toBe('bob');
  });
});

describe('startup of a device that still has the single-account storage', () => {
  it('shows the account once saving the profile has assigned its id', async () => {
    const { c, stubs, me } = signedInClient();
    c.store.setState({ me: null } as never);
    let active: string | null = null;
    Object.defineProperty(c.api, 'activeAccountId', { get: () => active, configurable: true });
    stubs.me.mockResolvedValue(user('legacy'));
    stubs.rememberUser.mockImplementation(async () => void (active = 'legacy'));
    await (c as unknown as { loadCurrentAccount(): Promise<void> }).loadCurrentAccount();
    expect(me()).toBe('legacy');
  });
});

describe('first sign-in (nobody signed in)', () => {
  it('signs in normally, and nothing is left committing afterwards', async () => {
    const { c, stubs, me } = signedInClient();
    c.store.setState({ me: null } as never);
    stubs.login.mockResolvedValue(tokens('bob'));
    expect(await c.login('b@example.com', 'secret-password')).toBe(true);
    expect(me()).toBe('bob');
    expect(c.cancelAddAccount()).toBe(false); // not adding: nothing to cancel
    c.beginAddAccount();
    expect(c.cancelAddAccount()).toBe(true);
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
