import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../src/lib/db';
import { redis } from '../src/lib/redis';
import { hashDevice } from '../src/auth/tokens';
import { roomService } from '../src/voice/livekit';
import { Client, startServer, validName } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
const mk = (deviceId?: string) => {
  const c = new Client(base, deviceId);
  clients.push(c);
  return c;
};

beforeAll(async () => {
  ({ app, base } = await startServer());
});
afterAll(async () => {
  clients.forEach((c) => c.close());
  await app.close();
});

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function registered(name: string) {
  const c = mk();
  const email = `${randomUUID()}@test.local`;
  const r = await c.req('POST', '/auth/register', { displayName: validName(name), email, password: 'password123', deviceId: c.deviceId });
  expect(r.status).toBe(200);
  Object.assign(c, { token: r.body.accessToken, refreshToken: r.body.refreshToken, userId: r.body.user.id });
  return Object.assign(c, { email });
}

/** A second device of the same registered account. */
async function loginAs(email: string, password = 'password123') {
  const c = mk();
  const r = await c.req('POST', '/auth/login', { email, password, deviceId: c.deviceId });
  expect(r.status).toBe(200);
  Object.assign(c, { token: r.body.accessToken, refreshToken: r.body.refreshToken, userId: r.body.user.id });
  return c;
}

const refresh = (c: Client, refreshToken = c.refreshToken, deviceId = c.deviceId) => c.req('POST', '/auth/refresh', { refreshToken, deviceId });

describe('refresh token families', () => {
  it('a spent token replayed from another device revokes the whole family', async () => {
    const c = await registered('Victim');
    const stolen = c.refreshToken;
    const first = await refresh(c);
    expect(first.status).toBe(200);
    const current = first.body.refreshToken as string;

    const thief = mk();
    expect((await refresh(thief, stolen, thief.deviceId)).status).toBe(401);
    expect((await refresh(c, current)).status).toBe(401); // the owner's chain died with it
  });

  it('a spent token from the same device (an older tab, a parallel request) is refused without signing the device out', async () => {
    const c = await registered('TwoTabs');
    const old = c.refreshToken;
    const first = await refresh(c);
    expect(first.status).toBe(200);
    expect((await refresh(c, old)).status).toBe(401); // the stale tab
    await prisma.spentRefreshToken.updateMany({ where: { userId: c.userId }, data: { usedAt: new Date(Date.now() - 3600_000) } });
    expect((await refresh(c, old)).status).toBe(401); // even much later
    expect((await refresh(c, first.body.refreshToken)).status).toBe(200); // the current pair keeps working
  });

  it('parallel refreshes with one token: exactly one wins, the family survives', async () => {
    const c = await registered('Parallel');
    const results = await Promise.all([refresh(c), refresh(c), refresh(c)]);
    const winners = results.filter((r) => r.status === 200);
    expect(winners.length).toBe(1);
    expect((await refresh(c, winners[0].body.refreshToken)).status).toBe(200);
  });

  it('only the leaked family is revoked; other devices stay signed in', async () => {
    const a = await registered('Multi');
    const b = await loginAs(a.email);
    const stolen = a.refreshToken;
    expect((await refresh(a)).status).toBe(200);
    expect((await refresh(mk(), stolen, 'dev-thief-0001')).status).toBe(401);
    expect((await refresh(b)).status).toBe(200);
  });

  it('a live refresh token presented with another device id revokes its family', async () => {
    const c = await registered('DeviceBound');
    expect((await refresh(mk(), c.refreshToken, 'dev-other-0001')).status).toBe(401);
    expect((await refresh(c)).status).toBe(401);
  });

  it('logout revokes the family', async () => {
    const c = await registered('Logout');
    const first = await refresh(c);
    expect((await c.req('POST', '/auth/logout', { refreshToken: first.body.refreshToken })).status).toBe(200);
    expect((await refresh(c, first.body.refreshToken)).status).toBe(401);
  });
});

