import { BOT_SCOPES, BOT_SCOPE_INFO, type BotDTO, MAX_BOTS_PER_USER, nameProblem } from '@zirzircord/shared';
import { Copy } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Avatar, Button, Field, cx, inputCls } from '../components/ui';
import { copyText } from '../lib/format';
import { useApp, zz } from '../lib/zz';

/** Checkboxes for bot scopes. */
export function ScopePicker({ value, onChange, allowed }: { value: string[]; onChange: (v: string[]) => void; allowed?: readonly string[] }) {
  const options = (allowed ?? BOT_SCOPES).filter((s): s is (typeof BOT_SCOPES)[number] => (BOT_SCOPES as readonly string[]).includes(s));
  return (
    <div className="space-y-1.5">
      {options.map((s) => (
        <label key={s} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 accent-brand" checked={value.includes(s)} onChange={(e) => onChange(e.target.checked ? [...value, s] : value.filter((x) => x !== s))} />
          <span>
            <span className="font-mono text-xs">{s}</span>
            <span className={cx('block text-xs', s === 'voice.listen' ? 'text-warn' : 'text-muted')}>{BOT_SCOPE_INFO[s]}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** Shown once after creating or rotating: the only time the token is visible. */
function TokenOnce({ name, token, onDone }: { name: string; token: string; onDone: () => void }) {
  return (
    <div className="space-y-2 rounded-lg border border-warn/50 bg-warn/10 p-4">
      <div className="font-semibold">Token for {name}</div>
      <p className="text-sm text-muted">Copy it now: it is shown only this once. Anyone with it can act as this bot. Keep it out of code and chats; use an environment variable.</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-field px-2 py-1.5 font-mono text-xs">{token}</code>
        <Button type="button" variant="secondary" className="px-2 py-1.5" onClick={() => copyText(token).then(() => zz.notify('Token copied', 'success'))} aria-label="Copy token">
          <Copy size={14} />
        </Button>
      </div>
      <Button type="button" variant="ghost" className="px-3 py-1.5 text-xs" onClick={onDone}>
        I saved it
      </Button>
    </div>
  );
}

export function BotSettings() {
  const me = useApp((s) => s.me!);
  const [bots, setBots] = useState<BotDTO[] | null>(null);
  const [shown, setShown] = useState<{ name: string; token: string } | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scopes, setScopes] = useState<string[]>(['messages.read', 'messages.write']);
  const load = () => zz.attempt(() => zz.api.listBots()).then((b) => b && setBots(b));
  useEffect(() => {
    if (!me.isGuest) void load();
  }, [me.isGuest]);

  if (me.isGuest) return <p className="text-sm text-muted">Create an account (Account tab) to make bots.</p>;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const problem = nameProblem(name);
    if (problem) return zz.notify(problem, 'error');
    const r = await zz.attempt(() => zz.api.createBot({ displayName: name.trim(), description: description.trim(), scopes }));
    if (!r) return;
    setShown({ name: r.bot.user.displayName, token: r.token });
    setName('');
    setDescription('');
    void load();
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        Bots act through the API with a token. A session must allow bots, and a session manager decides what each bot may do there. Build one with{' '}
        <span className="font-mono">@zirzircord/bot-sdk</span>; see docs/bots.md.
      </p>
      {shown && <TokenOnce name={shown.name} token={shown.token} onDone={() => setShown(null)} />}
      {bots?.map((b) => <BotRow key={b.user.id} bot={b} onToken={(token) => setShown({ name: b.user.displayName, token })} onChange={load} />)}
      {bots && bots.length < MAX_BOTS_PER_USER ? (
        <form onSubmit={create} className="space-y-3 rounded-lg bg-side p-4">
          <div className="font-semibold">New bot</div>
          <Field label="Name" hint="At least 6 characters, no spaces.">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={32} required />
          </Field>
          <Field label="Description">
            <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
          </Field>
          <Field label="What it asks for" hint="Sessions grant some or all of these.">
            <ScopePicker value={scopes} onChange={setScopes} />
          </Field>
          <Button>Create bot</Button>
        </form>
      ) : (
        bots && <p className="text-sm text-muted">You have the maximum of {MAX_BOTS_PER_USER} bots.</p>
      )}
    </div>
  );
}

function BotRow({ bot, onToken, onChange }: { bot: BotDTO; onToken: (token: string) => void; onChange: () => void }) {
  const [scopes, setScopes] = useState(bot.scopes);
  const dirty = scopes.slice().sort().join() !== bot.scopes.slice().sort().join();
  const [invite, setInvite] = useState<string | null>(null);
  return (
    <div className="space-y-3 rounded-lg bg-side p-4">
      {invite && (
        <div className="space-y-2 rounded-lg border border-warn/50 bg-warn/10 p-3">
          <p className="text-sm">Invite code for {bot.user.displayName}, valid 7 days. Session managers paste it in Session settings → Bots to install the bot; they choose what it may do. Shown only this once.</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-field px-2 py-1.5 font-mono text-xs">{invite}</code>
            <Button type="button" variant="secondary" className="px-2 py-1.5" onClick={() => copyText(invite).then(() => zz.notify('Invite copied', 'success'))} aria-label="Copy invite">
              <Copy size={14} />
            </Button>
          </div>
          <Button type="button" variant="ghost" className="px-3 py-1.5 text-xs" onClick={() => setInvite(null)}>
            Done
          </Button>
        </div>
      )}
      <div className="flex items-center gap-3">
        <Avatar name={bot.user.displayName} url={bot.user.avatarUrl} staticUrl={bot.user.avatarStaticUrl} size={36} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{bot.user.displayName}</div>
          <div className="truncate text-xs text-muted">
            {bot.description || 'No description'} · token …{bot.tokenLast4 ?? '—'}
          </div>
        </div>
      </div>
      <ScopePicker value={scopes} onChange={setScopes} />
      <div className="flex flex-wrap gap-2">
        {dirty && (
          <Button type="button" className="px-3 py-1.5 text-xs" onClick={async () => (await zz.attempt(() => zz.api.updateBot(bot.user.id, { scopes }))) && onChange()}>
            Save scopes
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          className="px-3 py-1.5 text-xs"
          onClick={async () => {
            if (!confirm(`Make a new token for ${bot.user.displayName}? The current one stops working right away.`)) return;
            const r = await zz.attempt(() => zz.api.rotateBotToken(bot.user.id));
            if (r) {
              onToken(r.token);
              onChange();
            }
          }}
        >
          New token
        </Button>
        <Button
          type="button"
          variant="secondary"
          className="px-3 py-1.5 text-xs"
          title="A code session managers use to install this bot (valid 7 days)"
          onClick={async () => {
            const r = await zz.attempt(() => zz.api.createBotInvite(bot.user.id));
            if (r) setInvite(r.code);
          }}
        >
          Invite code
        </Button>
        <Button
          type="button"
          variant="danger"
          className="px-3 py-1.5 text-xs"
          onClick={async () => {
            if (!confirm(`Delete ${bot.user.displayName}? It leaves every session and its token stops working. This can't be undone.`)) return;
            if ((await zz.attempt(() => zz.api.deleteBot(bot.user.id))) !== undefined) onChange();
          }}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}
