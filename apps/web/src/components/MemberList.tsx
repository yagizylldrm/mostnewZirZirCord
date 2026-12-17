import { memberGroups, memberName, memberColor } from '@zirzircord/client-core';
import type { MemberDTO } from '@zirzircord/shared';
import { Clock, Crown, MicOff } from 'lucide-react';
import { ui, useApp } from '../lib/zz';
import { Avatar, RoleBadge, cx, BotBadge } from './ui';

export function MemberList() {
  const view = useApp((s) => s.sessions[s.activeSessionId!]);
  if (!view) return null;
  const groups = memberGroups(view);

  const row = (m: MemberDTO, present: boolean) => {
    const isHost = view.presence.hostId === m.user.id;
    return (
      <button
        key={m.user.id}
        onClick={(e) => ui.setState({ profile: { userId: m.user.id, sessionId: view.session.id, x: e.clientX, y: e.clientY } })}
        className={cx('flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-hover', !present && 'opacity-40')}
      >
        <Avatar name={memberName(view, m.user.id)} url={m.user.avatarUrl} staticUrl={m.user.avatarStaticUrl} size={32} status={present ? m.user.status : null} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={cx('truncate text-sm font-medium', m.role === 'OWNER' ? 'text-owner' : m.role === 'MOD' ? 'text-mod' : '')}
              style={memberColor(view, m.user.id) ? { color: memberColor(view, m.user.id)! } : undefined}
            >
              {memberName(view, m.user.id)}
            </span>
            {m.user.isBot && <BotBadge webhook={m.user.isWebhook} />}
            {isHost && <Crown size={14} className="shrink-0 text-brand-2" aria-label="Host" />}
            {m.serverMuted && <MicOff size={13} className="shrink-0 text-danger" aria-label="Muted by a moderator" />}
            {m.timeoutUntil && new Date(m.timeoutUntil).getTime() > Date.now() && (
              <Clock size={13} className="shrink-0 text-warn" aria-label="Timed out" />
            )}
          </div>
          {m.user.bio && <div className="truncate text-xs text-muted">{m.user.bio}</div>}
        </div>
        <RoleBadge role={m.role} />
      </button>
    );
  };

  return (
    <aside className="h-full w-60 overflow-y-auto bg-side px-2 py-4">
      {groups.map((g, i) => (
        <section key={g.key} aria-label={g.title}>
          <h3 className={cx('flex items-center gap-1.5 px-2 pb-1 text-xs font-bold tracking-wide text-muted uppercase', i > 0 && 'pt-4')}>
            {g.color && <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: g.color }} aria-hidden />}
            <span className="truncate">
              {g.title} — {g.members.length}
            </span>
          </h3>
          {g.members.map((m) => row(m, g.present))}
        </section>
      ))}
    </aside>
  );
}
