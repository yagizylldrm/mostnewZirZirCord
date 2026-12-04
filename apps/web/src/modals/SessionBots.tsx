import type { BotInviteInfo, SessionBotDTO, SessionDTO } from '@zirzircord/shared';
import { useEffect, useRef, useState } from 'react';
import { Avatar, BotBadge, Button, ToggleRow, inputCls } from '../components/ui';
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
      {session.allowBots && <InstallBot sessionId={session.id} onDone={load} />}
      {bots && !bots.length && <p className="text-sm text-muted">No bots here yet.</p>}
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
          <div className="text-xs text-muted">{pending ? 'Waiting for approval' : entry.installed === true ? 'Installed with an invite' : 'Approved'}</div>
        </div>
      </div>
      <div className="text-xs font-bold text-muted">{pending ? 'GRANT (it asked for these)' : 'MAY DO HERE'}</div>
      <ScopePicker value={scopes} onChange={setScopes} allowed={entry.requestedScopes} />
      {!pending && <BotAdmin sessionId={sessionId} entry={entry} onChange={onChange} />}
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

/** Paste an owner's invite code, see what the bot asks for, grant a subset and install it. */
function InstallBot({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const [code, setCode] = useState('');
  // The preview belongs to the code that was checked; Install sends that code, not the input.
  const [info, setInfo] = useState<(BotInviteInfo & { code: string }) | null>(null);
  const [scopes, setScopes] = useState<string[]>([]);
  const latest = useRef(0); // each check and each edit gets a new number; only the latest answer counts
  const look = async () => {
    const checked = code.trim();
    const mine = ++latest.current;
    const r = await zz.attempt(() => zz.api.lookupBotInvite(checked));
    if (r && latest.current === mine) {
      setInfo({ ...r, code: checked });
      setScopes(r.scopes.filter((s) => s.startsWith('messages.')));
    }
  };
  const install = async () => {
    if (!info) return;
    if ((await zz.attempt(() => zz.api.installBot(sessionId, info.code, scopes))) === undefined) return;
    setCode('');
    setInfo(null);
    onDone();
  };
  return (
    <div className="space-y-2 rounded-lg bg-side p-4">
      <div className="text-sm font-semibold">Install a bot with an invite code</div>
      <div className="flex gap-2">
        <input className={inputCls} value={code} onChange={(e) => (setCode(e.target.value), setInfo(null), latest.current++)} placeholder="zzi_…" />
        <Button type="button" variant="secondary" className="px-3 text-xs" disabled={!code.trim()} onClick={look}>
          Check
        </Button>
      </div>
      {info && (
        <div className="space-y-2">
          <div className="text-sm">
            <b>{info.bot.displayName}</b> {info.description && <span className="text-muted">· {info.description}</span>}
          </div>
          <div className="text-xs font-bold text-muted">MAY DO HERE (it asks for these)</div>
          <ScopePicker value={scopes} onChange={setScopes} allowed={info.scopes} />
          <Button type="button" className="px-3 py-1.5 text-xs" onClick={install}>
            Install
          </Button>
        </div>
      )}
    </div>
  );
}

/** Its nickname here and which of its commands are on. */
function BotAdmin({ sessionId, entry, onChange }: { sessionId: string; entry: SessionBotDTO; onChange: () => void }) {
  const [nickname, setNickname] = useState(entry.nickname ?? '');
  // Older servers don't send these: treat as none.
  const commands = entry.commands ?? [];
  // Local, authoritative while saving: quick toggles build on each other, one save at a time.
  const [off, setOff] = useState(() => new Set(entry.disabledCommands ?? []));
  const [saving, setSaving] = useState(false);
  const toggle = async (name: string) => {
    if (saving) return;
    const next = new Set(off);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setOff(next);
    setSaving(true);
    // Only names the bot still has (old ones would pile up past the limit).
    const known = new Set(commands.map((c) => c.name));
    const r = await zz.attempt(() => zz.api.updateSessionBot(sessionId, entry.bot.id, { disabledCommands: [...next].filter((n) => known.has(n)) }));
    setSaving(false);
    if (r === undefined) setOff(off); // failed: back to what the server has
    else onChange();
  };
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input className={inputCls} value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="Nickname here (optional)" maxLength={32} />
        <Button
          type="button"
          variant="secondary"
          className="px-3 text-xs"
          disabled={nickname === (entry.nickname ?? '')}
          onClick={() => zz.attempt(() => zz.api.updateSessionBot(sessionId, entry.bot.id, { nickname: nickname.trim() || null })).then((r) => r !== undefined && onChange())}
        >
          Save
        </Button>
      </div>
      {commands.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-bold text-muted">COMMANDS</div>
          <div className="flex flex-wrap gap-1.5">
            {commands.map((c) => (
              <label key={c.name} className="flex items-center gap-1.5 rounded bg-field px-2 py-1 text-xs" title={c.description}>
                <input type="checkbox" checked={!off.has(c.name)} disabled={saving} onChange={() => void toggle(c.name)} className="accent-brand" />/{c.name}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