describe('rolling back to the previous server version', () => {
  it('rows inserted without a family (as the old code does) get their own family', async () => {
    const c = await registered('OldServer');
    const hash = sha256(`old-server-${randomUUID()}`);
    await prisma.$executeRaw`INSERT INTO "RefreshToken" ("id", "userId", "deviceHash", "tokenHash", "expiresAt", "createdAt")
      VALUES (gen_random_uuid(), ${c.userId}::uuid, 'dev-hash', ${hash}, NOW() + interval '1 day', NOW())`;
    const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hash } });
    expect(row?.familyId).toMatch(/^[0-9a-f-]{36}$/);
    const others = await prisma.refreshToken.count({ where: { familyId: row!.familyId } });
    expect(others).toBe(1);
  });

  it('a spent token is no longer in RefreshToken, so the old code (which knows no "spent" state) would refuse it', async () => {
    const c = await registered('Rollback');
    const spent = c.refreshToken;
    expect((await refresh(c)).status).toBe(200);
    expect(await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(spent) } })).toBeNull();
    expect(await prisma.spentRefreshToken.findUnique({ where: { tokenHash: sha256(spent) } })).not.toBeNull();
  });
});

describe('password change', () => {
  it('needs the current password', async () => {
    const c = await registered('PwWrong');
    const r = await c.req('POST', '/me/password', { currentPassword: 'not-it-at-all', newPassword: 'brand-new-pass' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('wrong_password');
  });

  it('guests have no password to change', async () => {
    const g = await mk().guest('PwGuest');
    expect((await g.req('POST', '/me/password', { currentPassword: 'whatever1', newPassword: 'brand-new-pass' })).status).toBe(400);
  });

  it('changes the password, signs out every other device at once and keeps this one', async () => {
    const a = await registered('PwChange');
    const other = await loginAs(a.email);
    expect((await other.req('GET', '/me')).status).toBe(200); // warms the auth cache for this user
    await other.connect();
    const disconnected = new Promise<void>((res) => other.socket!.once('disconnect', () => res()));

    const r = await a.req('POST', '/me/password', { currentPassword: 'password123', newPassword: 'brand-new-pass' });
    expect(r.status).toBe(200);

    // Other device: refresh token gone, the cached access token refused right away, socket kicked.
    expect((await refresh(other)).status).toBe(401);
    expect((await other.req('GET', '/me')).status).toBe(401);
    await disconnected;
    // Reconnecting with the revoked access token is refused too.
    await expect(other.connect()).rejects.toThrow();

    // This device keeps working with the new tokens.
    Object.assign(a, { token: r.body.accessToken, refreshToken: r.body.refreshToken });
    expect((await a.req('GET', '/me')).status).toBe(200);
    expect((await refresh(a)).status).toBe(200);

    const fresh = mk();
    expect((await fresh.req('POST', '/auth/login', { email: a.email, password: 'password123', deviceId: fresh.deviceId })).status).toBe(401);
    expect((await mk().req('POST', '/auth/login', { email: a.email, password: 'brand-new-pass', deviceId: 'dev-fresh-002' })).status).toBe(200);
  });
});

describe('sign out other devices', () => {
  it('revokes every other device but keeps this one signed in', async () => {
    const a = await registered('LogoutOthers');
    const other = await loginAs(a.email);
    const r = await a.req('POST', '/auth/logout-others');
    expect(r.status).toBe(200);
    expect((await refresh(other)).status).toBe(401);
    expect((await other.req('GET', '/me')).status).toBe(401);
    Object.assign(a, { token: r.body.accessToken, refreshToken: r.body.refreshToken });
    expect((await a.req('GET', '/me')).status).toBe(200);
    expect((await refresh(a)).status).toBe(200);
  });

  it('forgets the other devices as known devices (they hit the per-email ceiling again)', async () => {
    const a = await registered('ForgetDevices');
    const other = await loginAs(a.email);
    expect((await a.req('POST', '/auth/logout-others')).status).toBe(200);
    await redis.set(`loginfail:${a.email}`, 1000, 'EX', 60);
    const again = mk(other.deviceId);
    expect((await again.req('POST', '/auth/login', { email: a.email, password: 'password123', deviceId: other.deviceId })).status).toBe(429);
    const me = mk(a.deviceId); // the device that stayed is still known
    expect((await me.req('POST', '/auth/login', { email: a.email, password: 'password123', deviceId: a.deviceId })).status).toBe(200);
  });
});

/** Holds the user's auth lock (the same row lock the server takes) until released. */
async function holdAuthLock(userId: string) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => (locked = r));
  const done = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`;
      locked();
      await released;
    },
    { timeout: 30_000 },
  );
  await isLocked;
  return async () => {
    release();
    await done;
  };
}

/** Waits until `n` database sessions are waiting for a lock (requests queued behind holdAuthLock). */
async function waitForLockWaiters(n: number) {
  for (let i = 0; i < 300; i++) {
    const r = await prisma.$queryRaw<{ c: bigint }[]>`SELECT count(*)::bigint AS c FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`;
    if (Number(r[0].c) >= n) return;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error(`expected ${n} queued requests`);
}

describe('races with revocation (ordered with the auth lock)', () => {
  it('a refresh queued before "sign out other devices" cannot hand out a surviving token', async () => {
    const a = await registered('RaceRotate');
    const other = await loginAs(a.email);
    const release = await holdAuthLock(a.userId);
    const rotating = refresh(other);
    await waitForLockWaiters(1);
    const revoking = a.req('POST', '/auth/logout-others');
    await waitForLockWaiters(2);
    await release();
    const [rot, rev] = await Promise.all([rotating, revoking]);
    expect(rot.status).toBe(200); // it went first
    expect(rev.status).toBe(200);
    expect((await refresh(other, rot.body.refreshToken)).status).toBe(401);
    expect((await other.req('GET', '/me', undefined)).status).toBe(401);
  });

  it('a revoked device queued behind a password change cannot then sign the owner out and take over', async () => {
    const owner = await registered('Owner');
    const stolen = await loginAs(owner.email);
    const release = await holdAuthLock(owner.userId);
    const change = owner.req('POST', '/me/password', { currentPassword: 'password123', newPassword: 'brand-new-pass' });
    await waitForLockWaiters(1);
    const takeover = stolen.req('POST', '/auth/logout-others');
    await waitForLockWaiters(2);
    await release();
    const [c, t] = await Promise.all([change, takeover]);
    expect(c.status).toBe(200);
    expect(t.status).toBe(401);
    Object.assign(owner, { token: c.body.accessToken, refreshToken: c.body.refreshToken });
    expect((await owner.req('GET', '/me')).status).toBe(200);
    expect((await refresh(owner)).status).toBe(200);
  });

  it('a token presented from another device while its rotation is queued still revokes the family', async () => {
    const c = await registered('RaceReplay');
    const token = c.refreshToken;
    const release = await holdAuthLock(c.userId);
    const legit = refresh(c);
    await waitForLockWaiters(1);
    const thief = refresh(mk(), token, 'dev-thief-race');
    await waitForLockWaiters(2);
    await release();
    const [l, t] = await Promise.all([legit, thief]);
    expect(l.status).toBe(200);
    expect(t.status).toBe(401);
    expect((await refresh(c, l.body.refreshToken)).status).toBe(401); // the family is gone
  });

  it('a push registration queued behind a revocation is refused', async () => {
    const a = await registered('RacePush');
    const other = await loginAs(a.email);
    const release = await holdAuthLock(a.userId);
    const revoking = a.req('POST', '/auth/logout-others');
    await waitForLockWaiters(1);
    const registering = other.req('POST', '/push/devices', { platform: 'android', token: 'fcm-token-of-the-other-device' });
    await waitForLockWaiters(2);
    await release();
    const [rev, reg] = await Promise.all([revoking, registering]);
    expect(rev.status).toBe(200);
    expect(reg.status).toBe(401);
    expect(await prisma.pushDevice.count({ where: { userId: a.userId } })).toBe(0);
  });

  it('a login checked against the old password cannot finish after the password changed', async () => {
    const a = await registered('RaceLogin');
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let reachedGate!: () => void;
    const atGate = new Promise<void>((r) => (reachedGate = r));
    const real = prisma.user.findUnique.bind(prisma.user);
    const spy = vi.spyOn(prisma.user, 'findUnique').mockImplementation((async (args: any) => {
      const result = await real(args);
      if (args?.where?.email === a.email) {
        reachedGate(); // the login read the old hash
        await gate;
      }
      return result;
    }) as any);
    let login!: Promise<{ status: number }>;
    try {
      const attacker = mk();
      login = attacker.req('POST', '/auth/login', { email: a.email, password: 'password123', deviceId: attacker.deviceId });
      await atGate;
      spy.mockRestore();
      expect((await a.req('POST', '/me/password', { currentPassword: 'password123', newPassword: 'brand-new-pass' })).status).toBe(200);
    } finally {
      spy.mockRestore();
      open();
    }
    expect((await login).status).toBe(401);
  });
});

describe('revocation side effects', () => {
  it("removes other devices' push registrations and keeps this device's", async () => {
    const a = await registered('PushRevoke');
    const other = await loginAs(a.email);
    await prisma.pushDevice.createMany({
      data: [
        { userId: a.userId, deviceHash: hashDevice(a.deviceId), platform: 'web', token: '{"endpoint":"https://push.example/me"}' },
        { userId: a.userId, deviceHash: hashDevice(other.deviceId), platform: 'web', token: '{"endpoint":"https://push.example/other"}' },
      ],
    });
    expect((await a.req('POST', '/auth/logout-others')).status).toBe(200);
    const left = await prisma.pushDevice.findMany({ where: { userId: a.userId } });
    expect(left.map((d) => d.token)).toEqual(['{"endpoint":"https://push.example/me"}']);
  });

  it('ends the account voice connections on both endpoints', async () => {
    const a = await registered('VoiceRevoke');
    const s = (await a.req('POST', '/sessions', { name: 'Voice' })).body.session;
    const spy = vi.spyOn(roomService, 'removeParticipant').mockResolvedValue(undefined as never);
    try {
      const r = await a.req('POST', '/auth/logout-others');
      expect(r.status).toBe(200);
      expect(spy.mock.calls.some(([room, identity]) => String(room).startsWith(`s_${s.id}_c_`) && identity === a.userId)).toBe(true);
      spy.mockClear();
      Object.assign(a, { token: r.body.accessToken, refreshToken: r.body.refreshToken }); // the old pair was revoked too
      expect((await a.req('POST', '/me/password', { currentPassword: 'password123', newPassword: 'brand-new-pass' })).status).toBe(200);
      expect(spy.mock.calls.some(([, identity]) => identity === a.userId)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('a failed revocation changes nothing (no new password, other devices still signed in)', async () => {
    const a = await registered('TxFail');
    const other = await loginAs(a.email);
    const spy = vi.spyOn(prisma.pushDevice, 'deleteMany');
    const realTx = prisma.$transaction.bind(prisma);
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation(((fn: any, opts: any) =>
      typeof fn === 'function'
        ? realTx(async (tx: any) => {
            const out = await fn(tx);
            throw new Error('simulated commit failure');
            return out;
          }, opts)
        : realTx(fn, opts)) as any);
    try {
      expect((await a.req('POST', '/me/password', { currentPassword: 'password123', newPassword: 'brand-new-pass' })).status).toBe(500);
    } finally {
      txSpy.mockRestore();
      spy.mockRestore();
    }
    expect((await a.req('GET', '/me')).status).toBe(200); // its access token isn't refused after the rollback
    expect((await other.req('GET', '/me')).status).toBe(200);
    expect((await refresh(other)).status).toBe(200); // still signed in
    expect((await mk().req('POST', '/auth/login', { email: a.email, password: 'password123', deviceId: 'dev-txfail-01' })).status).toBe(200);
  });

  it('logging out with a token another tab already rotated still revokes the family', async () => {
    const c = await registered('StaleLogout');
    const stale = c.refreshToken;
    const first = await refresh(c);
    expect((await c.req('POST', '/auth/logout', { refreshToken: stale })).status).toBe(200);
    expect((await refresh(c, first.body.refreshToken)).status).toBe(401);
  });
});
