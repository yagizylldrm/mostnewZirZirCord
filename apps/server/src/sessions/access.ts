import type { Actor, Role, RoleLike } from '@zirzircord/shared';
import type { Channel, Session, SessionMember, SessionRole } from '@prisma/client';
import { prisma } from '../lib/db';
import { forbidden, notFound } from '../lib/errors';

export async function getSessionOr404(sessionId: string) {
  const s = await prisma.session.findUnique({ where: { id: sessionId } });
  if (!s) throw notFound('Session');
  return s;
}

/** A session's custom roles, highest first (cached briefly; cleared with the access cache). */
const rolesCache = new Map<string, { at: number; roles: SessionRole[] }>();
export async function getSessionRoles(sessionId: string): Promise<SessionRole[]> {
  const hit = rolesCache.get(sessionId);
  if (hit && Date.now() - hit.at < ACCESS_TTL_MS) return hit.roles;
  const roles = await prisma.sessionRole.findMany({ where: { sessionId }, orderBy: [{ position: 'desc' }, { createdAt: 'asc' }] });
  rolesCache.set(sessionId, { at: Date.now(), roles });
  if (rolesCache.size > 2000) rolesCache.delete(rolesCache.keys().next().value!);
  return roles;
}

const toActor = (role: Role, roleIds: string[], roles: RoleLike[]): Actor => ({ role, roleIds, roles });

/** Throws unless the user is a member of the session. Returns membership + session + their permission actor. */
export async function requireMember(sessionId: string, userId: string) {
  const m = await prisma.sessionMember.findUnique({
    where: { sessionId_userId: { sessionId, userId } },
    include: { session: true, memberRoles: { select: { roleId: true } } },
  });
  if (!m) throw notFound('Session');
  const roles = await getSessionRoles(sessionId);
  return Object.assign(m, { actor: toActor(m.role, m.memberRoles.map((r) => r.roleId), roles) });
}

/**
 * Someone's permission actor in a session, or null when they are not a member (left,
 * kicked, deleted). Only a missing membership gives null: database or other errors
 * propagate, so rank checks that treat null as "nobody to outrank" fail closed.
 */
export async function findMemberActor(sessionId: string, userId: string): Promise<Actor | null> {
  const m = await prisma.sessionMember.findUnique({
    where: { sessionId_userId: { sessionId, userId } },
    select: { role: true, memberRoles: { select: { roleId: true } } },
  });
  if (!m) return null;
  return toActor(m.role, m.memberRoles.map((r) => r.roleId), await getSessionRoles(sessionId));
}

export async function getRole(sessionId: string, userId: string): Promise<Role | null> {
  const m = await prisma.sessionMember.findUnique({
    where: { sessionId_userId: { sessionId, userId } },
    select: { role: true },
  });
  return m?.role ?? null;
}

export async function isSessionBanned(sessionId: string, userId: string, deviceHash: string) {
  const ban = await prisma.sessionBan.findFirst({
    where: { sessionId, OR: [{ userId }, { deviceHashes: { has: deviceHash } }] },
    select: { id: true },
  });
  return !!ban;
}

interface AccessResult {
  channel: Channel;
  session: Session;
  member: SessionMember;
  /** Built-in role + custom roles, for can() / canModerate(). */
  actor: Actor;
}

/**
 * Channel access decisions are cached for a few seconds: posting a burst of
 * messages shouldn't cost a database round trip each. Any state-changing
 * request (bans, kicks, role/settings changes, channel edits...) clears the
 * cache — see the onResponse hook in app.ts — as do session close/sleep.
 */
const ACCESS_TTL_MS = 5000;
const accessCache = new Map<string, { at: number; value: AccessResult }>();
export function clearAccessCache() {
  accessCache.clear();
  rolesCache.clear();
}

const DATE_KEYS = new Set(['createdAt', 'firstVisitedAt', 'lastVisitedAt', 'mutedUntil', 'timeoutUntil', 'lastActiveAt', 'sleepingSince', 'editedAt']);
// Prisma stores DateTime as UTC "timestamp without time zone"; row_to_json drops the zone, so add it back.
const utc = (v: string) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
const revive = <T>(o: Record<string, unknown> | null): T | null => {
  if (!o) return null;
  for (const k of Object.keys(o)) if (DATE_KEYS.has(k) && typeof o[k] === 'string') o[k] = utc(o[k] as string);
  return o as T;
};

/**
 * Loads a channel and checks the user can access it (member + not channel-banned).
 * One database round trip instead of four (channel, membership, session, ban).
 */
export async function requireChannelAccess(channelId: string, userId: string): Promise<AccessResult> {
  const key = `${channelId}:${userId}`;
  const hit = accessCache.get(key);
  if (hit && Date.now() - hit.at < ACCESS_TTL_MS) return hit.value;

  const rows = await prisma.$queryRaw<
    { channel: Record<string, unknown>; session: Record<string, unknown>; member: Record<string, unknown> | null; banned: boolean; roleIds: string[] | null }[]
  >`
    SELECT row_to_json(c.*) AS channel,
           row_to_json(s.*) AS session,
           row_to_json(m.*) AS member,
           (SELECT array_agg(mr."roleId"::text) FROM "MemberRole" mr WHERE mr."sessionId" = c."sessionId" AND mr."userId" = ${userId}::uuid) AS "roleIds",
           EXISTS (SELECT 1 FROM "ChannelBan" b WHERE b."channelId" = c.id AND b."userId" = ${userId}::uuid) AS banned
    FROM "Channel" c
    JOIN "Session" s ON s.id = c."sessionId"
    LEFT JOIN "SessionMember" m ON m."sessionId" = c."sessionId" AND m."userId" = ${userId}::uuid
    WHERE c.id = ${channelId}::uuid`;
  const row = rows[0];
  if (!row) throw notFound('Channel');
  if (!row.member) throw notFound('Session');
  if (row.banned) throw forbidden('You are banned from this channel', 'channel_banned');
  const member = revive<SessionMember>(row.member)!;
  const session = revive<Session>(row.session)!;
  const roles = await getSessionRoles(session.id);
  const value = { channel: revive<Channel>(row.channel)!, session, member, actor: toActor(member.role, row.roleIds ?? [], roles) };
  accessCache.set(key, { at: Date.now(), value });
  if (accessCache.size > 5000) accessCache.delete(accessCache.keys().next().value!);
  return value;
}
