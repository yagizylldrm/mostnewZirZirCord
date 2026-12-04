import type { SessionBotDTO, SessionDTO } from '@zirzircord/shared';
import { useEffect, useState } from 'react';
import { Avatar, BotBadge, Button, ToggleRow } from '../components/ui';
import { zz } from '../lib/zz';
import { ScopePicker } from './BotSettings';

/** Session settings → Bots: whether bots may join, approval, and what each bot may do here. */
export function SessionBots({ session }: { session: SessionDTO }) {
  const [bots, setBots] = useState<SessionBotDTO[] | null>(null);
  const load = () => zz.attempt(() => zz.api.sessionBots(session.id)).then((b) => b && setBots(b));
  useEffect(() => {
    void load();
  }, [session.id]);
  const update = (input: { allowBots?: boolean; requireBotApproval?: boolean }) => zz.attempt(() => zz.api.updateSession(session.id, input));
  return (
    <div className="space-y-5">
      <div className="divide-y divide-line">
        <ToggleRow
          title="Allow bots"
          desc="Bots whose owner is a member here can ask to join with the session code. Turning this off stops every bot here at once."
          checked={!!session.allowBots}
          onChange={(v) => void update({ allowBots: v })}
        />
        <ToggleRow
          title="Require approval"
          desc="A bot waits until someone who manages bots approves it and picks what it may do."
          checked={session.requireBotApproval !== false}
          onChange={(v) => void update({ requireBotApproval: v })}
        />
      </div>
      {bots && !bots.length && <p className="text-sm text-muted">No bots have asked to join yet.</p>}
      {bots?.map((b) => <SessionBotRow key={b.bot.id} sessionId={session.id} entry={b} onChange={load} />)}
    </div>
  );
}

function SessionBotRow({ sessionId, entry, onChange }: { sessionId: string; entry: SessionBotDTO; onChange: () => void }) {
  const pending = entry.status === 'PENDING';
  const [scopes, setScopes] = useState(pending ? entry.requestedScopes : entry.grantedScopes);
  return (
    <div className="space-y-3 rounded-lg bg-side p-4">
      <div className="flex items-center gap-3">
        <Avatar name={entry.bot.displayName} url={entry.bot.avatarUrl} staticUrl={entry.bot.avatarStaticUrl} size={32} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <span className="truncate">{entry.bot.displayName}</span>
            <BotBadge />
          </div>
          <div className="text-xs text-muted">{pending ? 'Waiting for approval' : 'Approved'}</div>
        </div>
      </div>
      <div className="text-xs font-bold text-muted">{pending ? 'GRANT (it asked for these)' : 'MAY DO HERE'}</div>
      <ScopePicker value={scopes} onChange={setScopes} allowed={entry.requestedScopes} />
      <div className="flex gap-2">
        <Button
          type="button"
          className="px-3 py-1.5 text-xs"
          onClick={async () => (await zz.attempt(() => zz.api.grantSessionBot(sessionId, entry.bot.id, scopes))) !== undefined && onChange()}
        >
          {pending ? 'Approve' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="danger"
          className="px-3 py-1.5 text-xs"
          onClick={async () => confirm(`Remove ${entry.bot.displayName} from this session?`) && (await zz.attempt(() => zz.api.removeSessionBot(sessionId, entry.bot.id))) !== undefined && onChange()}
        >
          {pending ? 'Decline' : 'Remove'}
        </Button>
      </div>
    </div>
  );
}
