import { createStore } from 'zustand/vanilla';
import { SLEEP, roleColor, type Actor } from '@zirzircord/shared';
import type { AccountSummary } from './api';
import type {
  ChannelDTO,
  MemberDTO,
  MessageDTO,
  NotifyLevel,
  NotifySettings,
  RoleDTO,
  PresenceState,
  Role,
  SelfUser,
  SessionDTO,
  SetSessionListItem,
  StickerDTO,
  VoiceFlags,
} from '@zirzircord/shared';

export interface SessionView {
  session: SessionDTO;
  myRole: Role;
  members: Record<string, MemberDTO>;
  /** Custom roles, highest first. */
  roles: RoleDTO[];
  channels: ChannelDTO[];
  presence: PresenceState;
  voice: Record<string, string[]>;
  /** channelId -> who shares their screen there */
  screens: Record<string, string[]>;
  /** channelId -> userId -> self mute / deafen */
  voiceFlags: Record<string, Record<string, VoiceFlags>>;
}

/** A message as shown in the UI: server messages plus the sender's own optimistic ones. */
export interface LocalMessage extends MessageDTO {
  /** Shown immediately, waiting for the server. */
  pending?: boolean;
  /** Sending failed — the UI offers Retry / Delete. */
  failed?: boolean;
  /** Files being uploaded with an optimistic message (shown as placeholders). */
  localFiles?: { filename: string; kind: string }[];
  /** A bot's answer only this person sees (never stored on the server, gone after a reload). */
  ephemeral?: boolean;
}

export interface ChannelMessages {
  items: LocalMessage[];
  hasMore: boolean;
  loaded: boolean;
  loading: boolean;
}

export interface Notice {
  id: number;
  kind: 'info' | 'error' | 'success';
  text: string;
}

export interface PendingUpload {
  id: string;
  channelId: string;
  filename: string;
  progress: number;
}

export interface AppState {
  ready: boolean;
  me: SelfUser | null;
  connected: boolean;
  /** Sessions the user is currently inside (present). */
  sessions: Record<string, SessionView>;
  sidebar: { setSessions: SetSessionListItem[]; openSessions: SetSessionListItem[] };
  activeSessionId: string | null;
  /** sessionId -> currently shown channel id */
  activeChannel: Record<string, string>;
  messages: Record<string, ChannelMessages>;
  /** channelId -> userId -> expiry ms */
  typing: Record<string, Record<string, number>>;
  uploads: PendingUpload[];
  notices: Notice[];
  /** Accounts saved on this device (active first). */
  accounts: AccountSummary[];
  /** True while the auth screen is shown to add another account. */
  addingAccount: boolean;
  /** channelId -> unread counters */
  unread: Record<string, { count: number; mentions: number }>;
  /** sessionId -> my notification settings */
  notify: Record<string, NotifySettings>;
  /** sessionId -> channelId -> muted until (ISO, null = indefinitely) */
  channelMutes: Record<string, Record<string, string | null>>;
  /** sessionId -> channelId -> my notification level for that channel (missing = session level) */
  channelNotify: Record<string, Record<string, NotifyLevel>>;
  stickers: StickerDTO[] | null;
}

export const createAppStore = () =>
  createStore<AppState>(() => ({
    ready: false,
    me: null,
    connected: false,
    sessions: {},
    sidebar: { setSessions: [], openSessions: [] },
    activeSessionId: null,
    activeChannel: {},
    messages: {},
    typing: {},
    uploads: [],
    notices: [],
    accounts: [],
    addingAccount: false,
    unread: {},
    notify: {},
    channelMutes: {},
    channelNotify: {},
    stickers: null,
  }));

export type AppStore = ReturnType<typeof createAppStore>;

/** Display name of a member in a session (nickname wins). */
/** Display name in a session. A null id is a message whose author deleted their account. */
export function memberName(view: SessionView | undefined, userId: string | null): string {
  if (!userId) return 'Deleted user';
  const m = view?.members[userId];
  return m?.nickname || m?.user.displayName || 'Unknown';
}

/**
 * Members to show in lists, pickers and settings. Closed guest accounts stay in
 * `view.members` only so their old messages keep a name (see memberName).
 */
export function listedMembers(view: SessionView) {
  return Object.values(view.members).filter((m) => !m.user.isDeleted);
}

export function sortChannels(channels: ChannelDTO[]) {
  return [...channels].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
}

/** A mute is active when it has no end date, or the end date is in the future. */
export function muteActive(until: string | null | undefined, present = true): boolean {
  if (!present) return false;
  return until === null || (!!until && new Date(until).getTime() > Date.now());
}

export function isSessionMuted(s: AppState, sessionId: string) {
  return muteActive(s.notify[sessionId]?.mutedUntil, !!s.notify[sessionId]?.mutedUntil);
}

export function isChannelMuted(s: AppState, sessionId: string, channelId: string) {
  const m = s.channelMutes[sessionId];
  return !!m && channelId in m && muteActive(m[channelId]);
}

