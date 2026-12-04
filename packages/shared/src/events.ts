import type {
  BotReady,
  CommandInvocation,
  CommandResponse,
  BotSessionAccess,
  ChannelDTO,
  MemberDTO,
  MessageDTO,
  NotificationDTO,
  ReactionDTO,
  RoleDTO,
  PresenceState,
  PublicUser,
  SessionDTO,
  SessionSnapshot,
  VoiceFlags,
} from './types';

export type Ack<T> = (res: { ok: true; data: T } | { ok: false; error: string; message: string }) => void;

/** Events the server pushes to clients. */
export interface ServerToClientEvents {
  'session:updated': (session: SessionDTO) => void;
  /** Temporary session closed (everyone left), deleted by owner, or deleted after sleeping too long. */
  'session:closed': (p: { sessionId: string; reason: 'empty' | 'deleted' | 'expired' }) => void;
  'presence:update': (p: PresenceState) => void;
  'member:upsert': (p: { sessionId: string; member: MemberDTO }) => void;
  'member:removed': (p: { sessionId: string; userId: string }) => void;
  /** The owner created, edited, reordered or deleted custom roles (full list, highest first). */
  'roles:updated': (p: { sessionId: string; roles: RoleDTO[] }) => void;
  /** Sent to the affected user only. */
  'session:removed': (p: { sessionId: string; reason: 'kicked' | 'banned' }) => void;
  'channel:upsert': (c: ChannelDTO) => void;
  'channel:deleted': (p: { sessionId: string; channelId: string }) => void;
  /** Sent to the affected user only. */
  'channel:removed': (p: { sessionId: string; channelId: string; reason: 'kicked' | 'banned' }) => void;
  'message:new': (m: MessageDTO) => void;
  'message:updated': (m: MessageDTO) => void;
  'message:deleted': (p: { channelId: string; messageId: string }) => void;
  'reaction:update': (p: { channelId: string; messageId: string; reactions: ReactionDTO[] }) => void;
  typing: (p: { channelId: string; userId: string }) => void;
  /** Sent to my own sockets: show this notification (if this device shows notifications itself). */
  notify: (n: NotificationDTO) => void;
  'voice:state': (p: { sessionId: string; channelId: string; participants: string[] }) => void;
  /** Who shares their screen in a voice channel (shown in the sidebar, also to people not in the call). */
  'voice:screens': (p: { sessionId: string; channelId: string; sharers: string[] }) => void;
  /** Who muted / deafened themselves in a voice channel (everyone in the session sees the icons). */
  'voice:flags': (p: { sessionId: string; channelId: string; flags: Record<string, VoiceFlags> }) => void;
  'user:updated': (u: PublicUser) => void;
  /** A member of this session deleted their account: their messages now show as "Deleted user". */
  'user:deleted': (p: { sessionId: string; userId: string }) => void;
  /** Sent to the affected user only: their account was deleted (e.g. from another device). */
  'account:deleted': (p: { userId: string }) => void;
  /** Bot connections only: who the bot is and what it can see, sent once after connecting. */
  'bot:ready': (p: BotReady) => void;
  /** Bot connections only: the bot's access in one session changed (approved, scopes, channels). */
  'bot:session': (p: BotSessionAccess) => void;
  /** Bot connections only: the bot can no longer see this session. */
  'bot:session_removed': (p: { sessionId: string }) => void;
  /** Bot connections only: why the server is about to close this connection. */
  'bot:error': (p: { error: string; message: string }) => void;
  /** Bot connections only: someone ran one of the bot's commands. */
  'command:invoke': (p: CommandInvocation) => void;
  /** To the person who ran a command: an answer only they see. */
  'command:response': (p: CommandResponse) => void;
}

/** Events clients send to the server. */
export interface ClientToServerEvents {
  /** Mark yourself present in a session you are a member of. */
  'session:enter': (sessionId: string, ack: Ack<SessionSnapshot>) => void;
  /** Explicitly leave (log out of) a session. */
  'session:exit': (sessionId: string, ack: Ack<null>) => void;
  typing: (channelId: string) => void;
  /** This device shows notifications itself (false: mobile app in the background → use push instead). */
  'client:state': (p: { notifyLocally: boolean }) => void;
  /** My own mute / deafen in the voice channel I'm in. */
  'voice:self': (p: { channelId: string; muted: boolean; deafened: boolean }) => void;
}
