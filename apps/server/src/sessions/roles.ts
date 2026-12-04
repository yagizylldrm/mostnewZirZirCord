import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_ROLES_PER_SESSION, can, createRoleSchema, memberRolesSchema, roleOrderSchema, updateRoleSchema } from '@zirzircord/shared';
import { prisma } from '../lib/db';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { memberInclude, toMemberDTO, toRoleDTO } from '../lib/serializers';
import { clearAccessCache, getSessionRoles, requireMember } from './access';
import { rooms } from './hub';
import { botRooms } from '../bots/gateway';

const sid = z.object({ id: z.string().uuid() });
const sidUid = z.object({ id: z.string().uuid(), userId: z.string().uuid() });

/**
 * Custom roles: the owner creates roles (name, colour, permissions), orders them
 * (higher outranks lower) and gives them to members. Only the owner manages roles.
 */
export async function roleRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };

  async function requireOwner(sessionId: string, userId: string) {
    const m = await requireMember(sessionId, userId);
    if (!can(m.actor, 'session.manageRoles')) throw forbidden('Only the owner can manage roles');
    return m;
  }

  async function broadcastRoles(sessionId: string) {
    clearAccessCache();
    const roles = (await getSessionRoles(sessionId)).map(toRoleDTO);
    app.io.to(rooms.session(sessionId)).emit('roles:updated', { sessionId, roles });
    return roles;
  }

  async function roleOr404(roleId: string, userId: string) {
    const role = await prisma.sessionRole.findUnique({ where: { id: roleId } });
    if (!role) throw notFound('Role');
    await requireOwner(role.sessionId, userId);
    return role;
  }

  app.get('/sessions/:id/roles', auth, async (req) => {
    const { id } = sid.parse(req.params);
    await requireMember(id, req.auth.userId);
    return { roles: (await getSessionRoles(id)).map(toRoleDTO) };
  });

  /** New roles go to the bottom of the list, so they never outrank existing ones by accident. */
  app.post('/sessions/:id/roles', auth, async (req) => {
    const { id } = sid.parse(req.params);
    const body = createRoleSchema.parse(req.body);
    await requireOwner(id, req.auth.userId);
    if ((await prisma.sessionRole.count({ where: { sessionId: id } })) >= MAX_ROLES_PER_SESSION) {
      throw badRequest(`A session can have at most ${MAX_ROLES_PER_SESSION} roles`, 'too_many_roles');
    }
    const role = await prisma.$transaction(async (tx) => {
      await tx.sessionRole.updateMany({ where: { sessionId: id }, data: { position: { increment: 1 } } });
      return tx.sessionRole.create({ data: { sessionId: id, name: body.name, color: body.color, permissions: body.permissions, position: 0 } });
    });
    const roles = await broadcastRoles(id);
    return { role: toRoleDTO(role), roles };
  });

  app.patch('/roles/:id', auth, async (req) => {
    const { id } = sid.parse(req.params);
    const body = updateRoleSchema.parse(req.body);
    const role = await roleOr404(id, req.auth.userId);
    const updated = await prisma.sessionRole.update({ where: { id }, data: body });
    const roles = await broadcastRoles(role.sessionId);
    return { role: toRoleDTO(updated), roles };
  });

  app.delete('/roles/:id', auth, async (req) => {
    const { id } = sid.parse(req.params);
    const role = await roleOr404(id, req.auth.userId);
    const holders = await prisma.memberRole.findMany({ where: { roleId: id }, select: { userId: true } });
    await prisma.sessionRole.delete({ where: { id } }); // cascades MemberRole
    const roles = await broadcastRoles(role.sessionId);
    // Holders lose the role: send their updated memberships.
    if (holders.length) {
      const members = await prisma.sessionMember.findMany({ where: { sessionId: role.sessionId, userId: { in: holders.map((h) => h.userId) } }, include: memberInclude });
      for (const m of members) app.io.to([rooms.session(role.sessionId), botRooms.members(role.sessionId)]).emit('member:upsert', { sessionId: role.sessionId, member: toMemberDTO(m) });
    }
    return { roles };
  });

  /** Reorder: role ids from highest to lowest (must list every role once). */
  app.put('/sessions/:id/roles/order', auth, async (req) => {
    const { id } = sid.parse(req.params);
    const { roleIds } = roleOrderSchema.parse(req.body);
    await requireOwner(id, req.auth.userId);
    const existing = await prisma.sessionRole.findMany({ where: { sessionId: id }, select: { id: true } });
    const known = new Set(existing.map((r) => r.id));
    if (roleIds.length !== known.size || new Set(roleIds).size !== roleIds.length || !roleIds.every((r) => known.has(r))) {
      throw badRequest('List every role of the session exactly once', 'bad_order');
    }
    await prisma.$transaction(roleIds.map((roleId, i) => prisma.sessionRole.update({ where: { id: roleId }, data: { position: roleIds.length - 1 - i } })));
    return { roles: await broadcastRoles(id) };
  });

  /** Sets which roles a member holds. */
  app.put('/sessions/:id/members/:userId/roles', auth, async (req) => {
    const { id, userId } = sidUid.parse(req.params);
    const { roleIds } = memberRolesSchema.parse(req.body);
    await requireOwner(id, req.auth.userId);
    await requireMember(id, userId).catch(() => {
      throw notFound('Member');
    });
    const unique = [...new Set(roleIds)];
    // Webhooks stay plain members: no permissions or rank above anyone.
    if (unique.length && (await prisma.user.findUnique({ where: { id: userId }, select: { isWebhook: true } }))?.isWebhook) throw badRequest("Webhooks can't have roles", 'webhook_roles');
    const valid = await prisma.sessionRole.count({ where: { sessionId: id, id: { in: unique } } });
    if (valid !== unique.length) throw badRequest('Unknown role', 'unknown_role');
    await prisma.$transaction([
      prisma.memberRole.deleteMany({ where: { sessionId: id, userId } }),
      prisma.memberRole.createMany({ data: unique.map((roleId) => ({ sessionId: id, userId, roleId })) }),
    ]);
    clearAccessCache();
    const m = await prisma.sessionMember.findUniqueOrThrow({ where: { sessionId_userId: { sessionId: id, userId } }, include: memberInclude });
    const member = toMemberDTO(m);
    app.io.to([rooms.session(id), botRooms.members(id)]).emit('member:upsert', { sessionId: id, member });
    return { member };
  });
}
