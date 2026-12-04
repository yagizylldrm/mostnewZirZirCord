import type { Role } from './constants';

/**
 * Session permission matrix. The current *host* has no special powers: it is a
 * label for the longest-present member. The owner can do everything, moderators
 * a fixed set, and the owner can create custom roles that grant extra permissions.
 */
export type SessionAction =
  | 'session.toggleSet'
  | 'session.rotateCode'
  | 'session.delete'
  | 'session.transferOwnership'
  | 'session.manageMods'
  | 'session.manageRoles'
  | 'session.editSettings'
  | 'session.kick'
  | 'session.ban'
  | 'session.timeout'
  | 'session.gifRating'
  | 'session.manageBots'
  | 'session.manageWebhooks'
  | 'channel.createText'
  | 'channel.createVoice'
  | 'channel.kick'
  | 'channel.ban'
  | 'channel.manage'
  | 'voice.serverMute'
  | 'message.deleteAny'
  | 'message.mentionEveryone';

const OWNER_ONLY: SessionAction[] = [
  'session.toggleSet',
  'session.rotateCode',
  'session.delete',
  'session.transferOwnership',
  'session.manageMods',
  'session.manageRoles',
  'session.gifRating',
];

/** Permissions the owner can put on a custom role (everything that isn't owner-only), with labels. */
export const ROLE_PERMISSIONS: { action: SessionAction; label: string }[] = [
  { action: 'session.editSettings', label: 'Edit session settings and picture' },
  { action: 'session.manageBots', label: 'Add, approve and remove bots' },
  { action: 'session.manageWebhooks', label: 'Create and manage webhooks' },
  { action: 'channel.createText', label: 'Create text channels' },
  { action: 'channel.createVoice', label: 'Create voice channels' },
  { action: 'channel.manage', label: 'Edit and delete any channel' },
  { action: 'message.deleteAny', label: 'Delete anyone’s messages' },
  { action: 'message.mentionEveryone', label: 'Use @everyone' },
  { action: 'voice.serverMute', label: 'Mute people in voice' },
  { action: 'channel.kick', label: 'Disconnect people from channels' },
  { action: 'channel.ban', label: 'Ban people from channels' },
  { action: 'session.timeout', label: 'Time members out' },
  { action: 'session.kick', label: 'Kick members' },
  { action: 'session.ban', label: 'Ban members' },
];
export const ROLE_PERMISSION_ACTIONS = ROLE_PERMISSIONS.map((p) => p.action);
export const MAX_ROLES_PER_SESSION = 25;

/** The bits of a custom role that permission checks need. Higher `position` = higher in the list. */
export interface RoleLike {
  id: string;
  permissions: readonly string[];
  position: number;
}

/** Someone in a session: their built-in role plus the custom roles they hold. */
export interface Actor {
  role: Role | null | undefined;
  roleIds?: readonly string[];
  /** All custom roles of the session (only the ones in `roleIds` count). */
  roles?: readonly RoleLike[];
}

/** Either a plain built-in role (old call sites) or a full actor with custom roles. */
export type Subject = Role | null | undefined | Actor;

const asActor = (s: Subject): Actor => (s && typeof s === 'object' ? s : { role: s });
const heldRoles = (a: Actor) => (a.roles ?? []).filter((r) => a.roleIds?.includes(r.id));

export function can(subject: Subject, action: SessionAction): boolean {
  const a = asActor(subject);
  if (!a.role) return false;
  if (a.role === 'OWNER') return true;
  if (OWNER_ONLY.includes(action)) return false;
  if (a.role === 'MOD' && action !== 'channel.createText' && action !== 'channel.createVoice') return true;
  return heldRoles(a).some((r) => r.permissions.includes(action));
}

/**
 * Rank used for "who can act on whom": owner > moderators > custom roles (by position) > everyone else.
 * Custom roles rank 1 + position, so any custom role is above a plain member.
 */
export function rankOf(subject: Subject): number {
  const a = asActor(subject);
  if (!a.role) return -1;
  if (a.role === 'OWNER') return Number.MAX_SAFE_INTEGER;
  if (a.role === 'MOD') return 1_000_000;
  return heldRoles(a).reduce((max, r) => Math.max(max, r.position + 1), 0);
}

/** @everyone: owner/mods always; others when a role allows it or the owner enabled it for everyone. */
export function canMentionEveryone(subject: Subject, settings: { membersCanMentionEveryone: boolean }): boolean {
  const a = asActor(subject);
  if (!a.role) return false;
  return can(a, 'message.mentionEveryone') || settings.membersCanMentionEveryone;
}

export interface ChannelCreationSettings {
  membersCanCreateText: boolean;
  membersCanCreateVoice: boolean;
}

export function canCreateChannel(subject: Subject, type: 'TEXT' | 'VOICE', settings: ChannelCreationSettings): boolean {
  const a = asActor(subject);
  if (!a.role) return false;
  if (a.role === 'OWNER' || a.role === 'MOD') return true;
  if (can(a, type === 'TEXT' ? 'channel.createText' : 'channel.createVoice')) return true;
  return type === 'TEXT' ? settings.membersCanCreateText : settings.membersCanCreateVoice;
}

/**
 * Whether `actor` may act on `target` (kick, ban, mute, time out…): nobody acts on the
 * owner, and otherwise you must rank strictly higher. The action's own permission is
 * checked separately with can().
 */
export function canModerate(actor: Subject, target: Subject): boolean {
  const a = asActor(actor);
  const t = asActor(target);
  if (!a.role) return false;
  if (t.role === 'OWNER') return false;
  if (a.role === 'OWNER') return true;
  if (a.role === 'MEMBER' && !heldRoles(a).length) return false;
  return rankOf(a) > rankOf(t.role ? t : { role: 'MEMBER' });
}

/**
 * Whether `actor` may delete a message: always their own; someone else's only with
 * message.deleteAny and when they outrank the author (nobody deletes the owner's, mods
 * don't delete each other's). Messages of people who left or were deleted have no author
 * to outrank (`author` null).
 */
export function canDeleteMessage(actor: Subject, actorId: string, authorId: string | null, author: Subject | null): boolean {
  if (authorId && authorId === actorId) return true;
  if (!can(actor, 'message.deleteAny')) return false;
  return !author || canModerate(actor, author);
}

/**
 * Whether `actor` (who already has the ban permission) may lift a ban issued by `issuer`:
 * their own bans, bans by people who are no longer members (`issuer` null), and bans by
 * someone they outrank. So a mod can't undo the owner's or another mod's ban.
 */
export function canLiftBan(actor: Subject, actorId: string, issuerId: string, issuer: Subject | null): boolean {
  if (issuerId === actorId) return true;
  return !issuer || canModerate(actor, issuer);
}

/** Whether `actor` may edit/delete a channel created by `creatorId`. */
export function canManageChannel(subject: Subject, actorId: string, creatorId: string | null): boolean {
  const a = asActor(subject);
  return can(a, 'channel.manage') || (!!a.role && creatorId === actorId);
}

/** Display colour of a member: the highest role that has a colour. */
export function roleColor(roleIds: readonly string[] | undefined, roles: readonly (RoleLike & { color: string | null })[]): string | null {
  let best: (RoleLike & { color: string | null }) | null = null;
  for (const r of roles) if (r.color && roleIds?.includes(r.id) && (!best || r.position > best.position)) best = r;
  return best?.color ?? null;
}
