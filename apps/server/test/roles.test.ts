import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Client, startServer } from './helpers';

let app: FastifyInstance;
let base: string;
const clients: Client[] = [];
const mk = () => {
  const c = new Client(base);
  clients.push(c);
  return c;
};
beforeAll(async () => ({ app, base } = await startServer()));
afterAll(async () => {
  clients.forEach((c) => c.close());
  await app.close();
});

async function setup() {
  const owner = await (await mk().guest('RoleOwner')).connect();
  const helper = await (await mk().guest('Helperr')).connect();
  const member = await (await mk().guest('Memberr')).connect();
  const s = (await owner.req('POST', '/sessions', { name: 'Roles' })).body.session;
  const snap = await owner.enter(s.id);
  for (const c of [helper, member]) {
    await c.req('POST', '/sessions/join', { code: s.code });
    await c.enter(s.id);
  }
  return { owner, helper, member, s, text: snap.channels.find((c) => c.type === 'TEXT')! };
}

describe('custom roles', () => {
  it('only the owner creates, edits, orders and assigns roles; everyone sees them live', async () => {
    const { owner, helper, member, s } = await setup();
    expect((await helper.req('POST', `/sessions/${s.id}/roles`, { name: 'Sneaky' })).status).toBe(403);

    const r = await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Helper', color: '#2ecc71', permissions: ['message.deleteAny', 'session.timeout'] });
    expect(r.status).toBe(200);
    const live = await member.waitFor('roles:updated', (p) => p.roles.some((x: any) => x.name === 'Helper'));
    expect(live.roles[0]).toMatchObject({ name: 'Helper', color: '#2ecc71', permissions: ['message.deleteAny', 'session.timeout'] });

    // Owner-only permissions can't be put on a role.
    expect((await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Bad', permissions: ['session.delete'] })).status).toBe(400);
    expect((await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Bad', color: 'red' })).status).toBe(400);

    const vip = (await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'VIP', permissions: ['message.mentionEveryone'] })).body.role;
    // New roles go to the bottom.
    const list = (await member.req('GET', `/sessions/${s.id}/roles`)).body.roles.map((x: any) => x.name);
    expect(list).toEqual(['Helper', 'VIP']);
    const ordered = await owner.req('PUT', `/sessions/${s.id}/roles/order`, { roleIds: [vip.id, r.body.role.id] });
    expect(ordered.body.roles.map((x: any) => x.name)).toEqual(['VIP', 'Helper']);
    expect((await owner.req('PUT', `/sessions/${s.id}/roles/order`, { roleIds: [vip.id] })).status).toBe(400);

    expect((await helper.req('PUT', `/sessions/${s.id}/members/${helper.userId}/roles`, { roleIds: [r.body.role.id] })).status).toBe(403);
    const assigned = await owner.req('PUT', `/sessions/${s.id}/members/${helper.userId}/roles`, { roleIds: [r.body.role.id] });
    expect(assigned.body.member.roleIds).toEqual([r.body.role.id]);
    const up = await member.waitFor('member:upsert', (p) => p.member.user.id === helper.userId && p.member.roleIds.length === 1);
    expect(up.member.roleIds).toEqual([r.body.role.id]);

    // A late joiner gets roles and roleIds in the snapshot.
    const late = await (await mk().guest('Latecomer')).connect();
    await late.req('POST', '/sessions/join', { code: s.code });
    const snap = await late.enter(s.id);
    expect(snap.roles.map((x) => x.name)).toEqual(['VIP', 'Helper']);
    expect(snap.members.find((m) => m.user.id === helper.userId)!.roleIds).toEqual([r.body.role.id]);
  });

  it('role permissions work, and stop when the role is removed or deleted', async () => {
    const { owner, helper, member, s, text } = await setup();
    const role = (await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Cleaner', permissions: ['message.deleteAny', 'session.timeout'] })).body.role;
    const msg = (await member.req('POST', `/channels/${text.id}/messages`, { content: 'delete me' })).body.message;
    expect((await helper.req('DELETE', `/messages/${msg.id}`)).status).toBe(403);
    await owner.req('PUT', `/sessions/${s.id}/members/${helper.userId}/roles`, { roleIds: [role.id] });
    expect((await helper.req('DELETE', `/messages/${msg.id}`)).status).toBe(200);
    // Timeout permission + outranks a plain member.
    expect((await helper.req('POST', `/sessions/${s.id}/members/${member.userId}/timeout`, { minutes: 1 })).status).toBe(200);
    // …but not the owner, and no permission it wasn't given.
    expect((await helper.req('POST', `/sessions/${s.id}/members/${owner.userId}/timeout`, { minutes: 1 })).status).toBe(403);
    expect((await helper.req('POST', `/sessions/${s.id}/kick/${member.userId}`)).status).toBe(403);

    await owner.req('DELETE', `/roles/${role.id}`);
    const msg2 = (await owner.req('POST', `/channels/${text.id}/messages`, { content: 'mine' })).body.message;
    expect((await helper.req('DELETE', `/messages/${msg2.id}`)).status).toBe(403);
  });

  it('a lower role cannot act on a higher one; @everyone and channel creation follow roles', async () => {
    const { owner, helper, member, s, text } = await setup();
    const high = (await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'High', permissions: ['session.timeout'] })).body.role;
    const low = (await owner.req('POST', `/sessions/${s.id}/roles`, { name: 'Low', permissions: ['session.timeout', 'message.mentionEveryone', 'channel.createVoice'] })).body.role;
    // created in order High, Low → Low is at the bottom.
    await owner.req('PUT', `/sessions/${s.id}/members/${helper.userId}/roles`, { roleIds: [high.id] });
    await owner.req('PUT', `/sessions/${s.id}/members/${member.userId}/roles`, { roleIds: [low.id] });
    expect((await member.req('POST', `/sessions/${s.id}/members/${helper.userId}/timeout`, { minutes: 1 })).status).toBe(403);
    expect((await helper.req('POST', `/sessions/${s.id}/members/${member.userId}/timeout`, { minutes: 1 })).status).toBe(200);
    await helper.req('POST', `/sessions/${s.id}/members/${member.userId}/timeout`, { minutes: null });

    const ping = (await member.req('POST', `/channels/${text.id}/messages`, { content: 'hey @everyone' })).body.message;
    expect(ping.mentionsEveryone).toBe(true);
    await owner.req('PATCH', `/sessions/${s.id}`, { membersCanCreateVoice: false });
    expect((await member.req('POST', `/sessions/${s.id}/channels`, { name: 'Voice 2', type: 'VOICE' })).status).toBe(200);
    expect((await helper.req('POST', `/sessions/${s.id}/channels`, { name: 'Voice 3', type: 'VOICE' })).status).toBe(403);
  });
});