/** Unread totals for a session badge. Muted sessions/channels don't show badges. */
export function sessionUnread(s: AppState, sessionId: string) {
  const view = s.sessions[sessionId];
  let count = 0;
  let mentions = 0;
  if (isSessionMuted(s, sessionId)) return { count, mentions };
  for (const c of view?.channels ?? []) {
    const u = s.unread[c.id];
    if (!u || isChannelMuted(s, sessionId, c.id)) continue;
    mentions += u.mentions;
    count += u.count;
  }
  return { count, mentions };
}

/** Replaces <@id> tokens with @Name for previews and notifications. */
export function mentionsToText(content: string, view: SessionView | undefined) {
  return content.replace(/<@([0-9a-f-]{36})>/g, (_, id) => `@${memberName(view, id)}`);
}

/** For a sleeping set session: whole days left before it is deleted (null when awake). */
export function sleepDaysLeft(session: Pick<SessionDTO, 'sleepingSince'>, now = Date.now()): number | null {
  if (!session.sleepingSince) return null;
  const deletesAt = new Date(session.sleepingSince).getTime() + SLEEP.deleteAfterDays * 24 * 60 * 60 * 1000;
  return Math.max(0, Math.ceil((deletesAt - now) / (24 * 60 * 60 * 1000)));
}

/** Short status line for a sleeping session ("💤 Sleeping · deleted in 5 days unless someone opens it"). */
export function sleepLabel(session: Pick<SessionDTO, 'sleepingSince'>, now = Date.now()): { text: string; urgent: boolean } | null {
  const days = sleepDaysLeft(session, now);
  if (days === null) return null;
  const urgent = days <= SLEEP.warnDays;
  const when = days <= 1 ? 'within a day' : `in ${days} days`;
  return { text: urgent ? `💤 Sleeping · deleted ${when} unless someone opens it` : '💤 Sleeping · open it to wake it up', urgent };
}

/** Short label for a message with no text (notifications, reply previews). */
export function mediaLabel(m: Pick<MessageDTO, 'gif' | 'attachments'>): string {
  if (m.gif) return 'GIF';
  const kind = m.attachments[0]?.kind;
  if (kind === 'STICKER') return 'Sticker';
  if (kind === 'VOICE_MESSAGE') return '🎙️ Voice message';
  return '📎 Attachment';
}

/** Someone's permissions in a session: built-in role plus custom roles (for can() / canModerate()). */
export function actorOf(view: SessionView | undefined, userId: string | null | undefined): Actor {
  const m = userId ? view?.members[userId] : undefined;
  return { role: m?.role ?? null, roleIds: m?.roleIds ?? [], roles: view?.roles ?? [] };
}

/** My own actor (my role comes from the snapshot, my roles from my member entry). */
export function myActor(view: SessionView | undefined, meId: string | null | undefined): Actor {
  return { role: view?.myRole ?? null, roleIds: (meId && view?.members[meId]?.roleIds) || [], roles: view?.roles ?? [] };
}

export interface MemberGroup {
  key: string;
  title: string;
  /** Role colour for the heading (custom roles only). */
  color: string | null;
  present: boolean;
  members: MemberDTO[];
}

/**
 * Member list sections: people who are here, grouped by their top role (Owner, Moderators,
 * then custom roles from highest to lowest, then everyone else), followed by one "Away" group.
 * Inside a group, people keep the presence order (longest here first).
 */
export function memberGroups(view: SessionView): MemberGroup[] {
  const order = new Map(view.presence.present.map((p, i) => [p.userId, i]));
  const members = listedMembers(view);
  const roles = [...(view.roles ?? [])].sort((a, b) => b.position - a.position);
  const groups = new Map<string, MemberGroup>();
  const add = (key: string, title: string, color: string | null, m: MemberDTO) => {
    if (!groups.has(key)) groups.set(key, { key, title, color, present: true, members: [] });
    groups.get(key)!.members.push(m);
  };
  const online = members.filter((m) => order.has(m.user.id)).sort((a, b) => order.get(a.user.id)! - order.get(b.user.id)!);
  for (const m of online) {
    if (m.role === 'OWNER') add('owner', 'Owner', null, m);
    else if (m.role === 'MOD') add('mod', 'Moderators', null, m);
    else {
      const top = roles.find((r) => m.roleIds?.includes(r.id));
      if (top) add(`role:${top.id}`, top.name, top.color ?? null, m);
      else add('here', roles.length ? 'Members' : 'Here now', null, m);
    }
  }
  const rank = (k: string) => (k === 'owner' ? -2 : k === 'mod' ? -1 : k === 'here' ? 1e9 : roles.findIndex((r) => `role:${r.id}` === k));
  const out = [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key));
  const away = members.filter((m) => !order.has(m.user.id));
  if (away.length) out.push({ key: 'away', title: 'Away', color: null, present: false, members: away });
  return out;
}

/** Name colour from the member's highest coloured role (null = default colour). */
export function memberColor(view: SessionView | undefined, userId: string | null | undefined): string | null {
  if (!view || !userId) return null;
  return roleColor(view.members[userId]?.roleIds, view.roles ?? []);
}
