import { MAX_WEBHOOKS_PER_CHANNEL, type WebhookDTO, type WebhookSecrets } from '@zirzircord/shared';
import { Copy, KeyRound, RefreshCw, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Button, Field, inputCls } from '../components/ui';
import { copyText } from '../lib/format';
import { zz } from '../lib/zz';

/** One secret, shown this once with a copy button. */
function SecretOnce({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-muted">{label}</div>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-field px-2 py-1.5 font-mono text-xs">{value}</code>
        <Button type="button" variant="secondary" className="px-2 py-1.5" onClick={() => copyText(value).then(() => zz.notify('Copied', 'success'))} aria-label={`Copy ${label}`}>
          <Copy size={14} />
        </Button>
      </div>
    </div>
  );
}

/** Channel settings → webhooks: outside services post into this channel with a secret URL. */
export function ChannelWebhooks({ channelId }: { channelId: string }) {
  const [hooks, setHooks] = useState<WebhookDTO[] | null>(null);
  const [shown, setShown] = useState<(WebhookSecrets & { name: string }) | null>(null);
  const [name, setName] = useState('');
  const [signing, setSigning] = useState(false);
  const load = () => zz.attempt(() => zz.api.listWebhooks(channelId)).then((h) => h && setHooks(h));
  useEffect(() => void load(), [channelId]);

  const show = (r: WebhookSecrets | undefined) => {
    if (!r) return;
    setShown({ ...r, name: r.webhook.user.displayName });
    void load();
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    const r = await zz.attempt(() => zz.api.createWebhook(channelId, { name: name.trim(), signing }));
    if (r) {
      setName('');
      setSigning(false);
      show(r);
    }
  };

  if (!hooks) return <p className="text-sm text-muted">Loading webhooks…</p>;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        Outside services (CI, monitoring, GitHub…) post into this channel by sending <code>{'{ "content": "…" }'}</code> to the webhook's URL. Anyone with the URL can post: keep it secret.
        For GitHub, add a signing secret and use the URL ending in <code>/github</code> with that secret.
      </p>
      {shown && (
        <div className="space-y-2 rounded-lg border border-warn/50 bg-warn/10 p-3">
          <div className="text-sm font-semibold">{shown.name}: copy now, shown only this once</div>
          {shown.url && <SecretOnce label="Webhook URL" value={shown.url} />}
          {shown.url && shown.webhook.signing && <SecretOnce label="GitHub payload URL" value={`${shown.url}/github`} />}
          {shown.signingSecret && <SecretOnce label="Signing secret (GitHub “Secret”)" value={shown.signingSecret} />}
          <Button type="button" variant="ghost" className="px-3 py-1.5 text-xs" onClick={() => setShown(null)}>
            I saved it
          </Button>
        </div>
      )}
      {hooks.map((h) => (
        <div key={h.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-side px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 truncate font-semibold">{h.user.displayName}</span>
          <span className="text-xs text-faint">
            URL …{h.urlLast4}
            {h.signing ? ` · signed …${h.signingLast4}` : ''}
            {h.lastUsedAt ? ` · used ${new Date(h.lastUsedAt).toLocaleDateString()}` : ''}
          </span>
          <Button type="button" variant="secondary" className="px-2 py-1" title="New URL (the old one stops working)" onClick={() => confirm('Make a new URL? The old one stops working at once.') && zz.attempt(() => zz.api.rotateWebhookUrl(h.id)).then(show)}>
            <RefreshCw size={14} />
          </Button>
          <Button
            type="button"
            variant="secondary"
            className="px-2 py-1"
            title={h.signing ? 'Remove the signing secret' : 'Add a signing secret (GitHub)'}
            onClick={() => zz.attempt(() => zz.api.setWebhookSigning(h.id, !h.signing)).then(show)}
          >
            <KeyRound size={14} />
          </Button>
          <Button type="button" variant="danger" className="px-2 py-1" title="Delete webhook" onClick={() => confirm(`Delete ${h.user.displayName}? Its URL stops working.`) && zz.attempt(() => zz.api.deleteWebhook(h.id)).then(load)}>
            <Trash2 size={14} />
          </Button>
        </div>
      ))}
      {hooks.length < MAX_WEBHOOKS_PER_CHANNEL && (
        <form onSubmit={create} className="space-y-2 rounded-lg bg-side p-3">
          <Field label="New webhook name" hint="At least 6 characters, no spaces.">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={32} required />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={signing} onChange={(e) => setSigning(e.target.checked)} className="accent-brand" />
            Also create a signing secret (for GitHub)
          </label>
          <Button disabled={name.trim().length < 6}>Create webhook</Button>
        </form>
      )}
    </div>
  );
}
